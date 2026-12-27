import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createForgeDraft, EventForgeStore } from "../src/index.js";

const content = (prompt: string, path: string): string =>
  createForgeDraft("workspace", prompt).generatedFiles.find((file) => file.path === path)!.content;

// Every sequence that ends a line in JavaScript or TypeScript.
const lineBreaks: Array<[string, string]> = [
  ["LF", "\n"],
  ["CR", "\r"],
  ["CRLF", "\r\n"],
  ["line separator", "\u2028"],
  ["paragraph separator", "\u2029"],
];
const lines = (text: string): string[] => text.split(/\r\n|[\r\n\u2028\u2029]/);

describe("forge prompt confinement", () => {
  it.each(lineBreaks)("keeps a prompt with a %s on one data line", (_name, lineBreak) => {
    const prompt = `Watch CI failures${lineBreak}export const extraLine = 1;`;
    for (const path of ["src/connector.ts", "README.md"]) {
      const generated = lines(content(prompt, path));
      expect(generated).toHaveLength(lines(content("Watch CI failures", path)).length);
      expect(generated.filter((line) => line.includes("extraLine"))).toEqual([
        expect.stringMatching(path === "README.md" ? /^ {4}Watch CI/ : /^ {2}\/\/ Intent: /),
      ]);
    }
    expect(createForgeDraft("workspace", prompt).prompt).toBe(prompt);
  });

  it("keeps comment terminators and Markdown in data positions", () => {
    const prompt = "Watch */ failures # not a heading";
    expect(content(prompt, "src/connector.ts")).not.toContain("*/ failures");
    expect(content(prompt, "README.md")).toContain("\n    Watch */ failures # not a heading\n");
    expect(content(prompt, "eventforge.connector.json")).not.toContain("failures");
  });
});

describe("forge endpoint allowlist", () => {
  it.each([
    "https://api.github.com.example.com/hook",
    "https://api.github.com@example.com/hook",
    "https://user:pass@api.github.com/hook",
    "https://sentry.io,.example.com",
    "HTTPS://example.com/hook",
    "https:\\\\example.com/hook",
    "https://api.github.com/?next=https://example.com",
    `https://api.github.com${".".repeat(600)}.example.com`,
    "https://",
    "https:example.com/hook",
    "https://api.github.com\t.example.com",
    "https://api.github.com\uFEFF.example.com",
  ])("blocks a draft that references %s", (url) => {
    const job = createForgeDraft("workspace", `Send updates to ${url}`);
    expect(job.status).toBe("rejected");
    expect(job.validation.findings).toContain(
      "src/connector.ts: Generated connector references a non-allowlisted network endpoint.",
    );
  });

  it.each([
    "Read https://api.github.com",
    "Read https://api.github.com.",
    "Read HTTPS://API.GITHUB.COM/repos",
    'Read "https://api.linear.app/graphql", then stop',
    "Read (https://sentry.io), daily",
    "Read https://sentry.io:443/api",
    "Read https://api.github.com\nand report",
    "Use https: only",
  ])("accepts the allowlisted endpoint in %s", (prompt) => {
    expect(createForgeDraft("workspace", prompt).validation).toEqual({
      passed: true,
      findings: [],
    });
  });

  it("still blocks a prompt that only mentions a blocked construct", () => {
    expect(createForgeDraft("workspace", "Never run rm\n-rf on the runner").status).toBe(
      "rejected",
    );
  });
});

describe("forge decisions", () => {
  it("keeps the first decision and reports later ones as conflicts", () => {
    const store = new EventForgeStore();
    const job = store.addForge(createForgeDraft("workspace", "Watch GitHub events"));
    expect(store.decideForge(job.id, false, "first").error).toBeUndefined();
    for (const approved of [true, false]) {
      expect(store.decideForge(job.id, approved, "second")).toMatchObject({
        error: "conflict",
        message: "Forge job is already rejected.",
      });
    }
    expect(job).toMatchObject({ status: "rejected", approvedBy: "first" });
    expect(store.auditEntries().filter((entry) => entry.kind === "forge")).toHaveLength(1);
    expect(store.decideForge(randomUUID(), true, "owner").error).toBe("not_found");
  });
});
