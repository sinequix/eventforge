type Task = () => Promise<void>;

export type RunQueueOptions = {
  concurrency: number;
  perWorkspace: number;
  queueLimit: number;
  /** Receives the failure of a task that started from the queue. */
  onError: (error: unknown) => void;
};

/**
 * In-process scheduler for agent runs. Each workspace has its own bounded queue,
 * and free slots go to the waiting workspaces in turn.
 */
export class RunQueue {
  #waiting = new Map<string, Array<{ task: Task; key?: string }>>();
  #running = new Map<string, number>();
  #active = 0;
  #closed = false;

  constructor(private readonly options: RunQueueOptions) {}

  #hasSlot(workspaceId: string): boolean {
    return (
      !this.#closed &&
      this.#active < this.options.concurrency &&
      (this.#running.get(workspaceId) ?? 0) < this.options.perWorkspace
    );
  }

  canAccept(workspaceId: string): boolean {
    return (
      this.#hasSlot(workspaceId) ||
      (this.#waiting.get(workspaceId)?.length ?? 0) < this.options.queueLimit
    );
  }

  /**
   * Starts the task or queues it; returns its promise only when it started at once.
   * Call canAccept first: a task over the queue limit is not kept.
   */
  submit(workspaceId: string, task: Task, key?: string): Promise<void> | undefined {
    if (this.#hasSlot(workspaceId) && !this.#waiting.has(workspaceId))
      return this.#start(workspaceId, task);
    const queue = this.#waiting.get(workspaceId) ?? [];
    if (!this.#closed && queue.length < this.options.queueLimit)
      this.#waiting.set(workspaceId, [...queue, { task, key }]);
    return undefined;
  }

  /** Takes a waiting task out of its queue; a task that already started is not affected. */
  remove(workspaceId: string, key: string): void {
    const rest = (this.#waiting.get(workspaceId) ?? []).filter((entry) => entry.key !== key);
    if (rest.length) this.#waiting.set(workspaceId, rest);
    else this.#waiting.delete(workspaceId);
  }

  close(): void {
    this.#closed = true;
    this.#waiting.clear();
  }

  #start(workspaceId: string, task: Task): Promise<void> {
    this.#active += 1;
    this.#running.set(workspaceId, (this.#running.get(workspaceId) ?? 0) + 1);
    return task().finally(() => {
      this.#active -= 1;
      this.#running.set(workspaceId, (this.#running.get(workspaceId) ?? 1) - 1);
      this.#drain();
    });
  }

  #drain(): void {
    for (;;) {
      const next = [...this.#waiting].find(([workspaceId]) => this.#hasSlot(workspaceId));
      if (!next) return;
      const [workspaceId, [entry, ...rest]] = next;
      // Re-inserting moves the workspace behind the others that are waiting.
      this.#waiting.delete(workspaceId);
      if (rest.length) this.#waiting.set(workspaceId, rest);
      if (entry) this.#start(workspaceId, entry.task).catch(this.options.onError);
    }
  }
}
