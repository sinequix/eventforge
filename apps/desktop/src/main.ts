import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createApprovalWatcher } from "./approvals.js";
import { createControlPlaneRequest, type ControlPlaneRequest } from "./control-plane.js";
import { DaemonPortInUseError, LocalMemoryDaemon } from "./local-daemon.js";
import { isAllowedNavigation, isSafeExternalUrl } from "./security.js";

const gotSingleInstanceLock = app.requestSingleInstanceLock();
let mainWindow: BrowserWindow | undefined;
let daemon: LocalMemoryDaemon | undefined;
let quitting = false;
let daemonUnavailable: string | undefined;
let approvalTimer: NodeJS.Timeout | undefined;
let notification: Notification | undefined;
const APPROVAL_POLL_MS = 15_000;
const controlPlaneUrl = process.env.EVENTFORGE_API_URL ?? "http://127.0.0.1:4310";
// Only the main process needs the token, so it is removed from the environment to avoid
// passing it on to renderer and helper processes.
const apiToken = process.env.EVENTFORGE_API_TOKEN;
delete process.env.EVENTFORGE_API_TOKEN;

function registerIpc(): ControlPlaneRequest {
  const request = createControlPlaneRequest({ baseUrl: controlPlaneUrl, token: apiToken });
  ipcMain.handle("eventforge:request", (_event, path: unknown, init: unknown) =>
    request(path, init),
  );
  return request;
}

function watchApprovals(request: ControlPlaneRequest): void {
  const poll = createApprovalWatcher({
    request,
    setBadge: (pending) => app.setBadgeCount(pending),
    notify: (content) => {
      if (!Notification.isSupported()) return;
      // Held so that the click handler is not collected with the notification.
      notification = new Notification(content);
      // A click opens the console and nothing else: it decides no approval.
      notification.on("click", () => void createWindow());
      notification.show();
    },
  });
  void poll();
  approvalTimer = setInterval(() => void poll(), APPROVAL_POLL_MS);
}

function rendererPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "console", "index.html")
    : join(import.meta.dirname, "..", "..", "console", "dist", "index.html");
}

async function createWindow(): Promise<void> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    return;
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 680,
    show: false,
    backgroundColor: "#080b14",
    title: "EventForge",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Keeps the preload from pointing the console at whatever holds the daemon port.
      additionalArguments: daemonUnavailable ? ["--eventforge-no-local-daemon"] : [],
    },
  });
  mainWindow = window;

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(url, devUrl, pathToFileURL(rendererPath()).toString())) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) void shell.openExternal(url);
    }
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = undefined;
  });

  if (devUrl) await window.loadURL(new URL("/console", devUrl).toString());
  else await window.loadFile(rendererPath());
}

async function start(): Promise<void> {
  const request = registerIpc();
  daemon = new LocalMemoryDaemon(join(app.getPath("userData"), "data"));
  try {
    await daemon.start();
  } catch (error) {
    if (!(error instanceof DaemonPortInUseError)) throw error;
    daemonUnavailable = error.message;
  }
  await createWindow();
  watchApprovals(request);
  // Not awaited: the warning must not hold up the app.
  if (daemonUnavailable)
    void dialog.showMessageBox({
      type: "warning",
      title: "EventForge",
      message: "The local memory service is not running.",
      detail: `${daemonUnavailable} Until you restart EventForge with the port free, other programs cannot read this app's local memory at http://127.0.0.1:4311. The console and its control plane connection are not affected.`,
    });
}

async function shutdown(): Promise<void> {
  if (quitting) return;
  quitting = true;
  clearInterval(approvalTimer);
  await daemon?.stop();
}

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => void createWindow());
  app
    .whenReady()
    .then(start)
    .catch(async (error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      await dialog.showMessageBox({
        type: "error",
        title: "EventForge could not start",
        message: "The local EventForge service failed to start.",
        detail,
      });
      app.quit();
    });
  app.on("activate", () => void createWindow());
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    void shutdown().finally(() => app.quit());
  });
}
