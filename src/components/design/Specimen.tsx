import type { JSX } from "@solidjs/web";
import { createRoot, createSignal, Show } from "solid-js";
import styles from "./Specimen.module.css";

export type WorkbenchWidth = "full" | "820" | "390";

export function slugifySpecimen(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const [width, setWidth] = createRoot(() => createSignal<WorkbenchWidth>("full"));
const [stress, setStress] = createRoot(() => createSignal(false));
const [phone, setPhone] = createRoot(() => createSignal(false));
const [focusedSpecimen, setFocusedSpecimen] = createRoot(() => createSignal<string | null>(null));

export const specimenSettings = {
  width,
  setWidth,
  stress,
  setStress,
  phone,
  setPhone,
  focusedSpecimen,
  setFocusedSpecimen,
};

export function useCopy() {
  const { stress } = specimenSettings;
  return <T,>(normal: T, stressed: T): T => (stress() ? stressed : normal);
}

export function Section(props: {
  id: string;
  title: string;
  source: string;
  children: JSX.Element;
}) {
  return (
    <section
      id={`design-${props.id}`}
      class={styles.section}
      data-design-section={props.id}
      aria-labelledby={`design-${props.id}-title`}
    >
      <header class={styles.sectionHeader}>
        <h2 id={`design-${props.id}-title`} class={styles.sectionTitle}>
          {props.title}
        </h2>
        <code class={styles.source}>{props.source}</code>
      </header>
      <div class={styles.sectionBody}>{props.children}</div>
    </section>
  );
}

export function Specimen(props: {
  id?: string;
  title: string;
  source?: string;
  note?: string;
  wide?: boolean;
  children: JSX.Element;
}) {
  const slug = () => props.id ?? slugifySpecimen(props.title);
  return (
    <div
      class={`${styles.specimen} ${props.wide ? styles.wide : ""}`}
      data-specimen={slug()}
      data-specimen-focused={focusedSpecimen() === slug() ? "true" : undefined}
    >
      <div class={styles.specimenHead}>
        <h3 class={styles.specimenTitle}>{props.title}</h3>
        <Show when={props.source}>
          <code class={styles.source}>{props.source}</code>
        </Show>
      </div>
      <Show when={props.note}>
        <p class={styles.note}>{props.note}</p>
      </Show>
      <div class={styles.specimenBody}>{props.children}</div>
    </div>
  );
}

export function WidthFrame(props: { children: JSX.Element }) {
  const { width } = specimenSettings;
  return (
    <div class={styles.frame} data-width={width()}>
      {props.children}
    </div>
  );
}

export function Caption(props: { children: JSX.Element }) {
  return <span class={styles.caption}>{props.children}</span>;
}
