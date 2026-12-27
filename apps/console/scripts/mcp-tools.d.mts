import type { Plugin } from "vite";

export interface McpTool {
  name: string;
  description: string;
  readOnly: boolean;
}

export const MCP_SERVER_SOURCE: string;
export function readMcpTools(source: string): McpTool[];
export function mcpToolsPlugin(): Plugin;
