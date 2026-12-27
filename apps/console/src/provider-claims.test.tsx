import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

function textOf(element: ReactElement): string {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(element));
  const text = container.textContent ?? "";
  act(() => root.unmount());
  container.remove();
  return text;
}

// The public webhook routes accept GitHub, Linear and Sentry only.
it.each([
  ["the landing page", <LandingPage key="landing" />],
  ["the features page", <FeaturesPage key="features" />],
])("claims no custom webhooks on %s", (_name, element) => {
  expect(textOf(element)).not.toMatch(/custom (web)?hooks|custom events|Sentry, (and )?custom/i);
});
