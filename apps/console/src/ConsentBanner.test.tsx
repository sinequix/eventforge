// @vitest-environment-options {"url": "https://eventforge.dev/privacy"}
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConsentBanner from "./ConsentBanner";
import { PrivacyPage, TermsPage } from "./LegalPages";
import { chooseAnalytics } from "./analytics";
import { readConsent } from "./consent";

vi.mock("./analytics", async (original) => ({
  ...(await original<typeof import("./analytics")>()),
  chooseAnalytics: vi.fn(),
}));
vi.mock("./consent", () => ({ readConsent: vi.fn(), saveConsent: vi.fn() }));

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(readConsent).mockReturnValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.pushState({}, "", "/privacy");
  vi.clearAllMocks();
});

const banner = () => container.querySelector('[aria-label="Analytics choices"]');
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;

it.each([
  ["Accept", "granted"],
  ["Reject", "denied"],
])("records %s and closes", (label, consent) => {
  act(() => root.render(<ConsentBanner />));
  act(() => button(label).click());
  expect(chooseAnalytics).toHaveBeenCalledExactlyOnceWith(consent);
  expect(banner()).toBeNull();
});

it("does not ask again, or where no analytics run", () => {
  vi.mocked(readConsent).mockReturnValue("denied");
  act(() => root.render(<ConsentBanner key="answered" />));
  expect(banner()).toBeNull();

  vi.mocked(readConsent).mockReturnValue(undefined);
  window.history.pushState({}, "", "/console");
  act(() => root.render(<ConsentBanner key="console" />));
  expect(banner()).toBeNull();
});

it("opens again from the privacy notice with the focus in it", () => {
  vi.mocked(readConsent).mockReturnValue("granted");
  act(() =>
    root.render(
      <>
        <PrivacyPage />
        <ConsentBanner />
      </>,
    ),
  );
  expect(banner()).toBeNull();
  expect(container.querySelector("#analytics")).not.toBeNull();

  act(() => button("Change analytics choice").click());

  expect(banner()).not.toBeNull();
  expect(document.activeElement).toBe(button("Reject"));
});

it("names the operator, its address and its contact on both legal pages", () => {
  for (const page of [<PrivacyPage key="privacy" />, <TermsPage key="terms" />]) {
    act(() => root.render(page));
    expect(container.textContent).toContain("The Hipster Cloud S.A.");
    expect(container.textContent).toContain("Italia 1031, Tandil");
    expect(container.textContent).toContain("18 or older");
    expect(container.querySelector('a[href="mailto:legal@sinequix.com"]')).not.toBeNull();
  }
});
