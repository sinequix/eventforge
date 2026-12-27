import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EventForgeStore, forgeFilesDigest } from "@eventforge/core";
import { createApp } from "../src/app.js";

const prompt = "Connect Linear to GitHub and create a pull request only after approval";

describe("Forge decisions bound to the generated files", () => {
  it("separates file lists that concatenate to the same text", () => {
    expect(forgeFilesDigest([{ path: "ab", content: "c" }])).not.toBe(
      forgeFilesDigest([{ path: "a", content: "bc" }]),
    );
    expect(forgeFilesDigest([])).toBeUndefined();
  });

  it("refuses a stale digest and replays an exact decision", async () => {
    const store = new EventForgeStore();
    const app = await createApp({ store, persistAudit: false });
    const created = (
      await app.inject({ method: "POST", url: "/forge", payload: { prompt } })
    ).json();
    const encoded = JSON.stringify(
      created.generatedFiles.map((file: { path: string; content: string }) => [
        file.path,
        file.content,
      ]),
    );
    expect(created.filesDigest).toBe(createHash("sha256").update(encoded).digest("hex"));
    expect((await app.inject({ method: "GET", url: "/forge" })).json()[0].filesDigest).toBe(
      created.filesDigest,
    );
    expect(store.forgeById(created.id)).not.toHaveProperty("filesDigest");

    const decide = (filesDigest: string) =>
      app.inject({
        method: "POST",
        url: `/forge/${created.id}/decision`,
        headers: { "idempotency-key": "decision-1" },
        payload: { approved: true, filesDigest },
      });
    const stale = await decide("0".repeat(64));
    expect(stale.statusCode).toBe(409);
    expect(stale.json().job).toMatchObject({
      status: "validated",
      filesDigest: created.filesDigest,
    });
    expect(store.forgeById(created.id)!.status).toBe("validated");

    expect((await decide(created.filesDigest)).json().status).toBe("approved");
    expect((await decide(created.filesDigest)).statusCode).toBe(200);
    await app.close();
  });
});
