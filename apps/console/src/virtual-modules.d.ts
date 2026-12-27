// Built from plugins/hermes-eventforge/commands.py by scripts/hermes-commands.mjs.
declare module "virtual:eventforge-hermes-commands" {
  export const HERMES_COMMANDS: readonly string[];
}

// Built from packages/mcp-server/src/server.ts by scripts/mcp-tools.mjs.
declare module "virtual:eventforge-mcp-tools" {
  export const MCP_TOOLS: ReadonlyArray<{
    name: string;
    description: string;
    readOnly: boolean;
  }>;
}
