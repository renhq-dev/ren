import { untrack } from "solid-js";
import { createDraftStore } from "../lib/composer/draftStore";
import { Composer, type ComposerProps } from "../components/composer/Composer";

export function TestComposer(
  props: Omit<ComposerProps, "draftStore"> & { initialText?: string | undefined },
) {
  const draftStore = createDraftStore({
    threads: () => props.threads,
    primaryHostId: () => null,
    initialText: untrack(() => props.initialText ?? "Sea"),
    shown: () => Boolean(props.newThread),
    handoff: () => null,
    sessionId: () => 1,
    onTextChange: () => {},
    onFilesChanged: () => {},
  });
  return <Composer {...props} draftStore={draftStore} />;
}
