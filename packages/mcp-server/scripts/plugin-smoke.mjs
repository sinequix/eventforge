import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repositoryPlugin = resolve("plugins/eventforge");
const scratch = await mkdtemp(join(tmpdir(), "eventforge-plugin-"));
const installedPlugin = join(scratch, "eventforge");

try {
  await cp(repositoryPlugin, installedPlugin, { recursive: true });
  const manifest = JSON.parse(
    await readFile(join(installedPlugin, ".codex-plugin", "plugin.json"), "utf8"),
  );
  const mcpConfig = JSON.parse(await readFile(join(installedPlugin, ".mcp.json"), "utf8"));
  const configuredServer = mcpConfig.mcpServers?.eventforge;
  if (manifest.mcpServers !== "./.mcp.json" || !configuredServer) {
    throw new Error("Installed EventForge plugin does not reference its MCP configuration.");
  }
  if (!configuredServer.args?.some((argument) => argument.endsWith("eventforge-standalone.cjs"))) {
    throw new Error("Installed EventForge plugin must use the self-starting MCP bundle.");
  }

  const substitutePluginRoot = (value) => value.replaceAll("${PLUGIN_ROOT}", installedPlugin);
  const client = new Client({ name: "eventforge-plugin-smoke", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: configuredServer.command,
    args: (configuredServer.args ?? []).map(substitutePluginRoot),
    env: {
      ...process.env,
      ...configuredServer.env,
      PLUGIN_ROOT: installedPlugin,
    },
    stderr: "pipe",
  });
  let result;
  try {
    await client.connect(transport);
    result = await client.listTools();
  } finally {
    // Closing the client stops the server it started, also after a failure.
    await client.close();
  }

  if (result.tools.length !== 13) {
    throw new Error(
      `Installed EventForge plugin exposed ${result.tools.length} tools instead of 13.`,
    );
  }
  console.log(
    `Installed plugin initialized ${result.tools.length} MCP tools from its bundled server.`,
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
