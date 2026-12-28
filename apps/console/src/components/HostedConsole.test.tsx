// @vitest-environment-options {"url": "https://eventforge.dev/console"}
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../SignInPage", () => ({ getRequestToken: () => "request-token" }));

import { HostedConsole, SESSION_ENDED } from "./HostedConsole";

type Call = { method: string; url: string; headers: Headers; body?: Record<string, unknown> };
type Handler = (call: Call) => Response | undefined;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const usage = {
  runsToday: 3,
  runsPerDay: 20,
  eventsToday: 7,
  eventsPerDay: 1000,
  retentionDays: 30,
};
const connection = {
  id: "conn-1",
  provider: "github",
  url: "https://hooks.eventforge.dev/webhooks/github/conn-1",
  enabled: true,
  createdAt: "2026-12-27T10:00:00.000Z",
};
const action = {
  id: "action-1",
  title: "Patch CI",
  type: "pull_request",
  risk: "medium",
  status: "pending",
  requiredCapabilities: ["write_files"],
};

let container: HTMLDivElement;
let root: Root;
let calls: Call[];
let override: Handler;
const onSignedOut = vi.fn();
const onSessionChange = vi.fn();

function answer(call: Call): Response {
  const own = override(call);
  if (own) return own;
  const path = call.url.replace("/api/v1", "").split("?")[0];
  if (path === "/health")
    return json({ ok: true, runtime: "cloudflare", runner: "workers-ai", store: { mode: "do" } });
  if (path === "/usage") return json(usage);
  if (call.url === "/api/auth/sessions") return json({ sessions: [] });
  return json([]);
}

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

async function open(role = "owner", signedInBy?: "link" | "reset") {
  const session = {
    identity: { id: "i", email: "you@company.com" },
    memberships: [{ workspaceId: "w", role, version: 1 }],
    capabilities: {},
    mfa: { enrolled: true, recoveryCodesLeft: 8 },
  };
  await act(async () =>
    root.render(
      <HostedConsole
        session={session}
        signedInBy={signedInBy}
        onSessionChange={onSessionChange}
        onSignedOut={onSignedOut}
      />,
    ),
  );
  await settle();
}

function find(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.trim().startsWith(label),
  );
}

async function click(label: string) {
  const button = find(label);
  if (!button) throw new Error(`Button not found: ${label}`);
  await act(async () => button.click());
  await settle();
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const posted = (path: string) => calls.filter((call) => call.method !== "GET" && call.url === path);
const dialog = (title: string) =>
  [...container.querySelectorAll('[role="dialog"]')].find(
    (item) => item.querySelector("h2")?.textContent === title,
  );

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  calls = [];
  override = () => undefined;
  onSignedOut.mockReset();
  onSessionChange.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call = {
        method: init.method ?? "GET",
        url,
        headers: new Headers(init.headers),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      return answer(call);
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("hosted console", () => {
  it("shows the real console from /api/v1, with the token and no relay", async () => {
    await open();
    expect(container.textContent).toContain("Service online");
    expect(container.textContent).toContain("Workers AI");
    expect(container.textContent).toContain("3 of 20");
    expect(container.textContent).not.toContain("relay");
    expect(container.textContent).not.toContain("pnpm");
    expect(container.textContent).not.toContain("requires an API token");
    expect(find("Account")).toBeDefined();
    expect(find("Sign out")).toBeDefined();
    expect(calls.length).toBeGreaterThan(8);
    for (const call of calls) {
      expect(call.url).toMatch(/^\/api\/v1\//);
      expect(call.url).not.toContain("/relay");
      expect(call.headers.get("x-eventforge-request-token")).toBe("request-token");
    }
  });

  it("tells a new workspace how to begin, and marks a demo as demo data", async () => {
    override = (call) =>
      call.url === "/api/v1/events/demo" ? json({ duplicate: false, runs: [] }) : undefined;
    await open();
    expect(container.textContent).toContain("Get your first event");
    expect(container.textContent).toContain("Connect a source");

    await click("Try a demo event");

    expect(posted("/api/v1/events/demo")[0]!.body).toEqual({ provider: "github" });
    expect(container.textContent).toContain("Demo data. Github event received.");
  });

  it("returns to sign-in with a reason on a 401", async () => {
    override = () => json({ error: "No valid API token.", code: "UNAUTHENTICATED" }, 401);
    await open();
    expect(onSignedOut).toHaveBeenCalledExactlyOnceWith(SESSION_ENDED);
    expect(container.textContent).not.toContain("requires an API token");
  });

  it("offers a password after a sign-in by link", async () => {
    await open("owner", "link");
    expect(container.textContent).toContain("You signed in with an email link");
    expect(dialog("Choose a new password")).toBeUndefined();
    await click("Set a password");
    expect(document.activeElement).toBe(
      dialog("Choose a new password")!.querySelector('input[type="password"]'),
    );
    await click("Not now");
    await click("Dismiss");
    expect(container.textContent).not.toContain("You signed in with an email link");
  });

  it("asks for the new password after a reset link, and for a code if the account needs one", async () => {
    let verified = false;
    override = (call) => {
      if (call.url === "/api/auth/mfa/verify") {
        verified = true;
        return json({ ok: true });
      }
      if (call.url !== "/api/auth/password") return;
      return verified
        ? json({ ok: true, otherSessionsClosed: true })
        : json({ code: "MFA_REQUIRED", detail: "Enter a code." }, 403);
    };
    await open("owner", "reset");
    const reset = dialog("Choose a new password")!;
    await type(reset.querySelector('input[type="password"]')!, "correct horse battery");
    await click("Save password");
    expect(container.textContent).not.toContain("Password saved");

    const code = container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
    await type(code, "123456");
    await act(async () => code.form!.requestSubmit());
    await settle();

    expect(posted("/api/auth/password").map((call) => call.body)).toEqual([
      { newPassword: "correct horse battery" },
      { newPassword: "correct horse battery" },
    ]);
    expect(dialog("Choose a new password")).toBeUndefined();
    expect(container.textContent).toContain("Password saved. Other sessions were signed out.");
    expect(container.textContent).not.toContain("You signed in with an email link");
  });

  it("keeps the form open when the new password is refused", async () => {
    override = (call) =>
      call.url === "/api/auth/password"
        ? json({ code: "RECENT_SIGN_IN_REQUIRED", detail: "Too late." }, 403)
        : undefined;
    await open("owner", "reset");
    const reset = dialog("Choose a new password")!;
    await type(reset.querySelector('input[type="password"]')!, "correct horse battery");
    await click("Save password");
    expect(reset.querySelector('[role="alert"]')?.textContent).toContain("new reset link");
  });

  it("emails a reset link from the account panel", async () => {
    override = (call) =>
      call.url === "/api/auth/request" ? json({ accepted: true }, 202) : undefined;
    await open();
    await click("Account");
    await click("I forgot my current password");
    await click("Email me a reset link");
    expect(posted("/api/auth/request")[0]!.body).toEqual({
      email: "you@company.com",
      purpose: "reset",
    });
    expect(container.textContent).toContain("A reset link is on its way to you@company.com");
  });

  it("keeps the page with a reason when sign-out fails", async () => {
    override = (call) =>
      call.url === "/api/auth/logout" ? json({ detail: "Try again." }, 500) : undefined;
    await open();
    await click("Sign out");
    expect(container.textContent).toContain("Try again.");
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe("webhook connections", () => {
  it("creates one, shows its secret once and forgets it", async () => {
    let list: object[] = [];
    override = (call) => {
      if (call.url !== "/api/v1/connections") return;
      if (call.method === "GET") return json(list);
      list = [connection];
      return json({ ...connection, secret: "generated-secret-value" }, 201);
    };
    await open();

    await click("Add GitHub connection");

    expect(posted("/api/v1/connections")[0]!.body).toEqual({ provider: "github" });
    expect(container.textContent).toContain("generated-secret-value");
    expect(container.textContent).toContain(connection.url);
    expect(container.textContent).toContain("application/json");
    expect(container.textContent).toContain("Check runs");

    await click("I copied them");

    expect(container.textContent).not.toContain("generated-secret-value");
    expect(container.textContent).toContain(connection.url);
  });

  const linear = { ...connection, id: "conn-2", provider: "linear", enabled: false };
  const secretField = () => container.querySelector<HTMLInputElement>('input[type="password"]')!;

  it("creates a Linear one without a secret, then takes the secret", async () => {
    let list: object[] = [];
    override = (call) => {
      if (call.url === "/api/v1/connections/conn-2/secret") {
        list = [{ ...linear, enabled: true }];
        return json({ ...linear, enabled: true });
      }
      if (call.url !== "/api/v1/connections") return;
      if (call.method === "GET") return json(list);
      list = [linear];
      return json(linear, 201);
    };
    await open();
    const select = container.querySelector("select")!;
    await act(async () => {
      select.value = "linear";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(secretField()).toBeNull();

    await click("Add Linear connection");

    expect(posted("/api/v1/connections")[0]!.body).toEqual({ provider: "linear" });
    expect(container.textContent).toContain("It needs its signing secret.");
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(1);
    expect(find("Save secret")!.disabled).toBe(true);
    await type(secretField(), "linear-linear-linear");
    await click("Save secret");

    expect(posted("/api/v1/connections/conn-2/secret")[0]!.body).toEqual({
      secret: "linear-linear-linear",
    });
    expect(container.textContent).toContain("Deliveries are now accepted.");
    expect(secretField()).toBeNull();
  });

  it("still asks for a missing secret after a reload", async () => {
    override = (call) => (call.url === "/api/v1/connections" ? json([linear]) : undefined);
    await open();
    expect(container.textContent).toContain("Waiting for its signing secret");
    expect(secretField()).not.toBeNull();
  });

  it("deletes only after confirmation", async () => {
    override = (call) => {
      if (call.method === "DELETE") return json({ ok: true });
      return call.url === "/api/v1/connections" ? json([connection]) : undefined;
    };
    await open("admin");
    await click("Delete");
    expect(posted("/api/v1/connections/conn-1")).toHaveLength(0);
    await click("Confirm delete");
    expect(posted("/api/v1/connections/conn-1")).toHaveLength(1);
  });

  it("is read-only for other roles", async () => {
    override = (call) => (call.url === "/api/v1/connections" ? json([connection]) : undefined);
    await open("operator");
    expect(container.textContent).toContain(connection.url);
    expect(find("Delete")).toBeUndefined();
    expect(find("Add GitHub connection")).toBeUndefined();
  });
});

describe("roles", () => {
  const failed = { id: "run-1", status: "failed", startedAt: connection.createdAt };

  function withWork() {
    override = (call) => {
      if (call.url === "/api/v1/actions") return json([action]);
      if (call.url === "/api/v1/runs") return json([{ ...failed, workflowId: "w", eventId: "e" }]);
      return undefined;
    };
  }

  it("offers a viewer nothing the API would refuse", async () => {
    withWork();
    await open("viewer");
    for (const label of ["Run GitHub CI demo", "Linear demo", "Try a demo event", "Forge draft"])
      expect(find(label), label).toBeUndefined();
    await click("Patch CI");
    expect(find("Approve action")).toBeUndefined();
    expect(find("Reject")).toBeUndefined();
    expect(container.textContent).toContain("Your role can read this but not decide it.");

    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(),
    );
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("button.soft-card")]
        .find((item) => item.textContent?.includes("failed"))!
        .click(),
    );
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Agent run");
    expect(find("Retry investigation")).toBeUndefined();
  });

  it("lets an operator run and decide", async () => {
    withWork();
    await open("operator");
    expect(find("Run GitHub CI demo")).toBeDefined();
    expect(find("Forge draft")).toBeDefined();
    await click("Patch CI");
    expect(find("Approve action")).toBeDefined();
  });
});

describe("authenticator prompts", () => {
  function refuseFirstDecision(code: string) {
    let decisions = 0;
    override = (call) => {
      if (call.url === "/api/v1/actions") return json([action]);
      if (call.url === "/api/v1/actions/action-1/decision")
        return ++decisions === 1 ? json({ error: "Refused.", code }, 403) : json({ ok: true });
      if (call.url === "/api/auth/mfa/verify") return json({ verifiedAt: "now" });
      if (call.url === "/api/auth/mfa/setup")
        return json({ secret: "ABCDEFGHIJKLMNOP", otpauthUrl: "otpauth://totp/x?secret=A" });
      if (call.url === "/api/auth/mfa/confirm")
        return json({ recoveryCodes: ["aaaa-1111", "bbbb-2222"], verifiedAt: "now" });
      return undefined;
    };
  }

  async function approve() {
    await click("Patch CI");
    await click("Approve action");
  }

  const codeField = () =>
    container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;

  it("asks for a code over the approval, then decides once more", async () => {
    refuseFirstDecision("MFA_REQUIRED");
    await open();
    await approve();
    expect(dialog("Enter your authenticator code")).toBeDefined();
    expect(document.activeElement).toBe(codeField());

    await type(codeField(), "123456");
    await click("Confirm code");

    expect(posted("/api/auth/mfa/verify")[0]!.body).toEqual({ code: "123456" });
    expect(posted("/api/v1/actions/action-1/decision")).toHaveLength(2);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("Action approved");
    expect(onSessionChange).toHaveBeenCalledOnce();
  });

  it("leaves the proposal undecided when cancelled, and Escape closes only the code", async () => {
    refuseFirstDecision("MFA_REQUIRED");
    await open();
    await approve();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle();

    expect(dialog("Enter your authenticator code")).toBeUndefined();
    expect(posted("/api/v1/actions/action-1/decision")).toHaveLength(1);
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      "Nothing was changed",
    );
    expect(find("Approve action")!.disabled).toBe(false);
  });

  it("sets up the app, shows recovery codes once and then decides", async () => {
    refuseFirstDecision("MFA_ENROLLMENT_REQUIRED");
    await open();
    await approve();
    expect(container.textContent).toContain("ABCD EFGH IJKL MNOP");
    expect(container.querySelector('a[href^="otpauth:"]')).not.toBeNull();
    expect(container.querySelector('svg[aria-label^="QR code"]')).not.toBeNull();

    await type(codeField(), "123456");
    await click("Confirm code");

    expect(container.textContent).toContain("aaaa-1111");
    expect(find("Done")!.disabled).toBe(true);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(dialog("Save your recovery codes")).toBeDefined();
    expect(posted("/api/v1/actions/action-1/decision")).toHaveLength(1);

    await act(async () =>
      container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    await click("Done");

    expect(container.textContent).not.toContain("aaaa-1111");
    expect(posted("/api/v1/actions/action-1/decision")).toHaveLength(2);
    expect(posted("/api/auth/mfa/setup")).toHaveLength(1);
  });

  it("deletes the account after the email is typed and a code is given", async () => {
    let deletions = 0;
    override = (call) => {
      if (call.url === "/api/auth/account/delete")
        return ++deletions === 1
          ? json({ code: "MFA_REQUIRED", detail: "Code needed." }, 403)
          : json({ ok: true });
      if (call.url === "/api/auth/mfa/verify") return json({ verifiedAt: "now" });
      return undefined;
    };
    await open();
    await click("Account");
    expect(container.textContent).toContain("8 recovery codes left");
    await click("Delete account");
    expect(find("Delete my account")!.disabled).toBe(true);
    await type(
      container.querySelector('input[type="email"][autocomplete="off"]')!,
      "you@company.com",
    );
    await click("Delete my account");
    await type(codeField(), "123456");
    await click("Confirm code");

    expect(posted("/api/auth/account/delete")).toHaveLength(2);
    expect(onSignedOut).toHaveBeenCalledExactlyOnceWith("Your account was deleted.");
  });
});
