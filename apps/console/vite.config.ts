import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { removeAhrefsTag } from "./scripts/analytics-rules.mjs";
import { hermesCommandsPlugin } from "./scripts/hermes-commands.mjs";
import { mcpToolsPlugin } from "./scripts/mcp-tools.mjs";

// The hosted build keeps the Ahrefs tag from index.html. The dev server, which
// runs on loopback, and the desktop shell must not run it.
function withoutAhrefs(enabled: boolean): Plugin {
  return {
    name: "eventforge-no-ahrefs",
    transformIndexHtml: (html) => (enabled ? removeAhrefsTag(html) : html),
  };
}

export default defineConfig(({ command, mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [
    react(),
    tailwindcss(),
    mcpToolsPlugin(),
    hermesCommandsPlugin(),
    withoutAhrefs(command === "serve" || mode === "desktop"),
  ],
  server: { port: 5173 },
  test: {
    environment: "jsdom",
    coverage: {
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx", "src/prerender-ai-info-entry.tsx"],
      thresholds: { lines: 75, branches: 70 },
    },
  },
}));
