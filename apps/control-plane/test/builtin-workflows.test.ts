import { afterEach, describe, expect, it, vi } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { builtinWorkflowId, createApp } from "../src/app.js";

const ID = builtinWorkflowId("demo-workspace", "ci-check-run");

async function start(store: EventForgeStore) {
  const app = await createApp({ store, persistAudit: false, notifier: null });
  await app.close();
}

describe("built-in workflows across restarts", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps a tightened policy and a disabled flag, without new versions", async () => {
    const store = new EventForgeStore();
    await start(store);
    const first = store.workflowById(ID)!;
    store.updateWorkflowPolicy(ID, { ...first.policy, allowedPaths: ["src/only/**"], version: 2 });
    store.addWorkflow({ ...store.workflowById(ID)!, enabled: false });
    const audited = store.auditEntries().length;

    await start(store);
    await start(store);

    expect(store.workflowById(ID)).toMatchObject({
      enabled: false,
      policy: { version: 2, allowedPaths: ["src/only/**"] },
    });
    expect(store.auditEntries()).toHaveLength(audited);
  });

  it("narrows the stored allowlist to an explicit configuration and never widens it", async () => {
    vi.stubEnv("EVENTFORGE_ALLOWED_REPOS", "acme/one,acme/two");
    const store = new EventForgeStore();
    await start(store);

    vi.stubEnv("EVENTFORGE_ALLOWED_REPOS", "acme/two,acme/three");
    await start(store);

    const policy = store.workflowById(ID)!.policy;
    expect(policy.version).toBe(2);
    expect(policy.allowedRepositories).toContain("acme/two");
    expect(policy.allowedRepositories).not.toContain("acme/one");
    expect(policy.allowedRepositories).not.toContain("acme/three");
    expect(store.auditEntries().some((entry) => entry.message.includes("acme/one"))).toBe(true);

    vi.stubEnv("EVENTFORGE_ALLOWED_REPOS", "acme/one,acme/two");
    await start(store);
    expect(store.workflowById(ID)!.policy.allowedRepositories).not.toContain("acme/one");
    expect(store.workflowById(ID)!.policy.version).toBe(2);
  });
});
