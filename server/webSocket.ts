import crypto from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const KEY_RE = /^[A-Za-z0-9+/]{22}==$/;
const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;
const MAX_CONTROL_PAYLOAD = 125;
const MAX_FRAGMENTS = 256;
const MAX_BUFFERED_BYTES = 1024 * 1024;

export const WS_NORMAL = 1000;
const WS_PROTOCOL_ERROR = 1002;
const WS_INVALID_DATA = 1007;
const WS_TOO_LARGE = 1009;

interface WsHandlers {
  onMessage: (data: Buffer, binary: boolean) => void;
  onClose: () => void;
}

export interface WsConnection {
  sendText: (text: string) => void;
  close: (code?: number, reason?: string) => void;
  isOpen: () => boolean;
}

export function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  if (socket.writable)
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function header(req: http.IncomingMessage, name: string): string {
  const value = req.headers[name];
  return ((Array.isArray(value) ? value[0] : value) ?? "").trim();
}

function webSocketKey(req: http.IncomingMessage): string | null {
  if (req.method !== "GET") return null;
  if (header(req, "upgrade").toLowerCase() !== "websocket") return null;
  if (header(req, "sec-websocket-version") !== "13") return null;
  const key = header(req, "sec-websocket-key");
  return KEY_RE.test(key) ? key : null;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const head =
    length < 126 ? Buffer.alloc(2) : length < 0x10000 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | opcode;
  if (length < 126) head[1] = length;
  else if (length < 0x10000) {
    head[1] = 126;
    head.writeUInt16BE(length, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([head, payload]);
}

function validCloseCode(code: number): boolean {
  if (code >= 3000 && code < 5000) return true;
  return code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006;
}

function validUtf8(payload: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(payload);
    return true;
  } catch {
    return false;
  }
}

function truncateUtf8(text: string, maxBytes: number): Buffer {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf.readUInt8(end) & 0xc0) === 0x80) end--;
  return buf.subarray(0, end);
}

function closePayload(code: number, reason: string): Buffer {
  const text = truncateUtf8(reason, MAX_CONTROL_PAYLOAD - 2);
  const out = Buffer.alloc(2 + text.length);
  out.writeUInt16BE(code, 0);
  text.copy(out, 2);
  return out;
}

export function acceptWebSocket(
  req: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
  handlers: WsHandlers,
  maxMessageBytes: number,
): WsConnection | null {
  const key = webSocketKey(req);
  if (!key) {
    rejectUpgrade(socket, 400, "Bad Request");
    return null;
  }
  const accept = crypto
    .createHash("sha1")
    .update(key + ACCEPT_GUID)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );

  const maxInboundBytes = Math.max(MAX_BUFFERED_BYTES, maxMessageBytes + 1024);
  const oversizedHead = head.length > maxInboundBytes;
  let buffered: Buffer = !oversizedHead && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentBytes = 0;
  let fragmentBinary = false;
  let open = true;
  let closed = false;
  let destroyTimer: ReturnType<typeof setTimeout> | null = null;

  const write = (opcode: number, payload: Buffer) => {
    if (!open || !socket.writable) return;
    if (socket.writableLength > MAX_BUFFERED_BYTES) {
      open = false;
      socket.destroy();
      return;
    }
    socket.write(encodeFrame(opcode, payload));
  };

  const finish = () => {
    if (closed) return;
    closed = true;
    open = false;
    if (destroyTimer) clearTimeout(destroyTimer);
    destroyTimer = null;
    fragments = [];
    buffered = Buffer.alloc(0);
    handlers.onClose();
  };

  const close = (code = WS_NORMAL, reason = "") => {
    if (!open) return;
    write(OP_CLOSE, closePayload(code, reason));
    open = false;
    socket.end();
    if (!closed) {
      destroyTimer = setTimeout(() => socket.destroy(), 1000);
      destroyTimer.unref();
    }
  };

  const deliver = (opcode: number, payload: Buffer) => {
    if (opcode === OP_PING) {
      write(OP_PONG, payload);
      return;
    }
    if (opcode === OP_PONG) return;
    if (opcode === OP_CLOSE) {
      if (payload.length === 0) {
        close(WS_NORMAL);
        return;
      }
      if (payload.length === 1) {
        close(WS_PROTOCOL_ERROR);
        return;
      }
      const code = payload.readUInt16BE(0);
      if (!validCloseCode(code)) {
        close(WS_PROTOCOL_ERROR);
        return;
      }
      if (!validUtf8(payload.subarray(2))) {
        close(WS_INVALID_DATA);
        return;
      }
      close(code);
      return;
    }
    if (opcode === OP_TEXT && !validUtf8(payload)) {
      close(WS_INVALID_DATA);
      return;
    }
    handlers.onMessage(payload, opcode === OP_BINARY);
  };

  const parse = () => {
    while (buffered.length >= 2) {
      if (!open) return;
      const first = buffered.readUInt8(0);
      const second = buffered.readUInt8(1);
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (!masked || (first & 0x70) !== 0) {
        close(WS_PROTOCOL_ERROR);
        return;
      }
      const control = opcode >= OP_CLOSE;
      if (opcode > OP_PONG || (!control && opcode > OP_BINARY)) {
        close(WS_PROTOCOL_ERROR);
        return;
      }
      if (control && (!fin || length > MAX_CONTROL_PAYLOAD)) {
        close(WS_PROTOCOL_ERROR);
        return;
      }
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        const big = buffered.readBigUInt64BE(2);
        if ((big & (1n << 63n)) !== 0n) {
          close(WS_PROTOCOL_ERROR);
          return;
        }
        if (big > BigInt(maxMessageBytes)) {
          close(WS_TOO_LARGE);
          return;
        }
        length = Number(big);
        offset = 10;
      }
      if (!control && fragmentBytes + length > maxMessageBytes) {
        close(WS_TOO_LARGE);
        return;
      }
      if (buffered.length < offset + 4 + length) return;
      const mask = buffered.subarray(offset, offset + 4);
      const payload = Buffer.from(buffered.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) {
        payload[i] = payload.readUInt8(i) ^ mask.readUInt8(i & 3);
      }
      const rest = offset + 4 + length;
      buffered = rest < buffered.length ? buffered.subarray(rest) : Buffer.alloc(0);

      if (control) {
        deliver(opcode, payload);
        continue;
      }
      if (opcode === OP_CONTINUATION) {
        if (fragments.length === 0) {
          close(WS_PROTOCOL_ERROR);
          return;
        }
      } else {
        if (fragments.length > 0) {
          close(WS_PROTOCOL_ERROR);
          return;
        }
        fragmentBinary = opcode === OP_BINARY;
      }
      if (fragments.length >= MAX_FRAGMENTS) {
        close(WS_TOO_LARGE);
        return;
      }
      fragments.push(payload);
      fragmentBytes += payload.length;
      if (!fin) continue;
      const message =
        fragments.length === 1 && fragments[0] ? fragments[0] : Buffer.concat(fragments);
      fragments = [];
      fragmentBytes = 0;
      deliver(fragmentBinary ? OP_BINARY : OP_TEXT, message);
    }
  };

  socket.on("data", (chunk: Buffer) => {
    if (!open || oversizedHead) return;
    if (buffered.length + chunk.length > maxInboundBytes) {
      buffered = Buffer.alloc(0);
      close(WS_TOO_LARGE);
      return;
    }
    buffered = buffered.length > 0 ? Buffer.concat([buffered, chunk]) : chunk;
    parse();
  });
  socket.on("error", () => socket.destroy());
  socket.on("close", finish);
  socket.on("end", () => {
    open = false;
    socket.destroy();
  });

  queueMicrotask(() => {
    if (oversizedHead) {
      close(WS_TOO_LARGE);
      return;
    }
    parse();
  });

  return {
    sendText: (text) => write(OP_TEXT, Buffer.from(text, "utf8")),
    close,
    isOpen: () => open,
  };
}
