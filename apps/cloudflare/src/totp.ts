// Time-based one-time codes (RFC 6238), as authenticator apps implement them.

export const TOTP_PERIOD_MS = 30_000;
const TOTP_DIGITS = 6;
/** Steps accepted before and after the current one, for clocks that drift. */
const TOTP_WINDOW = 1;
/** The RFC 4648 alphabet, which authenticator apps expect. */
export const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let buffer = 0;
  let bits = 0;
  let text = "";
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += BASE32[(buffer >> bits) & 31];
    }
  }
  return bits > 0 ? text + BASE32[(buffer << (5 - bits)) & 31] : text;
}

export function base32Decode(text: string): Uint8Array {
  let buffer = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const character of text) {
    const value = BASE32.indexOf(character);
    if (value < 0) throw new Error("not base32");
    buffer = ((buffer << 5) | value) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

export function totpStep(at: number): number {
  return Math.floor(at / TOTP_PERIOD_MS);
}

export async function totpCode(
  secret: Uint8Array,
  step: number,
  digits = TOTP_DIGITS,
): Promise<string> {
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(step));
  const key = await crypto.subtle.importKey(
    "raw",
    secret as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, counter.buffer));
  const offset = mac.getUint8(mac.byteLength - 1) & 0xf;
  const value = mac.getUint32(offset) & 0x7fffffff;
  return String(value % 10 ** digits).padStart(digits, "0");
}

/**
 * The step this code belongs to, or undefined. Only steps after `lastStep` count,
 * which is what makes a code work once.
 */
export async function matchTotpStep(
  secret: string,
  code: string,
  at: number,
  lastStep: number,
): Promise<number | undefined> {
  const key = base32Decode(secret);
  const current = totpStep(at);
  let matched: number | undefined;
  // Every step is computed, so the time taken does not say which one matched.
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step += 1) {
    const same = (await totpCode(key, step)) === code;
    if (same && step > lastStep) matched ??= step;
  }
  return matched;
}

export function otpauthUrl(secret: string, account: string): string {
  const label = `EventForge:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=EventForge&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_MS / 1000}`;
}
