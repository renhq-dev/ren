import { describe, expect, it } from "vitest";
import { daemonErrorText } from "./daemon/daemonRpc";
import { classifyError, errorText, isDiagnosticText, presentClassifiedError } from "./errorText";
import { catalog as enCatalog } from "virtual:ren-i18n/en";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "./i18n/messages.ts";
import { setLocale } from "./i18n/runtime.ts";
import { createRemoteAccessStore } from "./platform/remoteAccessStore.ts";

const enTranslator = createTranslator({ locale: "en", catalog: enCatalog });
const pseudoTranslator = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });

describe("errorText", () => {
  it("leaves the request type and code out of daemon errors", () => {
    const err = Object.assign(new Error("Disk is full requestType=x.request code=y"), {
      userMessage: "Disk is full",
    });
    expect(errorText(err)).toBe("Disk is full");
  });

  it("strips request details from a message when there is no user message", () => {
    expect(errorText(new Error("Disk is full requestType=fs.write code=ENOSPC"))).toBe(
      "Disk is full",
    );
    expect(errorText(new Error("Timed out code=timeout"))).toBe("Timed out");
    expect(errorText(new Error("Exit code=1 from git status"))).toBe("Exit code=1 from git status");
  });

  it("strips request details from thrown strings and user messages too", () => {
    expect(errorText("Timed out requestType=fetch_agent code=timeout")).toBe("Timed out");
    expect(errorText({ userMessage: "Disk is full requestType=fs.write code=ENOSPC" })).toBe(
      "Disk is full",
    );
    expect(errorText("Exit code=1 from git status")).toBe("Exit code=1 from git status");
  });

  it("falls back when only request details remain", () => {
    expect(errorText("requestType=x code=y")).toBe("Something went wrong");
    expect(errorText({ userMessage: "code=timeout", message: "Timed out code=timeout" })).toBe(
      "Timed out",
    );
  });

  it("falls back to the message when the user message is blank", () => {
    const err = Object.assign(new Error("Denied requestType=x code=y"), { userMessage: "   " });
    expect(errorText(err)).toBe("Denied");
    expect(errorText({ userMessage: 42, message: "Denied" })).toBe("Denied");
  });

  it("classifies a single snapshot of a lazy message with the caller's options", () => {
    let reads = 0;
    const err = {
      get message() {
        reads++;
        return reads === 1 ? "Request failed: Not connected" : "stale";
      },
    };
    expect(errorText(err, { stripRequestFailed: true, translator: pseudoTranslator })).toBe(
      pseudoTranslator.t("errors.common.notConnected"),
    );
    expect(reads).toBe(1);
  });

  it("reads plain errors and thrown strings", () => {
    expect(errorText(new Error("Timed out"))).toBe("Timed out");
    expect(errorText("Not connected")).toBe("Not connected");
    expect(errorText("  Not\n  connected  ")).toBe("Not connected");
  });

  it("says something went wrong when there is nothing to show", () => {
    for (const err of [null, undefined, "", "   ", {}, new Error(""), { message: 3 }]) {
      expect(errorText(err)).toBe("Something went wrong");
    }
    expect(errorText(0)).toBe("0");
    expect(errorText(new Error(" "), { fallback: "Could not load changes" })).toBe(
      "Could not load changes",
    );
  });

  it("uses ren's nouns for the daemon's, keeping case and plurals", () => {
    expect(errorText(new Error("Agent not found"))).toBe("Thread not found");
    expect(errorText("2 agents are still running")).toBe("2 threads are still running");
    expect(errorText("Providers failed to load")).toBe("Harnesses failed to load");
    expect(errorText("Unknown provider: codex")).toBe("Unknown harness: codex");
    expect(errorText("Workspace is archived")).toBe("Location is archived");
    expect(errorText("No workspaces matched")).toBe("No locations matched");
  });

  it("fixes the article in front of a renamed noun", () => {
    expect(errorText("Could not start an agent")).toBe("Could not start a thread");
    expect(errorText("An agent is required")).toBe("A thread is required");
    expect(errorText("Pick a workspace")).toBe("Pick a location");
    expect(errorText("Plan agent failed")).toBe("Plan thread failed");
  });

  it("leaves identifiers, paths, and command names alone", () => {
    expect(errorText("agentId is required")).toBe("agentId is required");
    expect(errorText("No file at /Users/me/workspace/repo/agent.ts")).toBe(
      "No file at /Users/me/workspace/repo/agent.ts",
    );
    expect(errorText("Cannot open ~/agents")).toBe("Cannot open ~/agents");
    expect(errorText("agent-browser exited")).toBe("agent-browser exited");
    expect(errorText("Unknown method workspace.create")).toBe("Unknown method workspace.create");
    expect(errorText("Branch feature/provider-switch is gone")).toBe(
      "Branch feature/provider-switch is gone",
    );
    expect(errorText("provider_switch failed")).toBe("provider_switch failed");
  });

  it("lets a caller name a noun more precisely", () => {
    expect(
      errorText("The archived workspace has 2 agents", { terms: { workspace: "worktree" } }),
    ).toBe("The archived worktree has 2 threads");
  });

  it("classifies structured edge, voiceLive, daemon, and legacy errors cleanly across en and en-XA", () => {
    const edgeClassified = classifyError({
      code: "edge.restart_unavailable",
      error: "Raw server message",
    });
    expect(edgeClassified).toMatchObject({ kind: "edge", code: "edge.restart_unavailable" });
    expect(presentClassifiedError(edgeClassified, { translator: enTranslator })).toBe(
      "Local background service restart isn't available here.",
    );
    expect(
      errorText(
        { code: "edge.restart_unavailable", error: "Raw server message" },
        { translator: enTranslator },
      ),
    ).toBe("Local background service restart isn't available here.");
    expect(
      errorText(
        { code: "edge.restart_unavailable", error: "Raw server message" },
        { translator: pseudoTranslator },
      ),
    ).toBe(pseudoTranslator.t("errors.edge.restartUnavailable"));

    expect(
      errorText(
        {
          reason: "voice.model_cannot_stream",
          params: { model: "gemini-custom", fallbackModel: "gemini-transcribe-live-1" },
          message: "raw",
        },
        { translator: enTranslator },
      ),
    ).toBe("gemini-custom can't stream live. Try gemini-transcribe-live-1.");
    expect(
      errorText(
        {
          reason: "voice.model_cannot_stream",
          params: { model: "gemini-custom", fallbackModel: "gemini-transcribe-live-1" },
          message: "raw",
        },
        { translator: pseudoTranslator },
      ),
    ).toContain("gemini-custom");
    expect(
      errorText(
        { code: "quota", reason: "voice.gemini_quota", message: "raw" },
        { translator: pseudoTranslator },
      ),
    ).toBe(pseudoTranslator.t("errors.voiceLive.geminiQuota"));

    expect(
      errorText({ code: "DAEMON_REQUEST_TIMEOUT", message: "raw" }, { translator: enTranslator }),
    ).toBe("Request timed out.");
    expect(
      errorText(
        { code: "DAEMON_CONNECTION_LOST", message: "raw" },
        { translator: pseudoTranslator },
      ),
    ).toBe(pseudoTranslator.t("errors.daemon.connectionLost"));

    expect(
      errorText(
        { reason: "voice.session_ended_code", params: { closeCode: 1011 }, message: "raw" },
        { translator: enTranslator },
      ),
    ).toBe("Gemini stopped transcribing (code 1011). Try again.");

    expect(errorText({ code: "FUTURE_UNKNOWN_CODE", message: "Custom daemon failure" })).toBe(
      "Custom daemon failure",
    );
    expect(errorText({ code: "FUTURE_UNKNOWN_CODE" }, { translator: pseudoTranslator })).toBe(
      pseudoTranslator.t("errors.common.generic"),
    );
  });

  it("strips Request failed prefix before classification and never rewrites localized text or code spans", () => {
    expect(
      daemonErrorText(new Error("Request failed: Not connected"), { translator: pseudoTranslator }),
    ).toBe(pseudoTranslator.t("errors.common.notConnected"));
    expect(daemonErrorText(new Error("Request failed: Agent not found"))).toBe("Thread not found");
    expect(errorText("スレッドの agent が見つかりません")).toBe(
      "スレッドの agent が見つかりません",
    );
    expect(errorText("L’agent est déjà connecté.")).toBe("L’agent est déjà connecté.");
    expect(errorText("L'agent est pret.")).toBe("L'agent est pret.");
    expect(errorText("Agent introuvable")).toBe("Agent introuvable");
    expect(errorText("Der Agent ist offline.")).toBe("Der Agent ist offline.");
    expect(errorText("Agent is verwijderd.")).toBe("Agent is verwijderd.");
    expect(errorText("Aucun agent connecte\u0301.")).toBe("Aucun agent connecte\u0301.");
    expect(errorText("Command failed: git switch workspace")).toBe(
      "Command failed: git switch workspace",
    );
    expect(errorText("git -C . switch workspace failed")).toBe("git -C . switch workspace failed");
    expect(errorText("pnpm --filter agent build")).toBe("pnpm --filter agent build");
    expect(errorText("git switch workspace failed")).toBe("git switch workspace failed");
    expect(errorText("make workspace failed")).toBe("make workspace failed");
    expect(errorText("make run agent")).toBe("make run agent");
    expect(errorText("ACP agent disconnected")).toBe("ACP thread disconnected");
    expect(errorText("provider config offline")).toBe("harness config offline");
    expect(errorText("Provider 'codex' is not signed in")).toBe("Harness 'codex' is not signed in");
    expect(errorText("Provider 'agent' is not available")).toBe("Harness 'agent' is not available");
    expect(errorText("Workspace is unavailable")).toBe("Location is unavailable");
    expect(errorText("Workspace is not a Git checkout")).toBe("Location is not a Git checkout");
    expect(errorText("Unknown provider: agent")).toBe("Unknown harness: agent");
    expect(errorText("Agent not found: workspace")).toBe("Thread not found: workspace");
    expect(errorText("Request failed: Agent not found: workspace")).toBe(
      "Request failed: Thread not found: workspace",
    );
    expect(classifyError("Agent not found: workspace")).toMatchObject({ kind: "legacy_sdk" });
    expect(classifyError("Agent is verwijderd.")).toEqual({
      kind: "passthrough",
      text: "Agent is verwijderd.",
    });
    expect(classifyError({ message: "Agent not found", localized: true })).toEqual({
      kind: "localized",
      text: "Agent not found",
    });
    expect(errorText({ message: "Agent not found", localized: true })).toBe("Agent not found");
    expect(
      errorText(
        { code: "edge.remote_access_failed", error: "Couldn't read Tailscale's settings." },
        { translator: pseudoTranslator },
      ),
    ).toBe(pseudoTranslator.t("errors.edge.remoteAccessFailed"));
    expect(errorText("[Agent not found]")).toBe("[Agent not found]");
    expect(errorText({ message: "An agent label", localized: true })).toBe("An agent label");
    expect(errorText("Run `agent start` in an agent")).toBe("Run `agent start` in a thread");
    expect(errorText("ENOENT: missing agent at /tmp/agent")).toBe(
      "ENOENT: missing agent at /tmp/agent",
    );
  });

  it("localizes coded remote access failures through the store under en-XA", async () => {
    await setLocale("en-XA");
    try {
      const store = createRemoteAccessStore({
        fetch: async () =>
          new Response(
            JSON.stringify({
              error: "Couldn't read Tailscale's settings on this host. Try again.",
              code: "edge.remote_access_failed",
            }),
            { status: 502 },
          ),
      });
      await store.load();
      expect(store.loadError()).toBe(pseudoTranslator.t("errors.edge.remoteAccessFailed"));
    } finally {
      await setLocale("en");
    }
  });
});

describe("isDiagnosticText", () => {
  it.each([
    "ENOENT: no such file or directory, open '/Users/me/repo/notes.md'",
    "connect ECONNREFUSED 127.0.0.1:6768",
    "read ECONNRESET",
    "getaddrinfo EAI_AGAIN buildbox",
    "Cannot load module: ERR_MODULE_NOT_FOUND",
    "Request failed with HTTP 502",
    "WebSocket closed before the connection was established",
    "No file at /Users/me/repo/notes.md",
    "Cannot open ~/repo/notes.md",
    "Cannot open ~/文書/notes.md",
    "No file at /Volumes/バックアップ/repo/notes.md",
    "spawn(/usr/local/bin/codex) failed",
  ])("treats %j as technical", (text) => {
    expect(isDiagnosticText(text)).toBe(true);
  });

  it.each([
    "Not connected",
    "Request timed out",
    "The host's terminal list didn't load.",
    "Close this window and try again.",
    "Check the read/write permissions and/or try again.",
    "Every harness on this host is turned off.",
    "See https://example.com/help for setup.",
    "",
  ])("leaves %j as prose", (text) => {
    expect(isDiagnosticText(text)).toBe(false);
  });

  it("rewrites legacy daemon speech unavailability errors without leaking daemon terminology", () => {
    expect(errorText(new Error("Local speech models are unavailable on this daemon"))).toBe(
      "Local speech models are unavailable.",
    );
    expect(errorText(new Error("Speech is unavailable on this daemon"))).toBe(
      "Speech is unavailable.",
    );
  });
});
