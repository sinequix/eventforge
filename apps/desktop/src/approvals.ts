import type { ControlPlaneRequest } from "./control-plane.js";

const TITLE_LIMIT = 80;
const FALLBACK_TITLE = "Approval pending";

export interface ApprovalWatcherOptions {
  request: ControlPlaneRequest;
  setBadge: (pending: number) => void;
  /** `proposalId` is the proposal the title names: a click opens it. */
  notify: (notification: { title: string; body: string; proposalId: string }) => void;
}

/** The title is provider-influenced text: one line, no control or direction marks, bounded. */
export function cleanTitle(value: unknown): string {
  const text = Array.from(
    String(typeof value === "string" ? value : "")
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
      .trim(),
  );
  if (text.length === 0) return FALLBACK_TITLE;
  return text.length > TITLE_LIMIT ? `${text.slice(0, TITLE_LIMIT - 1).join("")}…` : text.join("");
}

async function pendingActions(
  request: ControlPlaneRequest,
): Promise<Array<{ id: string; title?: unknown }> | undefined> {
  try {
    const response = await request("/actions", {});
    const actions: unknown = response.ok ? JSON.parse(response.body) : undefined;
    if (!Array.isArray(actions)) return undefined;
    return actions.filter(
      (action): action is { id: string; title?: unknown } =>
        action?.status === "pending" && typeof action.id === "string",
    );
  } catch {
    return undefined;
  }
}

/**
 * Returns a poll function. The first answer only sets the baseline; later ones announce
 * approvals not seen before, at most one notification per poll.
 */
export function createApprovalWatcher(options: ApprovalWatcherOptions): () => Promise<void> {
  let seen: Set<string> | undefined;
  let polling = false;
  return async () => {
    if (polling) return;
    polling = true;
    try {
      const pending = await pendingActions(options.request);
      // An unreachable plane says nothing about what is pending.
      if (!pending) return;
      options.setBadge(pending.length);
      const known = seen;
      const fresh = known ? pending.filter((action) => !known.has(action.id)) : [];
      seen = new Set([...(known ?? []), ...pending.map((action) => action.id)]);
      const [first] = fresh;
      if (!first) return;
      options.notify({
        proposalId: first.id,
        title: cleanTitle(first.title),
        body:
          fresh.length === 1
            ? "An action is waiting for your approval in EventForge."
            : `${fresh.length} new actions are waiting for your approval in EventForge.`,
      });
    } finally {
      polling = false;
    }
  };
}
