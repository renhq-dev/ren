import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { API_KEY_HARNESSES } from "@ren/protocol/ren/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { antigravityApiSettingsFile } from "./antigravity-settings.js";
import { createKeyStore } from "./key-store.js";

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
});

describe("Antigravity API key settings", () => {
  it("points the key's own settings at Gemini and keeps the rest", async () => {
    const settings = antigravityApiSettingsFile();
    expect(settings.startsWith(root)).toBe(true);
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, JSON.stringify({ theme: "dark", modelProvider: "vertex" }));
    await createKeyStore("antigravity").save(KEY);
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({
      theme: "dark",
      modelProvider: "gemini",
    });
  });

  it.each(["{ broken", "[]"])("refuses to overwrite settings it can't read: %s", async (text) => {
    const settings = antigravityApiSettingsFile();
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, text);
    const store = createKeyStore("antigravity");
    await expect(store.save(KEY)).rejects.toThrow("Couldn't update");
    expect(await readFile(settings, "utf8")).toBe(text);
    expect(await store.view()).toMatchObject({ hasKey: false });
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
