import { createSignal, For } from "solid-js";
import type {
  HarnessKeyMode as AntigravityKeyMode,
  HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import {
  API_KEY_OFF_LABEL,
  API_KEY_ON_LABEL,
  API_KEY_SWITCH_TYPE,
} from "../../lib/usage/apiKeyFallback";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { ApiKeySection, type ApiKeyControls } from "../settings/ApiKeySection";
import { OutOfQuotaCard } from "../timeline/OutOfQuotaCard";
import list from "../ui/SettingsList.module.css";
import { Caption, Specimen, WidthFrame } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./AntigravitySpecimens.module.css";

const DAY_MS = 86_400_000;
const NOW_MS = Date.now();
const RESETS_AT = new Date(NOW_MS + DAY_MS + 3 * 3_600_000).toISOString();

export function fakeKeyView(hasKey: boolean, mode: AntigravityKeyMode): HarnessKeyView {
  return {
    hasKey,
    hint: hasKey ? "…Q7xZ" : null,
    mode,
    keySince: mode === "key" ? new Date(NOW_MS - 3_600_000).toISOString() : null,
  };
}

export function fakeClaudeKeyView(hasKey: boolean, mode: AntigravityKeyMode): HarnessKeyView {
  return {
    hasKey,
    hint: hasKey ? "…9K2m" : null,
    mode,
    keySince: mode === "key" ? new Date(NOW_MS - 1_800_000).toISOString() : null,
  };
}

function fakeStore(
  hasKey: boolean,
  mode: AntigravityKeyMode,
  failed = false,
  restart = 3,
): ApiKeyControls {
  const [view, setView] = createSignal<HarnessKeyView | null>(fakeKeyView(hasKey, mode));
  const [switching, setSwitching] = createSignal(false);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    view,
    loadError: () => null,
    switching,
    load: async () => view(),
    saveKey: async (apiKey) => {
      await wait(600);
      if (apiKey.length < 12) throw new Error("Gemini rejected the API key. API key not valid.");
      setView(fakeKeyView(true, view()?.mode ?? "subscription"));
    },
    removeKey: async () => {
      await wait(400);
      setView(fakeKeyView(false, "subscription"));
    },
    busy: switching,
    switchFailure: () =>
      failed && view()?.mode === mode
        ? {
            target: mode,
            message: `1 thread couldn't restart on ${mode === "key" ? "the API key" : "your subscription"}.`,
          }
        : null,
    retrySwitch: async () => {},
    planModeSwitch: async () => ({ restart, busy: restart > 0 ? 1 : 0 }),
    switchMode: async (target) => {
      setSwitching(true);
      setView(fakeKeyView(true, target));
      await wait(restart > 0 ? 600 : 0);
      setSwitching(false);
    },
  };
}

function fakeClaudeStore(
  hasKey: boolean,
  mode: AntigravityKeyMode,
  failed = false,
  restart = 2,
): ApiKeyControls {
  const [view, setView] = createSignal<HarnessKeyView | null>(fakeClaudeKeyView(hasKey, mode));
  const [switching, setSwitching] = createSignal(false);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    view,
    loadError: () => null,
    switching,
    load: async () => view(),
    saveKey: async (apiKey) => {
      await wait(600);
      if (apiKey.length < 12) throw new Error("Anthropic rejected the API key. Invalid API key.");
      setView(fakeClaudeKeyView(true, view()?.mode ?? "subscription"));
    },
    removeKey: async () => {
      await wait(400);
      setView(fakeClaudeKeyView(false, "subscription"));
    },
    busy: switching,
    switchFailure: () =>
      failed && view()?.mode === mode
        ? {
            target: mode,
            message: `1 thread couldn't restart on ${mode === "key" ? "the API key" : "your subscription"}.`,
          }
        : null,
    retrySwitch: async () => {},
    planModeSwitch: async () => ({ restart, busy: restart > 0 ? 1 : 0 }),
    switchMode: async (target) => {
      setSwitching(true);
      setView(fakeClaudeKeyView(true, target));
      await wait(restart > 0 ? 600 : 0);
      setSwitching(false);
    },
  };
}

const DIVIDERS: TimelineItem[] = [
  { key: "design-api-key-on", type: API_KEY_SWITCH_TYPE, text: API_KEY_ON_LABEL },
  { key: "design-api-key-off", type: API_KEY_SWITCH_TYPE, text: API_KEY_OFF_LABEL },
];

export const API_KEY_DIVIDERS = DIVIDERS;

export function AntigravityKeySpecimen() {
  const states = [
    { label: "No key", store: fakeStore(false, "subscription"), state: "none" },
    { label: "Saved, on subscription", store: fakeStore(true, "subscription"), state: "saved" },
    { label: "On API key", store: fakeStore(true, "key"), state: "key" },
    { label: "No open threads", store: fakeStore(true, "subscription", false, 0), state: "idle" },
    { label: "A thread couldn't restart", store: fakeStore(true, "key", true), state: "failed" },
    {
      label: "Key removed, a thread couldn't restart",
      store: fakeStore(false, "subscription", true),
      state: "removed",
    },
  ];
  return (
    <Specimen
      title="Gemini API key"
      source="ApiKeySection.tsx"
      note="Antigravity's harness detail: paste a key once, then turn Use API key on or off anytime. With threads open the switch asks first and counts the ones it restarts, and with none open it switches at once. The (i) opens How the API key works."
      wide
    >
      <WidthFrame>
        <div class={styles.grid}>
          <For each={states}>
            {(entry) => (
              <div class={s.recessed} data-design-antigravity={entry.state}>
                <Caption>{entry.label}</Caption>
                <div class={list.list}>
                  <ApiKeySection harness="antigravity" store={entry.store} connected />
                </div>
              </div>
            )}
          </For>
        </div>
      </WidthFrame>
    </Specimen>
  );
}

export function ClaudeKeySpecimen() {
  const states = [
    { label: "No key", store: fakeClaudeStore(false, "subscription"), state: "none" },
    {
      label: "Saved, on subscription",
      store: fakeClaudeStore(true, "subscription"),
      state: "saved",
    },
    { label: "On API key", store: fakeClaudeStore(true, "key"), state: "key" },
    {
      label: "No open threads",
      store: fakeClaudeStore(true, "subscription", false, 0),
      state: "idle",
    },
    {
      label: "A thread couldn't restart",
      store: fakeClaudeStore(true, "key", true),
      state: "failed",
    },
  ];
  return (
    <Specimen
      title="Claude API key"
      source="ApiKeySection.tsx"
      note="Default Claude Code account's harness detail on this host: applies only to threads on the default Claude Code account, never alternate accounts."
      wide
    >
      <WidthFrame>
        <div class={styles.grid}>
          <For each={states}>
            {(entry) => (
              <div class={s.recessed} data-design-claude={entry.state}>
                <Caption>{entry.label}</Caption>
                <div class={list.list}>
                  <ApiKeySection harness="claude" store={entry.store} connected />
                </div>
              </div>
            )}
          </For>
        </div>
      </WidthFrame>
    </Specimen>
  );
}

export function OutOfQuotaSpecimen() {
  const card = (harness: "antigravity" | "claude", claude = false) => ({
    harness,
    turnKey:
      harness === "claude"
        ? "design-quota-personal-claude"
        : claude
          ? "design-quota-claude"
          : "design-quota",
    claude,
    resetsAt: RESETS_AT,
  });
  const noop = async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  };
  const [continuing, setContinuing] = createSignal(false);
  const continueOnKey = async () => {
    setContinuing(true);
    await noop();
    setContinuing(false);
  };
  return (
    <Specimen
      title="Out of quota"
      source="OutOfQuotaCard.tsx"
      note="Below an Antigravity or default Claude Code account turn that ended out of quota. Wait hides it for that turn."
      wide
    >
      <WidthFrame>
        <div class={styles.column}>
          <div data-design-quota="no-key">
            <Caption>Antigravity, no key</Caption>
            <OutOfQuotaCard
              card={card("antigravity", false)}
              hasKey={false}
              nowMs={NOW_MS}
              connected
              continuing={false}
              error={null}
              onSaveKey={noop}
              onContinue={noop}
              onWait={() => {}}
            />
          </div>
          <div data-design-quota="key">
            <Caption>Antigravity, key saved</Caption>
            <OutOfQuotaCard
              card={card("antigravity", false)}
              hasKey
              nowMs={NOW_MS}
              connected
              continuing={continuing()}
              error={null}
              onSaveKey={noop}
              onContinue={continueOnKey}
              onWait={() => {}}
            />
          </div>
          <div data-design-quota="claude-key">
            <Caption>Default Claude Code account, key saved</Caption>
            <OutOfQuotaCard
              card={card("claude", false)}
              accountTag="Default"
              hasKey
              nowMs={NOW_MS}
              connected
              continuing={continuing()}
              error={null}
              onSaveKey={noop}
              onContinue={continueOnKey}
              onWait={() => {}}
            />
          </div>
          <div data-design-quota="claude-no-key">
            <Caption>Default Claude Code account, no key</Caption>
            <OutOfQuotaCard
              card={card("claude", false)}
              hasKey={false}
              nowMs={NOW_MS}
              connected
              continuing={false}
              error={null}
              onSaveKey={noop}
              onContinue={noop}
              onWait={() => {}}
            />
          </div>
          <div data-design-quota="error">
            <Caption>Continue failed</Caption>
            <OutOfQuotaCard
              card={card("antigravity", false)}
              hasKey
              nowMs={NOW_MS}
              connected
              continuing={false}
              error="Couldn't send message. Thread is closed."
              onSaveKey={noop}
              onContinue={noop}
              onWait={() => {}}
            />
          </div>
          <div data-design-quota="claude">
            <Caption>Claude model on Antigravity</Caption>
            <OutOfQuotaCard
              card={card("antigravity", true)}
              hasKey
              nowMs={NOW_MS}
              connected
              continuing={false}
              error={null}
              onSaveKey={noop}
              onContinue={noop}
              onWait={() => {}}
            />
          </div>
        </div>
      </WidthFrame>
    </Specimen>
  );
}
