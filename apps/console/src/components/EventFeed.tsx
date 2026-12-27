import { useState } from "react";
import { Activity } from "lucide-react";
import type { EventItem } from "../api";
import type { Resource } from "../use-dashboard";
import { relativeTime } from "./format";
import { Empty, Panel, ResourceBoundary, ViewAll } from "./ui";

const PREVIEW = 7;
// Rows added at a time, so a long history does not render all at once.
const STEP = 50;

/**
 * Filters what `GET /events` returned. The dashboard already polls the whole
 * list, so searching it costs no extra requests.
 */
export function filterEvents(
  events: EventItem[],
  query: string,
  provider: string,
  trust: string,
): EventItem[] {
  const needle = query.trim().toLowerCase();
  return events.filter(
    (event) =>
      (!provider || event.provider === provider) &&
      (!trust || event.signatureStatus === trust) &&
      (!needle ||
        [
          event.topic,
          event.provider,
          event.repository,
          event.id,
          event.providerDeliveryId,
          JSON.stringify(event.payload),
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle)),
  );
}

function providerColor(provider: string): string {
  return provider === "github"
    ? "provider-github"
    : provider === "linear"
      ? "provider-linear"
      : "provider-sentry";
}

export function EventFeed({
  resource,
  onOpen,
}: {
  resource: Resource<EventItem[]>;
  onOpen: (event: EventItem) => void;
}) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState("");
  const [trust, setTrust] = useState("");
  const [limit, setLimit] = useState(STEP);
  const matches = all ? filterEvents(resource.data, query, provider, trust) : resource.data;
  const shown = matches.slice(0, all ? limit : PREVIEW);
  const values = (pick: (event: EventItem) => string) =>
    [...new Set(resource.data.map(pick))].sort();

  return (
    <Panel
      title="Live event feed"
      icon={<Activity size={17} />}
      action={<span className="muted-text text-xs">Auto-refreshes every 5s</span>}
    >
      <ResourceBoundary resource={resource} empty="No events yet — run a demo to begin.">
        {all && (
          <div className="mb-3 flex flex-wrap gap-2">
            <input
              type="search"
              aria-label="Search events"
              placeholder="Search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLimit(STEP);
              }}
              className="forge-input min-w-0 flex-1 rounded-lg px-3 py-2 text-sm"
            />
            <select
              aria-label="Filter by provider"
              value={provider}
              onChange={(event) => setProvider(event.target.value)}
              className="forge-input rounded-lg px-2 py-2 text-sm"
            >
              <option value="">All providers</option>
              {values((event) => event.provider).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by trust"
              value={trust}
              onChange={(event) => setTrust(event.target.value)}
              className="forge-input rounded-lg px-2 py-2 text-sm"
            >
              <option value="">Any trust</option>
              {values((event) => event.signatureStatus).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>
        )}
        {shown.length === 0 ? (
          <Empty text="No event matches." />
        ) : (
          <div className={`feed-list divide-y ${all ? "max-h-[32rem] overflow-y-auto" : ""}`}>
            {shown.map((event) => (
              <button
                type="button"
                key={event.id}
                className="flex w-full items-center gap-3 py-3.5 text-left"
                aria-haspopup="dialog"
                onClick={() => onOpen(event)}
              >
                <span
                  className={`provider-badge rounded-md px-2 py-1 text-xs font-medium ${providerColor(event.provider)}`}
                >
                  {event.provider}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {event.topic}{" "}
                    <span
                      className={
                        event.signatureStatus === "verified" || event.signatureStatus === "demo"
                          ? "muted-text font-normal"
                          : "validation-fail font-semibold"
                      }
                    >
                      · {event.signatureStatus}
                    </span>
                  </span>
                  <span className="muted-text mt-0.5 block text-xs">
                    {Object.keys(event.payload).length} normalized fields · secrets redacted
                  </span>
                </span>
                <span className="muted-text text-xs">{relativeTime(event.receivedAt)}</span>
              </button>
            ))}
          </div>
        )}
        {all && matches.length > shown.length && (
          <button
            type="button"
            className="quiet-button mr-2 mt-3 text-xs"
            onClick={() => setLimit(limit + STEP)}
          >
            Show more ({matches.length - shown.length} left)
          </button>
        )}
        <ViewAll
          total={resource.data.length}
          preview={PREVIEW}
          all={all}
          onToggle={() => setAll(!all)}
        />
      </ResourceBoundary>
    </Panel>
  );
}
