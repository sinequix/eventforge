// The /eventforge commands the site lists, read from the Hermes plugin's usage
// line when the site is built.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERMES_COMMANDS_SOURCE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/hermes-eventforge/commands.py",
);

// Each entry keeps its argument, for example "replay <id>".
export function readHermesCommands(source) {
  // Python may split a long line into adjacent strings.
  const block = /^_USAGE\s*=\s*(\([^)]*\)|.*)$/m.exec(source)?.[1];
  const usage = [...(block ?? "").matchAll(/"([^"]*)"/g)].map((match) => match[1]).join("");
  const commands = /^Usage: \/eventforge (.+)$/.exec(usage)?.[1];
  if (!commands) throw new Error("Hermes command list: cannot read _USAGE in commands.py");
  return commands.split("|").map((command) => command.trim());
}

const VIRTUAL_ID = "virtual:eventforge-hermes-commands";

export function hermesCommandsPlugin() {
  return {
    name: "eventforge-hermes-commands",
    resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
    load(id) {
      if (id !== `\0${VIRTUAL_ID}`) return undefined;
      this.addWatchFile(HERMES_COMMANDS_SOURCE);
      const commands = readHermesCommands(readFileSync(HERMES_COMMANDS_SOURCE, "utf8"));
      return `export const HERMES_COMMANDS = ${JSON.stringify(commands)};`;
    },
  };
}
