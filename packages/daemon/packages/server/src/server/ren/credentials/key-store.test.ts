import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { API_KEY_HARNESSES } from "@ren/protocol/ren/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { antigravityApiSettingsFile } from "./antigravity-settings.js";
import { createKeyStore, readStoredKey } from "./key-store.js";

const KEY = "test-key-00001234";

let root = "";
let request: ReturnType<typeof vi.fn<typeof fetch>>;

const stateFile = (...parts: string[]) => path.join(root, "state", ...parts);

function reply(status: number, body: unknown = {}): void {
  request.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

async function permissions(file: string): Promise<number> {
  return (await stat(file)).mode & 0o777;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ren-credentials-"));
  vi.stubEnv("REN_STATE_DIR", stateFile());
  vi.stubEnv("HOME", path.join(root, "home"));
  request = vi.fn<typeof fetch>(async () => new Response("{}"));
  vi.stubGlobal("fetch", request);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe.each(API_KEY_HARNESSES)("%s key store", (harness) => {
  it("saves a validated key privately and only ever shows its last four characters", async () => {
    const store = createKeyStore(harness);
    expect(await store.view()).toEqual({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
    });

    const saved = await store.save(`  ${KEY}\n`);
    expect(saved).toEqual({ hasKey: true, hint: "…1234", mode: "subscription", keySince: null });
    expect(await readFile(stateFile(harness, "key"), "utf8")).toBe(`${KEY}\n`);
    expect(await permissions(stateFile(harness, "key"))).toBe(0o600);
    expect(await permissions(stateFile(harness))).toBe(0o700);
    expect(await readdir(stateFile(harness))).toEqual(["key"]);
  });

  it("tightens a key file that was readable by others", async () => {
    await mkdir(stateFile(harness), { recursive: true });
    await writeFile(stateFile(harness, "key"), "old-key-00005678\n", { mode: 0o644 });
    await createKeyStore(harness).save(KEY);
    expect(await permissions(stateFile(harness, "key"))).toBe(0o600);
  });

  it("switches modes, reports when the key took over, and drops back when it is removed", async () => {
    const store = createKeyStore(harness);
    await expect(store.setMode("key")).rejects.toThrow("Save an API key first.");
    await store.save(KEY);

    const on = await store.setMode("key");
    expect(on).toMatchObject({ mode: "key", changed: true });
    const switched = (await stat(stateFile(harness, "mode"))).mtime.toISOString();
    expect(on.keySince).toBe(switched);
    expect(await permissions(stateFile(harness, "mode"))).toBe(0o600);

    expect(await store.setMode("key")).toMatchObject({ changed: false, keySince: switched });
    expect(await createKeyStore(harness).view()).toMatchObject({ mode: "key", keySince: switched });

    expect(await store.remove()).toEqual({
      hasKey: false,
      hint: null,
      mode: "subscription",
      keySince: null,
      changed: true,
    });
    expect(await store.remove()).toMatchObject({ changed: false });
  });

  it("refuses an unusable key without calling anyone", async () => {
    const store = createKeyStore(harness);
    for (const key of ["", "   ", "two words", "line\nbreak", "é".repeat(12), "a".repeat(513)]) {
      await expect(store.save(key)).rejects.toThrow("Enter an API key.");
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the saved key when a new one is refused", async () => {
    const store = createKeyStore(harness);
    await store.save(KEY);
    reply(401, { error: { message: "Bad key" } });
    await expect(store.save("other-key-00009999")).rejects.toThrow(
      "rejected the API key. Bad key.",
    );
    expect(await store.view()).toMatchObject({ hint: "…1234" });
  });

  it("omits hints for short keys and keeps disk, view, and 0600 permissions consistent across serialized operations", async () => {
    const store = createKeyStore(harness);
    const shortKey = "k12345";
    const savedShort = await store.save(shortKey);
    expect(savedShort).toEqual({ hasKey: true, hint: null, mode: "subscription", keySince: null });
    expect(JSON.stringify(savedShort)).not.toContain(shortKey);

    const [saved, switched] = await Promise.all([store.save(KEY), store.setMode("key")]);
    expect(saved.hasKey).toBe(true);
    expect(switched).toMatchObject({ hasKey: true, mode: "key", changed: true });
    expect(await store.view()).toMatchObject({ hasKey: true, hint: "…1234", mode: "key" });
    expect(await readStoredKey(harness)).toEqual({ key: KEY, mode: "key" });
    expect(await permissions(stateFile(harness, "key"))).toBe(0o600);
    expect(await permissions(stateFile(harness, "mode"))).toBe(0o600);
    expect(await permissions(stateFile(harness))).toBe(0o700);
    expect((await readdir(stateFile(harness))).sort()).toEqual(["key", "mode"]);
  });
});

describe("key validation", () => {
  it("sends each key only to its own issuer, in a header, without following redirects", async () => {
    await createKeyStore("antigravity").save(KEY);
    await createKeyStore("claude").save(KEY);
    const [gemini, anthropic] = request.mock.calls;
    expect(gemini?.[0]).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1");
    expect(gemini?.[1]).toMatchObject({ headers: { "x-goog-api-key": KEY }, redirect: "error" });
    expect(anthropic?.[0]).toBe("https://api.anthropic.com/v1/models?limit=1");
    expect(anthropic?.[1]).toMatchObject({
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01" },
      redirect: "error",
    });
  });

  it.each([
    [
      400,
      { error: { message: `Key ${KEY}\n is invalid.` } },
      "Gemini rejected the API key. Key … is invalid.",
    ],
    [403, "not an object", "Gemini rejected the API key."],
    [429, {}, "Gemini rate limit reached. Try again shortly."],
    [404, { error: "Missing" }, "Gemini rejected the request (404). Missing."],
    [503, { error: { message: KEY } }, "Gemini is unavailable right now (503)."],
  ])("explains a %i without repeating the key", async (status, body, message) => {
    reply(status, body);
    await expect(createKeyStore("antigravity").save(KEY)).rejects.toThrow(new Error(message));
    await expect(stat(stateFile("antigravity", "key"))).rejects.toThrow("ENOENT");
  });

  it("explains a network failure without repeating the key", async () => {
    request.mockRejectedValueOnce(new Error(`connect failed ${KEY}`));
    await expect(createKeyStore("claude").save(KEY)).rejects.toThrow(
      new Error("Couldn't reach Anthropic."),
    );
    request.mockRejectedValueOnce(new DOMException("slow", "TimeoutError"));
    await expect(createKeyStore("claude").save(KEY)).rejects.toThrow(
      new Error("Anthropic took too long to answer."),
    );
  });
  it.each(API_KEY_HARNESSES)(
    "redacts repeated occurrences, HTTP statuses, string errors, network errors, and inspected error shapes for %s without prototype pollution",
    async (harness) => {
      const secret = "sk-wrapped-secret-key-98765";
      const statuses = [400, 401, 403, 404, 429, 500, 503] as const;
      const cases: Array<() => void> = [
        ...statuses.map(
          (status) => () =>
            reply(status, { error: { message: `Invalid key ${secret} (${secret})` } }),
        ),
        ...statuses.map((status) => () => reply(status, { error: `Rejected ${secret}` })),
        () =>
          request.mockResolvedValueOnce(
            new Response(`{"__proto__":{"polluted":true},"error":{"message":"Bad ${secret}"}}`, {
              status: 403,
            }),
          ),
        () => request.mockRejectedValueOnce(new Error(`ECONNREFUSED ${secret}`)),
        () => request.mockRejectedValueOnce(new DOMException(`timeout ${secret}`, "TimeoutError")),
      ];

      const store = createKeyStore(harness);
      for (const setupFailure of cases) {
        setupFailure();
        let caught: unknown = null;
        try {
          await store.save(secret);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).not.toContain(secret);
        expect(inspect(caught, { depth: 4 })).not.toContain(secret);
        expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
      }
    },
  );
});

describe("Antigravity API key settings", () => {
  it("points the key's own settings at Gemini and keeps the rest without prototype pollution", async () => {
    const settings = antigravityApiSettingsFile();
    expect(settings.startsWith(root)).toBe(true);
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(
      settings,
      '{"__proto__":{"polluted":true},"theme":"dark","modelProvider":"vertex"}',
    );
    await createKeyStore("antigravity").save(KEY);
    expect(JSON.parse(await readFile(settings, "utf8"))).toMatchObject({
      theme: "dark",
      modelProvider: "gemini",
    });
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
  });

  it.each(["{ broken", "[]", "null", "123", '"hello"', "true", "[1,2]"])(
    "refuses to overwrite corrupt or non-object settings without leaking the key or temp files: %s",
    async (text) => {
      const settings = antigravityApiSettingsFile();
      await mkdir(path.dirname(settings), { recursive: true });
      await writeFile(settings, text);
      const store = createKeyStore("antigravity");
      let message = "";
      try {
        await store.save(KEY);
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message).toContain("Couldn't update");
      expect(message).not.toContain(KEY);
      expect(await readFile(settings, "utf8")).toBe(text);
      expect(await readdir(path.dirname(settings))).toEqual(["settings.json"]);
      expect(await store.view()).toMatchObject({ hasKey: false, mode: "subscription" });
    },
  );

  it("recovers from corrupt mode and loose key files while enforcing 0600 permissions", async () => {
    const settings = antigravityApiSettingsFile();
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, JSON.stringify({ theme: "dark" }), "utf8");
    await mkdir(stateFile("antigravity"), { recursive: true });
    await writeFile(stateFile("antigravity", "mode"), "{not-a-mode}\n", { mode: 0o644 });
    expect(await readStoredKey("antigravity")).toEqual({ key: null, mode: "subscription" });

    await writeFile(stateFile("antigravity", "key"), "old-loose-key-0000\n", { mode: 0o644 });
    const store = createKeyStore("antigravity");
    expect(await store.save(KEY)).toMatchObject({
      hasKey: true,
      hint: "…1234",
      mode: "subscription",
    });
    expect(await store.setMode("key")).toMatchObject({
      hasKey: true,
      hint: "…1234",
      mode: "key",
      changed: true,
    });
    expect(await permissions(stateFile("antigravity", "key"))).toBe(0o600);
    expect(await permissions(stateFile("antigravity", "mode"))).toBe(0o600);
    expect(await permissions(stateFile("antigravity"))).toBe(0o700);
    expect((await readdir(stateFile("antigravity"))).sort()).toEqual(["key", "mode"]);
  });

  it("leaves Antigravity alone when a Claude key is saved", async () => {
    await createKeyStore("claude").save(KEY);
    await expect(stat(antigravityApiSettingsFile())).rejects.toThrow("ENOENT");
  });
});

it("reports a key it can't read instead of calling it missing", async () => {
  await mkdir(stateFile("claude"), { recursive: true });
  await writeFile(stateFile("claude", "key"), KEY);
  await chmod(stateFile("claude", "key"), 0o000);
  await expect(createKeyStore("claude").view()).rejects.toThrow("(EACCES)");
});
