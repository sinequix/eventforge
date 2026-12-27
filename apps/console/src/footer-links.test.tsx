import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AiInfoPage from "./AiInfoPage";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";
import WalkthroughPage from "./WalkthroughPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

it.each<[string, ReactElement]>([
  ["the landing page", <LandingPage key="landing" />],
  ["the features page", <FeaturesPage key="features" />],
  ["the AI Info page", <AiInfoPage key="ai-info" />],
  ["the walkthrough", <WalkthroughPage key="walkthrough" />],
])("links to AI Info and the walkthrough from the footer of %s", (_name, element) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(element));
  expect(container.querySelector('footer a[href="/ai-info"]')).not.toBeNull();
  expect(container.querySelector('footer a[href="/walkthrough"]')).not.toBeNull();
  act(() => root.unmount());
  container.remove();
});
