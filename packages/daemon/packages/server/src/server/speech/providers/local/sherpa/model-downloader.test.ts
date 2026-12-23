import { describe, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, truncateSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";

import {
  ensureSherpaOnnxModel,
  getSherpaOnnxModelDir,
  isSherpaOnnxModelInstalled,
} from "./model-downloader.js";
import { getSherpaOnnxModelSpec } from "./model-catalog.js";

function makeTmpDir(): string {
  return mkdtempSync(path.join(tmpdir(), "ren-speech-models-"));
}

const logger = pino({ level: "silent" });

describe("sherpa model downloader", () => {
  test("rejects an incorrect retained archive before extraction", async () => {
    const modelsDir = makeTmpDir();
    const spec = getSherpaOnnxModelSpec("dolphin-base-int8");
    const archive = path.join(
      modelsDir,
      ".downloads",
      path.basename(new URL(spec.archiveUrl).pathname),
    );
    try {
      mkdirSync(path.dirname(archive), { recursive: true });
      writeFileSync(archive, "tampered");
      await expect(ensureSherpaOnnxModel({ modelsDir, modelId: spec.id, logger })).rejects.toThrow(
        /size/i,
      );
      expect(existsSync(archive)).toBe(false);
      expect(existsSync(getSherpaOnnxModelDir(modelsDir, spec.id))).toBe(false);
    } finally {
      rmSync(modelsDir, { recursive: true, force: true });
    }
  });

  test("rejects tampered bytes of the expected size before extraction", async () => {
    const modelsDir = makeTmpDir();
    const spec = getSherpaOnnxModelSpec("dolphin-base-int8");
    const archive = path.join(
      modelsDir,
      ".downloads",
      path.basename(new URL(spec.archiveUrl).pathname),
    );
    try {
      mkdirSync(path.dirname(archive), { recursive: true });
      writeFileSync(archive, "tampered");
      truncateSync(archive, spec.downloadSizeBytes);
      await expect(ensureSherpaOnnxModel({ modelsDir, modelId: spec.id, logger })).rejects.toThrow(
        /sha256/i,
      );
      expect(existsSync(archive)).toBe(false);
      expect(existsSync(getSherpaOnnxModelDir(modelsDir, spec.id))).toBe(false);
    } finally {
      rmSync(modelsDir, { recursive: true, force: true });
    }
  });

  test("invalidates a partial legacy extraction when its cached archive is invalid", async () => {
    const root = makeTmpDir();
    const modelsDir = path.join(root, "models");
    const spec = getSherpaOnnxModelSpec("dolphin-base-int8");
    const sourceDir = path.join(root, "source", spec.extractedDir);
    const modelDir = getSherpaOnnxModelDir(modelsDir, spec.id);
    const archive = path.join(
      modelsDir,
      ".downloads",
      path.basename(new URL(spec.archiveUrl).pathname),
    );
    try {
      for (const dir of [sourceDir, modelDir]) {
        mkdirSync(dir, { recursive: true });
        for (const filename of spec.requiredFiles) {
          writeFileSync(path.join(dir, filename), "complete model data");
        }
      }
      mkdirSync(path.dirname(archive), { recursive: true });
      execFileSync("tar", ["cf", archive, "-C", path.dirname(sourceDir), spec.extractedDir]);
      writeFileSync(path.join(modelDir, spec.requiredFiles[0]), "truncated");
      await expect(ensureSherpaOnnxModel({ modelsDir, modelId: spec.id, logger })).rejects.toThrow(
        /size/i,
      );
      expect(await isSherpaOnnxModelInstalled(modelsDir, spec.id)).toBe(false);
      expect(existsSync(modelDir)).toBe(false);
      expect(existsSync(archive)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("getSherpaOnnxModelDir maps modelId to extractedDir", () => {
    const modelsDir = "/tmp/models";
    expect(getSherpaOnnxModelDir(modelsDir, "parakeet-tdt-0.6b-v2-int8")).toContain(
      "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    );
  });

  test("ensureSherpaOnnxModel succeeds without downloading when files exist", async () => {
    const modelsDir = makeTmpDir();
    const spec = getSherpaOnnxModelSpec("dolphin-base-int8");
    const modelDir = getSherpaOnnxModelDir(modelsDir, spec.id);

    mkdirSync(modelDir, { recursive: true });
    for (const filename of spec.requiredFiles) {
      writeFileSync(path.join(modelDir, filename), "x");
    }

    const out = await ensureSherpaOnnxModel({
      modelsDir,
      modelId: spec.id,
      logger,
    });

    expect(out).toBe(modelDir);
  });
});
