import React, { useState, useEffect } from "react";
import { Terminal, Key } from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard } from "../components/Cards";
import { ResponsiveTable, TableColumn } from "../components/TableSystem";
import { PermissionChip } from "../components/Badges";
import {
  AUDIT_ROW_LIMIT,
  loadAuditRows,
  type AuditLog,
  type AuditReadSource,
} from "./auditLogRows";

/**
 * W9-R3-F2: the ledger mapping/read lives in `auditLogRows.ts` so the system
 * console's Audits & Events tab reads the SAME `admin_audit_logs` rows under
 * the same cap. Re-exported here because existing callers and tests import
 * these helpers from this module.
 */
export {
  AUDIT_ROW_LIMIT,
  capAuditRows,
  formatAuditTimestamp,
  mapAuditLogDoc,
} from "./auditLogRows";

export const AdminDeveloperPage: React.FC = () => {
  // #31: live server rows only — no fixtures. The old page rendered a
  // fabricated sample roster (fake admin emails/IPs/severity) whenever the
  // collection was empty, denied, or offline. Nothing is invented here: the
  // table shows server rows or an explicit not-connected state (P1-11 pattern).
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [source, setSource] = useState<AuditReadSource | "loading">("loading");
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadAuditRows().then((read) => {
      if (cancelled) return;
      setLogs(read.rows);
      setTruncated(read.truncated);
      setSource(read.source);
    });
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
