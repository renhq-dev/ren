import type { ComponentProps, JSX } from "@solidjs/web";
import { omit } from "solid-js";
import { Dialog, type DialogProps } from "./Dialog";
import { DialogHeader, type DialogHeaderProps } from "./DialogHeader";
import { ErrorBanner } from "./States";
import styles from "./ReadingDialog.module.css";

type ReadingKind = "transcript" | "visual" | "file";

const WIDTH_CLASS: Record<ReadingKind, string | undefined> = {
  transcript: styles.transcriptWidth,
  visual: styles.visualWidth,
  file: styles.fileWidth,
};

interface ReadingDialogProps<T> extends Omit<
  DialogProps<T>,
  "surface" | "tone" | "class" | "grabber" | "expandForKeyboard"
> {
  kind: ReadingKind;
}

export function ReadingDialog<T>(props: ReadingDialogProps<T>) {
  const dialog = omit(props, "kind");
  return (
    <Dialog
      {...dialog}
      motion={dialog.motion ?? (dialog.byKeyboard ? "none" : undefined)}
      tone="canvas"
      class={`${styles.panel} ${WIDTH_CLASS[props.kind] ?? ""}`}
    />
  );
}

type ReadingHeaderProps = Pick<
  DialogHeaderProps<string>,
  "title" | "trail" | "subtitle" | "leading" | "meta" | "action" | "closeLabel" | "ref" | "onClose"
>;

export function ReadingHeader(props: ReadingHeaderProps) {
  return <DialogHeader {...props} compact class={styles.header} />;
}

export function ReadingError(props: Omit<ComponentProps<typeof ErrorBanner>, "class">) {
  return <ErrorBanner {...props} class={styles.error} />;
}

interface ReadingTranscriptProps {
  safeBottom: boolean;
  class?: string;
  ref: (el: HTMLDivElement) => void;
  children: JSX.Element;
}

export function ReadingTranscript(props: ReadingTranscriptProps) {
  return (
    <div class={styles.transcriptFrame}>
      <div
        ref={props.ref}
        class={`${styles.transcript} ${props.class ?? ""}`}
        data-safe-bottom={props.safeBottom ? "" : undefined}
      >
        {props.children}
      </div>
    </div>
  );
}
