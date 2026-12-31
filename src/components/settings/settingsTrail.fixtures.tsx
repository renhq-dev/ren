import type { JSX } from "@solidjs/web";
import { createMemo, flush } from "solid-js";
import { render } from "@solidjs/web";
import { createDialogTrail, DialogTrailContext, type DialogTrail } from "../ui/DialogTrail";
import type { RegisterCloseGuard, SettingsCloseGuard } from "../../lib/settings/settingsDirtyGuard";

function TrailHeader(props: { trail: DialogTrail }) {
  const current = () => props.trail.steps().at(-1);
  const crumbs = createMemo(() => {
    const steps = props.trail.steps();
    const last = steps.at(-1);
    if (!last) return [];
    const disabled = last.busy?.() ?? false;
    return steps.slice(0, -1).map((step) => ({ label: step.label(), disabled }));
  });
  return (
    <header data-probe-header>
      <span data-probe-title>{current()?.label() ?? "Settings"}</span>
      <span data-probe-icon>{current()?.icon?.()}</span>
      <span data-probe-action>{(current() ?? props.trail.root())?.action?.()}</span>
      <span data-probe-crumbs>
        {crumbs()
          .map((crumb) => crumb.label)
          .join("/")}
      </span>
    </header>
  );
}

export const fakeStore = (fields: Record<string, unknown>): Record<string, unknown> =>
  new Proxy(fields, {
    has: (_, key) => typeof key === "string" && key !== "then",
    get: (target, key) =>
      typeof key !== "string" || key === "then"
        ? undefined
        : key in target
          ? target[key]
          : () => null,
  });

export interface MountedSettings {
  container: HTMLElement;
  title: () => string;
  depth: () => number;
  back: () => void;
  escape: () => boolean;
  requestClose: () => boolean;
  click: (selector: string) => void;
  close: () => void;
  errors: unknown[];
}

export function mountSettings(
  body: (onRegisterCloseGuard: RegisterCloseGuard) => JSX.Element,
): MountedSettings {
  const container = document.createElement("div");
  document.body.append(container);
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.error ?? event.message);
    event.preventDefault();
  };
  window.addEventListener("error", onError);
  let guard: SettingsCloseGuard | null = null;
  let trail!: DialogTrail;
  const dispose = render(() => {
    trail = createDialogTrail();
    return (
      <DialogTrailContext value={trail}>
        <TrailHeader trail={trail} />
        {body((next) => {
          guard = next;
        })}
      </DialogTrailContext>
    );
  }, container);
  const attempt = (run: () => void) => {
    try {
      run();
      flush();
    } catch (err) {
      errors.push(err);
    }
  };
  return {
    container,
    errors,
    title: () => container.querySelector("[data-probe-title]")?.textContent ?? "",
    depth: () => trail.steps().length,
    back: () => attempt(() => trail.backTo(0, false)),
    escape: () => {
      let handled = false;
      attempt(() => {
        handled = guard?.("escape") ?? false;
      });
      return handled;
    },
    requestClose: () => {
      let handled = false;
      attempt(() => {
        handled = guard?.("close") ?? false;
      });
      return handled;
    },
    click: (selector) => {
      const el = container.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`Nothing matches ${selector}`);
      attempt(() => el.click());
    },
    close: () => {
      attempt(dispose);
      window.removeEventListener("error", onError);
      container.remove();
    },
  };
}
