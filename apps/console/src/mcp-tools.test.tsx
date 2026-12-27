import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MCP_TOOLS } from "virtual:eventforge-mcp-tools";
import { MCP_SERVER_SOURCE, readMcpTools } from "../scripts/mcp-tools.mjs";
import { EVENTFORGE_TOOL_NAMES } from "../../../packages/mcp-server/src/server";
import FeaturesPage from "./FeaturesPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

it("lists exactly the tools the server exports", () => {
  expect(MCP_TOOLS.map((tool) => tool.name)).toEqual([...EVENTFORGE_TOOL_NAMES]);
  expect(MCP_TOOLS).toEqual(readMcpTools(readFileSync(MCP_SERVER_SOURCE, "utf8")));
});

it("calls a tool read-only only when the server says so", () => {
  const tools = readMcpTools(`
    export const EVENTFORGE_TOOL_NAMES = ["look", "change", "silent"] as const;
    const readOnly = { readOnlyHint: true };
    server.registerTool("look", { description: "Looks " + "only.", annotations: readOnly }, run);
    server.registerTool("change", { description: "Changes.", annotations: { readOnlyHint: false } }, run);
    server.registerTool("silent", { description: "Says nothing." }, run);
  `);
  expect(tools.map((tool) => [tool.name, tool.readOnly])).toEqual([
    ["look", true],
    ["change", false],
    ["silent", false],
  ]);
  expect(tools[0]!.description).toBe("Looks only.");
});

it("fails instead of publishing a partial list", () => {
  expect(() => readMcpTools(`const EVENTFORGE_TOOL_NAMES = ["missing"];`)).toThrow("missing");
  expect(() =>
    readMcpTools(`
      const EVENTFORGE_TOOL_NAMES = [];
      server.registerTool("extra", { description: "x" }, run);
    `),
  ).toThrow("extra");
});

it("shows every tool under read-only or acting on the features page", () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<FeaturesPage />));
  const namesIn = (id: string) =>
    [...container.querySelectorAll(`#${id} dt code`)].map((node) => node.textContent);

  expect(namesIn("mcp-tools-read")).toEqual(
    MCP_TOOLS.filter((tool) => tool.readOnly).map((tool) => tool.name),
  );
  expect(namesIn("mcp-tools-act")).toEqual(
    MCP_TOOLS.filter((tool) => !tool.readOnly).map((tool) => tool.name),
  );
  act(() => root.unmount());
  container.remove();
});
