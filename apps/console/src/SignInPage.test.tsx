// @vitest-environment-options {"url": "https://eventforge.dev/console"}
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SignInPage, { captureSignInToken } from "./SignInPage";

type Handler = () => Response | Promise<Response>;

const HINT = "Signing in by email still works";
const UNREACHABLE = "could not be reached";

let root: Root;
let container: HTMLDivElement;
let routes: Record<string, Handler>;

const offline: Handler = () => Promise.reject(new TypeError("Failed to fetch"));
const problem =
  (status: number, detail: string): Handler =>
  () =>
    Response.json({ detail }, { status });

function stubTurnstile() {
  let solve: (token: string) => void = () => undefined;
  const api = {
    render: vi.fn((element: HTMLElement, options: { callback: (token: string) => void }) => {
      element.textContent = "bot check";
      solve = options.callback;
      queueMicrotask(() => solve("solved"));
      return "widget";
    }),
    reset: vi.fn(() => queueMicrotask(() => solve("solved-again"))),
    remove: vi.fn(),
  };
  window.turnstile = api;
  return api;
}

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

async function open() {
  await act(async () => root.render(<SignInPage onSignedIn={vi.fn()} />));
  await settle();
}

function button(label: string) {
  return [...container.querySelectorAll("button")].find((item) => item.textContent === label);
}

async function click(label: string) {
  await act(async () => button(label)!.click());
  await settle();
}

async function fill(name: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

async function submitPassword() {
  await fill("email", "you@company.com");
  await fill("password", "a-long-enough-password");
  await submit();
}

const alerts = () =>
  [...container.querySelectorAll('[role="alert"]')].map((node) => node.textContent).join(" ");
const submitButton = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  routes = { "/api/auth/config": () => Response.json({ captchaRequired: true }) };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const answer = Promise.resolve().then(routes[url] ?? offline);
      const aborted = new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
      return Promise.race([answer, aborted]);
    }),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.turnstile;
  document.querySelectorAll("script").forEach((script) => script.remove());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("password sign-in errors", () => {
  it("alerts when the request never reaches the server, and can be retried", async () => {
    stubTurnstile();
    routes["/api/auth/login"] = offline;
    await open();

    await submitPassword();

    expect(alerts()).toContain(UNREACHABLE);
    expect(alerts()).not.toContain(HINT);
    expect(container.textContent).not.toContain(HINT);
    expect(submitButton().disabled).toBe(false);
  });

  it("shows the same neutral hint after any failed password", async () => {
    stubTurnstile();
    routes["/api/auth/login"] = problem(401, "Incorrect email or password.");
    await open();
    expect(container.textContent).not.toContain(HINT);

    await submitPassword();

    expect(alerts()).toContain("Incorrect email or password.");
    expect(container.textContent).toContain(
      `Repeated failed attempts pause password sign-in for a while. ${HINT}.`,
    );
    expect(submitButton().disabled).toBe(false);
  });

  it("does not leave the form stuck when the request hangs", async () => {
    stubTurnstile();
    routes["/api/auth/login"] = () => new Promise<Response>(() => undefined);
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await fill("email", "you@company.com");
    await fill("password", "a-long-enough-password");
    await act(async () => {
      container
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    await act(() => vi.advanceTimersByTimeAsync(30_000));

    expect(alerts()).toContain(UNREACHABLE);
    expect(submitButton().textContent).not.toBe("Working…");
  });

  it("alerts when the session cannot be read after a correct password", async () => {
    stubTurnstile();
    routes["/api/auth/login"] = () => Response.json({ requestToken: "request-token" });
    routes["/api/auth/session"] = offline;
    await open();

    await submitPassword();

    expect(alerts()).toContain("the session could not be read");
    expect(submitButton().disabled).toBe(false);
  });
});

describe("email-link sign-in errors", () => {
  it("alerts on a network failure or rejection, and can be retried", async () => {
    stubTurnstile();
    routes["/api/auth/request"] = offline;
    await open();
    await click("Sign in by email");
    await fill("email", "you@company.com");

    await submit();
    expect(alerts()).toContain(UNREACHABLE);

    routes["/api/auth/request"] = problem(502, "The service is temporarily unavailable.");
    await submit();
    expect(alerts()).toContain("The service is temporarily unavailable.");

    routes["/api/auth/request"] = () => Response.json({ accepted: true }, { status: 202 });
    await submit();
    expect(container.textContent).toContain("Check your email");
  });
});

describe("password reset", () => {
  it("emails a link that says it is for a reset", async () => {
    stubTurnstile();
    routes["/api/auth/request"] = () => Response.json({ accepted: true }, { status: 202 });
    await open();
    await click("Forgot your password? Reset it");
    expect(container.querySelector("h1")?.textContent).toBe("Reset your password");
    await fill("email", "you@company.com");
    await submit();

    const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/auth/request")!;
    expect(JSON.parse(String(init?.body))).toEqual({
      email: "you@company.com",
      purpose: "reset",
    });
    expect(container.textContent).toContain("a link to choose a new password is on its way");
  });

  it.each([
    ["?token=one-time-value&reset=1", "reset"],
    ["?token=one-time-value", "link"],
  ])("tells the console how %s signed in, and clears the address", async (search, kind) => {
    stubTurnstile();
    routes["/api/auth/verify"] = () => Response.json({ requestToken: "request-token" });
    routes["/api/auth/session"] = () => Response.json({ identity: {} });
    window.history.replaceState({}, "", `/console${search}`);
    captureSignInToken();
    expect(window.location.search).toBe("");
    const onSignedIn = vi.fn();
    await act(async () => root.render(<SignInPage onSignedIn={onSignedIn} />));
    await settle();
    expect(onSignedIn).toHaveBeenCalledExactlyOnceWith({ identity: {} }, kind);
  });
});

describe("bot check", () => {
  const scripts = () =>
    document.querySelectorAll<HTMLScriptElement>('script[src*="challenges.cloudflare.com"]');

  it("says when the script is blocked and loads it again on retry", async () => {
    await open();

    await act(async () => void scripts()[0]!.dispatchEvent(new Event("error")));

    expect(alerts()).toContain("The bot check could not load");
    await click("Retry the bot check");
    expect(scripts()).toHaveLength(1);

    const turnstile = stubTurnstile();
    await act(async () => void scripts()[0]!.dispatchEvent(new Event("load")));
    await settle();

    expect(turnstile.render).toHaveBeenCalledTimes(1);
    expect(alerts()).not.toContain("bot check");
    expect(submitButton().disabled).toBe(false);
  });

  it("gives up on a script that never loads", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => root.render(<SignInPage onSignedIn={vi.fn()} />));

    await act(() => vi.advanceTimersByTimeAsync(30_000));

    expect(alerts()).toContain("The bot check could not load");
  });

  it("renders again after switching to email sign-in and back", async () => {
    stubTurnstile();
    await open();

    await click("Sign in by email");
    await click("Use a password");

    expect(container.querySelector(".ef-signin-captcha")?.textContent).toBe("bot check");
  });

  it("is present on the password form after a failed sign-in link", async () => {
    stubTurnstile();
    let answer!: (response: Response) => void;
    routes["/api/auth/verify"] = () => new Promise<Response>((done) => (answer = done));
    window.history.replaceState({}, "", "/console?token=expired");
    captureSignInToken();
    await open();

    await act(async () => answer(Response.json({ detail: "Expired." }, { status: 400 })));
    await settle();

    expect(alerts()).toContain("Expired.");
    expect(container.querySelector(".ef-signin-captcha")?.textContent).toBe("bot check");
    expect(submitButton().disabled).toBe(false);
  });
});

describe("sign-up", () => {
  const openSignup = async () => {
    stubTurnstile();
    routes["/api/auth/config"] = () =>
      Response.json({ captchaRequired: true, signupEnabled: true });
    await open();
  };

  it("keeps the waitlist while sign-up is closed", async () => {
    stubTurnstile();
    await open();
    expect(button("Create an account")).toBeUndefined();
    expect(container.querySelector('a[href="/waitlist"]')).not.toBeNull();
  });

  it("sends the email, challenge and consent, then says to check email", async () => {
    routes["/api/auth/signup"] = () => Response.json({ accepted: true }, { status: 202 });
    await openSignup();
    await click("Create an account");
    expect(container.querySelector('a[href="/waitlist"]')).toBeNull();
    expect(container.querySelector('a[href="/terms"]')).not.toBeNull();
    expect(container.querySelector('a[href="/privacy"]')).not.toBeNull();
    await fill("email", "new@company.com");

    await submit();
    expect(alerts()).toContain("18 or older and accept the terms");

    await act(async () =>
      container.querySelector<HTMLInputElement>('input[name="acceptTerms"]')!.click(),
    );
    await submit();

    expect(container.textContent).toContain("Check your email");
    const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/auth/signup")!;
    expect(JSON.parse(String(init?.body))).toEqual({
      email: "new@company.com",
      turnstileToken: "solved",
      acceptTerms: true,
    });
  });

  it("shows why sign-up was refused and asks for a new challenge", async () => {
    routes["/api/auth/signup"] = problem(429, "Too many attempts. Try again later.");
    await openSignup();
    await click("Create an account");
    await fill("email", "new@company.com");
    await act(async () =>
      container.querySelector<HTMLInputElement>('input[name="acceptTerms"]')!.click(),
    );
    await submit();
    expect(alerts()).toContain("Too many attempts");
    expect(window.turnstile!.reset).toHaveBeenCalled();
  });
});

describe("sign-in link errors", () => {
  async function openLink() {
    stubTurnstile();
    window.history.replaceState({}, "", "/console?token=one-time-value");
    captureSignInToken();
    await open();
  }

  it("keeps the retry when the service answers with a server error", async () => {
    routes["/api/auth/verify"] = problem(502, "The service is temporarily unavailable.");

    await openLink();

    expect(alerts()).toContain("The service is temporarily unavailable.");
    expect(button("Try the sign-in link again")).toBeDefined();
  });

  it("does not stay on Verifying when the session cannot be read", async () => {
    routes["/api/auth/verify"] = () => Response.json({ requestToken: "request-token" });
    routes["/api/auth/session"] = offline;

    await openLink();

    expect(container.textContent).not.toContain("Verifying");
    expect(alerts()).toContain("the session could not be read");
  });
});
