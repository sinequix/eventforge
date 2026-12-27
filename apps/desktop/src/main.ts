import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createApprovalWatcher } from "./approvals.js";
import type { ControlPlaneRequest } from "./control-plane.js";
import { DaemonPortInUseError, LocalMemoryDaemon } from "./local-daemon.js";
import { isAllowedNavigation, isSafeExternalUrl } from "./security.js";
import { SETTINGS_PAGE_URL } from "./settings-page.js";
import { createConnection, type Connection } from "./settings.js";

const gotSingleInstanceLock = app.requestSingleInstanceLock();
let mainWindow: BrowserWindow | undefined;
let settingsWindow: BrowserWindow | undefined;
let connection: Connection | undefined;
let daemon: LocalMemoryDaemon | undefined;
let quitting = false;
let daemonUnavailable: string | undefined;
let approvalTimer: NodeJS.Timeout | undefined;
let notification: Notification | undefined;
const APPROVAL_POLL_MS = 15_000;
// Proposal ids are UUIDs. Anything else from the control plane is not passed on.
const PROPOSAL_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Only the main process needs the token, so it is removed from the environment to avoid
// passing it on to renderer and helper processes.
const apiToken = process.env.EVENTFORGE_API_TOKEN;
delete process.env.EVENTFORGE_API_TOKEN;

/** Only the settings window may read or change the connection: the console must not. */
function fromSettingsWindow(event: IpcMainInvokeEvent): Connection {
  if (!connection || !settingsWindow || event.sender !== settingsWindow.webContents)
    throw new Error("Not allowed.");
  return connection;
}

async function settingsAnswer(current: Connection, extra: { note?: string; error?: string } = {}) {
  return { view: current.view(), status: await current.status(), ...extra };
}

function registerIpc(current: Connection): void {
  ipcMain.handle("eventforge:request", (_event, path: unknown, init: unknown) =>
    current.request(path, init),
  );
  ipcMain.handle("eventforge:settings:read", (event) => settingsAnswer(fromSettingsWindow(event)));
  ipcMain.handle("eventforge:settings:save", async (event, input: unknown) => {
    const allowed = fromSettingsWindow(event);
    let note: string | undefined;
    try {
      note = allowed.save(input);
    } catch (error) {
      return settingsAnswer(allowed, {
        error: error instanceof Error ? error.message : "The settings were not saved.",
      });
    }
    // The other plane has its own approvals, and the console keeps data of the old one.
    clearInterval(approvalTimer);
    app.setBadgeCount(0);
    watchApprovals(allowed.request);
    await reloadConsole();
    settingsWindow?.focus();
    return settingsAnswer(allowed, { note });
  });
}

function watchApprovals(request: ControlPlaneRequest): void {
  const poll = createApprovalWatcher({
    request,
    setBadge: (pending) => app.setBadgeCount(pending),
    notify: ({ title, body, proposalId }) => {
      if (!Notification.isSupported()) return;
      // Held so that the click handler is not collected with the notification.
      notification = new Notification({ title, body });
      // A click shows the proposal and nothing else: it decides no approval.
      notification.on("click", () => void openProposal(proposalId));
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
      additionalArguments: [
        // The origin only: never a credential or the token.
        `--eventforge-control-plane=${connection?.view().url ?? ""}`,
        // Keeps the preload from pointing the console at whatever holds the daemon port.
        ...(daemonUnavailable ? ["--eventforge-no-local-daemon"] : []),
      ],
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

/** Shows the console and asks it to open one proposal. */
async function openProposal(proposalId: string): Promise<void> {
  await createWindow();
  const window = mainWindow;
  if (!window) return;
  window.show();
  if (!PROPOSAL_ID.test(proposalId)) return;
  const send = () => window.webContents.send("eventforge:open-proposal", proposalId);
  // The preload keeps the id until the console subscribes, but it must be loaded first.
  if (window.webContents.isLoading()) window.webContents.once("did-finish-load", send);
  else send();
}

/** A new window, because the preload reads the control plane address when it is created. */
async function reloadConsole(): Promise<void> {
  const previous = mainWindow;
  if (!previous || previous.isDestroyed()) return;
  mainWindow = undefined;
  // Created first, so that closing the old one never leaves the app without a window.
  await createWindow();
  previous.destroy();
}

async function openSettings(): Promise<void> {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  const window = new BrowserWindow({
    width: 560,
    height: 560,
    title: "EventForge connection",
    backgroundColor: "#080b14",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, "settings-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  settingsWindow = window;
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.on("closed", () => {
    if (settingsWindow === window) settingsWindow = undefined;
  });
  await window.loadURL(SETTINGS_PAGE_URL);
}

function setMenu(): void {
  const settings: MenuItemConstructorOptions = {
    label: "Connection Settings…",
    accelerator: "CmdOrCtrl+,",
    click: () => void openSettings(),
  };
  const first: MenuItemConstructorOptions =
    process.platform === "darwin"
      ? {
          label: app.name,
          submenu: [
            { role: "about" },
            { type: "separator" },
            settings,
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        }
      : { label: "File", submenu: [settings, { type: "separator" }, { role: "quit" }] };
  // Replacing the default menu drops copy and paste unless the edit menu is kept.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      first,
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

/** Settings open on their own only for what they alone can fix. */
async function openSettingsIfNeeded(current: Connection): Promise<void> {
  const { state } = await current.status();
  if (state === "unauthorized" || state === "invalid" || current.view().problem)
    await openSettings();
}

async function start(): Promise<void> {
  connection = createConnection({
    file: join(app.getPath("userData"), "connection.json"),
    env: { url: process.env.EVENTFORGE_API_URL, token: apiToken },
    storage: safeStorage,
    platform: process.platform,
  });
  registerIpc(connection);
  setMenu();
  daemon = new LocalMemoryDaemon(join(app.getPath("userData"), "data"));
  try {
    await daemon.start();
  } catch (error) {
    if (!(error instanceof DaemonPortInUseError)) throw error;
    daemonUnavailable = error.message;
  }
  await createWindow();
  watchApprovals(connection.request);
  // Not awaited: neither the check nor the warning may hold up the app.
  void openSettingsIfNeeded(connection);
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
