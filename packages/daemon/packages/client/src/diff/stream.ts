import {
  DiffOpcode,
  materializeDiffFile,
  type DiffBegin,
  type DiffBody,
  type DiffFrame,
} from "@ren/protocol/binary-frames/diff";
import type { ParsedDiffFile } from "@ren/protocol/messages";
import type { DiffState } from "./index.js";

export interface DiffStreamOptions {
  includeBodies?: boolean;
}

/** Owns revision assembly. End, rather than a local body count, commits the snapshot. */
export class DiffStream {
  private pending: {
    begin: DiffBegin;
    expectsBody: Map<string, boolean>;
    bodies: Map<string, DiffBody>;
  } | null = null;
  private committed: Extract<DiffState, { phase: "ready" }> | null = null;
  private readonly includeBodies: boolean;
  constructor(
    private publish: (state: DiffState) => void,
    options?: DiffStreamOptions,
  ) {
    this.includeBodies = options?.includeBodies !== false;
  }
  receive(frame: DiffFrame): void {
    if (frame.opcode === DiffOpcode.Begin) {
      if (frame.baseRevision !== 0 && frame.baseRevision !== this.committed?.revision)
        throw new Error("Unknown diff base revision");
      const expectsBody = new Map(frame.entries.map((entry) => [entry.path, entry.body]));
      if (expectsBody.size !== frame.entries.length)
        throw new Error("Duplicate diff entry");
      this.pending = { begin: frame, expectsBody, bodies: new Map() };
      if (!this.committed)
        this.publish({
          phase: "loading",
          revision: frame.revision,
          entries: frame.entries.map(({ body: _body, ...entry }) => entry),
        });
      return;
    }
    const pending = this.pending;
    if (!pending || frame.revision !== pending.begin.revision) return;
    if (frame.opcode === DiffOpcode.Bodies) {
      for (const body of frame.files) {
        if (pending.bodies.has(body.path)) throw new Error("Duplicate diff body");
        if (!pending.expectsBody.get(body.path)) throw new Error("Unexpected diff body");
        pending.bodies.set(body.path, body);
      }
      return;
    }
    this.pending = null;
    if (frame.error) {
      this.committed = null;
      this.publish({ phase: "error", revision: frame.revision, error: frame.error });
      return;
    }
    const previous = new Map(this.committed?.files.map((file) => [file.path, file]));
    const omitted = new Set(frame.omitted);
    for (const path of omitted)
      if (!pending.expectsBody.has(path))
        throw new Error("Unknown omitted diff path");
    const files = pending.begin.entries.map((entry) => {
      const old = previous.get(entry.path);
      const body = pending.bodies.get(entry.path);
      if (entry.content === "text" && !omitted.has(entry.path) && entry.body && !body)
        throw new Error(`Missing diff body: ${entry.path}`);
      if (
        this.includeBodies &&
        entry.content === "text" &&
        !entry.body &&
        !omitted.has(entry.path) &&
        (!old || pending.begin.baseRevision === 0)
      )
        throw new Error(`Missing inherited diff: ${entry.path}`);
      let file = materializeDiffFile(entry, body ?? null, omitted.has(entry.path));
      if (
        this.includeBodies &&
        entry.content === "text" &&
        !entry.body &&
        !omitted.has(entry.path) &&
        old
      )
        file = { ...file, hunks: old.hunks, status: old.status };
      return old && sameFile(old, file) ? old : file;
    });
    const { revision, baseSha, headSha, mergeBaseSha } = pending.begin;
    this.committed = {
      phase: "ready",
      revision,
      resolved: { baseSha, headSha, mergeBaseSha },
      files,
      diffTooLarge: frame.diffTooLarge,
    };
    this.publish(this.committed);
  }
}
function sameFile(a: ParsedDiffFile, b: ParsedDiffFile): boolean {
  if (
    a.path !== b.path ||
    a.oldPath !== b.oldPath ||
    a.isNew !== b.isNew ||
    a.isDeleted !== b.isDeleted ||
    a.additions !== b.additions ||
    a.deletions !== b.deletions ||
    a.status !== b.status
  )
    return false;
  if (a.hunks === b.hunks) return true;
  return sameHunks(a.hunks, b.hunks);
}
function sameHunks(a: ParsedDiffFile["hunks"], b: ParsedDiffFile["hunks"]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ha = a[i];
    const hb = b[i];
    if (ha === hb) continue;
    if (
      ha.oldStart !== hb.oldStart ||
      ha.oldCount !== hb.oldCount ||
      ha.newStart !== hb.newStart ||
      ha.newCount !== hb.newCount ||
      ha.lines.length !== hb.lines.length
    )
      return false;
    const linesA = ha.lines;
    const linesB = hb.lines;
    for (let j = 0; j < linesA.length; j++) {
      const la = linesA[j];
      const lb = linesB[j];
      if (la !== lb && (la.type !== lb.type || la.content !== lb.content)) return false;
    }
  }
  return true;
}
