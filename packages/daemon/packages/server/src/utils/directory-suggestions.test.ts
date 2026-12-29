import { createHook } from "node:async_hooks";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isPlatform } from "../test-utils/platform.js";
import { startPathContainmentMetrics, stopPathContainmentMetrics } from "./path.js";
import { searchDirectoryEntries, type SearchDirectoryEntriesOptions } from "./directory-suggestions.js";
import type { FilesystemEntry, ReadDirectory } from "./search-filesystem.js";

const isWindows = isPlatform("win32");
const filesystemRootDirectoryName = isWindows ? "Windows" : "usr";
async function searchAbsoluteDirectoryPaths(options: {
  homeDir: string;
  query: string;
  limit?: number;
  maxDepth?: number;
  maxDirectoriesScanned?: number;
}): Promise<string[]> {
  return searchDirectoryEntries({
    root: options.homeDir,
    query: options.query,
    rootAliases: ["~"],
    limit: options.limit,
    maxDepth: options.maxDepth,
    maxEntriesScanned: options.maxDirectoriesScanned,
    confidentResultScanThreshold: 5_000,
  });
}

async function searchRelativePaths(options: SearchDirectoryEntriesOptions): Promise<string[]> {
  const root = realpathSync.native(options.root);
  const found = await searchDirectoryEntries(options);
  return found.map((entry) => path.relative(root, entry).split(path.sep).join("/"));
}

describe("searchDirectoryEntries", () => {
  let configuredSearchRoot: string;
  let searchRoot: string;

  beforeEach(() => {
    configuredSearchRoot = mkdtempSync(path.join(tmpdir(), "directory-search-"));
    searchRoot = realpathSync.native(configuredSearchRoot);
    mkdirSync(path.join(searchRoot, "projects", "ren-desktop"), { recursive: true });
    mkdirSync(path.join(searchRoot, "src", "components"), { recursive: true });
    mkdirSync(path.join(searchRoot, ".hidden", "secret"), { recursive: true });
    writeFileSync(path.join(searchRoot, "src", "components", "message-renderer.tsx"), "");
  });

  afterEach(() => {
    rmSync(searchRoot, { recursive: true, force: true });
  });

  it("answers a blank query only when it names the root", async () => {
    const common = { root: searchRoot, rootAliases: ["~"] };

    await expect(searchRelativePaths({ ...common, query: "" })).resolves.toEqual([]);
    await expect(searchRelativePaths({ ...common, query: "~" })).resolves.toEqual([
      "projects",
      "src",
    ]);
  });

  it("matches rooted queries against the full path at any depth", async () => {
    mkdirSync(path.join(searchRoot, "nested", "pso-global"), { recursive: true });
    mkdirSync(path.join(searchRoot, "pso-root"), { recursive: true });
    const absoluteQuery = path.join(configuredSearchRoot, "pso");

    const common = {
      root: configuredSearchRoot,
      rootAliases: ["~"],
    };
    const expected = [
      "pso-root",
      "nested/pso-global",
      "projects/ren-desktop",
    ];

    await expect(searchRelativePaths({ ...common, query: "~/pso" })).resolves.toEqual(expected);
    await expect(searchRelativePaths({ ...common, query: "./pso" })).resolves.toEqual(expected);
    await expect(searchRelativePaths({ ...common, query: absoluteQuery })).resolves.toEqual(
      expected,
    );
  });

  it("browses an absolute root and an absolute directory ending in a separator", async () => {
    const common = {
      root: configuredSearchRoot,
    };
    const rootEntries = await searchRelativePaths({ ...common, query: configuredSearchRoot });
    const projectEntries = await searchRelativePaths({
      ...common,
      query: `${path.join(configuredSearchRoot, "projects")}${path.sep}`,
    });

    expect({ rootEntries, projectEntries }).toEqual({
      rootEntries: [
        "projects",
        "src",
      ],
      projectEntries: [
        "projects",
        "projects/ren-desktop",
      ],
    });
  });

  it("anchors single-segment absolute queries when the search root is a filesystem root", async () => {
    const filesystemRoot = path.parse(searchRoot).root;
    const exactPath = path.join(filesystemRoot, filesystemRootDirectoryName);
    const incompletePath = exactPath.slice(0, -1);
    const common = {
      root: filesystemRoot,
      limit: 5,
    };

    await expect(searchDirectoryEntries({ ...common, query: incompletePath })).resolves.toEqual([]);

    const exactEntries = await searchDirectoryEntries({ ...common, query: exactPath });
    expect(exactEntries[0]).toEqual(exactPath);
    expect(
      exactEntries.every(
        (entry) => entry === exactPath || entry.startsWith(`${exactPath}${path.sep}`),
      ),
    ).toBe(true);
  });

  it("does not return entries below the configured traversal depth", async () => {
    await expect(
      searchRelativePaths({
        root: searchRoot,
        query: "components",
        maxDepth: 1,
      }),
    ).resolves.toEqual([]);
  });

  it("does not spend the scan budget on files", async () => {
    const budgetRoot = path.join(searchRoot, "kind-budget");
    const target = path.join(budgetRoot, "z-projects", "ren-target");
    mkdirSync(target, { recursive: true });
    for (let index = 0; index < 10; index += 1) {
      writeFileSync(path.join(budgetRoot, `a-noise-${index}.txt`), "");
    }

    await expect(
      searchRelativePaths({
        root: budgetRoot,
        query: "ren-target",
        maxEntriesScanned: 2,
      }),
    ).resolves.toEqual(["z-projects/ren-target"]);
  });

  it("applies ignored-directory policy to parent-scoped queries", async () => {
    mkdirSync(path.join(searchRoot, "node_modules"));

    await expect(
      searchRelativePaths({
        root: searchRoot,
        query: "./node",
      }),
    ).resolves.toEqual([]);
  });

  it("does not traverse dependency, environment, or build-output directories", async () => {
    const ignoredNames = [
      "node_modules",
      "venv",
      "env",
      "virtualenv",
      "dist",
      "build",
      "target",
      "out",
      "coverage",
      "vendor",
      "__pycache__",
      ".git",
    ];
    for (const name of ignoredNames) {
      const ignoredTarget = path.join(searchRoot, name, "search-target");
      mkdirSync(ignoredTarget, { recursive: true });
    }
    const visibleTarget = path.join(searchRoot, "src", "search-target");
    mkdirSync(visibleTarget);

    await expect(
      searchRelativePaths({
        root: searchRoot,
        query: "search-target",
      }),
    ).resolves.toEqual(["src/search-target"]);
  });

  it.skipIf(isWindows)("rechecks cached symlink children against each search root", async () => {
    const narrowRoot = path.join(searchRoot, "narrow");
    const outsideNarrowRoot = path.join(searchRoot, "outside");
    mkdirSync(narrowRoot, { recursive: true });
    mkdirSync(path.join(outsideNarrowRoot, "leaked-child"), { recursive: true });
    symlinkSync(outsideNarrowRoot, path.join(narrowRoot, "outside-link"));

    await searchDirectoryEntries({
      root: searchRoot,
      query: "leaked-child",
    });

    await expect(
      searchRelativePaths({
        root: narrowRoot,
        query: "outside",
      }),
    ).resolves.toEqual([]);
  });

  it.skipIf(isWindows)("rechecks a cached symlink after its target changes", async () => {
    const narrowRoot = path.join(searchRoot, "retargeted-link-root");
    const insideTarget = path.join(narrowRoot, "inside");
    const outsideTarget = path.join(searchRoot, "retargeted-link-outside");
    const link = path.join(narrowRoot, "project-link");
    mkdirSync(insideTarget, { recursive: true });
    mkdirSync(outsideTarget, { recursive: true });
    symlinkSync(insideTarget, link);

    await expect(
      searchRelativePaths({
        root: narrowRoot,
        query: "project-link",
      }),
    ).resolves.toEqual(["project-link"]);

    unlinkSync(link);
    symlinkSync(outsideTarget, link);

    await expect(
      searchRelativePaths({
        root: narrowRoot,
        query: "project-link",
      }),
    ).resolves.toEqual([]);
  });

  it.skipIf(isWindows)(
    "evicts the older listing when two directories exceed the child budget",
    async () => {
      const first = path.join(searchRoot, "first");
      const small = path.join(searchRoot, "small");
      mkdirSync(small);
      const second = path.join(searchRoot, "second");
      mkdirSync(first);
      mkdirSync(second);
      const reads: string[] = [];
      const children = Array.from({ length: 100_000 }, (_, i) => ({
        name: `other-${i}`,
        kind: "directory" as const,
      }));
      const readDirectory: ReadDirectory = async (directory) => {
        reads.push(directory);
        if (directory === small) return [{ name: "match-small", kind: "directory" }];
        return [{ name: `match-${path.basename(directory)}`, kind: "directory" }, ...children];
      };
      async function search(root: string) {
        return searchRelativePaths({
          root,
          query: "match",
          maxEntriesScanned: 10,
          maxDepth: 1,
          readDirectory,
        });
      }

      expect(await search(first)).toEqual(["match-first"]);
      expect(await search(small)).toEqual(["match-small"]);
      expect(await search(first)).toEqual(["match-first"]);
      expect(await search(second)).toEqual(["match-second"]);
      expect(await search(second)).toEqual(["match-second"]);
      expect(await search(first)).toEqual(["match-first"]);
      expect(reads).toEqual([first, small, second, first]);
    },
  );

  it("refreshes a cached directory after a child is created", async () => {
    const dynamicRoot = path.join(searchRoot, "dynamic-cache-root");
    mkdirSync(dynamicRoot);

    await expect(
      searchRelativePaths({
        root: dynamicRoot,
        query: "fresh-project",
      }),
    ).resolves.toEqual([]);

    mkdirSync(path.join(dynamicRoot, "fresh-project"));

    await expect(
      searchRelativePaths({
        root: dynamicRoot,
        query: "fresh-project",
      }),
    ).resolves.toEqual(["fresh-project"]);
  });
});

describe("absolute directory-path configuration", () => {
  let tempRoot: string;
  let homeDir: string;
  let outsideDir: string;

  beforeEach(() => {
    tempRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-suggestions-")));
    homeDir = path.join(tempRoot, "home");
    outsideDir = path.join(tempRoot, "outside");

    mkdirSync(homeDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    homeDir = realpathSync.native(homeDir);
    outsideDir = realpathSync.native(outsideDir);

    mkdirSync(path.join(homeDir, "projects", "ren"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "playground"), { recursive: true });
    mkdirSync(path.join(homeDir, "documents", "plans"), { recursive: true });
    mkdirSync(path.join(homeDir, ".hidden", "cache"), { recursive: true });
    writeFileSync(path.join(homeDir, "projects", "README.md"), "not a directory\n");

    mkdirSync(path.join(outsideDir, "outside-match"), { recursive: true });
    if (!isWindows) {
      symlinkSync(path.join(outsideDir, "outside-match"), path.join(homeDir, "outside-link"));
    }
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("does not inspect directories when the scan budget is zero", async () => {
    await expect(
      searchAbsoluteDirectoryPaths({
        homeDir,
        query: "documents",
        limit: 10,
        maxDirectoriesScanned: 0,
      }),
    ).resolves.toEqual([]);
  });

  it("shares the scan budget fairly between nested sibling branches", async () => {
    const budgetHome = path.join(tempRoot, "nested-budget-home");
    const projectPath = path.join(budgetHome, "work", "client", "team", "ren-desktop");
    mkdirSync(projectPath, { recursive: true });
    for (let index = 0; index < 10; index += 1) {
      mkdirSync(
        path.join(budgetHome, "work", "archive", `noise-${index.toString().padStart(2, "0")}`),
        { recursive: true },
      );
    }

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: budgetHome,
      query: "ren-desktop",
      limit: 10,
      maxDirectoriesScanned: 8,
    });

    expect(results.map((result) => realpathSync.native(result))).toEqual([
      realpathSync.native(projectPath),
    ]);
  });

  it.skipIf(isWindows)("does not let a queued symlink hide the direct project branch", async () => {
    const symlinkHome = path.join(tempRoot, "symlink-budget-home");
    const projectRoot = path.join(symlinkHome, "b-projects", "project-root");
    const projectPath = path.join(projectRoot, "ren-desktop");
    const noisyBranch = path.join(symlinkHome, "a-noisy");
    mkdirSync(projectPath, { recursive: true });
    for (let index = 0; index < 10; index += 1) {
      mkdirSync(path.join(noisyBranch, `noise-${index.toString().padStart(2, "0")}`), {
        recursive: true,
      });
    }
    // The alias is intentionally queued behind the noise. Discovery must not
    // reserve its target before the direct b-projects branch gets a turn.
    symlinkSync(projectRoot, path.join(noisyBranch, "zz-target-link"));

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: symlinkHome,
      query: "ren-desktop",
      limit: 10,
      maxDirectoriesScanned: 6,
    });

    expect(results.map((result) => realpathSync.native(result))).toEqual([
      realpathSync.native(projectPath),
    ]);
  });

  it.skipIf(isWindows)("follows visible directory symlinks that stay inside home", async () => {
    const symlinkHome = path.join(tempRoot, "internal-symlink-home");
    const projectPath = path.join(symlinkHome, ".linked", "project-root", "ren-desktop");
    mkdirSync(projectPath, { recursive: true });
    symlinkSync(path.dirname(projectPath), path.join(symlinkHome, "linked-project"));

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: symlinkHome,
      query: "pso",
      limit: 10,
    });

    expect(results.map((result) => realpathSync.native(result))).toEqual([
      realpathSync.native(projectPath),
    ]);
  });

  it.skipIf(isWindows)("matches the visible name of a directory symlink", async () => {
    const symlinkHome = path.join(tempRoot, "visible-symlink-home");
    const projectsPath = path.join(symlinkHome, "projects");
    const targetPath = path.join(symlinkHome, "work", "current");
    const visibleProjectPath = path.join(projectsPath, "ren");
    mkdirSync(projectsPath, { recursive: true });
    mkdirSync(targetPath, { recursive: true });
    symlinkSync(targetPath, visibleProjectPath);

    const results = await searchAbsoluteDirectoryPaths({
      homeDir: symlinkHome,
      query: "ren",
      limit: 10,
    });

    expect(results).toContain(visibleProjectPath);
  });

  it.each(["dir", "~"])("limits repeated directories to distinct paths for query %j", async (query) => {
    const root = path.join(tempRoot, "distinct-limit");
    mkdirSync(root);
    const results = await searchRelativePaths({
      root,
      query,
      rootAliases: ["~"],
      maxDepth: 1,
      limit: 2,
      readDirectory: async () => [
        { name: "dir-b", kind: "directory" },
        { name: "dir-a", kind: "directory" },
        { name: "dir-a", kind: "directory" },
      ],
    });

    expect(results).toEqual([
      "dir-a",
      "dir-b",
    ]);
  });

  it("keeps the confident scan threshold when a lower ranked match is discarded", async () => {
    const root = path.join(tempRoot, "confidence-limit");
    for (const name of ["paaaaaaaaaas", "qpas", "z/p/s"]) {
      mkdirSync(path.join(root, name), { recursive: true });
    }

    const options = {
      root,
      query: "p/s",
      limit: 1,
      maxDepth: 3,
    } as const;

    expect(await searchRelativePaths(options)).toEqual(["z/p/s"]);
    const results = await searchRelativePaths({ ...options, confidentResultScanThreshold: 2 });

    expect(results).toEqual(["paaaaaaaaaas"]);
  });

  it("keeps scanning past weak fuzzy matches for a stronger late result", async () => {
    const largeHome = path.join(tempRoot, "large-home");
    const exactMatchPath = path.join(largeHome, "pso");
    for (let index = 0; index < 8; index += 1) {
      mkdirSync(
        path.join(largeHome, `a-${index.toString().padStart(2, "0")}-project-search-output`),
        { recursive: true },
      );
    }
    mkdirSync(exactMatchPath);

    const results = await searchDirectoryEntries({
      root: largeHome,
      query: "pso",
      limit: 1,
      maxEntriesScanned: 20,
      confidentResultScanThreshold: 5,
    });

    expect(results).toEqual([exactMatchPath]);
  });

  it("supports home-relative path query syntax", async () => {
    const result = await searchAbsoluteDirectoryPaths({
      homeDir,
      query: "~/projects/r",
      limit: 10,
    });

    expect(result.map((entry) => realpathSync.native(entry))).toEqual([
      realpathSync.native(path.join(homeDir, "projects", "ren")),
      realpathSync.native(path.join(homeDir, "projects", "playground")),
    ]);
  });

  it("prioritizes partial matches that appear earlier in the path", async () => {
    const earlierPath = path.join(homeDir, "farofoo");
    const laterPath = path.join(homeDir, "x", "y", "farofoo");
    mkdirSync(earlierPath, { recursive: true });
    mkdirSync(laterPath, { recursive: true });

    const results = await searchAbsoluteDirectoryPaths({
      homeDir,
      query: "arofo",
      limit: 30,
    });

    const resolvedResults = results.map((result) => realpathSync.native(result));
    const earlierIndex = resolvedResults.indexOf(realpathSync.native(earlierPath));
    const laterIndex = resolvedResults.indexOf(realpathSync.native(laterPath));
    expect(earlierIndex).toBeGreaterThanOrEqual(0);
    expect(laterIndex).toBeGreaterThanOrEqual(0);
    expect(earlierIndex).toBeLessThan(laterIndex);
  });

  // POSIX-only: creates and follows a symlink escape fixture.
  it.skipIf(isWindows)("does not return paths that escape home through symlinks", async () => {
    const results = await searchAbsoluteDirectoryPaths({
      homeDir,
      query: "outside",
      limit: 20,
    });

    expect(results).not.toContain(path.join(homeDir, "outside-link"));
    expect(results).not.toContain(path.join(outsideDir, "outside-match"));
  });

  it("respects the result limit", async () => {
    const results = await searchAbsoluteDirectoryPaths({
      homeDir,
      query: "p",
      limit: 1,
    });

    expect(results).toHaveLength(1);
  });
});

describe("home search with excluded discovery paths", () => {
  let homeDir: string;
  let libraryDir: string;

  beforeEach(() => {
    homeDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-excluded-")));
    libraryDir = path.join(homeDir, "Library");
    mkdirSync(path.join(libraryDir, "sub", "match-me"), { recursive: true });
    mkdirSync(path.join(homeDir, "projects", "other"), { recursive: true });
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  function searchHome(query: string) {
    return searchDirectoryEntries({
      root: homeDir,
      query,
      rootAliases: ["~"],
      confidentResultScanThreshold: 5_000,
      excludedDiscoveryPaths: [libraryDir],
    });
  }

  it("does not discover entries inside an excluded path", async () => {
    await expect(searchHome("match")).resolves.toEqual([]);
    await expect(searchHome("~")).resolves.toEqual([path.join(homeDir, "projects")]);
  });

  it("excludes by path, so a nested directory with the same name is still discovered", async () => {
    const nested = path.join(homeDir, "projects", "game", "Library", "match-me");
    mkdirSync(nested, { recursive: true });

    await expect(searchHome("match")).resolves.toEqual([nested]);
  });

  // POSIX-only: creates and follows a symlink fixture.
  it.skipIf(isWindows)("does not discover an excluded path through a symlink", async () => {
    symlinkSync(path.join(libraryDir, "sub"), path.join(homeDir, "link"), "dir");

    await expect(searchHome("match")).resolves.toEqual([]);
  });

  it("resolves an exact typed path inside an excluded path", async () => {
    await expect(searchHome("~/Library/sub/match-me")).resolves.toEqual([
      path.join(libraryDir, "sub", "match-me"),
    ]);
  });

  it("lists one level when browsing inside an excluded path", async () => {
    await expect(searchHome("~/Library/")).resolves.toEqual([
      libraryDir,
      path.join(libraryDir, "sub"),
    ]);
    await expect(searchHome("~/Library/su")).resolves.toEqual([path.join(libraryDir, "sub")]);
  });
});

describe("rooted queries with a typed parent", () => {
  let homeDir: string;

  beforeEach(() => {
    homeDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-typed-parent-")));
    mkdirSync(path.join(homeDir, "Developer", "pasta"), { recursive: true });
    mkdirSync(path.join(homeDir, "Archive", "Developer", "pasta"), { recursive: true });
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("walks only under the typed parent when it exists", async () => {
    await expect(
      searchAbsoluteDirectoryPaths({ homeDir, query: "~/Developer/pas" }),
    ).resolves.toEqual([path.join(homeDir, "Developer", "pasta")]);
  });

  it.for(["~/developer/pas", "~/developer/PASTA"])(
    "returns the on-disk spelling exactly once for %s",
    async (query, { skip }) => {
      if (!existsSync(path.join(homeDir, "developer"))) {
        skip("Requires a case-insensitive filesystem");
      }
      await expect(searchAbsoluteDirectoryPaths({ homeDir, query })).resolves.toEqual([
        path.join(homeDir, "Developer", "pasta"),
      ]);
    },
  );

  it.for(["~/developer/pas", "~/developer/pasta", "~/developer/"])(
    "keeps the visible spelling of a symlink for %s",
    async (query, { skip }) => {
      const link = path.join(homeDir, "developer");
      if (existsSync(link)) skip("Requires a case-sensitive filesystem");
      symlinkSync(path.join(homeDir, "Developer"), link, "junction");

      const suggestions = await searchAbsoluteDirectoryPaths({ homeDir, query });
      expect(suggestions).toContain(path.join(link, "pasta"));
      expect(suggestions).not.toContain(path.join(homeDir, "Developer", "pasta"));
    },
  );

  it("keeps a symlink under a parent whose spelling differs from the target's parent", async ({
    skip,
  }) => {
    const parent = path.join(homeDir, "developer");
    if (existsSync(parent)) skip("Requires a case-sensitive filesystem");
    const target = path.join(homeDir, "Developer", "pasta");
    const link = path.join(parent, "pasta");
    mkdirSync(parent);
    mkdirSync(path.join(target, "children"));
    symlinkSync(target, link, "junction");

    await expect(
      searchAbsoluteDirectoryPaths({ homeDir, query: "~/developer/pasta", limit: 1 }),
    ).resolves.toEqual([link]);
    await expect(
      searchAbsoluteDirectoryPaths({ homeDir, query: "~/developer/pasta/ch" }),
    ).resolves.toEqual([path.join(link, "children")]);
  });

  it("matches the whole tree when the typed parent does not exist", async () => {
    await expect(searchAbsoluteDirectoryPaths({ homeDir, query: "~/Devel/pas" })).resolves.toEqual([
      path.join(homeDir, "Developer", "pasta"),
      path.join(homeDir, "Archive", "Developer", "pasta"),
    ]);
  });

  it("returns the typed directory first", async () => {
    mkdirSync(path.join(homeDir, "Developer", "pasta-extra"));

    const results = await searchAbsoluteDirectoryPaths({ homeDir, query: "~/Developer/pasta" });

    expect(results[0]).toBe(path.join(homeDir, "Developer", "pasta"));
  });
});

interface SearchProcessExit {
  code: number | null;
  signal: string | null;
}

interface SearchProcess {
  child: ChildProcess;
  exited: Promise<SearchProcessExit>;
}

// Reading a tree is cheap; re-deriving each entry's path state is not. A scan that asks whether
// every ancestor of every entry is inside the root costs multiples of the read and is what made large home directories exceed the client request timeout.
describe("home-tree scan cost", () => {
  const DEPTH = 8;
  const CHAINS = 40;
  let scanRoot: string;
  let searchProcess: SearchProcess | null = null;

  beforeEach(() => {
    scanRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-cost-")));
    for (let chain = 0; chain < CHAINS; chain += 1) {
      const segments: string[] = [];
      for (let level = 0; level < DEPTH; level += 1) segments.push(`c${chain}l${level}`);
      mkdirSync(path.join(scanRoot, ...segments), { recursive: true });
    }
  });

  afterEach(async () => {
    try {
      if (searchProcess) {
        searchProcess.child.kill();
        await searchProcess.exited;
      }
    } finally {
      searchProcess = null;
      rmSync(scanRoot, { recursive: true, force: true });
    }
  });

  // Nothing matches, so the scan walks the whole tree instead of stopping at a confident result.
  function scanWholeTree() {
    return searchAbsoluteDirectoryPaths({
      homeDir: scanRoot,
      query: "nomatch",
      maxDepth: DEPTH + 4,
    });
  }

  async function countContainmentChecks(run: () => Promise<unknown>): Promise<number> {
    startPathContainmentMetrics();
    await run();
    return stopPathContainmentMetrics();
  }

  // Creating the 27,000-directory fixture alone takes about 20 s on Windows
  // runners under parallel load, and it has crossed the default 30 s deadline.
  // The heap bound is enforced by the child's --max-old-space-size and its own
  // 20 s timeout, so the test deadline only has to cover fixture setup.
  it("finishes overlapping broad-tree searches within a bounded heap", async () => {
    const broadRoot = path.join(scanRoot, "broad");
    mkdirSync(broadRoot);
    for (let branch = 0; branch < 30; branch += 1) {
      const branchRoot = path.join(broadRoot, `branch-${branch}`);
      mkdirSync(branchRoot);
      for (let group = 0; group < 30; group += 1) {
        const groupRoot = path.join(branchRoot, `group-${group}`);
        mkdirSync(groupRoot);
        for (let leaf = 0; leaf < 30; leaf += 1) {
          mkdirSync(path.join(groupRoot, `leaf-${leaf}`));
        }
      }
    }
    // A smaller real tree and explicit heap budget keep the million-directory repro cheap in CI.
    const moduleUrl = new URL("./directory-suggestions.ts", import.meta.url).href;
    const source = `
      const { searchDirectoryEntries } = await import(${JSON.stringify(moduleUrl)});
      const results = await Promise.all(Array.from({ length: 14 }, (_, index) =>
        searchDirectoryEntries({
          root: ${JSON.stringify(broadRoot)},
          query: "z".repeat(index + 1),
          rootAliases: ["~"],
          confidentResultScanThreshold: 5000,
          maxEntriesScanned: 2000,
          limit: 30,
        })
      ));
      process.stdout.write(JSON.stringify(results));
    `;
    const child = spawn(
      process.execPath,
      [
        "--max-old-space-size=128",
        "--conditions=source",
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        source,
      ],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<SearchProcessExit>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal }));
    });
    searchProcess = { child, exited };
    const exit = await exited;
    expect({ ...exit, outOfMemory: stderr.includes("heap out of memory") }).toEqual({
      code: 0,
      signal: null,
      outOfMemory: false,
    });
    expect(JSON.parse(stdout)).toEqual(Array.from({ length: 14 }, () => []));
  }, 120_000);

  it("derives no containment for a tree that cannot leave the root", async () => {
    const checks = await countContainmentChecks(scanWholeTree);

    expect({ checks, scanned: CHAINS * DEPTH }).toEqual({ checks: 0, scanned: 320 });
  });

  it.skipIf(isWindows)(
    "derives containment for symlinked entries, which can leave the root",
    async () => {
      const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-away-")));
      symlinkSync(outside, path.join(scanRoot, "escape"), "dir");

      const checks = await countContainmentChecks(scanWholeTree);

      expect({ checked: checks > 0, escaped: (await scanWholeTree()).includes(outside) }).toEqual({
        checked: true,
        escaped: false,
      });
      rmSync(outside, { recursive: true, force: true });
    },
  );
});

// Every pending fs call holds one of libuv's shared threadpool threads (4 by default). A read that
// never returns, such as one on a hung network mount, keeps its thread, so search must not make its
// filesystem calls on the daemon's pool.
describe("filesystem threads held by concurrent searches", () => {
  const SEARCHES = 8;
  let scanRoot: string;

  beforeEach(() => {
    scanRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-threads-")));
    for (let branch = 0; branch < 20; branch += 1) {
      mkdirSync(path.join(scanRoot, `b${branch}`, "inner", "leaf"), { recursive: true });
    }
  });

  afterEach(() => {
    rmSync(scanRoot, { recursive: true, force: true });
  });

  async function peakPendingFilesystemRequests(run: () => Promise<unknown>): Promise<number> {
    const pending = new Set<number>();
    let peak = 0;
    const hook = createHook({
      init(asyncId, type) {
        if (type !== "FSREQPROMISE" && type !== "FSREQCALLBACK") return;
        pending.add(asyncId);
        peak = Math.max(peak, pending.size);
      },
      before(asyncId) {
        pending.delete(asyncId);
      },
    });
    hook.enable();
    try {
      await run();
    } finally {
      hook.disable();
    }
    return peak;
  }

  function searchWhileTyping() {
    const queries = Array.from({ length: SEARCHES }, (_, index) => `nomatch${index}`);
    return Promise.all(
      queries.map((query) => searchAbsoluteDirectoryPaths({ homeDir: scanRoot, query })),
    );
  }

  it("takes no threadpool thread from the daemon", async () => {
    const peak = await peakPendingFilesystemRequests(searchWhileTyping);

    expect(peak).toBe(0);
  });
});

// A read on a dead network mount never returns. The folder is skipped until the read settles, the
// reads behind it carry on, and a search answers with what it found instead of hanging.
describe("stalled folder reads", () => {
  const READ_TIMEOUT_MS = 150;
  // A cap, not a measurement: five stalled folders cost about a second under load, and a CI
  // runner running the whole suite can double that. Tests of the deadline pass their own.
  const DEADLINE_MS = 10_000;
  let scanRoot: string;
  let stalledReads: Array<() => void>;
  let mountRecovered: boolean;
  let startedReads: string[];

  beforeEach(() => {
    scanRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), "directory-scan-stalled-")));
    stalledReads = [];
    mountRecovered = false;
    startedReads = [];
  });

  afterEach(async () => {
    // Settle every stalled read so its path is not skipped by the other tests in this file.
    await recoverMount();
    rmSync(scanRoot, { recursive: true, force: true });
  });

  function makeFolders(names: string[]): void {
    for (const name of names)
      mkdirSync(path.join(scanRoot, name, "inner-match"), { recursive: true });
  }

  // The real filesystem, except that folders in `stalled` never answer until the test settles them.
  // After the mount recovers, they answer like any other folder.
  function recoverMount(): Promise<void> {
    mountRecovered = true;
    stalledReads.forEach((settle) => settle());
    return new Promise((resolve) => setImmediate(resolve));
  }

  function readDirectoryStallingOn(stalled: string[], delayMs = 0) {
    const stalledPaths = new Set(stalled.map((name) => path.join(scanRoot, name)));
    return async function readDirectory(directory: string): Promise<FilesystemEntry[]> {
      startedReads.push(path.basename(directory));
      if (!mountRecovered && stalledPaths.has(directory))
        return new Promise((resolve) => {
          stalledReads.push(() => resolve([]));
        });
      if (delayMs) await sleep(delayMs);
      // Read healthy folders synchronously so they settle before the event loop can fire the
      // short READ_TIMEOUT_MS timer under runner CPU or threadpool load.
      const entries = readdirSync(directory, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? "directory" : "file",
      }));
    };
  }

  function search(options: {
    query?: string;
    readDirectory: ReadDirectory;
    root?: string;
    deadlineMs?: number;
  }) {
    return searchRelativePaths({
      root: path.join(scanRoot, options.root ?? "."),
      query: options.query ?? "match",
      readTimeoutMs: READ_TIMEOUT_MS,
      deadlineMs: options.deadlineMs ?? DEADLINE_MS,
      readDirectory: options.readDirectory,
    });
  }

  it("skips a stalled folder, keeps its healthy siblings, and reads it again once it settles", async () => {
    makeFolders(["a-stalled", "b-healthy"]);
    const readDirectory = readDirectoryStallingOn(["a-stalled"]);

    const first = await search({ readDirectory });
    const stalledStartsAfterFirst = startedReads.filter((name) => name === "a-stalled").length;
    const second = await search({ readDirectory });
    const stalledStartsAfterSecond = startedReads.filter((name) => name === "a-stalled").length;

    await recoverMount();
    const third = await search({ readDirectory });

    expect({
      first,
      second,
      stalledStartsAfterFirst,
      stalledStartsAfterSecond,
      stalledStartsAfterThird: startedReads.filter((name) => name === "a-stalled").length,
      third,
    }).toEqual({
      first: ["b-healthy/inner-match"],
      second: ["b-healthy/inner-match"],
      stalledStartsAfterFirst: 1,
      stalledStartsAfterSecond: 1,
      stalledStartsAfterThird: 2,
      third: ["a-stalled/inner-match", "b-healthy/inner-match"],
    });
  });

  it("keeps searching other trees after one walk meets two stalled folders", async () => {
    makeFolders(["home/a-stalled", "home/b-stalled", "home/c-match", "project/src-match"]);
    const readDirectory = readDirectoryStallingOn(["home/a-stalled", "home/b-stalled"]);

    await search({ root: "home", readDirectory });
    const project = await search({ root: "project", readDirectory });

    expect(project).toEqual(["src-match", "src-match/inner-match"]);
  });

  it("reads past more stalled folders than the daemon has threads", async () => {
    const stalled = ["a-stalled", "b-stalled", "c-stalled", "d-stalled", "e-stalled"];
    makeFolders([...stalled, "f-healthy"]);
    const readDirectory = readDirectoryStallingOn(stalled);

    const found = await search({ readDirectory });

    expect(found).toEqual(["f-healthy/inner-match"]);
  });

  it("shares one read among searches waiting on the same folder", async () => {
    makeFolders(["a-stalled", "b-healthy"]);
    const readDirectory = readDirectoryStallingOn(["a-stalled"]);

    await Promise.all(Array.from({ length: 8 }, () => search({ readDirectory })));

    expect(startedReads.filter((name) => name === "a-stalled")).toHaveLength(1);
  });

  it("ranks a shared folder listing separately for each overlapping query", async () => {
    for (const name of ["blue-red", "red-blue", "red", "blue"]) {
      mkdirSync(path.join(scanRoot, name));
    }
    const readDirectory = readDirectoryStallingOn([]);

    const [red, blue] = await Promise.all([
      search({ readDirectory, query: "red" }),
      search({ readDirectory, query: "blue" }),
    ]);

    expect(red).toEqual(["red", "red-blue", "blue-red"]);
    expect(blue).toEqual(["blue", "blue-red", "red-blue"]);
  });

  it("answers with partial results at the deadline", async () => {
    makeFolders(["a-stalled", "b-match"]);
    const readDirectory = readDirectoryStallingOn(["a-stalled"]);

    const found = await search({ readDirectory, deadlineMs: 100 });

    expect(found).toEqual(["b-match"]);
  });

  it("stops listing folders once the deadline has passed", async () => {
    const names = Array.from({ length: 30 }, (_, index) => `empty-${index}`);
    for (const name of names) mkdirSync(path.join(scanRoot, name));
    const readDirectory = readDirectoryStallingOn([], 20);

    await search({ readDirectory, deadlineMs: 150 });
    const startedAtDeadline = startedReads.length;
    await sleep(200);

    expect(startedReads.length - startedAtDeadline).toBeLessThanOrEqual(1);
  });
});
