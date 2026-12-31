import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";

export interface BaseButtonProps extends Omit<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  "title"
> {
  "data-tooltip"?: string | undefined;
}

function blockDisabledClick(e: MouseEvent) {
  if ((e.currentTarget as HTMLElement).getAttribute("aria-disabled") !== "true") return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

function attachDisabledClick(el: HTMLButtonElement) {
  el.addEventListener("click", blockDisabledClick, true);
}

export function BaseButton(props: BaseButtonProps) {
  const rest = omit(props, "ref", "type", "disabled", "aria-disabled");
  const explained = () => Boolean(props.disabled) && Boolean(rest["data-tooltip"]);

  return (
    <button
      {...rest}
      ref={[attachDisabledClick, props.ref]}
      type={props.type ?? "button"}
      disabled={Boolean(props.disabled) && !explained()}
      aria-disabled={explained() ? "true" : props["aria-disabled"]}
    />
  );
}
