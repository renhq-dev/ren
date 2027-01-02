import { createMemo, useContext } from "solid-js";
import { hostIdFromKey, relativeHost, type HostId } from "../../lib/daemon/hostRef";
import { HostRuntimeContext } from "../../lib/hostRuntime";

export interface RunReference {
  thread: string | null;
  id: string;
  launch?: { serverId?: string } | undefined;
}

export function useRunReference<T extends { id: string; hostId: HostId | null }>(
  props: RunReference,
  runs: () => readonly T[] | undefined,
) {
  const { primaryHostId } = useContext(HostRuntimeContext);
  const destination = createMemo(() =>
    props.launch?.serverId
      ? relativeHost(props.launch.serverId, primaryHostId())
      : hostIdFromKey(props.thread),
  );
  const run = createMemo(() =>
    runs()?.find(
      (item) => item.id === props.id && (!props.launch?.serverId || item.hostId === destination()),
    ),
  );
  const host = createMemo(() => {
    const current = run();
    return current ? current.hostId : destination();
  });
  return { run, host };
}
