import { lazy, StrictMode, Suspense } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import AiInfoPage from "./AiInfoPage";
import ConsentBanner from "./ConsentBanner";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";
import { PrivacyPage, TermsPage } from "./LegalPages";
import { captureSignInToken } from "./SignInPage";
import WaitlistPage from "./WaitlistPage";
import WalkthroughPage from "./WalkthroughPage";
import { initializeAnalytics } from "./analytics";
import "./styles.css";
import { applyTheme, getInitialTheme } from "./theme";
import { CODEX_INSTALL_COMMAND } from "../scripts/install-command.mjs";

type WebMcpContext = {
  registerTool: (tool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    execute: () => Promise<Record<string, string>>;
    annotations?: { readOnlyHint?: boolean };
  }) => void;
};

function registerWebMcpTool() {
  const modelContext = (navigator as Navigator & { modelContext?: WebMcpContext }).modelContext;
  if (!modelContext) return;

  modelContext.registerTool({
    name: "eventforge_get_started",
    description: "Return the public EventForge installation and operating-surface links.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({
      install: CODEX_INSTALL_COMMAND,
      docs: "https://github.com/sinequix/eventforge/blob/master/workfiles/CONFIGURATION.md",
      repository: "https://github.com/sinequix/eventforge",
    }),
    annotations: { readOnlyHint: true },
  });
}

// The console is its own chunk, so public visitors do not download it. A tab
// left open across a deploy can ask for a chunk that is gone.
const ConsoleGate = lazy(() =>
  import("./ConsoleGate").catch(() => ({
    default: () => <p role="alert">The console could not be loaded. Reload the page.</p>,
  })),
);

const isConsoleRoute =
  Boolean(window.eventforgeDesktop) ||
  window.location.pathname === "/console" ||
  window.location.pathname.startsWith("/console/");
const isWaitlistRoute = window.location.pathname === "/waitlist";
const isFeaturesRoute = window.location.pathname === "/features";
const isWalkthroughRoute = window.location.pathname === "/walkthrough";
const isAiInfoRoute =
  window.location.pathname === "/ai-info" || window.location.pathname === "/ai-info/";
captureSignInToken();
applyTheme(getInitialTheme());
void initializeAnalytics();
registerWebMcpTool();

const app = (
  <StrictMode>
    {isConsoleRoute ? (
      <Suspense fallback={<p role="status">Loading the console…</p>}>
        <ConsoleGate />
      </Suspense>
    ) : isWaitlistRoute ? (
      <WaitlistPage />
    ) : isFeaturesRoute ? (
      <FeaturesPage />
    ) : isWalkthroughRoute ? (
      <WalkthroughPage />
    ) : isAiInfoRoute ? (
      <AiInfoPage />
    ) : window.location.pathname === "/privacy" ? (
      <PrivacyPage />
    ) : window.location.pathname === "/terms" ? (
      <TermsPage />
    ) : (
      <LandingPage />
    )}
  </StrictMode>
);

const rootElement = document.getElementById("root")!;
// Hydrate only the markup that was rendered for this address. Anything else in
// the root is replaced.
const path = window.location.pathname.replace(/\/+$/, "") || "/";
if (rootElement.dataset.prerendered === path && rootElement.hasChildNodes()) {
  hydrateRoot(rootElement, app);
} else {
  createRoot(rootElement).render(app);
}

// In its own root, so the prerendered page hydrates without it.
if (!isConsoleRoute) {
  const consentElement = document.createElement("div");
  document.body.append(consentElement);
  createRoot(consentElement).render(
    <StrictMode>
      <ConsentBanner />
    </StrictMode>,
  );
}
