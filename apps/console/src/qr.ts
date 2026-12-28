// A QR code (ISO/IEC 18004), drawn locally so that an authenticator secret is
// never handed to another service. Byte mode, error correction level L,
// versions 1 to 10, which hold 271 bytes: more than an otpauth link needs.

// Per version, from 1: error correction codewords per block, blocks, and all codewords.
const EC_PER_BLOCK = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ALIGNMENT = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

/** Multiplication in GF(256) with the polynomial QR uses. */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> bit) & 1) * a;
  }
  return product;
}

/** The Reed-Solomon error correction codewords for one block. */
export function errorCorrection(data: number[], length: number): number[] {
  // The generator polynomial, without its leading 1.
  const generator = new Array<number>(length).fill(0);
  generator[length - 1] = 1;
  let root = 1;
  for (let i = 0; i < length; i += 1) {
    for (let j = 0; j < length; j += 1)
      generator[j] = multiply(generator[j]!, root) ^ (generator[j + 1] ?? 0);
    root = multiply(root, 2);
  }
  const remainder = new Array<number>(length).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    for (let i = 0; i < length; i += 1) remainder[i]! ^= multiply(generator[i]!, factor);
  }
  return remainder;
}

/** `value` followed by the remainder that protects it (BCH code). */
function protect(value: number, generator: number, bits: number): number {
  let remainder = value;
  for (let i = 0; i < bits; i += 1)
    remainder = (remainder << 1) ^ ((remainder >>> (bits - 1)) * generator);
  return (value << bits) | remainder;
}

/** The 15 format bits for level L and a mask pattern. */
export const formatBits = (mask: number) => protect(0b01000 | mask, 0x537, 10) ^ 0x5412;
/** The 18 version bits, used from version 7. */
export const versionBits = (version: number) => protect(version, 0x1f25, 12);

const dataLength = (version: number) =>
  CODEWORDS[version - 1]! - EC_PER_BLOCK[version - 1]! * BLOCKS[version - 1]!;

function codewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const append = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  const capacity = dataLength(version);
  append(0b0100, 4);
  append(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) append(byte, 8);
  append(0, Math.min(4, capacity * 8 - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(Number.parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 236; data.length < capacity; pad ^= 236 ^ 17) data.push(pad);

  // Split into blocks, the longer ones last, then interleave them.
  const count = BLOCKS[version - 1]!;
  const blocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < count; i += 1) {
    const length = Math.floor(capacity / count) + (i >= count - (capacity % count) ? 1 : 0);
    blocks.push(data.slice(offset, (offset += length)));
  }
  const checks = blocks.map((block) => errorCorrection(block, EC_PER_BLOCK[version - 1]!));
  const interleave = (parts: number[][]) =>
    Array.from({ length: Math.max(...parts.map((part) => part.length)) }, (_, i) =>
      parts.flatMap((part) => (i < part.length ? [part[i]!] : [])),
    ).flat();
  return [...interleave(blocks), ...interleave(checks)];
}

const MASKS: Array<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a symbol is to read; the mask with the lowest score is used. */
function penalty(modules: boolean[][]): number {
  const size = modules.length;
  const lines = [...modules, ...modules.map((_, x) => modules.map((row) => row[x]!))];
  let score = 0;
  for (const line of lines) {
    const text = line.map(Number).join("");
    for (const run of text.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
    score += 40 * (text.match(/(?=10111010000|00001011101)/g) ?? []).length;
  }
  let dark = 0;
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) {
      const color = modules[y]![x]!;
      dark += Number(color);
      if (
        x + 1 < size &&
        y + 1 < size &&
        modules[y]![x + 1] === color &&
        modules[y + 1]![x] === color &&
        modules[y + 1]![x + 1] === color
      )
        score += 3;
    }
  return score + 10 * Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5);
}

/** Rows of modules, true for dark. Undefined when the text is too long. */
export function qrModules(text: string): boolean[][] | undefined {
  const bytes = new TextEncoder().encode(text);
  const version = CODEWORDS.findIndex(
    (_, i) => bytes.length + (i + 1 < 10 ? 2 : 3) <= dataLength(i + 1),
  );
  if (version < 0) return undefined;
  return draw(codewords(bytes, version + 1), version + 1);
}

function draw(data: number[], version: number): boolean[][] {
  const size = 17 + 4 * version;
  const grid = () => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const modules = grid();
  // Set for the fixed patterns, which carry no data and are not masked.
  const fixed = grid();
  const set = (x: number, y: number, dark: boolean) => {
    modules[y]![x] = dark;
    fixed[y]![x] = true;
  };

  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // Finder patterns with their light separators.
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const)
    for (let dy = -4; dy <= 4; dy += 1)
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, ring !== 2 && ring !== 4);
      }
  const centres = ALIGNMENT[version - 1]!;
  const last = centres.length - 1;
  centres.forEach((cx, i) =>
    centres.forEach((cy, j) => {
      // Three corners hold finder patterns.
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy += 1)
        for (let dx = -2; dx <= 2; dx += 1)
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }),
  );
  const format = (mask: number) => {
    const bits = formatBits(mask);
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }

  // Data fills two columns at a time, from the right, alternately up and down.
  let index = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (fixed[y]![x]) continue;
        modules[y]![x] = (((data[index >>> 3] ?? 0) >>> (7 - (index & 7))) & 1) === 1;
        index += 1;
      }
    }
    upward = !upward;
  }

  const masked = (mask: number) => {
    format(mask);
    return modules.map((row, y) =>
      row.map((dark, x) => dark !== (!fixed[y]![x] && MASKS[mask]!(x, y))),
    );
  };
  return MASKS.map((_, mask) => masked(mask)).reduce((best, next) =>
    penalty(next) < penalty(best) ? next : best,
  );
}
