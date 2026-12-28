import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import AiInfoPage from "./AiInfoPage";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";
import { PrivacyPage, TermsPage } from "./LegalPages";
import WalkthroughPage from "./WalkthroughPage";

export { applyAiInfoDocument } from "./ai-info-document";

const pages: Record<string, () => ReactElement> = {
  "/": () => <LandingPage />,
  "/features": () => <FeaturesPage />,
  "/walkthrough": () => <WalkthroughPage />,
  "/ai-info": () => <AiInfoPage />,
  "/privacy": () => <PrivacyPage />,
  "/terms": () => <TermsPage />,
};

export function renderPage(route: string): string {
  const page = pages[route];
  if (!page) throw new Error(`no prerendered page for ${route}`);
  return renderToString(page());
}
