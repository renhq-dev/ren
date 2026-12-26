import { createEffect, createMemo, createSignal, For, onCleanup, onMount } from "solid-js";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import { buildNeutralChromaOverrides } from "./oklchProbe";
import {
  buildWorkbenchSearch,
  parseWorkbenchQuery,
  stripWorkbenchSearch,
  type WorkbenchSectionId,
} from "./workbenchUrl";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { isPhoneViewport, PHONE_MEDIA_QUERY, subscribeMediaQuery } from "../../lib/platform/media";
import { setSurface, surface } from "../../lib/surface";
import { ContextMenuHost } from "../ui/ContextMenu";
import { CopyAnnouncer } from "../ui/CopyButton";
import { Tabs } from "../ui/Tabs";
import { TooltipHost } from "../ui/TooltipHost";
import { ButtonsSection } from "./ButtonsSection";
import { ChromeSection } from "./ChromeSection";
import { FoundationsSection } from "./FoundationsSection";
import { InputsSection } from "./InputsSection";
import { MotionSection } from "./MotionSection";
import { OverlaysSection } from "./OverlaysSection";
import { ScenariosSection } from "./ScenariosSection";
import { specimenSettings } from "./Specimen";
import { StatesSection } from "./StatesSection";
import { TimelineSection } from "./TimelineSection";
import styles from "./DesignSystemPage.module.css";

const SECTIONS = [
  { id: "foundations", label: "Foundations" },
  { id: "scenarios", label: "Scenarios" },
  { id: "motion", label: "Motion" },
  { id: "buttons", label: "Buttons" },
  { id: "inputs", label: "Inputs & Lists" },
  { id: "overlays", label: "Overlays & Navigation" },
  { id: "states", label: "States & Icons" },
  { id: "timeline", label: "Timeline" },
  { id: "chrome", label: "Chrome" },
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

function appHref(): string {
  return `${location.pathname}${stripWorkbenchSearch(location.search)}`;
}

export default function DesignSystemPage() {
  const {
    width,
    setWidth,
    stress,
    setStress,
    setPhone,
    scenario,
    setScenario,
    speed,
    setSpeed,
    chroma,
    setChroma,
    chromaScope,
    focusedSpecimen,
    setFocusedSpecimen,
  } = specimenSettings;

  const initial = parseWorkbenchQuery(location.search);
  setWidth(initial.width);
  setStress(initial.stress);
  setScenario(initial.scenario);
  setSpeed(initial.speed);
  setChroma(initial.chroma);
  setFocusedSpecimen(initial.specimen);

  const [active, setActive] = createSignal<WorkbenchSectionId>(initial.section ?? "foundations");
  const [sectionCounts, setSectionCounts] = createSignal<
    Partial<Record<WorkbenchSectionId, number>>
  >({});
  const currentSurface = createMemo(() => surface());
  setPhone(isPhoneViewport());
  let stageEl!: HTMLElement;
  let navEl!: HTMLElement;
  let frame = 0;

  const pageChromaStyle = createMemo<Record<string, string> | undefined>(() => {
    if (chromaScope() !== "page" || chroma() === 100) return undefined;
    return buildNeutralChromaOverrides(chroma());
  });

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
    let current: WorkbenchSectionId = SECTIONS[0].id;
    for (const section of SECTIONS) {
      const el = sectionEl(section.id);
      if (el && el.getBoundingClientRect().top - top <= ACTIVE_OFFSET) current = section.id;
    }
    if (stageEl.scrollTop + stageEl.clientHeight >= stageEl.scrollHeight - 2) {
      const last = SECTIONS.at(-1);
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

  createEffect(() => {
    const nextSearch = buildWorkbenchSearch(location.search, {
      section: active(),
      specimen: focusedSpecimen(),
      width: width(),
      stress: stress(),
      scenario: scenario(),
      speed: speed(),
      chroma: chroma(),
    });
    if (nextSearch !== location.search) {
      history.replaceState(null, "", `${location.pathname}${nextSearch}${location.hash}`);
    }
  });

  onMount(() => {
    const previousTitle = document.title;
    document.title = "ren design system";
    const measured: Partial<Record<WorkbenchSectionId, number>> = {};
    for (const section of SECTIONS) {
      measured[section.id] = sectionEl(section.id)?.querySelectorAll("[data-specimen]").length ?? 0;
    }
    setSectionCounts(measured);
    const offPhone = subscribeMediaQuery(PHONE_MEDIA_QUERY, setPhone);
    attachScrollFade(navEl, { axis: "x" });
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
    } else if (initial.section) {
      jump(initial.section);
    }
    onCleanup(() => {
      cancelAnimationFrame(frame);
      offPhone();
      document.title = previousTitle;
    });
  });

  return (
    <div class={styles.page} style={pageChromaStyle()}>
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
          <For each={SECTIONS}>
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
            <FoundationsSection />
            <ScenariosSection />
            <MotionSection />
            <ButtonsSection />
            <InputsSection />
            <OverlaysSection />
            <StatesSection />
            <TimelineSection />
            <ChromeSection />
          </div>
        </main>
      </div>
      <ContextMenuHost />
      <CopyAnnouncer />
      <TooltipHost />
    </div>
  );
}
