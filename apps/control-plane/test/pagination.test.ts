import { describe, expect, it } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../src/app.js";

describe("list paging", () => {
  async function seeded() {
    const store = new EventForgeStore();
    for (const id of ["a", "b", "c"]) store.audit("w1", "connector", id, id);
    store.audit("w2", "connector", "other", "other");
    const app = await createApp({ store, persistAudit: false });
    const get = (query: string) => app.inject({ method: "GET", url: `/audit?${query}` });
    return { app, get };
  }

  const subjects = (response: { json: () => Array<{ subjectId: string }> }) =>
    response.json().map((entry) => entry.subjectId);

  it("keeps the default response and pages on request", async () => {
    const { app, get } = await seeded();
    expect(subjects(await get("workspaceId=w1"))).toEqual(["c", "b", "a"]);
    const first = await get("workspaceId=w1&limit=2");
    expect(subjects(first)).toEqual(["c", "b"]);
    const next = await get(`workspaceId=w1&limit=2&cursor=${first.headers["x-next-cursor"]}`);
    expect(subjects(next)).toEqual(["a"]);
    expect(next.headers["x-next-cursor"]).toBeUndefined();
    await app.close();
  });

  it("refuses a bad limit or cursor", async () => {
    const { app, get } = await seeded();
    expect((await get("limit=0")).statusCode).toBe(400);
    expect((await get("cursor=unknown")).statusCode).toBe(400);
    await app.close();
  });

  it("filters local runs by workspace", async () => {
    const { app } = await seeded();
    await app.inject({ method: "POST", url: "/events/demo", payload: { provider: "github" } });
    const runs = async (workspaceId: string) =>
      (await app.inject({ method: "GET", url: `/runs?workspaceId=${workspaceId}` })).json();
    expect(await runs("demo-workspace")).not.toHaveLength(0);
    expect(await runs("w2")).toEqual([]);
    await app.close();
  });
});
