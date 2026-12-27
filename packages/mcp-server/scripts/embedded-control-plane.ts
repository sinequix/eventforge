import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../../../apps/control-plane/src/app.js";
import { createStateSyncFromEnv } from "../../../apps/control-plane/src/state-sync.js";
import { startLocalGitHubWebhook } from "../../../apps/control-plane/src/local-github.js";
import { LocalRelayController } from "../../../apps/control-plane/src/local-relay.js";
import { createTunnelProvisionerFromEnv } from "../../../apps/control-plane/src/managed-tunnel.js";

const DEFAULT_API_URL = "http://127.0.0.1:4310";

function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

async function isEventForgeApi(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(new URL("/health", baseUrl), {
      signal: AbortSignal.timeout(750),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { service?: string };
    return body.service === "eventforge-control-plane";
  } catch {
    return false;
  }
}

export type EmbeddedControlPlane = {
  baseUrl: string;
  close: () => Promise<void>;
  started: boolean;
};

export async function ensureEmbeddedControlPlane(): Promise<EmbeddedControlPlane> {
  const baseUrl = process.env.EVENTFORGE_API_URL ?? DEFAULT_API_URL;
  process.env.EVENTFORGE_API_URL = baseUrl;

  if (await isEventForgeApi(baseUrl)) {
    return { baseUrl, close: async () => undefined, started: false };
  }

  const url = new URL(baseUrl);
  if (process.env.EVENTFORGE_AUTO_START === "false" || !isLoopback(url.hostname)) {
    return { baseUrl, close: async () => undefined, started: false };
  }
  if (url.protocol !== "http:") {
    throw new Error("Embedded EventForge requires a loopback HTTP API URL.");
  }

  const port = Number.parseInt(url.port || "4310", 10);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("EVENTFORGE_API_URL must contain a valid loopback port.");
  }

  const workdir = process.env.EVENTFORGE_CODEX_WORKDIR ?? process.cwd();
  process.env.EVENTFORGE_CODEX_WORKDIR = workdir;
  process.env.EVENTFORGE_RUNTIME_MODE = "local";
  process.env.EVENTFORGE_DEMO_MODE ??= "true";
  process.env.EVENTFORGE_RUNNER ??= "demo";
  process.env.EVENTFORGE_HOST = url.hostname === "localhost" ? "localhost" : "127.0.0.1";
  process.env.PORT = String(port);

  // stdout carries the MCP protocol, so every log line goes to stderr.
  const log = (object: Record<string, unknown>, message: string) =>
    console.error(
      message,
      object.err instanceof Error ? object.err.message : JSON.stringify(object),
    );
  // Same rule as the daemon: a configured durable store is used, or startup fails.
  const stateSync = createStateSyncFromEnv(process.env, { info: log, warn: log, error: log });
  const store = new EventForgeStore();
  if (stateSync) {
    await stateSync.hydrate(
      store,
      Number(process.env.EVENTFORGE_STATE_HYDRATE_TIMEOUT_MS ?? 60_000),
    );
  }

  const relayController = new LocalRelayController(() =>
    startLocalGitHubWebhook({
      rootDir: workdir,
      legacyRootDirs: [],
      originUrl: process.env.EVENTFORGE_LOCAL_TUNNEL_ORIGIN ?? baseUrl,
      log: (message) => app.log.info(message),
    }),
  );
  const app = await createApp({
    store,
    relayController,
    tunnelProvisioner: createTunnelProvisionerFromEnv(),
    stateStatus: stateSync ? () => stateSync.status() : undefined,
    deferStartup: true,
  });
  let listening = false;
  app.addHook("onClose", async () => {
    await relayController.close();
    // Never listened: the running instance owns the stored state and the spool.
    if (listening) await stateSync?.close();
  });
  try {
    await app.listen({ host: process.env.EVENTFORGE_HOST, port });
  } catch (error) {
    await app.close();
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    // Another client may have won the race; it answers 503 until it has started.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (await isEventForgeApi(baseUrl))
        return { baseUrl, close: async () => undefined, started: false };
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(
      `Port ${port} is in use and no healthy EventForge answers at ${baseUrl}. Stop the process that holds it or set EVENTFORGE_API_URL to a free loopback port.`,
      { cause: error },
    );
  }
  listening = true;
  stateSync?.attach(store);
  app.startEventForge();
  console.error(`EventForge started automatically at ${baseUrl}`);

  return { baseUrl, close: () => app.close(), started: true };
}

const SHUTDOWN_DEADLINE_MS = 8_000;
const PARENT_CHECK_MS = 1_000;

/**
 * Closes the control plane and ends the process on a signal, when the parent goes away
 * and, for stdio, when the client closes stdin. The MCP listeners would otherwise keep
 * the process alive as an orphan.
 */
export function closeEmbeddedControlPlaneOnExit(
  controlPlane: EmbeddedControlPlane,
  { stdio = false }: { stdio?: boolean } = {},
): void {
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(0), SHUTDOWN_DEADLINE_MS).unref();
    void controlPlane
      .close()
      .catch((error: unknown) => console.error("EventForge shutdown failed:", error))
      .finally(() => process.exit(0));
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  if (stdio) {
    process.stdin.once("end", close);
    process.stdin.once("close", close);
  }
  // Set EVENTFORGE_EXIT_WITH_PARENT=false to keep a deliberately detached server running.
  if (process.env.EVENTFORGE_EXIT_WITH_PARENT === "false") return;
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) close();
  }, PARENT_CHECK_MS).unref();
}
