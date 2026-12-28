import { withDeadline } from "../api";
import type { SecondFactor } from "../hosted-api";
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

export class AccountError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

const SIGN_IN_AGAIN = "Reload this page and sign in again.";

const MESSAGES: Record<string, string> = {
  CURRENT_PASSWORD_REQUIRED:
    "This account already has a password. Enter it, or ask for a reset link and save within 10 minutes of following it.",
  INVALID_CURRENT_PASSWORD:
    "The current password was not accepted. Repeated attempts are blocked for a while.",
  RECENT_SIGN_IN_REQUIRED:
    "Setting a password without the current one needs an emailed link followed in the last 10 minutes. Ask for a new reset link.",
  PASSWORD_CHANGED: "The password changed while you were saving. Try again.",
  UNAUTHENTICATED: `Your session has ended. ${SIGN_IN_AGAIN}`,
};

// The authenticator routes and account deletion word the same codes differently.
const SECOND_FACTOR_MESSAGES: Record<string, string> = {
  INVALID_CODE: "That code was not accepted.",
  RATE_LIMITED: "Too many wrong codes. Wait 15 minutes and try again.",
};

async function call(
  path: string,
  body?: object,
  messages: Record<string, string> = {},
): Promise<unknown> {
  // Missing when the browser blocks storage and the page was reloaded.
  const token = getRequestToken();
  if (!token) throw new AccountError(`This page no longer holds your sign-in. ${SIGN_IN_AGAIN}`);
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
      throw new AccountError("The account service could not be reached.");
    }
    const payload = (await response.json().catch(() => undefined)) as
      { code?: string; detail?: string } | undefined;
    if (!response.ok) {
      const code = payload?.code ?? "";
      throw new AccountError(
        messages[code] ??
          MESSAGES[code] ??
          payload?.detail ??
          `Request failed with status ${response.status}.`,
        payload?.code,
        response.status,
      );
    }
    if (!payload) throw new AccountError("The account service returned an invalid response.");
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
      throw new AccountError("The account service returned an invalid response.");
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
  /**
   * Returns whether the other sessions were closed. Without the current password, an
   * account with an authenticator also needs a code, which `requireSecondFactor` asks for.
   */
  async setPassword(
    newPassword: string,
    currentPassword: string,
    requireSecondFactor?: (kind: SecondFactor) => Promise<boolean>,
  ): Promise<boolean> {
    const save = async () => {
      const result = (await call("/api/auth/password", {
        ...(currentPassword ? { currentPassword } : {}),
        newPassword,
      })) as { otherSessionsClosed: boolean };
      return result.otherSessionsClosed;
    };
    try {
      return await save();
    } catch (error) {
      if (!requireSecondFactor || !(error instanceof AccountError) || error.code !== "MFA_REQUIRED")
        throw error;
      if (!(await requireSecondFactor("verify")))
        throw new AccountError("The password was not changed: a code is needed.");
      return save();
    }
  },
  async requestReset(email: string): Promise<void> {
    await call("/api/auth/request", { email, purpose: "reset" });
  },
  async mfaSetup(): Promise<{ secret: string; otpauthUrl: string }> {
    const result = (await call(
      "/api/auth/mfa/setup",
      {},
      {
        RECENT_SIGN_IN_REQUIRED:
          "Setting up an authenticator app needs a sign-in from the last 10 minutes. Sign out, sign in again and then repeat this.",
      },
    )) as { secret?: unknown; otpauthUrl?: unknown };
    if (typeof result.secret !== "string" || typeof result.otpauthUrl !== "string")
      throw new AccountError("The account service returned an invalid response.");
    return { secret: result.secret, otpauthUrl: result.otpauthUrl };
  },
  async mfaConfirm(code: string): Promise<string[]> {
    const { recoveryCodes } = (await call(
      "/api/auth/mfa/confirm",
      { code },
      SECOND_FACTOR_MESSAGES,
    )) as { recoveryCodes?: unknown };
    if (!Array.isArray(recoveryCodes))
      throw new AccountError("The account service returned an invalid response.");
    return recoveryCodes as string[];
  },
  async mfaVerify(code: string): Promise<void> {
    await call("/api/auth/mfa/verify", { code }, SECOND_FACTOR_MESSAGES);
  },
  async mfaDisable(code: string): Promise<void> {
    await call("/api/auth/mfa/disable", { code }, SECOND_FACTOR_MESSAGES);
  },
  async deleteAccount(email: string): Promise<void> {
    await call(
      "/api/auth/account/delete",
      { email },
      {
        RECENT_SIGN_IN_REQUIRED:
          "Deleting the account needs a sign-in from the last 10 minutes. Sign out, sign in again and then repeat this.",
      },
    );
  },
};
