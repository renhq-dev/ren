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
  createRouteDispatcher,
  hasStrictOrigin,
  isLocalRequest,
  loopbackOnlyAction,
  sameOriginRead,
  sendJson,
  sendText,
  strictJsonMutation,
  type EdgeRoute,
  type HttpMiddleware,
} from "./httpUtils.ts";
import {
  canonicalDir,
  createLocalMediaRoutes,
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
  routes: readonly EdgeRoute[];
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

  const sendRemoteAccessFailure = (res: http.ServerResponse, err: unknown): void => {
    if (err instanceof CliError) sendJson(res, 502, { error: err.message });
    else sendText(res, 500, "Internal error");
  };

  const routes: readonly EdgeRoute[] = [
    sameOriginRead({
      path: REMOTE_ACCESS_URL,
      method: "GET",
      handle: async ({ req, res }) => {
        const port = req.socket.localPort;
        if (!port) {
          sendText(res, 400, "Bad request");
          return;
        }
        try {
          sendJson(res, 200, await remoteAccess.status(port, isLocalRequest(req)));
        } catch (err) {
          sendRemoteAccessFailure(res, err);
        }
      },
    }),
    strictJsonMutation({
      path: REMOTE_ACCESS_URL,
      method: "POST",
      origin: "strict",
      locality: "loopback",
      maxBytes: MAX_REMOTE_ACCESS_BODY_BYTES,
      parse: parseRemoteAccessAction,
      invalidMessage: "Invalid remote access request",
      handle: async ({ req, res, body }) => {
        const port = req.socket.localPort;
        if (!port) {
          sendText(res, 400, "Bad request");
          return;
        }
        try {
          sendJson(res, 200, await remoteAccess.act(body, port));
        } catch (err) {
          sendRemoteAccessFailure(res, err);
        }
      },
    }),
    loopbackOnlyAction({
      path: LOCAL_RESTART_URL,
      method: "POST",
      handle: ({ res }) => {
        if (
          options.serverMode !== "service" ||
          (options.platform ?? process.platform) !== "darwin"
        ) {
          sendJson(res, 501, {
            error: "Local background service restart isn't available on this host.",
          });
          return;
        }
        res.once("finish", () => {
          void Promise.resolve(restartService()).catch(() => {});
        });
        sendJson(res, 202, { ok: true, mode: "service" });
      },
    }),
    sameOriginRead({
      path: "/api/bundle-manifest",
      method: "GET",
      handle: async ({ res }) => {
        const manifest = await readBundleManifest();
        if (manifest) sendJson(res, 200, manifest);
        else sendText(res, 404, "Not found");
      },
    }),
    sameOriginRead({
      path: RELEASE_CHECK_URL,
      method: "GET",
      handle: async ({ res, url }) => {
        sendJson(res, 200, await checkRelease(url.searchParams.get("force") === "1"));
      },
    }),
    sameOriginRead({
      path: "/api/daemon",
      method: "GET",
      handle: ({ res }) => {
        sendJson(res, 200, {
          address: daemonAddress,
          ...(options.serverMode && { serverMode: options.serverMode }),
        });
      },
    }),
    sameOriginRead({
      path: "/api/voice-config",
      method: "GET",
      handle: async ({ res }) => {
        try {
          sendJson(res, 200, await voice.view());
        } catch {
          sendText(res, 500, "Internal error");
        }
      },
    }),
    strictJsonMutation({
      path: "/api/voice-config",
      method: "PUT",
      origin: "strict",
      locality: "any",
      maxBytes: MAX_VOICE_CONFIG_BODY_BYTES,
      parse: parseVoiceConfigUpdate,
      invalidMessage: "Invalid voice settings",
      handle: async ({ res, body }) => {
        try {
          sendJson(res, 200, await voice.update(body));
        } catch {
          sendJson(res, 500, { error: "Couldn't save voice settings." });
        }
      },
    }),
    strictJsonMutation({
      path: "/api/voice-config/test",
      method: "POST",
      origin: "strict",
      locality: "any",
      maxBytes: MAX_VOICE_CONFIG_BODY_BYTES,
      parse: parseVoiceTestRequest,
      invalidMessage: "Invalid test request",
      handle: async ({ res, body }) => {
        const signal = abortOnClose(res);
        try {
          const result = await voice.test(body, signal);
          if (!res.writableEnded && !res.destroyed) sendJson(res, 200, result);
        } catch {
          if (!res.writableEnded && !res.destroyed) {
            sendJson(res, 500, { ok: false, error: "Couldn't run the test" });
          }
        }
      },
    }),
    ...createLocalMediaRoutes(mediaCtx),
  ];

  const middleware = createRouteDispatcher(routes);

  return {
    middleware,
    routes,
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
