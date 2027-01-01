export function TerminalGlyph(props: { badge: boolean; size: number; class?: string | undefined }) {
  const stroke = () => (props.size >= 20 ? 1.75 : props.size <= 12 || props.size === 17 ? 2 : 1.85);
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
      <path d="m4 17 6-6-6-6" stroke={props.badge ? "var(--text-secondary)" : undefined} />
      <path
        d="M12 19h8"
        stroke={props.badge ? "var(--accent)" : undefined}
        stroke-width={props.badge ? Number((stroke() + 0.55).toFixed(2)) : undefined}
      />
    </svg>
  );
}
