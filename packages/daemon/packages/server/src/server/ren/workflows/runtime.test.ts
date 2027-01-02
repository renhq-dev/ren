import { expect, it, vi } from "vitest";
import { executeScript, budgets, type RuntimeHost } from "./runtime.js";
import { parseScript } from "./scripts.js";

const meta = 'export const meta={name:"test",description:"test"};';
function run(body: string, host: Partial<RuntimeHost> = {}, limits = {}) {
  return executeScript(
    parseScript(meta + body),
    { n: 3 },
    {
      agent: async ({ prompt }) => prompt,
      log: vi.fn(),
      phase: vi.fn(),
      summary: vi.fn(),
      ...host,
    },
    new AbortController().signal,
    { ...budgets, ...limits },
  );
}

it("reads only literal metadata and rejects imports before launching", () => {
  expect(parseScript(meta + "throw 1").meta.name).toBe("test");
  expect(() => parseScript("export const meta={name:getName()}")).toThrow(/literal/);
  expect(() => parseScript(meta + 'await import("node:fs")')).toThrow(/imports/);
});
it("keeps time, randomness, host and module APIs out of QuickJS", async () => {
  expect(
    await run(
      "return [typeof Date,typeof performance,typeof Math.random,typeof process,typeof require,typeof fetch,typeof dispatch,typeof WebAssembly]",
    ),
  ).toEqual(Array(8).fill("undefined"));
});
it("interrupts synchronous loops, unresolved promises, and excess calls", async () => {
  await expect(run("while(true){}", {}, { cpuMs: 50 })).rejects.toThrow(/interrupt|timeout/i);
  await expect(
    run("await agent('stall')", { agent: () => new Promise(() => {}) }, { totalRunTimeoutMs: 300 }),
  ).rejects.toThrow(/timeout/i);
  await expect(run("await new Promise(()=>{})")).rejects.toThrow(/settle/);
  await expect(
    run("await parallel([()=>agent('A'),()=>agent('B')])", {}, { maxAgentCalls: 1 }),
  ).rejects.toThrow(/maxAgentCalls/);
});
it("evaluates sequential calls, phase, log and summary inside the VM and closes failed seats", async () => {
  const phase = vi.fn(),
    log = vi.fn(),
    summary = vi.fn();
  expect(
    await run(
      `
    phase("Build");log("start");
    const first=await agent(String(args.n),{summarize:v=>({label:v})});
    return parallel([()=>agent(first+"!"),()=>{throw Error("no")},async()=>{throw 1}]);
  `,
      { phase, log, summary },
    ),
  ).toEqual(["3!", null, null]);
  expect(phase).toHaveBeenCalledWith("Build");
  expect(log).toHaveBeenCalledWith("start");
  expect(summary).toHaveBeenCalledWith(0, { label: "3" });
});
it("pipelines without a stage barrier and limits concurrency", async () => {
  const seen: string[] = [];
  let pending = 0;
  let peak = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = await run(
    'return pipeline(["a","b","c"],x=>agent(x),x=>agent(x+"!"))',
    {
      async agent({ prompt }) {
        seen.push(prompt);
        peak = Math.max(peak, ++pending);
        if (prompt === "a") await gate;
        if (prompt === "b!") release();
        await new Promise<void>((resolve) => setImmediate(resolve));
        pending--;
        return prompt;
      },
    },
    { maxConcurrentAgents: 2, totalRunTimeoutMs: 3000 },
  );
  expect(peak).toBe(2);
  expect(result).toEqual(["a!", "b!", "c!"]);
  expect(seen.indexOf("b!")).toBeLessThan(seen.indexOf("a!"));
});

it("replays out-of-order parallel completions before issuing dependent pipeline calls", async () => {
  const prompts: string[] = [];
  await run('return pipeline(["a","b"], x=>agent(x), x=>agent(x+"!"))', {
    replayOrder: [1, 2, 0],
    async agent({ prompt }) {
      prompts.push(prompt);
      return prompt;
    },
  });
  expect(prompts).toEqual(["a", "b", "b!", "a!"]);
});

it("logs absent values as text and rejects non-JSON results inside QuickJS", async () => {
  const log = vi.fn();
  expect(await run("log(args.note);return true", { log })).toBe(true);
  expect(log).toHaveBeenCalledWith("undefined");
  await expect(run("return Symbol()")).rejects.toThrow("Expected JSON for result");
});

it("exposes parallelSettled without masking rejection reasons and surfaces non-agent parallel errors on failure", async () => {
  expect(
    await run(`
      const settled = await parallelSettled([
        () => agent("ok"),
        () => { throw new Error("bad seat"); },
        async () => { throw "plain failure"; },
      ]);
      const alias = await parallel.settled([() => agent("two")]);
      return { settled, alias };
    `),
  ).toEqual({
    settled: [
      { status: "fulfilled", value: "ok" },
      { status: "rejected", reason: "bad seat" },
      { status: "rejected", reason: "plain failure" },
    ],
    alias: [{ status: "fulfilled", value: "two" }],
  });

  await expect(
    run(`
      const replies = await parallel([
        () => agent("ok"),
        () => { throw new Error("missing reviewer profile"); },
      ]);
      if (replies.includes(null)) throw new Error("Review incomplete");
      return replies;
    `),
  ).rejects.toThrow("Review incomplete (missing reviewer profile)");
});
