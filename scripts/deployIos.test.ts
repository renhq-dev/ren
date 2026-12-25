import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "..");
const exec = promisify(execFile);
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
echo ipa > src-tauri/gen/apple/build/arm64/ren.ipa
`,
  xcrun: `#!/bin/sh
echo "xcrun $*" >> "$STUB_DIR/calls.log"
`,
  python3: `#!/bin/sh
echo "python3 $*" >> "$STUB_DIR/calls.log"
echo 42
`,
};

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
    await Promise.all(
      Object.entries(STUBS).map(([name, body]) =>
        fsp.writeFile(path.join(bin, name), body, { mode: 0o755 }),
      ),
    );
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
      `python3 -I scripts/asc_build.py next-build <root>/signing/AuthKey_${KEY}.p8 ${KEY} ${ISSUER} ${APP_ID}`,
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
      `python3 -I scripts/asc_build.py next-build <root>/signing/AuthKey_${KEY}.p8 ${KEY} ${ISSUER} ${APP_ID}`,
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
});

const python = (code: string) =>
  exec("python3", [
    "-I",
    "-B",
    "-c",
    `import sys\nsys.path.insert(0, ${JSON.stringify(path.join(repo, "scripts"))})\n${code}`,
  ]);

describe("scripts/asc_build.py", () => {
  let dir = "";
  afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

  it("converts DER ECDSA signatures to 64-byte r||s, padding short and trimming signed integers", async () => {
    const r = "00" + "ff".repeat(32);
    const s = "01".repeat(31);
    const der = `30${(4 + 33 + 31).toString(16)}0221${r}021f${s}`;
    const { stdout } = await python(
      `import asc_build\nprint(asc_build.der_to_raw(bytes.fromhex("${der}")).hex())`,
    );
    expect(stdout.trim()).toBe("ff".repeat(32) + "00" + "01".repeat(31));
  });

  it("signs an ES256 token that verifies against the key's public half", async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-asc-"));
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const keyPath = path.join(dir, "AuthKey_TEST.p8");
    await fsp.writeFile(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }));
    const { stdout } = await python(
      `import asc_build\nprint(asc_build.make_token(${JSON.stringify(keyPath)}, "KEY123", "issuer-1", now=1000))`,
    );
    const [header, payload, signature] = stdout.trim().split(".");
    if (!header || !payload || !signature) throw new Error("Expected 3 JWT segments");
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
  });

  it("increments the latest build number and starts at 1 when there is none", async () => {
    const { stdout } = await python(
      [
        "import asc_build",
        'print(asc_build.next_build_number({"data": []}))',
        'print(asc_build.next_build_number({"data": [{"attributes": {"version": "2"}}]}))',
        "try:",
        '    asc_build.next_build_number({"data": [{"attributes": {"version": "1.2"}}]})',
        "except ValueError:",
        '    print("rejected")',
      ].join("\n"),
    );
    expect(stdout.trim().split("\n")).toEqual(["1", "3", "rejected"]);
  });

  it("finds app IDs and external TestFlight groups while ignoring internal groups", async () => {
    const { stdout } = await python(
      [
        "import asc_build",
        "def fake(method, path, query=None, body=None):",
        '    if path == "/v1/apps":',
        '        return {"data": [{"id": "app-1"}]}',
        '    return {"data": [',
        '        {"id": "grp-int", "attributes": {"name": "Public Beta", "isInternalGroup": True}},',
        '        {"id": "grp-ext", "attributes": {"name": "Public Beta", "isInternalGroup": False}},',
        "    ]}",
        'print(asc_build.find_app_id(fake, "dev.renhq.ren"))',
        'print(asc_build.find_external_group_id(fake, "app-1", "Public Beta"))',
        "try:",
        '    asc_build.find_external_group_id(fake, "app-1", "Missing")',
        "except ValueError:",
        '    print("missing-group")',
      ].join("\n"),
    );
    expect(stdout.trim().split("\n")).toEqual(["app-1", "grp-ext", "missing-group"]);
  });

  it("polls until a build becomes VALID, refreshes tokens per poll, retries transient HTTP errors, and fails fast on FAILED uploads or builds", async () => {
    const { stdout } = await python(
      [
        "import urllib.error, asc_build",
        "clock = [0]",
        "sleeps = []",
        "polls = [0]",
        "def sleep(dt):",
        "    sleeps.append(dt)",
        "    clock[0] += dt",
        "def make_poll():",
        "    polls[0] += 1",
        "    n = polls[0]",
        "    def req(method, path, query=None, body=None):",
        "        if n == 1:",
        '            if path == "/v1/builds": return {"data": []}',
        '            return {"data": [{"attributes": {"cfBundleShortVersionString": "0.1.0", "cfBundleVersion": "1", "state": {"state": "PROCESSING"}}}]}',
        "        if n == 2:",
        '            raise urllib.error.HTTPError("u", 503, "unavailable", {}, None)',
        "        if n == 3:",
        '            return {"data": [{"id": "b-1", "attributes": {"processingState": "PROCESSING"}}]}',
        '        return {"data": [{"id": "b-1", "attributes": {"processingState": "VALID"}}]}',
        "    return req",
        'bid = asc_build.wait_for_valid_build(make_poll, "app-1", "0.1.0", "1", timeout_sec=300, interval_sec=60, now=lambda: clock[0], sleep=sleep)',
        "print(bid, polls[0], sleeps)",
        "def failed_upload():",
        "    def req(method, path, query=None, body=None):",
        '        if path == "/v1/builds": return {"data": []}',
        '        return {"data": [{"attributes": {"cfBundleShortVersionString": "0.1.0", "cfBundleVersion": "1", "state": {"state": "FAILED"}}}]}',
        "    return req",
        "try:",
        '    asc_build.wait_for_valid_build(failed_upload, "app-1", "0.1.0", "1", timeout_sec=60, interval_sec=10, now=lambda: 0, sleep=lambda _: None)',
        "except RuntimeError:",
        '    print("upload-failed")',
        "def invalid_build():",
        '    return lambda m, p, query=None, body=None: {"data": [{"id": "b-2", "attributes": {"processingState": "INVALID"}}]}',
        "try:",
        '    asc_build.wait_for_valid_build(invalid_build, "app-1", "0.1.0", "1", timeout_sec=60, interval_sec=10, now=lambda: 0, sleep=lambda _: None)',
        "except RuntimeError:",
        '    print("build-invalid")',
      ].join("\n"),
    );
    expect(stdout.trim().split("\n")).toEqual([
      "b-1 4 [60, 60, 60]",
      "upload-failed",
      "build-invalid",
    ]);
  });

  it("attaches a build to the external group and treats HTTP 409 on review submission as already submitted", async () => {
    const { stdout } = await python(
      [
        "import urllib.error, asc_build",
        "calls = []",
        "def req_ok(method, path, query=None, body=None):",
        "    calls.append((method, path, body))",
        "    return None",
        'print(asc_build.distribute_build(req_ok, "b-1", "grp-1"))',
        "print(len(calls), calls[0][1], calls[1][1])",
        "def req_conflict(method, path, query=None, body=None):",
        '    if path == "/v1/betaAppReviewSubmissions":',
        '        raise urllib.error.HTTPError("u", 409, "conflict", {}, None)',
        "    return None",
        'print(asc_build.distribute_build(req_conflict, "b-1", "grp-1"))',
      ].join("\n"),
    );
    expect(stdout.trim().split("\n")).toEqual([
      "submitted",
      "2 /v1/betaGroups/grp-1/relationships/builds /v1/betaAppReviewSubmissions",
      "already-submitted",
    ]);
  });
});
