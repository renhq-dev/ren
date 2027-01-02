import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nextHeadingSlug } from "../../lib/media/headingSlug";

function withoutFences(text: string) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  for (const line of lines) {
    if (!fenceChar) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open?.[1]) {
        fenceChar = open[1].charAt(0);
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

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DOC_BYTE_CEILINGS = {
  "AGENTS.md": 2_950,
  "src-tauri/AGENTS.md": 4_150,
  "packages/daemon/AGENTS.md": 1_080,
  "packages/daemon/UPSTREAM_GUIDE.md": 6_650,
  "docs/DESIGN_SYSTEM.md": 4_150,
  "docs/ARCHITECTURE.md": 12_450,
  "docs/TERMINOLOGY.md": 13_100,
  "docs/TESTING.md": 10_450,
  "docs/SETUP.md": 8_750,
  "docs/RELEASING.md": 11_350,
  "docs/design/controls-and-dialogs.md": 9_800,
  "docs/design/keyboard-and-focus.md": 3_200,
  "docs/design/materials-and-surfaces.md": 4_050,
  "docs/design/motion-and-haptics.md": 3_500,
  "docs/design/typography-and-layout.md": 6_350,
  "docs/design/webkit-traps.md": 1_700,
} as const;
const DESIGN_GUIDES_TOTAL_BYTES = 28_600;

const DESIGN_SYSTEM_GUIDES = globSync("docs/design/*.md", { cwd: ROOT })
  .map((file) => file.replace(/\\/g, "/"))
  .sort((a, b) => a.localeCompare(b));

const REQUIRED_DOC_PATHS = [
  "docs/DESIGN_SYSTEM.md",
  "docs/TERMINOLOGY.md",
  "docs/ARCHITECTURE.md",
  "docs/UPSTREAM_WORKAROUNDS.md",
  "docs/SETUP.md",
  "docs/TESTING.md",
  "docs/RELEASING.md",
  "src-tauri/AGENTS.md",
  "packages/daemon/AGENTS.md",
  "packages/daemon/UPSTREAM_GUIDE.md",
  "packages/daemon/UPSTREAM.md",
] as const;

const LINKED_DOCS = [
  "AGENTS.md",
  ...REQUIRED_DOC_PATHS,
  ...DESIGN_SYSTEM_GUIDES,
  "README.md",
  "CONTRIBUTING.md",
  "scripts/sim/README.md",
];
const REPO_PATH = /^(?:src|src-tauri|server|scripts|docs|public|packages\/daemon)\/[\w./@+-]+$/;
const DAEMON_RELATIVE_PATH = /^(?:src|server|scripts|docs)\//;
const WORKAROUNDS = "docs/UPSTREAM_WORKAROUNDS.md";
const WORKAROUND_FIELDS = ["Symptom", "Upstream", "Workaround", "Files", "Guard", "Removable when"];

const readDoc = (relPath: string) => {
  const full = path.join(ROOT, relPath);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
};

const stripInlineCode = (text: string) => text.replace(/(`+)[^\n]*?\1/g, "");
const codeSpans = (text: string): string[] =>
  [...text.matchAll(/`([^`\n]+)`/g)].flatMap((match) => (match[1] !== undefined ? [match[1]] : []));

function markdownHeadingSlugs(markdown: string): Set<string> {
  const counts = new Map<string, number>();
  const slugs = new Set<string>();
  for (const line of withoutFences(markdown).split("\n")) {
    const match = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (!match?.[1]) continue;
    const raw = match[1].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
    const slug = nextHeadingSlug(raw, counts);
    if (slug) slugs.add(slug);
  }
  return slugs;
}

function findBrokenHeadingAnchors(
  docs: ReadonlyMap<string, string>,
  readFallback?: (relPath: string) => string | null,
): string[] {
  const slugCache = new Map<string, Set<string> | null>();
  const slugsFor = (targetPath: string): Set<string> | null => {
    if (slugCache.has(targetPath)) return slugCache.get(targetPath)!;
    const content = docs.get(targetPath) ?? readFallback?.(targetPath) ?? null;
    const slugs = content === null ? null : markdownHeadingSlugs(content);
    slugCache.set(targetPath, slugs);
    return slugs;
  };

  const broken: string[] = [];
  const checkAnchor = (relPath: string, targetRef: string, rawFragment: string) => {
    const targetPath = targetRef
      ? path.posix.normalize(path.posix.join(path.posix.dirname(relPath), targetRef))
      : relPath;
    if (targetRef && !/\.(?:md|markdown)$/i.test(targetPath)) return;
    if (!rawFragment) {
      broken.push(`${relPath}: ${targetRef}#`);
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawFragment);
    } catch {
      broken.push(`${relPath}: ${targetRef}#${rawFragment}`);
      return;
    }
    const targetSlugs = slugsFor(targetPath);
    if (!targetSlugs?.has(decoded)) {
      broken.push(`${relPath}: ${targetRef}#${rawFragment}`);
    }
  };

  for (const [relPath, markdown] of docs) {
    const searchable = stripInlineCode(withoutFences(markdown));
    for (const match of searchable.matchAll(
      /\]\((?![a-z][a-z0-9+.-]*:)([^)\s]*?)#([^)\s]*)(?:[ \t]+(?:"[^"]*"|'[^']*'))?\)/gi,
    )) {
      checkAnchor(relPath, match[1] ?? "", match[2] ?? "");
    }
    for (const match of searchable.matchAll(
      /<a\b[^>]*\bhref=(["'])(?![a-z][a-z0-9+.-]*:)([^"'#\s]*?)#([^"'\s]*)\1/gi,
    )) {
      checkAnchor(relPath, match[2] ?? "", match[3] ?? "");
    }
  }
  return broken;
}

function findWorkaroundProblems(markdown: string): string[] {
  return withoutFences(markdown)
    .split(/^(?=#{1,3} )/m)
    .filter((section) => section.startsWith("### "))
    .flatMap((section) => {
      const title = section.slice(4, section.indexOf("\n"));
      const fields = [...section.matchAll(/^- \*\*([^*]+):\*\*[ \t]*(.*)$/gm)];
      const value = (name: string) => fields.find((field) => field[1] === name)?.[2] ?? "";
      const names = fields.map((field) => field[1]);
      const problems = WORKAROUND_FIELDS.filter((name) => !value(name)).map(
        (name) => `${title}: missing ${name}`,
      );
      if (problems.length === 0 && names.join() !== WORKAROUND_FIELDS.join())
        problems.push(`${title}: fields out of order`);
      if (value("Files") && codeSpans(value("Files")).length === 0)
        problems.push(`${title}: no path in Files`);
      const paths = codeSpans(`${value("Files")} ${value("Guard")}`);
      return [
        ...problems,
        ...paths
          .filter((file) => !existsSync(path.join(ROOT, file)))
          .map((file) => `${title}: no file ${file}`),
      ];
    });
}

function workspaceKeys(section: string): string[] {
  const yaml = readDoc("pnpm-workspace.yaml");
  const body = new RegExp(`^${section}:\\n((?:[ \\t]+.*\\n?)*)`, "m").exec(yaml)?.[1] ?? "";
  return [...body.matchAll(/^ {2}'?([^\s'].*?)'?:(?:\s|$)/gm)].flatMap((match) =>
    match[1] !== undefined ? [match[1]] : [],
  );
}

function findMissingPackageScripts(
  docs: ReadonlyMap<string, string>,
  scripts: Readonly<Record<string, string>>,
): string[] {
  const missing: string[] = [];
  for (const [relPath, text] of docs) {
    for (const match of text.matchAll(/\bpnpm run ([a-z][\w:-]*)(?!\S*\*)/g)) {
      const script = match[1];
      if (script !== undefined && !Object.hasOwn(scripts, script)) {
        missing.push(`${relPath}: ${script}`);
      }
    }
  }
  return missing;
}

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

describe("doc budget and anti-drift contracts", () => {
  const repoDocs = new Map(LINKED_DOCS.map((relPath) => [relPath, readDoc(relPath)]));
  const agents = repoDocs.get("AGENTS.md")!;

  it("keeps guides within their individual byte ceilings", () => {
    for (const [relPath, maxBytes] of Object.entries(DOC_BYTE_CEILINGS)) {
      const content = repoDocs.get(relPath) ?? readDoc(relPath);
      expect(content.length, relPath).toBeGreaterThan(0);
      expect(byteLength(content), relPath).toBeLessThanOrEqual(maxBytes);
    }
  });

  it("budgets every design guide and limits their combined size", () => {
    let total = 0;
    for (const guide of DESIGN_SYSTEM_GUIDES) {
      expect(Object.hasOwn(DOC_BYTE_CEILINGS, guide), guide).toBe(true);
      total += byteLength(repoDocs.get(guide)!);
    }
    expect(total).toBeLessThanOrEqual(DESIGN_GUIDES_TOTAL_BYTES);
  });

  it("links AGENTS.md to all progressive-disclosure docs and links DESIGN_SYSTEM.md to every docs/design guide", () => {
    for (const relPath of REQUIRED_DOC_PATHS) {
      expect(agents, relPath).toContain(`](${relPath})`);
      expect(readDoc(relPath).length, relPath).toBeGreaterThan(0);
    }
    expect(DESIGN_SYSTEM_GUIDES.length).toBeGreaterThan(0);
    const designHub = readDoc("docs/DESIGN_SYSTEM.md");
    for (const guide of DESIGN_SYSTEM_GUIDES) {
      const relLink = path.posix.relative("docs", guide);
      expect(designHub, guide).toContain(`](${relLink})`);
      expect(readDoc(guide).length, guide).toBeGreaterThan(0);
    }
  });

  it("fills every field of each workaround and names files that exist", () => {
    const markdown = readDoc(WORKAROUNDS);
    expect(withoutFences(markdown).match(/^### /gm)?.length).toBeGreaterThan(0);
    expect(findWorkaroundProblems(markdown)).toEqual([]);
    expect(
      findWorkaroundProblems(
        "### Gap\n- **Symptom:** x\n- **Upstream:**\n- **Workaround:** x\n- **Files:** `src/gone.ts`\n- **Guard:** none\n",
      ),
    ).toEqual(["Gap: missing Upstream", "Gap: missing Removable when", "Gap: no file src/gone.ts"]);
  });

  it("has a workaround entry for every patched or extended dependency", () => {
    const patched = workspaceKeys("patchedDependencies");
    const extended = workspaceKeys("packageExtensions");
    expect(patched.length).toBeGreaterThan(0);
    expect(extended.length).toBeGreaterThan(0);
    const names = [...patched, ...extended].map((key) => key.replace(/(?!^)@[^@]*$/, ""));
    const entries = withoutFences(readDoc(WORKAROUNDS))
      .split(/^(?=#{1,3} )/m)
      .filter((section) => section.startsWith("### "))
      .join("");
    expect(names.filter((name) => !entries.includes(`\`${name}`))).toEqual([]);
  });

  it("points only at source paths, test files, and relative links that exist", () => {
    const tests = new Set(
      globSync(
        "{src,server,scripts,packages/daemon/packages,packages/daemon/plugins}/**/*.test.{ts,tsx}",
        {
          cwd: ROOT,
          exclude: (entry) => ["node_modules", "dist"].includes(path.basename(entry)),
        },
      ).map((file) => path.basename(file)),
    );
    const dead = LINKED_DOCS.flatMap((relPath) => {
      const text = withoutFences(repoDocs.get(relPath)!);
      const missingTests = codeSpans(text)
        .filter((span) => /^[\w./-]+\.test\.tsx?$/.test(span))
        .filter((span) => !tests.has(path.basename(span)));
      const missingLinks = [...text.matchAll(/\]\((?![a-z]+:|#)([^)#\s]+)/g)]
        .flatMap((match) => (match[1] !== undefined ? [match[1]] : []))
        .filter((link) => !existsSync(path.join(ROOT, path.dirname(relPath), link)));
      const missingPaths = codeSpans(text)
        .filter((span) => REPO_PATH.test(span) && !span.includes("/dist/"))
        .filter(
          (span) => !(relPath.startsWith("packages/daemon/") && DAEMON_RELATIVE_PATH.test(span)),
        )
        .filter((span) => !existsSync(path.join(ROOT, span)));
      return [...missingTests, ...missingLinks, ...missingPaths].map(
        (target) => `${relPath}: ${target}`,
      );
    });
    expect(dead).toEqual([]);
  });

  it("validates Markdown #heading anchors across linked docs", () => {
    const readRepoFallback = (relPath: string) => {
      const full = path.join(ROOT, relPath);
      return existsSync(full) ? readFileSync(full, "utf8") : null;
    };
    expect(findBrokenHeadingAnchors(repoDocs, readRepoFallback)).toEqual([]);

    const synthetic = new Map<string, string>([
      [
        "docs/a.md",
        [
          "# Overview",
          "",
          "See [overview](#overview), [second setup](#setup-1), [setup one](#setup-1-1),",
          "[cross](b.md#target-heading), [encoded](b.md#caf%C3%A9),",
          '[titled](b.md#target-heading "Title"), [external](https://example.com/x#nope),',
          "and [code line](../src/app.ts#L12).",
          "",
          'Inline code `[ignored](#missing-inline)` and `<a href="#ignored-html">x</a>` are skipped.',
          "",
          '<a href="#overview">Valid HTML</a> <a href="b.md#target-heading">Cross HTML</a> <a href="https://example.com#ext">Ext</a>',
          "",
          "```md",
          "## Fenced Heading",
          "[ignored in fence](#also-missing)",
          '<a href="#fenced-html">Fenced</a>',
          "```",
          "",
          "~~~md",
          "## Tilde Fenced",
          "~~~",
          "",
          "## Setup",
          "## Setup",
          "### Setup 1",
          "",
          "Broken: [missing](#nope), [third](#setup-2), [fenced](#fenced-heading),",
          "[tilde](#tilde-fenced), [cross missing](b.md#gone), [empty](#),",
          "[bad uri](#%ZZ), [missing file](missing.md#intro),",
          '<a href="#broken-html">Bad HTML</a>, <a href="b.md#missing-html">Bad cross</a>.',
        ].join("\n"),
      ],
      [
        "docs/b.md",
        ["# Target Heading", "", "## Café", "", "Back to [setup](a.md#setup)."].join("\n"),
      ],
    ]);

    expect(findBrokenHeadingAnchors(synthetic)).toEqual([
      "docs/a.md: #nope",
      "docs/a.md: #setup-2",
      "docs/a.md: #fenced-heading",
      "docs/a.md: #tilde-fenced",
      "docs/a.md: b.md#gone",
      "docs/a.md: #",
      "docs/a.md: #%ZZ",
      "docs/a.md: missing.md#intro",
      "docs/a.md: #broken-html",
      "docs/a.md: b.md#missing-html",
    ]);
  });

  it("names only package scripts that exist in package.json", () => {
    const scripts = (JSON.parse(readDoc("package.json")) as { scripts: Record<string, string> })
      .scripts;
    expect(findMissingPackageScripts(repoDocs, scripts)).toEqual([]);
    expect(
      findMissingPackageScripts(
        new Map([["docs/a.md", "Run `pnpm run verify` and `pnpm run nonexistent:task`."]]),
        scripts,
      ),
    ).toEqual(["docs/a.md: nonexistent:task"]);
  });
});
