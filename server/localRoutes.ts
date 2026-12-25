import fsp from "node:fs/promises";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_DAEMON_URL,
  formatDaemonAddress,
  isAllowedHost,
  resolveStateDir,
  type ServerMode,
} from "../src/lib/platform/devServer.ts";
import {
  BUNDLE_MANIFEST_FILE,
  parseBundleManifest,
  type BundleManifest,
} from "../src/lib/platform/bundleManifest.ts";
import {
  MAX_VOICE_CONFIG_BODY_BYTES,
  parseVoiceConfigUpdate,
  parseVoiceTestRequest,
} from "../src/lib/voice/voiceConfig.ts";
import { RELEASE_CHECK_URL } from "../src/lib/platform/releaseCheck.ts";
import { parseRemoteAccessAction, REMOTE_ACCESS_URL } from "../src/lib/platform/remoteAccess.ts";
import {
  abortOnClose,
  hasAllowedOrigin,
  hasStrictOrigin,
  isJsonContentType,
  isLocalRequest,
  readJsonBody,
  sendBodyError,
  sendJson,
  sendText,
  type HttpMiddleware,
} from "./httpUtils.ts";
import {
  canonicalDir,
  handleLocalMediaRoute,
  macOpener,
  type LocalOpener,
} from "./localMediaRoutes.ts";
import { CliError, isPackageInstall } from "./layout.ts";
import { createReleaseChecker, isReleaseCheckDisabled } from "./releaseCheck.ts";
import { createRemoteAccess } from "./remoteAccess.ts";
import { spawnDetachedServiceRestart } from "./service.ts";
import { createVoiceLive, isVoiceLivePath, type ConnectUpstream } from "./voiceLive.ts";
import { createVoiceService } from "./voiceService.ts";
import { rejectUpgrade } from "./webSocket.ts";

const LOCAL_RESTART_URL = "/api/restart";
const MAX_REMOTE_ACCESS_BODY_BYTES = 1024;

export interface LocalRoutesOptions {
  appDir?: string;
  bundleManifest?: BundleManifest;
  stateDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  voiceFetch?: typeof fetch;
  releaseFetch?: typeof fetch;
  releaseCheckEnabled?: boolean;
  voiceLiveConnect?: ConnectUpstream;
  allowedImageRoots?: readonly string[];
  openLocal?: LocalOpener | null;
  daemonUrl?: string;
  serverMode?: ServerMode;
  platform?: NodeJS.Platform;
  restartService?: () => void | Promise<void>;
}

async function readJsonFile<T>(file: string, parse: (raw: unknown) => T, fallback: T): Promise<T> {
  try {
    return parse(JSON.parse(await fsp.readFile(file, "utf8")));
  } catch {
    return fallback;
  }
}

export function createLocalRoutes(options: LocalRoutesOptions = {}): {
  middleware: HttpMiddleware;
  close: () => void;
  upgrade: (
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    allowedHosts: readonly string[],
  ) => boolean;
} {
  const env = options.env ?? process.env;
  const homeDir = canonicalDir(os.homedir());
  const stateDir = canonicalDir(options.stateDir ?? resolveStateDir(env, os.homedir()));
  const daemonAddress = formatDaemonAddress(options.daemonUrl ?? DEFAULT_DAEMON_URL);
  const appDir = options.appDir ?? path.join(stateDir, "app");
  const allowedImageRoots = (
    options.allowedImageRoots ?? [homeDir, canonicalDir("/tmp"), canonicalDir("/var/folders")]
  ).map(canonicalDir);
  const mediaCtx = {
    allowedImageRoots,
    mediaRoots: [...allowedImageRoots, canonicalDir(path.join(stateDir, "daemon", "uploads"))],
    visualsRoot: path.join(stateDir, "visuals"),
    openLocal:
      options.openLocal !== undefined
        ? options.openLocal
        : process.platform === "darwin"
          ? macOpener
          : null,
  };

  const readBundleManifest = async (): Promise<BundleManifest | null> =>
    options.bundleManifest ??
    readJsonFile(path.join(appDir, BUNDLE_MANIFEST_FILE), parseBundleManifest, null);

  const voice = createVoiceService({
    file: path.join(stateDir, "voice.json"),
    env,
    ...(options.voiceFetch !== undefined ? { fetch: options.voiceFetch } : {}),
  });
  const voiceLive = createVoiceLive({
    read: voice.read,
    env,
    ...(options.voiceLiveConnect !== undefined ? { connect: options.voiceLiveConnect } : {}),
    onOutcome: voice.noteOutcome,
  });

  const releaseCheckEnabled =
    options.serverMode !== "dev" &&
    (options.releaseCheckEnabled ?? isPackageInstall(fileURLToPath(import.meta.url)));

  const checkRelease = createReleaseChecker({
    cacheFile: path.join(stateDir, "release-check.json"),
    disabled: !releaseCheckEnabled || isReleaseCheckDisabled(env),
    ...(options.releaseFetch !== undefined ? { fetch: options.releaseFetch } : {}),
  });

  const remoteAccess = createRemoteAccess({
    env,
    serverMode: options.serverMode ?? null,
    ...(options.platform !== undefined ? { platform: options.platform } : {}),
  });

  const restartService =
    options.restartService ??
    (() =>
      spawnDetachedServiceRestart({
        env,
        uid: process.getuid?.() ?? 0,
        execPath: process.execPath,
      }));

  const remoteAccessRoute = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const port = req.socket.localPort;
    if (!port) {
      sendText(res, 400, "Bad request");
      return;
    }
    const sendFailure = (err: unknown) =>
      err instanceof CliError
        ? sendJson(res, 502, { error: err.message })
        : sendText(res, 500, "Internal error");
    if (req.method === "GET") {
      if (!hasAllowedOrigin(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      void remoteAccess
        .status(port, isLocalRequest(req))
        .then((status) => sendJson(res, 200, status), sendFailure);
      return;
    }
    if (req.method !== "POST") {
      sendText(res, 405, "Method not allowed");
      return;
    }
    if (!hasStrictOrigin(req) || !isLocalRequest(req)) {
      sendText(res, 403, "Forbidden");
      return;
    }
    if (!isJsonContentType(req.headers["content-type"])) {
      sendText(res, 415, "Expected application/json");
      return;
    }
    void (async () => {
      let body: unknown;
      try {
        body = await readJsonBody(req, MAX_REMOTE_ACCESS_BODY_BYTES);
      } catch (err) {
        sendBodyError(res, err, "Invalid remote access request");
        return;
      }
      const action = parseRemoteAccessAction(body);
      if (!action) {
        sendJson(res, 400, { error: "Invalid remote access request" });
        return;
      }
      try {
        sendJson(res, 200, await remoteAccess.act(action, port));
      } catch (err) {
        sendFailure(err);
      }
    })();
  };

  const routeRequest: HttpMiddleware = (req, res, next) => {
    let url: URL;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      sendText(res, 400, "Bad request");
      return;
    }

    if (url.pathname === REMOTE_ACCESS_URL) {
      remoteAccessRoute(req, res);
      return;
    }

    if (url.pathname === LOCAL_RESTART_URL) {
      if (req.method !== "POST") {
        sendText(res, 405, "Method not allowed");
        return;
      }
      if (!hasStrictOrigin(req) || !isLocalRequest(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      if (options.serverMode !== "service" || (options.platform ?? process.platform) !== "darwin") {
        sendJson(res, 501, {
          error: "Local background service restart isn't available on this host.",
        });
        return;
      }
      res.once("finish", () => {
        void Promise.resolve(restartService()).catch(() => {});
      });
      sendJson(res, 202, { ok: true, mode: "service" });
      return;
    }

    if (url.pathname === "/api/bundle-manifest") {
      if (!hasAllowedOrigin(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      if (req.method !== "GET") {
        sendText(res, 405, "Method not allowed");
        return;
      }
      void readBundleManifest().then((manifest) =>
        manifest ? sendJson(res, 200, manifest) : sendText(res, 404, "Not found"),
      );
      return;
    }

    if (url.pathname === RELEASE_CHECK_URL) {
      if (!hasAllowedOrigin(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      if (req.method !== "GET") {
        sendText(res, 405, "Method not allowed");
        return;
      }
      void checkRelease(url.searchParams.get("force") === "1").then((release) =>
        sendJson(res, 200, release),
      );
      return;
    }

    if (url.pathname === "/api/daemon") {
      if (!hasAllowedOrigin(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      if (req.method !== "GET") {
        sendText(res, 405, "Method not allowed");
        return;
      }
      sendJson(res, 200, {
        address: daemonAddress,
        ...(options.serverMode && { serverMode: options.serverMode }),
      });
      return;
    }

    if (url.pathname === "/api/voice-config") {
      if (req.method === "GET") {
        if (!hasAllowedOrigin(req)) {
          sendText(res, 403, "Forbidden");
          return;
        }
        void voice
          .view()
          .then((view) => sendJson(res, 200, view))
          .catch(() => sendText(res, 500, "Internal error"));
        return;
      }
      if (req.method !== "PUT") {
        sendText(res, 405, "Method not allowed");
        return;
      }
      if (!hasStrictOrigin(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      if (!isJsonContentType(req.headers["content-type"])) {
        sendText(res, 415, "Expected application/json");
        return;
      }
      void (async () => {
        let body: unknown;
        try {
          body = await readJsonBody(req, MAX_VOICE_CONFIG_BODY_BYTES);
        } catch (err) {
          sendBodyError(res, err, "Invalid voice settings");
          return;
        }
        const update = parseVoiceConfigUpdate(body);
        if (!update) {
          sendJson(res, 400, { error: "Invalid voice settings" });
          return;
        }
        try {
          sendJson(res, 200, await voice.update(update));
        } catch {
          sendJson(res, 500, { error: "Couldn't save voice settings." });
        }
      })();
      return;
    }

    if (url.pathname === "/api/voice-config/test") {
      if (req.method !== "POST") {
        sendText(res, 405, "Method not allowed");
        return;
      }
      if (!hasStrictOrigin(req)) {
        sendText(res, 403, "Forbidden");
        return;
      }
      if (!isJsonContentType(req.headers["content-type"])) {
        sendText(res, 415, "Expected application/json");
        return;
      }
      const signal = abortOnClose(res);
      void (async () => {
        let body: unknown;
        try {
          body = await readJsonBody(req, MAX_VOICE_CONFIG_BODY_BYTES);
        } catch (err) {
          sendBodyError(res, err, "Invalid test request");
          return;
        }
        const request = parseVoiceTestRequest(body);
        if (!request) {
          sendJson(res, 400, { error: "Invalid test request" });
          return;
        }
        try {
          const result = await voice.test(request, signal);
          if (!res.writableEnded && !res.destroyed) sendJson(res, 200, result);
        } catch {
          sendJson(res, 500, { ok: false, error: "Couldn't run the test" });
        }
      })();
      return;
    }

    if (handleLocalMediaRoute(url, req, res, mediaCtx)) return;

    next();
  };

  return {
    middleware: routeRequest,
    close: voiceLive.close,
    upgrade: (req, socket, head, allowedHosts) => {
      if (!isVoiceLivePath(req.url)) return false;
      if (!isAllowedHost(req.headers.host, allowedHosts) || !hasStrictOrigin(req)) {
        rejectUpgrade(socket, 403, "Forbidden");
        return true;
      }
      voiceLive.accept(req, socket, head);
      return true;
    },
  };
}
