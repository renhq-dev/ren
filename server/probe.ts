import http from "node:http";
import https from "node:https";
import path from "node:path";
import { asRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";
import {
  BUNDLE_MANIFEST_FILE,
  parseBundleManifest,
  type BundleManifest,
} from "../src/lib/platform/bundleManifest.ts";
import { EDGE_ROUTES } from "../src/lib/platform/edgeContract.ts";
import { field, parseJson, readJsonFileSync } from "./json.ts";

interface ProbeResult {
  status: number;
  contentType: string;
  body: string;
}

function isBadPortError(err: unknown): boolean {
  return err instanceof Error && err.cause instanceof Error && err.cause.message === "bad port";
}

function httpProbe(url: string, accept: string, readBody: boolean): Promise<ProbeResult | null> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      resolve(null);
      return;
    }
    const transport =
      parsed.protocol === "https:" ? https : parsed.protocol === "http:" ? http : null;
    if (!transport) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (result: ProbeResult | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = transport.request(
      parsed,
      { method: "GET", headers: { Accept: accept }, signal: AbortSignal.timeout(2000) },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = res.headers["content-type"] ?? "";
        if (!readBody) {
          res.resume();
          finish({ status, contentType, body: "" });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          finish({ status, contentType, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", () => finish(null));
      },
    );
    req.on("error", () => finish(null));
    req.end();
  });
}

export async function probe(
  url: string,
  accept: string,
  options: { readBody?: boolean; fetcher?: typeof fetch | undefined } = {},
): Promise<ProbeResult | null> {
  const fetcher = options.fetcher ?? fetch;
  const readBody = options.readBody ?? true;
  try {
    const res = await fetcher(url, {
      headers: { Accept: accept },
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    const contentType = res.headers.get("content-type") ?? "";
    if (!readBody) {
      await res.body?.cancel();
      return { status: res.status, contentType, body: "" };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return { status: res.status, contentType, body: await res.text() };
  } catch (err) {
    if (options.fetcher === undefined && isBadPortError(err)) {
      return httpProbe(url, accept, readBody);
    }
    return null;
  }
}

export function installedBundle(root: string) {
  return parseBundleManifest(readJsonFileSync(path.join(root, "dist", BUNDLE_MANIFEST_FILE)));
}

export function bundleId(dir: string): string {
  return field(readJsonFileSync(path.join(dir, BUNDLE_MANIFEST_FILE)), "bundleId");
}

export function probeBundle(server: string, fetcher?: typeof fetch) {
  return probe(server + EDGE_ROUTES.bundleManifest.path, "application/json", { fetcher });
}

export function matchesBundle(data: unknown, expected: string | BundleManifest): boolean {
  if (typeof expected === "string") return asRecord(data)?.bundleId === expected;
  const bundle = parseBundleManifest(data);
  return bundle?.bundleId === expected.bundleId && bundle.appVersion === expected.appVersion;
}

export async function serverUp(server: string, fetcher?: typeof fetch): Promise<boolean> {
  const daemon = await probe(`${server}${EDGE_ROUTES.daemon.path}`, "application/json", {
    fetcher,
  });
  if (daemon === null) return false;
  const address = asRecord(parseJson(daemon.body))?.address;
  if (typeof address !== "string" || address.length === 0) return false;
  const page = await probe(`${server}/`, "text/html", { readBody: false, fetcher });
  return (
    page !== null &&
    page.status >= 200 &&
    page.status < 300 &&
    /^text\/html/i.test(page.contentType)
  );
}
