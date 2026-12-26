import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import {
  AUDIT_ROW_LIMIT,
  loadAuditRows,
  type AuditLog,
  type AuditReadSource,
} from "@/admin/pages/auditLogRows";

/**
 * W9-R3-F2 — the "Audits & Events" tab reads the real ledger.
 *
 * It used to render `SystemLogsTab`, which told operators "no audit endpoint
 * is wired to this console" while the Developer Audit page read
 * `admin_audit_logs` live and the server archives it nightly. This tab reads
 * the SAME collection through the same mapper/cap (`auditLogRows.ts`), so the
 * two surfaces cannot drift again.
 *
 * `admin_audit_logs` is brand-only in Firestore: a non-brand role gets an
 * honest "unreadable for this role" state, never an empty-looking trail.
 */
export const SystemAuditTab: React.FC = () => {
  const [rows, setRows] = useState<AuditLog[]>([]);
  const [source, setSource] = useState<AuditReadSource | "loading">("loading");
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadAuditRows().then((read) => {
      if (cancelled) return;
      setRows(read.rows);
      setTruncated(read.truncated);
      setSource(read.source);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="space-y-6">
      <div className="p-4 rounded-xl bg-[#0c130e] border border-gray-800 font-mono text-xs flex items-start gap-3">
        <ShieldCheck size={18} className="shrink-0 mt-0.5 text-emerald-400" />
        <div>
          <span className="font-bold block uppercase tracking-wider text-[10px] text-emerald-400">
            Administrative audit ledger — live server rows
          </span>
          <p className="mt-1 leading-relaxed text-gray-400">
            Rows are written by the server (refunds, role changes, coin
            adjustments, staff invites, broadcasts) into{" "}
            <code className="text-gray-300">admin_audit_logs</code> and archived
            nightly into{" "}
            <code className="text-gray-300">admin_audit_logs_archive</code>.
            This console reads the newest {AUDIT_ROW_LIMIT} rows; the full CSV export
            lives on the Developer Audit page.
          </p>
          <Link
            to="/admin/developer"
            className="inline-block mt-2 font-bold uppercase tracking-widest text-[10px] text-emerald-400 underline underline-offset-2"
          >
            Open Developer Audit (CSV export)
          </Link>
        </div>
      </div>

      {source === "unavailable" && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-red-950/15 border border-red-900/40 text-red-300 font-mono text-xs leading-relaxed"
        >
          <span className="font-bold block uppercase tracking-wider text-[10px]">
            Audit ledger unreadable for this session
          </span>
          <p className="mt-1">
            No rows are shown. <code>admin_audit_logs</code> is readable by
            brand owner and developer roles only — a denied, offline or
            index-missing read is reported here and never rendered as an empty
            audit trail.
          </p>
        </div>
      )}

      {source === "empty" && (
        <div className="p-4 rounded-xl bg-[#0c130e] border border-gray-800 font-mono text-xs text-gray-400">
          The ledger is readable and currently empty — no admin event has been
          recorded yet.
        </div>
      )}

      {truncated && (
        <div className="p-4 rounded-xl bg-amber-950/15 border border-amber-900/40 text-amber-300 font-mono text-xs">
          Showing the newest {AUDIT_ROW_LIMIT} rows — the ledger has more. Older
          rows are not loaded on this tab.
        </div>
      )}

      {source !== "unavailable" && (
        <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
          <div className="border-b border-gray-800 pb-4">
            <h3 className="text-sm font-black tracking-wider text-white font-mono uppercase">
              AUDIT LEDGER ROWS
            </h3>
            <p className="text-[10px] text-gray-500 font-mono mt-0.5">
              admin_audit_logs · newest first · cap {AUDIT_ROW_LIMIT}
            </p>
          </div>

          {source === "loading" ? (
            <p role="status" className="text-xs font-mono text-gray-500">
              Reading the audit ledger…
            </p>
          ) : (
            <div className="overflow-x-auto no-scrollbar rounded-xl border border-gray-800">
              <table className="w-full text-left border-collapse font-mono text-xs">
                <thead>
                  <tr className="border-b border-gray-800 bg-black/40 text-[10px] font-black uppercase tracking-wider text-gray-400">
                    <th scope="col" className="py-3 px-4">
                      Event time
                    </th>
                    <th scope="col" className="py-3 px-4">
                      Actor
                    </th>
                    <th scope="col" className="py-3 px-4">
                      Action
                    </th>
                    <th scope="col" className="py-3 px-4">
                      Target
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800/60">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td className="py-3 px-4 text-gray-400 whitespace-nowrap">
                        {row.createdAt}
                      </td>
                      <td className="py-3 px-4 text-gray-200 break-all">{row.adminEmail}</td>
                      <td className="py-3 px-4 text-emerald-400 break-all">{row.action}</td>
                      <td className="py-3 px-4 text-gray-400 break-all">{row.resource}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-gray-600">
            <ShieldAlert size={12} />
            <span>
              {rows.length} row{rows.length === 1 ? "" : "s"} read from the server
              ledger
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
