import { describe, expect, it } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { builtinWorkflowId, createApp } from "../src/app.js";

describe("Sentry and Linear built-in workflows", () => {
  it.each(["sentry", "linear"] as const)(
    "starts nothing for %s until enabled, then investigates without a proposal",
    async (provider) => {
      const store = new EventForgeStore();
      const app = await createApp({ store, persistAudit: false, notifier: null });
      const id = builtinWorkflowId("demo-workspace", `${provider}-issues`);
      const demo = () => app.inject({ method: "POST", url: "/events/demo", payload: { provider } });

      expect(store.workflowById(id)).toMatchObject({ enabled: false });
      expect((await demo()).json().runs).toEqual([]);

      await app.inject({
        method: "PATCH",
        url: `/workflows/${id}/enabled`,
        payload: { enabled: true },
      });
      // Demo delivery ids are timestamps, so wait for a new one.
      await new Promise((resolve) => setTimeout(resolve, 2));
      expect((await demo()).json().runs).toMatchObject([{ status: "completed" }]);
      expect(store.actions()).toEqual([]);
      await app.close();
    },
  );
});
