// A sandboxed preload runs as a plain script: no ESM, and only `require("electron")`.
// This file therefore has no import or export statement, which keeps the compiled
// preload.cjs identical in form.
{
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

  contextBridge.exposeInMainWorld(
    "eventforgeDesktop",
    Object.freeze({
      // Empty when the daemon did not start: its port then belongs to another process.
      localDaemonUrl: process.argv.includes("--eventforge-no-local-daemon")
        ? ""
        : "http://127.0.0.1:4311",
      controlPlaneUrl: process.env.EVENTFORGE_API_URL ?? "http://127.0.0.1:4310",
      platform: process.platform,
      request: (
        path: string,
        init: { method?: string; body?: string; headers?: Record<string, string> },
      ) => ipcRenderer.invoke("eventforge:request", path, init),
    }),
  );
}
