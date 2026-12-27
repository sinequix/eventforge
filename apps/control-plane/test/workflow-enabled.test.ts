import { describe, expect, it } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { builtinWorkflowId, createApp } from "../src/app.js";

describe("PATCH /workflows/:id/enabled", () => {
  it("disables a workflow, audits it once and keeps it across restarts", async () => {
    const store = new EventForgeStore();
    const app = await createApp({ store, persistAudit: false });
    const id = builtinWorkflowId("demo-workspace", "ci-check-run");
    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url: `/workflows/${id}/enabled`, payload });

    expect((await patch({})).statusCode).toBe(400);
    expect((await patch({ enabled: false })).json()).toMatchObject({ enabled: false });
    await patch({ enabled: false });
    expect(store.auditEntries().filter((entry) => entry.subjectId === id)).toHaveLength(1);
    await app.close();

    const next = await createApp({ store, persistAudit: false });
    expect(store.workflowById(id)!.enabled).toBe(false);
    await next.close();
  });
});
