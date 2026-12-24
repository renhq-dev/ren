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

function propertyKeyName(key) {
  if (!isNode(key)) return null;
  if (key.type === "Identifier" && typeof key.name === "string") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
}

function collectStringLiterals(typeNode, typeMap, seen = new Set()) {
  if (!isNode(typeNode)) return { literals: new Set(), hasNonLiteral: true };
  if (typeNode.type === "TSParenthesizedType") {
    return collectStringLiterals(typeNode.typeAnnotation, typeMap, seen);
  }
  if (typeNode.type === "TSLiteralType") {
    if (typeNode.literal?.type === "Literal" && typeof typeNode.literal.value === "string") {
      return { literals: new Set([typeNode.literal.value]), hasNonLiteral: false };
    }
    return { literals: new Set(), hasNonLiteral: true };
  }
  if (typeNode.type === "TSUndefinedKeyword" || typeNode.type === "TSNullKeyword") {
    return { literals: new Set(), hasNonLiteral: false };
  }
  if (typeNode.type === "TSUnionType") {
    const literals = new Set();
    let hasNonLiteral = false;
    for (const member of typeNode.types ?? []) {
      const sub = collectStringLiterals(member, typeMap, seen);
      for (const lit of sub.literals) literals.add(lit);
      if (sub.hasNonLiteral) hasNonLiteral = true;
    }
    return { literals, hasNonLiteral };
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier") {
    const name = typeNode.typeName.name;
    const target = typeMap.get(name);
    if (target?.type === "TSTypeAliasDeclaration" && !seen.has(name)) {
      const nextSeen = new Set(seen);
      nextSeen.add(name);
      return collectStringLiterals(target.typeAnnotation, typeMap, nextSeen);
    }
  }
  return { literals: new Set(), hasNonLiteral: true };
}

function mergePropSpec(map, name, info) {
  const prev = map.get(name);
  if (!prev) {
    map.set(name, {
      literals: new Set(info.literals),
      hasNonLiteral: info.hasNonLiteral,
    });
    return;
  }
  for (const lit of info.literals) prev.literals.add(lit);
  prev.hasNonLiteral = prev.hasNonLiteral || info.hasNonLiteral;
}

function resolvePropsFromType(typeNode, typeMap, seen = new Set()) {
  const props = new Map();
  if (!isNode(typeNode)) return props;

  if (typeNode.type === "TSParenthesizedType") {
    return resolvePropsFromType(typeNode.typeAnnotation, typeMap, seen);
  }
  if (typeNode.type === "TSTypeLiteral") {
    for (const member of typeNode.members ?? []) {
      if (member.type !== "TSPropertySignature") continue;
      const name = propertyKeyName(member.key);
      if (!name || name === "children" || name === "class" || name === "ref") continue;
      if (name.startsWith("aria-") || name.startsWith("data-")) continue;
      const typeAnn = member.typeAnnotation?.typeAnnotation;
      const info = collectStringLiterals(typeAnn, typeMap);
      mergePropSpec(props, name, info);
    }
    return props;
  }
  if (typeNode.type === "TSIntersectionType" || typeNode.type === "TSUnionType") {
    for (const part of typeNode.types ?? []) {
      const sub = resolvePropsFromType(part, typeMap, seen);
      for (const [k, v] of sub) mergePropSpec(props, k, v);
    }
    return props;
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier") {
    const name = typeNode.typeName.name;
    if (seen.has(name)) return props;
    const target = typeMap.get(name);
    if (!target) return props;
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    if (target.type === "TSTypeAliasDeclaration") {
      return resolvePropsFromType(target.typeAnnotation, typeMap, nextSeen);
    }
    if (target.type === "TSInterfaceDeclaration") {
      for (const ext of target.extends ?? []) {
        if (ext.expression?.type === "Identifier") {
          const base = resolvePropsFromType(
            { type: "TSTypeReference", typeName: ext.expression },
            typeMap,
            nextSeen,
          );
          for (const [k, v] of base) mergePropSpec(props, k, v);
        }
      }
      for (const member of target.body?.body ?? []) {
        if (member.type !== "TSPropertySignature") continue;
        const propName = propertyKeyName(member.key);
        if (!propName || propName === "children" || propName === "class" || propName === "ref") {
          continue;
        }
        if (propName.startsWith("aria-") || propName.startsWith("data-")) continue;
        const typeAnn = member.typeAnnotation?.typeAnnotation;
        const info = collectStringLiterals(typeAnn, typeMap);
        mergePropSpec(props, propName, info);
      }
    }
  }
  return props;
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
    const typeMap = new Map();
    for (const stmt of program.body ?? []) {
      const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
      if (
        (decl?.type === "TSTypeAliasDeclaration" || decl?.type === "TSInterfaceDeclaration") &&
        decl.id?.name
      ) {
        typeMap.set(decl.id.name, decl);
      }
    }
    for (const stmt of program.body ?? []) {
      if (stmt.type !== "ExportNamedDeclaration" || !stmt.declaration) continue;
      const decl = stmt.declaration;
      if (decl.type !== "FunctionDeclaration" || !decl.id?.name) continue;
      const compName = decl.id.name;
      if (!/^[A-Z]/.test(compName)) continue;
      const firstParam = decl.params?.[0];
      const paramType = firstParam?.typeAnnotation?.typeAnnotation;
      const propSpecs = resolvePropsFromType(paramType, typeMap);
      const unionProps = new Map();
      const declaredProps = new Set();
      for (const [propName, spec] of propSpecs) {
        declaredProps.add(propName);
        if (!spec.hasNonLiteral && spec.literals.size >= 2) {
          unionProps.set(
            propName,
            [...spec.literals].sort((a, b) => a.localeCompare(b)),
          );
        }
      }
      const unionDefaults = new Map();
      if (unionProps.size > 0) {
        walk(decl.body, (n) => {
          if (n.type !== "LogicalExpression" || n.operator !== "??") return;
          if (n.right?.type !== "Literal" || typeof n.right.value !== "string") return;
          if (n.left?.type !== "MemberExpression" || n.left.computed) return;
          const obj = n.left.object?.type === "Identifier" ? n.left.object.name : null;
          const prop = n.left.property?.type === "Identifier" ? n.left.property.name : null;
          if ((obj !== "local" && obj !== "props") || !prop) return;
          const allowed = unionProps.get(prop);
          if (allowed?.includes(n.right.value) && !unionDefaults.has(prop)) {
            unionDefaults.set(prop, n.right.value);
          }
        });
      }
      components.set(`${file}#${compName}`, {
        file,
        name: compName,
        declaredProps,
        unionProps,
        unionDefaults,
      });
    }
  }

  return components;
}

function resolveImportToFile(rootDir, fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const clean = spec.split("?")[0];
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), clean));
  for (const candidate of [`${base}.tsx`, `${base}.ts`, base]) {
    const abs = path.join(rootDir, candidate);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return candidate;
  }
  return null;
}

function extractExprStringLiterals(expr) {
  if (!isNode(expr)) return { literals: [], dynamic: true };
  if (expr.type === "Literal" && typeof expr.value === "string") {
    return { literals: [expr.value], dynamic: false };
  }
  if (expr.type === "TemplateLiteral" && (expr.expressions?.length ?? 0) === 0) {
    return { literals: [expr.quasis?.[0]?.value?.cooked ?? ""], dynamic: false };
  }
  if (expr.type === "ParenthesizedExpression" || expr.type === "TSAsExpression") {
    return extractExprStringLiterals(expr.expression);
  }
  if (expr.type === "ConditionalExpression") {
    const left = extractExprStringLiterals(expr.consequent);
    const right = extractExprStringLiterals(expr.alternate);
    return {
      literals: [...left.literals, ...right.literals],
      dynamic: left.dynamic || right.dynamic,
    };
  }
  if (expr.type === "LogicalExpression") {
    if (expr.operator === "&&") {
      return extractExprStringLiterals(expr.right);
    }
    const left = extractExprStringLiterals(expr.left);
    const right = extractExprStringLiterals(expr.right);
    return {
      literals: [...left.literals, ...right.literals],
      dynamic: left.dynamic || right.dynamic,
    };
  }
  return { literals: [], dynamic: true };
}

function extractAttrStringLiterals(attr) {
  const val = attr.value;
  if (!isNode(val)) return { literals: [], dynamic: false };
  if (val.type === "Literal" && typeof val.value === "string") {
    return { literals: [val.value], dynamic: false };
  }
  if (val.type === "JSXExpressionContainer") {
    return extractExprStringLiterals(val.expression);
  }
  return { literals: [], dynamic: true };
}

function analyzeUiUsage(rootDir, components) {
  const srcDir = path.join(rootDir, "src");
  const prodTsxFiles = listFiles(
    srcDir,
    "src",
    (entry) =>
      entry.endsWith(".tsx") &&
      !entry.endsWith(".test.tsx") &&
      !entry.startsWith("components/design/"),
  );

  const unionValueCallers = new Map();
  const unionDynamicCallers = new Map();
  const propCallers = new Map();

  for (const [compKey, comp] of components) {
    for (const propName of comp.declaredProps) {
      propCallers.set(`${compKey}.${propName}`, new Set());
    }
    for (const [propName, values] of comp.unionProps) {
      unionDynamicCallers.set(`${compKey}.${propName}`, new Set());
      for (const val of values) {
        unionValueCallers.set(`${compKey}.${propName}=${val}`, new Set());
      }
    }
  }

  const rawButtonByFile = new Map();

  for (const file of prodTsxFiles) {
    const code = fs.readFileSync(path.join(rootDir, file), "utf8");
    const { program, module } = parseTsx(file, code);
    const localToComp = new Map();

    for (const [compKey, comp] of components) {
      if (comp.file === file) localToComp.set(comp.name, compKey);
    }
    for (const imp of module.staticImports ?? []) {
      const target = resolveImportToFile(rootDir, file, imp.moduleRequest.value);
      if (!target || !target.startsWith("src/components/ui/")) continue;
      for (const entry of imp.entries ?? []) {
        if (entry.isType) continue;
        const imported = entry.importName?.name;
        const local = entry.localName?.value;
        if (!imported || !local) continue;
        const compKey = `${target}#${imported}`;
        if (components.has(compKey)) localToComp.set(local, compKey);
      }
    }

    const isOutsideUi = !file.startsWith("src/components/ui/");

    walk(program, (node) => {
      if (node.type !== "JSXOpeningElement" || !isNode(node.name)) return;
      if (node.name.type !== "JSXIdentifier") return;
      const tag = node.name.name;

      if (tag === "button" && isOutsideUi) {
        rawButtonByFile.set(file, (rawButtonByFile.get(file) ?? 0) + 1);
        return;
      }

      const compKey = localToComp.get(tag);
      if (!compKey) return;
      const comp = components.get(compKey);
      const attrs = Array.isArray(node.attributes) ? node.attributes : [];
      const seenProps = new Set();
      let hasSpread = false;

      for (const attr of attrs) {
        if (!isNode(attr)) continue;
        if (attr.type === "JSXSpreadAttribute") {
          hasSpread = true;
          continue;
        }
        if (attr.type !== "JSXAttribute") continue;
        const propName = attr.name?.type === "JSXIdentifier" ? attr.name.name : null;
        if (!propName) continue;
        seenProps.add(propName);

        const propKey = `${compKey}.${propName}`;
        if (propCallers.has(propKey)) {
          propCallers.get(propKey).add(file);
        }

        if (comp.unionProps.has(propName)) {
          const { literals, dynamic } = extractAttrStringLiterals(attr);
          for (const lit of literals) {
            const valKey = `${compKey}.${propName}=${lit}`;
            if (unionValueCallers.has(valKey)) {
              unionValueCallers.get(valKey).add(file);
            }
          }
          if (dynamic) {
            unionDynamicCallers.get(propKey).add(file);
          }
        }
      }

      if (!hasSpread) {
        for (const [propName, defaultVal] of comp.unionDefaults) {
          if (seenProps.has(propName)) continue;
          const valKey = `${compKey}.${propName}=${defaultVal}`;
          if (unionValueCallers.has(valKey)) {
            unionValueCallers.get(valKey).add(file);
          }
        }
      }
    });
  }

  const lowCallerUnions = [];
  for (const [compKey, comp] of components) {
    for (const [propName, values] of comp.unionProps) {
      const dynamicFiles = [...(unionDynamicCallers.get(`${compKey}.${propName}`) ?? [])].sort(
        (a, b) => a.localeCompare(b),
      );
      for (const value of values) {
        const callers = [...(unionValueCallers.get(`${compKey}.${propName}=${value}`) ?? [])].sort(
          (a, b) => a.localeCompare(b),
        );
        if (callers.length <= 1) {
          lowCallerUnions.push({
            component: comp.name,
            file: comp.file,
            prop: propName,
            value,
            callerCount: callers.length,
            callers,
            dynamicCallerCount: dynamicFiles.length,
          });
        }
      }
    }
  }
  lowCallerUnions.sort(
    (a, b) =>
      a.callerCount - b.callerCount ||
      a.component.localeCompare(b.component) ||
      a.prop.localeCompare(b.prop) ||
      a.value.localeCompare(b.value),
  );

  const singleCallerProps = [];
  for (const [compKey, comp] of components) {
    for (const propName of [...comp.declaredProps].sort((a, b) => a.localeCompare(b))) {
      const callers = [...(propCallers.get(`${compKey}.${propName}`) ?? [])].sort((a, b) =>
        a.localeCompare(b),
      );
      if (callers.length === 1) {
        singleCallerProps.push({
          component: comp.name,
          file: comp.file,
          prop: propName,
          caller: callers[0],
        });
      }
    }
  }
  singleCallerProps.sort(
    (a, b) => a.component.localeCompare(b.component) || a.prop.localeCompare(b.prop),
  );

  const rawButtonFiles = [...rawButtonByFile.entries()]
    .map(([file, count]) => ({ file, count }))
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  const rawButtonTotal = rawButtonFiles.reduce((sum, item) => sum + item.count, 0);

  return {
    lowCallerUnions,
    singleCallerProps,
    rawButtons: {
      total: rawButtonTotal,
      fileCount: rawButtonFiles.length,
      files: rawButtonFiles,
    },
  };
}

function analyzeNonTokenColorMix(rootDir) {
  const srcDir = path.join(rootDir, "src");
  const cssFiles = listFiles(
    srcDir,
    "src",
    (entry) => entry.endsWith(".css") && entry !== "styles/tokens.css",
  );
  const files = [];
  let total = 0;
  for (const file of cssFiles) {
    const content = fs
      .readFileSync(path.join(rootDir, file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const matches = content.match(/\bcolor-mix\(/gi);
    const count = matches ? matches.length : 0;
    if (count > 0) {
      files.push({ file, count });
      total += count;
    }
  }
  files.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  return { total, fileCount: files.length, files };
}

function analyzeCssInvariantAllowlists(rootDir) {
  const file = "src/styles/cssInvariants.test.ts";
  const code = fs.readFileSync(path.join(rootDir, file), "utf8");
  const { program } = parseTsx(file, code);
  const allowlists = [];

  walk(program, (node) => {
    if (node.type !== "VariableDeclarator") return;
    if (node.id?.type !== "Identifier" || !node.id.name.endsWith("ALLOWLIST")) return;
    if (node.init?.type !== "NewExpression" || node.init.callee?.name !== "Set") return;
    const firstArg = node.init.arguments?.[0];
    const count =
      firstArg?.type === "ArrayExpression" ? (firstArg.elements ?? []).filter(Boolean).length : 0;
    allowlists.push({ name: node.id.name, count });
  });

  allowlists.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const totalEntries = allowlists.reduce((sum, item) => sum + item.count, 0);
  return { totalLists: allowlists.length, totalEntries, allowlists };
}

function auditDesignSystem(rootDir) {
  const components = collectUiComponents(rootDir);
  const uiUsage = analyzeUiUsage(rootDir, components);
  const colorMix = analyzeNonTokenColorMix(rootDir);
  const allowlists = analyzeCssInvariantAllowlists(rootDir);
  return {
    uiComponentCount: components.size,
    ...uiUsage,
    nonTokenColorMix: colorMix,
    cssInvariantAllowlists: allowlists,
  };
}

function printReport(report) {
  const zeroUnions = report.lowCallerUnions.filter((item) => item.callerCount === 0);
  const oneUnions = report.lowCallerUnions.filter((item) => item.callerCount === 1);

  console.log("Design System Drift Audit");
  console.log("=========================");

  console.log(`\n1. Union literal values with 0 production callers (${zeroUnions.length})`);
  if (zeroUnions.length === 0) {
    console.log("  (none)");
  } else {
    for (const item of zeroUnions) {
      const dyn = item.dynamicCallerCount > 0 ? ` (${item.dynamicCallerCount} dynamic)` : "";
      console.log(`  - ${item.component}.${item.prop}="${item.value}"${dyn}`);
    }
  }

  console.log(`\n2. Union literal values with 1 production caller (${oneUnions.length})`);
  if (oneUnions.length === 0) {
    console.log("  (none)");
  } else {
    for (const item of oneUnions) {
      const dyn = item.dynamicCallerCount > 0 ? `, +${item.dynamicCallerCount} dynamic` : "";
      console.log(`  - ${item.component}.${item.prop}="${item.value}" -> ${item.callers[0]}${dyn}`);
    }
  }

  console.log(`\n3. Single-caller ui/ primitive props (${report.singleCallerProps.length})`);
  if (report.singleCallerProps.length === 0) {
    console.log("  (none)");
  } else {
    for (const item of report.singleCallerProps) {
      console.log(`  - ${item.component}.${item.prop} -> ${item.caller}`);
    }
  }

  console.log(
    `\n4. Raw <button> outside src/components/ui/ (${report.rawButtons.total} across ${report.rawButtons.fileCount} files)`,
  );
  for (const item of report.rawButtons.files.slice(0, 12)) {
    console.log(`  - ${String(item.count).padStart(2, " ")}  ${item.file}`);
  }
  if (report.rawButtons.files.length > 12) {
    console.log(`  ... and ${report.rawButtons.files.length - 12} more files`);
  }

  console.log(
    `\n5. Non-token color-mix() outside src/styles/tokens.css (${report.nonTokenColorMix.total} across ${report.nonTokenColorMix.fileCount} files)`,
  );
  for (const item of report.nonTokenColorMix.files) {
    console.log(`  - ${String(item.count).padStart(2, " ")}  ${item.file}`);
  }

  console.log(
    `\n6. cssInvariants.test.ts *ALLOWLIST sizes (${report.cssInvariantAllowlists.totalEntries} entries across ${report.cssInvariantAllowlists.totalLists} lists)`,
  );
  for (const item of report.cssInvariantAllowlists.allowlists) {
    console.log(`  - ${String(item.count).padStart(2, " ")}  ${item.name}`);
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
}
