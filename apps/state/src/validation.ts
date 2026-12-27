// Pure request validation, kept free of `cloudflare:workers` so it is unit-testable in Node.
export const COLLECTIONS = [
  "events",
  "workflows",
  "actions",
  "runs",
  "forges",
  "audit",
  "memory",
] as const;
export type Collection = (typeof COLLECTIONS)[number];
export type Change = { collection: Collection; id: string; body: unknown };
export type StoredRecord = { collection: Collection; id: string; seq: number; body: unknown };

export const WORKSPACE_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
export const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,200}$/;
// The control plane closes a batch at 3,000,000 characters of record JSON. A character is at
// most 3 bytes of UTF-8, and 200 change envelopes add under 100 kB.
export const MAX_BODY_BYTES = 10 * 1024 * 1024;
export const MAX_CHANGES = 500;
export const MAX_RECORD_BYTES = 1_900_000; // Characters: at most 5.7 MB, under the 8 MB row limit.
export const DEFAULT_PAGE = 500;
export const MAX_PAGE = 1_000;
export const MAX_PAGE_BYTES = 1024 * 1024; // Stored bytes per page; one larger record goes alone.

/** 422: the record itself is refused, and sending it again cannot change that. */
export function refused(
  code: "RECORD_TOO_LARGE" | "RECORD_UNSERIALIZABLE",
  error: string,
): Response {
  return Response.json({ error, code }, { status: 422, headers: { "cache-control": "no-store" } });
}

/**
 * What a thrown write means to the sender. Only an error that names the record as
 * the problem is final; anything else is answered as worth sending again.
 */
export function writeFailure(error: unknown): Response {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (/SQLITE_TOOBIG|string or blob too big/i.test(message))
    return refused("RECORD_TOO_LARGE", "A record is too large to store.");
  if (name === "DataCloneError" || name === "RangeError")
    return refused("RECORD_UNSERIALIZABLE", "A record cannot be serialized.");
  return Response.json(
    { error: "Write failed. Try again.", code: "STORAGE_UNAVAILABLE" },
    { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } },
  );
}

/** The body as text, or null past `limit` bytes. `content-length` only allows refusing early. */
export async function readBounded(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

export function parseChanges(value: unknown): Change[] | string {
  if (
    !value ||
    typeof value !== "object" ||
    !Array.isArray((value as { changes?: unknown }).changes)
  )
    return 'Body must be {"changes": [...]}.';
  const changes = (value as { changes: unknown[] }).changes;
  if (changes.length > MAX_CHANGES) return `At most ${MAX_CHANGES} changes per request.`;
  const parsed: Change[] = [];
  for (const item of changes) {
    if (!item || typeof item !== "object") return "Each change must be an object.";
    const { collection, id, body } = item as Record<string, unknown>;
    if (!COLLECTIONS.includes(collection as Collection)) return "Unknown collection.";
    if (typeof id !== "string" || !ID_PATTERN.test(id)) return "Invalid record id.";
    if (!body || typeof body !== "object" || Array.isArray(body))
      return "Record body must be an object.";
    if ((body as { id?: unknown }).id !== id) return "Record body id must match the change id.";
    const { dedupeKey } = body as { dedupeKey?: unknown };
    if (collection === "events" && dedupeKey !== undefined && typeof dedupeKey !== "string")
      return "Event dedupeKey must be a string.";
    parsed.push({ collection: collection as Collection, id, body });
  }
  return parsed;
}
