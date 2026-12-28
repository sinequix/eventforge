import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AiInfoPage from "./AiInfoPage";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";
import { PrivacyPage, TermsPage } from "./LegalPages";
import WalkthroughPage from "./WalkthroughPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

it.each<[string, ReactElement]>([
  ["the landing page", <LandingPage key="landing" />],
  ["the features page", <FeaturesPage key="features" />],
  ["the AI Info page", <AiInfoPage key="ai-info" />],
  ["the walkthrough", <WalkthroughPage key="walkthrough" />],
  ["the privacy notice", <PrivacyPage key="privacy" />],
  ["the terms", <TermsPage key="terms" />],
])(
  "links to AI Info, the walkthrough and the legal pages from the footer of %s",
  (_name, element) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(element));
    expect(container.querySelector('footer a[href="/ai-info"]')).not.toBeNull();
    expect(container.querySelector('footer a[href="/walkthrough"]')).not.toBeNull();
    expect(container.querySelector('footer a[href="/privacy"]')).not.toBeNull();
    expect(container.querySelector('footer a[href="/terms"]')).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  },
);
