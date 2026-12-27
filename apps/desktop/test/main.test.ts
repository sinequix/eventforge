import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  port: 0,
  startError: undefined as Error | undefined,
  userData: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: [] as Array<{ webPreferences: { additionalArguments?: string[] } }>,
  showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 0 })),
  quit: vi.fn(),
  setBadgeCount: vi.fn(),
  notifications: [] as Array<{ content: unknown; click?: () => void }>,
  actions: [] as unknown[],
  instance: undefined as object | undefined,
}));

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    getPath: () => state.userData,
    on: (name: string, handler: (...args: unknown[]) => unknown) =>
      state.handlers.set(name, handler),
    quit: state.quit,
    setBadgeCount: state.setBadgeCount,
    name: "EventForge",
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: (template: unknown) => template },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
  Notification: class {
    static isSupported = () => true;
    record: (typeof state.notifications)[number];
    constructor(content: unknown) {
      this.record = { content };
      state.notifications.push(this.record);
    }
    on = (_name: string, handler: () => void) => {
      this.record.click = handler;
    };
    show = vi.fn();
  },
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      send: vi.fn(),
      isLoading: () => false,
    };
    show = vi.fn();
    once = vi.fn();
    on = vi.fn();
    loadFile = vi.fn(async () => {});
    loadURL = vi.fn(async () => {});
    isDestroyed = () => false;
    constructor(options: (typeof state.windows)[number]) {
      state.windows.push(options);
      state.instance = this;
    }
  },
  dialog: { showMessageBox: state.showMessageBox },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, handler),
  },
  shell: { openExternal: vi.fn() },
}));

vi.mock("../src/local-daemon.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/local-daemon.js")>();
  return {
    ...real,
    LocalMemoryDaemon: class extends real.LocalMemoryDaemon {
      override async start() {
        if (state.startError) throw state.startError;
        return super.start(state.port);
      }
    },
  };
});

let other: Server | undefined;
let otherRequests = 0;

beforeEach(() => {
  vi.resetModules();
  state.port = 0;
  state.startError = undefined;
  state.userData = mkdtempSync(join(tmpdir(), "eventforge-main-"));
  state.windows.length = 0;
  state.handlers.clear();
  state.showMessageBox.mockClear();
  state.quit.mockClear();
  state.setBadgeCount.mockClear();
  state.notifications.length = 0;
  state.actions = [];
  otherRequests = 0;
  // The approval watcher must not reach a real control plane.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(state.actions)),
  );
});

afterEach(async () => {
  // Quitting runs the real shutdown, which must finish even if the daemon never started.
  const event = { preventDefault: vi.fn() };
  state.quit.mockClear();
  state.handlers.get("before-quit")?.(event);
  await vi.waitFor(() => expect(state.quit).toHaveBeenCalled());
  other?.close();
  other = undefined;
  rmSync(state.userData, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function occupyPort(): Promise<void> {
  const server = createServer((_request, response) => {
    otherRequests += 1;
    response.end();
  });
  other = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.port = (server.address() as AddressInfo).port;
}

describe("desktop startup", () => {
  it("opens with a warning when the local daemon port is taken", async () => {
    await occupyPort();
    await import("../src/main.js");
    await vi.waitFor(() => expect(state.showMessageBox).toHaveBeenCalled());
    expect(state.windows).toHaveLength(1);
    expect(state.showMessageBox.mock.calls[0]?.at(-1)).toMatchObject({
      type: "warning",
      message: "The local memory service is not running.",
      detail: expect.stringContaining(`port ${state.port} is already in use`),
    });
    expect(state.quit).not.toHaveBeenCalled();
    expect(state.windows[0]?.webPreferences.additionalArguments).toEqual([
      "--eventforge-control-plane=http://127.0.0.1:4310",
      "--eventforge-no-local-daemon",
    ]);
    expect(otherRequests).toBe(0);
    expect(other?.listening).toBe(true);
  });

  it("opens without a warning when the daemon starts", async () => {
    await import("../src/main.js");
    await vi.waitFor(() => expect(state.windows).toHaveLength(1));
    expect(state.windows[0]?.webPreferences.additionalArguments).toEqual([
      "--eventforge-control-plane=http://127.0.0.1:4310",
    ]);
    expect(state.showMessageBox).not.toHaveBeenCalled();
  });

  it("answers the settings channels only to the settings window", async () => {
    await import("../src/main.js");
    await vi.waitFor(() => expect(state.windows).toHaveLength(1));
    const consoleContents = (state.instance as { webContents: unknown }).webContents;
    for (const channel of ["eventforge:settings:read", "eventforge:settings:save"])
      await expect(
        (async () => state.handlers.get(channel)?.({ sender: consoleContents }, {}))(),
      ).rejects.toThrow("Not allowed.");
  });

  it("announces a new approval, and a click only shows the console", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await import("../src/main.js");
    await vi.waitFor(() => expect(state.setBadgeCount).toHaveBeenCalledWith(0));
    const id = "00000000-0000-4000-8000-000000000001";
    state.actions = [{ id, status: "pending", title: "Open a PR" }];
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() => expect(state.notifications).toHaveLength(1));
    expect(state.setBadgeCount).toHaveBeenLastCalledWith(1);
    const requests = vi.mocked(fetch).mock.calls.length;
    state.windows.length = 0;
    const focus = vi.fn();
    Object.assign(state.instance ?? {}, { focus, isMinimized: () => false });
    state.notifications[0]?.click?.();
    expect(focus).toHaveBeenCalled();
    const { webContents } = state.instance as { webContents: { send: ReturnType<typeof vi.fn> } };
    await vi.waitFor(() =>
      expect(webContents.send.mock.calls).toEqual([["eventforge:open-proposal", id]]),
    );
    expect(vi.mocked(fetch).mock.calls).toHaveLength(requests);
  });

  it("still fails on any other startup error", async () => {
    state.startError = new Error("disk is read-only");
    await import("../src/main.js");
    await vi.waitFor(() => expect(state.quit).toHaveBeenCalled());
    expect(state.windows).toHaveLength(0);
    expect(state.showMessageBox.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      detail: "disk is read-only",
    });
  });
});
