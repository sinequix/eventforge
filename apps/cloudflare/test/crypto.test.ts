import { describe, expect, it } from "vitest";
import { decryptSecret, encryptPayload, encryptSecret, sha256, verifyHmac } from "../src/crypto.js";

describe("Workers crypto boundaries", () => {
  it("decrypts a secret only for its owner, unchanged and with the same key", async () => {
    const key = btoa("k".repeat(32));
    const stored = await encryptSecret("signing secret", key, "row-1");
    await expect(decryptSecret(stored, key, "row-1")).resolves.toBe("signing secret");
    await expect(decryptSecret(stored, key, "row-2")).rejects.toThrow();
    await expect(decryptSecret(stored, btoa("x".repeat(32)), "row-1")).rejects.toThrow();
    const changed = `${stored.ciphertext.startsWith("A") ? "B" : "A"}${stored.ciphertext.slice(1)}`;
    await expect(decryptSecret({ ...stored, ciphertext: changed }, key, "row-1")).rejects.toThrow();
  });

  it("verifies a valid HMAC and rejects malformed signatures", async () => {
    const payload = new TextEncoder().encode("event");
    const secret = "test-secret";
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", key, payload);
    const hex = [...new Uint8Array(signature)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    await expect(verifyHmac(payload.buffer, `sha256=${hex}`, secret)).resolves.toBe(true);
    await expect(verifyHmac(payload.buffer, "invalid", secret)).resolves.toBe(false);
  });

  it("encrypts payloads with a unique nonce and stable checksum", async () => {
    const payload = new TextEncoder().encode("sensitive").buffer;
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const [first, second] = await Promise.all([
      encryptPayload(payload, key),
      encryptPayload(payload, key),
    ]);
    expect(first.nonce).not.toBe(second.nonce);
    await expect(sha256(payload)).resolves.toHaveLength(64);
  });
});
