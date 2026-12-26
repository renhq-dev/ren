import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "vite";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUTPUT_REL_PATH = "docs/FEATURE_MAP.json";

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sortUnique(values) {
  return [...new Set(values)].sort(compareStrings);
}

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

function parseSource(rootDir, relPath) {
  const fullPath = path.join(rootDir, relPath);
  const code = fs.readFileSync(fullPath, "utf8");
  const lang = relPath.endsWith(".tsx") ? "tsx" : "ts";
  const result = parseSync(relPath, code, { lang });
  if (result.errors.length > 0) {
    throw new Error(`feature-map: failed to parse ${relPath}`);
  }
  return result;
}

function unwrapExpr(node) {
  let current = node;
  while (
    current &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "ParenthesizedExpression")
  ) {
    current = current.expression;
  }
  return current;
}

function readString(node, label) {
  const expr = unwrapExpr(node);
  if (expr?.type === "Literal" && typeof expr.value === "string") {
    return expr.value;
  }
  if (expr?.type === "TemplateLiteral" && expr.expressions.length === 0) {
    return expr.quasis[0]?.value?.cooked ?? "";
  }
  throw new Error(`feature-map: expected string literal for ${label}`);
}

function readPropertyKey(prop, label) {
  if (prop.type !== "Property") {
    throw new Error(`feature-map: unsupported object entry ${prop.type} in ${label}`);
  }
  if (!prop.computed && prop.key?.type === "Identifier") {
    return prop.key.name;
  }
  if (!prop.computed) {
    return readString(prop.key, `${label} key`);
  }
  throw new Error(`feature-map: unsupported computed key in ${label}`);
}

function findVarInit(program, name, relPath) {
  for (const stmt of program.body ?? []) {
    const decl =
      stmt.type === "VariableDeclaration"
        ? stmt
        : stmt.type === "ExportNamedDeclaration" && stmt.declaration?.type === "VariableDeclaration"
          ? stmt.declaration
          : null;
    if (!decl) continue;
    for (const item of decl.declarations ?? []) {
      if (item.id?.type === "Identifier" && item.id.name === name && item.init) {
        return unwrapExpr(item.init);
      }
    }
  }
  throw new Error(`feature-map: missing ${name} in ${relPath}`);
}

function readObjectEntries(node, label) {
  const obj = unwrapExpr(node);
  if (obj?.type !== "ObjectExpression") {
    throw new Error(`feature-map: expected object expression for ${label}`);
  }
  return obj.properties.map((prop) => [readPropertyKey(prop, label), unwrapExpr(prop.value)]);
}

function readStringArray(node, label) {
  const arr = unwrapExpr(node);
  if (arr?.type !== "ArrayExpression") {
    throw new Error(`feature-map: expected array expression for ${label}`);
  }
  return arr.elements.map((el, index) => readString(el, `${label}[${index}]`));
}

function extractFolderImports(rootDir) {
  const relPath = "src/test/contracts/repoContracts.test.ts";
  const { program } = parseSource(rootDir, relPath);
  const allowed = {};
  for (const [folder, value] of readObjectEntries(
    findVarInit(program, "FOLDER_IMPORTS", relPath),
    "FOLDER_IMPORTS",
  )) {
    allowed[folder] = sortUnique(readStringArray(value, `FOLDER_IMPORTS[${folder}]`));
  }
  const excludedInit = findVarInit(program, "FOLDER_IMPORTS_EXCLUDED", relPath);
  if (
    excludedInit?.type !== "NewExpression" ||
    excludedInit.callee?.type !== "Identifier" ||
    excludedInit.callee.name !== "Set" ||
    excludedInit.arguments.length !== 1
  ) {
    throw new Error(`feature-map: expected Set(...) for FOLDER_IMPORTS_EXCLUDED in ${relPath}`);
  }
  const excluded = sortUnique(
    readStringArray(excludedInit.arguments[0], "FOLDER_IMPORTS_EXCLUDED"),
  );
  return { allowed, excluded };
}

function extractEdgeRoutes(rootDir) {
  const relPath = "src/lib/platform/edgeContract.ts";
  const { program } = parseSource(rootDir, relPath);
  const http = {};
  for (const [routeKey, value] of readObjectEntries(
    findVarInit(program, "EDGE_ROUTES", relPath),
    "EDGE_ROUTES",
  )) {
    const fields = Object.fromEntries(readObjectEntries(value, `EDGE_ROUTES.${routeKey}`));
    const routePath = readString(fields.path, `EDGE_ROUTES.${routeKey}.path`);
    const methods = fields.methods
      ? sortUnique(readStringArray(fields.methods, `EDGE_ROUTES.${routeKey}.methods`))
      : [readString(fields.method, `EDGE_ROUTES.${routeKey}.method`)];
    http[routeKey] = { methods, path: routePath };
  }
  const ws = {};
  for (const [routeKey, value] of readObjectEntries(
    findVarInit(program, "EDGE_WS_ROUTES", relPath),
    "EDGE_WS_ROUTES",
  )) {
    const fields = Object.fromEntries(readObjectEntries(value, `EDGE_WS_ROUTES.${routeKey}`));
    ws[routeKey] = { path: readString(fields.path, `EDGE_WS_ROUTES.${routeKey}.path`) };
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
    if (!decl) continue;
    for (const item of decl.declarations ?? []) {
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
        if (!spread) {
          throw new Error(`feature-map: unresolved spread ${el.argument.name} in ${label}`);
        }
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
        continue;
      }
      items.push(readString(expr, label));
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
      readObjectEntries(methodsNode, `REN_PLUGIN_RPC_SCHEMAS[${pluginId}]`).map(
        ([method]) => method,
      ),
    );
  }

  return { nativeIds, reservedIds, rpcMethods };
}

function extractDynamicImportSpecifier(node) {
  const expr = unwrapExpr(node);
  const body =
    expr?.type === "ArrowFunctionExpression" || expr?.type === "FunctionExpression"
      ? unwrapExpr(expr.body)
      : expr;
  if (body?.type === "ImportExpression") {
    return readString(body.source, "dynamic import");
  }
  return null;
}

function resolveRepoModule(rootDir, fromRelPath, specifier) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), specifier));
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`]) {
    if (
      fs.existsSync(path.join(rootDir, candidate)) &&
      fs.statSync(path.join(rootDir, candidate)).isFile()
    ) {
      return candidate;
    }
  }
  throw new Error(`feature-map: could not resolve module ${specifier} from ${fromRelPath}`);
}

function extractSettingsPages(rootDir) {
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
      const fields = Object.fromEntries(readObjectEntries(el, `${varName} entry`));
      const id = readString(fields.id, `${varName}.id`);
      let label;
      if (fields.labelKey) {
        const key = readString(fields.labelKey, `${varName}.labelKey`);
        const entry = settingsCatalog[key];
        const resolved = typeof entry === "string" ? entry : entry?.message;
        if (typeof resolved !== "string") {
          throw new Error(`feature-map: missing settings catalog key "${key}" for ${varName}`);
        }
        label = resolved;
      } else {
        label = readString(fields.label, `${varName}.label`);
      }
      metaById.set(id, { group, label });
    }
  }

  const descriptorsPath = "src/components/settings/settingsTabs.tsx";
  const descriptorsParsed = parseSource(rootDir, descriptorsPath);
  const loaders = new Map();
  for (const stmt of descriptorsParsed.program.body ?? []) {
    const decl =
      stmt.type === "VariableDeclaration"
        ? stmt
        : stmt.type === "ExportNamedDeclaration" && stmt.declaration?.type === "VariableDeclaration"
          ? stmt.declaration
          : null;
    if (!decl) continue;
    for (const item of decl.declarations ?? []) {
      if (item.id?.type !== "Identifier" || !item.init) continue;
      const spec = extractDynamicImportSpecifier(item.init);
      if (spec) loaders.set(item.id.name, spec);
    }
  }

  const pages = {};
  for (const [pageId, value] of readObjectEntries(
    findVarInit(descriptorsParsed.program, "SETTINGS_PAGE_DESCRIPTORS", descriptorsPath),
    "SETTINGS_PAGE_DESCRIPTORS",
  )) {
    if (value?.type !== "CallExpression" || value.callee?.type !== "Identifier") {
      throw new Error(
        `feature-map: expected define*Page call for SETTINGS_PAGE_DESCRIPTORS.${pageId}`,
      );
    }
    const helper = value.callee.name;
    const scope = helper === "defineAppPage" ? "app" : helper === "defineHostPage" ? "host" : null;
    if (!scope) {
      throw new Error(`feature-map: unexpected settings page helper ${helper} for ${pageId}`);
    }
    const loaderArg = unwrapExpr(value.arguments[2]);
    const specifier =
      loaderArg?.type === "Identifier"
        ? loaders.get(loaderArg.name)
        : extractDynamicImportSpecifier(loaderArg);
    if (!specifier) {
      throw new Error(`feature-map: missing loader import for SETTINGS_PAGE_DESCRIPTORS.${pageId}`);
    }
    const meta = metaById.get(pageId);
    if (!meta) {
      throw new Error(`feature-map: page ${pageId} missing from ${tabsPath}`);
    }
    pages[pageId] = {
      group: meta.group,
      label: meta.label,
      module: resolveRepoModule(rootDir, descriptorsPath, specifier),
      scope,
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
    const body = match[2] ?? "";
    if (target === "desktop" || target === "mobile") {
      targets[target] = sortUnique([...body.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]));
    }
  }
  if (!targets.desktop || !targets.mobile) {
    throw new Error(`feature-map: missing desktop/mobile SHELL_COMMANDS in ${rustPath}`);
  }

  return {
    desktop: targets.desktop,
    mobile: targets.mobile,
    web,
  };
}

function extractQaScenarios(rootDir) {
  const indexPath = "scripts/qa-scenarios/index.ts";
  const indexParsed = parseSource(rootDir, indexPath);
  const importMap = new Map();
  for (const imp of indexParsed.module.staticImports ?? []) {
    const specifier = imp.moduleRequest?.value;
    if (typeof specifier !== "string") continue;
    for (const entry of imp.entries ?? []) {
      if (entry.isType || entry.importName?.kind !== "Name") continue;
      importMap.set(entry.localName.value, {
        exportedName: entry.importName.name,
        file: resolveRepoModule(rootDir, indexPath, specifier),
      });
    }
  }

  const listNode = findVarInit(indexParsed.program, "QA_SCENARIOS", indexPath);
  if (listNode?.type !== "ArrayExpression") {
    throw new Error(`feature-map: expected array for QA_SCENARIOS in ${indexPath}`);
  }

  const scenarios = {};
  for (const el of listNode.elements) {
    const expr = unwrapExpr(el);
    if (expr?.type !== "Identifier") {
      throw new Error(`feature-map: expected scenario identifier in QA_SCENARIOS`);
    }
    const target = importMap.get(expr.name);
    if (!target) {
      throw new Error(`feature-map: unresolved QA scenario import ${expr.name}`);
    }
    const scenarioParsed = parseSource(rootDir, target.file);
    const fields = Object.fromEntries(
      readObjectEntries(
        findVarInit(scenarioParsed.program, target.exportedName, target.file),
        `${target.file}:${target.exportedName}`,
      ),
    );
    const name = readString(fields.name, `${target.file}.name`);
    scenarios[name] = {
      description: readString(fields.description, `${target.file}.description`),
      file: target.file,
      preset: readString(fields.preset, `${target.file}.preset`),
    };
  }
  return scenarios;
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
  return {
    ok: actual === expected,
    expected,
    actual,
  };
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
  const output = formatFeatureMap(buildFeatureMap(ROOT));
  fs.writeFileSync(outPath, output, "utf8");
  console.log(`feature-map: wrote ${OUTPUT_REL_PATH}`);
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main();
}
