import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "vite";

function isNode(value) {
  return Boolean(value) && typeof value === "object" && typeof value.type === "string";
}

function walk(node, visit) {
  if (!isNode(node)) return;
  visit(node);
  for (const val of Object.values(node)) {
    if (Array.isArray(val)) {
      for (const item of val) walk(item, visit);
    } else {
      walk(val, visit);
    }
  }
}

function listFiles(dir, prefix, predicate) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter(predicate)
    .map((entry) => `${prefix}/${entry}`)
    .sort((a, b) => a.localeCompare(b));
}

function parseTsx(file, code) {
  const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
  if (result.errors.length > 0) throw new Error(`${file} does not parse`);
  return result;
}

const UI_CATALOG_INTERNAL_HELPER_ALLOWLIST = new Set([
  "CompactArmedButton",
  "DeepSeekMark",
  "GeminiMark",
  "GlyphSlot",
  "GrokMark",
  "MediaViewerDialog",
  "Lettermark",
  "LocationFormView",
  "MistralMark",
  "QwenMark",
  "WaitingGlyph",
]);

const PASCAL_COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*[a-z]/;

function isComponentVariableInit(init) {
  return (
    init?.type === "ArrowFunctionExpression" ||
    init?.type === "FunctionExpression" ||
    init?.type === "CallExpression"
  );
}

function collectUiComponents(rootDir) {
  const uiDir = path.join(rootDir, "src/components/ui");
  const uiFiles = listFiles(
    uiDir,
    "src/components/ui",
    (entry) => entry.endsWith(".tsx") && !entry.endsWith(".test.tsx"),
  );
  const components = new Map();

  for (const file of uiFiles) {
    const code = fs.readFileSync(path.join(rootDir, file), "utf8");
    const { program } = parseTsx(file, code);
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
          components.set(`${file}#${decl.id.name}`, { file, name: decl.id.name });
        } else if (decl.type === "VariableDeclaration") {
          for (const varDecl of decl.declarations ?? []) {
            if (
              varDecl.id?.type === "Identifier" &&
              PASCAL_COMPONENT_NAME.test(varDecl.id.name) &&
              isComponentVariableInit(varDecl.init)
            ) {
              components.set(`${file}#${varDecl.id.name}`, { file, name: varDecl.id.name });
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
            components.set(`${file}#${exportedName}`, { file, name: exportedName });
          }
        }
      } else if (stmt.type === "ExportDefaultDeclaration" && stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === "FunctionDeclaration") {
          const compName = decl.id?.name ?? path.basename(file, ".tsx");
          if (/^[A-Z]/.test(compName)) {
            components.set(`${file}#default`, { file, name: compName });
          }
        } else if (decl.type === "Identifier") {
          const targetFn = localFunctions.get(decl.name);
          if (targetFn && PASCAL_COMPONENT_NAME.test(decl.name)) {
            components.set(`${file}#default`, { file, name: decl.name });
          }
        }
      }
    }
  }

  return components;
}

export function stripMarkdownFences(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let fenceChar = null;
  let fenceLen = 0;
  for (const line of lines) {
    if (!fenceChar) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open?.[1]) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      out.push(line);
    } else if (new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`).test(line)) {
      fenceChar = null;
      fenceLen = 0;
    }
  }
  return out.join("\n");
}

function extractPrimitivesCatalogSection(markdown) {
  const clean = stripMarkdownFences(markdown);
  const start = /^##[ \t]+Primitives Catalog[ \t]*$/m.exec(clean);
  if (!start) return "";
  const rest = clean.slice(start.index + start[0].length);
  const nextHeading = /^##{1,2}[ \t]+/m.exec(rest);
  return nextHeading ? rest.slice(0, nextHeading.index) : rest;
}

function auditPrimitiveCatalog(
  components,
  designDocMarkdown,
  allowlist = UI_CATALOG_INTERNAL_HELPER_ALLOWLIST,
) {
  const section = extractPrimitivesCatalogSection(designDocMarkdown);
  const cataloged = new Set(
    [...section.matchAll(/`([A-Z][A-Za-z0-9]*)`/g)].map((match) => match[1]),
  );
  const entries = (components instanceof Map ? [...components.values()] : [...components]).sort(
    (a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file),
  );
  const exportedNames = new Set(entries.map((entry) => entry.name));

  let catalogedCount = 0;
  let allowlistedCount = 0;
  const uncataloged = [];

  for (const entry of entries) {
    if (cataloged.has(entry.name)) {
      catalogedCount += 1;
    } else if (allowlist.has(entry.name)) {
      allowlistedCount += 1;
    } else {
      uncataloged.push({ component: entry.name, file: entry.file });
    }
  }

  const staleAllowlist = [];
  for (const name of [...allowlist].sort((a, b) => a.localeCompare(b))) {
    if (!exportedNames.has(name)) {
      staleAllowlist.push(`${name} (not exported from src/components/ui/)`);
    } else if (cataloged.has(name)) {
      staleAllowlist.push(`${name} (already in Primitives Catalog)`);
    }
  }

  return {
    totalExports: entries.length,
    catalogedCount,
    allowlistedCount,
    uncataloged,
    staleAllowlist,
  };
}

function analyzeRawButtons(rootDir) {
  const srcDir = path.join(rootDir, "src");
  const prodTsxFiles = listFiles(
    srcDir,
    "src",
    (entry) =>
      entry.endsWith(".tsx") &&
      !entry.endsWith(".test.tsx") &&
      !entry.startsWith("components/design/") &&
      !entry.startsWith("components/ui/"),
  );

  const rawButtonByFile = new Map();
  for (const file of prodTsxFiles) {
    const code = fs.readFileSync(path.join(rootDir, file), "utf8");
    if (!/<\s*button\b/.test(code)) continue;
    const { program } = parseTsx(file, code);
    walk(program, (node) => {
      if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
      if (node.name.type === "JSXIdentifier" && node.name.name === "button") {
        rawButtonByFile.set(file, (rawButtonByFile.get(file) ?? 0) + 1);
      }
    });
  }

  const files = [...rawButtonByFile.entries()]
    .map(([file, count]) => ({ file, count }))
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  const total = files.reduce((sum, item) => sum + item.count, 0);
  return { total, fileCount: files.length, files };
}

function analyzeCssInvariantAllowlists(rootDir) {
  const candidates = [
    "src/styles/cssInvariants.test.ts",
    ...listFiles(
      path.join(rootDir, "src/styles/cssInvariants"),
      "src/styles/cssInvariants",
      (entry) => entry.endsWith(".ts"),
    ),
  ].filter((file) => fs.existsSync(path.join(rootDir, file)));
  const allowlists = [];

  for (const file of candidates) {
    const code = fs.readFileSync(path.join(rootDir, file), "utf8");
    const { program } = parseTsx(file, code);
    walk(program, (node) => {
      if (node.type !== "VariableDeclarator") return;
      if (node.id?.type !== "Identifier" || !node.id.name.endsWith("ALLOWLIST")) return;
      if (node.init?.type !== "NewExpression" || node.init.callee?.name !== "Set") return;
      let entries = node.init.arguments[0];
      if (!entries) {
        allowlists.push({ name: node.id.name, count: 0 });
        return;
      }
      while (
        ["TSAsExpression", "TSSatisfiesExpression", "ParenthesizedExpression"].includes(
          entries.type,
        )
      ) {
        entries = entries.expression;
      }
      if (
        entries.type !== "ArrayExpression" ||
        entries.elements.some((el) => el?.type === "SpreadElement")
      ) {
        throw new Error(`${file}: cannot count ${node.id.name}, use an explicit array`);
      }
      allowlists.push({ name: node.id.name, count: entries.elements.length });
    });
  }

  allowlists.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const totalEntries = allowlists.reduce((sum, item) => sum + item.count, 0);
  return { totalLists: allowlists.length, totalEntries, allowlists };
}

export function auditDesignSystem(rootDir) {
  const components = collectUiComponents(rootDir);
  const rawButtons = analyzeRawButtons(rootDir);
  const allowlists = analyzeCssInvariantAllowlists(rootDir);
  const designDocPath = path.join(rootDir, "docs/DESIGN_SYSTEM.md");
  const designDoc = fs.existsSync(designDocPath) ? fs.readFileSync(designDocPath, "utf8") : "";
  const primitiveCatalog = auditPrimitiveCatalog(components, designDoc);
  return {
    uiComponentCount: components.size,
    rawButtons,
    cssInvariantAllowlists: allowlists,
    primitiveCatalog,
  };
}

function printReport(report) {
  console.log("Design System Drift Audit");
  console.log("=========================");

  console.log(
    `\n1. Raw <button> outside src/components/ui/ (${report.rawButtons.total} across ${report.rawButtons.fileCount} files)`,
  );
  for (const item of report.rawButtons.files) {
    console.log(`  - ${String(item.count).padStart(2, " ")}  ${item.file}`);
  }

  console.log(
    `\n2. CSS invariant *ALLOWLIST sizes (${report.cssInvariantAllowlists.totalEntries} entries across ${report.cssInvariantAllowlists.totalLists} lists)`,
  );
  for (const item of report.cssInvariantAllowlists.allowlists) {
    console.log(`  - ${String(item.count).padStart(2, " ")}  ${item.name}`);
  }

  const catalog = report.primitiveCatalog;
  console.log(
    `\n3. Public src/components/ui/ primitive catalog (${catalog.catalogedCount} cataloged, ${catalog.allowlistedCount} internal allowlisted, ${catalog.uncataloged.length} uncataloged, ${catalog.staleAllowlist.length} stale allowlist)`,
  );
  if (catalog.uncataloged.length === 0 && catalog.staleAllowlist.length === 0) {
    console.log("  (none)");
  } else {
    for (const item of catalog.uncataloged) {
      console.log(`  - uncataloged: ${item.component} (${item.file})`);
    }
    for (const entry of catalog.staleAllowlist) {
      console.log(`  - stale allowlist: ${entry}`);
    }
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const dirArg = args.find((arg) => !arg.startsWith("-"));
  const rootDir = path.resolve(dirArg ?? process.cwd());
  const report = auditDesignSystem(rootDir);

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }

  const hasCatalogViolations =
    report.primitiveCatalog.uncataloged.length > 0 ||
    report.primitiveCatalog.staleAllowlist.length > 0;
  if (hasCatalogViolations) {
    process.exit(1);
  }
}
