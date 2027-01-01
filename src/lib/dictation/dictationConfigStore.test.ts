import { describe, expect, it, vi } from "vitest";
import { i18n, setLocale } from "../i18n/runtime";
import { redactDictationConfig } from "./dictationConfig";
import { createDictationConfigStore } from "./dictationConfigStore";
import type { WakeSource } from "../platform/wake";
import { must } from "../../test/assert";

const view = redactDictationConfig({ engine: "gemini", gemini: { apiKey: "AIzaTESTKEY0SUMA" } });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function fakeWake() {
  const listeners = new Set<() => void>();
  const onWake: WakeSource = (handler) => {
    listeners.add(handler);
    return () => void listeners.delete(handler);
  };
  return { onWake, wake: () => listeners.forEach((fn) => fn()), listeners };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("createDictationConfigStore", () => {
  it("reports a missing route or an HTML reply as a load error, then recovers in the foreground", async () => {
    const app = fakeWake();
    let reply = () => new Response("Not found", { status: 404 });
    const fetch = vi.fn(async () => reply());
    const store = createDictationConfigStore({ fetch: fetch, onWake: app.onWake });
    await settle();
    expect(store.loaded()).toBe(true);
    expect(store.engineKnown()).toBe(false);
    expect(store.geminiActive()).toBe(false);
    expect(store.loadError()).toBe("Couldn't load dictation settings (404).");
    reply = () =>
      new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html" } });
    app.wake();
    await settle();
    expect(store.engineKnown()).toBe(false);
    expect(store.loadError()).toBe("The host sent settings ren can't read.");
    reply = () => json(200, view);
    app.wake();
    await settle();
    expect(store.loadError()).toBeNull();
    expect(store.engineKnown()).toBe(true);
    expect(store.geminiActive()).toBe(true);
    store.dispose();
    expect(app.listeners.size).toBe(0);
  });

  it("keeps the last config through a network error, a server error, or a missing route", async () => {
    const app = fakeWake();
    let fail: "network" | "500" | "404" | null = null;
    const fetch = vi.fn(async () => {
      if (fail === "network") throw new TypeError("offline");
      if (fail === "500") return json(500, { error: "boom" });
      if (fail === "404") return new Response("Not found", { status: 404 });
      return json(200, view);
    });
    const store = createDictationConfigStore({ fetch: fetch, onWake: app.onWake });
    await settle();
    fail = "network";
    app.wake();
    await settle();
    expect(store.geminiActive()).toBe(true);
    fail = "500";
    app.wake();
    await settle();
    expect(store.geminiActive()).toBe(true);
    fail = "404";
    app.wake();
    await settle();
    expect(store.geminiActive()).toBe(true);
    expect(store.loadError()).toBe("Couldn't load dictation settings (404).");
  });

  it("reports a first load that fails as an error with a retry", async () => {
    const app = fakeWake();
    let reply: () => Promise<Response> = async () => json(500, { error: "boom" });
    const fetch = vi.fn(() => reply());
    const store = createDictationConfigStore({ fetch: fetch, onWake: app.onWake });
    await settle();
    expect(store.loaded()).toBe(true);
    expect(store.loadError()).toBe("boom");
    expect(store.config().engine).toBe("host");
    expect(store.engineKnown()).toBe(false);

    reply = async () => {
      throw new TypeError("offline");
    };
    await store.load();
    expect(store.loadError()).toBe("Couldn't reach ren.");

    reply = async () => json(200, { engine: 42 });
    await store.load();
    expect(store.loadError()).toBe("The host sent settings ren can't read.");

    reply = async () => json(200, view);
    await store.load();
    expect(store.loadError()).toBeNull();
    expect(store.geminiActive()).toBe(true);
    expect(store.engineKnown()).toBe(true);

    reply = async () => json(502, {});
    await store.load();
    expect(store.loadError()).toBe("Couldn't load dictation settings (502).");
    expect(store.geminiActive()).toBe(true);
    expect(store.config()).toEqual(view);
    expect(store.engineKnown()).toBe(true);
  });

  it("saves through PUT and applies the returned view", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (init?.method === "PUT") return json(200, { ...view, engine: "host" });
      return json(200, view);
    });
    const store = createDictationConfigStore({ fetch, onWake: fakeWake().onWake });
    await settle();
    await store.save({ engine: "host" });
    expect(must(calls[1])[0]).toBe("/api/voice-config");
    expect(must(calls[1])[1]?.method).toBe("PUT");
    const body = must(calls[1])[1]?.body;
    expect(JSON.parse(typeof body === "string" ? body : "")).toEqual({
      engine: "host",
    });
    expect(store.config().engine).toBe("host");
  });

  it("surfaces server errors from save and test", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return json(400, { error: "Invalid voice settings" });
      if (url.endsWith("/test"))
        return json(200, { ok: false, error: "Gemini rejected the API key" });
      return json(200, view);
    });
    const store = createDictationConfigStore({ fetch, onWake: fakeWake().onWake });
    await settle();
    await expect(store.save({ engine: "gemini" })).rejects.toThrow("Invalid voice settings");
    expect(await store.test({})).toEqual({ ok: false, error: "Gemini rejected the API key" });
  });

  it("passes the out-of-credit code through and reloads so Settings shows the state", async () => {
    let outOfCredit = false;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/test")) {
        outOfCredit = true;
        return json(200, { ok: false, error: "Out of credit", code: "quota" });
      }
      return json(200, {
        ...view,
        gemini: { ...view.gemini, ...(outOfCredit ? { outOfCredit: true } : {}) },
      });
    });
    const store = createDictationConfigStore({ fetch, onWake: fakeWake().onWake });
    await settle();
    expect(store.config().gemini.outOfCredit).toBeUndefined();
    expect(await store.test({})).toEqual({ ok: false, error: "Out of credit", code: "quota" });
    await settle();
    expect(store.config().gemini.outOfCredit).toBe(true);
  });

  it("localizes structured edge HTTP error codes on save under en-XA", async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        return new Response(
          JSON.stringify({ error: "Invalid voice settings", code: "edge.voice_config_invalid" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          engine: "host",
          gemini: { configured: false, source: "none", model: "gemini-transcribe-live-1" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const store = createDictationConfigStore({ fetch, onWake: fakeWake().onWake });
    await settle();
    await setLocale("en-XA");
    try {
      await expect(store.save({ engine: "gemini" })).rejects.toThrow(
        i18n().t("errors.dictation.configInvalid"),
      );
    } finally {
      await setLocale("en");
    }
  });
});
