import { omit } from "solid-js";
import { Dialog, type DialogProps, type SplitDialogClasses } from "./Dialog";
import split from "./SplitDialog.module.css";

const SPLIT_CLASSES: SplitDialogClasses = {
  window: split.window,
  railGlassClip: split.railGlassClip,
  railGlass: split.railGlass,
  windowRim: split.windowRim,
};

export interface SplitDialogProps<T> extends Omit<DialogProps<T>, "surface" | "splitClasses"> {
  split?: boolean | undefined;
}

export function SplitDialog<T>(props: SplitDialogProps<T>) {
  const dialog = omit(props, "split");
  const useSplit = () => (props.split ?? !props.sheet) && !props.sheet;
  return (
    <Dialog {...dialog} surface={useSplit() ? "split" : "opaque"} splitClasses={SPLIT_CLASSES} />
  );
}
