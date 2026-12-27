import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { useOperations } from "./use-operations";

describe("per-operation busy state", () => {
  it("runs different operations together and never the same one twice", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    let operations!: ReturnType<typeof useOperations>;
    function Probe() {
      operations = useOperations();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));

    let finish!: () => void;
    const slow = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const other = vi.fn(async () => undefined);
    const repeat = vi.fn(async () => undefined);
    let first!: Promise<void>;
    await act(async () => {
      first = operations.run("action:1", slow);
      await operations.run("action:1", repeat);
      await operations.run("demo:github", other);
    });
    expect(repeat).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledOnce();
    expect(operations.isBusy("action:1")).toBe(true);

    await act(async () => {
      finish();
      await first;
    });
    expect(operations.isBusy("action:1")).toBe(false);
    act(() => root.unmount());
  });
});
