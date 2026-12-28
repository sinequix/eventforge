const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(value: ArrayBuffer | string): Promise<string> {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export async function verifyHmac(
  payload: ArrayBuffer,
  received: string,
  secret: string,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const normalized = received.startsWith("sha256=") ? received.slice(7) : received;
  if (!/^[a-f0-9]{64}$/i.test(normalized)) return false;
  const signature = Uint8Array.from(normalized.match(/.{2}/g) ?? [], (part) =>
    Number.parseInt(part, 16),
  );
  return crypto.subtle.verify("HMAC", key, signature, payload);
}

const fromBase64 = (value: string) =>
  Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

function masterKey(base64Key: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const rawKey = fromBase64(base64Key);
  if (rawKey.byteLength !== 32) throw new Error("Payload master key must decode to 32 bytes.");
  return crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, [usage]);
}

export async function encryptPayload(
  payload: ArrayBuffer,
  base64Key: string,
): Promise<{ body: ArrayBuffer; nonce: string }> {
  const key = await masterKey(base64Key, "encrypt");
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  return {
    body: await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, payload),
    nonce: toBase64(nonce),
  };
}

/**
 * Encrypts a short secret for a database column. `owner` names the row it belongs to
 * and is authenticated with it, so a value copied to another row does not decrypt.
 */
export async function encryptSecret(
  secret: string,
  base64Key: string,
  owner: string,
): Promise<{ ciphertext: string; nonce: string }> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(owner) },
    await masterKey(base64Key, "encrypt"),
    encoder.encode(secret),
  );
  return { ciphertext: toBase64(new Uint8Array(body)), nonce: toBase64(nonce) };
}

/** Throws when the value was changed, belongs to another owner or was made with another key. */
export async function decryptSecret(
  stored: { ciphertext: string; nonce: string },
  base64Key: string,
  owner: string,
): Promise<string> {
  const body = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(stored.nonce),
      additionalData: encoder.encode(owner),
    },
    await masterKey(base64Key, "decrypt"),
    fromBase64(stored.ciphertext),
  );
  return new TextDecoder().decode(body);
}
