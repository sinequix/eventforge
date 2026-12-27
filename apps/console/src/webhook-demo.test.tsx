import { createHmac, webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signDelivery, verifyDelivery, WebhookDemo } from "./LandingPage";
import { captureEvent } from "./analytics";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("signature", () => {
  it("is the HMAC-SHA256 of the body and verifies only unchanged", async () => {
    const secret = `made-up-${Date.now()}`;
    const signature = await signDelivery(secret, "body");

    expect(signature).toBe(`sha256=${createHmac("sha256", secret).update("body").digest("hex")}`);
    expect(await verifyDelivery(secret, "body", signature)).toBe(true);
    expect(await verifyDelivery(secret, "body!", signature)).toBe(false);
    expect(await verifyDelivery(`${secret}x`, "body", signature)).toBe(false);
    expect(await verifyDelivery(secret, "body", "sha256=nonsense")).toBe(false);
  });
});

describe("simulation", () => {
  function render() {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.append(container);
    act(() => createRoot(container).render(<WebhookDemo />));
    const press = async (label: string) => {
      const button = [...container.querySelectorAll("button")].find(
        (node) => node.textContent === label,
      )!;
      await act(async () => button.click());
    };
    return { container, press };
  }

  it("is labelled, accepts the signed delivery and rejects the forged one", async () => {
    const { container, press } = render();
    expect(container.textContent).toContain("This is a simulation");
    expect(container.textContent).toContain("Nothing is sent anywhere");

    await press("Send it signed");
    await vi.waitFor(() => expect(container.textContent).toContain("Accepted:"));
    await press("Send it forged");
    await vi.waitFor(() => expect(container.textContent).toContain("Rejected:"));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureEvent).not.toHaveBeenCalled();
  });

  it("rejects a body changed after signing and spots a repeated delivery", async () => {
    const { container, press } = render();
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((node) => node.textContent === label)!;
    expect(button("Deliver it again").disabled).toBe(true);

    await press("Change it after signing");
    await vi.waitFor(() => expect(container.textContent).toContain("Rejected:"));
    expect(container.querySelector(".ef-demo-result code")?.textContent).toContain("success");
    expect(button("Deliver it again").disabled).toBe(true);

    await press("Send it signed");
    await vi.waitFor(() => expect(container.textContent).toContain("Accepted:"));
    await press("Deliver it again");
    await vi.waitFor(() => expect(container.textContent).toContain("Duplicate:"));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureEvent).not.toHaveBeenCalled();
  });

  it("says so when the browser has no Web Crypto", async () => {
    vi.stubGlobal("crypto", {});
    const { container, press } = render();

    await press("Send it signed");

    expect(container.textContent).toContain("This browser cannot run the simulation.");
  });
});
