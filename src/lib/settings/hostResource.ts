import { createEffect, type Accessor } from "solid-js";
import { bindObserver } from "../interaction/reactive";

export function bindHostResource<T>(
  source: Accessor<T | null | undefined | false>,
  load: (value: T, isLive: () => boolean) => (() => void) | Promise<(() => void) | void> | void,
): void {
  bindObserver(source, (value) => {
    let live = true;
    let release: (() => void) | undefined;
    const result = load(value, () => live);
    if (typeof result === "function") {
      release = result;
    } else if (result && typeof result.then === "function") {
      void result
        .then((cleanup) => {
          if (typeof cleanup !== "function") return;
          if (live) release = cleanup;
          else cleanup();
        })
        .catch(() => {});
    }
    return () => {
      live = false;
      release?.();
      release = undefined;
    };
  });
}

export function bindVanishedDetailFallback(options: {
  inDetail: Accessor<boolean>;
  loaded?: Accessor<boolean>;
  found: Accessor<boolean>;
  onVanished: () => void;
}): void {
  createEffect(
    () => options.inDetail() && (options.loaded ? options.loaded() : true) && !options.found(),
    (vanished) => {
      if (vanished) options.onVanished();
    },
  );
}
