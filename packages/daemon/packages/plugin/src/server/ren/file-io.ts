export interface PositionalFileHandle {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ bytesRead: number }>;
}

export async function readExact(
  handle: PositionalFileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number | null,
): Promise<number> {
  if (length <= 0) return 0;
  let totalRead = 0;
  while (totalRead < length) {
    const readPosition = position === null ? null : position + totalRead;
    const { bytesRead } = await handle.read(
      buffer,
      offset + totalRead,
      length - totalRead,
      readPosition,
    );
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return totalRead;
}

export async function readSlice(
  handle: PositionalFileHandle,
  position: number | null,
  maxBytes: number,
): Promise<Buffer> {
  if (maxBytes <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(maxBytes);
  const bytesRead = await readExact(handle, buffer, 0, maxBytes, position);
  if (bytesRead === 0) return Buffer.alloc(0);
  return bytesRead === maxBytes ? buffer : buffer.subarray(0, bytesRead);
}
