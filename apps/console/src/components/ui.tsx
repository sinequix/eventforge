import type { Resource } from "../use-dashboard";

export function Panel({
  title,
  icon,
  action,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="panel rounded-2xl p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="panel-title flex items-center gap-2 text-sm font-medium">
          {icon}
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="empty-state rounded-lg px-4 py-7 text-center text-sm">{text}</div>;
}

export function ResourceBoundary<T>({
  resource,
  empty,
  children,
}: {
  resource: Resource<T[]>;
  empty: string;
  children: React.ReactNode;
}) {
  if (resource.loading && resource.data.length === 0)
    return <Empty text="Loading control plane…" />;
  if (resource.error && resource.data.length === 0)
    return (
      <div className="resource-error rounded-lg px-4 py-5 text-sm" role="alert">
        Unable to load this panel: {resource.error}
      </div>
    );
  return (
    <>
      {resource.error && (
        <p className="resource-warning mb-3 text-xs" role="status">
          Showing cached data · refresh failed
        </p>
      )}
      {resource.data.length === 0 ? <Empty text={empty} /> : children}
    </>
  );
}
