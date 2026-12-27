import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createControlPlaneRequest, type ControlPlaneRequest } from "./control-plane.js";

export const DEFAULT_URL = "http://127.0.0.1:4310";
const PROBE_TIMEOUT_MS = 5_000;

/** The part of Electron `safeStorage` this module needs. */
export interface SecretStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?(): string;
}

/** What the settings window may know. It never carries the token. */
export interface ConnectionView {
  source: "environment" | "stored" | "default";
  url: string;
  hasToken: boolean;
  tokenSaved: boolean;
  canSaveToken: boolean;
  problem?: string;
}

export interface ConnectionStatus {
  state: "connected" | "unauthorized" | "unreachable" | "not_eventforge" | "refused" | "invalid";
  message: string;
}

export interface ConnectionOptions {
  file: string;
  env: { url?: string; token?: string };
  storage: SecretStorage;
  platform: string;
  fetch?: typeof fetch;
}

export interface Connection {
  /** Follows the current settings, so holders need not be rebuilt after a save. */
  request: ControlPlaneRequest;
  view(): ConnectionView;
  status(): Promise<ConnectionStatus>;
  /** Returns a note for the user. Throws, changing nothing, when the input is refused. */
  save(input: unknown): string | undefined;
}

interface State {
  source: ConnectionView["source"];
  url: string;
  token?: string;
  tokenSaved: boolean;
  problem?: string;
  send?: ControlPlaneRequest;
}

export function canEncrypt(storage: SecretStorage, platform: string): boolean {
  if (!storage.isEncryptionAvailable()) return false;
  if (platform !== "linux") return true;
  // `basic_text` encrypts with a password built into Electron, which protects nothing.
  const backend = storage.getSelectedStorageBackend?.();
  return backend !== undefined && backend !== "basic_text" && backend !== "unknown";
}

/** Without credentials, path or query: safe to show and to hand to the console. */
function originOf(url: string): string {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? "" : origin;
  } catch {
    return "";
  }
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : "The settings could not be used.";
  return message
    .replace("EVENTFORGE_API_URL", "The control plane URL")
    .replace("EVENTFORGE_API_TOKEN", "The token");
}

function parseInput(input: unknown): { url: string; token: string; forgetToken: boolean } {
  const { url, token, forgetToken } = (input ?? {}) as Record<string, unknown>;
  if (
    typeof url !== "string" ||
    typeof token !== "string" ||
    typeof forgetToken !== "boolean" ||
    url.length > 2_048 ||
    token.length > 8_192
  )
    throw new Error("Invalid connection settings.");
  return { url: url.trim(), token: token.trim(), forgetToken };
}

async function probe(request: ControlPlaneRequest): Promise<ConnectionStatus> {
  const health = await request("/health", {});
  let service: unknown;
  try {
    service = (JSON.parse(health.body) as { service?: unknown } | null)?.service;
  } catch {
    service = undefined;
  }
  if (!health.ok || service !== "eventforge-control-plane")
    return {
      state: "not_eventforge",
      message: "Something answered, but it is not an EventForge control plane.",
    };
  // `/health` is public, so a protected route tells whether the token is accepted.
  const response = await request("/workflows", {});
  if (response.ok) return { state: "connected", message: "Connected to the control plane." };
  if (response.status === 401 || response.status === 403)
    return {
      state: "unauthorized",
      message: "Unauthorized: the control plane needs a token, or does not accept this one.",
    };
  return { state: "refused", message: `The control plane answered HTTP ${response.status}.` };
}

export function createConnection(options: ConnectionOptions): Connection {
  const { file, env, storage, platform } = options;
  const create = (baseUrl: string, token?: string) =>
    createControlPlaneRequest({ baseUrl, token, fetch: options.fetch });

  function build(state: Omit<State, "send">): State {
    try {
      return { ...state, send: create(state.url, state.token) };
    } catch (error) {
      return { ...state, problem: describe(error) };
    }
  }

  function load(): State {
    // One source for both values: a saved token must not follow a URL set elsewhere.
    const url = env.url?.trim();
    const token = env.token?.trim();
    if (url || token) {
      try {
        const send = create(url || DEFAULT_URL, token);
        return { source: "environment", url: url || DEFAULT_URL, token, tokenSaved: false, send };
      } catch (error) {
        return {
          source: "environment",
          url: url || DEFAULT_URL,
          token,
          tokenSaved: false,
          problem: error instanceof Error ? error.message : describe(error),
        };
      }
    }
    const fallback = { source: "default", url: DEFAULT_URL, tokenSaved: false } as const;
    let stored: { url?: unknown; token?: unknown };
    try {
      stored = JSON.parse(readFileSync(file, "utf8")) as typeof stored;
      if (typeof stored?.url !== "string") throw new Error("no URL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return build(fallback);
      return build({
        ...fallback,
        problem: "The saved connection settings could not be read. Save them again.",
      });
    }
    const state = { source: "stored", url: stored.url, tokenSaved: false } as const;
    if (typeof stored.token !== "string") return build(state);
    try {
      if (!canEncrypt(storage, platform)) throw new Error("no encryption");
      const saved = storage.decryptString(Buffer.from(stored.token, "base64"));
      return build({ ...state, token: saved, tokenSaved: true });
    } catch {
      return build({
        ...state,
        problem: "The saved token cannot be decrypted on this system. Enter it again.",
      });
    }
  }

  let current = load();

  const request: ControlPlaneRequest = async (path, init) => {
    if (!current.send) throw new Error(current.problem);
    return current.send(path, init);
  };

  return {
    request,
    view: () => ({
      source: current.source,
      url: originOf(current.url),
      hasToken: Boolean(current.token),
      tokenSaved: current.tokenSaved,
      canSaveToken: canEncrypt(storage, platform),
      problem: current.problem,
    }),
    async status() {
      if (!current.send)
        return { state: "invalid", message: current.problem ?? "The settings cannot be used." };
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          probe(current.send),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("timeout")), PROBE_TIMEOUT_MS);
          }),
        ]);
      } catch {
        return {
          state: "unreachable",
          message:
            "Unreachable: check the address and that the control plane is running at that address.",
        };
      } finally {
        clearTimeout(timer);
      }
    },
    save(input) {
      if (current.source === "environment")
        throw new Error("These settings come from the environment that started EventForge.");
      const entered = parseInput(input);
      let url: string;
      let token: string | undefined;
      let send: ControlPlaneRequest;
      let sameOrigin: boolean;
      try {
        create(entered.url); // Refuses anything that is not a plain http(s) URL.
        url = originOf(entered.url);
        sameOrigin = url === originOf(current.url);
        // A token belongs to the address it was entered for.
        token =
          entered.token || (!entered.forgetToken && sameOrigin ? current.token : undefined) || "";
        token = token || undefined;
        send = create(url, token); // Refuses a token over plain HTTP to another host.
      } catch (error) {
        throw new Error(describe(error));
      }
      const encrypted =
        token && canEncrypt(storage, platform)
          ? storage.encryptString(token).toString("base64")
          : undefined;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ url, token: encrypted }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
      const dropped = current.token && !token && !sameOrigin && !entered.forgetToken;
      current = { source: "stored", url, token, tokenSaved: Boolean(encrypted), send };
      if (token && !encrypted)
        return "This system cannot encrypt, so the token was not saved. It is used until you quit.";
      if (dropped) return "The address changed, so the previous token was removed.";
      return undefined;
    },
  };
}
