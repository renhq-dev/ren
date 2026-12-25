import { splitProps, type JSX } from "solid-js";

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

export function BaseButton(props: BaseButtonProps) {
  const [local, rest] = splitProps(props, ["ref", "type", "disabled", "aria-disabled"]);
  const explained = () => Boolean(local.disabled) && Boolean(rest["data-tooltip"]);

  return (
    <button
      {...rest}
      ref={(el) => {
        el.addEventListener("click", blockDisabledClick, true);
        if (typeof local.ref === "function") local.ref(el);
      }}
      type={local.type ?? "button"}
      disabled={Boolean(local.disabled) && !explained()}
      aria-disabled={explained() || local["aria-disabled"]}
    />
  );
}
