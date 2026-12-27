import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";

const TOKEN = "state-test-token-0123456789";
const persistDir = mkdtempSync(join(tmpdir(), "eventforge-state-limits-"));
type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;
type Page = { records: { id: string; seq: number }[]; next: number | null };

const PAGE_BUDGET_BYTES = 1024 * 1024;

describe("eventforge-state limits (local workerd)", () => {
  let worker: Worker;
  beforeAll(async () => {
    worker = await unstable_startWorker({
      config: new URL("../wrangler.jsonc", import.meta.url).pathname,
      bindings: { STATE_API_TOKEN: { type: "secret_text", value: TOKEN } },
      dev: {
        persist: persistDir,
        server: { hostname: "127.0.0.1", port: 0 },
        inspector: false,
        remote: false,
      },
    });
    await worker.ready;
  });
  afterAll(async () => {
    await worker?.dispose();
    rmSync(persistDir, { recursive: true, force: true });
  });

  async function call(path: string, body?: unknown) {
    const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await worker.fetch(`http://state.test${path}`, {
      headers,
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // An unhandled error is not JSON; the status assertion reports it.
    }
    return {
      status: response.status,
      bytes: Buffer.byteLength(text),
      body: parsed as Record<string, unknown>,
    };
  }

  const run = (id: string, text: string) => ({ collection: "runs", id, body: { id, text } });

  async function write(workspace: string, id: string, text: string) {
    const response = await call(`/v1/workspaces/${workspace}/changes`, {
      changes: [run(id, text)],
    });
    expect(response.status).toBe(200);
  }

  /** Follows `next` the way the control plane does, collecting every page. */
  async function walk(workspace: string) {
    const pages: { ids: string[]; bytes: number }[] = [];
    let after = 0;
    for (;;) {
      const response = await call(`/v1/workspaces/${workspace}/records?after=${after}&limit=1000`);
      expect(response.status).toBe(200);
      const page = response.body as unknown as Page;
      pages.push({ ids: page.records.map((record) => record.id), bytes: response.bytes });
      if (page.next === null) return pages;
      expect(page.next).toBe(page.records.at(-1)!.seq);
      after = page.next;
    }
  }

  it("bounds pages by UTF-8 bytes without skipping or repeating records", async () => {
    // 150,000 characters, 450 kB of UTF-8: a character count would fit all five in one page.
    const text = "€".repeat(150_000);
    const ids = ["m1", "m2", "m3", "m4", "m5"];
    for (const id of ids) await write("multibyte", id, text);
    const pages = await walk("multibyte");
    expect(pages.flatMap((page) => page.ids)).toEqual(ids);
    expect(pages.length).toBeGreaterThan(1);
    // The envelope around each record adds a few hundred bytes at most.
    for (const page of pages) expect(page.bytes).toBeLessThan(PAGE_BUDGET_BYTES + 1_000);
  });

  it("returns a record larger than the page budget on its own and moves past it", async () => {
    await write("oversized", "small-1", "a");
    // Under the 2 MB row limit, over the page budget.
    await write("oversized", "huge", "€".repeat(500_000));
    await write("oversized", "small-2", "b");
    const pages = await walk("oversized");
    expect(pages.map((page) => page.ids)).toEqual([["small-1"], ["huge"], ["small-2"]]);
    // A cut page leaves rows unread; the next write must still apply.
    await write("oversized", "after-cut", "c");
    expect((await walk("oversized")).flatMap((page) => page.ids)).toEqual([
      "small-1",
      "huge",
      "small-2",
      "after-cut",
    ]);
  });

  it("keeps the row limit and its cursor for small records", async () => {
    for (const id of ["a", "b", "c"]) await write("rows", id, id);
    const first = await call("/v1/workspaces/rows/records?limit=2");
    expect((first.body as unknown as Page).records.map((r) => r.id)).toEqual(["a", "b"]);
    const rest = await call(`/v1/workspaces/rows/records?after=${first.body.next}&limit=2`);
    expect(rest.body).toMatchObject({ records: [{ id: "c" }], next: null });
    // Above the maximum is still clamped rather than refused.
    expect((await call("/v1/workspaces/rows/records?limit=5000")).status).toBe(200);
    for (const after of ["1.5", "Infinity", "abc"])
      expect((await call(`/v1/workspaces/rows/records?after=${after}`)).status).toBe(200);
    // The first write alone registers a workspace; none of these asked with `register=1`.
    expect((await call("/v1/workspaces")).body).toEqual({
      workspaces: ["multibyte", "oversized", "rows"],
    });
  });

  it("answers 400 for a badly encoded workspace name", async () => {
    for (const path of ["%E0%A4%A/counts", "%/records", "%zz/changes"]) {
      const response = await call(`/v1/workspaces/${path}`);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "Invalid workspace." });
    }
  });

  it("answers 400 for a fractional limit", async () => {
    for (const limit of ["1.5", "2.000001"]) {
      const response = await call(`/v1/workspaces/rows/records?limit=${limit}`);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "limit must be a whole number." });
    }
  });

  it("does not return internal error text when a write fails", async () => {
    // A dedupe key that cannot be converted to a string makes the write throw.
    const response = await call("/v1/workspaces/failing/changes", {
      changes: [
        {
          collection: "events",
          id: "e1",
          body: { id: "e1", dedupeKey: { toString: null, valueOf: null } },
        },
      ],
    });
    expect(response.status).toBe(422);
    expect(response.body).toEqual({ error: "Write failed." });
  });

  it("still names the record that is too large", async () => {
    const response = await call("/v1/workspaces/failing/changes", {
      changes: [run("ok", "a"), run("too-big", "a".repeat(1_900_000))],
    });
    expect(response.status).toBe(422);
    expect(response.body).toEqual({ error: "Record too-big is too large." });
    expect((await call("/v1/workspaces/failing/counts")).body).toEqual({});
  });
});
