import { describe, expect, it } from "vitest";
import bridge from "../../../src-tauri/src/bridge.json";
import { createBundleManifest } from "../../lib/platform/bundleManifest";
import {
  isNode,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  staticStringValue,
  unwrapExpr,
  walk,
  type AstNode,
} from "../ast";
import {
  findBootColorMismatches,
  findVersionMismatches,
  formatSrgbChannels,
  UNIFIED_BOOT_SPLASH_HEX,
} from "./lib/nativeAssets";
import {
  filesUnder,
  isExistingFile,
  isShipped,
  read,
  readSources,
  resolveRelative,
} from "./lib/sources";

function unwrapChainExpr(node: AstNode): AstNode {
  let current = unwrapExpr(node);
  while (current.type === "ChainExpression" && isNode(current.expression)) {
    current = unwrapExpr(current.expression);
  }
  return current;
}

function datasetPropertyName(node: AstNode): string | null {
  const expr = unwrapChainExpr(node);
  if (expr.type !== "MemberExpression" || !isNode(expr.object)) return null;
  const owner = unwrapChainExpr(expr.object);
  if (owner.type !== "MemberExpression" || memberPropertyName(owner) !== "dataset") return null;
  return memberPropertyName(expr);
}

function collectDatasetProps(...asts: AstNode[]) {
  const all = new Set<string>();
  const deletes = new Set<string>();
  const writeValues = new Map<string, Set<string>>();
  const compareValues = new Map<string, Set<string>>();
  const record = (map: Map<string, Set<string>>, member: AstNode, rhs: AstNode) => {
    const key = datasetPropertyName(member);
    if (!key) return;
    const value = staticStringValue(rhs);
    const values = map.get(key) ?? new Set<string>();
    if (value !== null) values.add(value);
    map.set(key, values);
  };
  const visit = (node: AstNode) => {
    const prop = datasetPropertyName(node);
    if (prop) all.add(prop);
    if (isNode(node.left) && isNode(node.right)) {
      if (node.type === "AssignmentExpression") record(writeValues, node.left, node.right);
      if (
        node.type === "BinaryExpression" &&
        (node.operator === "===" || node.operator === "!==")
      ) {
        record(compareValues, node.left, node.right);
        record(compareValues, node.right, node.left);
      }
    }
    if (node.type === "UnaryExpression" && node.operator === "delete" && isNode(node.argument)) {
      const target = datasetPropertyName(node.argument);
      if (target) deletes.add(target);
    }
  };
  for (const ast of asts) walk(ast, visit);
  return { all, deletes, writeValues, compareValues };
}

const isNativeEvent = (name: string | null): name is string =>
  !!name && /^ren-native-(?!test-)[^\s"'`]+$/.test(name);

function nativeListeners(files: ReadonlyMap<string, string>) {
  const constants = new Map<string, string>();
  const listened = new Set<string>();
  const raw: string[] = [];
  const events = new Set<string>();
  for (const [file, code] of files) {
    if (!file.startsWith("src/lib/platform/")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type !== "VariableDeclarator" || !isNode(node.id) || !isNode(node.init)) return;
      const value = staticStringValue(node.init);
      if (isNativeEvent(value) && typeof node.id.name === "string")
        constants.set(`${file}::${node.id.name}`, value);
    });
  }
  for (const [file, code] of files) {
    if (!code.includes("addEventListener") && !code.includes("ren-native-")) continue;
    const { program, module } = parseTsModule(file, code);
    const imports = new Map<string, string>();
    const namespaces = new Map<string, string>();
    for (const item of module.staticImports) {
      const target = resolveRelative(file, item.moduleRequest.value);
      if (!target?.startsWith("src/lib/platform/")) continue;
      for (const entry of item.entries) {
        if (entry.isType) continue;
        const name = entry.localName.value;
        if (entry.importName.kind === "NamespaceObject") namespaces.set(name, target);
        else imports.set(name, `${target}::${entry.importName.name}`);
      }
    }
    walk(program, (node) => {
      const value = staticStringValue(node);
      if (isNativeEvent(value) && !file.startsWith("src/lib/platform/"))
        raw.push(`${file}: ${value}`);
      const arg = callArgument(node, "addEventListener");
      if (!arg) return;
      const literal = staticStringValue(arg);
      if (isNativeEvent(literal)) events.add(literal);
      let key: string | undefined;
      if (arg.type === "Identifier" && typeof arg.name === "string") {
        key = imports.get(arg.name) ?? `${file}::${arg.name}`;
      } else if (arg.type === "MemberExpression" && isNode(arg.object)) {
        const obj = unwrapExpr(arg.object);
        if (typeof obj.name === "string")
          key = `${namespaces.get(obj.name)}::${memberPropertyName(arg)}`;
      }
      if (key && constants.has(key)) {
        listened.add(key);
        events.add(constants.get(key)!);
      }
    });
  }
  return { events, raw, unused: [...constants.keys()].filter((name) => !listened.has(name)) };
}

function callArgument(node: AstNode, name: string) {
  if (node.type !== "CallExpression" || !isNode(node.callee) || !Array.isArray(node.arguments))
    return undefined;
  const callee = unwrapChainExpr(node.callee);
  const target = callee.type === "MemberExpression" ? memberPropertyName(callee) : callee.name;
  if (target === name && isNode(node.arguments[0])) return unwrapExpr(node.arguments[0]);
  return undefined;
}

function shellTokens(program: AstNode) {
  const globals = new Set<string>();
  const fields = new Set<string>();
  const platforms = new Set<string>();
  walk(program, (fn) => {
    if (fn.type !== "FunctionDeclaration" || !isNode(fn.id)) return;
    const name = fn.id.name;
    walk(fn, (node) => {
      if (
        name === "nativeShell" &&
        node.type === "MemberExpression" &&
        isNode(node.object) &&
        unwrapExpr(node.object).name === "window"
      ) {
        const prop = memberPropertyName(node);
        if (prop) globals.add(prop);
      }
      if (
        name === "readNativeShell" &&
        node.type === "ObjectPattern" &&
        Array.isArray(node.properties)
      ) {
        for (const prop of node.properties)
          if (isNode(prop)) fields.add(propertyKeyName(prop) ?? "");
      }
      if (
        name === "isPlatform" &&
        node.type === "BinaryExpression" &&
        node.operator === "===" &&
        isNode(node.left) &&
        isNode(node.right)
      ) {
        const value = staticStringValue(node.right) ?? staticStringValue(node.left);
        if (value) platforms.add(value);
      }
    });
  });
  return { globals, fields, platforms };
}

function assertBridgeDatasets(
  files: ReadonlyMap<string, string>,
  css: string,
  html: string,
  keyboard: AstNode,
) {
  const parse = (file: string) => parseTsModule(file, files.get(file)!).program;
  const platform = parse("src/lib/platform/platform.ts");
  const surface = parse("src/lib/surface.ts");
  const active = parse("src/lib/platform/windowActive.ts");
  const viewport = collectDatasetProps(parse("src/lib/platform/viewport.ts"));
  const native = collectDatasetProps(keyboard);
  const boot = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => parseTsModule("boot.js", m[1] ?? "").program,
  );

  const attr = (name: string) => "data-" + name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
  const selectors = new Map<string, Set<string>>();
  for (const match of css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/\[(data-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?\]/g)) {
    const key = match[1] ?? "";
    const values = selectors.get(key) ?? new Set<string>();
    const value = match[2] ?? match[3] ?? match[4];
    if (value !== undefined) values.add(value);
    selectors.set(key, values);
  }
  const check = (label: string, actual: Set<string> | undefined, allowed: readonly string[]) => {
    expect(actual?.size ?? 0, label).toBeGreaterThan(0);
    for (const value of actual!) expect(allowed, label).toContain(value);
  };
  const compare = (
    prop: string,
    values: readonly string[],
    ...readers: ReturnType<typeof collectDatasetProps>[]
  ) => {
    check(attr(prop), selectors.get(attr(prop)), values);
    for (const reader of readers) check(`dataset.${prop}`, reader.compareValues.get(prop), values);
  };
  expect(collectDatasetProps(parse("src/index.tsx")).writeValues.keys()).toContain("shell");
  compare("shell", bridge.platforms, collectDatasetProps(platform));
  compare(
    "vibrancy",
    [bridge.vibrancy],
    collectDatasetProps(surface),
    collectDatasetProps(...boot),
  );
  compare("nativeKeyboard", [...(native.writeValues.get("nativeKeyboard") ?? [])], viewport);
  compare("keyboardFlying", [...(viewport.writeValues.get("keyboardFlying") ?? [])]);
  expect(viewport.deletes).toContain("keyboardFlying");

  const filters = new Set<string>();
  walk(surface, (node) => {
    if (
      node.type !== "Property" ||
      propertyKeyName(node) !== "attributeFilter" ||
      !isNode(node.value) ||
      !Array.isArray(node.value.elements)
    )
      return;
    for (const item of node.value.elements)
      if (isNode(item)) filters.add(staticStringValue(item) ?? "");
  });
  expect(filters, "MutationObserver attributeFilter").toContain("data-vibrancy");
  const consumed = new Set(selectors.keys());
  for (const prop of [...viewport.all, ...collectDatasetProps(active).all])
    consumed.add(attr(prop));
  walk(active, (node) => {
    const value = staticStringValue(node);
    if (value?.startsWith("data-")) consumed.add(value);
  });
  for (const prop of [...bridge.dataset, ...native.writeValues.keys()])
    expect(consumed, attr(prop)).toContain(attr(prop));
}

describe("native bridge and release assets", () => {
  const sources = readSources(filesUnder("src").filter(isShipped));

  it("keeps native and Homebrew release versions in sync across host-only releases", () => {
    const cargoToml = read("src-tauri/Cargo.toml");
    const cargoPkg =
      /(?:^|\r?\n)\[package\]\r?\n([\s\S]*?)(?=\r?\n\[|$)/.exec(cargoToml)?.[1] ?? "";
    const version = /^version\s*=\s*"([^"]+)"/m.exec(cargoPkg)?.[1];
    if (!version) throw new Error("Missing version in src-tauri/Cargo.toml");
    const files = {
      cargoLock: read("src-tauri/Cargo.lock"),
      projectYml: read("src-tauri/gen/apple/project.yml"),
      infoPlist: read("src-tauri/gen/apple/ren_iOS/Info.plist"),
      homebrewCask: read("packaging/homebrew/ren.rb"),
    };
    expect(
      findVersionMismatches(version, files),
      "Sync Cargo.lock, Apple manifests, and packaging/homebrew/ren.rb with src-tauri/Cargo.toml",
    ).toEqual([]);
    expect(
      findVersionMismatches(version, { ...files, homebrewCask: '  version "0.0.0"\n' }),
    ).toEqual([`packaging/homebrew/ren.rb: expected ${version}, found 0.0.0`]);
  });

  it("keeps advertised commands, local invokes and the native API in sync with the shell", () => {
    const platform = "src/lib/platform/platform.ts";
    const commands = new Set<string>();
    walk(parseTsModule(platform, sources.get(platform)!).program, (node) => {
      if (
        node.type !== "VariableDeclarator" ||
        !isNode(node.id) ||
        node.id.name !== "NATIVE_COMMAND_MAP"
      )
        return;
      if (!isNode(node.init) || !Array.isArray(node.init.properties)) return;
      for (const prop of node.init.properties)
        if (isNode(prop)) commands.add(propertyKeyName(prop) ?? "");
    });
    expect(commands.size).toBeGreaterThan(0);
    expect(commands).toEqual(new Set([...bridge.desktop, ...bridge.mobile]));
    const local: string[] = [];
    const file = "src/lib/platform/shellBridge.ts";
    walk(parseTsModule(file, sources.get(file)!).program, (node) => {
      const arg = callArgument(node, "invoke");
      if (arg) local.push(staticStringValue(arg) ?? "");
    });
    expect(new Set(local)).toEqual(new Set(bridge.local));
    const manifest = createBundleManifest({
      revision: null,
      appVersion: "1",
      now: new Date(0),
      nonce: "test",
    });
    expect(Number.isSafeInteger(manifest.minNativeApi)).toBe(true);
    expect(manifest.minNativeApi).toBeGreaterThan(0);
    expect(bridge.nativeApi).toBeGreaterThanOrEqual(manifest.minNativeApi);
  });

  it("requires a shipped listener for each native event and platform constant", () => {
    const scriptEvents = new Set<string>();
    for (const file of filesUnder("src-tauri/src", /\.js$/)) {
      walk(parseTsModule(file, read(file)).program, (node) => {
        const name = staticStringValue(node);
        if (isNativeEvent(name)) scriptEvents.add(name);
      });
    }
    expect(scriptEvents).toEqual(new Set(bridge.scriptEvents));
    const listeners = nativeListeners(sources);
    expect(listeners.events.size).toBeGreaterThan(0);
    expect(listeners).toEqual({
      events: new Set([...bridge.rustEvents, ...bridge.scriptEvents]),
      raw: [],
      unused: [],
    });
  });

  it("keeps the native global, payload, platforms and dataset consumers in sync", () => {
    const file = "src/lib/platform/platform.ts";
    const tokens = shellTokens(parseTsModule(file, sources.get(file)!).program);
    expect(tokens.globals).toContain(bridge.global);
    expect(tokens.fields).toEqual(new Set(bridge.fields));
    expect(tokens.platforms).toEqual(new Set(bridge.platforms));
    const css = filesUnder("src", /\.css$/)
      .map(read)
      .join("\n");
    const html = read("index.html");
    const keyboard = parseTsModule("keyboard.js", read("src-tauri/src/keyboard.js")).program;
    assertBridgeDatasets(sources, css, html, keyboard);
    expect(() =>
      assertBridgeDatasets(sources, css + '[data-shell="linux"]', html, keyboard),
    ).toThrow("data-shell");
    expect(() =>
      assertBridgeDatasets(
        sources,
        css,
        "<script>root.dataset.vibrancy === true</script>",
        keyboard,
      ),
    ).toThrow("dataset.vibrancy");
    const badSelectors = css.replaceAll('[data-native-keyboard="true"]', "[data-native-keyboard]");
    expect(() => assertBridgeDatasets(sources, badSelectors, html, keyboard)).toThrow(
      "data-native-keyboard",
    );
    const orphan = parseTsModule(
      "keyboard.js",
      read("src-tauri/src/keyboard.js") + "\n;root.dataset.orphanFlag = '1'",
    ).program;
    expect(() => assertBridgeDatasets(sources, css, html, orphan)).toThrow("data-orphan-flag");
  });

  it("keeps runtime Slate chrome/surface colors and unified #000000 boot splash surfaces synced", () => {
    const files = {
      tokensCss: read("src/styles/tokens.css"),
      indexHtml: read("index.html"),
      manifest: read("public/manifest.webmanifest"),
      themeColorTs: read("src/lib/platform/themeColor.ts"),
      tauriConf: read("src-tauri/tauri.conf.json"),
      tauriLibRs: read("src-tauri/src/lib.rs"),
      launchStoryboard: read("src-tauri/gen/apple/LaunchScreen.storyboard"),
    };
    expect(
      findBootColorMismatches(files),
      "Sync runtime Slate --bg-shell/--bg-canvas (index.html, themeColor.ts, SHELL_BG_RGB) and unified #000000 boot/splash surfaces (#ren-boot-splash, manifest.webmanifest, tauri.conf.json, LAUNCH_BG_RGB, LaunchScreen.storyboard) — see docs/DESIGN_SYSTEM.md#color-and-signals",
    ).toEqual([]);
    const badLaunchRs = files.tauriLibRs.replace(
      /(const\s+LAUNCH_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*\(\s*)([^,()]+)(\s*,)/,
      "$11.0 / 255.0$3",
    );
    const badStoryboard = files.launchStoryboard.replace(
      /(<color\b[^>]*key=["']backgroundColor["'][^>]*\bred=["'])[^"']+(["'])/i,
      `$1${1 / 255}$2`,
    );
    const drifted = formatSrgbChannels([1 / 255, 0, 0]);
    expect(
      findBootColorMismatches({
        ...files,
        tauriLibRs: badLaunchRs,
        launchStoryboard: badStoryboard,
      }),
    ).toEqual([
      `src-tauri/src/lib.rs LAUNCH_BG_RGB: expected ${UNIFIED_BOOT_SPLASH_HEX} (unified boot splash), found ${drifted}`,
      `src-tauri/gen/apple/LaunchScreen.storyboard backgroundColor: expected ${UNIFIED_BOOT_SPLASH_HEX} (unified boot splash), found ${drifted}`,
    ]);
  });

  it("keeps public/manifest.webmanifest structure and icon files valid", () => {
    const manifestRaw = read("public/manifest.webmanifest");
    const manifest = JSON.parse(manifestRaw) as {
      id?: unknown;
      scope?: unknown;
      start_url?: unknown;
      icons?: { src?: string; sizes?: unknown; type?: unknown; purpose?: unknown }[];
    };
    expect(manifest.id).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons).toEqual([
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-192-maskable.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
    for (const icon of manifest.icons ?? []) {
      const iconPath = "public/" + (icon.src ?? "").replace(/^\//, "");
      expect(isExistingFile(iconPath), `Missing manifest icon ${icon.src}`).toBe(true);
    }
  });

  it("tracks aliased and namespace listeners, orphaned constants and raw native events", () => {
    expect(
      nativeListeners(
        new Map([
          [
            "src/lib/platform/platform.ts",
            'export const OK = "ren-native-ok", OTHER = "ren-native-other", ORPHAN = "ren-native-orphan";',
          ],
          [
            "src/components/bad.tsx",
            `
        import { OK as alias } from "../lib/platform/platform";
        import * as ns from "../lib/platform/platform";
        window.addEventListener(alias, handler);
        window?.addEventListener(ns.OTHER, handler);
        window.addEventListener("ren-native-raw", handler);
      `,
          ],
        ]),
      ),
    ).toEqual({
      events: new Set(["ren-native-ok", "ren-native-other", "ren-native-raw"]),
      raw: ["src/components/bad.tsx: ren-native-raw"],
      unused: ["src/lib/platform/platform.ts::ORPHAN"],
    });
  });
});
