import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnection, type SecretStorage } from "../src/settings.js";

const TOKEN = "sentinel-api-token-0123456789";
let directory = "";
let file = "";

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "eventforge-settings-"));
  file = join(directory, "connection.json");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function storage(available = true, backend = "gnome_libsecret"): SecretStorage {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    // Reversible and unlike the plain text, which is all these tests need.
    encryptString: (text) => Buffer.from([...Buffer.from(text)].map((byte) => byte ^ 0x5a)),
    decryptString: (data) => Buffer.from([...data].map((byte) => byte ^ 0x5a)).toString(),
  };
}

function connect(
  options: {
    env?: { url?: string; token?: string };
    secrets?: SecretStorage;
    platform?: string;
    fetch?: typeof fetch;
  } = {},
) {
  return createConnection({
    file,
    env: options.env ?? {},
    storage: options.secrets ?? storage(),
    platform: options.platform ?? "darwin",
    fetch: options.fetch,
  });
}

const enter = (url: string, token = "", forgetToken = false) => ({ url, token, forgetToken });

describe("connection settings", () => {
  it("saves the token encrypted, keeps it across starts and never shows it", () => {
    expect(connect().save(enter("https://plane.example/path", TOKEN))).toBeUndefined();
    expect(readFileSync(file, "utf8")).not.toContain("sentinel");
    const view = connect().view();
    expect(view).toMatchObject({
      source: "stored",
      url: "https://plane.example",
      hasToken: true,
      tokenSaved: true,
    });
    expect(JSON.stringify(view)).not.toContain("sentinel");
  });

  it.each([
    ["encryption is unavailable", storage(false), "darwin"],
    ["Linux only offers basic_text", storage(true, "basic_text"), "linux"],
  ])("does not save the token when %s, and says so", (_name, secrets, platform) => {
    const connection = connect({ secrets, platform });
    expect(connection.save(enter("https://plane.example", TOKEN))).toContain("was not saved");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ url: "https://plane.example" });
    expect(connection.view()).toMatchObject({ hasToken: true, tokenSaved: false });
    expect(connect({ secrets, platform }).view().hasToken).toBe(false);
  });

  it("drops the token when the address changes without a new one", () => {
    const connection = connect();
    connection.save(enter("https://plane.example", TOKEN));
    connection.save(enter("https://plane.example"));
    expect(connection.view().hasToken).toBe(true);
    expect(connection.save(enter("https://other.example"))).toContain("removed");
    expect(connect().view().hasToken).toBe(false);
  });

  it("refuses a token over plain HTTP to another host and changes nothing", () => {
    const connection = connect();
    expect(() => connection.save(enter("http://plane.example", TOKEN))).toThrow(/plain HTTP/);
    expect(connection.view()).toMatchObject({ source: "default", hasToken: false });
    expect(() => connection.save(enter("ftp://plane.example"))).toThrow(/http or https/);
  });

  it("takes both values from the environment, and ignores the saved token", async () => {
    connect().save(enter("https://plane.example", TOKEN));
    const send = vi.fn(async () => Response.json({}));
    const connection = connect({ env: { url: "https://other.example" }, fetch: send });
    expect(connection.view()).toMatchObject({ source: "environment", hasToken: false });
    await connection.request("/events", {});
    expect(send.mock.calls[0]).toMatchObject([expect.anything(), { headers: {} }]);
    expect(() => connection.save(enter("https://plane.example"))).toThrow(/environment/);
  });

  it("opens with a problem, not an error, on a damaged file", () => {
    writeFileSync(file, "not json");
    expect(connect().view()).toMatchObject({ source: "default", problem: expect.any(String) });
  });

  it.each([
    [200, 200, "connected"],
    [200, 401, "unauthorized"],
    [404, 200, "not_eventforge"],
    [200, 500, "refused"],
  ])("reports health %i and workflows %i as %s", async (health, workflows, state) => {
    const send = vi.fn(async (url: unknown) =>
      String(url).endsWith("/health")
        ? Response.json({ service: "eventforge-control-plane" }, { status: health })
        : Response.json([], { status: workflows }),
    );
    expect((await connect({ fetch: send as typeof fetch }).status()).state).toBe(state);
  });

  it("reports an unreachable plane, and an environment it must refuse", async () => {
    const send = vi.fn(async () => Promise.reject(new Error("refused")));
    expect((await connect({ fetch: send }).status()).state).toBe("unreachable");
    const refused = connect({ env: { url: "http://plane.example", token: TOKEN }, fetch: send });
    expect((await refused.status()).state).toBe("invalid");
    await expect(refused.request("/events", {})).rejects.toThrow(/plain HTTP/);
  });
});
