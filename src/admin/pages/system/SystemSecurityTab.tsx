import React from "react";
import { ShieldAlert, ShieldCheck, AlertTriangle } from "lucide-react";

/**
 * W9-R3-F2 — this tab said "no server-side session revocation, audit ledger,
 * or backup endpoint is wired", which was wrong on two counts:
 *  - staff RBAC claims ARE revoked server-side (`POST /auth/revokeRole`,
 *    reached from Users → Staff & Roles);
 *  - the audit ledger `admin_audit_logs` IS written by the server, read live
 *    on Audits & Events, and archived nightly.
 *
 * What genuinely is not wired is stated as such: there is no active-session
 * list and no remote session termination, no backup/restore endpoint, and no
 * maintenance-mode control. No control is offered for the unwired pieces.
 */
export const SystemSecurityTab: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* Security Summary */}
      <div className="p-4 rounded-xl bg-[#0c130e] border border-gray-800 text-gray-300 font-mono text-xs flex items-start gap-3">
        <ShieldAlert size={18} className="shrink-0 mt-0.5 text-amber-400" />
        <div>
          <span className="font-bold block uppercase tracking-wider text-[10px] text-amber-400">
            Security wiring — what is live and what is not
          </span>
          <p className="mt-1 leading-relaxed">
            Staff role revocation and the administrative audit ledger are
            wired. Active-session listing, remote session termination and
            backup/restore are not wired in this console — do not rely on this
            screen for those.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Wired: revocation + ledger */}
        <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
          <div className="border-b border-gray-800 pb-3 flex items-center gap-2">
            <ShieldCheck size={16} className="text-emerald-400" />
            <span className="font-mono text-xs font-black text-emerald-400 uppercase tracking-widest">
              Wired
            </span>
          </div>
          <ul className="space-y-3 font-mono text-[11px] leading-relaxed text-gray-400">
            <li>
              <span className="block text-gray-200 font-bold uppercase text-[10px]">
                Staff role revocation
              </span>
              <code className="text-gray-300">POST /auth/revokeRole</code> revokes a
              staff member&apos;s RBAC claims server-side. Reached from Users →
              Staff &amp; Roles; revocation takes effect on the next token
              refresh.
            </li>
            <li>
              <span className="block text-gray-200 font-bold uppercase text-[10px]">
                Administrative audit ledger
              </span>
              <code className="text-gray-300">admin_audit_logs</code> is written by
              the server (refunds, role changes, coin adjustments, staff
              invites, broadcasts), read live under Audits &amp; Events
              (brand-owner read), and archived nightly to{" "}
              <code className="text-gray-300">admin_audit_logs_archive</code>.
            </li>
          </ul>
        </div>

        {/* Maintenance / Emergency Mode */}
        <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl flex flex-col justify-between">
          <div className="space-y-4">
            <div className="border-b border-gray-800 pb-3">
              <span className="font-mono text-xs font-black text-emerald-400 uppercase tracking-widest">
                Maintenance status
              </span>
            </div>

            <div className="p-4 bg-black/40 rounded-xl border border-gray-900/60 font-mono text-[10px] text-gray-400 leading-relaxed space-y-3">
              <div className="flex items-center gap-2 text-amber-500 font-bold">
                <AlertTriangle size={14} />
                <span className="uppercase text-[9px]">Emergency Maintenance Mode</span>
              </div>
              <p>
                Maintenance status is unavailable in this console. Real maintenance must be
                coordinated out-of-band.
              </p>
            </div>
          </div>
        </div>

        {/* Not wired */}
        <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 shadow-xl space-y-4">
          <div className="border-b border-gray-800 pb-3 flex items-center gap-2">
            <AlertTriangle size={16} className="text-amber-400" />
            <span className="font-mono text-xs font-black text-amber-400 uppercase tracking-widest">
              Not wired
            </span>
          </div>
          <ul className="space-y-2 font-mono text-[11px] leading-relaxed text-gray-400">
            <li>
              <span className="text-gray-200 font-bold uppercase text-[10px]">
                Active sessions
              </span>{" "}
              — no endpoint lists signed-in sessions, so there is no session
              roster and no remote session termination. Revocation above acts on
              role claims, not on an individual session.
            </li>
            <li>
              <span className="text-gray-200 font-bold uppercase text-[10px]">
                Backup / restore
              </span>{" "}
              — no backup or restore endpoint is exposed to this console.
            </li>
            <li>
              <span className="text-gray-200 font-bold uppercase text-[10px]">
                Maintenance mode
              </span>{" "}
              — no server switch; it must be coordinated out-of-band.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
};
