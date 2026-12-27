import { describe, expect, it, vi } from "vitest";
import { runPreload } from "./preload-sandbox.js";

describe("settings preload", () => {
  it("loads as a plain script and exposes nothing to the page", () => {
    const addEventListener = vi.fn();
    const exposeInMainWorld = vi.fn();
    runPreload(
      "settings-preload",
      { contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke: vi.fn() } },
      { window: { addEventListener } },
    );
    expect(addEventListener).toHaveBeenCalledWith("DOMContentLoaded", expect.any(Function));
    expect(exposeInMainWorld).not.toHaveBeenCalled();
  });
});
