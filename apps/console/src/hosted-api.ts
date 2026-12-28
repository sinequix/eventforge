import { type ApiClient, ApiError, createApi, errorCode, type Transport } from "./api";

const PREFIX = "/api/v1";
const TOKEN_HEADER = "x-eventforge-request-token";

export type SecondFactor = "enroll" | "verify";

export type HostedOptions = {
  getToken: () => string | undefined;
  /** The session is gone. Called once. */
  onUnauthenticated: () => void;
  /** Sets up or asks for the authenticator code. False when the user cancels. */
  requireSecondFactor: (kind: SecondFactor) => Promise<boolean>;
};

/**
 * The hosted data API, on the console's own origin. This is the only place that
 * attaches the request token to a data request, and it takes paths, never
 * addresses, so the token cannot be sent anywhere else.
 */
export function createHostedApi({
  getToken,
  onUnauthenticated,
  requireSecondFactor,
}: HostedOptions): ApiClient {
  let reported = false;
  const sessionLost = () => {
    if (reported) return;
    reported = true;
    onUnauthenticated();
  };

  const transport: Transport = async (path, init, headers) => {
    const url = new URL(`${PREFIX}${path}`, window.location.origin);
    // An identifier of ".." would be resolved away, leaving a different route.
    const asWritten = `${PREFIX}${path.split("?")[0]}`;
    if (url.origin !== window.location.origin || url.pathname !== asWritten)
      throw new ApiError("That request is not part of the hosted API.");
    const token = getToken();
    if (!token) {
      sessionLost();
      throw new ApiError("Your session has ended.", 401);
    }
    headers.set(TOKEN_HEADER, token);
    const response = await fetch(url.pathname + url.search, {
      ...init,
      headers,
      credentials: "same-origin",
      // A redirect would carry the token header with it.
      redirect: "error",
    });
    if (response.status === 401) sessionLost();
    return response;
  };

  const client = createApi(transport);

  /**
   * Runs a change, and when it is refused for want of a code, asks for one and
   * runs it once more. The whole method runs again, outside the first request's
   * time limit.
   */
  const confirmed =
    <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await change(...args);
      } catch (error) {
        const code = errorCode(error);
        const kind: SecondFactor | undefined =
          code === "MFA_ENROLLMENT_REQUIRED"
            ? "enroll"
            : code === "MFA_REQUIRED"
              ? "verify"
              : undefined;
        if (!kind || (error as ApiError).status !== 403) throw error;
        if (!(await requireSecondFactor(kind)))
          // No status: this is not the server refusing the role.
          throw new ApiError(
            "Not done: this needs a code from your authenticator app. Nothing was changed.",
            undefined,
            JSON.stringify({ code }),
          );
        return change(...args);
      }
    };

  return {
    ...client,
    hosted: true,
    demo: confirmed(client.demo),
    decideAction: confirmed(client.decideAction),
    retryRun: confirmed(client.retryRun),
    cancelRun: confirmed(client.cancelRun),
    setWorkflowEnabled: confirmed(client.setWorkflowEnabled),
    forge: confirmed(client.forge),
    decideForge: confirmed(client.decideForge),
    createConnection: confirmed(client.createConnection),
    setConnectionSecret: confirmed(client.setConnectionSecret),
    deleteConnection: confirmed(client.deleteConnection),
  };
}
