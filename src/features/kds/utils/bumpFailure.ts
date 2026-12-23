/**
 * How a failed KDS status bump should be treated.
 *
 * The bump endpoint is idempotent-ish only through its `expectedStatus`
 * precondition, so the ONLY safe distinction is:
 *  - `rejected`: the server answered 4xx - it did NOT apply the bump. Show the
 *    error; do not queue it for replay.
 *  - `unknown`: the request may have been applied (transport loss, timeout, 5xx,
 *    AbortError, browser offline). Queue it; a replay carries `expectedStatus`,
 *    so a bump that DID land is retired as stale instead of advancing twice.
 *
 * The old classifier matched a message regex (`/offline|network|failed to
 * fetch|firestore/`) only. A 500 whose text mentioned "Firestore" was queued as
 * an "offline" bump (misleading), while the real timeout text
 * ("Request timed out - no changes were confirmed...") matched nothing and was
 * NOT queued even though its outcome was unknown - the operator was told the
 * bump failed while the kitchen may have received it.
 */
export type BumpFailureClass = "rejected" | "unknown";

export function classifyBumpFailure(err: unknown, online: boolean): BumpFailureClass {
  const status = Number((err as { status?: unknown } | null)?.status ?? 0);
  // 408 (Request Timeout) and 429 (Too Many Requests) are NOT the server
  // refusing the transition: a gateway/proxy can answer 408 AFTER the backend
  // transaction committed, and a 429 proves nothing about the bump. They belong
  // to the unknown-outcome lane so the replay (which carries `expectedStatus`)
  // can retire a bump that did land.
  if (status === 408 || status === 429) return "unknown";
  if (status >= 400 && status < 500) return "rejected";
  if (!online) return "unknown";
  if (status >= 500) return "unknown";

  const name = typeof (err as { name?: unknown } | null)?.name === "string"
    ? ((err as { name: string }).name || "")
    : "";
  if (name === "AbortError") return "unknown";
  // fetch() rejects with TypeError on a transport failure.
  if (err instanceof TypeError) return "unknown";

  const message = typeof (err as { message?: unknown } | null)?.message === "string"
    ? ((err as { message: string }).message || "")
    : "";
  if (/timeout|timed out|abort|offline|network|failed to fetch|load failed/i.test(message)) {
    return "unknown";
  }
  return "rejected";
}
