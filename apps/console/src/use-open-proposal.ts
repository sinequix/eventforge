import { useEffect, useRef, useState } from "react";

/**
 * Passes on the proposal a desktop notification asked for, once the dashboard has
 * been fetched again. `onReady` runs after that render, so it sees the new data.
 */
export function useOpenProposal(
  refresh: () => Promise<void>,
  onReady: (proposalId: string) => void,
) {
  // A new object for each click, so that the same id can be asked for again.
  const [requested, setRequested] = useState<{ id: string; fresh: boolean }>();

  // A click made before this subscribed is delivered during the call.
  useEffect(
    () => window.eventforgeDesktop?.onOpenProposal?.((id) => setRequested({ id, fresh: false })),
    [],
  );

  useEffect(() => {
    if (!requested || requested.fresh) return;
    void refresh().then(() =>
      // Unless a later click has taken its place.
      setRequested((current) =>
        current === requested ? { id: requested.id, fresh: true } : current,
      ),
    );
  }, [requested, refresh]);

  // `onReady` changes on every render, so each request is remembered once passed on.
  const passedOn = useRef<object>(undefined);
  useEffect(() => {
    if (!requested?.fresh || passedOn.current === requested) return;
    passedOn.current = requested;
    onReady(requested.id);
  }, [requested, onReady]);
}
