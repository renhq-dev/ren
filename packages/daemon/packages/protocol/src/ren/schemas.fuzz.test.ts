import { expect, it } from "vitest";
import type { ZodType } from "zod";
import { MAX_TITLE_INSTRUCTIONS, RenConfigPatchSchema, RenConfigSchema } from "./config.js";
import { HandoffTimelineItemSchema } from "./handoff.js";
import {
  HarnessDraftPrefSchema,
  NewThreadLocationSchema,
  ProjectDefaultSchema,
  SidebarFolderSchema,
  SidebarPoliciesSchema,
  SidebarSortModeSchema,
} from "./plugin-rpc-schemas.js";
import { createRng } from "./testkit.js";

it.each([0x321a, 0x321b, 0x321c, 0x321d])(
  "checks config, handoff and nested RPC schemas, seed %i",
  (seed) => {
    const rng = createRng(seed);
    const baseline = Object.getOwnPropertyDescriptors(Object.prototype);
    const keys = ["__proto__", "constructor", "prototype"];
    let nested: unknown = { polluted: true };
    for (let i = 0; i < 256; i++) nested = { [rng.pick(keys)]: nested };
    const huge = "界".repeat(65536);
    const text = rng.pick(["\udc00", "\ud800", huge, "ok"]);
    const config = {
      visuals: { enabled: rng.bool() },
      threadTitles: { enabled: true, instructions: "abc" },
      mainCheckoutAutoUpdate: { enabled: false },
      promptPredictions: { enabled: true, model: "a/b" },
    };
    const tool = {
      type: "tool_call",
      name: "read",
      status: "ok",
      detail: { type: "read", filePath: text },
      agentMessage: { event: "message", sender: { id: "one" }, text: "hi" },
    };
    const cases: [ZodType, Record<string, unknown>, string][] = [
      [RenConfigSchema, config, rng.pick(Object.keys(config))],
      [RenConfigPatchSchema, { visuals: config.visuals }, "visuals"],
      [HandoffTimelineItemSchema, tool, "detail"],
      [HandoffTimelineItemSchema, { type: "todo", items: [{ text }] }, "items"],
      [SidebarFolderSchema, { id: "f", name: text }, "id"],
      [NewThreadLocationSchema, { kind: "directory", directoryPath: text }, "directoryPath"],
      [NewThreadLocationSchema, { kind: "worktree", projectId: text }, "projectId"],
      [NewThreadLocationSchema, { kind: "workspace", workspaceId: text }, "workspaceId"],
      [HarnessDraftPrefSchema, { modelId: text }, "modelId"],
      [ProjectDefaultSchema, { kind: "profile", profileId: text }, "profileId"],
    ];
    for (const [schema, input, key] of cases) {
      const extra = Object.fromEntries(keys.map((name) => [name, nested]));
      const parsed = schema.parse({ ...input, ...extra });
      expect(parsed).toStrictEqual(input);
      expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
      const missing = { ...input };
      delete missing[key];
      expect(schema.safeParse(missing).success).toBe(
        schema === RenConfigPatchSchema || schema === HarnessDraftPrefSchema,
      );
      for (const value of [null, NaN, Infinity, -Infinity, rng.bool(), [text, nested], nested]) {
        const result = schema.safeParse({ ...input, [key]: value });
        const stripped = schema === RenConfigPatchSchema && value === nested;
        expect(result.success, key).toBe(stripped);
        expect(result.data).toEqual(stripped ? { visuals: {} } : undefined);
      }
    }
    for (const key of keys) {
      const policies = SidebarPoliciesSchema.safeParse({ [key]: true });
      expect(policies.success).toBe(key === "__proto__");
      expect(policies.data).toStrictEqual(key === "__proto__" ? {} : undefined);
      expect(SidebarSortModeSchema.safeParse(key).success).toBe(false);
    }
    for (const n of [255, 256, 257]) {
      const policies = Object.fromEntries(
        Array.from({ length: n }, (_, i) => ["peer-" + i, rng.bool()]),
      );
      expect(SidebarPoliciesSchema.safeParse(policies).success).toBe(n <= 256);
    }
    expect(SidebarSortModeSchema.safeParse(rng.pick(["attention", "recent", "name"])).success).toBe(
      true,
    );
    for (const instructions of ["\ud800", "x".repeat(MAX_TITLE_INSTRUCTIONS), huge]) {
      const threadTitles = { enabled: true, instructions };
      const valid = instructions.length <= MAX_TITLE_INSTRUCTIONS;
      expect(RenConfigPatchSchema.safeParse({ threadTitles }).success).toBe(valid);
      expect(RenConfigSchema.safeParse({ ...config, threadTitles }).success).toBe(valid);
    }
    for (const value of [huge, nested, NaN, [null, true]]) {
      expect(RenConfigPatchSchema.safeParse({ visuals: { enabled: value } }).success).toBe(false);
      expect(
        HandoffTimelineItemSchema.safeParse({
          ...tool,
          agentMessage: { event: "message", sender: value },
        }).success,
      ).toBe(false);
    }
    expect(Object.getOwnPropertyDescriptors(Object.prototype)).toEqual(baseline);
  },
);
