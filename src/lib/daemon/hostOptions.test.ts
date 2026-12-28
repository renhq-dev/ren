import { expect, expectTypeOf, it } from "vitest";
import { buildHostOptions, decodeHostValue, hostValue } from "./hostOptions";
import { asHostId, asRegistrationId, type HostId, type RegistrationId } from "./hostRef";

it("round trips primary and peer selections without routing pending registrations", () => {
  const hostId = asHostId("srv_gpu");
  const registrationId = asRegistrationId("pending:gpu");
  const options = buildHostOptions({
    primaryLabel: "Mac",
    remoteHosts: [{ serverId: hostId }, { serverId: null, registrationId }],
  });
  expect(options.map(({ value }) => value)).toEqual([
    hostValue(null),
    hostValue(hostId),
    "reg:pending:gpu",
  ]);
  expect(options.map(({ value }) => decodeHostValue(value))).toEqual([
    { kind: "primary", hostId: null },
    { kind: "host", hostId },
    { kind: "unregistered", registrationId },
  ]);
  expect(options[2]?.online).toBe(false);
  type Selection = ReturnType<typeof decodeHostValue>;
  expectTypeOf<Extract<Selection, { kind: "host" }>["hostId"]>().toEqualTypeOf<HostId>();
  expectTypeOf<Extract<Selection, { kind: "unregistered" }>>().toEqualTypeOf<{
    kind: "unregistered";
    registrationId: RegistrationId;
  }>();
});
