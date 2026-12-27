import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";
import { readBounded } from "../src/validation.js";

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

  const call = (path: string, body?: unknown) =>
    raw(path, body === undefined ? undefined : JSON.stringify(body));

  async function raw(path: string, body?: string) {
    const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await worker.fetch(`http://state.test${path}`, {
      headers,
      ...(body === undefined ? {} : { method: "POST", body }),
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
    // Under the record limit, over the page budget.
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
    // Parses, but is nested too deeply to serialize again, so the write throws.
    const depth = 200_000;
    const response = await raw(
      "/v1/workspaces/failing/changes",
      `{"changes":[{"collection":"runs","id":"deep","body":{"id":"deep","n":${"[".repeat(depth)}${"]".repeat(depth)}}}]}`,
    );
    expect(response.status).toBe(422);
    // Either the Worker's own check or the write runs out of stack first, and
    // only the first one can name the record.
    expect(response.body).toEqual({
      error: expect.stringMatching(/^(Record deep|A record) cannot be serialized\.$/),
      code: "RECORD_UNSERIALIZABLE",
    });
  });

  it("still names the record that is too large", async () => {
    const response = await call("/v1/workspaces/failing/changes", {
      changes: [run("ok", "a"), run("too-big", "a".repeat(1_900_000))],
    });
    expect(response.status).toBe(422);
    expect(response.body).toEqual({
      error: "Record too-big is too large.",
      code: "RECORD_TOO_LARGE",
    });
    expect((await call("/v1/workspaces/failing/counts")).body).toEqual({});
  });

  it("accepts the largest batch the control plane sends, in three-byte characters", async () => {
    // The client closes a batch at 3,000,000 characters of record JSON: here about 9 MB.
    const changes = Array.from({ length: 20 }, (_, i) => run(`b${i}`, "€".repeat(149_900)));
    const characters = changes.reduce((sum, c) => sum + JSON.stringify(c.body).length, 0);
    expect(characters).toBeLessThanOrEqual(3_000_000);
    const response = await call("/v1/workspaces/full-batch/changes", { changes });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ applied: 20 });
  });

  it("bounds a body sent without a content-length by its bytes", async () => {
    const chunk = Buffer.from("€".repeat(100_000));
    const url = new URL("/v1/workspaces/chunked/changes", await worker.url);
    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest(
        url,
        { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      outgoing.on("error", reject);
      // 10.8 MB in 3.6 million characters, chunked because no length is declared.
      for (let i = 0; i < 36; i += 1) outgoing.write(chunk);
      outgoing.end();
    });
    expect(status).toBe(413);
  });

  it("answers 400 for a dedupe key that is not a string", async () => {
    for (const dedupeKey of [7, null, ["a"], { toString: null, valueOf: null }]) {
      const response = await call("/v1/workspaces/dedupe/changes", {
        changes: [{ collection: "events", id: "e1", body: { id: "e1", dedupeKey } }],
      });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "Event dedupeKey must be a string." });
    }
  });
});

describe("readBounded", () => {
  const post = (body: ReadableStream<Uint8Array> | string, length?: string) =>
    new Request("http://state.test/", {
      method: "POST",
      body,
      duplex: "half",
      headers: length === undefined ? {} : { "content-length": length },
    } as RequestInit);

  it("stops reading at the limit whatever content-length claims", async () => {
    for (const length of [undefined, "1", "-1", "nonsense"]) {
      let pulled = 0;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(100));
        },
      });
      expect(await readBounded(post(endless, length), 1_000)).toBeNull();
      expect(pulled).toBeLessThan(20);
    }
  });

  it("joins a character split between two chunks", async () => {
    const split = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0xe2, 0x82]));
        controller.enqueue(new Uint8Array([0xac]));
        controller.close();
      },
    });
    expect(await readBounded(post(split), 3)).toBe("€");
  });

  it("returns a body at the limit and refuses a declared length over it", async () => {
    expect(await readBounded(post("€€"), 6)).toBe("€€");
    expect(await readBounded(post("€€"), 5)).toBeNull();
    expect(await readBounded(post("a", "7"), 6)).toBeNull();
  });
});
