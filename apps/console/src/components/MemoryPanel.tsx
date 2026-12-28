import { type FormEvent, useEffect, useRef, useState } from "react";
import { MemoryStick } from "lucide-react";
import type { MemoryItem } from "../api";
import { useApi } from "../api-context";
import { formatDate } from "./format";
import { Empty, Panel } from "./ui";

export function MemoryPanel() {
  const api = useApi();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ query: string; items: MemoryItem[] }>();
  const [error, setError] = useState<string>();
  const current = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => current.current?.abort(), []);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const items = await api.memory(text, controller.signal);
      if (controller.signal.aborted) return;
      setResult({ query: text, items });
    } catch (caught) {
      if (controller.signal.aborted) return;
      setResult(undefined);
      setError(caught instanceof Error ? caught.message : "Search failed.");
    }
    setBusy(false);
  };

  return (
    <Panel title="Project memory" icon={<MemoryStick size={17} />}>
      <form role="search" className="flex gap-2" onSubmit={(event) => void search(event)}>
        <input
          type="search"
          aria-label="Search project memory"
          placeholder="Words to look for"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="forge-input min-w-0 flex-1 rounded-lg px-3 py-2 text-sm"
        />
        <button type="submit" className="quiet-button text-xs" disabled={busy || !query.trim()}>
          {busy ? "Searching…" : "Search"}
        </button>
      </form>
      <p className="muted-text mt-2 text-xs">
        Finds memories containing any of the words, at most {api.hosted ? 20 : 8}.
      </p>
      <div className="mt-3 space-y-2.5" aria-live="polite">
        {error && (
          <div role="alert" className="resource-error rounded-lg px-4 py-3 text-sm">
            {error}
          </div>
        )}
        {result && result.items.length === 0 && (
          <Empty text={`No memory matches “${result.query}”.`} />
        )}
        {result?.items.map((item) => (
          <article key={item.id} className="soft-card rounded-lg p-3.5">
            <p className="secondary-text break-words text-sm leading-5">{item.text}</p>
            <p className="dim-text mt-2 text-xs">
              {item.origin === "verified" ? (
                "From a verified event"
              ) : (
                <span className="validation-fail font-semibold">Unverified origin</span>
              )}{" "}
              · {formatDate(item.createdAt)}
              {item.tags.length > 0 && ` · ${item.tags.join(", ")}`}
            </p>
          </article>
        ))}
      </div>
    </Panel>
  );
}
