import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AscNetworkError,
  distributeBuild,
  findAppId,
  findExternalGroupId,
  HttpError,
  main as ascMain,
  makeToken,
  nextBuildNumber,
  waitForValidBuild,
} from "./asc-build.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const PLIST = "src-tauri/gen/apple/ren_iOS/Info.plist";
const P12_PASS = "p12-pass-not-for-logs";
const ORIGINAL_KEYCHAINS = [
  "/Users/me/Library/Keychains/login.keychain-db",
  "/Users/me/Library/Keychains/work stuff.keychain-db",
];
const KEY = "TESTKEY123";
const ISSUER = "00000000-0000-0000-0000-000000000000";
const TEAM = "TEAM123456";
const APP_ID = "1234567890";
const IDS = {
  APPLE_API_KEY: KEY,
  APPLE_API_ISSUER: ISSUER,
  APPLE_DEVELOPMENT_TEAM: TEAM,
  REN_ASC_APP_ID: APP_ID,
};

const STUBS: Record<string, string> = {
  security: `#!/bin/sh
echo "security $*" >> "$STUB_DIR/calls.log"
if [ "$1" = list-keychains ] && [ "$#" = 3 ]; then
  cat "$STUB_DIR/keychains"
fi
if [ "$1" = list-keychains ] && [ "$4" = -s ] && [ -f "$STUB_DIR/restore-fails" ]; then
  case "$*" in
    *ren-signing*) ;;
    *) exit 1 ;;
  esac
fi
`,
  git: `#!/bin/sh
echo "git $*" >> "$STUB_DIR/calls.log"
if [ "$1" = status ] && [ -f "$STUB_DIR/status-fails" ]; then
  exit 128
fi
if [ "$1" = status ] && [ -f "$STUB_DIR/dirty" ]; then
  echo " M src-tauri/gen/apple/ren_iOS/Info.plist"
fi
if [ "$1" = checkout ] && [ -f "$STUB_DIR/checkout-fails" ]; then
  exit 1
fi
`,
  pnpm: `#!/bin/sh
echo "pnpm $*" >> "$STUB_DIR/calls.log"
[ -f "$APPLE_API_KEY_PATH" ] && echo "key staged $APPLE_API_KEY_PATH" >> "$STUB_DIR/calls.log"
echo "env $APPLE_API_KEY $APPLE_API_ISSUER $APPLE_DEVELOPMENT_TEAM" >> "$STUB_DIR/calls.log"
[ -f "$STUB_DIR/build-fails" ] && exit 3
if [ -f "$STUB_DIR/lock-keys" ]; then
  chmod 500 "$(dirname "$APPLE_API_KEY_PATH")"
fi
mkdir -p src-tauri/gen/apple/build/arm64
ipa_dest="$(pwd)/src-tauri/gen/apple/build/arm64/ren.ipa"
stage="$STUB_DIR/ipa-stage"
rm -rf "$stage"
mkdir -p "$stage/Payload/ren.app"
if [ -f "$STUB_DIR/bad-plist" ]; then
  printf '<plist><dict><key>CFBundleName</key></plist>' > "$stage/Payload/ren.app/Info.plist"
else
  cat > "$stage/Payload/ren.app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>ren</string></dict></plist>
PLIST
fi
for locale in en ja es zh-Hans zh-Hant ko de fr pt-BR; do
  if [ -f "$STUB_DIR/missing-locale" ] && [ "$locale" = "ja" ]; then
    continue
  fi
  mkdir -p "$stage/Payload/ren.app/\${locale}.lproj"
  if [ -f "$STUB_DIR/bad-strings" ] && [ "$locale" = "fr" ]; then
    printf 'not valid strings' > "$stage/Payload/ren.app/\${locale}.lproj/InfoPlist.strings"
  else
    printf '"NSMicrophoneUsageDescription" = "Mic";\n' > "$stage/Payload/ren.app/\${locale}.lproj/InfoPlist.strings"
  fi
done
(cd "$stage" && zip -qr "$ipa_dest" Payload)
`,
  xcrun: `#!/bin/sh
echo "xcrun $*" >> "$STUB_DIR/calls.log"
`,
  node: `#!/bin/sh
echo "node $*" >> "$STUB_DIR/calls.log"
echo 42
`,
  plutil: `#!/bin/sh
echo "plutil $*" >> "$STUB_DIR/calls.log"
exec "$REAL_NODE" "$STUB_DIR/plutil.mjs" "$@"
`,
};

const PLUTIL_SHIM = String.raw`import fs from "node:fs";

function validateXmlPlist(raw) {
  const stripped = raw.replace(/<!--[\s\S]*?-->/g, "");
  if (stripped.includes("<!--") || stripped.includes("-->")) {
    throw new Error("malformed XML comment");
  }
  let body = stripped.trimStart();
  if (body.startsWith("<?xml")) {
    const end = body.indexOf("?>");
    if (end < 0) throw new Error("unterminated XML declaration");
    body = body.slice(end + 2).trimStart();
  }
  if (body.startsWith("<!DOCTYPE")) {
    const end = body.indexOf(">");
    if (end < 0) throw new Error("unterminated DOCTYPE");
    body = body.slice(end + 1).trimStart();
  }
  const openPlist = /^<plist(?:\s+[^>]*)?>/.exec(body);
  if (!openPlist) throw new Error("missing <plist> root");
  body = body.slice(openPlist[0].length);
  const closeMatch = /<\/plist>\s*$/.exec(body);
  if (!closeMatch) throw new Error("missing </plist> root");
  const inner = body.slice(0, closeMatch.index);

  let pos = 0;
  const skipWs = () => {
    while (pos < inner.length && /\s/.test(inner[pos])) pos += 1;
  };
  const readTag = () => {
    skipWs();
    if (inner[pos] !== "<") throw new Error("expected XML tag");
    const gt = inner.indexOf(">", pos);
    if (gt < 0) throw new Error("unterminated XML tag");
    const rawTag = inner.slice(pos + 1, gt).trim();
    pos = gt + 1;
    const close = rawTag.startsWith("/");
    const selfClose = !close && rawTag.endsWith("/");
    const name = rawTag.replace(/^\//, "").replace(/\/$/, "").trim();
    if (!/^[a-z]+$/.test(name)) throw new Error("invalid tag <" + rawTag + ">");
    return { name, close, selfClose };
  };
  const readScalar = (name, selfClose) => {
    if (selfClose) return;
    const lt = inner.indexOf("<", pos);
    if (lt < 0) throw new Error("unterminated <" + name + ">");
    pos = lt;
    const end = readTag();
    if (!end.close || end.name !== name) throw new Error("expected </" + name + ">");
  };
  const readValue = () => {
    const tag = readTag();
    if (tag.close) throw new Error("unexpected </" + tag.name + ">");
    if (tag.name === "true" || tag.name === "false") {
      if (!tag.selfClose) {
        const end = readTag();
        if (!end.close || end.name !== tag.name) throw new Error("expected </" + tag.name + ">");
      }
      return;
    }
    if (["string", "integer", "real", "date", "data"].includes(tag.name)) {
      readScalar(tag.name, tag.selfClose);
      return;
    }
    if (tag.name === "array") {
      if (tag.selfClose) return;
      while (true) {
        skipWs();
        if (pos >= inner.length) throw new Error("unterminated <array>");
        if (/^<\/array\s*>/.test(inner.slice(pos))) {
          readTag();
          return;
        }
        readValue();
      }
    }
    if (tag.name === "dict") {
      if (tag.selfClose) return;
      while (true) {
        skipWs();
        if (pos >= inner.length) throw new Error("unterminated <dict>");
        if (/^<\/dict\s*>/.test(inner.slice(pos))) {
          readTag();
          return;
        }
        const keyTag = readTag();
        if (keyTag.close || keyTag.name !== "key") throw new Error("expected <key>");
        readScalar("key", keyTag.selfClose);
        readValue();
      }
    }
    throw new Error("unsupported plist tag <" + tag.name + ">");
  };

  readValue();
  skipWs();
  if (pos !== inner.length) throw new Error("trailing content in <plist>");
}

function validateStrings(raw) {
  let pos = 0;
  const len = raw.length;
  const skipWs = () => {
    while (pos < len) {
      const ch = raw[pos];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        pos += 1;
        continue;
      }
      if (ch === "/" && raw[pos + 1] === "*") {
        const end = raw.indexOf("*/", pos + 2);
        if (end < 0) throw new Error("unterminated block comment");
        pos = end + 2;
        continue;
      }
      if (ch === "/" && raw[pos + 1] === "/") {
        const end = raw.indexOf("\n", pos + 2);
        pos = end < 0 ? len : end + 1;
        continue;
      }
      break;
    }
  };
  const readQuoted = () => {
    if (raw[pos] !== '"') throw new Error("expected quote at offset " + pos);
    pos += 1;
    while (pos < len) {
      const ch = raw[pos];
      if (ch === '"') {
        pos += 1;
        return;
      }
      if (ch === "\\") {
        pos += 1;
        if (pos >= len) throw new Error("unterminated escape");
        const esc = raw[pos];
        if (esc === "U" || esc === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(raw.slice(pos + 1, pos + 5))) {
            throw new Error("invalid unicode escape");
          }
          pos += 5;
          continue;
        }
        pos += 1;
        continue;
      }
      if (ch === "\n" || ch === "\r") throw new Error("unescaped newline");
      pos += 1;
    }
    throw new Error("unterminated string");
  };
  let entries = 0;
  while (pos < len) {
    skipWs();
    if (pos >= len) break;
    readQuoted();
    skipWs();
    if (raw[pos] !== "=") throw new Error("expected '=' at offset " + pos);
    pos += 1;
    skipWs();
    readQuoted();
    skipWs();
    if (raw[pos] !== ";") throw new Error("expected ';' at offset " + pos);
    pos += 1;
    entries += 1;
  }
  if (entries === 0) throw new Error("empty strings file");
}

const args = process.argv.slice(2);
let lint = false;
let silent = false;
const files = [];
let endFlags = false;
for (const arg of args) {
  if (!endFlags && arg === "--") {
    endFlags = true;
  } else if (!endFlags && arg === "-lint") {
    lint = true;
  } else if (!endFlags && arg === "-s") {
    silent = true;
  } else if (!endFlags && arg.startsWith("-")) {
    process.stderr.write("plutil: unsupported flag " + arg + "\n");
    process.exit(1);
  } else {
    files.push(arg);
  }
}
if (!lint || files.length === 0) {
  process.stderr.write("plutil: expected -lint <file>...\n");
  process.exit(1);
}

let failed = false;
for (const filePath of files) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    if (raw.trim().length === 0) throw new Error("empty plist");
    if (raw.trimStart().startsWith("<")) {
      validateXmlPlist(raw);
    } else if (filePath.endsWith(".strings")) {
      validateStrings(raw);
    } else {
      throw new Error("unsupported plist format");
    }
    if (!silent) process.stdout.write(filePath + ": OK\n");
  } catch (err) {
    failed = true;
    process.stderr.write(
      filePath + ": " + (err instanceof Error ? err.message : String(err)) + "\n",
    );
  }
}
process.exit(failed ? 1 : 0);
`;

interface Run {
  code: number | null;
  calls: string[];
  output: string;
  home: string;
  work: string;
}

describe("scripts/deploy-ios.sh", () => {
  let root = "";
  afterEach(async () => {
    await fsp.chmod(path.join(root, "home/.appstoreconnect/private_keys"), 0o700).catch(() => {});
    await fsp.rm(root, { recursive: true, force: true });
  });

  const run = async (
    args: string[],
    options: {
      dirty?: boolean;
      buildFails?: boolean;
      keyStaged?: boolean;
      signing?: string[];
      flags?: string[];
      env?: Record<string, string>;
      deployEnv?: (root: string) => string;
    } = {},
  ): Promise<Run> => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "ren-deploy-ios-")));
    const home = path.join(root, "home");
    const stub = path.join(root, "stub");
    const bin = path.join(root, "bin");
    const work = path.join(root, "repo");
    const signing = path.join(root, "signing");
    await Promise.all(
      [home, stub, bin, signing, path.join(work, "scripts")].map((dir) =>
        fsp.mkdir(dir, { recursive: true }),
      ),
    );
    await fsp.copyFile(
      path.join(repo, "scripts/deploy-ios.sh"),
      path.join(work, "scripts/deploy-ios.sh"),
    );
    await fsp.mkdir(path.join(work, "src-tauri/gen/apple/build/old"), { recursive: true });
    await fsp.writeFile(path.join(work, "src-tauri/gen/apple/build/old/stale.ipa"), "stale");
    await Promise.all([
      ...Object.entries(STUBS).map(([name, body]) =>
        fsp.writeFile(path.join(bin, name), body, { mode: 0o755 }),
      ),
      fsp.writeFile(path.join(stub, "plutil.mjs"), PLUTIL_SHIM),
    ]);
    await fsp.writeFile(
      path.join(stub, "keychains"),
      ORIGINAL_KEYCHAINS.map((keychain) => `    "${keychain}"`).join("\n") + "\n",
    );
    if (options.dirty) await fsp.writeFile(path.join(stub, "dirty"), "");
    if (options.buildFails) await fsp.writeFile(path.join(stub, "build-fails"), "");
    await Promise.all(
      (options.flags ?? []).map((flag) => fsp.writeFile(path.join(stub, flag), "")),
    );
    const files = options.signing ?? ["apple-dist.p12", "apple-dist.pass", `AuthKey_${KEY}.p8`];
    await Promise.all(
      files.map((name) =>
        fsp.writeFile(path.join(signing, name), name.endsWith(".pass") ? `${P12_PASS}\n` : name),
      ),
    );
    if (options.deployEnv)
      await fsp.writeFile(path.join(signing, "deploy.env"), options.deployEnv(root));
    if (options.keyStaged) {
      await fsp.mkdir(path.join(home, ".appstoreconnect/private_keys"), { recursive: true });
      await fsp.writeFile(
        path.join(home, `.appstoreconnect/private_keys/AuthKey_${KEY}.p8`),
        "mine",
      );
    }
    const child = spawn("bash", ["scripts/deploy-ios.sh", ...args], {
      cwd: work,
      env: {
        ...process.env,
        BASH_ENV: undefined,
        APPLE_API_KEY: undefined,
        APPLE_API_ISSUER: undefined,
        APPLE_DEVELOPMENT_TEAM: undefined,
        APPLE_API_KEY_PATH: undefined,
        REN_ASC_APP_ID: undefined,
        REN_STATE_DIR: undefined,
        XDG_STATE_HOME: undefined,
        ...(options.env ?? IDS),
        HOME: home,
        PATH: `${bin}:${process.env.PATH}`,
        REAL_NODE: process.execPath,
        STUB_DIR: stub,
        REN_SIGNING_DIR: signing,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    const log = await fsp.readFile(path.join(stub, "calls.log"), "utf8").catch(() => "");
    const calls = log
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replaceAll(root, "<root>"));
    return { code, calls, output, home, work };
  };

  const keychainCalls = (calls: string[]) =>
    calls.filter((call) => call.startsWith("security list-keychains"));

  it("builds, uploads, and restores the keychain search list, staged key, and Info.plist", async () => {
    const { code, calls, output, home } = await run(["7"]);
    expect(code).toBe(0);
    const keychain = calls
      .find((call) => call.startsWith("security create-keychain"))
      ?.split(" ")
      .at(-1);
    expect(keychain).toMatch(/ren-signing\.keychain-db$/);
    const quoted = ORIGINAL_KEYCHAINS.join(" ");
    expect(keychainCalls(calls)).toEqual([
      "security list-keychains -d user",
      `security list-keychains -d user -s ${keychain} ${quoted}`,
      `security list-keychains -d user -s ${quoted}`,
    ]);
    expect(calls).toContain(`security delete-keychain ${keychain}`);
    expect(calls.find((call) => call.startsWith("security import"))).toContain(
      `-P ${P12_PASS} -f pkcs12`,
    );
    expect(calls).toContain(
      'pnpm tauri ios build --ci --export-method app-store-connect --config {"bundle":{"iOS":{"bundleVersion":"7"}}}',
    );
    expect(calls).toContain(
      `key staged <root>/home/.appstoreconnect/private_keys/AuthKey_${KEY}.p8`,
    );
    expect(calls).toContain(`env ${KEY} ${ISSUER} ${TEAM}`);
    expect(
      calls.some(
        (call) => call.startsWith("plutil -lint ") && call.endsWith("/Payload/ren.app/Info.plist"),
      ),
    ).toBe(true);
    expect(calls).toContain(
      `xcrun altool --upload-app --type ios --file src-tauri/gen/apple/build/arm64/ren.ipa --apiKey ${KEY} --apiIssuer ${ISSUER}`,
    );
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
    await expect(
      fsp.stat(path.join(home, `.appstoreconnect/private_keys/AuthKey_${KEY}.p8`)),
    ).rejects.toThrow(/ENOENT/);
    const keychainPass = calls
      .find((call) => call.startsWith("security create-keychain"))
      ?.split(" ")[3];
    expect(output).not.toContain(P12_PASS);
    expect(output).not.toContain(keychainPass);
    expect(output).toContain("uploaded ren build 7 to TestFlight");
  });

  it("asks App Store Connect for the next build number when none is given", async () => {
    const { code, calls } = await run([]);
    expect(code).toBe(0);
    expect(calls).toContain(
      `node scripts/asc-build.mjs next-build <root>/signing/AuthKey_${KEY}.p8 ${KEY} ${ISSUER} ${APP_ID}`,
    );
    expect(calls.some((call) => call.includes('"bundleVersion":"42"'))).toBe(true);
  });

  it("keeps an App Store Connect key that was already in place", async () => {
    const { code, home } = await run(["7"], { keyStaged: true });
    expect(code).toBe(0);
    await expect(
      fsp.readFile(path.join(home, `.appstoreconnect/private_keys/AuthKey_${KEY}.p8`), "utf8"),
    ).resolves.toBe("mine");
  });

  it("cleans up after a failed build without uploading", async () => {
    const { code, calls, home } = await run(["7"], { buildFails: true });
    expect(code).toBe(3);
    expect(calls.some((call) => call.startsWith("xcrun"))).toBe(false);
    expect(keychainCalls(calls).at(-1)).toBe(
      `security list-keychains -d user -s ${ORIGINAL_KEYCHAINS.join(" ")}`,
    );
    expect(calls.some((call) => call.startsWith("security delete-keychain"))).toBe(true);
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
    await expect(
      fsp.stat(path.join(home, `.appstoreconnect/private_keys/AuthKey_${KEY}.p8`)),
    ).rejects.toThrow(/ENOENT/);
  });

  it("refuses to start while Info.plist has uncommitted changes, and never discards them", async () => {
    const { code, calls, output } = await run(["7"], { dirty: true });
    expect(code).toBe(1);
    expect(output).toContain(`${PLIST} has uncommitted changes`);
    expect(calls).toEqual([`git status --porcelain -- ${PLIST}`]);
  });

  it("refuses to start when git can't report Info.plist, and never touches it", async () => {
    const { code, calls, output } = await run(["7"], { flags: ["status-fails"] });
    expect(code).toBe(1);
    expect(output).toContain(`couldn't read the git status of ${PLIST}`);
    expect(calls).toEqual([`git status --porcelain -- ${PLIST}`]);
  });

  it("runs every cleanup step and fails when the staged key can't be removed", async () => {
    const { code, calls, output, home } = await run(["7"], { flags: ["lock-keys"] });
    expect(code).toBe(1);
    expect(calls.some((call) => call.startsWith("xcrun altool"))).toBe(true);
    expect(output).toContain("couldn't remove the staged API key");
    expect(keychainCalls(calls).at(-1)).toBe(
      `security list-keychains -d user -s ${ORIGINAL_KEYCHAINS.join(" ")}`,
    );
    expect(calls.some((call) => call.startsWith("security delete-keychain"))).toBe(true);
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
    await expect(
      fsp.stat(path.join(home, `.appstoreconnect/private_keys/AuthKey_${KEY}.p8`)),
    ).resolves.toBeDefined();
  });

  it("fails after a successful upload when the keychain search list can't be restored", async () => {
    const { code, calls, output } = await run(["7"], { flags: ["restore-fails"] });
    expect(code).toBe(1);
    expect(output).toContain("uploaded ren build 7 to TestFlight");
    expect(output).toContain("couldn't restore the keychain search list");
    expect(calls.some((call) => call.startsWith("security delete-keychain"))).toBe(true);
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
    expect(output).not.toContain(P12_PASS);
  });

  it("fails when Info.plist can't be restored", async () => {
    const { code, output } = await run(["7"], { flags: ["checkout-fails"] });
    expect(code).toBe(1);
    expect(output).toContain(`couldn't restore ${PLIST}`);
  });

  it("refuses to start without the signing files", async () => {
    const { code, calls, output } = await run(["7"], { signing: ["apple-dist.p12"] });
    expect(code).toBe(1);
    expect(output).toContain(`missing signing file ${path.join(root, "signing/apple-dist.pass")}`);
    expect(calls).toEqual([]);
  });

  it("reads the signing IDs from deploy.env when the environment leaves them unset", async () => {
    const { code, calls } = await run([], {
      env: {},
      deployEnv: () =>
        [
          "# App Store Connect",
          "",
          `APPLE_API_KEY=${KEY}`,
          `  export APPLE_API_ISSUER = "${ISSUER}"  `,
          `APPLE_DEVELOPMENT_TEAM='${TEAM}'\r`,
          "UNRELATED=ignored",
          `REN_ASC_APP_ID=${APP_ID}`,
        ].join("\n"),
    });
    expect(code).toBe(0);
    expect(calls).toContain(`env ${KEY} ${ISSUER} ${TEAM}`);
    expect(calls).toContain(
      `node scripts/asc-build.mjs next-build <root>/signing/AuthKey_${KEY}.p8 ${KEY} ${ISSUER} ${APP_ID}`,
    );
  });

  it("lets the environment override deploy.env", async () => {
    const { code, calls } = await run(["7"], {
      env: { APPLE_API_KEY: KEY, APPLE_DEVELOPMENT_TEAM: "TEAMOTHER1" },
      deployEnv: () =>
        [
          "APPLE_API_KEY=FILEKEY999",
          `APPLE_API_ISSUER=${ISSUER}`,
          `APPLE_DEVELOPMENT_TEAM=${TEAM}`,
          `REN_ASC_APP_ID=${APP_ID}`,
          "",
        ].join("\n"),
    });
    expect(code).toBe(0);
    expect(calls).toContain(`env ${KEY} ${ISSUER} TEAMOTHER1`);
  });

  it("reads deploy.env as plain values and never runs it", async () => {
    const { code, calls } = await run(["7"], {
      env: {},
      deployEnv: (dir) =>
        [
          `APPLE_API_KEY=${KEY}`,
          `APPLE_API_ISSUER="$(touch ${dir}/pwned)"`,
          `APPLE_DEVELOPMENT_TEAM=\`touch ${dir}/pwned\``,
          `REN_ASC_APP_ID=${APP_ID}; touch ${dir}/pwned`,
          `touch ${dir}/pwned`,
          "",
        ].join("\n"),
    });
    expect(code).toBe(0);
    await expect(fsp.stat(path.join(root, "pwned"))).rejects.toThrow(/ENOENT/);
    expect(calls).toContain(`env ${KEY} $(touch <root>/pwned) \`touch <root>/pwned\``);
  });

  it("names every missing signing ID before doing anything", async () => {
    const { code, calls, output } = await run(["7"], {
      env: { APPLE_API_ISSUER: ISSUER },
      deployEnv: () => `APPLE_DEVELOPMENT_TEAM=${TEAM}\nAPPLE_API_KEY=\n`,
    });
    expect(code).toBe(1);
    expect(output).toContain(
      "missing APPLE_API_KEY REN_ASC_APP_ID; set them in the environment or in",
    );
    expect(output).toContain(path.join(root, "signing/deploy.env"));
    expect(calls).toEqual([]);
  });

  it("names every signing ID when neither the environment nor deploy.env sets them", async () => {
    const { code, calls, output } = await run(["7"], { env: {} });
    expect(code).toBe(1);
    expect(output).toContain(
      "missing APPLE_API_KEY APPLE_API_ISSUER APPLE_DEVELOPMENT_TEAM REN_ASC_APP_ID",
    );
    expect(calls).toEqual([]);
  });

  it.each(["0", "07", "abc", "-1", "1.5"])("rejects the build number %s", async (value) => {
    const { code, calls, output } = await run([value]);
    expect(code).toBe(1);
    expect(output).toContain("build number must be a positive integer");
    expect(calls).toEqual([]);
  });

  it("aborts before upload when the built IPA is missing a locale InfoPlist.strings", async () => {
    const { code, calls, output } = await run(["7"], { flags: ["missing-locale"] });
    expect(code).toBe(1);
    expect(output).toContain("IPA missing Payload/ren.app/ja.lproj/InfoPlist.strings");
    expect(calls.some((call) => call.startsWith("xcrun altool"))).toBe(false);
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
  });

  it("aborts before upload when Payload/ren.app/Info.plist inside the IPA fails plutil -lint", async () => {
    const { code, calls, output } = await run(["7"], { flags: ["bad-plist"] });
    expect(code).toBe(1);
    expect(output).toContain("IPA Payload/ren.app/Info.plist failed plutil -lint");
    expect(calls.some((call) => call.startsWith("xcrun altool"))).toBe(false);
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
  });

  it("aborts before upload when a localized InfoPlist.strings inside the IPA fails plutil -lint", async () => {
    const { code, calls, output } = await run(["7"], { flags: ["bad-strings"] });
    expect(code).toBe(1);
    expect(output).toContain("Payload/ren.app/fr.lproj/InfoPlist.strings failed plutil -lint");
    expect(calls.some((call) => call.startsWith("xcrun altool"))).toBe(false);
    expect(calls.at(-1)).toBe(`git checkout -- ${PLIST}`);
  });
});

describe("scripts/asc-build.mjs", () => {
  let dir = "";
  afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

  it("signs an RFC 7515 ES256 token that verifies against the key's public half and rejects tampering", async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-asc-"));
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const keyPath = path.join(dir, "AuthKey_TEST.p8");
    await fsp.writeFile(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }));

    const token = makeToken(keyPath, "KEY123", "issuer-1", 1000);
    const [header, payload, signature] = token.split(".");
    if (!header || !payload || !signature) throw new Error("Expected 3 JWT segments");
    expect(token).not.toContain("=");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "ES256",
      kid: "KEY123",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({
      iss: "issuer-1",
      iat: 1000,
      exp: 1600,
      aud: "appstoreconnect-v1",
    });
    const raw = Buffer.from(signature, "base64url");
    expect(raw).toHaveLength(64);
    expect(
      crypto.verify(
        "sha256",
        Buffer.from(`${header}.${payload}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        raw,
      ),
    ).toBe(true);
    expect(
      crypto.verify(
        "sha256",
        Buffer.from(`${header}.${payload}x`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        raw,
      ),
    ).toBe(false);
  });

  it("increments the latest build number and starts at 1 when there is none", () => {
    expect(nextBuildNumber({ data: [] })).toBe(1);
    expect(nextBuildNumber({ data: [{ attributes: { version: "2" } }] })).toBe(3);
    expect(() => nextBuildNumber({})).toThrow(/missing build list/);
    for (const version of ["1.2", "0", "9007199254740992"]) {
      expect(() => nextBuildNumber({ data: [{ attributes: { version } }] })).toThrow(
        /not a positive integer/,
      );
    }
  });

  it("finds app IDs and external TestFlight groups while ignoring internal groups", async () => {
    const fake = async (_method: string, apiPath: string) => {
      if (apiPath === "/v1/apps") return { data: [{ id: "app-1" }] };
      return {
        data: [
          { id: "grp-int", attributes: { name: "Public Beta", isInternalGroup: true } },
          { id: "grp-ext", attributes: { name: "Public Beta", isInternalGroup: false } },
        ],
      };
    };
    expect(await findAppId(fake, "dev.renhq.ren")).toBe("app-1");
    expect(await findExternalGroupId(fake, "app-1", "Public Beta")).toBe("grp-ext");
    await expect(findExternalGroupId(fake, "app-1", "Missing")).rejects.toThrow(
      /no external TestFlight group named: Missing/,
    );
  });

  it("polls until a build becomes VALID, refreshes tokens per poll, retries transient HTTP and network errors, and fails fast on FAILED uploads or builds", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    let polls = 0;
    const sleep = async (dt: number) => {
      sleeps.push(dt);
      clock += dt;
    };
    const makePoll = () => {
      polls += 1;
      const n = polls;
      return async (_method: string, apiPath: string) => {
        if (n === 1) {
          if (apiPath === "/v1/builds") return { data: [] };
          return {
            data: [
              {
                attributes: {
                  cfBundleShortVersionString: "0.1.0",
                  cfBundleVersion: "1",
                  state: { state: "PROCESSING" },
                },
              },
            ],
          };
        }
        if (n === 2) throw new HttpError(503);
        if (n === 3) throw new AscNetworkError(new TypeError("fetch failed"));
        if (n === 4)
          return { data: [{ id: "b-1", attributes: { processingState: "PROCESSING" } }] };
        return { data: [{ id: "b-1", attributes: { processingState: "VALID" } }] };
      };
    };

    const bid = await waitForValidBuild(makePoll, "app-1", "0.1.0", "1", {
      timeoutSec: 300,
      intervalSec: 60,
      now: () => clock,
      sleep,
    });
    expect(bid).toBe("b-1");
    expect(polls).toBe(5);
    expect(sleeps).toEqual([60, 60, 60, 60]);

    const failedUpload = () => async (_method: string, apiPath: string) => {
      if (apiPath === "/v1/builds") return { data: [] };
      return {
        data: [
          {
            attributes: {
              cfBundleShortVersionString: "0.1.0",
              cfBundleVersion: "1",
              state: { state: "FAILED" },
            },
          },
        ],
      };
    };
    await expect(
      waitForValidBuild(failedUpload, "app-1", "0.1.0", "1", {
        timeoutSec: 60,
        intervalSec: 10,
        now: () => 0,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/failed in App Store Connect/);

    const invalidBuild = () => async () => ({
      data: [{ id: "b-2", attributes: { processingState: "INVALID" } }],
    });
    await expect(
      waitForValidBuild(invalidBuild, "app-1", "0.1.0", "1", {
        timeoutSec: 60,
        intervalSec: 10,
        now: () => 0,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/ended in INVALID/);

    const unauthorized = () => async () => {
      throw new HttpError(401);
    };
    await expect(
      waitForValidBuild(unauthorized, "app-1", "0.1.0", "1", {
        timeoutSec: 60,
        intervalSec: 10,
        now: () => 0,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/HTTP 401/);
  });

  it("attaches a build to the external group and treats HTTP 409 on review submission as already submitted", async () => {
    const calls: [string, string, unknown][] = [];
    const reqOk = async (method: string, apiPath: string, options?: { body?: unknown }) => {
      calls.push([method, apiPath, options?.body]);
      return null;
    };
    expect(await distributeBuild(reqOk, "b-1", "grp-1")).toBe("submitted");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[1]).toBe("/v1/betaGroups/grp-1/relationships/builds");
    expect(calls[1]?.[1]).toBe("/v1/betaAppReviewSubmissions");

    const reqConflict = async (_method: string, apiPath: string) => {
      if (apiPath === "/v1/betaAppReviewSubmissions") throw new HttpError(409);
      return null;
    };
    expect(await distributeBuild(reqConflict, "b-1", "grp-1")).toBe("already-submitted");
  });

  it("returns exit code 2 for invalid CLI arguments", async () => {
    const errors: string[] = [];
    const io = { out: () => {}, err: (line: string) => void errors.push(line) };
    expect(await ascMain([], io)).toBe(2);
    expect(await ascMain(["next-build", "only-one"], io)).toBe(2);
    expect(await ascMain(["distribute", "too-few"], io)).toBe(2);
    expect(await ascMain(["unknown"], io)).toBe(2);
    expect(errors.every((line) => line.startsWith("usage: asc-build.mjs"))).toBe(true);
  });
});
