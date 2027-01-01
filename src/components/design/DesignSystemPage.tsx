import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { isPhoneViewport, PHONE_MEDIA_QUERY, subscribeMediaQuery } from "../../lib/platform/media";
import { setSurface, surface } from "../../lib/surface";
import { ContextMenuHost } from "../shell/ContextMenu";
import { LinkPreview } from "../shell/LinkPreview";
import { Tabs } from "../ui/Tabs";
import { TooltipHost } from "../shell/TooltipHost";
import { ButtonsSection } from "./ButtonsSection";
import { ChromeSection } from "./ChromeSection";
import { FoundationsSection } from "./FoundationsSection";
import { InputsSection } from "./InputsSection";
import { OverlaysSection } from "./OverlaysSection";
import { slugifySpecimen, specimenSettings, type WorkbenchWidth } from "./Specimen";
import { StatesSection } from "./StatesSection";
import { TimelineSection } from "./TimelineSection";
import styles from "./DesignSystemPage.module.css";

const SECTIONS = [
  { id: "foundations", label: "Foundations" },
  { id: "buttons", label: "Buttons" },
  { id: "inputs", label: "Inputs & Lists" },
  { id: "overlays", label: "Overlays & Navigation" },
  { id: "states", label: "States & Icons" },
  { id: "timeline", label: "Timeline" },
  { id: "chrome", label: "Chrome" },
] as const;

type WorkbenchSectionId = (typeof SECTIONS)[number]["id"];

const SECTION_SET = new Set<string>(SECTIONS.map((section) => section.id));
const WIDTH_SET = new Set<string>(["full", "820", "390"]);
const WORKBENCH_QUERY_KEYS = [
  "design",
  "section",
  "only",
  "specimen",
  "width",
  "stress",
  "copy",
] as const;

const WIDTHS = [
  { id: "full" as const, label: "Full" },
  { id: "820" as const, label: "820" },
  { id: "390" as const, label: "390" },
];

const COPY = [
  { id: "normal" as const, label: "Normal" },
  { id: "stress" as const, label: "Stress" },
];

const SURFACES = [
  { id: "slate" as const, label: "Slate" },
  { id: "amoled" as const, label: "Black" },
];

const ACTIVE_OFFSET = 96;

function readInitialQuery(search: string): {
  section: WorkbenchSectionId | null;
  only: ReadonlySet<WorkbenchSectionId> | null;
  specimen: string | null;
  width: WorkbenchWidth;
  stress: boolean;
} {
  const params = new URLSearchParams(search);
  const rawSection = params.get("section")?.trim().toLowerCase() ?? "";
  const rawOnly = params.get("only")?.trim().toLowerCase() ?? "";
  const onlyIds = rawOnly
    ? rawOnly
        .split(",")
        .map((part) => part.trim())
        .filter((part): part is WorkbenchSectionId => SECTION_SET.has(part))
    : [];
  const rawSpecimen = params.get("specimen")?.trim().toLowerCase() ?? "";
  const rawWidth = params.get("width")?.trim() ?? "";
  const rawStress = params.get("stress")?.trim().toLowerCase() ?? "";
  const rawCopy = params.get("copy")?.trim().toLowerCase() ?? "";
  return {
    section: SECTION_SET.has(rawSection) ? (rawSection as WorkbenchSectionId) : null,
    only: onlyIds.length ? new Set(onlyIds) : null,
    specimen: rawSpecimen ? slugifySpecimen(rawSpecimen) || null : null,
    width: WIDTH_SET.has(rawWidth) ? (rawWidth as WorkbenchWidth) : "full",
    stress: rawStress === "1" || rawStress === "true" || rawCopy === "stress",
  };
}

function appHref(): string {
  const params = new URLSearchParams(location.search);
  for (const key of WORKBENCH_QUERY_KEYS) params.delete(key);
  const encoded = params.toString();
  return `${location.pathname}${encoded ? `?${encoded}` : ""}`;
}

export default function DesignSystemPage() {
  const { width, setWidth, stress, setStress, setPhone, setFocusedSpecimen } = specimenSettings;

  const initial = readInitialQuery(location.search);
  const visibleSections = initial.only
    ? SECTIONS.filter((section) => initial.only!.has(section.id))
    : SECTIONS;
  const show = {
    foundations: !initial.only || initial.only.has("foundations"),
    buttons: !initial.only || initial.only.has("buttons"),
    inputs: !initial.only || initial.only.has("inputs"),
    overlays: !initial.only || initial.only.has("overlays"),
    states: !initial.only || initial.only.has("states"),
    timeline: !initial.only || initial.only.has("timeline"),
    chrome: !initial.only || initial.only.has("chrome"),
  };

  const [active, setActive] = createSignal<WorkbenchSectionId>(
    initial.section && (!initial.only || initial.only.has(initial.section))
      ? initial.section
      : visibleSections[0].id,
  );
  const [sectionCounts, setSectionCounts] = createSignal<
    Partial<Record<WorkbenchSectionId, number>>
  >({});
  const currentSurface = createMemo(() => surface());

  let stageEl!: HTMLElement;
  let navEl!: HTMLElement;
  let frame = 0;

  const sectionEl = (id: WorkbenchSectionId) =>
    stageEl.querySelector<HTMLElement>(`[data-design-section="${id}"]`);

  const revealPill = (id: WorkbenchSectionId) => {
    const pill = navEl.querySelector<HTMLElement>(`[data-nav="${id}"]`);
    if (!pill || navEl.scrollWidth <= navEl.clientWidth) return;
    const left = pill.offsetLeft - navEl.offsetLeft;
    const right = left + pill.offsetWidth;
    if (left < navEl.scrollLeft + 16) navEl.scrollLeft = Math.max(0, left - 16);
    else if (right > navEl.scrollLeft + navEl.clientWidth - 16)
      navEl.scrollLeft = right - navEl.clientWidth + 16;
  };

  const syncActive = () => {
    frame = 0;
    const top = stageEl.getBoundingClientRect().top;
    let current: WorkbenchSectionId = visibleSections[0].id;
    for (const section of visibleSections) {
      const el = sectionEl(section.id);
      if (el && el.getBoundingClientRect().top - top <= ACTIVE_OFFSET) current = section.id;
    }
    if (stageEl.scrollTop + stageEl.clientHeight >= stageEl.scrollHeight - 2) {
      const last = visibleSections.at(-1);
      if (last) current = last.id;
    }
    if (current !== active()) {
      setActive(current);
      revealPill(current);
    }
  };

  const jump = (id: WorkbenchSectionId) => {
    const el = sectionEl(id);
    if (!el) return;
    stageEl.scrollTop += el.getBoundingClientRect().top - stageEl.getBoundingClientRect().top;
    setActive(id);
    setFocusedSpecimen(null);
    revealPill(id);
  };

  onSettled(() => {
    setWidth(initial.width);
    setStress(initial.stress);
    setFocusedSpecimen(initial.specimen);
    setPhone(isPhoneViewport());
    const previousTitle = document.title;
    document.title = "ren design system";
    const measured: Partial<Record<WorkbenchSectionId, number>> = {};
    for (const section of visibleSections) {
      measured[section.id] = sectionEl(section.id)?.querySelectorAll("[data-specimen]").length ?? 0;
    }
    setSectionCounts(measured);
    const offPhone = subscribeMediaQuery(PHONE_MEDIA_QUERY, setPhone);
    const fade = attachScrollFade(navEl, { axis: "x" });
    if (initial.specimen) {
      const target = stageEl.querySelector<HTMLElement>(`[data-specimen="${initial.specimen}"]`);
      if (target) {
        const ownerSection = target.closest<HTMLElement>("[data-design-section]")?.dataset
          .designSection as WorkbenchSectionId | undefined;
        if (ownerSection) {
          setActive(ownerSection);
          revealPill(ownerSection);
        }
        stageEl.scrollTop +=
          target.getBoundingClientRect().top - stageEl.getBoundingClientRect().top - 16;
      }
    } else if (initial.section && (!initial.only || initial.only.has(initial.section))) {
      jump(initial.section);
    }
    return () => {
      fade.stop();
      cancelAnimationFrame(frame);
      offPhone();
      document.title = previousTitle;
    };
  });

  return (
    <div class={styles.page}>
      <header class={styles.strip}>
        <a class={styles.back} href={appHref()}>
          <ChevronLeft size={16} strokeWidth={1.85} aria-hidden="true" />
          <span>Back to app</span>
        </a>
        <span class={styles.brand}>
          <span class={styles.wordmark} translate="no">
            <span class={styles.brandMark} aria-hidden="true" />
            <span class={styles.brandWord}>ren</span>
          </span>
          <span class={styles.brandTag}>Design system</span>
        </span>
        <div class={styles.tools}>
          <Tabs
            variant="rail"
            aria-label="Surface"
            items={SURFACES}
            value={currentSurface()}
            onChange={setSurface}
          />
          <Tabs
            variant="rail"
            aria-label="Width frame"
            items={WIDTHS}
            value={width()}
            onChange={setWidth}
          />
          <Tabs
            variant="rail"
            aria-label="Copy"
            items={COPY}
            value={stress() ? "stress" : "normal"}
            onChange={(id) => setStress(id === "stress")}
          />
        </div>
      </header>
      <div class={styles.body}>
        <nav ref={(el) => (navEl = el)} class={styles.nav} aria-label="Sections">
          <For each={visibleSections}>
            {(section) => (
              <button
                type="button"
                class={styles.navItem}
                data-nav={section.id}
                aria-current={active() === section.id ? "true" : undefined}
                onClick={() => jump(section.id)}
              >
                <span class={styles.navLabel}>{section.label}</span>
                <span class={styles.navCount}>{sectionCounts()[section.id] ?? 0}</span>
              </button>
            )}
          </For>
        </nav>
        <main
          ref={(el) => (stageEl = el)}
          class={styles.stage}
          onScroll={() => {
            frame ||= requestAnimationFrame(syncActive);
          }}
        >
          <div class={styles.column} data-stress={stress() ? "true" : undefined}>
            <Show when={show.foundations}>
              <FoundationsSection />
            </Show>
            <Show when={show.buttons}>
              <ButtonsSection />
            </Show>
            <Show when={show.inputs}>
              <InputsSection />
            </Show>
            <Show when={show.overlays}>
              <OverlaysSection />
            </Show>
            <Show when={show.states}>
              <StatesSection />
            </Show>
            <Show when={show.timeline}>
              <TimelineSection />
            </Show>
            <Show when={show.chrome}>
              <ChromeSection />
            </Show>
          </div>
        </main>
      </div>
      <ContextMenuHost />
      <TooltipHost />
      <LinkPreview />
    </div>
  );
}
