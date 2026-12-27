// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { HERMES_COMMANDS } from "virtual:eventforge-hermes-commands";
import { HERMES_COMMANDS_SOURCE, readHermesCommands } from "../scripts/hermes-commands.mjs";

it("reads the commands from the plugin's usage line", () => {
  expect(HERMES_COMMANDS).toEqual(readHermesCommands(readFileSync(HERMES_COMMANDS_SOURCE, "utf8")));
  expect(readHermesCommands('_USAGE = (\n    "Usage: /eventforge a|"\n    "b <id>"\n)\n')).toEqual([
    "a",
    "b <id>",
  ]);
  expect(() => readHermesCommands("nothing here")).toThrow("_USAGE");
});

it("keeps llms.txt on the current commands", () => {
  const llms = readFileSync(resolve("public/llms.txt"), "utf8");
  const listed = [...llms.matchAll(/`\/eventforge ([^`]+)`/g)].map((match) => match[1]);
  expect(listed).toEqual([...HERMES_COMMANDS]);
});
