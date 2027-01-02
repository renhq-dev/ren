import { parentPort, workerData } from "node:worker_threads";
import { isRecord } from "@ren/protocol/ren/records";
import { getQuickJS } from "quickjs-emscripten";

import type { Request } from "./runtime.js";

export type SandboxEvent =
  | { kind: "agent"; value: Request }
  | { kind: "summary"; value: { index: number; badge: unknown } }
  | { kind: "phase" | "log"; value: string }
  | { kind: "result" | "error" | "waiting"; value?: unknown };

function parseSandboxWorkerData(raw: unknown): {
  body: string;
  meta: unknown;
  args: unknown;
  cpuMs: number;
  maxAgentCalls: number;
} {
  if (
    !isRecord(raw) ||
    typeof raw.body !== "string" ||
    typeof raw.cpuMs !== "number" ||
    typeof raw.maxAgentCalls !== "number"
  ) {
    throw new Error("Invalid workflow worker data");
  }
  return {
    body: raw.body,
    meta: raw.meta,
    args: raw.args,
    cpuMs: raw.cpuMs,
    maxAgentCalls: raw.maxAgentCalls,
  };
}

const port = parentPort;
if (!port) throw new Error("Missing workflow port");
const { body, meta, args, cpuMs, maxAgentCalls } = parseSandboxWorkerData(workerData);
const engine = await getQuickJS();
const vm = engine.newContext();
vm.runtime.setMemoryLimit(16 * 1024 * 1024);
vm.runtime.setMaxStackSize(512 * 1024);
let remaining = cpuMs;
let deadline = 0;
let events = 0;
let calls = 0;
let pending = 0;
let finished = false;
vm.runtime.setInterruptHandler(() => Date.now() >= deadline);

const bridge = vm.newFunction("dispatch", (kindHandle, valueHandle) => {
  const kind = vm.getString(kindHandle);
  const json = vm.getString(valueHandle);
  if (++events > 512 || Buffer.byteLength(json) > 128 * 1024) {
    throw new Error("Workflow event budget exceeded");
  }
  if (kind === "agent") {
    if (++calls > maxAgentCalls) {
      port.postMessage({ kind: "error", value: "Workflow maxAgentCalls exceeded" });
      throw new Error("Workflow maxAgentCalls exceeded");
    }
    pending++;
  }
  if (kind === "result" || kind === "error") finished = true;
  const value: unknown = JSON.parse(json);
  port.postMessage({ kind, value });
});
vm.setProp(vm.global, "dispatch", bridge);
bridge.dispose();

const program = `
"use strict";
((send, stringify, parse, run) => {
  delete globalThis.dispatch;
  delete globalThis.Date;
  delete globalThis.performance;
  delete Math.random;
  const emit = (kind, value) => {
    const json = stringify(value ?? null);
    if (json === undefined) throw new TypeError("Expected JSON for " + kind);
    send(kind, json);
  };
  const waiting = [];
  let currentPhase;
  const agent = async (prompt, options = {}) => {
    const {summarize, ...opts} = options;
    const index = waiting.length;
    const value = await new Promise((resolve,reject) => {
      waiting.push({resolve,reject});
      emit("agent", {index,prompt,options:{phase:currentPhase,...opts}});
    });
    if (typeof summarize === "function") {
      try { emit("summary", {index, badge:summarize(value)}); } catch {}
    }
    return value;
  };
  const parallel = thunks => Promise.all(thunks.map(async thunk => {
    try { return await thunk(); } catch { return null; }
  }));
  const pipeline = (items, ...stages) => Promise.all(items.map(async (item,index) => {
    for (const stage of stages) item = await stage(item,index);
    return item;
  }));
  const phase = title => { currentPhase=title; emit("phase", title); };
  const log = value => emit("log", typeof value === "string" ? value : stringify(value) ?? String(value));
  const meta = parse(${JSON.stringify(JSON.stringify(meta))});
  const args = parse(${JSON.stringify(JSON.stringify(args))});
  run(args,agent,parallel,pipeline,phase,log,meta)
    .then(value => emit("result",value))
    .catch(error => emit("error",String(error)));
  return response => {
    const {index,value,error} = parse(response);
    if(error !== undefined) waiting[index].reject(new Error(error));
    else waiting[index].resolve(value);
  };
})(dispatch,JSON.stringify,JSON.parse,async (args,agent,parallel,pipeline,phase,log,meta) => {
${body}
})
`;

function evaluate<T>(execute: () => T) {
  const start = Date.now();
  deadline = start + remaining;
  const result = execute();
  while (vm.runtime.hasPendingJob()) {
    if (finished) break;
    if (Date.now() >= deadline) throw new Error("Workflow CPU timeout");
    vm.unwrapResult(vm.runtime.executePendingJobs(32));
  }
  remaining -= Date.now() - start;
  if (!finished && !pending) throw new Error("Workflow did not settle");
  if (!finished) parentPort?.postMessage({ kind: "waiting" }, []);
  return result;
}

const settle = evaluate(() =>
  vm.unwrapResult(vm.evalCode(program, "workflow.js", { type: "global" })),
);
port.on("message", (response) => {
  pending--;
  evaluate(() => {
    const json = vm.newString(JSON.stringify(response));
    vm.unwrapResult(vm.callFunction(settle, vm.undefined, json)).dispose();
    json.dispose();
  });
});
