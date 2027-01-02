import type { Logger } from "pino";
import { TOTAL_DIFF_MAX_BYTES } from "../../utils/checkout-git.js";
import { DEFAULT_MAX_OUTPUT_BYTES, runGitCommand } from "../../utils/run-git-command.js";
import { expandTilde } from "../../utils/path.js";
import { packBodies } from "./batches.js";
import { setImmediate } from "node:timers/promises";
import {
  DiffOpcode,
  materializeDiffFile,
  type DiffFrame,
  type DiffEntry,
  type DiffBody,
} from "@ren/protocol/binary-frames/index";
import type {
  DiffError,
  DiffEndpoint,
  ParsedDiffFile,
  CheckoutCommitFileDiffRequest,
} from "@ren/protocol/messages";
import type { WorkspaceGitService } from "../workspace-git-service.js";
import {
  listComparison,
  isMovingRevision,
  validateCompare,
  worktreeRoot,
  DiffReadError,
  type Compare,
  type Comparison,
  type ComparisonRevisions,
} from "./git.js";
import { DiffDependencyObserver, type DiffDependencySubscription } from "./dependencies.js";

interface RecordCache {
  identity: string;
  body: DiffBody;
  bytes: number;
}
interface Listener {
  emit(frame: DiffFrame): Promise<void>;
  active: boolean;
  needsBodies: boolean;
  delivery: Promise<void>;
}
interface Target {
  key: string;
  compare: Compare;
  listeners: Set<Listener>;
  revision: number;
  revisions: ComparisonRevisions | null;
  committed: number;
  hasBodies: boolean;
  cache: Map<string, RecordCache>;
  entries: DiffEntry[];
  resolved: Pick<Comparison, "baseSha" | "headSha" | "mergeBaseSha">;
  error: DiffError | null;
  omitted: string[];
  refresh: Promise<void> | null;
  dirty: boolean;
  checkInterpretation: (() => Promise<boolean>) | null;
  interpretationCheck: Promise<void> | null;
  interpretationDirty: boolean;
  dependencies: DiffDependencySubscription | null;
  opening: Promise<void> | null;
  closed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}
export interface CommitFileRead extends Pick<
  CheckoutCommitFileDiffRequest,
  "cwd" | "sha" | "path" | "ignoreWhitespace"
> {
  signal?: AbortSignal;
}
export interface DiffSubscription {
  start(): Promise<void>;
  release(): Promise<void>;
}
export class DiffSubscriptions {
  private targets = new Map<string, Target>();
  private dependencies: DiffDependencyObserver;
  private computations = 0;
  constructor(
    workspaceGit: Pick<WorkspaceGitService, "requestWorkingTreeWatch">,
    logger?: Pick<Logger, "warn">,
  ) {
    this.dependencies = new DiffDependencyObserver(workspaceGit, logger);
  }
  getMetrics() {
    const targets = [...this.targets.values()];
    return {
      targets: targets.length,
      subscriptions: targets.reduce((sum, target) => sum + target.listeners.size, 0),
      fallbackTargets: targets.filter((target) => target.dependencies?.isPolling()).length,
      computations: this.computations,
      metadataObservers: this.dependencies.getObservationCount(),
    };
  }
  async readCommitFile(input: CommitFileRead): Promise<ParsedDiffFile | null> {
    input.signal?.throwIfAborted();
    const cwd = await worktreeRoot(expandTilde(input.cwd));
    const result = await runGitCommand(
      ["rev-list", "--parents", "--max-count=1", "--end-of-options", input.sha],
      { cwd },
    );
    const [head, parent] = result.stdout.trim().split(" ");
    if (!head) throw new DiffReadError("REF_NOT_FOUND", `Revision not found: ${input.sha}`);
    const base: DiffEndpoint = parent ? { kind: "rev", rev: parent } : { kind: "empty" };
    const comparison = await listComparison({
      cwd,
      base,
      head: { kind: "rev", rev: head },
      ignoreWhitespace: input.ignoreWhitespace,
    });
    try {
      input.signal?.throwIfAborted();
      const file = comparison.files.find((candidate) => candidate.entry.path === input.path);
      if (!file || file.entry.content === "binary") return null;
      comparison.selectBodies(new Set([file.entry.path]));
      const record = await comparison.read(file, { maxPatchBytes: DEFAULT_MAX_OUTPUT_BYTES });
      input.signal?.throwIfAborted();
      return materializeDiffFile(
        file.entry,
        record.kind === "ready" ? record.body : null,
        record.kind === "too_large",
      );
    } finally {
      await comparison.close();
    }
  }
  async subscribe(compare: Compare, emit: Listener["emit"]): Promise<DiffSubscription> {
    validateCompare(compare);
    const needsBodies = compare.includeBodies !== false;
    const { includeBodies: _includeBodies, ...baseCompare } = compare;
    const normalizedCompare: Compare = {
      ...baseCompare,
      cwd: await worktreeRoot(expandTilde(compare.cwd)),
      mergeBase: compare.mergeBase === true,
      ignoreWhitespace: compare.ignoreWhitespace === true,
    };
    const key = JSON.stringify([
      normalizedCompare.cwd,
      endpointKey(normalizedCompare.base),
      endpointKey(normalizedCompare.head),
      normalizedCompare.mergeBase,
      normalizedCompare.ignoreWhitespace,
    ]);
    let target = this.targets.get(key);
    if (!target) {
      target = {
        key,
        compare: normalizedCompare,
        listeners: new Set(),
        revision: 0,
        revisions: null,
        committed: 0,
        hasBodies: false,
        cache: new Map(),
        entries: [],
        resolved: { baseSha: "", headSha: "", mergeBaseSha: "" },
        error: null,
        omitted: [],
        refresh: null,
        dirty: false,
        checkInterpretation: null,
        interpretationCheck: null,
        interpretationDirty: false,
        dependencies: null,
        opening: null,
        closed: false,
        timer: null,
      };
      this.targets.set(key, target);
      const captured = target;
      try {
        target.opening = this.dependencies
          .declareDependencies(
            {
              cwd: normalizedCompare.cwd,
              movingRevision: [normalizedCompare.base, normalizedCompare.head].some(
                (endpoint) => endpoint.kind === "rev" && isMovingRevision(endpoint.rev),
              ),
              getRevisions: () => captured.revisions,
              index: normalizedCompare.base.kind === "index" || normalizedCompare.head.kind !== "rev",
              worktree: normalizedCompare.head.kind === "worktree",
            },
            (kind) => {
              if (kind === "interpretation") this.invalidateInterpretation(captured);
              else this.invalidate(captured);
            },
          )
          .then((dependencies) => {
            captured.dependencies = dependencies;
            return undefined;
          });
      } catch (error) {
        this.targets.delete(key);
        throw error;
      }
    }
    try {
      await target.opening;
    } catch (error) {
      target.closed = true;
      this.targets.delete(key);
      throw error;
    }
    if (target.closed) throw new Error("Diff subscription cancelled");
    const current = target;
    const listener: Listener = {
      emit,
      active: false,
      needsBodies,
      delivery: Promise.resolve(),
    };
    current.listeners.add(listener);
    let released = false;
    return {
      start: async () => {
        while (current.refresh) await current.refresh;
        if (current.closed || released) return;
        listener.active = true;
        if (
          !current.committed ||
          (listener.needsBodies && !current.hasBodies && current.error === null)
        ) {
          await this.refresh(current);
        } else {
          const replay = this.replay(current, listener);
          listener.delivery = replay.catch(() => {});
          await replay;
        }
      },
      release: async () => {
        if (released) return;
        released = true;
        listener.active = false;
        current.listeners.delete(listener);
        if (current.listeners.size) {
          if (!current.refresh && listener.needsBodies && !hasBodyListener(current)) {
            current.cache.clear();
            current.omitted = [];
            current.hasBodies = false;
          }
          return;
        }
        current.closed = true;
        if (current.timer) clearTimeout(current.timer);
        this.targets.delete(key);
        await current.dependencies?.release();
        await current.refresh;
        await current.interpretationCheck;
      },
    };
  }
  private invalidateInterpretation(target: Target): void {
    if (target.closed) return;
    target.interpretationDirty = true;
    target.interpretationCheck ??= this.checkInterpretation(target).finally(() => {
      target.interpretationCheck = null;
    });
  }
  private async checkInterpretation(target: Target): Promise<void> {
    do {
      target.interpretationDirty = false;
      try {
        if (!target.checkInterpretation || (await target.checkInterpretation())) {
          this.invalidate(target);
          return;
        }
      } catch {
        // A normal revision owns error delivery and recovery.
        this.invalidate(target);
        return;
      }
    } while (target.interpretationDirty && !target.closed);
  }
  private invalidate(target: Target): void {
    if (target.closed) return;
    target.dirty = true;
    if (target.listeners.size === 0) return;
    if (target.timer) clearTimeout(target.timer);
    target.timer = setTimeout(() => {
      target.timer = null;
      void this.refresh(target);
    }, 150);
  }
  private async emitEach(
    target: Target,
    frameFor: (listener: Listener) => DiffFrame | null,
  ): Promise<void> {
    const deliveries: Promise<void>[] = [];
    for (const listener of target.listeners) {
      if (!listener.active) continue;
      const frame = frameFor(listener);
      if (!frame) continue;
      const sent = listener.delivery.then(() => listener.emit(frame));
      listener.delivery = sent.catch(() => {});
      deliveries.push(sent);
    }
    if (!deliveries.length) return;
    await Promise.all(deliveries);
    await setImmediate();
  }
  private async replay(target: Target, listener: Listener): Promise<void> {
    if (!listener.needsBodies) {
      const entries = target.entries.map((entry) => ({ ...entry, body: false }));
      await listener.emit({
        opcode: DiffOpcode.Begin,
        slot: 0,
        revision: target.committed,
        baseRevision: 0,
        ...target.resolved,
        entries,
      });
      await listener.emit({
        opcode: DiffOpcode.End,
        slot: 0,
        revision: target.committed,
        diffTooLarge: false,
        omitted: [],
        error: target.error,
      });
      return;
    }
    const entries = target.entries.map((entry) => ({ ...entry, body: entry.content !== "binary" }));
    await listener.emit({
      opcode: DiffOpcode.Begin,
      slot: 0,
      revision: target.committed,
      baseRevision: 0,
      ...target.resolved,
      entries,
    });
    const bodies: DiffBody[] = [];
    for (const entry of entries) {
      const cached = target.cache.get(entry.path);
      if (entry.body && cached) bodies.push(cached.body);
    }
    for await (const files of packBodies(bodies, target.committed)) {
      await listener.emit({
        opcode: DiffOpcode.Bodies,
        slot: 0,
        revision: target.committed,
        files,
      });
      await setImmediate();
    }
    await listener.emit({
      opcode: DiffOpcode.End,
      slot: 0,
      revision: target.committed,
      diffTooLarge: target.omitted.length > 0,
      omitted: target.omitted,
      error: target.error,
    });
  }
  private async refresh(target: Target): Promise<void> {
    if (target.refresh || target.closed) return target.refresh ?? undefined;
    target.refresh = this.run(target).finally(() => {
      target.refresh = null;
    });
    return target.refresh;
  }
  private async run(target: Target): Promise<void> {
    do {
      target.dirty = false;
      const revision = ++target.revision;
      const includeBodies = activeNeedsBodies(target);
      let comparison: Comparison | null = null;
      let began = false;
      try {
        this.computations++;
        const revisions: ComparisonRevisions = { refs: new Map() };
        target.revisions = revisions;
        comparison = await listComparison({ ...target.compare, includeBodies }, revisions);
        target.checkInterpretation = comparison.hasInterpretationChanged;
        const resolved = {
          baseSha: comparison.baseSha,
          headSha: comparison.headSha,
          mergeBaseSha: comparison.mergeBaseSha,
        };
        const tooManyFiles = comparison.files.length > 10000;
        const summaryEntries = comparison.files.map((file) => ({
          ...file.entry,
          body: false,
        }));
        const wantsBodies = includeBodies && activeNeedsBodies(target);
        const bodyEntries = wantsBodies
          ? comparison.files.map((file) => ({
              ...file.entry,
              body: tooManyFiles
                ? file.entry.content === "text"
                : needsBody(target, file.entry, file.identity),
            }))
          : null;
        const fullBaseRevision = target.error || !target.hasBodies ? 0 : target.committed;
        const summaryBegin: DiffFrame = {
          opcode: DiffOpcode.Begin,
          slot: 0,
          revision,
          baseRevision: 0,
          ...resolved,
          entries: summaryEntries,
        };
        const fullBegin: DiffFrame | null = bodyEntries
          ? {
              opcode: DiffOpcode.Begin,
              slot: 0,
              revision,
              baseRevision: fullBaseRevision,
              ...resolved,
              entries: bodyEntries,
            }
          : null;
        await this.emitEach(target, (listener) =>
          listener.needsBodies ? fullBegin : summaryBegin,
        );
        began = true;
        const cache = new Map<string, RecordCache>();
        const omitted: string[] = [];
        let completedBodies = false;
        if (wantsBodies && bodyEntries && activeNeedsBodies(target)) {
          const state = { cache, omitted, total: 0, aborted: false };
          const records = this.readBodies(target, comparison, bodyEntries, state);
          for await (const files of packBodies(records, revision)) {
            if (isInterrupted(target)) break;
            if (!activeNeedsBodies(target)) {
              state.aborted = true;
              break;
            }
            const frame: DiffFrame = { opcode: DiffOpcode.Bodies, slot: 0, revision, files };
            await this.emitEach(target, (listener) => (listener.needsBodies ? frame : null));
          }
          if (isInterrupted(target)) continue;
          completedBodies = !state.aborted && activeNeedsBodies(target);
        } else if (isInterrupted(target)) {
          continue;
        }
        const summaryEnd: DiffFrame = {
          opcode: DiffOpcode.End,
          slot: 0,
          revision,
          omitted: [],
          diffTooLarge: false,
          error: null,
        };
        const fullEnd: DiffFrame = {
          opcode: DiffOpcode.End,
          slot: 0,
          revision,
          omitted,
          diffTooLarge: omitted.length > 0,
          error: null,
        };
        await this.emitEach(target, (listener) => (listener.needsBodies ? fullEnd : summaryEnd));
        const keepBodies = completedBodies && hasBodyListener(target);
        target.committed = revision;
        target.resolved = resolved;
        target.entries = keepBodies && bodyEntries ? bodyEntries : summaryEntries;
        target.hasBodies = keepBodies;
        target.cache = keepBodies ? cache : new Map();
        target.omitted = keepBodies ? omitted : [];
        target.error = null;
      } catch (error) {
        const failure = diffError(error);
        if (!began) {
          const beginFailure: DiffFrame = {
            opcode: DiffOpcode.Begin,
            slot: 0,
            revision,
            baseRevision: 0,
            baseSha: "",
            headSha: "",
            mergeBaseSha: "",
            entries: [],
          };
          await this.emitEach(target, () => beginFailure);
        }
        const endFailure: DiffFrame = {
          opcode: DiffOpcode.End,
          slot: 0,
          revision,
          diffTooLarge: false,
          omitted: [],
          error: failure,
        };
        await this.emitEach(target, () => endFailure);
        target.error = failure;
        target.committed = revision;
        target.entries = [];
        target.hasBodies = false;
        target.cache.clear();
        target.omitted = [];
      } finally {
        await comparison?.close();
      }
    } while (target.dirty && !target.closed);
  }
  private async *readBodies(
    target: Target,
    comparison: Comparison,
    entries: DiffEntry[],
    state: { cache: Map<string, RecordCache>; omitted: string[]; total: number; aborted: boolean },
  ): AsyncGenerator<DiffBody> {
    if (isInterrupted(target)) return;
    if (!activeNeedsBodies(target)) {
      state.aborted = true;
      return;
    }
    if (entries.length > 10000) {
      for (const entry of entries) if (entry.content === "text") state.omitted.push(entry.path);
      return;
    }
    comparison.selectBodies(
      new Set(entries.filter((entry) => entry.body).map((entry) => entry.path)),
    );
    for (let index = 0; index < comparison.files.length; index++) {
      if (isInterrupted(target)) return;
      if (!activeNeedsBodies(target)) {
        state.aborted = true;
        return;
      }
      const file = comparison.files[index];
      const entry = entries[index];
      if (entry.content === "binary") continue;
      let record = target.cache.get(entry.path);
      if (entry.body || !record) {
        const read = await comparison.read(file, {
          remainingBytes: TOTAL_DIFF_MAX_BYTES - state.total,
        });
        if (isInterrupted(target)) return;
        if (!activeNeedsBodies(target)) {
          state.aborted = true;
          return;
        }
        if (read.kind === "too_large") {
          state.omitted.push(entry.path);
          continue;
        }
        record = { identity: file.identity, body: read.body, bytes: read.bytes };
      }
      if (exceedsBudget(state.total, record.bytes)) {
        state.omitted.push(entry.path);
        continue;
      }
      state.total += record.bytes;
      state.cache.set(entry.path, record);
      if (entry.body) yield record.body;
    }
  }
  async close(): Promise<void> {
    for (const target of this.targets.values()) {
      target.closed = true;
      if (target.timer) clearTimeout(target.timer);
      await target.opening;
      await target.dependencies?.release();
      await target.refresh;
      await target.interpretationCheck;
    }
    this.targets.clear();
    await this.dependencies.close();
  }
}

function activeNeedsBodies(target: Target): boolean {
  for (const listener of target.listeners) {
    if (listener.active && listener.needsBodies) return true;
  }
  return false;
}
function hasBodyListener(target: Target): boolean {
  for (const listener of target.listeners) {
    if (listener.needsBodies) return true;
  }
  return false;
}
function isInterrupted(target: Target): boolean {
  return target.closed || target.dirty;
}
function exceedsBudget(total: number, bytes: number): boolean {
  return total + bytes > TOTAL_DIFF_MAX_BYTES;
}
function needsBody(target: Target, entry: DiffEntry, identity: string): boolean {
  return (
    entry.content === "text" &&
    (target.error !== null || target.cache.get(entry.path)?.identity !== identity)
  );
}

function diffError(error: unknown): DiffError {
  return {
    code: error instanceof DiffReadError ? error.code : "UNKNOWN",
    message: error instanceof Error ? error.message : String(error),
  };
}

export { DiffReadError } from "./git.js";
export { DiffSession } from "./session.js";

function endpointKey(endpoint: DiffEndpoint): string[] {
  if (endpoint.kind === "rev") return [endpoint.kind, endpoint.rev];
  return [endpoint.kind];
}
