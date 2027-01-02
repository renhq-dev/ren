import { expect, test } from "vitest";
import {
  DiffSubscribeRequestSchema,
  DiffSubscribeResponseSchema,
  ServerInfoStatusPayloadSchema,
} from "./messages.js";

test("accepts explicit endpoints without changing legacy schemas", () => {
  const request = {
    type: "diff.subscribe.request",
    requestId: "r",
    cwd: "/repo",
    base: { kind: "rev", rev: "v1" },
    head: { kind: "worktree" },
    mergeBase: true,
  };
  expect(DiffSubscribeRequestSchema.parse(request)).toEqual(request);
  expect(DiffSubscribeRequestSchema.parse({ ...request, includeBodies: false })).toEqual({
    ...request,
    includeBodies: false,
  });
  expect(DiffSubscribeRequestSchema.parse({ ...request, includeBodies: true })).toEqual({
    ...request,
    includeBodies: true,
  });
  expect(
    DiffSubscribeRequestSchema.safeParse({ ...request, includeBodies: "no" }).success,
  ).toBe(false);
  expect(
    DiffSubscribeRequestSchema.safeParse({ ...request, base: { kind: "unknown" } }).success,
  ).toBe(false);
  expect(
    DiffSubscribeResponseSchema.safeParse({
      type: "diff.subscribe.response",
      payload: { requestId: "r", subscriptionId: "s", slot: 256, error: null },
    }).success,
  ).toBe(false);
  const info = ServerInfoStatusPayloadSchema.parse({
    status: "server_info",
    serverId: "srv_test",
    features: { renDiffSummary: true },
  });
  expect(info.features?.renDiffSummary).toBe(true);
});
