import { Show } from "solid-js";

export function TerminalGlyph(props: { badge: boolean; size: number; class?: string | undefined }) {
  const stroke = () => (props.size >= 20 ? 1.75 : props.size <= 12 || props.size >= 17 ? 2 : 1.85);
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={stroke()}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class}
      aria-hidden="true"
      data-terminal-active={props.badge ? "true" : undefined}
    >
      <path d="m4 17 6-6-6-6" stroke={props.badge ? "var(--text-primary)" : undefined} />
      <Show when={props.badge} fallback={<path d="M12 19h8" />}>
        <rect
          x="12"
          y="13.5"
          width="7.5"
          height="5.5"
          rx="1.25"
          fill="var(--accent)"
          stroke="none"
        />
      </Show>
    </svg>
  );
}
