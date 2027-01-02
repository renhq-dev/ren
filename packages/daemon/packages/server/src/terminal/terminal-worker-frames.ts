import type { Socket } from "node:net";
import { deserialize, serialize } from "node:v8";

// Frames on the terminal worker socket: a 4-byte big-endian length, then a v8-serialized
// payload (the same structured-clone semantics the old fork IPC used with
// `serialization: "advanced"`). The frame format is part of the frozen envelope: every worker
// version must keep it.
const FRAME_HEADER_BYTES = 4;
const MAX_FRAME_BYTES = 256 * 1024 * 1024;
const EMPTY_BUFFER = Buffer.alloc(0);

export class TerminalWorkerFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalWorkerFrameError";
  }
}

function serializePayload(value: unknown): Buffer {
  const payload = serialize(value);
  if (payload.length > MAX_FRAME_BYTES) {
    throw new TerminalWorkerFrameError(
      `Terminal worker frame of ${payload.length} bytes is too large`,
    );
  }
  return payload;
}

export function encodeFrame(value: unknown): Buffer {
  const payload = serializePayload(value);
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payload.length);
  frame.writeUInt32BE(payload.length, 0);
  payload.copy(frame, FRAME_HEADER_BYTES);
  return frame;
}

export class FrameDecoder {
  private chunks: Buffer[] = [];
  private headIndex = 0;
  private headOffset = 0;
  private bufferedBytes = 0;
  private expectedLength = -1;

  push(chunk: Buffer): unknown[] {
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.bufferedBytes += chunk.length;
    }
    const messages: unknown[] = [];
    while (true) {
      if (this.expectedLength === -1) {
        if (this.bufferedBytes < FRAME_HEADER_BYTES) {
          break;
        }
        const length = this.peekHeaderLength();
        if (length > MAX_FRAME_BYTES) {
          throw new TerminalWorkerFrameError(
            `Terminal worker frame of ${length} bytes is too large`,
          );
        }
        this.consumeHeader();
        this.expectedLength = length;
      }
      if (this.bufferedBytes < this.expectedLength) {
        break;
      }
      const payload = this.readPayload(this.expectedLength);
      this.expectedLength = -1;
      messages.push(deserialize(payload));
    }
    return messages;
  }

  private peekHeaderLength(): number {
    const head = this.chunks[this.headIndex];
    if (head.length - this.headOffset >= FRAME_HEADER_BYTES) {
      return head.readUInt32BE(this.headOffset);
    }
    let length = 0;
    let index = this.headIndex;
    let offset = this.headOffset;
    for (let i = 0; i < FRAME_HEADER_BYTES; i += 1) {
      const current = this.chunks[index];
      length = length * 256 + current[offset];
      offset += 1;
      if (offset === current.length) {
        index += 1;
        offset = 0;
      }
    }
    return length;
  }

  private consumeHeader(): void {
    let remaining = FRAME_HEADER_BYTES;
    while (remaining > 0) {
      const current = this.chunks[this.headIndex];
      const available = current.length - this.headOffset;
      if (available <= remaining) {
        remaining -= available;
        this.chunks[this.headIndex] = EMPTY_BUFFER;
        this.headIndex += 1;
        this.headOffset = 0;
      } else {
        this.headOffset += remaining;
        remaining = 0;
      }
    }
    this.bufferedBytes -= FRAME_HEADER_BYTES;
    this.compact();
  }

  private readPayload(length: number): Buffer {
    if (length === 0) {
      return EMPTY_BUFFER;
    }
    const head = this.chunks[this.headIndex];
    const available = head.length - this.headOffset;
    if (available >= length) {
      const payload = head.subarray(this.headOffset, this.headOffset + length);
      this.headOffset += length;
      if (this.headOffset === head.length) {
        this.chunks[this.headIndex] = EMPTY_BUFFER;
        this.headIndex += 1;
        this.headOffset = 0;
      }
      this.bufferedBytes -= length;
      this.compact();
      return payload;
    }
    const payload = Buffer.allocUnsafe(length);
    let copied = 0;
    while (copied < length) {
      const current = this.chunks[this.headIndex];
      const remaining = length - copied;
      const chunkAvailable = current.length - this.headOffset;
      if (chunkAvailable <= remaining) {
        current.copy(payload, copied, this.headOffset, current.length);
        copied += chunkAvailable;
        this.chunks[this.headIndex] = EMPTY_BUFFER;
        this.headIndex += 1;
        this.headOffset = 0;
      } else {
        current.copy(payload, copied, this.headOffset, this.headOffset + remaining);
        this.headOffset += remaining;
        copied += remaining;
      }
    }
    this.bufferedBytes -= length;
    this.compact();
    return payload;
  }

  private compact(): void {
    if (this.bufferedBytes === 0) {
      this.chunks.length = 0;
      this.headIndex = 0;
      this.headOffset = 0;
    } else if (this.headIndex >= 64) {
      this.chunks.splice(0, this.headIndex);
      this.headIndex = 0;
    }
  }
}

export interface FramedSocket {
  readonly socket: Socket;
  send(message: unknown, callback?: (error: Error | null) => void): boolean;
  sendAndWait(message: unknown): Promise<void>;
  close(): void;
}

/**
 * Wraps a connected socket in length-prefixed frames. A malformed frame destroys the socket:
 * the peer is either not a terminal worker endpoint or is corrupt, and both end the session.
 */
export function attachFramedSocket(
  socket: Socket,
  onMessage: (message: unknown) => void,
): FramedSocket {
  const decoder = new FrameDecoder();
  socket.on("data", (chunk: Buffer) => {
    let messages: unknown[];
    try {
      messages = decoder.push(chunk);
    } catch (error) {
      socket.destroy(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const message of messages) {
      if (socket.destroyed) return;
      onMessage(message);
    }
  });
  return {
    socket,
    send(message, callback) {
      if (socket.destroyed || !socket.writable) {
        callback?.(new Error("Terminal worker socket is closed"));
        return false;
      }
      let payload: Buffer;
      try {
        payload = serializePayload(message);
      } catch (error) {
        callback?.(error instanceof Error ? error : new Error(String(error)));
        return false;
      }
      const header = Buffer.allocUnsafe(FRAME_HEADER_BYTES);
      header.writeUInt32BE(payload.length, 0);
      socket.cork();
      let ok = false;
      try {
        socket.write(header);
        ok = socket.write(payload, (error) => callback?.(error ?? null));
      } finally {
        socket.uncork();
      }
      return ok;
    },
    sendAndWait(message) {
      return new Promise<void>((resolve, reject) => {
        this.send(message, (error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
    close() {
      socket.end(() => socket.destroy());
    },
  };
}
