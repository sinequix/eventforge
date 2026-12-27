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

/** Shown under a list that previews only its first entries. */
export function ViewAll({
  total,
  preview,
  all,
  onToggle,
}: {
  total: number;
  preview: number;
  all: boolean;
  onToggle: () => void;
}) {
  if (total <= preview) return null;
  return (
    <button
      type="button"
      className="quiet-button mt-3 text-xs"
      aria-expanded={all}
      onClick={onToggle}
    >
      {all ? "Show fewer" : `View all ${total}`}
    </button>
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
