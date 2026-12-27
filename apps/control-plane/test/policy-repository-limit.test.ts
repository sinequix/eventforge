import { afterEach, describe, expect, it, vi } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { builtinWorkflowId, createApp } from "../src/app.js";

const ID = builtinWorkflowId("demo-workspace", "ci-check-run");

afterEach(() => vi.unstubAllEnvs());

async function change(allowedRepositories: string[]) {
  const store = new EventForgeStore();
  const app = await createApp({ store, persistAudit: false, notifier: null });
  const before = structuredClone(store.workflowById(ID)!.policy);
  const payload = { ...before, allowedRepositories };
  const preview = await app.inject({
    method: "POST",
    url: `/workflows/${ID}/policy/preview`,
    payload,
  });
  const patch = await app.inject({ method: "PATCH", url: `/workflows/${ID}/policy`, payload });
  const after = store.workflowById(ID)!.policy;
  await app.close();
  return { preview, patch, before, after };
}

describe("repository limit on built-in policy changes", () => {
  it("refuses a repository outside an explicit EVENTFORGE_ALLOWED_REPOS", async () => {
    vi.stubEnv("EVENTFORGE_ALLOWED_REPOS", "acme/one");

    const { preview, patch, before, after } = await change(["acme/one", "acme/other"]);

    expect(patch.statusCode).toBe(400);
    expect(patch.json().repositories).toEqual(["acme/other"]);
    expect(preview.statusCode).toBe(400);
    expect(preview.json()).toEqual(patch.json());
    expect(after).toEqual(before);
  });

  it("changes nothing without the explicit setting", async () => {
    vi.stubEnv("EVENTFORGE_ALLOWED_REPOS", "");

    const { preview, patch, after } = await change(["acme/other"]);

    expect(preview.statusCode).toBe(200);
    expect(patch.statusCode).toBe(200);
    expect(after.allowedRepositories).toEqual(["acme/other"]);
  });
});
