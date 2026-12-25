import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalRoutes } from "./localRoutes.ts";
import {
  classifyGeminiFailure,
  createVoiceService,
  GEMINI_QUOTA_MESSAGE,
  GEMINI_RATE_LIMIT_MESSAGE,
  scrubSecrets,
  supportsLive,
} from "./voiceService.ts";

const GEMINI_KEY = "AIzaSyTESTKEY000000SUMA";
const PREPAY_DEPLETED =
  "Your prepayment credits are depleted. Please go to AI Studio at https://aistudio.google.com/projects to manage your project and billing. Adding funds can also move you to a higher tier with higher rate limits. See your progress at https://aistudio.google.com/billing. For billing questions, contact Cloud Billing support. Learn more at https://aistudio.google.com/docs/billing#prepay.";
const PER_MINUTE_LIMIT =
  "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.";

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  json: () => Record<string, unknown>;
  text: string;
}

type FetchCall = { url: string; init: RequestInit };

const outOfCredit = (reply: Reply) =>
  (reply.json().gemini as { outOfCredit?: boolean }).outOfCredit;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("voice routes", () => {
  let tmpRoot: string;
  let stateDir: string;
  let voiceFile: string;
  let server: http.Server;
  let port: number;
  let env: Record<string, string | undefined>;
  let fetchCalls: FetchCall[];
  let fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  let close: () => void;

  const request = (
    reqPath: string,
    options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
  ): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: reqPath,
          method: options.method ?? "GET",
          headers: options.headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text,
              json: () => JSON.parse(text),
            });
          });
        },
      );
      req.on("error", reject);
      if (options.body !== undefined) req.write(options.body);
      req.end();
    });

  const origin = () => `http://127.0.0.1:${port}`;
  const putConfig = (body: unknown, headers: Record<string, string> = {}) =>
    request("/api/voice-config", {
      method: "PUT",
      headers: { Origin: origin(), "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const postJson = (reqPath: string, body: unknown) =>
    request(reqPath, {
      method: "POST",
      headers: { Origin: origin(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-voice-test-"));
    stateDir = path.join(tmpRoot, "state");
    await fsp.mkdir(stateDir, { recursive: true });
    voiceFile = path.join(stateDir, "voice.json");
    env = {};
    fetchCalls = [];
    fetchImpl = async () => jsonResponse(200, {});
    const routes = createLocalRoutes({
      stateDir,
      env,
      allowedImageRoots: [tmpRoot],
      openLocal: null,
      bundleManifest: {
        bundleId: "t",
        builtAt: "2026-01-01T00:00:00.000Z",
        minNativeApi: 1,
        appVersion: "0",
      },
      voiceFetch: async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        fetchCalls.push({ url, init: init ?? {} });
        return fetchImpl(url, init ?? {});
      },
    });
    close = routes.close;
    server = http.createServer((req, res) =>
      routes.middleware(req, res, () => {
        res.statusCode = 404;
        res.end("next");
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterEach(async () => {
    close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("serves the default redacted config without creating a file", async () => {
    const res = await request("/api/voice-config");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toMatchObject({ engine: "host", gemini: { configured: false } });
    expect(await fsp.readdir(stateDir)).toEqual([]);
  });

  it("rejects an http Origin on an https voice route and accepts a matching scheme", async () => {
    const httpOrigin = { Origin: `http://127.0.0.1:${port}`, "X-Forwarded-Proto": "https" };
    expect((await putConfig({ engine: "gemini" }, httpOrigin)).status).toBe(403);
    const test = await request("/api/voice-config/test", {
      method: "POST",
      headers: { ...httpOrigin, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(test.status).toBe(403);
    expect(fs.existsSync(voiceFile)).toBe(false);
    const httpsOrigin = { Origin: `https://127.0.0.1:${port}`, "X-Forwarded-Proto": "https" };
    expect((await putConfig({ engine: "gemini" }, httpsOrigin)).status).toBe(200);
  });

  it("rejects cross-origin reads and writes without a matching Origin", async () => {
    expect(
      (await request("/api/voice-config", { headers: { Origin: "https://evil.test" } })).status,
    ).toBe(403);
    const noOrigin = await request("/api/voice-config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ engine: "gemini" }),
    });
    expect(noOrigin.status).toBe(403);
    expect((await putConfig({ engine: "gemini" }, { Origin: "https://evil.test" })).status).toBe(
      403,
    );
    expect((await putConfig({ engine: "gemini" }, { "Content-Type": "text/plain" })).status).toBe(
      415,
    );
    const test = await request("/api/voice-config/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(test.status).toBe(403);
    expect(fs.existsSync(voiceFile)).toBe(false);
  });

  it("saves keys with 0600 permissions and never returns them", async () => {
    await fsp.writeFile(voiceFile, "{}", { mode: 0o644 });
    await fsp.chmod(voiceFile, 0o644);
    const res = await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(GEMINI_KEY);
    expect(res.json()).toMatchObject({
      engine: "gemini",
      gemini: { configured: true, source: "saved", hint: "…SUMA" },
    });
    expect((await fsp.stat(voiceFile)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await fsp.readFile(voiceFile, "utf8"))).toEqual({
      engine: "gemini",
      gemini: { apiKey: GEMINI_KEY },
    });
    const read = await request("/api/voice-config");
    expect(read.text).not.toContain(GEMINI_KEY);
    expect((await fsp.readdir(stateDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("preserves omitted keys and clears empty ones", async () => {
    await putConfig({ gemini: { apiKey: GEMINI_KEY } });
    await putConfig({ engine: "gemini", gemini: { model: "gemini-next" } });
    let stored = JSON.parse(await fsp.readFile(voiceFile, "utf8"));
    expect(stored.gemini).toEqual({ apiKey: GEMINI_KEY, model: "gemini-next" });
    const cleared = await putConfig({ gemini: { apiKey: "" } });
    expect(cleared.json()).toMatchObject({ gemini: { configured: false, source: "none" } });
    stored = JSON.parse(await fsp.readFile(voiceFile, "utf8"));
    expect(stored.gemini).toEqual({ model: "gemini-next" });
  });

  it("serializes concurrent writes", async () => {
    await Promise.all([
      putConfig({ gemini: { apiKey: GEMINI_KEY } }),
      putConfig({ engine: "gemini" }),
      putConfig({ engine: "gemini" }),
      putConfig({ gemini: { model: "gemini-next" } }),
    ]);
    expect(JSON.parse(await fsp.readFile(voiceFile, "utf8"))).toEqual({
      engine: "gemini",
      gemini: { apiKey: GEMINI_KEY, model: "gemini-next" },
    });
  });

  it("refuses to overwrite a corrupted voice.json on PUT while keeping GET readable", async () => {
    await fsp.writeFile(voiceFile, "{ nope", { mode: 0o600 });
    const read = await request("/api/voice-config");
    expect(read.status).toBe(200);
    expect(read.json()).toMatchObject({ engine: "host", gemini: { configured: false } });
    const saved = await putConfig({ engine: "gemini" });
    expect(saved.status).toBe(500);
    expect(await fsp.readFile(voiceFile, "utf8")).toBe("{ nope");
  });

  it("fails the test for a model that can't stream live", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () =>
      jsonResponse(200, { name: "models/x", supportedGenerationMethods: ["generateContent"] });
    expect(
      (await postJson("/api/voice-config/test", { model: "gemini-3.5-flash" })).json(),
    ).toEqual({
      ok: false,
      error: "gemini-3.5-flash can't stream live. Try gemini-transcribe-live-1.",
    });
  });

  it("reports environment keys without saving them", async () => {
    env.GEMINI_API_KEY = "env-gemini-key-ENVK";
    const res = await request("/api/voice-config");
    expect(res.json()).toMatchObject({
      gemini: { configured: true, source: "env", hint: "…ENVK" },
    });
    expect(res.text).not.toContain("env-gemini-key-ENVK");
  });

  it("rejects invalid and oversized updates", async () => {
    expect((await putConfig({ engine: "openai" })).status).toBe(400);
    expect((await putConfig({ gemini: { baseUrl: "https://x.test" } })).status).toBe(400);
    const big = await putConfig({ gemini: { apiKey: "x".repeat(20000) } });
    expect(big.status).toBe(413);
    expect(fs.existsSync(voiceFile)).toBe(false);
  });

  it("tests Gemini with the key in a header, never the URL, using unsaved edits", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () => jsonResponse(200, { name: "models/gemini-3.5-pro" });
    const res = await postJson("/api/voice-config/test", { model: "gemini-3.5-pro" });
    expect(res.status).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, model: "gemini-3.5-pro" });
    expect(typeof res.json().latencyMs).toBe("number");
    expect(fetchCalls).toHaveLength(1);
    const call = fetchCalls[0];
    expect(call).toBeDefined();
    expect(call?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-pro",
    );
    expect(call?.url).not.toContain(GEMINI_KEY);
    expect(call?.init.method).toBe("GET");
    expect(call?.init.headers).toEqual({ "x-goog-api-key": GEMINI_KEY });
    expect(call?.init.redirect).toBe("error");
  });

  it("returns a scrubbed failure when the key is rejected", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () =>
      jsonResponse(400, { error: { message: `API key not valid: ${GEMINI_KEY}` } });
    const res = await postJson("/api/voice-config/test", {});
    expect(res.json()).toEqual({
      ok: false,
      error: "Gemini rejected the request (400): API key not valid: …",
    });
    expect(res.text).not.toContain(GEMINI_KEY);
  });

  it("reports an out-of-credit key with its own code and shows it in the view until a test passes", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () =>
      jsonResponse(402, {
        error: { code: 402, message: PREPAY_DEPLETED, status: "RESOURCE_EXHAUSTED" },
      });
    const failed = await postJson("/api/voice-config/test", {});
    expect(failed.json()).toEqual({ ok: false, error: GEMINI_QUOTA_MESSAGE, code: "quota" });
    expect(fetchCalls).toHaveLength(1);
    expect(outOfCredit(await request("/api/voice-config"))).toBe(true);

    fetchImpl = async () => jsonResponse(200, { name: "models/gemini-transcribe-live-1" });
    expect((await postJson("/api/voice-config/test", {})).json()).toMatchObject({ ok: true });
    expect(outOfCredit(await request("/api/voice-config"))).toBeUndefined();
  });

  it("flags only the key that ran out, never a saved key tested against an unsaved one", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () =>
      jsonResponse(402, { error: { message: PREPAY_DEPLETED, status: "RESOURCE_EXHAUSTED" } });
    const failed = await postJson("/api/voice-config/test", { apiKey: "AIzaOTHERKEY0000DRY1" });
    expect(failed.json()).toMatchObject({ code: "quota" });
    expect(outOfCredit(await request("/api/voice-config"))).toBeUndefined();

    await postJson("/api/voice-config/test", {});
    expect(outOfCredit(await request("/api/voice-config"))).toBe(true);
    await postJson("/api/voice-config/test", { apiKey: "AIzaTHIRDKEY0000DRY2" });
    expect(outOfCredit(await request("/api/voice-config"))).toBe(true);
    fetchImpl = async () => jsonResponse(200, { name: "models/gemini-transcribe-live-1" });
    await postJson("/api/voice-config/test", { apiKey: "AIzaOTHERKEY0000DRY1" });
    expect(outOfCredit(await request("/api/voice-config"))).toBe(true);
  });

  it("keeps a per-minute rate limit apart from running out of credit", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () =>
      jsonResponse(429, {
        error: { code: 429, message: PER_MINUTE_LIMIT, status: "RESOURCE_EXHAUSTED" },
      });
    const res = await postJson("/api/voice-config/test", {});
    expect(res.json()).toEqual({ ok: false, error: GEMINI_RATE_LIMIT_MESSAGE, code: "rate-limit" });
    expect(outOfCredit(await request("/api/voice-config"))).toBeUndefined();
  });

  it("explains a missing key and network failures without leaking", async () => {
    const missing = await postJson("/api/voice-config/test", {});
    expect(missing.json()).toEqual({ ok: false, error: "Add a Gemini API key first." });
    expect(fetchCalls).toHaveLength(0);
    await putConfig({ gemini: { apiKey: GEMINI_KEY } });
    fetchImpl = async () => {
      throw new TypeError(`connect ECONNREFUSED ${GEMINI_KEY}`);
    };
    const failed = await postJson("/api/voice-config/test", { apiKey: "AIzaTYPED0000001" });
    expect(failed.json()).toEqual({ ok: false, error: "Couldn't reach Gemini" });
    expect(fetchCalls[0]?.init.headers).toEqual({ "x-goog-api-key": "AIzaTYPED0000001" });
  });

  it("aborts the upstream test when the client disconnects", async () => {
    await putConfig({ engine: "gemini", gemini: { apiKey: GEMINI_KEY } });
    let seen: AbortSignal | undefined;
    fetchImpl = (_url, init) => {
      seen = init.signal ?? undefined;
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(
            init.signal?.reason instanceof Error
              ? init.signal.reason
              : new Error(String(init.signal?.reason ?? "aborted")),
          ),
        );
      });
    };
    const pending = postJson("/api/voice-config/test", {});
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen?.aborted).toBe(false);
    server.closeAllConnections();
    await pending.catch(() => {});
    await vi.waitFor(() => expect(seen?.aborted).toBe(true));
  });
});

describe("voice service replies", () => {
  let tmpRoot: string;
  const KEY = "AIzaSyTESTKEY000000SUMA";

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-voice-service-"));
    await fsp.writeFile(
      path.join(tmpRoot, "voice.json"),
      JSON.stringify({ engine: "gemini", gemini: { apiKey: KEY } }),
      { mode: 0o600 },
    );
  });

  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  const stalledAfterHeaders = (async (_url: string | URL | Request, init?: RequestInit) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"name":'));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  const endless = () => {
    let pulls = 0;
    let canceled = false;
    const fetchImpl = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            controller.enqueue(new Uint8Array(256 * 1024).fill(32));
          },
          cancel() {
            canceled = true;
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    return { fetchImpl, state: () => ({ pulls, canceled }) };
  };

  const service = (fetchImpl: typeof fetch) =>
    createVoiceService({
      file: path.join(tmpRoot, "voice.json"),
      env: {},
      fetch: fetchImpl,
      testTimeoutMs: 50,
    });

  it("reports a test whose body stalls after the headers as a timeout, never ok", async () => {
    expect(await service(stalledAfterHeaders).test({})).toEqual({
      ok: false,
      error: "Gemini took too long to answer",
    });
  });

  it("stops reading a reply past 2 MiB and cancels the stream", async () => {
    const reply = endless();
    expect(await service(reply.fetchImpl).test({})).toEqual({
      ok: false,
      error: "Gemini sent a reply too large to read",
    });
    expect(reply.state().canceled).toBe(true);
    expect(reply.state().pulls).toBeLessThanOrEqual(10);
  });

  it("fails update with a clear error without overwriting corrupted voice.json", async () => {
    const file = path.join(tmpRoot, "voice.json");
    const svc = service(async () => jsonResponse(200, {}));
    await fsp.writeFile(file, "{ corrupted", { mode: 0o600 });
    await expect(svc.update({ engine: "gemini" })).rejects.toThrow(/corrupted/i);
    expect(await fsp.readFile(file, "utf8")).toBe("{ corrupted");

    await fsp.writeFile(file, "[]", { mode: 0o600 });
    await expect(svc.update({ engine: "gemini" })).rejects.toThrow(/corrupted/i);
    expect(await fsp.readFile(file, "utf8")).toBe("[]");
  });

  it("cleans up temp files and preserves the original error when atomic write fails", async () => {
    const file = path.join(tmpRoot, "atomic.json");
    const svc = createVoiceService({ file, env: {}, fetch: async () => jsonResponse(200, {}) });
    const renameSpy = vi.spyOn(fsp, "rename").mockRejectedValueOnce(new Error("disk full"));
    await expect(svc.update({ engine: "gemini" })).rejects.toThrow("disk full");
    expect((await fsp.readdir(tmpRoot)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    renameSpy.mockRejectedValueOnce(new Error("rename boom"));
    const rmSpy = vi.spyOn(fsp, "rm").mockRejectedValueOnce(new Error("cleanup boom"));
    await expect(svc.update({ engine: "gemini" })).rejects.toThrow("rename boom");
    renameSpy.mockRestore();
    rmSpy.mockRestore();
  });
});

describe("voice service helpers", () => {
  it("classifies Gemini failures as out of credit, rate limited, or neither", () => {
    expect(
      classifyGeminiFailure({
        message: PREPAY_DEPLETED,
        httpStatus: 402,
        status: "RESOURCE_EXHAUSTED",
      }),
    ).toBe("quota");
    expect(classifyGeminiFailure({ message: "", httpStatus: 402 })).toBe("quota");
    expect(classifyGeminiFailure({ message: PREPAY_DEPLETED.slice(0, 120), closeCode: 1011 })).toBe(
      "quota",
    );
    expect(
      classifyGeminiFailure({
        message: PER_MINUTE_LIMIT,
        httpStatus: 429,
        status: "RESOURCE_EXHAUSTED",
      }),
    ).toBe("rate-limit");
    expect(
      classifyGeminiFailure({ message: PER_MINUTE_LIMIT.slice(0, 120), closeCode: 1011 }),
    ).toBe("rate-limit");
    expect(
      classifyGeminiFailure({ message: "Internal error encountered.", closeCode: 1011 }),
    ).toBeNull();
    expect(classifyGeminiFailure({ message: "API key not valid.", httpStatus: 400 })).toBeNull();
  });

  it("accepts only models that can stream live when Gemini lists their methods", () => {
    expect(
      supportsLive(JSON.stringify({ supportedGenerationMethods: ["bidiGenerateContent"] })),
    ).toBe(true);
    expect(supportsLive(JSON.stringify({ supportedGenerationMethods: ["generateContent"] }))).toBe(
      false,
    );
    expect(supportsLive(JSON.stringify({ name: "models/x" }))).toBe(true);
    expect(supportsLive("null")).toBe(true);
    expect(supportsLive("[]")).toBe(true);
    expect(supportsLive("42")).toBe(true);
  });

  it("scrubs secrets and bounds error text", () => {
    expect(scrubSecrets(`bad key ${GEMINI_KEY} here`, [GEMINI_KEY])).toBe("bad key … here");
    expect(scrubSecrets("x".repeat(500), []).length).toBe(240);
  });
});
