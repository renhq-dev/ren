const EC_CODEWORDS = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const EC_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const MAX_VERSION = 10;
const FORMAT_LEVEL_M = 0;
const PAD_CODEWORDS = [0xec, 0x11];
const FINDER_LIKE = [
  [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1],
];

type Matrix = boolean[][];

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function alignmentCenters(version: number): number[] {
  if (version === 1) return [];
  const last = version * 4 + 10;
  return version < 7 ? [6, last] : [6, (6 + last) / 2, last];
}

function codewordCount(version: number): number {
  const alignments = alignmentCenters(version).length;
  let modules = (16 * version + 128) * version + 64;
  if (alignments > 0) modules -= (25 * alignments - 10) * alignments - 55;
  if (version >= 7) modules -= 36;
  return Math.floor(modules / 8);
}

const dataCodewordCount = (version: number) =>
  codewordCount(version) - (EC_CODEWORDS[version] ?? 0) * (EC_BLOCKS[version] ?? 0);

function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> bit) & 1) * a;
  }
  return product;
}

function generator(degree: number): number[] {
  const result = Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++)
      result[j] = multiply(result[j] ?? 0, root) ^ (result[j + 1] ?? 0);
    root = multiply(root, 2);
  }
  return result;
}

function errorCorrection(data: readonly number[], divisor: readonly number[]): number[] {
  const remainder = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ (remainder.shift() ?? 0);
    remainder.push(0);
    divisor.forEach(
      (coefficient, i) => (remainder[i] = (remainder[i] ?? 0) ^ multiply(coefficient, factor)),
    );
  }
  return remainder;
}

function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  const capacity = dataCodewordCount(version) * 8;
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let i = 0; bits.length < capacity; i++) push(PAD_CODEWORDS[i % 2] ?? 0, 8);
  return Array.from({ length: bits.length / 8 }, (_, i) =>
    Number.parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2),
  );
}

function interleave(data: readonly number[], version: number): number[] {
  const blockCount = EC_BLOCKS[version] ?? 1;
  const ecCount = EC_CODEWORDS[version] ?? 0;
  const divisor = generator(ecCount);
  const shortLength = Math.floor(data.length / blockCount);
  const shortBlocks = blockCount - (data.length % blockCount);
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < blockCount; i++) {
    const length = shortLength + (i < shortBlocks ? 0 : 1);
    blocks.push(data.slice(at, at + length));
    at += length;
  }
  const corrections = blocks.map((block) => errorCorrection(block, divisor));
  const column = (rows: readonly number[][], i: number): number[] =>
    rows.flatMap((row) => {
      const val = row[i];
      return val !== undefined ? [val] : [];
    });
  return [
    ...Array.from({ length: shortLength + 1 }, (_, i) => column(blocks, i)).flat(),
    ...Array.from({ length: ecCount }, (_, i) => column(corrections, i)).flat(),
  ];
}

function checkBits(value: number, length: number, divisor: number): number {
  let remainder = value;
  for (let i = 0; i < length; i++)
    remainder = (remainder << 1) ^ ((remainder >>> (length - 1)) * divisor);
  return (value << length) | remainder;
}

function drawFormat(modules: Matrix, fixed: Matrix, mask: number): void {
  const size = modules.length;
  const bits = checkBits((FORMAT_LEVEL_M << 3) | mask, 10, 0x537) ^ 0x5412;
  const set = (x: number, y: number, on: boolean) => {
    const modRow = modules[y];
    const fixRow = fixed[y];
    if (modRow) modRow[x] = on;
    if (fixRow) fixRow[x] = true;
  };
  for (let i = 0; i < 15; i++) {
    const on = ((bits >>> i) & 1) === 1;
    if (i < 6) set(8, i, on);
    else if (i < 8) set(8, i + 1, on);
    else if (i === 8) set(7, 8, on);
    else set(14 - i, 8, on);
    if (i < 8) set(size - 1 - i, 8, on);
    else set(8, size - 15 + i, on);
  }
  set(8, size - 8, true);
}

function drawFixed(version: number): { modules: Matrix; fixed: Matrix } {
  const size = version * 4 + 17;
  const grid = () => Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const modules = grid();
  const fixed = grid();
  const set = (x: number, y: number, on: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const modRow = modules[y];
    const fixRow = fixed[y];
    if (modRow) modRow[x] = on;
    if (fixRow) fixRow[x] = true;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const square = (cx: number, cy: number, radius: number, light: readonly number[]) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        set(cx + dx, cy + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
      }
    }
  };
  const finders: readonly [number, number][] = [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ];
  for (const [x, y] of finders) square(x, y, 4, [2, 4]);
  const centers = alignmentCenters(version);
  const last = centers.length - 1;
  centers.forEach((x, i) =>
    centers.forEach((y, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      square(x, y, 2, [1]);
    }),
  );
  if (version >= 7) {
    const bits = checkBits(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const on = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, on);
      set(b, a, on);
    }
  }
  drawFormat(modules, fixed, 0);
  return { modules, fixed };
}

function drawCodewords(modules: Matrix, fixed: Matrix, codewords: readonly number[]): void {
  const size = modules.length;
  let bit = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        const modRow = modules[y];
        if (!modRow || fixed[y]?.[x] || bit >= codewords.length * 8) continue;
        modRow[x] = (((codewords[bit >>> 3] ?? 0) >>> (7 - (bit & 7))) & 1) === 1;
        bit++;
      }
    }
  }
}

function penalty(modules: Matrix): number {
  const size = modules.length;
  let score = 0;
  let dark = 0;
  const lines = [...modules, ...modules.map((_, x) => modules.map((row) => row[x]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) {
        run++;
        continue;
      }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    for (let i = 0; i + 11 <= size; i++) {
      for (const pattern of FINDER_LIKE)
        if (pattern.every((on, j) => line[i + j] === (on === 1))) score += 40;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const on = modules[y]?.[x] ?? false;
      if (on) dark++;
      if (
        x + 1 < size &&
        y + 1 < size &&
        on === modules[y]?.[x + 1] &&
        on === modules[y + 1]?.[x] &&
        on === modules[y + 1]?.[x + 1]
      ) {
        score += 3;
      }
    }
  }
  return score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
}

const utf8Encoder = new TextEncoder();

export function encodeQr(text: string): Matrix {
  const bytes = utf8Encoder.encode(text);
  let version = 1;
  while (dataCodewordCount(version) * 8 < 4 + (version < 10 ? 8 : 16) + bytes.length * 8) {
    if (++version > MAX_VERSION) throw new RangeError("Text is too long for a QR code");
  }
  const { modules, fixed } = drawFixed(version);
  drawCodewords(modules, fixed, interleave(dataCodewords(bytes, version), version));
  const candidates = MASKS.map((mask, index) => {
    const masked = modules.map((row, y) =>
      row.map((on, x) => (fixed[y]?.[x] ? on : on !== mask(x, y))),
    );
    drawFormat(masked, fixed, index);
    return { masked, score: penalty(masked) };
  });
  return candidates.reduce((best, next) => (next.score < best.score ? next : best)).masked;
}

export function qrPath(modules: Matrix, quiet: number): string {
  return modules
    .flatMap((row, y) =>
      row.flatMap((on, x) => {
        if (!on || row[x - 1]) return [];
        let width = 1;
        while (row[x + width]) width++;
        return [`M${x + quiet} ${y + quiet}h${width}v1h-${width}z`];
      }),
    )
    .join("");
}
