import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ActionItem,
  type ApiClient,
  type AuditItem,
  type ConnectionItem,
  type ConnectorItem,
  type EventItem,
  type ForgeItem,
  type HealthItem,
  type RelayItem,
  type RunItem,
  type UsageItem,
  type WorkflowItem,
} from "./api";
import { useApi } from "./api-context";

export type Resource<T> = {
  data: T;
  error?: string;
  /** The HTTP status behind `error`, when the server answered. */
  errorStatus?: number;
  loading: boolean;
  updatedAt?: number;
};

type DashboardResources = {
  events: Resource<EventItem[]>;
  actions: Resource<ActionItem[]>;
  runs: Resource<RunItem[]>;
  audit: Resource<AuditItem[]>;
  connectors: Resource<ConnectorItem[]>;
  forges: Resource<ForgeItem[]>;
  workflows: Resource<WorkflowItem[]>;
  health: Resource<HealthItem | undefined>;
  relay: Resource<RelayItem | undefined>;
  // Fetched from the hosted service only.
  connections: Resource<ConnectionItem[]>;
  usage: Resource<UsageItem | undefined>;
};

type ResourceKey = keyof DashboardResources;
export type ConnectionStatus = "online" | "degraded" | "offline" | "connecting";

export function getConnectionStatus(
  resources: Array<Pick<Resource<unknown>, "error" | "updatedAt">>,
): ConnectionStatus {
  const loaded = resources.filter((resource) => resource.updatedAt !== undefined).length;
  const failed = resources.filter((resource) => resource.error !== undefined).length;
  if (loaded === 0 && failed === 0) return "connecting";
  // Cached data stays on screen, but it says nothing about reachability.
  if (loaded === 0 || failed === resources.length) return "offline";
  return failed > 0 ? "degraded" : "online";
}

const empty = <T>(data: T): Resource<T> => ({ data, loading: true });
const initial: DashboardResources = {
  events: empty<EventItem[]>([]),
  actions: empty<ActionItem[]>([]),
  runs: empty<RunItem[]>([]),
  audit: empty<AuditItem[]>([]),
  connectors: empty<ConnectorItem[]>([]),
  forges: empty<ForgeItem[]>([]),
  workflows: empty<WorkflowItem[]>([]),
  health: empty<HealthItem | undefined>(undefined),
  relay: empty<RelayItem | undefined>(undefined),
  connections: empty<ConnectionItem[]>([]),
  usage: empty<UsageItem | undefined>(undefined),
};

type Loaders = {
  [K in ResourceKey]?: (signal?: AbortSignal) => Promise<DashboardResources[K]["data"]>;
};

function loadersFor(client: ApiClient): Loaders {
  return {
    events: client.events,
    actions: client.actions,
    runs: client.runs,
    audit: client.audit,
    connectors: client.connectors,
    forges: client.forges,
    workflows: client.workflows,
    health: client.health,
    // The hosted service has no relay, and only it has connections and usage.
    ...(client.hosted
      ? { connections: client.connections, usage: client.usage }
      : { relay: client.relay }),
  };
}

// These change rarely. Polling them less keeps one console under a remote control
// plane's limit of 120 requests a minute.
const SLOW: ReadonlySet<ResourceKey> = new Set([
  "workflows",
  "health",
  "relay",
  "connections",
  "usage",
]);
const SLOW_INTERVAL_MS = 30_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed.";
}

export function useDashboard(pollInterval = 5_000) {
  const client = useApi();
  const loaders = useMemo(() => loadersFor(client), [client]);
  const [resources, setResources] = useState<DashboardResources>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef<Promise<void> | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const slowFetchedAt = useRef(0);

  // Replaces any fetch already running: its answers may predate a change, and
  // aborting it keeps them from overwriting newer ones.
  const load = useCallback(
    (includeSlow: boolean): Promise<void> => {
      if (includeSlow) slowFetchedAt.current = Date.now();
      controller.current?.abort();
      const nextController = new AbortController();
      controller.current = nextController;

      const operation: Promise<void> = Promise.all(
        Object.entries(loaders).map(async ([untypedKey, loader]) => {
          const key = untypedKey as ResourceKey;
          if (!includeSlow && SLOW.has(key)) return;
          try {
            const data = await loader(nextController.signal);
            if (nextController.signal.aborted) return;
            setResources((current) => ({
              ...current,
              [key]: { data, loading: false, updatedAt: Date.now() },
            }));
          } catch (error) {
            if (nextController.signal.aborted) return;
            const errorStatus = (error as { status?: number } | undefined)?.status;
            setResources((current) => ({
              ...current,
              [key]: { ...current[key], loading: false, error: errorMessage(error), errorStatus },
            }));
          }
        }),
      )
        // Operations run side by side, so this fetch may have been replaced. Its
        // caller is waiting for fresh data and gets it from the replacement.
        .then(() => (controller.current === nextController ? undefined : inFlight.current))
        .finally(() => {
          if (controller.current === nextController) {
            controller.current = undefined;
            inFlight.current = undefined;
          }
        });
      inFlight.current = operation;
      return operation;
    },
    [loaders],
  );

  /** Fetches everything, as after a change or on request. */
  const refresh = useCallback(() => load(true), [load]);

  /** A refresh the user asked for, which is the only kind `refreshing` reports. */
  const refreshOnRequest = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  useEffect(() => {
    let timer: number | undefined;
    // A hidden tab does not poll; returning to it fetches at once.
    const follow = () => {
      window.clearInterval(timer);
      if (document.visibilityState === "hidden") return;
      void refresh();
      // The timer waits for a slow fetch instead of replacing it.
      timer = window.setInterval(() => {
        if (!inFlight.current) void load(Date.now() - slowFetchedAt.current >= SLOW_INTERVAL_MS);
      }, pollInterval);
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      window.clearInterval(timer);
      controller.current?.abort();
      controller.current = undefined;
      inFlight.current = undefined;
    };
  }, [pollInterval, refresh, load]);

  const status = useMemo<ConnectionStatus>(() => {
    // The slow ones report their own failures in their panels, and their answers
    // are too old to say whether the control plane is reachable now.
    return getConnectionStatus(
      Object.entries(resources)
        .filter(([key]) => !SLOW.has(key as ResourceKey))
        .map(([, resource]) => resource),
    );
  }, [resources]);

  return { resources, status, refreshing, refresh, refreshOnRequest };
}
