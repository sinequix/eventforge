import { readFileSync } from "node:fs";
import ts from "typescript";
import { runInNewContext } from "node:vm";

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
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  runInNewContext(outputText, {
    require: (id: string) => {
      if (id !== "electron") throw new Error(`A sandboxed preload cannot require ${id}.`);
      return electron;
    },
    ...globals,
  });
}
