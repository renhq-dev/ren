import { createSignal, For, onCleanup, onMount } from "solid-js";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import { ContextMenuHost } from "../ui/ContextMenu";
import { TooltipHost } from "../ui/TooltipHost";
import { Tabs } from "../ui/Tabs";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ButtonsSection } from "./ButtonsSection";
import { ChromeSection } from "./ChromeSection";
import { FoundationsSection } from "./FoundationsSection";
import { InputsSection } from "./InputsSection";
import { MotionSection } from "./MotionSection";
import { OverlaysSection } from "./OverlaysSection";
import { specimenSettings } from "./Specimen";
import { StatesSection } from "./StatesSection";
import { TimelineSection } from "./TimelineSection";
import styles from "./DesignSystemPage.module.css";

const SECTIONS = [
  { id: "foundations", label: "Foundations", count: 10 },
  { id: "motion", label: "Motion", count: 4 },
  { id: "buttons", label: "Buttons", count: 6 },
  { id: "inputs", label: "Inputs & Lists", count: 6 },
  { id: "overlays", label: "Overlays & Navigation", count: 9 },
  { id: "states", label: "States & Icons", count: 21 },
  { id: "timeline", label: "Timeline", count: 12 },
  { id: "chrome", label: "Chrome", count: 8 },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

const WIDTHS = [
  { id: "full" as const, label: "Full" },
  { id: "820" as const, label: "820" },
  { id: "390" as const, label: "390" },
];

const COPY = [
  { id: "normal" as const, label: "Normal" },
  { id: "stress" as const, label: "Stress" },
];

const PHONE_QUERY = "(max-width: 767px)";
const ACTIVE_OFFSET = 96;

function appHref(): string {
  const url = new URL(location.href);
  url.searchParams.delete("design");
  return `${url.pathname}${url.search}`;
}

export default function DesignSystemPage() {
  const { width, setWidth, stress, setStress, setPhone } = specimenSettings;
  const [active, setActive] = createSignal<SectionId>("foundations");
  const phoneQuery = window.matchMedia(PHONE_QUERY);
  setPhone(phoneQuery.matches);
  let stageEl!: HTMLElement;
  let navEl!: HTMLElement;
  let frame = 0;

  const sectionEl = (id: SectionId) =>
    stageEl.querySelector<HTMLElement>(`[data-design-section="${id}"]`);

  const revealPill = (id: SectionId) => {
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
    let current: SectionId = SECTIONS[0].id;
    for (const section of SECTIONS) {
      const el = sectionEl(section.id);
      if (el && el.getBoundingClientRect().top - top <= ACTIVE_OFFSET) current = section.id;
    }
    if (stageEl.scrollTop + stageEl.clientHeight >= stageEl.scrollHeight - 2) {
      current = SECTIONS[SECTIONS.length - 1].id;
    }
    if (current !== active()) {
      setActive(current);
      revealPill(current);
    }
  };

  const jump = (id: SectionId) => {
    const el = sectionEl(id);
    if (!el) return;
    stageEl.scrollTop += el.getBoundingClientRect().top - stageEl.getBoundingClientRect().top;
    setActive(id);
    revealPill(id);
  };

  onMount(() => {
    const previousTitle = document.title;
    document.title = "ren design system";
    const onPhone = (e: MediaQueryListEvent) => setPhone(e.matches);
    phoneQuery.addEventListener("change", onPhone);
    attachScrollFade(navEl, { axis: "x" });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      phoneQuery.removeEventListener("change", onPhone);
      document.title = previousTitle;
    });
  });

  return (
    <div class={styles.page}>
      <header class={styles.strip}>
        <a class={styles.back} href={appHref()}>
          <ChevronLeft size={16} strokeWidth={1.85} aria-hidden="true" />
          <span>Back to app</span>
        </a>
        <span class={styles.brand}>
          <span class={styles.wordmark}>ren</span>
          <span class={styles.brandTag}>Design system</span>
        </span>
        <div class={styles.tools}>
          <Tabs
            variant="rail"
            size="sm"
            role="radiogroup"
            aria-label="Width frame"
            items={WIDTHS}
            value={width()}
            onChange={setWidth}
          />
          <Tabs
            variant="rail"
            size="sm"
            role="radiogroup"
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
                <span class={styles.navCount}>{section.count}</span>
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
      <TooltipHost />
    </div>
  );
}
