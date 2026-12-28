import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { SecondFactor } from "../hosted-api";
import { MfaDialog } from "./MfaDialog";

type Pending = { promise: Promise<boolean>; resolve: (ok: boolean) => void };

/**
 * One place that asks for the authenticator. `require` resolves once the session
 * has a fresh code, or false when the user cancels. Requests made while the
 * dialog is open share its answer.
 */
export function useMfaGate(onPassed?: () => void): {
  require: (kind: SecondFactor) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [kind, setKind] = useState<SecondFactor>();
  const pending = useRef<Pending | undefined>(undefined);

  const require = useCallback((next: SecondFactor) => {
    if (pending.current) return pending.current.promise;
    let resolve!: (ok: boolean) => void;
    const promise = new Promise<boolean>((done) => (resolve = done));
    pending.current = { promise, resolve };
    setKind(next);
    return promise;
  }, []);

  const settle = useCallback(
    (ok: boolean) => {
      setKind(undefined);
      pending.current?.resolve(ok);
      pending.current = undefined;
      if (ok) onPassed?.();
    },
    [onPassed],
  );

  // Leaving the console cancels what was waiting.
  useEffect(() => () => pending.current?.resolve(false), []);

  return { require, dialog: kind ? <MfaDialog kind={kind} onDone={settle} /> : null };
}
