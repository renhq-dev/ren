import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

async function nativeSmoke(dictation) {
  const dependency = (name) => import(name);
  const { default: pty } = await dependency("node-pty");
  const term = pty.spawn("/bin/sh", ["-c", "test -t 0 && ! command -v node && printf ren-pty"], {
    env: process.env,
  });
  let output = "";
  term.onData((data) => (output += data));
  const { exitCode } = await new Promise((resolve) => term.onExit(resolve));
  assert.equal(exitCode, 0, output);
  assert.equal(output, "ren-pty");
  const { getQuickJS } = await dependency("quickjs-emscripten");
  assert.equal((await getQuickJS()).evalCode("6 * 7"), 42);
  const server = "./node_modules/@renhq/daemon/node_modules/@ren/server/dist/server";
  await WebAssembly.compile(readFileSync(server + "/terminal-worker/wasm/ghostty-vt.wasm"));
  const speech = server + "/server/speech/providers/local/sherpa";
  const { loadSherpaOnnxNode } = await import(speech + "/sherpa-onnx-node-loader.js");
  assert.equal(typeof loadSherpaOnnxNode().OfflineRecognizer, "function");
  if (dictation) {
    const { getSherpaOnnxModelSpec } = await import(speech + "/model-catalog.js");
    const { SherpaOfflineRecognizerEngine } = await import(
      speech + "/sherpa-offline-recognizer.js"
    );
    const model = getSherpaOnnxModelSpec("whisper-tiny-en");
    const file = path.join(process.env.HOME, "model.tar.bz2");
    execFileSync("/usr/bin/curl", ["-fsSL", "--retry", "3", model.archiveUrl, "-o", file]);
    assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), model.sha256);
    execFileSync("/usr/bin/tar", ["-xjf", file, "-C", process.env.HOME]);
    const modelDir = path.join(process.env.HOME, model.extractedDir);
    const { default: pino } = await dependency("pino");
    const engine = new SherpaOfflineRecognizerEngine({ modelDir, engine: model.engine }, pino());
    const stream = engine.createStream();
    const { default: sherpa } = await dependency("sherpa-onnx-node");
    const wave = sherpa.readWave(path.join(modelDir, "test_wavs/0.wav"));
    engine.acceptWaveform(stream, wave.sampleRate, wave.samples);
    engine.recognizer.decode(stream);
    const result = engine.recognizer.getResult(stream);
    assert.ok(result.text.trim());
    console.log("Offline dictation:", result.text);
    engine.free();
  }
}

await nativeSmoke(process.argv.includes("--dictation"));
