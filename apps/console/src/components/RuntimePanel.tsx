import { Server } from "lucide-react";
import type { HealthItem, RelayItem } from "../api";
import type { Resource } from "../use-dashboard";
import { Empty, Panel } from "./ui";

export function RuntimePanel({
  health,
  relay,
}: {
  health: Resource<HealthItem | undefined>;
  relay: Resource<RelayItem | undefined>;
}) {
  return (
    <Panel title="Runtime & relay" icon={<Server size={17} />}>
      <div className="space-y-4">
        <Status title="Control plane" resource={health}>
          {(data) => [
            ["Health", data.ok ? "ok" : "not ok"],
            ["Runtime", data.runtime],
            ["Agent runner", data.runner],
            ["Store", data.storeMode],
          ]}
        </Status>
        <Status title="Local relay" resource={relay}>
          {(data) => [
            ["State", data.state],
            ["Provider", data.provider],
            ["Public URL", data.publicUrl],
            ["Webhook endpoint", data.endpoint],
            ["Tunnel", data.tunnelName],
            [data.state === "unavailable" ? "Reason" : "Error", data.error],
          ]}
        </Status>
      </div>
    </Panel>
  );
}

/** Rows without a value are left out. */
function Status<T>({
  title,
  resource,
  children,
}: {
  title: string;
  resource: Resource<T | undefined>;
  children: (data: T) => Array<[string, string | undefined]>;
}) {
  return (
    <div>
      <h4 className="mb-2 text-sm font-medium">{title}</h4>
      {resource.error && (
        <p className="resource-warning mb-2 text-xs" role="status">
          {resource.data === undefined
            ? `Unable to load: ${resource.error}`
            : "Showing cached data · refresh failed"}
        </p>
      )}
      {resource.data === undefined ? (
        !resource.error && <Empty text="Loading control plane…" />
      ) : (
        <dl className="soft-card space-y-1.5 rounded-lg p-3.5 text-sm">
          {children(resource.data)
            .filter(([, value]) => value !== undefined)
            .map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="muted-text shrink-0">{label}</dt>
                <dd className="secondary-text break-all text-right">{value}</dd>
              </div>
            ))}
        </dl>
      )}
    </div>
  );
}
