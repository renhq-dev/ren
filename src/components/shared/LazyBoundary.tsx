import type { JSX } from "@solidjs/web";
import { createMemo, Errored, Loading, onSettled, Show, untrack } from "solid-js";
import { useBootGate } from "../../lib/bootBarrier";
import { t } from "../../lib/i18n/runtime";
import { LoadingStartContext } from "../../lib/pending";
import { formatCrashEntry, recordClientCrash } from "../../lib/platform/crashLog";
import { CrashDetails } from "./CrashDetails";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";

interface LazyBoundaryProps {
  title: string;
  label?: string;
  inline?: boolean | undefined;
  fallback?: JSX.Element | undefined;
  errorWhen?: boolean | undefined;
  onError?: () => void;
  stageClass?: string | undefined;
  header?: JSX.Element;
  children: JSX.Element;
}

function InitialWait(props: { startedAt: number; children: JSX.Element }) {
  const initialStartedAt = untrack(() => props.startedAt);
  let mounting = true;
  onSettled(() => {
    mounting = false;
  });
  return (
    <LoadingStartContext value={() => (mounting ? initialStartedAt : undefined)}>
      {props.children}
    </LoadingStartContext>
  );
}

export function BootHold(props: { label: string }) {
  useBootGate(`lazy:${untrack(() => props.label)}`, () => false);
  return null;
}

export function LazyBoundary(props: LazyBoundaryProps) {
  const startedAt = performance.now();
  const title = createMemo(() => props.title);
  const showPane = createMemo(() => !props.inline);
  const showError = createMemo(() => props.errorWhen ?? true);

  return (
    <Errored
      fallback={(readError) => {
        const entry = recordClientCrash("lazy-boundary", readError(), {
          boundary: untrack(title),
        });
        const onError = untrack(() => props.onError);
        if (onError) {
          onSettled(() => {
            onError();
          });
        }
        return (
          <Show when={showError()}>
            {props.header}
            <MessagePane error title={props.title} class={props.stageClass}>
              <PaneAction onClick={() => window.location.reload()}>
                {t("ui.actions.reload")}
              </PaneAction>
              <CrashDetails details={formatCrashEntry(entry)} />
            </MessagePane>
          </Show>
        );
      }}
    >
      <Loading
        fallback={
          <>
            <BootHold label={props.label ?? props.title} />
            {props.fallback}
            <Show when={showPane()}>
              {props.header}
              <LoadingPane label={props.label ?? ""} class={props.stageClass} />
            </Show>
          </>
        }
      >
        <InitialWait startedAt={startedAt}>{props.children}</InitialWait>
      </Loading>
    </Errored>
  );
}
