import { createSignal, Show, type JSX } from "solid-js";
import styles from "./Specimen.module.css";

type FrameWidth = "full" | "820" | "390";

const [width, setWidth] = createSignal<FrameWidth>("full");
const [stress, setStress] = createSignal(false);
const [phone, setPhone] = createSignal(false);

export const specimenSettings = { width, setWidth, stress, setStress, phone, setPhone };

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
  title: string;
  source?: string;
  note?: string;
  wide?: boolean;
  children: JSX.Element;
}) {
  return (
    <div class={`${styles.specimen} ${props.wide ? styles.wide : ""}`}>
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
