// A sandboxed preload runs as a plain script: no ESM, and only `require("electron")`.
// This file therefore has no import or export statement, which keeps the compiled
// preload.cjs identical in form.
{
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

  const prefix = "--eventforge-control-plane=";
  const controlPlane = process.argv.find((argument) => argument.startsWith(prefix));

  // Listens from the start, so a click that arrives before the console subscribes is kept.
  const proposalId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  let listener: ((id: string) => void) | undefined;
  let waiting: string | undefined;
  ipcRenderer.on("eventforge:open-proposal", (_event, id: unknown) => {
    if (typeof id !== "string" || !proposalId.test(id)) return;
    if (listener) listener(id);
    else waiting = id;
  });

  contextBridge.exposeInMainWorld(
    "eventforgeDesktop",
    Object.freeze({
      // Empty when the daemon did not start: its port then belongs to another process.
      localDaemonUrl: process.argv.includes("--eventforge-no-local-daemon")
        ? ""
        : "http://127.0.0.1:4311",
      controlPlaneUrl: controlPlane?.slice(prefix.length) || "http://127.0.0.1:4310",
      platform: process.platform,
      /** One listener at a time. Returns the function that removes it. */
      onOpenProposal: (next: (id: string) => void) => {
        if (typeof next !== "function") return () => {};
        listener = next;
        const pending = waiting;
        waiting = undefined;
        if (pending) next(pending);
        return () => {
          if (listener === next) listener = undefined;
        };
      },
      request: (
        path: string,
        init: { method?: string; body?: string; headers?: Record<string, string> },
      ) => ipcRenderer.invoke("eventforge:request", path, init),
    }),
  );
}
