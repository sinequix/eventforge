import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

/** The options the build uses, so that dropping one of them fails these tests. */
function buildOptions(): ts.CompilerOptions {
  const file = fileURLToPath(new URL("../tsconfig.build.json", import.meta.url));
  const { config } = ts.readConfigFile(file, ts.sys.readFile);
  return ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    fileURLToPath(new URL("..", import.meta.url)),
  ).options;
}

/**
 * Compiles a preload as the build does and runs it as a sandboxed window would: a plain
 * script whose only module is `electron`. A leftover import or export fails to parse.
 */
export function runPreload(
  name: string,
  electron: unknown,
  globals: Record<string, unknown> = {},
): void {
  const source = readFileSync(new URL(`../src/${name}.cts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: `${name}.cts`,
    compilerOptions: buildOptions(),
  });
  runInNewContext(outputText, {
    require: (id: string) => {
      if (id !== "electron") throw new Error(`A sandboxed preload cannot require ${id}.`);
      return electron;
    },
    ...globals,
  });
}
