import { withDeadline } from "../api";
import { getRequestToken } from "../SignInPage";

// Hosted account routes. They live on the console's own origin, unlike the
// control-plane routes in api.ts.

export type AccountSession = {
  /** Names the session to `revokeSession`. It is not the session's secret. */
  handle: string;
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
  device: string;
};

const SIGN_IN_AGAIN = "Reload this page and sign in again.";

const MESSAGES: Record<string, string> = {
  CURRENT_PASSWORD_REQUIRED:
    "This account already has a password. Enter it, or sign in again with an emailed link and save within 10 minutes.",
  INVALID_CURRENT_PASSWORD:
    "The current password was not accepted. Repeated attempts are blocked for a while.",
  RECENT_SIGN_IN_REQUIRED:
    "A first password needs a sign-in from the last 10 minutes. Reload this page, choose “Sign in by email”, and set the password right after following the link.",
  PASSWORD_CHANGED: "The password changed while you were saving. Try again.",
  UNAUTHENTICATED: `Your session has ended. ${SIGN_IN_AGAIN}`,
};

async function call(path: string, body?: object): Promise<unknown> {
  // The token is held in memory only, so a reload loses it.
  const token = getRequestToken();
  if (!token) throw new Error(`This page no longer holds your sign-in. ${SIGN_IN_AGAIN}`);
  const method = body ? "POST" : "GET";
  return withDeadline(method, async (signal) => {
    const headers: Record<string, string> = { "x-eventforge-request-token": token };
    if (body) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        credentials: "same-origin",
        headers,
        body: body && JSON.stringify(body),
        signal,
      });
    } catch {
      throw new Error("The account service could not be reached.");
    }
    const payload = (await response.json().catch(() => undefined)) as
      { code?: string; detail?: string } | undefined;
    if (!response.ok)
      throw new Error(
        MESSAGES[payload?.code ?? ""] ??
          payload?.detail ??
          `Request failed with status ${response.status}.`,
      );
    if (!payload) throw new Error("The account service returned an invalid response.");
    return payload;
  });
}

export const accountApi = {
  async signOut(): Promise<void> {
    await call("/api/auth/logout", {});
  },
  async sessions(): Promise<AccountSession[]> {
    const { sessions } = (await call("/api/auth/sessions")) as { sessions?: unknown };
    if (!Array.isArray(sessions))
      throw new Error("The account service returned an invalid response.");
    return sessions as AccountSession[];
  },
  async signOutOthers(): Promise<number> {
    const result = (await call("/api/auth/sessions/revoke-all", {})) as { revoked: number };
    return result.revoked;
  },
  /** `current` means the session closed was this one. */
  async revokeSession(handle: string): Promise<{ revoked: number; current: boolean }> {
    return (await call("/api/auth/sessions/revoke", { handle })) as {
      revoked: number;
      current: boolean;
    };
  },
  async setPassword(newPassword: string, currentPassword: string): Promise<boolean> {
    const result = (await call("/api/auth/password", {
      ...(currentPassword ? { currentPassword } : {}),
      newPassword,
    })) as { otherSessionsClosed: boolean };
    return result.otherSessionsClosed;
  },
};
