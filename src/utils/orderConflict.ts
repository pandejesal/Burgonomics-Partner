/**
 * A stale/precondition rejection means ANOTHER terminal already moved the
 * record. Reporting "unchanged" in that case is false — the caller must say so
 * and refresh.
 *
 * A 409 alone is NOT that proof. The server also answers 409 for deliberate
 * refusals that have nothing to do with a race: DISPATCH_RIDER_REQUIRED (no
 * rider booked), DELIVERY_OTP_REQUIRED (handover code missing),
 * ORDER_NOT_PAID, DISPATCH_CANCEL_UNCONFIRMED (a rider may still be live) and
 * more. Treating every 409 as "another terminal won" told staff to refresh a
 * screen that was already correct and hid the action the server asked for.
 *
 * The API client surfaces `status` and a machine-readable `code` alongside the
 * message (ApiRequestError), so classify on what the body actually says:
 *   - a typed refusal is never stale, even with a 409 status;
 *   - an explicit stale/conflict code or message shape is stale;
 *   - a bare 409 with no code and no message is ambiguous and keeps the
 *     historical stale reading (there is nothing typed to disprove it).
 */
const NON_STALE_ORDER_CODES = new Set([
  // A real refusal: the order did not move, and refreshing cannot help.
  "DISPATCH_RIDER_REQUIRED",
  "DELIVERY_OTP_REQUIRED",
  "ORDER_NOT_PAID",
  "DISPATCH_CANCEL_UNCONFIRMED",
  "DISPATCH_CLAIM_STALE",
]);

const STALE_ORDER_CODES = new Set([
  "STALE_ORDER_STATUS",
  "ORDER_STATUS_CONFLICT",
  "STATUS_CONFLICT",
  "STALE_STATUS",
  "PRECONDITION_FAILED",
  "CONFLICT",
  "STALE",
]);

/** Message shapes a stale-precondition/terminal-race rejection uses. */
const STALE_ORDER_MESSAGE =
  /conflict|stale|precondition|already (?:moved|updated|changed)|refresh before acting|no longer be changed|\b409\b/i;

/** A refusal code spelled out in the message is never a stale race. */
const NON_STALE_ORDER_MESSAGE =
  /DISPATCH_RIDER_REQUIRED|DELIVERY_OTP_REQUIRED|ORDER_NOT_PAID|DISPATCH_CANCEL_UNCONFIRMED|DISPATCH_CLAIM_STALE/i;

export function isStaleOrderConflict(err: unknown): boolean {
  const e = err as
    | {
        status?: unknown;
        statusCode?: unknown;
        code?: unknown;
        message?: unknown;
      }
    | null
    | undefined;
  const http409 = e?.status === 409 || e?.status === "409" || e?.statusCode === 409;
  const code = typeof e?.code === "string" ? e.code.trim().toUpperCase() : "";
  const message = String(e?.message ?? "");
  if (NON_STALE_ORDER_CODES.has(code)) return false;
  if (STALE_ORDER_CODES.has(code)) return true;
  if (NON_STALE_ORDER_MESSAGE.test(message)) return false;
  if (STALE_ORDER_MESSAGE.test(message)) return true;
  return http409 && !code && !message.trim();
}
