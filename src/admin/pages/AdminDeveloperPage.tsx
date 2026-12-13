import React, { useState, useEffect } from "react";
import { Terminal, Key } from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard } from "../components/Cards";
import { ResponsiveTable, TableColumn } from "../components/TableSystem";
import { PermissionChip } from "../components/Badges";
import { db } from "@/core/config/firebase";
import {
  collection,
  query,
  orderBy,
  limit,
  getDocs,
} from "firebase/firestore";

interface AuditLog {
  id: string;
  adminEmail: string;
  action: string;
  resource: string;
  // The server audit writer records no client IP — absent rows render "—"
  // (a row that does carry one is shown, never silently dropped).
  ipAddress?: string;
  createdAt: string;
}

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

export const AdminDeveloperPage: React.FC = () => {
  // #31: live server rows only — no fixtures. The old page rendered a
  // fabricated sample roster (fake admin emails/IPs/severity) whenever the
  // collection was empty, denied, or offline. Nothing is invented here: the
  // table shows server rows or an explicit not-connected state (P1-11 pattern).
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [source, setSource] = useState<"loading" | "live" | "empty" | "unavailable">(
    "loading",
  );
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Fetch one past the cap so truncation is detectable and disclosed,
        // never silently presented as the complete trail.
        const snap = await getDocs(
          query(
            collection(db, "admin_audit_logs"),
            orderBy("createdAt", "desc"),
            limit(AUDIT_ROW_LIMIT + 1),
          ),
        );
        if (cancelled) return;
        const fetched: AuditLog[] = [];
        snap.forEach((d) => {
          fetched.push(mapAuditLogDoc(d.id, d.data()));
        });
        const capped = capAuditRows(fetched);
        setTruncated(capped.truncated);
        if (capped.rows.length > 0) {
          setLogs(capped.rows);
          setSource("live");
        } else {
          setLogs([]);
          setSource("empty");
        }
      } catch {
        if (!cancelled) {
          setLogs([]);
          setTruncated(false);
          setSource("unavailable");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const columns: TableColumn<AuditLog>[] = [
    {
      header: "Log Sequence ID",
      accessorKey: "id",
      cell: (row) => <span className="font-mono font-bold text-gray-500">{row.id}</span>,
    },
    {
      header: "Administrator Identity",
      accessorKey: "adminEmail",
      cell: (row) => (
        <span className="font-bold text-gray-900 dark:text-white">{row.adminEmail}</span>
      ),
    },
    {
      header: "Action Dispatch",
      accessorKey: "action",
      cell: (row) => <PermissionChip permission={row.action} />,
    },
    {
      header: "Affected Resource",
      accessorKey: "resource",
    },
    {
      header: "IP Address",
      accessorKey: "ipAddress",
      cell: (row) => (
        <code className="text-xs font-mono bg-gray-50 dark:bg-gray-900 px-1.5 py-0.5 rounded-md text-gray-400">
          {row.ipAddress || "—"}
        </code>
      ),
    },
    {
      header: "Event Timestamp",
      accessorKey: "createdAt",
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Developer Audit Logging Core"
        description={
          source === "live"
            ? "Live server audit rows (admin_audit_logs) — recorded by refunds, role changes, coin adjustments, and staff invites."
            : source === "loading"
              ? "Loading the server audit log…"
              : source === "empty"
                ? "No audit rows recorded yet — admin_audit_logs is empty. Rows appear here once the server records an event."
                : "Server audit log unavailable — admin_audit_logs could not be read. No rows are shown."
        }
        breadcrumbs={[{ label: "Developer Audit" }]}
      />

      {truncated && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-[20px] border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4"
        >
          <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
            Showing the {AUDIT_ROW_LIMIT} most recent rows — the audit trail has
            more. Older rows are not loaded here; the CSV export is likewise
            limited to these {AUDIT_ROW_LIMIT} rows.
          </p>
        </div>
      )}

      {(source === "empty" || source === "unavailable") && (
        <div
          role={source === "unavailable" ? "alert" : "status"}
          aria-live={source === "unavailable" ? "assertive" : "polite"}
          className="rounded-[20px] border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] p-4"
        >
          <p className="text-xs font-semibold text-gray-400">
            {source === "empty"
              ? "No server audit rows are recorded yet — nothing is shown until admin_audit_logs has entries."
              : "The server audit log could not be read (denied, offline, or missing index). No rows are shown and nothing is invented."}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <StatCard
          title="Audit Trail Rows"
          value={logs.length}
          icon={Terminal}
          subtext={
            source === "live"
              ? truncated
                ? `First ${AUDIT_ROW_LIMIT} rows only — more exist`
                : "Live rows from admin_audit_logs"
              : source === "loading"
                ? "Loading…"
                : "No rows recorded or readable"
          }
        />
        <StatCard
          title="Log Source"
          value={source === "live" ? "LIVE" : source === "loading" ? "…" : "NONE"}
          icon={Key}
          subtext="admin_audit_logs (brand-owner read)"
        />
      </div>

      {/* While loading, the table's skeleton (aria-busy) replaces the
          interactive table/export. When the read failed, no table or CSV
          export is offered at all — an empty export would read as a
          complete audit log that simply has no rows. */}
      {source !== "unavailable" && (
        <ResponsiveTable
          data={logs}
          columns={columns}
          searchPlaceholder="Filter security audit trail by admin email, action type..."
          searchFields={["adminEmail", "action", "resource"]}
          exportFileName="developer-audit-logs"
          isLoading={source === "loading"}
          loadingLabel="Loading server audit log"
        />
      )}
    </div>
  );
};
