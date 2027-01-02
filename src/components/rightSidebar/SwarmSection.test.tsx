import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "../../lib/i18n/runtime";
import { PEER_RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { attachOverlay } from "../../lib/interaction/overlay";
import { createSwarmStore } from "../../lib/swarm/swarmStore";
import { formatBgWorkAge } from "../../lib/threads/activeWork";
import { formatFullTimestamp } from "../../lib/timeFormat";
import { fakePluginClient } from "../../test/fakePluginClient";
import { stubMatchMedia } from "../../test/domStubs";
import cardStyles from "./Workflow.module.css";
import SwarmSection from "./SwarmSection";

let dispose: () => void;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(originServerId?: string) {
  stubMatchMedia();
  const peer = fakePluginClient();
  const [thread, setThread] = createSignal(originServerId ? "owner" : "mac:owner");
  const [frozen, setFrozen] = createSignal(false);
  let store!: ReturnType<typeof createSwarmStore>;
  dispose = render(() => {
    store = createSwarmStore({
      hosts: () => [{ serverId: "mac", client: peer.client }],
      primaryHostId: () => "home",
    });
    return (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, swarms: store }}>
        <SwarmSection frozen={frozen()} resetKey={thread()} thread={thread()} />
      </PluginFeaturesContext>
    );
  }, document.body);
  flush();
  const push = (status = "active", activity = "working", unreadCount = 2) => {
    peer.push({
      runs: [
        {
          id: "r",
          originAgentId: "owner",
          originServerId,
          name: "check",
          startedAt: new Date().toISOString(),
          status,
          claims: [],
          signedOffCount: 0,
          peers: ["a", "b"].map((agentId) => ({
            agentId,
            name: agentId,
            provider: "codex",
            model: "gpt-5.4",
            status: "active",
            activity,
            unreadCount,
          })),
        },
      ],
    });
    flush();
  };
  push();
  return { setThread, setFrozen, peer, store, push };
}

it("keeps the board opener focused through remote activity updates and opens the correct run", () => {
  const { push, setFrozen, store } = mount();
  const action = document.querySelector<HTMLButtonElement>("section button")!;
  action.focus();
  setFrozen(true);
  flush();
  expect(action.dataset.tooltip).toBe(t("timeline.swarm.open"));
  expect(action.dataset.tooltipDetail).toContain(t("rightSidebar.activity.started"));
  const label = action.getAttribute("aria-label");
  push("active", "needs_input");
  expect(document.activeElement).toBe(action);
  expect(action.getAttribute("aria-label")).not.toBe(label);
  action.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r", trigger: action });
});

it("keeps Stop reachable and guarded on peer loss", () => {
  const { peer } = mount();
  const stop = document.querySelector<HTMLButtonElement>("[data-arm]")!;
  expect(stop.getAttribute("aria-label")).toContain("check");
  stop.click();
  flush();
  expect(stop.dataset.tooltip).toBeUndefined();
  peer.close();
  flush();
  expect(stop.dataset.tooltip).toBe(t("timeline.workflow.offline"));
  expect(stop.disabled).toBe(false);
  expect(stop.getAttribute("aria-disabled")).toBe("true");
  stop.click();
  expect(peer.invoke).not.toHaveBeenCalled();
});

it("disarms inline Stop on Escape and only sends a confirmed stop to the owning host", () => {
  const { peer, store } = mount();
  const stop = document.querySelector<HTMLButtonElement>("[data-arm]")!;
  stop.click();
  flush();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flush();
  stop.click();
  flush();
  expect(peer.invoke).not.toHaveBeenCalled();
  stop.click();
  flush();
  expect(peer.invoke).toHaveBeenCalledWith("ren-swarm", "stop", { runId: "r" });
  expect(store.target()).toBeNull();
});

it("keeps only a board link on a peer, clears unrelated threads and retires coordinator cards", () => {
  const { setThread, store, push } = mount();
  setThread("mac:b");
  flush();
  const buttons = document.querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0]?.dataset.hostId).toBe("mac");
  expect(buttons[0]?.dataset.tooltipOverflowText).toBe("check");
  push("active", "working", 0);
  expect(buttons[0]?.dataset.tooltipOverflow).toBe("true");
  expect(buttons[0]?.dataset.tooltip).toBe("check");
  buttons[0]?.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
  setThread("owner");
  flush();
  expect(document.querySelector("section")).toBeNull();
  setThread("mac:owner");
  flush();
  expect(document.querySelector("section")).toBeTruthy();
  push("finished");
  expect(document.querySelector("section")).toBeNull();
});

it("returns to the sidebar opener when the board replaces a popover", () => {
  const { setThread, store } = mount();
  const opener = document.createElement("button");
  document.body.append(opener);
  const remove = attachOverlay({
    modal: false,
    contains: (target) => Boolean(target.closest("section")),
    opener: () => opener,
    onClose: () => {},
  });
  try {
    for (const thread of ["mac:owner", "mac:b"]) {
      setThread(thread);
      flush();
      const action = document.querySelector<HTMLButtonElement>("section button")!;
      action.click();
      flush();
      expect(store.target()?.trigger).toBe(opener);
    }
  } finally {
    remove();
  }
  const docked = document.querySelector<HTMLButtonElement>("section button")!;
  docked.click();
  flush();
  expect(store.target()?.trigger).toBe(docked);
});

it("reports stalled and idle peer summaries without falling back to zero waiting", () => {
  const { peer } = mount();
  peer.push({
    type: "upsert",
    run: {
      id: "r",
      originAgentId: "owner",
      name: "check",
      startedAt: new Date().toISOString(),
      status: "active",
      claims: [],
      signedOffCount: 0,
      peers: [
        {
          agentId: "a",
          name: "a",
          provider: "codex",
          model: "gpt-5.4",
          status: "active",
          activity: "working",
          stalledSince: new Date().toISOString(),
          unreadCount: 12,
        },
        {
          agentId: "b",
          name: "b",
          provider: "codex",
          model: "gpt-5.4",
          status: "active",
          activity: "working",
          unreadCount: 0,
        },
      ],
    },
  });
  flush();
  expect(document.body.textContent).toContain("1 stalled");
  expect(document.querySelector('[data-tone="stalled"]')).toBeTruthy();

  peer.push({
    type: "upsert",
    run: {
      id: "r",
      originAgentId: "owner",
      name: "check",
      startedAt: new Date().toISOString(),
      status: "active",
      claims: [],
      signedOffCount: 0,
      peers: [
        {
          agentId: "a",
          name: "a",
          provider: "codex",
          model: "gpt-5.4",
          status: "active",
          activity: "idle",
          unreadCount: 0,
        },
        {
          agentId: "b",
          name: "b",
          provider: "codex",
          model: "gpt-5.4",
          status: "active",
          activity: "idle",
          unreadCount: 0,
        },
      ],
    },
  });
  flush();
  expect(document.body.textContent).toContain("2 idle");
  expect(document.body.textContent).not.toContain("0 waiting");
});

it("opens the execution host board from the coordinator on primary", () => {
  const { store, peer } = mount("home");
  const opener = document.querySelector<HTMLButtonElement>("section button");
  expect(opener?.dataset.hostId).toBe("mac");
  opener?.click();
  flush();
  expect(store.target()).toMatchObject({ hostId: "mac", runId: "r" });
  peer.close();
  flush();
  expect(document.querySelector("[data-arm]")?.getAttribute("aria-disabled")).toBe("true");
});

it("places calm single-unit age on Row 2, keeps peer segments on Row 3, and freezes offline", () => {
  vi.useFakeTimers();
  const now = new Date("2026-12-25T12:00:00.000Z");
  vi.setSystemTime(now);
  const startedAt = new Date(now.getTime() - (8 * 60 + 14) * 1000).toISOString();
  const { peer } = mount();
  peer.push({
    type: "upsert",
    run: {
      id: "r",
      originAgentId: "owner",
      name: "check",
      startedAt,
      status: "active",
      claims: [],
      signedOffCount: 0,
      peers: [
        {
          agentId: "a",
          name: "a",
          provider: "codex",
          model: "gpt-5.4",
          status: "active",
          activity: "working",
          unreadCount: 0,
        },
        {
          agentId: "b",
          name: "b",
          provider: "codex",
          model: "gpt-5.4",
          status: "signed_off",
          activity: "idle",
          unreadCount: 0,
        },
      ],
    },
  });
  flush();

  const card = document.querySelector<HTMLElement>('[data-swarm-id="r"]')!;
  expect(card.querySelector(`.${cardStyles.summaryTop} .${cardStyles.age}`)).toBeNull();
  const ageEl = card.querySelector<HTMLElement>(`.${cardStyles.summaryMeta} .${cardStyles.age}`)!;
  expect(ageEl.textContent).toBe(formatBgWorkAge(startedAt, now.getTime()));
  expect(ageEl.textContent).not.toContain("14s");
  expect(card.querySelector(`.${cardStyles.summaryMeta} .${cardStyles.segments}`)).toBeNull();
  expect(
    card.querySelectorAll(
      `.${cardStyles.summary} > .${cardStyles.segments} .${cardStyles.segment}`,
    ),
  ).toHaveLength(2);
  const opener = card.querySelector<HTMLButtonElement>("button")!;
  expect(opener.dataset.tooltip).toBe(t("timeline.swarm.open"));
  expect(opener.dataset.tooltipDetail).toBe(
    [t("rightSidebar.activity.started"), formatFullTimestamp(startedAt)].join(" "),
  );

  peer.close();
  flush();
  vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS);
  flush();
  expect(card.hasAttribute("data-offline")).toBe(true);
  const frozenAge = ageEl.textContent;
  vi.advanceTimersByTime(120_000);
  flush();
  expect(ageEl.textContent).toBe(frozenAge);
});
