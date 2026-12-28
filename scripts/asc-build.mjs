import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ASC_HOST = "https://api.appstoreconnect.apple.com";
const TRANSIENT_HTTP = new Set([429, 500, 502, 503, 504]);

export class HttpError extends Error {
  constructor(status) {
    super(`App Store Connect answered HTTP ${status}`);
    this.name = "HttpError";
    this.status = status;
  }
}

export class AscNetworkError extends Error {
  constructor(cause) {
    const detail = cause instanceof Error ? cause.name : "Error";
    super(`App Store Connect request failed: ${detail}`, { cause });
    this.name = "AscNetworkError";
  }
}

function b64url(data) {
  return Buffer.from(data).toString("base64url");
}

export function makeToken(keyPath, keyId, issuer, now) {
  const issued = Math.floor(now === undefined ? Date.now() / 1000 : now);
  const header = { alg: "ES256", kid: keyId, typ: "JWT" };
  const payload = { iss: issuer, iat: issued, exp: issued + 600, aud: "appstoreconnect-v1" };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = readFileSync(keyPath, "utf8");
  const signature = sign("sha256", Buffer.from(signingInput), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  if (signature.length !== 64) {
    throw new Error("expected a 64-byte ES256 signature");
  }
  return `${signingInput}.${signature.toString("base64url")}`;
}

async function apiRequest(token, method, apiPath, options = {}) {
  const { query, body } = options;
  const url = new URL(apiPath, ASC_HOST);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
  }
  const headers = { Authorization: `Bearer ${token}` };
  let serialized;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    serialized = JSON.stringify(body);
  }
  let text;
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: serialized,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new HttpError(response.status);
    text = await response.text();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new AscNetworkError(error);
  }
  return text ? JSON.parse(text) : null;
}

export function nextBuildNumber(response) {
  const data = response?.data;
  if (!Array.isArray(data)) throw new Error("missing build list from App Store Connect");
  if (!data.length) return 1;
  const version = String(data[0]?.attributes?.version ?? "");
  const latest = Number(version);
  if (!/^\d+$/.test(version) || latest < 1 || !Number.isSafeInteger(latest + 1)) {
    throw new Error(`latest build number is not a positive integer: ${version}`);
  }
  return latest + 1;
}

function fetchLatest(token, appId) {
  return apiRequest(token, "GET", "/v1/builds", {
    query: { "filter[app]": appId, sort: "-version", limit: "1" },
  });
}

export async function findAppId(request, bundleId) {
  const response = await request("GET", "/v1/apps", {
    query: { "filter[bundleId]": bundleId, "fields[apps]": "bundleId" },
  });
  const data = response?.data ?? [];
  if (!data.length) {
    throw new Error(`no App Store Connect app matches bundle ID: ${bundleId}`);
  }
  return data[0].id;
}

export async function findExternalGroupId(request, appId, groupName) {
  const response = await request("GET", `/v1/apps/${appId}/betaGroups`, {
    query: { limit: "200" },
  });
  for (const group of response?.data ?? []) {
    const attrs = group?.attributes ?? {};
    if (attrs.name === groupName && !attrs.isInternalGroup) {
      return group.id;
    }
  }
  throw new Error(`no external TestFlight group named: ${groupName}`);
}

async function findBuild(request, appId, version, buildNumber) {
  const response = await request("GET", "/v1/builds", {
    query: {
      "filter[app]": appId,
      "filter[preReleaseVersion.version]": version,
      "filter[version]": buildNumber,
      "filter[processingState]": "PROCESSING,FAILED,INVALID,VALID",
      limit: "1",
    },
  });
  const data = response?.data ?? [];
  return data[0] ?? null;
}

async function findBuildUpload(request, appId, version, buildNumber) {
  const response = await request("GET", `/v1/apps/${appId}/buildUploads`, {
    query: { limit: "20" },
  });
  for (const upload of response?.data ?? []) {
    const attrs = upload?.attributes ?? {};
    if (attrs.cfBundleShortVersionString === version && attrs.cfBundleVersion === buildNumber) {
      return upload;
    }
  }
  return null;
}

export async function waitForValidBuild(getRequest, appId, version, buildNumber, options = {}) {
  const {
    timeoutSec = 3000,
    intervalSec = 60,
    now = () => performance.now() / 1000,
    sleep = (sec) => new Promise((resolve) => setTimeout(resolve, sec * 1000)),
  } = options;
  const deadline = now() + timeoutSec;
  while (true) {
    try {
      const request = getRequest();
      const build = await findBuild(request, appId, version, buildNumber);
      if (build !== null) {
        const state = build?.attributes?.processingState ?? "";
        if (state === "VALID") return build.id;
        if (state === "FAILED" || state === "INVALID") {
          throw new Error(`build ${version} (${buildNumber}) ended in ${state}`);
        }
      } else {
        const upload = await findBuildUpload(request, appId, version, buildNumber);
        const uploadState = upload?.attributes?.state?.state ?? "";
        if (uploadState === "FAILED") {
          throw new Error(`build upload ${version} (${buildNumber}) failed in App Store Connect`);
        }
      }
    } catch (error) {
      if (error instanceof HttpError) {
        if (!TRANSIENT_HTTP.has(error.status)) throw error;
      } else if (!(error instanceof AscNetworkError)) {
        throw error;
      }
    }
    const remaining = deadline - now();
    if (remaining <= 0) {
      throw new Error(`timed out waiting for build ${version} (${buildNumber}) to become VALID`);
    }
    await sleep(Math.min(intervalSec, remaining));
  }
}

export async function distributeBuild(request, buildId, groupId) {
  await request("POST", `/v1/betaGroups/${groupId}/relationships/builds`, {
    body: { data: [{ type: "builds", id: buildId }] },
  });
  try {
    await request("POST", "/v1/betaAppReviewSubmissions", {
      body: {
        data: {
          type: "betaAppReviewSubmissions",
          relationships: { build: { data: { type: "builds", id: buildId } } },
        },
      },
    });
    return "submitted";
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      return "already-submitted";
    }
    throw error;
  }
}

function makeRequester(keyPath, keyId, issuer) {
  const token = makeToken(keyPath, keyId, issuer);
  return (method, apiPath, options) => apiRequest(token, method, apiPath, options);
}

function parseIntArg(raw, label) {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${label} must be a non-negative integer, got ${raw}`);
  }
  return Number.parseInt(raw, 10);
}

async function runDistribute(argv, io) {
  if (argv.length < 7 || argv.length > 9) {
    io.err(
      "usage: asc-build.mjs distribute KEY_PATH KEY_ID ISSUER BUNDLE_ID VERSION BUILD_NUMBER GROUP_NAME [TIMEOUT_SEC] [INTERVAL_SEC]",
    );
    return 2;
  }
  const [keyPath, keyId, issuer, bundleId, version, buildNumber, groupName] = argv;
  const timeoutSec = argv.length >= 8 ? parseIntArg(argv[7], "TIMEOUT_SEC") : 3000;
  const intervalSec = argv.length === 9 ? parseIntArg(argv[8], "INTERVAL_SEC") : 60;
  const getRequest = () => makeRequester(keyPath, keyId, issuer);
  const request = getRequest();
  const appId = await findAppId(request, bundleId);
  const groupId = await findExternalGroupId(request, appId, groupName);
  const buildId = await waitForValidBuild(getRequest, appId, version, buildNumber, {
    timeoutSec,
    intervalSec,
  });
  const outcome = await distributeBuild(getRequest(), buildId, groupId);
  io.out(`${buildId} ${outcome}`);
  return 0;
}

export async function main(
  argv,
  io = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  },
) {
  if (!argv.length) {
    io.err("usage: asc-build.mjs <next-build|distribute> ...");
    return 2;
  }
  try {
    if (argv[0] === "next-build") {
      if (argv.length !== 5) {
        io.err("usage: asc-build.mjs next-build KEY_PATH KEY_ID ISSUER APP_ID");
        return 2;
      }
      const [, keyPath, keyId, issuer, appId] = argv;
      const token = makeToken(keyPath, keyId, issuer);
      io.out(String(nextBuildNumber(await fetchLatest(token, appId))));
      return 0;
    }
    if (argv[0] === "distribute") {
      return await runDistribute(argv.slice(1), io);
    }
    io.err("usage: asc-build.mjs <next-build|distribute> ...");
    return 2;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
