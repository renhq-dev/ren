import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { ORIENT_IMAGE_SOURCE } from "./exif-orientation.js";

const JPEG_QUALITIES = [80, 70, 55, 40];
const SCALE_STEP = 0.75;
const MIN_DIMENSION = 320;
const IDLE_TIMEOUT_MS = 5_000;

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const photon = require(workerData.photonPath);
${ORIENT_IMAGE_SOURCE}
function base64Length(byteLength) {
  return Math.ceil(byteLength / 3) * 4;
}
function encodeWithinBudget(image, maxBytes) {
  const png = image.get_bytes();
  if (base64Length(png.byteLength) <= maxBytes) {
    return { fits: true, encoded: { bytes: png, mimeType: "image/png" } };
  }
  let jpeg;
  for (const quality of ${JSON.stringify(JPEG_QUALITIES)}) {
    jpeg = image.get_bytes_jpeg(quality);
    if (base64Length(jpeg.byteLength) <= maxBytes) {
      return { fits: true, encoded: { bytes: jpeg, mimeType: "image/jpeg" } };
    }
  }
  return { fits: false, smallest: { bytes: jpeg, mimeType: "image/jpeg" } };
}
function fitWithin(width, height, max) {
  if (width <= max && height <= max) {
    return [width, height];
  }
  const scale = max / Math.max(width, height);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}
function clampToBudget(decoded, target, maxBytes) {
  let [targetWidth, targetHeight] = target;
  let smallest;
  let source = decoded;
  try {
    for (;;) {
      const scaled =
        source.get_width() === targetWidth && source.get_height() === targetHeight
          ? source
          : photon.resize(source, targetWidth, targetHeight, photon.SamplingFilter.Lanczos3);
      if (source !== decoded && source !== scaled) {
        source.free();
      }
      source = scaled;
      const width = scaled.get_width();
      const height = scaled.get_height();
      const attempt = encodeWithinBudget(scaled, maxBytes);
      if (attempt.fits) {
        return { ...attempt.encoded, width, height, overBudget: false };
      }
      if (!smallest || attempt.smallest.bytes.byteLength < smallest.bytes.byteLength) {
        smallest = { ...attempt.smallest, width, height, overBudget: true };
      }
      const nextWidth = Math.floor(targetWidth * ${SCALE_STEP});
      const nextHeight = Math.floor(targetHeight * ${SCALE_STEP});
      if (Math.min(nextWidth, nextHeight) < ${MIN_DIMENSION}) {
        break;
      }
      targetWidth = nextWidth;
      targetHeight = nextHeight;
    }
  } finally {
    if (source !== decoded) {
      source.free();
    }
  }
  return smallest;
}
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
function decodePhotonImage(input, mimeType) {
  try {
    return photon.PhotonImage.new_from_byteslice(input);
  } catch (error) {
    // Some Android encoders omit the trailing JPEG EOI marker (0xFF 0xD9), which causes
    // photon_rs to panic on decode even when the scan data is complete.
    if (
      mimeType === "image/jpeg" &&
      (input.length < 2 || input[input.length - 2] !== 0xff || input[input.length - 1] !== 0xd9)
    ) {
      return photon.PhotonImage.new_from_byteslice(Buffer.concat([input, JPEG_EOI]));
    }
    throw error;
  }
}

function decodeAndClamp(request) {
  let decoded;
  try {
    const raw = decodePhotonImage(request.input, request.mimeType);
    decoded = orientImage(photon, raw, request.orientation);
    if (decoded !== raw) {
      raw.free();
    }
    const target = fitWithin(decoded.get_width(), decoded.get_height(), request.maxDimension);
    return clampToBudget(decoded, target, request.maxBytes);
  } finally {
    if (decoded) {
      decoded.free();
    }
  }
}
parentPort.on("message", (request) => {
  let clamped;
  try {
    clamped = decodeAndClamp(request);
  } catch (error) {
    parentPort.postMessage({ id: request.id, kind: "failed", error });
    return;
  }
  parentPort.postMessage({ id: request.id, kind: "clamped", clamped }, [clamped.bytes.buffer]);
});
`;

export interface ClampImageInput {
  mimeType: string;
  input: Uint8Array;
  orientation: number;
  maxDimension: number;
  maxBytes: number;
}

export interface ClampedImage {
  bytes: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  overBudget: boolean;
}

type ClampReply =
  | { id: number; kind: "clamped"; clamped: ClampedImage }
  | { id: number; kind: "failed"; error: unknown };

interface PendingClamp {
  resolve: (clamped: ClampedImage) => void;
  reject: (error: unknown) => void;
}

interface ClampWorker {
  thread: Worker;
  pending: Map<number, PendingClamp>;
  idleTimer?: NodeJS.Timeout;
}

const nodeRequire = createRequire(import.meta.url);
let activeWorker: ClampWorker | undefined;
let nextRequestId = 0;

function retireWorker(worker: ClampWorker, error: unknown): void {
  if (activeWorker === worker) activeWorker = undefined;
  clearTimeout(worker.idleTimer);
  for (const request of worker.pending.values()) request.reject(error);
  worker.pending.clear();
}

function releaseWhenIdle(worker: ClampWorker): void {
  worker.thread.unref();
  worker.idleTimer = setTimeout(() => {
    if (activeWorker === worker) activeWorker = undefined;
    void worker.thread.terminate();
  }, IDLE_TIMEOUT_MS);
  worker.idleTimer.unref();
}

// Pure-WASM codec (Electron builds with npmRebuild: false); lazy-loaded on first resize.
function startWorker(): ClampWorker {
  const thread = new Worker(WORKER_SOURCE, {
    eval: true,
    execArgv: [],
    workerData: { photonPath: nodeRequire.resolve("@silvia-odwyer/photon-node") },
  });
  const worker: ClampWorker = { thread, pending: new Map() };
  thread.on("message", (reply: ClampReply) => {
    const request = worker.pending.get(reply.id);
    worker.pending.delete(reply.id);
    if (worker.pending.size === 0) releaseWhenIdle(worker);
    if (reply.kind === "clamped") request?.resolve(reply.clamped);
    else request?.reject(reply.error);
  });
  thread.on("error", (error) => retireWorker(worker, error));
  thread.on("exit", (code) => {
    retireWorker(worker, new Error(`Image clamp worker exited with code ${code}`));
  });
  return worker;
}

function ownedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const owned =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength;
  return owned ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
}

export function clampImage(request: ClampImageInput): Promise<ClampedImage> {
  const worker = activeWorker ?? startWorker();
  activeWorker = worker;
  clearTimeout(worker.idleTimer);
  worker.thread.ref();
  const id = nextRequestId++;
  const input = ownedBytes(request.input);
  return new Promise((resolve, reject) => {
    worker.pending.set(id, { resolve, reject });
    worker.thread.postMessage({ ...request, id, input }, [input.buffer]);
  });
}
