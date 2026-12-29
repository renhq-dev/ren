import { expect, test } from "vitest";
import { createRemoteHost } from "../agent/test-utils/remote-host.js";

test.each(["wait", "permission"])(
  "remote observations see a %s clear while opening",
  async (kind) => {
    const remote = createRemoteHost();
    remote.finish(
      "first",
      kind === "wait"
        ? { localWaitingOn: 1 }
        : {
            pendingPermissions: [{ id: "p", provider: "codex", name: "read", kind: "tool" }],
          },
    );
    const fetch = remote.hold(["fetch_agent_request"], { stale: true });
    const controller = new AbortController();
    const signal = controller.signal;
    await remote.resolver.use(
      remote.serverId,
      async (host) => {
        const states: boolean[] = [];
        const opening = host.observe(
          remote.agentId,
          (frame) => {
            if (frame.kind === "state" && frame.agent) states.push(frame.agent.active);
          },
          signal,
          (error) => {
            throw error;
          },
        );
        await fetch.requested;
        remote.update({
          updatedAt: remote.snapshot().updatedAt,
          localWaitingOn: 0,
          pendingPermissions: [],
        });
        fetch.release();
        const observed = await opening;
        try {
          expect(observed.current?.active).toBe(true);
          expect(states).toEqual([false]);
        } finally {
          await observed.release();
        }
      },
      signal,
    );
  },
);
