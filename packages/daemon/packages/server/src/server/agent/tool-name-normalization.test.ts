import { describe, expect, it } from "vitest";

import { getRenToolLeafName, isRenToolName } from "@ren/protocol/tool-name-normalization";

describe("isRenToolName", () => {
  it("detects Claude Code format", () => {
    expect(isRenToolName("mcp__ren__create_agent")).toBe(true);
    expect(isRenToolName("mcp__ren__list_agents")).toBe(true);
  });

  it("detects ren_voice variant", () => {
    expect(isRenToolName("mcp__ren_voice__create_agent")).toBe(true);
    expect(isRenToolName("ren_voice.create_agent")).toBe(true);
  });

  it("excludes speak tools", () => {
    expect(isRenToolName("mcp__ren_voice__speak")).toBe(false);
    expect(isRenToolName("mcp__ren__speak")).toBe(false);
    expect(isRenToolName("ren.speak")).toBe(false);
  });

  it("detects Codex dot format", () => {
    expect(isRenToolName("ren.create_agent")).toBe(true);
  });

  it("rejects non-ren tools", () => {
    expect(isRenToolName("Bash")).toBe(false);
    expect(isRenToolName("Read")).toBe(false);
    expect(isRenToolName("mcp__other_server__some_tool")).toBe(false);
  });
});

describe("getRenToolLeafName", () => {
  it("extracts leaf from Claude Code format", () => {
    expect(getRenToolLeafName("mcp__ren__create_agent")).toBe("create_agent");
  });

  it("extracts leaf from Codex format", () => {
    expect(getRenToolLeafName("ren.create_agent")).toBe("create_agent");
    expect(getRenToolLeafName("ren.list_agents")).toBe("list_agents");
  });

  it("returns null for non-ren tools", () => {
    expect(getRenToolLeafName("Bash")).toBeNull();
  });
});
