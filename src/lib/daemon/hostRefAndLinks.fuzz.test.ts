import { expect, it } from "vitest";
import { makeLocation, makeThread } from "../../test/builders";
import { runSeeded } from "../../test/prng";
import { buildHostOptions, decodeHostValue } from "./hostOptions";
import {
  crossHostLabel,
  parseHostKey,
  relativeHost,
  scopeRemoteLocation,
  scopeRemoteThread,
  senderOrigin,
  senderThreadKey,
  toHostKey,
} from "./hostRef";
import {
  rebaseThreadLinksForHost,
  resolveThreadRef,
  scanThreadDestinations,
  threadRefKey,
} from "./threadLinks";

const hosts = ["home", "dev.box", "gpu-1.lab.local", "srv_backup"];
const key = (host: string | null, id: string) => (host ? `${host}:${id}` : id);

it("keeps sender, workspace and registration identities separate during discovery", () =>
  runSeeded("hostRef", 0x4b01, (rng) => {
    for (let i = 0; i < 120; i++) {
      const primary = rng.pick([null, ...hosts]);
      const owner = rng.pick([null, ...hosts]);
      const remote = owner === primary ? null : owner;
      const raw = `agent-${rng.int(1000)}`;
      const workspaceId = rng.bool() ? `ws-${i}` : undefined;
      const input = owner ? ` ${owner}\t` : " ";
      expect(relativeHost(input, primary)).toBe(remote);
      expect(toHostKey(input, ` ${raw} `, primary)).toBe(key(remote, raw));
      expect(parseHostKey(key(remote, raw))).toEqual({ hostId: remote, rawId: raw });
      const peer = rng.pick(hosts);
      expect(parseHostKey(`${peer}:${raw}:part`)).toEqual({ hostId: peer, rawId: `${raw}:part` });
      const thread = makeThread(raw, workspaceId ? { workspaceId } : {});
      expect(scopeRemoteThread(thread, input, primary)).toEqual({
        ...thread,
        id: key(remote, raw),
        workspaceId: workspaceId && key(remote, workspaceId),
      });
      const location = makeLocation(workspaceId ?? raw);
      expect(scopeRemoteLocation(location, input, primary)).toEqual({
        ...location,
        id: key(remote, location.id),
      });

      const sender = rng.bool() ? rng.pick(hosts) : null;
      const message = {
        senderId: rng.bool(0.9) ? raw : null,
        ...(sender && { senderServerId: sender }),
      };
      const from = sender ?? owner;
      const origin = sender && !primary ? undefined : from === primary ? null : from;
      expect(senderOrigin(message, owner, primary)).toBe(origin);
      const senderKey = senderThreadKey(message, owner, primary);
      expect(senderKey).toBe(origin === undefined || !message.senderId ? null : key(origin, raw));
      const anchor = rng.pick([null, ...hosts]);
      expect(crossHostLabel(key(remote, raw), key(anchor, "anchor"), (id) => id ?? "local")).toBe(
        anchor === remote ? null : (remote ?? "local"),
      );

      const registrationId = Array.from({ length: rng.int(30) }, () =>
        rng.pick(["reg:", "__self__", raw, ":", " ", "\n", "🚀"]),
      ).join("");
      expect(decodeHostValue(`reg:${registrationId}`)).toEqual({
        kind: "unregistered",
        registrationId,
      });
      const remoteHosts = hosts.map((id) => ({
        registrationId: rng.pick(["", "reg:", "__self__", id, `reg:${raw}:🚀`]),
        serverId: rng.bool() ? id : null,
        connected: rng.bool(),
      }));
      const options = buildHostOptions({
        primaryLabel: "Local",
        remoteHosts,
        isOnline: (h) => h.connected,
      });
      expect(options.map(({ value, online }) => [decodeHostValue(value), online])).toEqual([
        [{ kind: "primary", hostId: null }, true],
        ...remoteHosts.map(({ serverId, registrationId, connected }) => [
          serverId ? { kind: "host", hostId: serverId } : { kind: "unregistered", registrationId },
          serverId !== null && connected,
        ]),
      ]);
    }
  }));

it("rebases only Markdown destinations and round trips canonical links through an unknown target", () =>
  runSeeded("threadMarkdown", 0x4b02, (rng) => {
    for (let i = 0; i < 64; i++) {
      const source = rng.pick(hosts);
      const target = rng.pick([null, ...hosts]);
      const newline = rng.pick(["\n", "\r\n"]);
      const refs: string[] = [];
      const blocks: [string, string][] = [];
      for (let j = 0; j < 8; j++) {
        const host = rng.pick([source, target ?? source, ...hosts]);
        const id = `ref-${rng.int(1_000)}`;
        const ref = key(host === source ? null : host, id);
        const expected = key(host === target ? null : host, id);
        const label = rng.pick(["@review", "a [nested] title", "🚀 [a [b]]", ""]);
        const suffix = rng.pick([").", "/),", ")!?", "/))。"]);
        const link = (value: string) => `[${label}](thread://${value}${suffix}`;
        const literal = link(ref);
        const fence = rng.pick(["~~~", "```"]);
        const code = rng.pick([
          `\`${literal}\``,
          [fence + "md", literal, fence].join(newline),
          "    " + literal,
          "!" + literal,
        ]);
        if (j && rng.bool()) {
          blocks.push([code, code]);
        } else {
          refs.push(ref);
          blocks.push([literal, link(expected)]);
        }
        expect(threadRefKey(ref, { sourceHostId: source, primaryHostId: target })).toBe(expected);
      }
      const text = blocks.map(([before]) => before).join(newline + newline);
      const rebased = rebaseThreadLinksForHost(text, source, target);
      expect(
        scanThreadDestinations(text).map(({ start, end, ref }) => [ref, text.slice(start, end)]),
      ).toEqual(refs.map((ref) => [ref, ref]));
      expect(rebased).toBe(blocks.map(([, after]) => after).join(newline + newline));
      expect(rebaseThreadLinksForHost(rebased, target, source)).toBe(text);
    }
  }));

it("preserves arbitrary Markdown around links even with unmatched delimiters", () =>
  runSeeded("threadDelimiters", 0x4b04, (rng) => {
    const fragments = [..."[]()\n\t\\!>~`".split(""), "🔍", "\r\n", "**", "```", "  ", "thread://"];
    for (let i = 0; i < 80; i++) {
      const source = rng.pick(hosts);
      const target = rng.pick([null, ...hosts.filter((id) => id !== source)]);
      const text = Array.from({ length: 50 }, () =>
        rng.bool(0.2) ? `[a](thread://${rng.int(1000)})` : rng.pick(fragments),
      ).join("");
      const rebased = rebaseThreadLinksForHost(text, source, target);
      expect(rebaseThreadLinksForHost(rebased, target, source)).toBe(text);
    }
  }));

it("resolves exact and ambiguous UUID prefixes within the originating host", () =>
  runSeeded("resolveThreadRef", 0x4b03, (rng) => {
    for (let i = 0; i < 80; i++) {
      const source = rng.pick(hosts);
      const other = rng.pick(hosts.filter((id) => id !== source));
      const primaryHostId = rng.pick([null, source, other]);
      const prefix = `${rng
        .int(2 ** 32)
        .toString(16)
        .padStart(8, "0")}-a1bc`;
      const raw = `${prefix}-4000-8000-000000000001`;
      const local = key(source === primaryHostId ? null : source, raw);
      const peer = key(other === primaryHostId ? null : other, raw);
      const threads = [{ id: local }, { id: peer }];
      if (rng.bool()) threads.reverse();
      const origin = { primaryHostId, sourceHostId: source };
      expect(resolveThreadRef(prefix, threads, { primaryHostId })).toBeNull();
      expect(resolveThreadRef(prefix.toUpperCase(), threads, origin)).toBe(local);
      expect(resolveThreadRef(key(other, prefix), threads, origin)).toBe(peer);
      threads.push({ id: local.slice(0, -1) + "2" });
      expect(resolveThreadRef(key(source, prefix), threads, origin)).toBeNull();
      expect(resolveThreadRef(prefix, threads, origin)).toBeNull();
      expect(resolveThreadRef(raw.toUpperCase(), threads, origin)).toBe(local);
    }
  }));
