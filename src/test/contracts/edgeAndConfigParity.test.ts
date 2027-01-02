import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OxlintOverride } from "oxlint";
import { describe, expect, it } from "vitest";
import oxlint from "../../../oxlint.config.ts";
import { overrideProblems } from "../../../scripts/lib/oxlint-coverage";
import { createLocalRoutes } from "../../../server/localRoutes";
import { EDGE_ROUTES, EDGE_WS_ROUTES } from "../../lib/platform/edgeContract";
import { DICTATION_LIVE_PATH } from "../../lib/dictation/dictationLiveProtocol";
import {
  isNode,
  lineAt,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  unwrapExpr,
  walkWithAncestors,
} from "../ast";
import { filesUnder, isShipped, read, ROOT } from "./lib/sources";

interface RouteSpecLike {
  readonly path: string;
  readonly methods: readonly string[];
}

function findEdgeRouteParityProblems(
  registered: readonly RouteSpecLike[],
  contract: readonly RouteSpecLike[],
): string[] {
  const problems: string[] = [];
  const collect = (label: string, list: readonly RouteSpecLike[]): Set<string> => {
    const seen = new Set<string>();
    for (const route of list) {
      for (const method of route.methods) {
        const key = `${method} ${route.path}`;
        if (seen.has(key)) problems.push(`duplicate in ${label}: ${key}`);
        seen.add(key);
      }
    }
    return seen;
  };
  const registeredSet = collect("server routes", registered);
  const contractSet = collect("EDGE_ROUTES", contract);
  for (const key of [...registeredSet].sort()) {
    if (!contractSet.has(key)) {
      problems.push(`missing in EDGE_ROUTES (registered on server): ${key}`);
    }
  }
  for (const key of [...contractSet].sort()) {
    if (!registeredSet.has(key)) {
      problems.push(`missing on server (declared in EDGE_ROUTES): ${key}`);
    }
  }
  return problems;
}

describe("Edge routes and configuration parity", () => {
  it("keeps server/localRoutes.ts and server/localMediaRoutes.ts in exact parity with EDGE_ROUTES", () => {
    const local = createLocalRoutes({
      stateDir: os.tmpdir(),
      releaseCheckEnabled: false,
      env: {},
    });
    try {
      const contractRoutes: RouteSpecLike[] = Object.values(EDGE_ROUTES).map((route) => ({
        path: route.path,
        methods: "methods" in route ? route.methods : [route.method],
      }));
      expect(
        findEdgeRouteParityProblems(local.routes, contractRoutes),
        "Every HTTP route and method registered by createLocalRoutes() must match EDGE_ROUTES in src/lib/platform/edgeContract.ts with zero drift",
      ).toEqual([]);
      expect(DICTATION_LIVE_PATH).toBe(EDGE_WS_ROUTES.voiceLive.path);
    } finally {
      local.close();
    }
  });

  it("reports duplicate, missing and unregistered route methods", () => {
    const parity = findEdgeRouteParityProblems(
      [
        { path: "/api/a", methods: ["GET", "GET"] },
        { path: "/api/srv", methods: ["POST"] },
      ],
      [
        { path: "/api/a", methods: ["GET"] },
        { path: "/api/contract", methods: ["GET"] },
      ],
    );
    expect(parity).toEqual([
      "duplicate in server routes: GET /api/a",
      "missing in EDGE_ROUTES (registered on server): POST /api/srv",
      "missing on server (declared in EDGE_ROUTES): GET /api/contract",
    ]);
  });

  it("keeps oxlint.config.ts override file lists pruned to existing, non-duplicate paths", () => {
    const problems = overrideProblems(oxlint.overrides, (entry) =>
      existsSync(path.join(ROOT, entry)),
    );
    expect(
      problems,
      "Prune missing, duplicate, or glob-covered entries from overrides in oxlint.config.ts",
    ).toEqual([]);
  });

  it("disallows solid/reactivity overrides in oxlint.config.ts", () => {
    const reactivityOverrides = oxlint.overrides.filter(
      ({ rules }: OxlintOverride) => rules?.["solid/reactivity"] === "off",
    );
    expect(
      reactivityOverrides,
      "solid/reactivity overrides in oxlint.config.ts are ratcheted to 0 across shipped and test files",
    ).toEqual([]);
  });

  it("does not re-enable css raw imports in vitest.config.ts", () => {
    const config = read("vitest.config.ts");
    expect(
      /[?]raw\b/.test(config),
      "Keep raw CSS imports disabled in vitest.config.ts to avoid pinning stylesheets in tests",
    ).toBe(false);
  });

  it("preloads lazy inline timeline components and row data before measurement completes", () => {
    const overlays = new Set([
      "FilePreviewDialog.tsx:FilePreviewView",
      "StatusRow.tsx:WaitingMenu",
      "Timeline.tsx:RewindDialog",
      "Timeline.tsx:TimelineSearchBar",
      "VisualDialog.tsx:VisualDialogView",
    ]);
    const preloadedInline = new Set([
      "MessageSegmentView.tsx:VisualFrame",
      "OutOfQuotaTail.tsx:OutOfQuotaCard",
      "TimelineRow.tsx:PrTimelineRow",
      "TimelineRow.tsx:SwarmRow",
      "TimelineRow.tsx:TurnDiffStrip",
      "TimelineRow.tsx:WorkflowRow",
    ]);
    const registeredPreloaders = new Set<string>();
    const inline: string[] = [];
    let measured = false;
    const dir = "src/components/timeline";
    for (const file of filesUnder(dir).filter(isShipped)) {
      const code = read(file);
      const relative = file.slice(dir.length + 1);
      const { program, module } = parseTsModule(file, code);
      const aliases = new Set(["lazy"]);
      for (const item of module.staticImports) {
        if (item.moduleRequest.value !== "solid-js") continue;
        for (const entry of item.entries) {
          if (entry.importName.name === "lazy") aliases.add(entry.localName.value);
        }
      }
      walkWithAncestors(program, (node, ancestors) => {
        if (node.type !== "CallExpression" || !isNode(node.callee)) return;
        const callee = unwrapExpr(node.callee);
        const name = callee.type === "MemberExpression" ? memberPropertyName(callee) : callee.name;
        if (typeof name !== "string") return;
        if (aliases.has(name)) {
          const declaration = ancestors.at(-1);
          const id =
            declaration?.type === "VariableDeclarator" &&
            isNode(declaration.id) &&
            typeof declaration.id.name === "string"
              ? declaration.id.name
              : lineAt(code, node.start);
          const key = `${relative}:${id}`;
          if (!overlays.delete(key) && !preloadedInline.delete(key)) inline.push(key);
        }
        if (name === "registerVisualFramePreloader" || name === "registerTimelineChunkPreloader") {
          registeredPreloaders.add(`${relative}:${name}`);
        }
        if (
          relative === "timelineViewport.ts" &&
          name === "preloadTimelineRows" &&
          ancestors.some(
            (parent) => parent.type === "Property" && propertyKeyName(parent) === "measure",
          )
        )
          measured = true;
      });
    }
    expect(measured).toBe(true);
    expect(inline).toEqual([]);
    expect([...overlays]).toEqual([]);
    expect([...preloadedInline]).toEqual([]);
    expect([...registeredPreloaders].sort()).toEqual([
      "MessageSegmentView.tsx:registerVisualFramePreloader",
      "OutOfQuotaTail.tsx:registerTimelineChunkPreloader",
      "TimelineRow.tsx:registerTimelineChunkPreloader",
    ]);
  });
});
