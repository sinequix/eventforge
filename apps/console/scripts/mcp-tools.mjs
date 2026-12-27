// The MCP tool reference on the site is read from the server's source when the
// site is built, so it cannot list a tool the server lacks or miss one it has.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const MCP_SERVER_SOURCE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../packages/mcp-server/src/server.ts",
);

const unwrap = (node) =>
  node && (ts.isAsExpression(node) || ts.isParenthesizedExpression(node))
    ? unwrap(node.expression)
    : node;

export function readMcpTools(source) {
  const file = ts.createSourceFile("server.ts", source, ts.ScriptTarget.Latest, true);
  const constants = new Map();
  const registrations = new Map();

  const resolved = (node) => {
    const value = unwrap(node);
    return value && ts.isIdentifier(value) ? resolved(constants.get(value.text)) : value;
  };

  const text = (node) => {
    const value = resolved(node);
    if (!value) return undefined;
    if (ts.isStringLiteralLike(value)) return value.text;
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = text(value.left);
      const right = text(value.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    return undefined;
  };

  const property = (node, name) => {
    const object = resolved(node);
    if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
    // The last one wins, as it does when the object is built.
    for (const member of [...object.properties].reverse()) {
      if (ts.isSpreadAssignment(member)) {
        const inherited = property(member.expression, name);
        if (inherited) return inherited;
      } else if (member.name?.getText(file) === name) {
        if (ts.isPropertyAssignment(member)) return member.initializer;
        if (ts.isShorthandPropertyAssignment(member)) return member.name;
      }
    }
    return undefined;
  };

  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      constants.set(node.name.text, node.initializer);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "registerTool"
    ) {
      const [name, config] = node.arguments;
      const toolName = text(name);
      if (toolName !== undefined) registrations.set(toolName, config);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  const list = resolved(constants.get("EVENTFORGE_TOOL_NAMES"));
  if (!list || !ts.isArrayLiteralExpression(list)) {
    throw new Error("MCP tool reference: EVENTFORGE_TOOL_NAMES is not a list of names");
  }
  const names = list.elements.map((element) => text(element));
  const unlisted = [...registrations.keys()].filter((name) => !names.includes(name));
  if (unlisted.length > 0) {
    throw new Error(`MCP tool reference: not in EVENTFORGE_TOOL_NAMES: ${unlisted.join(", ")}`);
  }

  return names.map((name) => {
    const config = registrations.get(name);
    const description = config && text(property(config, "description"));
    if (!name || !description) {
      throw new Error(`MCP tool reference: cannot read the registration of ${name}`);
    }
    // A tool is read-only only when the server says so.
    const hint = resolved(property(property(config, "annotations"), "readOnlyHint"));
    return { name, description, readOnly: hint?.kind === ts.SyntaxKind.TrueKeyword };
  });
}

const VIRTUAL_ID = "virtual:eventforge-mcp-tools";

export function mcpToolsPlugin() {
  return {
    name: "eventforge-mcp-tools",
    resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
    load(id) {
      if (id !== `\0${VIRTUAL_ID}`) return undefined;
      this.addWatchFile(MCP_SERVER_SOURCE);
      const tools = readMcpTools(readFileSync(MCP_SERVER_SOURCE, "utf8"));
      return `export const MCP_TOOLS = ${JSON.stringify(tools)};`;
    },
  };
}
