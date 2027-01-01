import { flush as flushSync } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyDiffFile,
  compareDiffPaths,
  DIFF_ORDER_STORAGE_KEY,
  diffOrderMode,
  orderDiffFiles,
  setDiffOrderMode,
  syncDiffOrderMode,
  type DiffOrderFile,
} from "./diffOrder";
import {
  DIFF_LAYOUT_STORAGE_KEY,
  diffLayoutMode,
  setDiffLayoutMode,
  syncDiffLayoutMode,
} from "./fileTree";
import { must } from "../../test/assert";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

afterEach(() => {
  setDiffOrderMode("smart", null);
  setDiffLayoutMode("tree", null);
  flushSync();
});

describe("classifyDiffFile", () => {
  it("classifies tests, specs, fixtures, snapshots, and test directories as supporting", () => {
    const paths = [
      "src/lib/git/locationDiff.test.ts",
      "src/components/git/GitView.test.tsx",
      "src/utils/format.spec.js",
      "pkg/server/handler_test.go",
      "python/test_parser.py",
      "src/__tests__/app.ts",
      "src/__mocks__/client.ts",
      "src/__snapshots__/card.ts",
      "src/components/Card.test.tsx.snap",
      "src/components/git/git.fixtures.ts",
      "packages/daemon/fixtures/sample.json",
      "packages/server/test-utils/read-diff.ts",
      "apps/web/e2e/login.ts",
      "src/test/builders.ts",
      "tests/integration.rs",
    ];
    for (const path of paths) {
      expect(classifyDiffFile({ path }), path).toBe("supporting");
    }
  });

  it("classifies lockfiles, generated artifacts, and vendored/output directories as supporting", () => {
    const paths = [
      "pnpm-lock.yaml",
      "packages/daemon/pnpm-lock.yaml",
      "package-lock.json",
      "yarn.lock",
      "src-tauri/Cargo.lock",
      "go.sum",
      "uv.lock",
      "poetry.lock",
      "Gemfile.lock",
      "composer.lock",
      "proto/api.pb.go",
      "src/schema.gen.ts",
      "src/graphql.generated.tsx",
      "public/vendor.min.js",
      "public/theme.min.css",
      "dist/index.js",
      "build/output.js",
      ".next/server/app.js",
      "vendor/github.com/pkg/errors/errors.go",
    ];
    for (const path of paths) {
      expect(classifyDiffFile({ path }), path).toBe("supporting");
    }
  });

  it("classifies docs, licenses, changelogs, lint/format configs, and binary files as supporting", () => {
    const paths = [
      "AGENTS.md",
      "README.md",
      "docs/ARCHITECTURE.md",
      "docs/diagram.svg",
      "notes/guide.mdx",
      "LICENSE",
      "LICENSE-MIT",
      "LICENSE.txt",
      "CHANGELOG",
      "CHANGELOG.md",
      "CHANGELOG.txt",
      ".gitignore",
      ".editorconfig",
      ".prettierrc",
      ".prettierrc.json",
      ".eslintrc.cjs",
      ".stylelintrc.json",
    ];
    for (const path of paths) {
      expect(classifyDiffFile({ path }), path).toBe("supporting");
    }
    expect(classifyDiffFile({ path: "src/assets/logo.png", status: "binary" })).toBe("supporting");
  });

  it("keeps source code, manifests, CI workflows, migrations, and deleted source files in core", () => {
    const files: DiffOrderFile[] = [
      { path: "src/lib/git/locationDiff.ts" },
      { path: "src/lib/platform/changelog.ts" },
      { path: "src/components/LicenseDialog.tsx" },
      { path: "src/components/docs/DocPage.tsx" },
      { path: "src/build/manifest.ts" },
      { path: "src/contest/score.ts" },
      { path: "package.json" },
      { path: "src-tauri/Cargo.toml" },
      { path: "tsconfig.json" },
      { path: ".github/workflows/ci.yml" },
      { path: ".github/workflows/test_integration.yml" },
      { path: ".github/workflows/build_test.yaml" },
      { path: ".github/workflows/e2e.test.yml" },
      { path: "migrations/20260101_init.sql" },
      { path: "src/old.ts", status: "deleted" },
      { path: "src/removed.ts", status: "ok" },
    ];
    for (const file of files) {
      expect(classifyDiffFile(file), file.path).toBe("core");
    }
  });

  it("handles backslashes and leading ./ prefixes safely", () => {
    expect(classifyDiffFile({ path: ".\\docs\\guide.txt" })).toBe("supporting");
    expect(classifyDiffFile({ path: "./src/lib/app.ts" })).toBe("core");
  });
});

describe("orderDiffFiles", () => {
  const sample: DiffOrderFile[] = [
    { path: "src/lib/git/locationDiff.test.ts" },
    { path: "pnpm-lock.yaml" },
    { path: "AGENTS.md" },
    { path: "src/lib/git/locationDiff.ts" },
    { path: "src/components/git/GitView.module.css" },
    { path: "src/components/git/GitView.tsx" },
  ];

  it("splits into Core and Supporting in smart mode with alphabetical order inside each bucket", () => {
    const result = orderDiffFiles(sample, { mode: "smart" });
    expect(result.grouped).toBe(true);
    expect(result.groups.map((g) => ({ id: g.id, label: g.label, count: g.files.length }))).toEqual(
      [
        { id: "core", label: "Core", count: 3 },
        { id: "supporting", label: "Supporting", count: 3 },
      ],
    );
    expect(result.files.map((f) => f.path)).toEqual([
      "src/components/git/GitView.module.css",
      "src/components/git/GitView.tsx",
      "src/lib/git/locationDiff.ts",
      "AGENTS.md",
      "pnpm-lock.yaml",
      "src/lib/git/locationDiff.test.ts",
    ]);
  });

  it("flattens into alphabetical path order with no groups in path mode", () => {
    const result = orderDiffFiles(sample, { mode: "path" });
    expect(result.grouped).toBe(false);
    expect(result.groups).toEqual([]);
    expect(result.files.map((f) => f.path)).toEqual([
      "AGENTS.md",
      "pnpm-lock.yaml",
      "src/components/git/GitView.module.css",
      "src/components/git/GitView.tsx",
      "src/lib/git/locationDiff.test.ts",
      "src/lib/git/locationDiff.ts",
    ]);
  });

  it("returns ungrouped list when only one bucket is non-empty or list is empty", () => {
    expect(orderDiffFiles([], { mode: "smart" })).toEqual({
      files: [],
      groups: [],
      grouped: false,
    });

    const onlyCore = orderDiffFiles([{ path: "src/b.ts" }, { path: "src/a.ts" }], {
      mode: "smart",
    });
    expect(onlyCore.grouped).toBe(false);
    expect(onlyCore.groups).toEqual([]);
    expect(onlyCore.files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);

    const onlySupporting = orderDiffFiles([{ path: "README.md" }, { path: "AGENTS.md" }], {
      mode: "smart",
    });
    expect(onlySupporting.grouped).toBe(false);
    expect(onlySupporting.groups).toEqual([]);
    expect(onlySupporting.files.map((f) => f.path)).toEqual(["AGENTS.md", "README.md"]);
  });

  it("reconciles bucketed rankedOrder without dropping or duplicating paths", () => {
    const result = orderDiffFiles(sample, {
      mode: "smart",
      rankedOrder: {
        core: [
          "src/lib/git/locationDiff.ts",
          "nonexistent/file.ts",
          "src/lib/git/locationDiff.ts",
          "AGENTS.md",
        ],
        supporting: [
          "src/lib/git/locationDiff.ts",
          "src/lib/git/locationDiff.test.ts",
          "missing.md",
        ],
      },
    });
    expect(result.grouped).toBe(true);
    expect(must(result.groups[0]).files.map((f) => f.path)).toEqual([
      "src/lib/git/locationDiff.ts",
      "AGENTS.md",
      "src/components/git/GitView.module.css",
      "src/components/git/GitView.tsx",
    ]);
    expect(must(result.groups[1]).files.map((f) => f.path)).toEqual([
      "src/lib/git/locationDiff.test.ts",
      "pnpm-lock.yaml",
    ]);
    expect(result.files).toHaveLength(sample.length);
  });

  it("keeps duplicate entries in input order under the first explicit bucket", () => {
    const files = [
      { path: "docs/a.md", id: 1 },
      { path: "b.ts", id: 2 },
      { path: "docs/a.md", id: 3 },
    ];
    const result = orderDiffFiles(files, {
      mode: "smart",
      rankedOrder: { core: ["docs/a.md"], supporting: ["docs/a.md", "b.ts"] },
    });
    expect(result.groups.map((group) => group.files.map((file) => file.id))).toEqual([[1, 3], [2]]);
  });

  it("reconciles flat rankedOrder arrays inside deterministic buckets without dropping or duplicating paths", () => {
    const result = orderDiffFiles(sample, {
      mode: "smart",
      rankedOrder: [
        "src/lib/git/locationDiff.ts",
        "src/lib/git/locationDiff.test.ts",
        "ghost.ts",
        "src/lib/git/locationDiff.ts",
      ],
    });
    expect(result.grouped).toBe(true);
    expect(must(result.groups[0]).files.map((f) => f.path)).toEqual([
      "src/lib/git/locationDiff.ts",
      "src/components/git/GitView.module.css",
      "src/components/git/GitView.tsx",
    ]);
    expect(must(result.groups[1]).files.map((f) => f.path)).toEqual([
      "src/lib/git/locationDiff.test.ts",
      "AGENTS.md",
      "pnpm-lock.yaml",
    ]);
    expect(result.files).toHaveLength(sample.length);
  });

  it("ignores rankedOrder in path mode and compares paths in code-unit order", () => {
    const result = orderDiffFiles(sample, {
      mode: "path",
      rankedOrder: { core: ["src/lib/git/locationDiff.ts"], supporting: [] },
    });
    expect(result.grouped).toBe(false);
    expect(result.files.map((f) => f.path)).toEqual(
      sample.map((f) => f.path).sort(compareDiffPaths),
    );
  });
});

it.each([
  {
    key: DIFF_ORDER_STORAGE_KEY,
    initial: "smart",
    alternate: "path",
    mode: diffOrderMode,
    sync: syncDiffOrderMode,
    choose: (storage: Storage) => setDiffOrderMode("path", storage),
  },
  {
    key: DIFF_LAYOUT_STORAGE_KEY,
    initial: "tree",
    alternate: "list",
    mode: diffLayoutMode,
    sync: syncDiffLayoutMode,
    choose: (storage: Storage) => setDiffLayoutMode("list", storage),
  },
])(
  "persists $key and falls back on missing or invalid values",
  ({ key, initial, alternate, mode, sync, choose }) => {
    const storage = makeMemoryStorage();
    expect(sync(storage)).toBe(initial);
    choose(storage);
    flushSync();
    expect(mode()).toBe(alternate);
    expect(storage.getItem(key)).toBe(alternate);
    expect(sync(storage)).toBe(alternate);
    for (const stored of ["invalid", initial]) {
      storage.setItem(key, stored);
      expect(sync(storage)).toBe(initial);
      flushSync();
      expect(mode()).toBe(initial);
    }
  },
);
