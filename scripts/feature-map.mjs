import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "vite";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUTPUT_REL_PATH = "docs/FEATURE_MAP.json";

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortUnique = (values) => [...new Set(values)].sort(compareStrings);

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      out[key] = sortDeep(value[key]);
    }
    return out;
  }
  return value;
}

function parseSource(
  rootDir,
  relPath,
  code = fs.readFileSync(path.join(rootDir, relPath), "utf8"),
) {
  const result = parseSync(relPath, code, { lang: relPath.endsWith(".tsx") ? "tsx" : "ts" });
  if (result.errors.length > 0) throw new Error(`feature-map: failed to parse ${relPath}`);
  return result;
}

function unwrapExpr(node) {
  let cur = node;
  while (
    cur &&
    (cur.type === "TSAsExpression" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSTypeAssertion" ||
      cur.type === "TSNonNullExpression" ||
      cur.type === "ParenthesizedExpression")
  ) {
    cur = cur.expression;
  }
  return cur;
}

function readString(node, label) {
  const expr = unwrapExpr(node);
  if (expr?.type === "Literal" && typeof expr.value === "string") return expr.value;
  if (expr?.type === "TemplateLiteral" && expr.expressions.length === 0) {
    return expr.quasis[0]?.value?.cooked ?? "";
  }
  throw new Error(`feature-map: expected string literal for ${label}`);
}

function readObjectEntries(node, label) {
  const obj = unwrapExpr(node);
  if (obj?.type !== "ObjectExpression") {
    throw new Error(`feature-map: expected object expression for ${label}`);
  }
  return obj.properties.map((prop) => {
    if (prop.type !== "Property" || prop.computed) {
      throw new Error(`feature-map: unsupported object entry in ${label}`);
    }
    const key =
      prop.key?.type === "Identifier" ? prop.key.name : readString(prop.key, `${label} key`);
    return [key, unwrapExpr(prop.value)];
  });
}

function findVarInit(program, name, relPath) {
  for (const stmt of program.body ?? []) {
    const decl =
      stmt.type === "VariableDeclaration"
        ? stmt
        : stmt.type === "ExportNamedDeclaration" && stmt.declaration?.type === "VariableDeclaration"
          ? stmt.declaration
          : null;
    for (const item of decl?.declarations ?? []) {
      if (item.id?.type === "Identifier" && item.id.name === name && item.init) {
        return unwrapExpr(item.init);
      }
    }
  }
  throw new Error(`feature-map: missing ${name} in ${relPath}`);
}

function resolveRepoModule(rootDir, fromRelPath, specifier) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), specifier));
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`]) {
    const full = path.join(rootDir, candidate);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return candidate;
  }
  throw new Error(`feature-map: could not resolve module ${specifier} from ${fromRelPath}`);
}

function extractFolderImports(rootDir) {
  const raw = JSON.parse(
    fs.readFileSync(path.join(rootDir, "src/test/contracts/folderImports.json"), "utf8"),
  );
  const allowed = {};
  for (const [folder, deps] of Object.entries(raw.allowed)) {
    allowed[folder] = sortUnique(deps);
  }
  return { allowed, excluded: sortUnique(raw.excluded) };
}

function extractEdgeRoutes(rootDir) {
  const relPath = "src/lib/platform/edgeContract.ts";
  const { program } = parseSource(rootDir, relPath);
  const http = {};
  for (const [key, value] of readObjectEntries(
    findVarInit(program, "EDGE_ROUTES", relPath),
    "EDGE_ROUTES",
  )) {
    const fields = new Map(readObjectEntries(value, `EDGE_ROUTES.${key}`));
    const methodsNode = fields.get("methods");
    const methodNode = fields.get("method");
    const methods = methodsNode
      ? sortUnique(methodsNode.elements.map((el) => readString(el, `EDGE_ROUTES.${key}.methods`)))
      : [readString(methodNode, `EDGE_ROUTES.${key}.method`)];
    http[key] = { methods, path: readString(fields.get("path"), `EDGE_ROUTES.${key}.path`) };
  }
  const ws = {};
  for (const [key, value] of readObjectEntries(
    findVarInit(program, "EDGE_WS_ROUTES", relPath),
    "EDGE_WS_ROUTES",
  )) {
    const fields = new Map(readObjectEntries(value, `EDGE_WS_ROUTES.${key}`));
    ws[key] = { path: readString(fields.get("path"), `EDGE_WS_ROUTES.${key}.path`) };
  }
  return { http, ws };
}

function collectStringConstants(program) {
  const constants = new Map();
  for (const stmt of program.body ?? []) {
    const decl =
      stmt.type === "VariableDeclaration"
        ? stmt
        : stmt.type === "ExportNamedDeclaration" && stmt.declaration?.type === "VariableDeclaration"
          ? stmt.declaration
          : null;
    for (const item of decl?.declarations ?? []) {
      if (item.id?.type !== "Identifier" || !item.init) continue;
      const expr = unwrapExpr(item.init);
      if (expr?.type === "Literal" && typeof expr.value === "string") {
        constants.set(item.id.name, expr.value);
      }
    }
  }
  return constants;
}

function extractDaemonPlugins(rootDir) {
  const configPath = "packages/daemon/packages/server/src/server/ren/config.ts";
  const configParsed = parseSource(rootDir, configPath);
  const values = collectStringConstants(configParsed.program);

  for (const imp of configParsed.module.staticImports ?? []) {
    const specifier = imp.moduleRequest?.value;
    if (typeof specifier !== "string" || !specifier.startsWith("@ren/protocol/ren/")) continue;
    const protocolRel = `packages/daemon/packages/protocol/src/ren/${specifier.slice("@ren/protocol/ren/".length)}.ts`;
    const protocolConstants = collectStringConstants(parseSource(rootDir, protocolRel).program);
    for (const entry of imp.entries ?? []) {
      if (entry.isType || entry.importName?.kind !== "Name") continue;
      const resolved = protocolConstants.get(entry.importName.name);
      if (resolved !== undefined) values.set(entry.localName.value, resolved);
    }
  }

  const resolveIdList = (node, label, arrays) => {
    const arr = unwrapExpr(node);
    if (arr?.type !== "ArrayExpression") {
      throw new Error(`feature-map: expected array expression for ${label}`);
    }
    const items = [];
    for (const el of arr.elements) {
      if (el?.type === "SpreadElement" && el.argument?.type === "Identifier") {
        const spread = arrays.get(el.argument.name);
        if (!spread)
          throw new Error(`feature-map: unresolved spread ${el.argument.name} in ${label}`);
        items.push(...spread);
        continue;
      }
      const expr = unwrapExpr(el);
      if (expr?.type === "Identifier") {
        const resolved = values.get(expr.name);
        if (resolved === undefined) {
          throw new Error(`feature-map: unresolved identifier ${expr.name} in ${label}`);
        }
        items.push(resolved);
      } else {
        items.push(readString(expr, label));
      }
    }
    return sortUnique(items);
  };

  const resolvedArrays = new Map();
  const nativeIds = resolveIdList(
    findVarInit(configParsed.program, "NATIVE_REN_PLUGIN_IDS", configPath),
    "NATIVE_REN_PLUGIN_IDS",
    resolvedArrays,
  );
  resolvedArrays.set("NATIVE_REN_PLUGIN_IDS", nativeIds);
  const reservedIds = resolveIdList(
    findVarInit(configParsed.program, "RESERVED_REN_PLUGIN_IDS", configPath),
    "RESERVED_REN_PLUGIN_IDS",
    resolvedArrays,
  );

  const rpcPath = "packages/daemon/packages/protocol/src/ren/plugin-rpc-schemas.ts";
  const rpcParsed = parseSource(rootDir, rpcPath);
  const rpcMethods = {};
  for (const [pluginId, methodsNode] of readObjectEntries(
    findVarInit(rpcParsed.program, "REN_PLUGIN_RPC_SCHEMAS", rpcPath),
    "REN_PLUGIN_RPC_SCHEMAS",
  )) {
    rpcMethods[pluginId] = sortUnique(
      readObjectEntries(methodsNode, `REN_PLUGIN_RPC_SCHEMAS[${pluginId}]`).map(([m]) => m),
    );
  }

  return { nativeIds, reservedIds, rpcMethods };
}

export function extractSettingsPages(rootDir, registrySource) {
  const tabsPath = "src/lib/settings/settingsTabs.ts";
  const tabsParsed = parseSource(rootDir, tabsPath);
  const settingsCatalogPath = path.join(rootDir, "src/lib/i18n/catalogs/en/settings.json");
  const settingsCatalog = fs.existsSync(settingsCatalogPath)
    ? JSON.parse(fs.readFileSync(settingsCatalogPath, "utf8"))
    : {};
  const metaById = new Map();

  for (const [varName, group] of [
    ["APP_TABS", "app"],
    ["HOST_TABS", "host"],
    ["UTILITY_VIEWS", "utility"],
  ]) {
    const arr = findVarInit(tabsParsed.program, varName, tabsPath);
    if (arr?.type !== "ArrayExpression") {
      throw new Error(`feature-map: expected array for ${varName} in ${tabsPath}`);
    }
    for (const el of arr.elements) {
      const id = readString(el, varName);
      const key = `settings.nav.${id}`;
      const entry = settingsCatalog[key];
      const label = typeof entry === "string" ? entry : entry?.message;
      if (typeof label !== "string") {
        throw new Error(`feature-map: missing settings catalog key "${key}" for ${varName}`);
      }
      metaById.set(id, { group, label });
    }
  }

  const descriptorsPath = "src/components/settings/settingsTabs.tsx";
  const { program, module } = parseSource(rootDir, descriptorsPath, registrySource);
  const components = new Map();
  for (const item of module.staticImports) {
    for (const entry of item.entries) {
      if (!entry.isType && entry.importName.kind === "Default") {
        components.set(entry.localName.value, item.moduleRequest.value);
      }
    }
  }
  const registry = "SETTINGS_PAGE_DESCRIPTORS";
  const pages = {};
  for (const [pageId, value] of readObjectEntries(
    findVarInit(program, registry, descriptorsPath),
    registry,
  )) {
    if (value?.type !== "CallExpression" || value.callee?.name !== "definePage")
      throw new Error(`feature-map: expected definePage for ${registry}.${pageId}`);
    const page = unwrapExpr(value.arguments[1]);
    const specifier = page?.type === "Identifier" && components.get(page.name);
    if (!specifier)
      throw new Error("feature-map: missing page import for " + registry + "." + pageId);
    const meta = metaById.get(pageId);
    if (!meta) throw new Error(`feature-map: page ${pageId} missing from ${tabsPath}`);
    pages[pageId] = {
      group: meta.group,
      label: meta.label,
      module: resolveRepoModule(rootDir, descriptorsPath, specifier),
      scope: meta.group === "host" ? "host" : "app",
    };
  }

  for (const pageId of metaById.keys()) {
    if (!(pageId in pages)) {
      throw new Error(`feature-map: page ${pageId} missing from ${descriptorsPath}`);
    }
  }
  return pages;
}

function extractShellCommands(rootDir) {
  const platformPath = "src/lib/platform/platform.ts";
  const platformParsed = parseSource(rootDir, platformPath);
  const web = sortUnique(
    readObjectEntries(
      findVarInit(platformParsed.program, "NATIVE_COMMAND_MAP", platformPath),
      "NATIVE_COMMAND_MAP",
    ).map(([cmd]) => cmd),
  );

  const rustPath = "src-tauri/src/native.rs";
  const rustSource = fs.readFileSync(path.join(rootDir, rustPath), "utf8");
  const blockRe =
    /#\[cfg\((desktop|mobile)\)\]\s*pub\s+const\s+SHELL_COMMANDS\s*:\s*&\[\s*&str\s*\]\s*=\s*&\[([\s\S]*?)\];/g;
  const targets = { desktop: null, mobile: null };
  for (const match of rustSource.matchAll(blockRe)) {
    const target = match[1];
    if (target === "desktop" || target === "mobile") {
      targets[target] = sortUnique(
        [...(match[2] ?? "").matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]),
      );
    }
  }
  if (!targets.desktop || !targets.mobile) {
    throw new Error(`feature-map: missing desktop/mobile SHELL_COMMANDS in ${rustPath}`);
  }
  return { desktop: targets.desktop, mobile: targets.mobile, web };
}

function extractQaScenarios(rootDir) {
  const indexPath = "scripts/qa-scenarios/index.ts";
  const indexParsed = parseSource(rootDir, indexPath);
  const targetByLocalName = new Map();
  for (const imp of indexParsed.module.staticImports ?? []) {
    const spec = imp.moduleRequest?.value;
    if (typeof spec !== "string") continue;
    for (const entry of imp.entries ?? []) {
      if (!entry.isType && entry.importName?.kind === "Name") {
        targetByLocalName.set(entry.localName.value, {
          exportName: entry.importName.name,
          file: resolveRepoModule(rootDir, indexPath, spec),
        });
      }
    }
  }
  const listNode = findVarInit(indexParsed.program, "QA_SCENARIOS", indexPath);
  const scenarios = {};
  for (const el of listNode.elements) {
    const ref = targetByLocalName.get(unwrapExpr(el).name);
    if (!ref) throw new Error(`feature-map: unresolved QA scenario in ${indexPath}`);
    const parsed = parseSource(rootDir, ref.file);
    const obj = findVarInit(parsed.program, ref.exportName, ref.file);
    const fields = new Map(readObjectEntries(obj, `${ref.file}:${ref.exportName}`));
    const name = readString(fields.get("name"), `${ref.file}:name`);
    scenarios[name] = {
      description: readString(fields.get("description"), `${ref.file}:description`),
      file: ref.file,
      preset: readString(fields.get("preset"), `${ref.file}:preset`),
    };
  }
  return scenarios;
}

const PASCAL_COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*[a-z]/;

function isComponentVariableInit(init) {
  return (
    init?.type === "ArrowFunctionExpression" ||
    init?.type === "FunctionExpression" ||
    init?.type === "CallExpression"
  );
}

export function collectUiComponents(rootDir) {
  const uiFiles = fs
    .globSync("src/components/ui/**/*.tsx", { cwd: rootDir })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !file.endsWith(".test.tsx"))
    .sort(compareStrings);
  const components = new Map();

  for (const file of uiFiles) {
    const add = (name) => {
      const previous = components.get(name);
      if (previous && previous !== file) {
        throw new Error(`Duplicate UI export ${name} in ${previous} and ${file}`);
      }
      components.set(name, file);
    };
    const { program } = parseSource(rootDir, file);
    const localFunctions = new Map();
    for (const stmt of program.body ?? []) {
      if (stmt.type === "FunctionDeclaration" && stmt.id?.name) {
        localFunctions.set(stmt.id.name, stmt);
      } else if (stmt.type === "VariableDeclaration") {
        for (const decl of stmt.declarations ?? []) {
          if (decl.id?.type === "Identifier" && isComponentVariableInit(decl.init)) {
            localFunctions.set(decl.id.name, decl.init);
          }
        }
      }
    }

    for (const stmt of program.body ?? []) {
      if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === "FunctionDeclaration" && decl.id?.name && /^[A-Z]/.test(decl.id.name)) {
          add(decl.id.name);
        } else if (decl.type === "VariableDeclaration") {
          for (const varDecl of decl.declarations ?? []) {
            if (
              varDecl.id?.type === "Identifier" &&
              PASCAL_COMPONENT_NAME.test(varDecl.id.name) &&
              isComponentVariableInit(varDecl.init)
            ) {
              add(varDecl.id.name);
            }
          }
        }
      } else if (
        stmt.type === "ExportNamedDeclaration" &&
        stmt.specifiers?.length &&
        !stmt.source
      ) {
        for (const spec of stmt.specifiers) {
          if (spec.exportKind === "type") continue;
          const localName = spec.local?.name;
          const exportedName = spec.exported?.name ?? spec.exported?.value;
          const targetFn = localName ? localFunctions.get(localName) : null;
          if (targetFn && exportedName && PASCAL_COMPONENT_NAME.test(exportedName)) {
            add(exportedName);
          }
        }
      } else if (stmt.type === "ExportDefaultDeclaration" && stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === "FunctionDeclaration") {
          const compName = decl.id?.name ?? path.basename(file, ".tsx");
          if (/^[A-Z]/.test(compName)) {
            add(compName);
          }
        } else if (decl.type === "Identifier") {
          const targetFn = localFunctions.get(decl.name);
          if (targetFn && PASCAL_COMPONENT_NAME.test(decl.name)) {
            add(decl.name);
          }
        }
      }
    }
  }

  const covered = new Set(components.values());
  for (const file of uiFiles) {
    if (!covered.has(file)) throw new Error("feature-map: no UI export in " + file);
  }
  return components;
}

function extractContractTests(rootDir) {
  const dir = path.join(rootDir, "src/test/contracts");
  return fs
    .readdirSync(dir, { encoding: "utf8" })
    .filter((entry) => /\.test\.tsx?$/.test(entry))
    .map((entry) => `src/test/contracts/${entry}`)
    .sort(compareStrings);
}

export function buildFeatureMap(rootDir = ROOT) {
  return sortDeep({
    contractTests: extractContractTests(rootDir),
    daemonPlugins: extractDaemonPlugins(rootDir),
    edgeRoutes: extractEdgeRoutes(rootDir),
    folderImports: extractFolderImports(rootDir),
    qaScenarios: extractQaScenarios(rootDir),
    settingsPages: extractSettingsPages(rootDir),
    shellCommands: extractShellCommands(rootDir),
    uiPrimitives: Object.fromEntries(collectUiComponents(rootDir)),
  });
}

export function formatFeatureMap(map) {
  return `${JSON.stringify(sortDeep(map), null, 2)}\n`;
}

export function checkFeatureMap(rootDir = ROOT, actualOverride) {
  const expected = formatFeatureMap(buildFeatureMap(rootDir));
  const outPath = path.join(rootDir, OUTPUT_REL_PATH);
  const actual =
    actualOverride !== undefined
      ? actualOverride
      : fs.existsSync(outPath)
        ? fs.readFileSync(outPath, "utf8")
        : null;
  return { ok: actual === expected, expected, actual };
}

export function parseFeatureMapArgs(argv) {
  if (argv.length === 0) return { check: false };
  if (argv.length === 1 && argv[0] === "--check") return { check: true };
  throw new Error("usage: node scripts/feature-map.mjs [--check]");
}

function main() {
  const { check } = parseFeatureMapArgs(process.argv.slice(2));
  const outPath = path.join(ROOT, OUTPUT_REL_PATH);
  if (check) {
    const result = checkFeatureMap(ROOT);
    if (!result.ok) {
      console.error(
        `feature-map: ${OUTPUT_REL_PATH} is out of date. Run "pnpm run feature-map" to regenerate it.`,
      );
      process.exit(1);
    }
    console.log(`feature-map: ${OUTPUT_REL_PATH} is up to date.`);
    return;
  }
  fs.writeFileSync(outPath, formatFeatureMap(buildFeatureMap(ROOT)), "utf8");
  console.log(`feature-map: wrote ${OUTPUT_REL_PATH}`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main();
