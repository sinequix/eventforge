import { afterEach, describe, expect, it, vi } from "vitest";
import { EventForgeStore } from "@eventforge/core";
import { createApp } from "../src/app.js";
import type { RunNotification, WebhookNotifier } from "../src/notify.js";

describe("proposal expiry notifications", () => {
  afterEach(() => vi.useRealTimers());

  it("announces expiring and expired once each, without provider text", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const sent: RunNotification[] = [];
    const notifier = {
      notify: (notification: RunNotification) => String(sent.push(notification)),
    } as unknown as WebhookNotifier;
    const store = new EventForgeStore();
    const app = await createApp({ store, persistAudit: false, notifier });
    await app.inject({ method: "POST", url: "/events/demo", payload: {} });
    const action = store.actions()[0]!;
    const read = () => app.inject({ method: "GET", url: "/actions" });
    sent.length = 0;

    vi.setSystemTime(Date.parse(action.expiresAt!) - 30 * 60_000);
    await read();
    await read();
    expect(sent.map((item) => item.status)).toEqual(["expiring"]);
    expect(store.actionById(action.id)!.version).toBe(1);

    vi.setSystemTime(Date.parse(action.expiresAt!) + 1);
    await read();
    await read();
    expect(sent.map((item) => item.status)).toEqual(["expiring", "expired"]);
    for (const item of sent) {
      expect(item.link).toBeNull();
      expect(item.run.summary).toBeUndefined();
    }
    await app.close();
  });
});
