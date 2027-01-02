import fsp from "node:fs/promises";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ServerMode } from "../src/lib/platform/devServer.ts";
import {
  BUNDLE_MANIFEST_FILE,
  parseBundleManifest,
  type BundleManifest,
} from "../src/lib/platform/bundleManifest.ts";
import {
  MAX_DICTATION_CONFIG_BODY_BYTES,
  parseDictationConfigUpdate,
  parseDictationTestRequest,
} from "../src/lib/dictation/dictationConfig.ts";
import { EDGE_ROUTES } from "../src/lib/platform/edgeContract.ts";
import { parseRemoteAccessAction } from "../src/lib/platform/remoteAccess.ts";
import {
  DEFAULT_DAEMON_URL,
  formatDaemonAddress,
  isAllowedHost,
  abortOnClose,
  createRouteDispatcher,
  hasStrictOrigin,
  isLocalRequest,
  loopbackOnlyAction,
  loopbackOnlyRead,
  rejectUpgrade,
  sameOriginRead,
  sendJson,
  sendText,
  strictJsonMutation,
  type EdgeRoute,
  type HttpMiddleware,
} from "./httpUtils.ts";
import { parseHostUpdateRequest, type HostUpdate } from "./hostUpdate.ts";
import { createLocalMediaRoutes, macOpener, type LocalOpener } from "./localMediaRoutes.ts";
import { canonicalPath, CliError, isPackageInstall, resolveStateDir } from "./layout.ts";
import { createReleaseChecker, isReleaseCheckDisabled } from "./releaseCheck.ts";
import { createRemoteAccess } from "./remoteAccess.ts";
import { readJsonFile } from "./json.ts";
import { spawnDetachedServiceRestart } from "./launchd.ts";
import {
  createVoiceLive,
  isVoiceLivePath,
  type ConnectUpstream,
  type VoiceLiveLogEvent,
} from "./voiceLive.ts";
import { createVoiceService } from "./voiceService.ts";

const MAX_REMOTE_ACCESS_BODY_BYTES = 1024;

export interface LocalRoutesOptions {
  appDir?: string;
  bundleManifest?: BundleManifest;
  stateDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  voiceFetch?: typeof fetch;
  releaseFetch?: typeof fetch;
  releaseCheckEnabled?: boolean;
  managed?: boolean;
  voiceLiveConnect?: ConnectUpstream;
  voiceLiveLog?: (event: VoiceLiveLogEvent) => void;
  voiceLivePingIntervalMs?: number;
  allowedImageRoots?: readonly string[];
  openLocal?: LocalOpener | null;
  daemonUrl?: string;
  serverMode?: ServerMode;
  platform?: NodeJS.Platform;
  hostUpdate?: HostUpdate;
  restartService?: () => void | Promise<void>;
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
  const homeDir = canonicalPath(os.homedir());
  const stateDir = canonicalPath(options.stateDir ?? resolveStateDir(env, os.homedir()));
  const daemonAddress = formatDaemonAddress(options.daemonUrl ?? DEFAULT_DAEMON_URL);
  const appDir = options.appDir ?? path.join(stateDir, "app");
  const allowedImageRoots = (
    options.allowedImageRoots ?? [homeDir, canonicalPath("/tmp"), canonicalPath("/var/folders")]
  ).map(canonicalPath);
  const visualsRoot = canonicalPath(path.join(stateDir, "visuals"));
  const mediaCtx = {
    allowedImageRoots,
    mediaRoots: [
      ...allowedImageRoots,
      visualsRoot,
      path.join(stateDir, "swarms"),
      canonicalPath(path.join(stateDir, "daemon", "uploads")),
      canonicalPath(path.join(stateDir, "daemon", "paseo-attachments")),
    ],
    visualsRoot,
    openLocal:
      options.openLocal !== undefined
        ? options.openLocal
        : process.platform === "darwin"
          ? macOpener
          : null,
  };

  const readBundleManifest = async (): Promise<BundleManifest | null> =>
    options.bundleManifest ??
    parseBundleManifest(await readJsonFile(path.join(appDir, BUNDLE_MANIFEST_FILE)));

  const voice = createVoiceService({
    file: path.join(stateDir, "voice.json"),
    env,
    ...(options.voiceFetch !== undefined ? { fetch: options.voiceFetch } : {}),
  });
  const voiceLive = createVoiceLive({
    read: voice.read,
    env,
    ...(options.voiceLiveConnect !== undefined ? { connect: options.voiceLiveConnect } : {}),
    ...(options.voiceLiveLog !== undefined ? { onLog: options.voiceLiveLog } : {}),
    ...(options.voiceLivePingIntervalMs !== undefined
      ? { pingIntervalMs: options.voiceLivePingIntervalMs }
      : {}),
    onOutcome: voice.noteOutcome,
  });

  const releaseCheckEnabled =
    options.serverMode !== "dev" &&
    (options.releaseCheckEnabled ??
      (options.managed || isPackageInstall(fileURLToPath(import.meta.url))));

  const checkRelease =
    options.hostUpdate?.release ??
    createReleaseChecker({
      cacheFile: path.join(stateDir, "release-check.json"),
      managed: options.managed === true,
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
    if (err instanceof CliError) {
      sendJson(res, 502, { error: err.message, code: "edge.remote_access_failed" });
    } else throw err;
  };

  const updates = options.serverMode === "service" ? options.hostUpdate : undefined;
  const matchesHost = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const id = req.headers["x-ren-host-id"];
    if (id === undefined) return true;
    const local = await fsp.readFile(path.join(stateDir, "daemon", "server-id"), "utf8");
    if (id === local.trim()) return true;
    sendJson(res, 409, { error: "Host identity changed.", code: "edge.invalid_request" });
    return false;
  };
  const routes: readonly EdgeRoute[] = [
    loopbackOnlyRead({
      path: EDGE_ROUTES.hostUpdateStatus.path,
      handle: async ({ req, res }) => {
        if (!(await matchesHost(req, res))) return;
        const release = req.headers["x-ren-host-id"] ? await checkRelease(false) : null;
        const state = updates
          ? await updates.status()
          : { canSelfUpdate: false, work: null, pending: null };
        sendJson(res, 200, release ? { ...state, latestVersion: release.latestVersion } : state);
      },
    }),
    strictJsonMutation({
      path: EDGE_ROUTES.hostUpdateAction.path,
      method: EDGE_ROUTES.hostUpdateAction.method,
      origin: "strict",
      locality: "loopback",
      maxBytes: 1024,
      parse: parseHostUpdateRequest,
      invalidMessage: "Invalid host update request",
      invalidCode: "edge.invalid_request",
      handle: async ({ req, res, body }) => {
        if (!(await matchesHost(req, res))) return;
        if (!updates) {
          sendJson(res, 501, {
            error: "Host updates are unavailable.",
            code: "edge.invalid_request",
          });
          return;
        }
        try {
          const result = await updates.act(body);
          sendJson(res, body.action === "apply-now" && !result.pending ? 200 : 202, result);
        } catch (error) {
          if (!(error instanceof CliError)) throw error;
          sendJson(res, 409, { error: error.message, code: "edge.invalid_request" });
        }
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.remoteAccessStatus.path,
      handle: async ({ req, res }) => {
        const port = req.socket.localPort;
        if (!port) {
          sendText(res, 400, "Bad request", "edge.bad_request");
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
      path: EDGE_ROUTES.remoteAccessAction.path,
      method: EDGE_ROUTES.remoteAccessAction.method,
      origin: "strict",
      locality: "loopback",
      maxBytes: MAX_REMOTE_ACCESS_BODY_BYTES,
      parse: parseRemoteAccessAction,
      invalidMessage: "Invalid remote access request",
      invalidCode: "edge.remote_access_invalid",
      handle: async ({ req, res, body }) => {
        const port = req.socket.localPort;
        if (!port) {
          sendText(res, 400, "Bad request", "edge.bad_request");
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
      path: EDGE_ROUTES.localRestart.path,
      method: EDGE_ROUTES.localRestart.method,
      handle: ({ res }) => {
        if (
          options.serverMode !== "service" ||
          (options.platform ?? process.platform) !== "darwin" ||
          options.managed
        ) {
          sendJson(res, 501, {
            error: "Local background service restart isn't available on this host.",
            code: "edge.restart_unavailable",
          });
          return;
        }
        res.once("finish", () => {
          void Promise.resolve()
            .then(() => restartService())
            .catch(() => {});
        });
        sendJson(res, 202, { ok: true, mode: "service" });
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.bundleManifest.path,
      handle: async ({ res }) => {
        const manifest = await readBundleManifest();
        if (manifest) sendJson(res, 200, manifest);
        else sendText(res, 404, "Not found", "edge.not_found");
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.releaseCheck.path,
      handle: async ({ res, url }) => {
        sendJson(res, 200, await checkRelease(url.searchParams.get("force") === "1"));
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.daemon.path,
      handle: ({ res }) => {
        sendJson(res, 200, {
          address: daemonAddress,
          ...(options.serverMode && { serverMode: options.serverMode }),
        });
      },
    }),
    sameOriginRead({
      path: EDGE_ROUTES.voiceConfigGet.path,
      handle: async ({ res }) => {
        sendJson(res, 200, await voice.view());
      },
    }),
    strictJsonMutation({
      path: EDGE_ROUTES.voiceConfigPut.path,
      method: EDGE_ROUTES.voiceConfigPut.method,
      origin: "strict",
      locality: "any",
      maxBytes: MAX_DICTATION_CONFIG_BODY_BYTES,
      parse: parseDictationConfigUpdate,
      invalidMessage: "Invalid voice settings",
      invalidCode: "edge.voice_config_invalid",
      handle: async ({ res, body }) => {
        try {
          sendJson(res, 200, await voice.update(body));
        } catch {
          sendJson(res, 500, {
            error: "Couldn't save voice settings.",
            code: "edge.voice_config_save_failed",
          });
        }
      },
    }),
    strictJsonMutation({
      path: EDGE_ROUTES.voiceConfigTest.path,
      method: EDGE_ROUTES.voiceConfigTest.method,
      origin: "strict",
      locality: "any",
      maxBytes: MAX_DICTATION_CONFIG_BODY_BYTES,
      parse: parseDictationTestRequest,
      invalidMessage: "Invalid test request",
      invalidCode: "edge.voice_test_invalid",
      handle: async ({ res, body }) => {
        const signal = abortOnClose(res);
        try {
          const result = await voice.test(body, signal);
          if (!res.writableEnded && !res.destroyed) sendJson(res, 200, result);
        } catch {
          if (!res.writableEnded && !res.destroyed) {
            sendJson(res, 500, {
              ok: false,
              error: "Couldn't run the test",
              code: "edge.voice_test_failed",
            });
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
