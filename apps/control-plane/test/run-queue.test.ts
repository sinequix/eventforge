import { describe, expect, it, vi } from "vitest";
import { RunQueue } from "../src/run-queue.js";

function harness(concurrency: number, perWorkspace: number) {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const queue = new RunQueue({ concurrency, perWorkspace, queueLimit: 10, onError: vi.fn() });
  const submit = (name: string) =>
    queue.submit(name[0]!, () => {
      started.push(name);
      return new Promise<void>((resolve) => finish.set(name, resolve));
    });
  const complete = async (name: string) => {
    finish.get(name)!();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { queue, started, submit, complete };
}

describe("run queue", () => {
  it("serves waiting workspaces in turn", async () => {
    const { started, submit, complete } = harness(1, 1);
    for (const name of ["a1", "a2", "a3", "b1"]) submit(name);
    for (const name of ["a1", "a2", "b1"]) await complete(name);
    expect(started).toEqual(["a1", "a2", "b1", "a3"]);
  });

  it("leaves a slot for other workspaces under a per-workspace cap", async () => {
    const { started, submit, complete } = harness(2, 1);
    for (const name of ["a1", "a2", "b1"]) submit(name);
    expect(started).toEqual(["a1", "b1"]);
    await complete("a1");
    expect(started).toEqual(["a1", "b1", "a2"]);
  });

  it("frees the slot when a task fails and starts nothing after close", async () => {
    const onError = vi.fn();
    const queue = new RunQueue({ concurrency: 1, perWorkspace: 1, queueLimit: 1, onError });
    const next = vi.fn(async () => undefined);
    let fail: (error: Error) => void = () => undefined;
    const done = queue.submit("a", () => new Promise<void>((_, reject) => (fail = reject)));
    queue.submit("a", next);
    expect(queue.canAccept("a")).toBe(false);
    fail(new Error("boom"));
    await expect(done).rejects.toThrow("boom");
    expect(next).toHaveBeenCalledTimes(1);
    queue.close();
    queue.submit("a", next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
