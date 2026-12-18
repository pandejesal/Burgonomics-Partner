/**
 * W9-R3-F2 — ONE reader for the real administrative audit ledger.
 *
 * `admin_audit_logs` is written by the server (refunds, role changes, coin
 * adjustments, staff invites, broadcast sends) and archived daily by
 * `archiveAdminAuditLogs`. The Developer Audit page read it live while the
 * system console told operators "no audit endpoint is wired" — two surfaces
 * contradicting each other about the same ledger.
 *
 * This module owns the mapping, the row cap and the bounded read so both
 * surfaces (Developer Audit and Systems → Audits & Events) read the SAME
 * collection, under the SAME cap, with the SAME honesty contract: an empty
 * ledger, an unreadable ledger and a live ledger are three different states,
 * and a truncated page says it is truncated.
 */
import { db } from "@/core/config/firebase";
import { collection, query, orderBy, limit, getDocs } from "firebase/firestore";

export interface AuditLog {
  id: string;
  adminEmail: string;
  action: string;
  resource: string;
  // The server audit writer records no client IP — absent rows render "—"
  // (a row that does carry one is shown, never silently dropped).
  ipAddress?: string;
  createdAt: string;
}

/** The Firestore collection the server audit writer appends to (brand-only). */
export const ADMIN_AUDIT_COLLECTION = "admin_audit_logs";

/** Only scalar text is renderable; objects/arrays must never reach JSX or
 *  the table cells (React throws on object children, String(obj) lies). */
function textValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * Firestore timestamps arrive as Timestamp ({toMillis}/{toDate}), plain
 * {seconds,nanoseconds} (serialized copies), Date, epoch ms, or ISO strings
 * depending on the writer. Anything unparseable renders "—" (unknown),
 * never "[object Object]" or a blank cell that looks merely empty.
 * Output is explicitly UTC because toISOString() is UTC.
 */
export function formatAuditTimestamp(value: unknown): string {
  let ms: number | undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    ms = value;
  } else if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      // Serialized epoch (number-as-string): Date.parse("1700000000000") is
      // NaN/implementation-defined, which silently dropped real timestamps.
      // <1e11 is epoch seconds (1973–5138), otherwise epoch milliseconds.
      const n = Number(trimmed);
      ms = Math.abs(n) < 100_000_000_000 ? n * 1000 : n;
    } else {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) ms = parsed;
    }
  } else if (value instanceof Date) {
    ms = value.getTime();
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    try {
      if (typeof record.toMillis === "function") {
        const result = (record.toMillis as () => unknown)();
        if (typeof result === "number" && Number.isFinite(result)) ms = result;
      } else if (typeof record.toDate === "function") {
        const result = (record.toDate as () => unknown)();
        if (result instanceof Date) ms = result.getTime();
      }
    } catch {
      ms = undefined;
    }
    if (ms === undefined && typeof record.seconds === "number" && Number.isFinite(record.seconds)) {
      const nanos = typeof record.nanoseconds === "number" && Number.isFinite(record.nanoseconds)
        ? record.nanoseconds
        : 0;
      ms = record.seconds * 1000 + nanos / 1_000_000;
    }
  }
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** Map one untrusted Firestore document to a renderable row. Pure/testable. */
export function mapAuditLogDoc(id: string, data: unknown): AuditLog {
  const v: Record<string, unknown> =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  return {
    id,
    adminEmail: textValue(v.actorEmail) ?? textValue(v.actorUid) ?? "server",
    action: textValue(v.action) ?? "UNKNOWN",
    resource: `${textValue(v.targetType) ?? "—"}:${textValue(v.targetId) ?? "—"}`,
    ipAddress: textValue(v.ipAddress),
    createdAt: formatAuditTimestamp(v.createdAt),
  };
}

export const AUDIT_ROW_LIMIT = 100;

/** Cap rendered rows, reporting truncation instead of hiding it: an audit
 *  trail silently cut at the fetch limit reads as a complete log. */
export function capAuditRows<T>(
  rows: readonly T[],
  max: number = AUDIT_ROW_LIMIT,
): { rows: T[]; truncated: boolean } {
  return rows.length > max
    ? { rows: rows.slice(0, max), truncated: true }
    : { rows: [...rows], truncated: false };
}

export type AuditReadSource = "live" | "empty" | "unavailable";

export interface AuditRead {
  rows: AuditLog[];
  truncated: boolean;
  /** live = rows read; empty = readable but no rows; unavailable = read failed. */
  source: AuditReadSource;
}

/**
 * Bounded read of the newest audit rows. Fetches one past the cap so
 * truncation is detectable and discloseable, and never turns a denied/failed
 * read into "no audit records".
 */
export async function loadAuditRows(max: number = AUDIT_ROW_LIMIT): Promise<AuditRead> {
  try {
    const snap = await getDocs(
      query(
        collection(db, ADMIN_AUDIT_COLLECTION),
        orderBy("createdAt", "desc"),
        limit(max + 1),
      ),
    );
    const fetched: AuditLog[] = [];
    snap.forEach((d) => {
      fetched.push(mapAuditLogDoc(d.id, d.data()));
    });
    const capped = capAuditRows(fetched, max);
    return {
      rows: capped.rows,
      truncated: capped.truncated,
      source: capped.rows.length > 0 ? "live" : "empty",
    };
  } catch {
    return { rows: [], truncated: false, source: "unavailable" };
  }
}
