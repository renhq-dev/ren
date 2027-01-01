import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { brandInitial } from "../../lib/harnesses/models";
import styles from "./BrandFrame.module.css";

interface Optical {
  scale: number;
  dx: number;
  dy: number;
}

export interface MarkProps {
  size: number;
  monochrome?: boolean | undefined;
  class?: string | undefined;
}

export interface BrandIconProps extends Partial<MarkProps> {
  label?: string;
}

export type Mark = (props: MarkProps) => JSX.Element;

interface MarkPart {
  d: string;
  fill?: string | undefined;
  evenodd?: boolean | undefined;
}

export function pathMark(
  optical: Optical,
  color: readonly MarkPart[],
  mono: readonly MarkPart[] = color,
): Mark {
  return (props) => (
    <BrandFrame size={props.size} optical={optical} fill="currentColor" class={props.class}>
      <For keyed={false} each={props.monochrome ? mono : color}>
        {(part) => (
          <path
            d={part().d}
            fill={props.monochrome ? undefined : part().fill}
            fill-rule={part().evenodd ? "evenodd" : undefined}
          />
        )}
      </For>
    </BrandFrame>
  );
}

const LETTERMARK_OPTICAL: Optical = { scale: 1.031, dx: 0.1, dy: 0.09 };

function opticalTransform(optical: Optical): string {
  const x = +(12 + optical.dx).toFixed(3);
  const y = +(12 + optical.dy).toFixed(3);
  return `translate(${x} ${y}) scale(${optical.scale}) translate(-12 -12)`;
}

export function colorOrMono(Color: Mark, Mono: Mark): Mark {
  return (props) => (
    <Show when={props.monochrome} fallback={<Color size={props.size} class={props.class} />}>
      <Mono size={props.size} monochrome class={props.class} />
    </Show>
  );
}

export function BrandFrame(
  props: Pick<MarkProps, "size" | "class"> & {
    optical: Optical;
    fill?: string | undefined;
    children: JSX.Element;
  },
) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill={props.fill ?? "none"}
      overflow="visible"
      class={props.class}
      aria-hidden="true"
    >
      <g transform={opticalTransform(props.optical)}>{props.children}</g>
    </svg>
  );
}

export function Lettermark(props: MarkProps & { label?: string | undefined }) {
  return (
    <span
      class={`${styles.lettermark} ${props.class ?? ""}`}
      data-lettermark={brandInitial(props.label)}
      style={
        props.monochrome
          ? { "--lettermark-size": `${props.size}px` }
          : { "--lettermark-size": `${props.size}px`, color: "var(--text-muted)" }
      }
      aria-hidden="true"
    >
      <BrandFrame size={props.size} optical={LETTERMARK_OPTICAL}>
        <rect
          x="3"
          y="3"
          width="18"
          height="18"
          rx="5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
        />
      </BrandFrame>
    </span>
  );
}
