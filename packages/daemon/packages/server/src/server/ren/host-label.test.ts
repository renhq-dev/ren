import { createHostClient } from "@ren/client/node";
import { createRenApi } from "@ren/client";
import { HostsSetLabelRequestSchema, type HostDirectory } from "@ren/protocol/hosts";
import { expect, it } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { getHostName } from "../host-name.js";
import { createTestRenDaemon } from "../test-utils/ren-daemon.js";

it("the primary label is bounded after trimming", () => {
  const request = { type: "hosts.set_label.request", requestId: "rename" };
  const label = "x".repeat(64);
  expect(HostsSetLabelRequestSchema.parse({ ...request, label: ` ${label} ` }).label).toBe(label);
  expect(HostsSetLabelRequestSchema.safeParse({ ...request, label: label + "x" }).success).toBe(
    false,
  );
});

it("primary label changes reach other clients and survive daemon restarts", async () => {
  const renHomeRoot = await createTempDir("host-label-");
  const workDir = await createTempDir("host-work-");
  const hostname = getHostName();
  const self = (customLabel: string | null) => ({
    hostname,
    customLabel,
    label: customLabel ?? hostname,
  });

  const rounds = [
    { initial: null, labels: ["  Studio  ", "", "Studio", null, "Studio"] },
    { initial: "Studio", labels: ["   "] },
    { initial: null, labels: [] },
  ];
  for (const { initial, labels } of rounds) {
    const instance = await createTestRenDaemon({ renHomeRoot, workDir, cleanup: false });
    const connect = () =>
      createHostClient(`127.0.0.1:${instance.port}`, { clientId: crypto.randomUUID() });
    const reader = connect();
    const writer = connect();
    try {
      await Promise.all([reader.connect(), writer.connect()]);
      const observed = reader.observeHosts();
      const changes: HostDirectory["self"][] = [];
      observed.subscribe({
        snapshot() {},
        update(message) {
          if (message.type === "hosts.changed") changes.push(message.payload.directory.self);
        },
      });
      expect((await observed.ready).self).toMatchObject(self(initial));
      const api = createRenApi(writer);
      for (const [index, label] of labels.entries()) {
        await api.hosts.setLabel(label);
        await expect.poll(() => changes[index]).toMatchObject(self(label?.trim() || null));
      }
      await api.dispose();
      await observed.release();
    } finally {
      await Promise.all([reader.close(), writer.close()]);
      await instance.close();
    }
  }
});
