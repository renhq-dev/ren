import { open, stat } from "node:fs/promises";
import { readExact } from "./file-io.js";

const DEFAULT_READ_CHUNK_BYTES = 256 * 1024;
const DEFAULT_MAX_LINE_BYTES = 8 * 1024 * 1024;

export interface JsonlTailReaderOptions {
  readonly readChunkBytes?: number;
  readonly maxLineBytes?: number;
  readonly maxFileBytes?: number;
  readonly resetOnTruncate?: boolean;
  readonly skipEmptyLines?: boolean;
}

export class JsonlTailReader {
  private readonly filePath: string;
  private offset = 0;
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private discardingOversizedLine = false;
  private readonly readChunkBytes: number;
  private readonly maxLineBytes: number;
  private readonly maxFileBytes: number;
  private readonly resetOnTruncate: boolean;
  private readonly skipEmptyLines: boolean;

  constructor(filePath: string, options: JsonlTailReaderOptions = {}) {
    this.filePath = filePath;
    this.readChunkBytes = options.readChunkBytes ?? DEFAULT_READ_CHUNK_BYTES;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.maxFileBytes = options.maxFileBytes ?? Number.POSITIVE_INFINITY;
    this.resetOnTruncate = options.resetOnTruncate ?? true;
    this.skipEmptyLines = options.skipEmptyLines ?? true;
  }

  async seekToEnd(): Promise<void> {
    try {
      const info = await stat(this.filePath);
      this.offset = Math.min(info.size, this.maxFileBytes);
      this.resetPending();
    } catch {
      return;
    }
  }

  async readNewLines(): Promise<string[]> {
    if (!this.resetOnTruncate && this.offset >= this.maxFileBytes) {
      return [];
    }

    let preSize: number;
    try {
      preSize = (await stat(this.filePath)).size;
    } catch {
      return [];
    }

    if (this.resetOnTruncate) {
      if (preSize === this.offset || (preSize > this.offset && this.offset >= this.maxFileBytes)) {
        return [];
      }
    } else if (preSize <= this.offset) {
      return [];
    }

    let handle;
    try {
      handle = await open(this.filePath, "r");
    } catch {
      return [];
    }

    const lines: string[] = [];
    try {
      const info = await handle.stat();
      if (this.resetOnTruncate && info.size < this.offset) {
        this.offset = 0;
        this.resetPending();
      }
      const limit = Math.min(info.size, this.maxFileBytes);
      if (limit <= this.offset) {
        return lines;
      }

      const buffer = Buffer.allocUnsafe(Math.min(this.readChunkBytes, limit - this.offset));
      while (this.offset < limit) {
        const toRead = Math.min(buffer.length, limit - this.offset);
        const bytesRead = await readExact(handle, buffer, 0, toRead, this.offset);
        if (bytesRead <= 0) break;
        this.offset += bytesRead;
        this.consumeChunk(buffer.subarray(0, bytesRead), lines);
      }
      return lines;
    } catch {
      return lines;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  private consumeChunk(chunk: Buffer, lines: string[]): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      if (newline === -1) {
        this.appendPending(chunk.subarray(start));
        return;
      }
      this.finishLine(chunk.subarray(start, newline), lines);
      start = newline + 1;
    }
  }

  private appendPending(slice: Buffer): void {
    if (slice.length === 0 || this.discardingOversizedLine) return;
    if (this.pendingBytes + slice.length > this.maxLineBytes) {
      this.resetPending();
      this.discardingOversizedLine = true;
      return;
    }
    this.pendingChunks.push(Buffer.from(slice));
    this.pendingBytes += slice.length;
  }

  private finishLine(segment: Buffer, lines: string[]): void {
    if (this.discardingOversizedLine) {
      this.discardingOversizedLine = false;
      return;
    }
    const totalBytes = this.pendingBytes + segment.length;
    if (totalBytes > this.maxLineBytes) {
      this.resetPending();
      return;
    }
    const raw =
      this.pendingChunks.length === 0
        ? segment
        : Buffer.concat([...this.pendingChunks, segment], totalBytes);
    this.resetPending();
    const end = raw.length > 0 && raw[raw.length - 1] === 0x0d ? raw.length - 1 : raw.length;
    if (end > 0 || !this.skipEmptyLines) {
      lines.push(raw.toString("utf8", 0, end));
    }
  }

  private resetPending(): void {
    this.pendingChunks = [];
    this.pendingBytes = 0;
    this.discardingOversizedLine = false;
  }
}
