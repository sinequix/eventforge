import { useCallback, useRef, useState } from "react";

/**
 * Busy state per operation. An operation whose key is already running is not
 * started again; operations with other keys run alongside it.
 */
export function useOperations() {
  // The ref answers at once, before the buttons have rendered as disabled.
  const running = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const run = useCallback(async (key: string, operation: () => Promise<void>): Promise<void> => {
    if (running.current.has(key)) return;
    running.current.add(key);
    setBusy(new Set(running.current));
    try {
      await operation();
    } finally {
      running.current.delete(key);
      setBusy(new Set(running.current));
    }
  }, []);
  const isBusy = useCallback((key: string) => busy.has(key), [busy]);
  return { isBusy, run };
}
