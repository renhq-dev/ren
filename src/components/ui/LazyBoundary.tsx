import { ErrorBoundary, onMount, Suspense, untrack, type JSX } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { LoadingStartContext } from "../../lib/pending";
import { LoadingPane, MessagePane, PaneAction } from "./States";

interface LazyBoundaryProps {
  title: string;
  label: string;
  stageClass?: string | undefined;
  header?: JSX.Element;
  children: JSX.Element;
}

function InitialWait(props: { startedAt: number; children: JSX.Element }) {
  const initialStartedAt = untrack(() => props.startedAt);
  let mounting = true;
  onMount(() => {
    mounting = false;
  });
  return (
    <LoadingStartContext.Provider value={() => (mounting ? initialStartedAt : undefined)}>
      {props.children}
    </LoadingStartContext.Provider>
  );
}

export function LazyBoundary(props: LazyBoundaryProps) {
  const startedAt = performance.now();

  return (
    <ErrorBoundary
      fallback={
        <>
          {props.header}
          <MessagePane error title={props.title} class={props.stageClass}>
            <PaneAction onClick={() => window.location.reload()}>
              {t("ui.actions.reload")}
            </PaneAction>
          </MessagePane>
        </>
      }
    >
      <Suspense
        fallback={
          <>
            {props.header}
            <LoadingPane label={props.label} class={props.stageClass} />
          </>
        }
      >
        <InitialWait startedAt={startedAt}>{props.children}</InitialWait>
      </Suspense>
    </ErrorBoundary>
  );
}
