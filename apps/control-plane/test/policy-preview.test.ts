import { describe, expect, it } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../src/app.js";

describe("POST /workflows/:id/policy/preview", () => {
  it("reports what a narrower policy would change without storing anything", async () => {
    const store = new EventForgeStore();
    const app = await createApp({ store, persistAudit: false, notifier: null });
    await app.inject({ method: "POST", url: "/events/demo", payload: {} });
    const action = store.actions()[0]!;
    const workflow = store.workflowById(action.workflowId)!;
    const before = structuredClone({ policy: workflow.policy, audit: store.auditEntries() });

    const response = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/policy/preview`,
      payload: { ...workflow.policy, allowedRepositories: [] },
    });

    expect(response.json()).toMatchObject({
      changed: true,
      currentVersion: 1,
      proposedVersion: 2,
      events: [{ current: { outcome: "proposal" }, proposed: { outcome: "denied" } }],
      pendingProposals: [{ id: action.id, invalidated: true, allowedByProposedPolicy: false }],
    });
    expect({ policy: workflow.policy, audit: store.auditEntries() }).toEqual(before);
    await app.close();
  });
});
