import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import { HarnessScopeContext, type HarnessScope } from "../../lib/harnesses/harnessScopeContext";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { HarnessSwitch, TimelineItem } from "../../lib/timeline/timeline";
import { TimelineRow } from "./TimelineRow";

const mountRow = (item: TimelineItem, scope: HarnessScope) =>
  render(
    () => (
      <HarnessScopeContext value={scope}>
        <TimelineRow item={item} />
      </HarnessScopeContext>
    ),
    document.body,
  );

const CATALOG: HarnessCatalogEntry[] = [
  {
    harnessId: "antigravity",
    label: "Antigravity",
    defaultPermissionId: "default",
    models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5", reasoningOptions: [] }],
    permissions: [],
  },
  {
    harnessId: "claude",
    label: "Claude Code",
    defaultPermissionId: "default",
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", reasoningOptions: [] },
    ],
    permissions: [],
  },
  {
    harnessId: "claude-work",
    label: "Claude Code (Work)",
    defaultPermissionId: "default",
    models: [{ id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] }],
    permissions: [],
  },
];

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  resetRegisteredAlternateAccounts();
});

const mountSwitch = (
  change: Omit<HarnessSwitch, "context">,
  context: HarnessSwitch["context"] = { includedItems: 3, truncated: false },
) => {
  const item: TimelineItem = {
    key: "switch",
    type: "provider_switch",
    harnessSwitch: { ...change, context },
  };
  dispose = mountRow(item, { catalog: () => CATALOG });
  return document.body.querySelector<HTMLDivElement>('[role="separator"]')!;
};

const marks = (side: Element) =>
  [...side.querySelectorAll(":scope > svg")].map((svg) => {
    if (svg.innerHTML.includes("M20.998")) return "claude-code";
    if (svg.innerHTML.includes("M21.751")) return "antigravity";
    return "model";
  });

const parts = (el: Element) =>
  [...el.children].map((child) =>
    child.tagName.toLowerCase() === "svg" ? "icon" : child.textContent,
  );

describe("Harness switch rule", () => {
  it("names the harness and account on each side when the harness changes, with the arrow ending the from side", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work" },
    ]);
    const rule = mountSwitch({
      fromHarness: "antigravity",
      toHarness: "claude-work",
      fromModel: "claude-opus-5-5",
      toModel: "claude-opus-5-5",
    });

    const from = rule.querySelector('[data-rule-side="from"]')!;
    const to = rule.querySelector('[data-rule-side="to"]')!;
    expect(parts(from)).toEqual(["icon", "Antigravity", "icon", "Claude Opus 5.5", "→"]);
    expect(parts(to)).toEqual(["icon", "Claude Code", "Work", "icon", "Opus 5.5"]);
    expect(marks(from)).toEqual(["antigravity", "model"]);
    expect(marks(to)).toEqual(["claude-code", "model"]);
    expect(from.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(rule.getAttribute("aria-label")).toBe(
      "Antigravity, Claude Opus 5.5 to Claude Code (Work), Opus 5.5",
    );
  });

  it("names both accounts when switching between accounts of one harness on the same model", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work" },
    ]);
    const rule = mountSwitch({
      fromHarness: "claude",
      toHarness: "claude-work",
      fromModel: "claude-opus-5-5",
      toModel: "claude-opus-5-5",
    });

    const from = rule.querySelector('[data-rule-side="from"]')!;
    const to = rule.querySelector('[data-rule-side="to"]')!;
    expect(parts(from)).toEqual(["icon", "Claude Code", "Default", "icon", "Opus 5.5", "→"]);
    expect(parts(to)).toEqual(["icon", "Claude Code", "Work", "icon", "Opus 5.5"]);
    expect(marks(from)).toEqual(["claude-code", "model"]);
    expect(marks(to)).toEqual(["claude-code", "model"]);
  });

  it("shows only the harness pair on a side with no model", () => {
    const rule = mountSwitch({
      fromHarness: "antigravity",
      toHarness: "claude",
      fromModel: null,
      toModel: "claude-sonnet-5-5",
    });

    expect(parts(rule.querySelector('[data-rule-side="from"]')!)).toEqual([
      "icon",
      "Antigravity",
      "→",
    ]);
    expect(parts(rule.querySelector('[data-rule-side="to"]')!)).toEqual([
      "icon",
      "Claude Code",
      "icon",
      "Sonnet 5.5",
    ]);
    expect(rule.getAttribute("aria-label")).toBe("Antigravity to Claude Code, Sonnet 5.5");
  });

  it("keeps a model-only switch to its two models", () => {
    const rule = mountSwitch({
      fromHarness: "claude",
      toHarness: "claude",
      fromModel: "claude-sonnet-5-5",
      toModel: "claude-opus-5-5",
    });

    expect(rule.querySelector("[data-rule-side]")).toBeNull();
    expect(rule.querySelectorAll("svg")).toHaveLength(2);
    expect(rule.textContent).toBe("Sonnet 5.5→Opus 5.5");
    expect(rule.getAttribute("aria-label")).toBe("Sonnet 5.5 to Opus 5.5");
  });

  it("tags the account once on a model-only switch on an alternate account", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work" },
    ]);
    const rule = mountSwitch({
      fromHarness: "claude-work",
      toHarness: "claude-work",
      fromModel: "claude-sonnet-5-5",
      toModel: "claude-opus-5-5",
    });

    expect(rule.querySelectorAll("[data-account-tag]")).toHaveLength(1);
    expect(rule.textContent).toBe("claude-sonnet-5-5→Opus 5.5Work");
    expect(rule.getAttribute("aria-label")).toBe("claude-sonnet-5-5 to Opus 5.5 (Work)");
  });

  it("prefixes the harness once on a model-only switch when another harness runs the same brand", () => {
    const gemini = (harnessId: string, label: string): HarnessCatalogEntry => ({
      harnessId,
      label,
      models: [
        { id: "gemini-3-pro", label: "Gemini 3 Pro", reasoningOptions: [] },
        { id: "gemini-3-flash", label: "Gemini 3 Flash", reasoningOptions: [] },
      ],
      permissions: [],
    });
    const item: TimelineItem = {
      key: "switch",
      type: "provider_switch",
      harnessSwitch: {
        fromHarness: "antigravity",
        toHarness: "antigravity",
        fromModel: "gemini-3-pro",
        toModel: "gemini-3-flash",
        context: { includedItems: 3, truncated: false },
      },
    };
    dispose = mountRow(item, {
      catalog: () => [gemini("antigravity", "Antigravity"), gemini("gemini", "Gemini CLI")],
    });
    const rule = document.body.querySelector<HTMLDivElement>('[role="separator"]')!;
    const from = rule.querySelector('[data-rule-side="from"]')!;
    const to = rule.querySelector('[data-rule-side="to"]')!;
    expect(parts(from)).toEqual(["Antigravity", "icon", "Gemini 3 Pro", "→"]);
    expect(parts(to)).toEqual(["icon", "Gemini 3 Flash"]);
    expect(rule.textContent).toBe("AntigravityGemini 3 Pro→Gemini 3 Flash");
    expect(rule.getAttribute("aria-label")).toBe("Antigravity / Gemini 3 Pro to Gemini 3 Flash");
  });

  it("renders as a static non-interactive separator without disclosure chrome across context states", () => {
    const cases: HarnessSwitch["context"][] = [
      { includedItems: 64, truncated: true },
      { includedItems: 12, truncated: false },
      { includedItems: 0, truncated: true },
      null,
    ];
    for (const context of cases) {
      const rule = mountSwitch(
        { fromHarness: "claude", toHarness: "antigravity", fromModel: null, toModel: null },
        context,
      );

      expect(rule.tagName).toBe("DIV");
      expect(rule.getAttribute("role")).toBe("separator");
      expect(rule.getAttribute("aria-label")).toBe("Claude Code to Antigravity");
      expect(rule.hasAttribute("data-disclosure")).toBe(false);
      expect(rule.hasAttribute("aria-expanded")).toBe(false);
      expect(document.body.querySelector("button")).toBeNull();
      expect(document.body.querySelector("[data-disclosure-chevron]")).toBeNull();
      expect(document.body.querySelector("[data-trail]")).toBeNull();
      expect(document.body.textContent).toBe("Claude Code→Antigravity");

      dispose?.();
      dispose = null;
      document.body.replaceChildren();
    }
  });

  it("resolves remote-only alternate accounts from host alternateAccounts without local registry entries", () => {
    const remoteCatalog: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        defaultPermissionId: "default",
        models: [{ id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] }],
        permissions: [],
      },
      {
        harnessId: "claude-remote",
        label: "Claude Code (Remote)",
        parentHarnessId: "claude",
        defaultPermissionId: "default",
        models: [
          { id: "claude-opus-5-5", label: "Opus 5.5", reasoningOptions: [] },
          { id: "claude-sonnet-5-5", label: "Sonnet 5.5", reasoningOptions: [] },
        ],
        permissions: [],
      },
    ];
    const remoteAccounts = [
      { id: "claude-remote", parentHarnessId: "claude", label: "Remote", enabled: true },
    ];
    const item: TimelineItem = {
      key: "remote-switch",
      type: "provider_switch",
      harnessSwitch: {
        fromHarness: "claude",
        toHarness: "claude-remote",
        fromModel: "claude-opus-5-5",
        toModel: "claude-sonnet-5-5",
        context: { includedItems: 2, truncated: false },
      },
    };
    dispose = mountRow(item, {
      catalog: () => remoteCatalog,
      alternateAccounts: () => remoteAccounts,
    });
    const rule = document.body.querySelector<HTMLDivElement>('[role="separator"]')!;
    const from = rule.querySelector('[data-rule-side="from"]')!;
    const to = rule.querySelector('[data-rule-side="to"]')!;
    expect(parts(from)).toEqual(["icon", "Claude Code", "Default", "icon", "Opus 5.5", "→"]);
    expect(parts(to)).toEqual(["icon", "Claude Code", "Remote", "icon", "Sonnet 5.5"]);
    expect(rule.getAttribute("aria-label")).toBe(
      "Claude Code (Default), Opus 5.5 to Claude Code (Remote), Sonnet 5.5",
    );
  });
});
