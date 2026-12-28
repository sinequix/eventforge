import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { hermesCommandsPlugin } from "./scripts/hermes-commands.mjs";
import { mcpToolsPlugin } from "./scripts/mcp-tools.mjs";

export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [react(), tailwindcss(), mcpToolsPlugin(), hermesCommandsPlugin()],
  server: { port: 5173 },
  test: {
    environment: "jsdom",
    coverage: {
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx", "src/prerender-entry.tsx"],
      thresholds: { lines: 75, branches: 70 },
    },
  },
}));
