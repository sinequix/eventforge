import { describe, expect, it } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../src/app.js";

describe("PATCH /workflows/:id/policy", () => {
  it("refuses an incomplete policy and names the missing fields", async () => {
    const store = new EventForgeStore();
    const app = await createApp({ store, persistAudit: false });
    const workflow = store.workflows()[0]!;
    const before = structuredClone(workflow.policy);

    const response = await app.inject({
      method: "PATCH",
      url: `/workflows/${workflow.id}/policy`,
      payload: { approvalMode: "approval_required", allowedCapabilities: ["read"] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().missing).toEqual([
      "allowedRepositories",
      "allowedPaths",
      "allowedDomains",
      "allowedProviders",
    ]);
    expect(store.workflowById(workflow.id)!.policy).toEqual(before);
    await app.close();
  });
});
