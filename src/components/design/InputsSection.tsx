import { ownedRef } from "../../lib/ownedRef";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { Portal } from "@solidjs/web";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import ExternalLink from "@lucide/solid/icons/external-link";
import GitCompareArrows from "@lucide/solid/icons/git-compare-arrows";
import GripVertical from "@lucide/solid/icons/grip-vertical";
import Mic from "@lucide/solid/icons/mic";
import Plus from "@lucide/solid/icons/plus";
import Sparkles from "@lucide/solid/icons/sparkles";
import Tags from "@lucide/solid/icons/tags";
import { resolveModelBrand } from "../../lib/harnesses/models";
import { Keyed } from "../../lib/keyed";
import { createFlipController } from "../../lib/motion/flip";
import type { HoverGlideHandle } from "../../lib/motion/hoverGlide";
import {
  createListDragController,
  type ListDragController,
  type ListDragSnapshot,
} from "../../lib/motion/listDrag";
import { HarnessIcon, ModelIcon } from "../shared/BrandIcons";
import { Button } from "../ui/Button";
import buttons from "../ui/Button.module.css";
import addHarness from "../settings/AddHarnessList.module.css";
import { ReorderRow } from "../settings/ReorderRow";
import reorder from "../settings/ReorderRow.module.css";
import { FactList } from "../settings/SettingsParts";
import parts from "../settings/SettingsParts.module.css";
import { glideSettingsRows, glideSplitRows } from "../settings/settingsGlide";
import { ChoiceRow } from "../ui/ChoiceRow";
import form from "../ui/FormControls.module.css";
import { EditToggle, focusMoved } from "../ui/ReorderControls";
import { SearchField } from "../ui/SearchField";
import { Select } from "../ui/Select";
import list from "../ui/SettingsList.module.css";
import { Switch } from "../ui/Switch";
import type { TimelineSearchView } from "../../lib/timeline/searchBarController";
import { TimelineSearchBar } from "../timeline/TimelineSearchBar";
import { DICTATION_ENGINE_LABELS } from "../../lib/dictation/dictationConfig";
import { AntigravityKeySpecimen, ClaudeKeySpecimen } from "./AntigravitySpecimens";
import { MODEL_GROUPS, MODEL_OPTIONS, STRESS_PATH, ZONE_OPTIONS } from "./fixtures";
import { Caption, Section, Specimen, useCopy, WidthFrame } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./InputsSection.module.css";

const REORDER_ROWS = [
  {
    id: "review",
    title: "Deep review",
    subtitle: "Claude Code / Opus 5.5",
    notes: "Reads the whole diff first",
  },
  { id: "fix", title: "Quick fix", subtitle: "Codex / GPT-6.3 Astra" },
  { id: "plan", title: "Planner", subtitle: "Antigravity / Gemini Carbon" },
];

function ReorderCardSpecimen() {
  const copy = useCopy();
  const [rows, setRows] = createSignal(REORDER_ROWS);
  const [editing, setEditing] = createSignal(true);
  const [dragState, setDragState] = createSignal<ListDragSnapshot>({ phase: "idle" });
  const flip = createFlipController();
  let listWrap: HTMLDivElement | undefined;
  const [cardEl, setCardEl] = createSignal<HTMLDivElement>();
  let glide: HoverGlideHandle | undefined;
  let dragController: ListDragController | undefined;
  onCleanup(() => flip.cancel());
  const rowIds = createMemo(() => rows().map((row) => row.id));
  const canDragSpecimen = createMemo(() => editing() && rows().length > 1);
  const activeDrag = createMemo(() => {
    const state = dragState();
    return state.phase === "idle" ? null : state;
  });
  const dragBusy = createMemo(() => activeDrag() !== null);
  const dropLine = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" ? state.target : null;
  });
  const dragGhost = createMemo(() => {
    const active = activeDrag();
    if (!active) return null;
    const row = rows().find((item) => item.id === active.id);
    return row ? { row, rect: active.rect } : null;
  });
  const moveTo = (id: string, toIndex: number) => {
    const next = [...rows()];
    const from = next.findIndex((row) => row.id === id);
    if (from < 0) return;
    const target = Math.max(0, Math.min(next.length - 1, toIndex));
    if (target === from) return;
    next.splice(target, 0, ...next.splice(from, 1));
    flip.run(cardEl(), () => setRows(next));
  };
  const move = (id: string, delta: -1 | 1) => {
    const from = rows().findIndex((row) => row.id === id);
    if (from < 0) return;
    const to = from + delta;
    if (to < 0 || to >= rows().length) return;
    moveTo(id, to);
    focusMoved(cardEl(), id, delta, to, rows().length);
  };
  createEffect(
    () => (canDragSpecimen() ? cardEl() : undefined),
    (el) => {
      if (!el) return undefined;
      const controller = createListDragController({
        listEl: el,
        getIndicatorOriginEl: () => listWrap ?? el,
        canStart: canDragSpecimen,
        getItemIds: rowIds,
        measureGhost: (itemEl) => {
          const rect = itemEl.getBoundingClientRect();
          const notes = itemEl.querySelector<HTMLElement>("[data-specimen-notes]");
          const notesHeight = notes ? notes.getBoundingClientRect().height + 2 : 0;
          const height = Math.max(48, Math.round(rect.height - notesHeight));
          const top = rect.top + Math.round((rect.height - height) / 2);
          return { left: rect.left, top, width: rect.width, height };
        },
        onDragStart: () => {
          flip.cancel();
          glide?.reset();
        },
        onStateChange: setDragState,
        onDrop: moveTo,
      });
      dragController = controller;
      return () => {
        controller.dispose();
        if (dragController === controller) dragController = undefined;
      };
    },
  );
  return (
    <WidthFrame>
      <div class={s.stack}>
        <div>
          <EditToggle editing={editing()} onToggle={() => setEditing((on) => !on)} />
        </div>
        <div class={s.recessed}>
          <div
            ref={ownedRef((el) => {
              listWrap = el;
              return () => {
                if (listWrap === el) listWrap = undefined;
              };
            })}
            class={`${list.list} ${reorder.dragList}`}
          >
            <div
              ref={ownedRef((el) => {
                setCardEl(el);
                glide = glideSplitRows(el, {
                  suspended: () => flip.isCapturing() || flip.isActive() || dragBusy(),
                });
                return () => {
                  glide?.stop();
                  glide = undefined;
                  if (untrack(cardEl) === el) setCardEl(undefined);
                };
              })}
              class={`${list.groupCard} ${reorder.dragCard}`}
            >
              <Keyed each={rows()} by={(row) => row.id}>
                {(row, index) => {
                  const sourcePhase = createMemo(() => {
                    const active = activeDrag();
                    return active && active.id === row().id ? active.phase : undefined;
                  });
                  return (
                    <ReorderRow
                      id={row().id}
                      label={row().title}
                      index={index()}
                      count={rows().length}
                      editing={editing()}
                      dragSource={sourcePhase()}
                      onMove={(delta) => move(row().id, delta)}
                    >
                      <span class={list.body}>
                        <span class={list.title}>
                          {copy(
                            row().title,
                            `${row().title} for long investigations across every repository`,
                          )}
                        </span>
                        <span class={list.subtitle}>{row().subtitle}</span>
                        <Show when={row().notes}>
                          {(notes) => (
                            <span class={list.subtitle} data-specimen-notes="true">
                              {notes()}
                            </span>
                          )}
                        </Show>
                      </span>
                    </ReorderRow>
                  );
                }}
              </Keyed>
            </div>
            <Show when={dropLine()}>
              {(line) => (
                <div
                  class={reorder.dropLine}
                  data-reorder-drop-line="true"
                  aria-hidden="true"
                  style={{ transform: `translate3d(0, ${line().indicatorY}px, 0)` }}
                />
              )}
            </Show>
          </div>
          <Show when={dragGhost()}>
            {(ghost) => (
              <Portal>
                <div
                  ref={ownedRef((el) => {
                    dragController?.setGhostEl(el);
                    return () => dragController?.setGhostEl(undefined);
                  })}
                  class={reorder.dragGhost}
                  data-drag-ghost="true"
                  aria-hidden="true"
                  style={{
                    width: `${ghost().rect.width}px`,
                    "min-height": `${ghost().rect.height}px`,
                  }}
                >
                  <span class={reorder.ghostGrip} aria-hidden="true">
                    <GripVertical size={14} strokeWidth={1.85} />
                  </span>
                  <span class={list.body}>
                    <span class={list.title}>
                      {copy(
                        ghost().row.title,
                        `${ghost().row.title} for long investigations across every repository`,
                      )}
                    </span>
                    <span class={`${list.subtitle} ${reorder.ghostSubtitle}`}>
                      {ghost().row.subtitle}
                    </span>
                  </span>
                </div>
              </Portal>
            )}
          </Show>
        </div>
      </div>
    </WidthFrame>
  );
}

function AddRowCardSpecimen() {
  const copy = useCopy();
  return (
    <WidthFrame>
      <div class={s.recessed}>
        <div class={list.list}>
          <div ref={glideSettingsRows} class={list.groupCard}>
            <div class={list.row}>
              <span class={list.body}>
                <span class={list.title}>Default</span>
                <span class={list.subtitle}>{copy("~/.claude", STRESS_PATH)}</span>
              </span>
            </div>
            <button type="button" class={list.row}>
              <Plus
                size={18}
                strokeWidth={2}
                class={list.icon ?? ""}
                style={{ color: "var(--text-muted)" }}
                aria-hidden="true"
              />
              <span class={list.body}>
                <span class={list.title}>Add account…</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </WidthFrame>
  );
}

function FindBarSpecimen() {
  const copy = useCopy();
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("radius");
  const [index, setIndex] = createSignal(2);
  const total = () => copy(12, 1284);
  const state = createMemo<ReturnType<TimelineSearchView["state"]>>(() =>
    query()
      ? {
          phase: "ready",
          error: null,
          results: {
            query: query(),
            epoch: "design",
            truncated: false,
            locations: [{ seq: 1, role: "assistant", count: total() }],
          },
          active: { seq: 1, occurrence: index() % total() },
        }
      : { phase: "idle", error: null, results: null, active: null },
  );
  const search: TimelineSearchView = {
    query,
    state,
    setQuery: (next: string) => {
      setQuery(next);
      setIndex(0);
    },
    step: (by: number) => setIndex((i) => (i + by + total()) % total()),
    retry: () => {},
    reset: () => {},
  };

  return (
    <div class={styles.findStage}>
      <Show when={!open()}>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          Open find bar
        </Button>
      </Show>
      <TimelineSearchBar
        open={open()}
        search={search}
        onClose={() => setOpen(false)}
        barRef={() => {}}
        focusRef={() => {}}
      />
    </div>
  );
}

export function InputsSection() {
  const copy = useCopy();
  const [name, setName] = createSignal("");
  const [notes, setNotes] = createSignal("");
  const [inline, setInline] = createSignal("");
  const [strip, setStrip] = createSignal("tokens");
  const [model, setModel] = createSignal("claude-opus-4-1");
  const [zone, setZone] = createSignal("Europe/Madrid");
  const [radio, setRadio] = createSignal("messages");
  const [checks, setChecks] = createSignal<Record<string, boolean>>({ tests: true });
  const [card, setCard] = createSignal("files");
  const [engine, setEngine] = createSignal("gemini");
  const [visuals, setVisuals] = createSignal(true);
  const toggleCheck = (key: string) => () => setChecks((prev) => ({ ...prev, [key]: !prev[key] }));

  return (
    <Section id="inputs" title="Inputs & Lists" source="src/components/ui/FormControls.module.css">
      <Specimen title="Text fields" source="FormControls.module.css">
        <label class={s.field}>
          <span class={s.fieldLabel}>Name</span>
          <input
            class={form.input}
            value={name()}
            placeholder={copy("Release checklist", STRESS_PATH)}
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </label>
        <label class={s.field}>
          <span class={s.fieldLabel}>Notes</span>
          <span class={form.textareaFrame}>
            <textarea
              class={form.textarea}
              rows={3}
              value={notes()}
              placeholder="What this profile is for"
              onInput={(e) => setNotes(e.currentTarget.value)}
            />
          </span>
        </label>
        <label class={s.field}>
          <span class={s.fieldLabel}>Expression</span>
          <input class={form.input} value="0 9 * * 8" aria-invalid="true" />
          <span class={s.fieldError}>Day of week must be 0 to 7</span>
        </label>
        <label class={s.field}>
          <span class={s.fieldLabel}>Binary</span>
          <input
            class={form.input}
            value={copy("/opt/homebrew/bin/claude", STRESS_PATH)}
            disabled
          />
        </label>
      </Specimen>

      <Specimen
        title="SearchField"
        source="SearchField.tsx"
        note="inline in popovers and forms, strip under a dialog header, bar for find in thread."
      >
        <WidthFrame>
          <div class={s.stack}>
            <Caption>inline</Caption>
            <div class={styles.inlineFrame}>
              <SearchField
                variant="inline"
                query={inline()}
                onQuery={setInline}
                placeholder="Search projects…"
                aria-label="Search projects"
              />
            </div>
            <Caption>strip</Caption>
            <div class={s.panel}>
              <SearchField
                variant="strip"
                query={strip()}
                onQuery={setStrip}
                placeholder="Search threads and actions…"
                aria-label="Search threads and actions"
              />
              <div class={s.panelBody}>Results scroll under the strip.</div>
            </div>
            <Caption>bar</Caption>
            <FindBarSpecimen />
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen title="Select" source="Select.tsx" note="Grouped, searchable, with model icons.">
        <label class={s.field} for="design-select-model">
          <span class={s.fieldLabel}>Model</span>
        </label>
        <Select
          id="design-select-model"
          value={model()}
          options={MODEL_OPTIONS}
          groups={MODEL_GROUPS}
          searchable
          searchLabel="Search models"
          icon={(option) => (
            <ModelIcon
              brand={resolveModelBrand(option.value, option.group ?? null)}
              label={option.label}
              size={14}
            />
          )}
          onChange={setModel}
        />
        <label class={s.field} for="design-select-zone">
          <span class={s.fieldLabel}>Time zone</span>
        </label>
        <Select
          id="design-select-zone"
          value={zone()}
          options={ZONE_OPTIONS}
          searchable
          onChange={setZone}
        />
        <label class={s.field} for="design-select-invalid">
          <span class={s.fieldLabel}>Profile</span>
        </label>
        <Select
          id="design-select-invalid"
          value=""
          placeholder="Choose a profile"
          options={[{ value: "review", label: "Careful review" }]}
          invalid
          onChange={() => {}}
        />
      </Specimen>

      <Specimen title="ChoiceRow" source="ChoiceRow.tsx">
        <div class={s.stack} role="radiogroup" aria-label="Rewind scope">
          <ChoiceRow
            type="radio"
            name="design-radio"
            checked={radio() === "messages"}
            label="Messages only"
            onChange={() => setRadio("messages")}
          />
          <ChoiceRow
            type="radio"
            name="design-radio"
            checked={radio() === "both"}
            label="Messages and files"
            description={copy("Restores 4 files", `Restores ${STRESS_PATH}`)}
            onChange={() => setRadio("both")}
          />
          <ChoiceRow
            type="radio"
            name="design-radio"
            checked={false}
            disabled
            label="Files only"
            description="Not supported by this harness"
            onChange={() => {}}
          />
        </div>
        <div class={s.stack}>
          <ChoiceRow
            type="checkbox"
            checked={Boolean(checks().tests)}
            label="Run tests"
            onChange={toggleCheck("tests")}
          />
          <ChoiceRow
            type="checkbox"
            checked={Boolean(checks().lint)}
            label="Run lint"
            onChange={toggleCheck("lint")}
          />
        </div>
        <div class={s.stack}>
          <ChoiceRow
            type="radio"
            card
            name="design-card"
            checked={card() === "files"}
            label="Rewind messages and files"
            description="Files edited after this message go back too"
            data-a11y-state="choice-card-selected"
            onChange={() => setCard("files")}
          />
          <ChoiceRow
            type="radio"
            card
            name="design-card"
            checked={card() === "messages"}
            label="Rewind messages"
            onChange={() => setCard("messages")}
          />
          <ChoiceRow
            type="checkbox"
            card
            checked={Boolean(checks().card)}
            label="Keep the draft"
            onChange={toggleCheck("card")}
          />
        </div>
        <div class={s.stack} role="radiogroup" aria-label="Engine">
          <ChoiceRow
            type="radio"
            card
            name="design-engine"
            checked={engine() === "host"}
            label={DICTATION_ENGINE_LABELS.host}
            description="Transcribes locally on the primary host after you finish speaking"
            data-a11y-state="choice-card-unselected"
            onChange={() => setEngine("host")}
          />
          <ChoiceRow
            type="radio"
            card
            name="design-engine"
            checked={engine() === "gemini"}
            label={DICTATION_ENGINE_LABELS.gemini}
            description={copy(
              "Streams your words to Gemini Live as you speak, using your key",
              STRESS_PATH,
            )}
            onChange={() => setEngine("gemini")}
          >
            <input
              class={form.input}
              type="password"
              aria-label="API key"
              placeholder="Paste an API key"
            />
          </ChoiceRow>
        </div>
      </Specimen>

      <Specimen
        title="Settings rows"
        source="SettingsList.module.css"
        note="Settings rows sit in an inset group card: a direct Switch row, a drill-in row ending in its state and a static ChevronRight, a modal-opener row ending in ArrowUpRight, and an off row, its border on the 18px dialog rail and its rows and hairlines inset 12px."
      >
        <WidthFrame>
          <div class={s.recessed}>
            <div class={list.list}>
              <div class={list.groupCard}>
                <label class={list.row}>
                  <Sparkles size={18} strokeWidth={2} class={list.icon ?? ""} />
                  <span class={list.body}>
                    <span class={list.title}>Visuals</span>
                    <span class={list.subtitle}>
                      {copy("Inline figures in replies", `Serves figures from ${STRESS_PATH}`)}
                    </span>
                  </span>
                  <Switch checked={visuals()} onChange={setVisuals} aria-label="Visuals" />
                </label>
                <button type="button" class={list.row} data-a11y-state="settings-group-row">
                  <Tags size={18} strokeWidth={2} class={list.icon ?? ""} />
                  <span class={list.body}>
                    <span class={list.title}>Thread titles</span>
                    <span class={list.subtitle}>
                      {copy(
                        "Gemini 2.5 Flash",
                        "Gemini 2.5 Flash, then Opus 4.1 with a fallback note",
                      )}
                    </span>
                  </span>
                  <span class={list.state}>{copy("On", "99+")}</span>
                  <ChevronRight
                    size={15}
                    strokeWidth={1.85}
                    class={list.chevron ?? ""}
                    aria-hidden="true"
                  />
                </button>
                <button type="button" class={list.row}>
                  <GitCompareArrows
                    size={18}
                    strokeWidth={2}
                    class={list.icon ?? ""}
                    aria-hidden="true"
                  />
                  <span class={list.body}>
                    <span class={list.title}>Changes</span>
                    <span class={list.subtitle}>
                      {copy("Opens Git in a modal", `Opens Git for ${STRESS_PATH}`)}
                    </span>
                  </span>
                  <span class={list.state}>{copy("4 files", "1,284")}</span>
                  <ArrowUpRight
                    size={14}
                    strokeWidth={1.85}
                    class={list.chevron ?? ""}
                    aria-hidden="true"
                  />
                </button>
                <div class={`${list.row} ${list.off}`}>
                  <Mic size={18} strokeWidth={2} class={list.icon ?? ""} />
                  <span class={list.body}>
                    <span class={list.title}>Voice dictation</span>
                    <span class={list.subtitle}>Off on the primary host</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </WidthFrame>
      </Specimen>
      <Specimen
        title="Details card"
        source="SettingsParts.tsx"
        note="A page or block that only states facts puts a FactList in a group card. The card owns the inset, values wrap, and a missing value drops its row."
      >
        <WidthFrame>
          <div class={s.recessed}>
            <div class={list.list}>
              <div class={list.groupCard}>
                <FactList
                  facts={[
                    {
                      id: "host",
                      label: "Host",
                      value: copy(
                        "Studio",
                        "Studio in the back office with an unusually long name",
                      ),
                    },
                    {
                      id: "build",
                      label: "Build",
                      value: "edc3c2275470",
                      detail: "(Dec 22, 19:42)",
                      mono: true,
                    },
                    {
                      id: "path",
                      label: "Path",
                      value: copy("~/.claude/skills/ship", STRESS_PATH),
                      mono: true,
                    },
                    {
                      id: "error",
                      label: "Error",
                      value: "Cannot reach host. Check the connection.",
                      danger: true,
                    },
                  ]}
                />
              </div>
            </div>
          </div>
        </WidthFrame>
      </Specimen>
      <Specimen
        title="Stacked form"
        source="SettingsParts.module.css, FormControls.module.css"
        note="Labels sit above their field and help sits below it, tied with aria-describedby. Every Settings editor starts at the same place."
      >
        <WidthFrame>
          <div class={s.recessed}>
            <div class={parts.form}>
              <div class={form.field}>
                <label class={form.label} for="design-form-connection">
                  Connection
                </label>
                <input
                  id="design-form-connection"
                  class={form.input}
                  placeholder={copy("ssh://user@host", STRESS_PATH)}
                  aria-describedby="design-form-connection-hint"
                />
                <p id="design-form-connection-hint" class={form.hint}>
                  Connect over SSH, direct host:port, or a wss:// URL.
                </p>
              </div>
              <div class={form.gridTwo}>
                <div class={form.field}>
                  <label class={form.label} for="design-form-label">
                    Label
                  </label>
                  <input id="design-form-label" class={form.input} placeholder="Optional" />
                </div>
                <div class={form.field}>
                  <label class={form.label} for="design-form-branch">
                    Default base branch
                  </label>
                  <input
                    id="design-form-branch"
                    class={form.input}
                    placeholder="Repository default"
                  />
                </div>
              </div>
            </div>
          </div>
        </WidthFrame>
      </Specimen>
      <Specimen
        title="Reorderable card"
        source="ReorderRow.tsx"
        note="Each row is a fixed slot. A move glides the content and the hairline between slots, while the hover fill and the card's corners stay put."
      >
        <ReorderCardSpecimen />
      </Specimen>
      <Specimen
        title="Card that adds its last row"
        source="HarnessAccountsSection.tsx, HarnessesSettings.tsx"
        note="A catalog, or a list that is one section of a page, adds from the last row of its card. What the user creates on its own page adds from the header instead."
      >
        <AddRowCardSpecimen />
      </Specimen>
      <Specimen
        title="Add lists"
        source="AddHarnessList.tsx, InstructionsSettings.tsx"
        note="A row leads with one icon; secondary marks such as the harnesses a model runs in are muted text in the state slot, joined with commas. Add harness rows end in what they need: a ghost Add, an Install link out of ren when the host gives one, or nothing."
      >
        <WidthFrame>
          <div class={s.recessed}>
            <div class={list.list}>
              <div class={list.groupCard}>
                <button type="button" class={list.row}>
                  <ModelIcon brand="claude" label="Opus" size={18} class={list.icon} />
                  <span class={list.body}>
                    <span class={list.title}>
                      {copy("Opus", "Opus with an unusually long family name")}
                    </span>
                  </span>
                  <span class={list.state}>Antigravity, Claude Code</span>
                  <ChevronRight
                    size={15}
                    strokeWidth={1.85}
                    class={list.chevron ?? ""}
                    aria-hidden="true"
                  />
                </button>
                <button type="button" class={list.row}>
                  <ModelIcon brand="gemini" label="Gemini Carbon" size={18} class={list.icon} />
                  <span class={list.body}>
                    <span class={list.title}>Gemini Carbon</span>
                  </span>
                  <span class={list.state}>Antigravity</span>
                  <ChevronRight
                    size={15}
                    strokeWidth={1.85}
                    class={list.chevron ?? ""}
                    aria-hidden="true"
                  />
                </button>
              </div>
              <div class={list.groupCard}>
                <div class={list.row}>
                  <HarnessIcon brand="generic" label="Cline" size={18} class={list.icon} />
                  <span class={list.body}>
                    <span class={list.title}>Cline</span>
                    <span class={list.subtitle}>
                      {copy(
                        "Coding CLI for any model",
                        "Coding CLI for any model that creates, edits, and reviews files in place",
                      )}
                    </span>
                  </span>
                  <Button variant="ghost" size="sm">
                    Add
                  </Button>
                </div>
                <div class={list.row}>
                  <HarnessIcon brand="omp" label="Oh My Pi" size={18} class={list.icon} />
                  <span class={list.body}>
                    <span class={list.title}>Oh My Pi</span>
                    <span class={list.subtitle}>Not installed</span>
                  </span>
                  <a
                    class={`${buttons.button} ${buttons.ghost} ${buttons.sm} ${addHarness.install}`}
                    href="#install"
                    onClick={(e) => e.preventDefault()}
                  >
                    Install
                    <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
                  </a>
                </div>
                <div class={list.row}>
                  <HarnessIcon brand="cursor" label="Cursor" size={18} class={list.icon} />
                  <span class={list.body}>
                    <span class={list.title}>Cursor</span>
                    <span class={list.subtitle}>Unavailable</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </WidthFrame>
      </Specimen>
      <AntigravityKeySpecimen />
      <ClaudeKeySpecimen />
    </Section>
  );
}
