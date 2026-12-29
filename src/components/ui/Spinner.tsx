import { createUniqueId } from "solid-js";
import styles from "./Spinner.module.css";

export interface SpinnerProps {
  size?: number | undefined;
  label?: string | undefined;
  inheritColor?: boolean | undefined;
  fade?: boolean | undefined;
}

export function Spinner(props: SpinnerProps) {
  const gradient = `spinner-g-${createUniqueId()}`;
  const size = () => props.size ?? 18;
  const stroke = () => (size() <= 14 ? 1.5 : 1.75);
  const center = () => size() / 2;
  const radius = () => (size() - stroke()) / 2;
  const arcEnd = () => ({
    x: +(center() + radius() * 0.866).toFixed(2),
    y: +(center() + radius() * 0.5).toFixed(2),
  });
  const arcPath = () =>
    `M${center()} ${stroke() / 2}A${radius()} ${radius()} 0 0 1 ${arcEnd().x} ${arcEnd().y}`;
  return (
    <svg
      data-spinner=""
      class={`${styles.spinner} ${props.inheritColor ? "" : styles.accent} ${props.fade ? styles.fade : ""}`}
      width={size()}
      height={size()}
      viewBox={`0 0 ${size()} ${size()}`}
      fill="none"
      stroke="currentColor"
      stroke-width={stroke()}
      stroke-linecap="round"
      role={props.label ? "status" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    >
      <defs>
        <linearGradient
          id={gradient}
          x1={center()}
          y1={stroke() / 2}
          x2={arcEnd().x}
          y2={arcEnd().y}
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stop-color="var(--accent)" />
          <stop offset="100%" stop-color="var(--accent-sky)" />
        </linearGradient>
      </defs>
      <circle cx={center()} cy={center()} r={radius()} stroke-opacity="0.28" />
      <path d={arcPath()} stroke={props.inheritColor ? undefined : `url(#${gradient})`} />
    </svg>
  );
}
