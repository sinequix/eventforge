import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import ConsoleGate from "./ConsoleGate";
import AiInfoPage from "./AiInfoPage";
import FeaturesPage from "./FeaturesPage";
import LandingPage from "./LandingPage";
import { captureSignInToken } from "./SignInPage";
import WaitlistPage from "./WaitlistPage";
import { initializeAnalytics } from "./analytics";
import "./styles.css";
import { applyTheme, getInitialTheme } from "./theme";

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
      install:
        "codex mcp add eventforge -- npx -y --package github:sinequix/eventforge eventforge-mcp",
      docs: "https://github.com/sinequix/eventforge/blob/master/workfiles/CONFIGURATION.md",
      repository: "https://github.com/sinequix/eventforge",
    }),
    annotations: { readOnlyHint: true },
  });
}

const isConsoleRoute =
  Boolean(window.eventforgeDesktop) ||
  window.location.pathname === "/console" ||
  window.location.pathname.startsWith("/console/");
const isWaitlistRoute = window.location.pathname === "/waitlist";
const isFeaturesRoute = window.location.pathname === "/features";
const isAiInfoRoute =
  window.location.pathname === "/ai-info" || window.location.pathname === "/ai-info/";
captureSignInToken();
applyTheme(getInitialTheme());
void initializeAnalytics();
registerWebMcpTool();

const app = (
  <StrictMode>
    {isConsoleRoute ? (
      <ConsoleGate />
    ) : isWaitlistRoute ? (
      <WaitlistPage />
    ) : isFeaturesRoute ? (
      <FeaturesPage />
    ) : isAiInfoRoute ? (
      <AiInfoPage />
    ) : (
      <LandingPage />
    )}
  </StrictMode>
);

const rootElement = document.getElementById("root")!;
if (isAiInfoRoute && rootElement.hasChildNodes()) {
  hydrateRoot(rootElement, app);
} else {
  createRoot(rootElement).render(app);
}
