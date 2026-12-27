export const MAX_PAGE_SIZE = 500;

export type PageQuery = { limit?: unknown; cursor?: unknown };

export type Page<T> = { items: T[]; next?: string } | { error: string };

/** A positive whole number up to the maximum page size, or undefined when it is not one. */
export function pageSize(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return undefined;
  return Math.min(Number(value), MAX_PAGE_SIZE);
}

/**
 * Optional paging over an already scoped, newest-first list. The cursor is the id of
 * the last record the caller received. Without either parameter the list is unchanged.
 */
export function paginate<T extends { id: string }>(items: T[], query: PageQuery): Page<T> {
  let rest = items;
  if (query.cursor !== undefined) {
    const index = items.findIndex((item) => item.id === query.cursor);
    if (index < 0) return { error: "Unknown cursor." };
    rest = items.slice(index + 1);
  }
  if (query.limit === undefined) return { items: rest };
  const limit = pageSize(query.limit);
  if (!limit) return { error: "limit must be a positive whole number." };
  const page = rest.slice(0, limit);
  return { items: page, next: rest.length > limit ? page.at(-1)?.id : undefined };
}
