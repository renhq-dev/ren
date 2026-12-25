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

function propertyKeyName(key) {
  if (!isNode(key)) return null;
  if (key.type === "Identifier" && typeof key.name === "string") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
}

function createTypeResolver(rootDir) {
  const cache = new Map();

  function loadContext(file) {
    if (cache.has(file)) return cache.get(file);
    const code = fs.readFileSync(path.join(rootDir, file), "utf8");
    const { program, module } = parseTsx(file, code);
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
    const imports = new Map();
    for (const imp of module.staticImports ?? []) {
      const target = resolveImportToFile(rootDir, file, imp.moduleRequest.value);
      if (!target) continue;
      for (const entry of imp.entries ?? []) {
        const imported = entry.importName?.name;
        const local = entry.localName?.value;
        if (imported && local) imports.set(local, { file: target, name: imported });
      }
    }
    const ctx = { file, program, module, typeMap, imports };
    cache.set(file, ctx);
    return ctx;
  }

  function lookupType(ctx, name) {
    const local = ctx.typeMap.get(name);
    if (local) return { ctx, decl: local, key: `${ctx.file}#${name}` };
    const imported = ctx.imports.get(name);
    if (!imported) return null;
    const targetCtx = loadContext(imported.file);
    const targetDecl = targetCtx.typeMap.get(imported.name);
    if (!targetDecl) return null;
    return { ctx: targetCtx, decl: targetDecl, key: `${targetCtx.file}#${imported.name}` };
  }

  return { loadContext, lookupType };
}

function collectStringLiterals(typeNode, ctx, resolver, seen = new Set()) {
  if (!isNode(typeNode)) return { literals: new Set(), hasNonLiteral: true };
  if (typeNode.type === "TSParenthesizedType") {
    return collectStringLiterals(typeNode.typeAnnotation, ctx, resolver, seen);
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
      const sub = collectStringLiterals(member, ctx, resolver, seen);
      for (const lit of sub.literals) literals.add(lit);
      if (sub.hasNonLiteral) hasNonLiteral = true;
    }
    return { literals, hasNonLiteral };
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier") {
    const resolved = resolver.lookupType(ctx, typeNode.typeName.name);
    if (resolved?.decl.type === "TSTypeAliasDeclaration" && !seen.has(resolved.key)) {
      const nextSeen = new Set(seen);
      nextSeen.add(resolved.key);
      return collectStringLiterals(resolved.decl.typeAnnotation, resolved.ctx, resolver, nextSeen);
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

function resolvePropsFromType(typeNode, ctx, resolver, seen = new Set()) {
  const props = new Map();
  if (!isNode(typeNode)) return props;

  if (typeNode.type === "TSParenthesizedType") {
    return resolvePropsFromType(typeNode.typeAnnotation, ctx, resolver, seen);
  }
  if (typeNode.type === "TSTypeLiteral") {
    for (const member of typeNode.members ?? []) {
      if (member.type !== "TSPropertySignature") continue;
      const name = propertyKeyName(member.key);
      if (!name || name === "children" || name === "class" || name === "ref") continue;
      if (name.startsWith("aria-") || name.startsWith("data-")) continue;
      const typeAnn = member.typeAnnotation?.typeAnnotation;
      const info = collectStringLiterals(typeAnn, ctx, resolver);
      mergePropSpec(props, name, info);
    }
    return props;
  }
  if (typeNode.type === "TSIntersectionType" || typeNode.type === "TSUnionType") {
    for (const part of typeNode.types ?? []) {
      const sub = resolvePropsFromType(part, ctx, resolver, seen);
      for (const [k, v] of sub) mergePropSpec(props, k, v);
    }
    return props;
  }
  if (typeNode.type === "TSTypeReference" && typeNode.typeName?.type === "Identifier") {
    const typeName = typeNode.typeName.name;
    const typeArgs = typeNode.typeArguments?.params ?? [];
    if (
      (typeName === "Partial" || typeName === "Required" || typeName === "Readonly") &&
      typeArgs.length >= 1
    ) {
      return resolvePropsFromType(typeArgs[0], ctx, resolver, seen);
    }
    if ((typeName === "Pick" || typeName === "Omit") && typeArgs.length >= 2) {
      const base = resolvePropsFromType(typeArgs[0], ctx, resolver, seen);
      const keys = collectStringLiterals(typeArgs[1], ctx, resolver).literals;
      const filtered = new Map();
      for (const [k, v] of base) {
        if (typeName === "Pick" ? keys.has(k) : !keys.has(k)) filtered.set(k, v);
      }
      return filtered;
    }
    const resolved = resolver.lookupType(ctx, typeName);
    if (!resolved || seen.has(resolved.key)) return props;
    const nextSeen = new Set(seen);
    nextSeen.add(resolved.key);
    if (resolved.decl.type === "TSTypeAliasDeclaration") {
      return resolvePropsFromType(resolved.decl.typeAnnotation, resolved.ctx, resolver, nextSeen);
    }
    if (resolved.decl.type === "TSInterfaceDeclaration") {
      for (const ext of resolved.decl.extends ?? []) {
        if (ext.expression?.type === "Identifier") {
          const base = resolvePropsFromType(
            {
              type: "TSTypeReference",
              typeName: ext.expression,
              typeArguments: ext.typeArguments,
            },
            resolved.ctx,
            resolver,
            nextSeen,
          );
          for (const [k, v] of base) mergePropSpec(props, k, v);
        }
      }
      for (const member of resolved.decl.body?.body ?? []) {
        if (member.type !== "TSPropertySignature") continue;
        const propName = propertyKeyName(member.key);
        if (!propName || propName === "children" || propName === "class" || propName === "ref") {
          continue;
        }
        if (propName.startsWith("aria-") || propName.startsWith("data-")) continue;
        const typeAnn = member.typeAnnotation?.typeAnnotation;
        const info = collectStringLiterals(typeAnn, resolved.ctx, resolver);
        props.set(propName, {
          literals: new Set(info.literals),
          hasNonLiteral: info.hasNonLiteral,
        });
      }
    }
  }
  return props;
}

function registerComponent(components, key, file, compName, decl, ctx, resolver) {
  const firstParam = decl.params?.[0];
  const paramType = firstParam?.typeAnnotation?.typeAnnotation;
  const propSpecs = resolvePropsFromType(paramType, ctx, resolver);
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
  components.set(key, {
    file,
    name: compName,
    declaredProps,
    unionProps,
  });
}

const UI_CATALOG_INTERNAL_HELPER_ALLOWLIST = new Set([
  "CompactArmedButton",
  "DeepSeekMark",
  "GeminiMark",
  "GlyphSlot",
  "GrokMark",
  "ImageLightboxView",
  "Lettermark",
  "LocationFormView",
  "MistralMark",
  "QwenMark",
  "SplashErrorCard",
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
  const resolver = createTypeResolver(rootDir);
  const components = new Map();

  for (const file of uiFiles) {
    const ctx = resolver.loadContext(file);
    const localFunctions = new Map();
    for (const stmt of ctx.program.body ?? []) {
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

    for (const stmt of ctx.program.body ?? []) {
      if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === "FunctionDeclaration" && decl.id?.name && /^[A-Z]/.test(decl.id.name)) {
          registerComponent(
            components,
            `${file}#${decl.id.name}`,
            file,
            decl.id.name,
            decl,
            ctx,
            resolver,
          );
        } else if (decl.type === "VariableDeclaration") {
          for (const varDecl of decl.declarations ?? []) {
            if (
              varDecl.id?.type === "Identifier" &&
              PASCAL_COMPONENT_NAME.test(varDecl.id.name) &&
              isComponentVariableInit(varDecl.init)
            ) {
              registerComponent(
                components,
                `${file}#${varDecl.id.name}`,
                file,
                varDecl.id.name,
                varDecl.init,
                ctx,
                resolver,
              );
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
            registerComponent(
              components,
              `${file}#${exportedName}`,
              file,
              exportedName,
              targetFn,
              ctx,
              resolver,
            );
          }
        }
      } else if (stmt.type === "ExportDefaultDeclaration" && stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === "FunctionDeclaration") {
          const compName = decl.id?.name ?? path.basename(file, ".tsx");
          if (/^[A-Z]/.test(compName)) {
            registerComponent(components, `${file}#default`, file, compName, decl, ctx, resolver);
          }
        } else if (decl.type === "Identifier") {
          const targetFn = localFunctions.get(decl.name);
          if (targetFn && PASCAL_COMPONENT_NAME.test(decl.name)) {
            registerComponent(
              components,
              `${file}#default`,
              file,
              decl.name,
              targetFn,
              ctx,
              resolver,
            );
          }
        }
      }
    }
  }

  return components;
}

function stripMarkdownFences(text) {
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

export function auditPrimitiveCatalog(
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

function collectLazyDefaultUiImports(rootDir, file, program, components, localToComp) {
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" || node.id?.type !== "Identifier") return;
    const init = node.init;
    if (
      !isNode(init) ||
      init.type !== "CallExpression" ||
      init.callee?.type !== "Identifier" ||
      init.callee.name !== "lazy"
    ) {
      return;
    }
    const arg = init.arguments?.[0];
    if (!isNode(arg)) return;
    let importSpec = null;
    walk(arg, (inner) => {
      if (
        !importSpec &&
        inner.type === "ImportExpression" &&
        inner.source?.type === "Literal" &&
        typeof inner.source.value === "string"
      ) {
        importSpec = inner.source.value;
      }
    });
    if (!importSpec) return;
    const target = resolveImportToFile(rootDir, file, importSpec);
    if (!target?.startsWith("src/components/ui/")) return;
    const compKey = `${target}#default`;
    if (components.has(compKey)) localToComp.set(node.id.name, compKey);
  });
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
      if (!target?.startsWith("src/components/ui/")) continue;
      for (const entry of imp.entries ?? []) {
        if (entry.isType) continue;
        const local = entry.localName?.value;
        if (!local) continue;
        if (entry.importName?.kind === "Default") {
          const compKey = `${target}#default`;
          if (components.has(compKey)) localToComp.set(local, compKey);
        } else if (entry.importName?.name) {
          const compKey = `${target}#${entry.importName.name}`;
          if (components.has(compKey)) localToComp.set(local, compKey);
        }
      }
    }
    collectLazyDefaultUiImports(rootDir, file, program, components, localToComp);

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

      for (const attr of attrs) {
        if (!isNode(attr) || attr.type !== "JSXAttribute") continue;
        const propName = attr.name?.type === "JSXIdentifier" ? attr.name.name : null;
        if (!propName) continue;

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
      const firstArg = node.init.arguments?.[0];
      const count =
        firstArg?.type === "ArrayExpression" ? (firstArg.elements ?? []).filter(Boolean).length : 0;
      allowlists.push({ name: node.id.name, count });
    });
  }

  allowlists.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const totalEntries = allowlists.reduce((sum, item) => sum + item.count, 0);
  return { totalLists: allowlists.length, totalEntries, allowlists };
}

export function auditDesignSystem(rootDir) {
  const components = collectUiComponents(rootDir);
  const uiUsage = analyzeUiUsage(rootDir, components);
  const colorMix = analyzeNonTokenColorMix(rootDir);
  const allowlists = analyzeCssInvariantAllowlists(rootDir);
  const designDocPath = path.join(rootDir, "docs/DESIGN_SYSTEM.md");
  const designDoc = fs.existsSync(designDocPath) ? fs.readFileSync(designDocPath, "utf8") : "";
  const primitiveCatalog = auditPrimitiveCatalog(components, designDoc);
  return {
    uiComponentCount: components.size,
    ...uiUsage,
    nonTokenColorMix: colorMix,
    cssInvariantAllowlists: allowlists,
    primitiveCatalog,
  };
}

export function summarizeAudit(report) {
  if (report && typeof report.nonTokenColorMix === "number") {
    return {
      zeroCallerStaticUnions: report.zeroCallerStaticUnions ?? 0,
      singleCallerUnions: report.singleCallerUnions ?? 0,
      singleCallerProps: report.singleCallerProps ?? 0,
      rawButtons: report.rawButtons ?? 0,
      nonTokenColorMix: report.nonTokenColorMix ?? 0,
      allowlistEntries: report.allowlistEntries ?? 0,
      uncatalogedUiPrimitives: report.uncatalogedUiPrimitives ?? 0,
      staleUiCatalogAllowlist: report.staleUiCatalogAllowlist ?? 0,
      allowlistCounts: { ...report.allowlistCounts },
    };
  }
  const zeroCallerStaticUnions = (report.lowCallerUnions ?? []).filter(
    (item) => item.callerCount === 0 && item.dynamicCallerCount === 0,
  ).length;
  const singleCallerUnions = (report.lowCallerUnions ?? []).filter(
    (item) => item.callerCount === 1,
  ).length;
  const allowlistCounts = Object.fromEntries(
    (report.cssInvariantAllowlists?.allowlists ?? []).map((item) => [item.name, item.count]),
  );
  return {
    zeroCallerStaticUnions,
    singleCallerUnions,
    singleCallerProps: report.singleCallerProps?.length ?? 0,
    rawButtons: report.rawButtons?.total ?? 0,
    nonTokenColorMix: report.nonTokenColorMix?.total ?? 0,
    allowlistEntries: report.cssInvariantAllowlists?.totalEntries ?? 0,
    uncatalogedUiPrimitives: report.primitiveCatalog?.uncataloged?.length ?? 0,
    staleUiCatalogAllowlist: report.primitiveCatalog?.staleAllowlist?.length ?? 0,
    allowlistCounts,
  };
}

const SUMMARY_METRIC_KEYS = [
  "zeroCallerStaticUnions",
  "singleCallerUnions",
  "singleCallerProps",
  "rawButtons",
  "nonTokenColorMix",
  "allowlistEntries",
  "uncatalogedUiPrimitives",
  "staleUiCatalogAllowlist",
];

export function diffAuditBaseline(currentReport, baselineReport) {
  const current = summarizeAudit(currentReport);
  const baseline = summarizeAudit(baselineReport);
  const metrics = {};
  const regressions = [];
  const improvements = [];

  for (const key of SUMMARY_METRIC_KEYS) {
    const delta = current[key] - baseline[key];
    metrics[key] = { current: current[key], baseline: baseline[key], delta };
    if (delta > 0) regressions.push(`${key}: ${baseline[key]} -> ${current[key]} (+${delta})`);
    else if (delta < 0) improvements.push(`${key}: ${baseline[key]} -> ${current[key]} (${delta})`);
  }

  const allowlistNames = new Set([
    ...Object.keys(baseline.allowlistCounts),
    ...Object.keys(current.allowlistCounts),
  ]);
  const allowlists = {};
  for (const name of [...allowlistNames].sort((a, b) => a.localeCompare(b))) {
    const cur = current.allowlistCounts[name] ?? 0;
    const base = baseline.allowlistCounts[name] ?? 0;
    const delta = cur - base;
    allowlists[name] = { current: cur, baseline: base, delta };
    if (delta > 0) regressions.push(`allowlist.${name}: ${base} -> ${cur} (+${delta})`);
    else if (delta < 0) improvements.push(`allowlist.${name}: ${base} -> ${cur} (${delta})`);
  }

  return { metrics, allowlists, regressions, improvements };
}

function formatDelta(delta) {
  return delta > 0 ? `+${delta}` : String(delta);
}

function printBaselineDiff(diff) {
  console.log("\n8. Baseline delta");
  for (const key of SUMMARY_METRIC_KEYS) {
    const entry = diff.metrics[key];
    console.log(`  - ${key}: ${entry.baseline} -> ${entry.current} (${formatDelta(entry.delta)})`);
  }
  const changedLists = Object.entries(diff.allowlists).filter(([, entry]) => entry.delta !== 0);
  for (const [name, entry] of changedLists) {
    console.log(
      `  - allowlist.${name}: ${entry.baseline} -> ${entry.current} (${formatDelta(entry.delta)})`,
    );
  }
  if (diff.regressions.length > 0) {
    console.log(`  Regressions (${diff.regressions.length}): ${diff.regressions.join("; ")}`);
  } else if (diff.improvements.length > 0) {
    console.log(`  Improvements (${diff.improvements.length}): ${diff.improvements.join("; ")}`);
  } else {
    console.log("  No drift vs baseline.");
  }
}

function printReport(report) {
  const zeroUnions = report.lowCallerUnions.filter((item) => item.callerCount === 0);
  const oneUnions = report.lowCallerUnions.filter((item) => item.callerCount === 1);

  console.log("Design System Drift Audit");
  console.log("=========================");

  console.log(
    `\n1. Union literal values with 0 explicit production callers (${zeroUnions.length})`,
  );
  if (zeroUnions.length === 0) {
    console.log("  (none)");
  } else {
    for (const item of zeroUnions) {
      const dyn = item.dynamicCallerCount > 0 ? ` (${item.dynamicCallerCount} dynamic)` : "";
      console.log(`  - ${item.component}.${item.prop}="${item.value}"${dyn}`);
    }
  }

  console.log(`\n2. Union literal values with 1 explicit production caller (${oneUnions.length})`);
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

  const catalog = report.primitiveCatalog;
  console.log(
    `\n7. Public src/components/ui/ primitive catalog (${catalog.catalogedCount} cataloged, ${catalog.allowlistedCount} internal allowlisted, ${catalog.uncataloged.length} uncataloged, ${catalog.staleAllowlist.length} stale allowlist)`,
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

function readFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const failOnRegression = args.includes("--fail-on-regression");
  const baselinePath = readFlagValue(args, "--baseline");
  const writeBaselinePath = readFlagValue(args, "--write-baseline");
  const flagValues = new Set([baselinePath, writeBaselinePath].filter(Boolean));
  const dirArg = args.find((arg) => !arg.startsWith("-") && !flagValues.has(arg));
  const rootDir = path.resolve(dirArg ?? process.cwd());
  const report = auditDesignSystem(rootDir);
  const summary = summarizeAudit(report);

  if (writeBaselinePath) {
    fs.writeFileSync(path.resolve(writeBaselinePath), `${JSON.stringify(summary, null, 2)}\n`);
  }

  let diff = null;
  if (baselinePath) {
    const baseline = JSON.parse(fs.readFileSync(path.resolve(baselinePath), "utf8"));
    diff = diffAuditBaseline(report, baseline);
  }

  if (asJson) {
    console.log(JSON.stringify(diff ? { ...report, summary, diff } : report, null, 2));
  } else {
    printReport(report);
    if (diff) printBaselineDiff(diff);
  }

  const hasCatalogViolations =
    report.primitiveCatalog.uncataloged.length > 0 ||
    report.primitiveCatalog.staleAllowlist.length > 0;
  if (hasCatalogViolations || (failOnRegression && diff && diff.regressions.length > 0)) {
    process.exit(1);
  }
}
