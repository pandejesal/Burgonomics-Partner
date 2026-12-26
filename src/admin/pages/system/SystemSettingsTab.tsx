import React from "react";
import { Cpu, Mail, Lock } from "lucide-react";

/**
 * P-71 — no central settings backend exists.
 *
 * This tab used to render editable inputs and a save button that stored values
 * only in component state (discarded on navigation) and claimed nothing was
 * broadcast via a toast. With no server read or write API wired, show each
 * parameter honestly as read-only "Not available" instead of an interactive
 * form that cannot persist anything.
 */
export const SystemSettingsTab: React.FC = () => {
  const emailRelayParams = [
    {
      label: "SMTP Server Address",
      status: "Not available",
      reason: "No settings backend connected",
    },
    {
      label: "Relay Server Port",
      status: "Not available",
      reason: "No settings backend connected",
    },
  ];

  const policyParams = [
    {
      label: "Admin Session Expiry",
      status: "Not available",
      reason: "Managed by Auth configuration; not readable or editable here",
    },
    {
      label: "IP Rate Limits",
      status: "Not available",
      reason: "Defined in Cloud Functions code; not editable here",
    },
    {
      label: "Webhook Retry Max Count",
      status: "Not available",
      reason: "Defined in Cloud Functions code; not editable here",
    },
  ];

  return (
    <div className="space-y-6 font-mono text-xs text-gray-300">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-gray-800 pb-4 gap-4">
        <div>
          <h3 className="text-sm font-black tracking-wider text-white uppercase">
            BURGO_SYSTEM CENTRAL SETTINGS
          </h3>
          <p className="text-[10px] text-gray-500 mt-0.5">
            Settings persistence is not available — no settings backend is connected to this
            console, so nothing here is read from or written to a server.
          </p>
        </div>
      </div>

      <div className="space-y-6">
        {/* W8-R3-F5: this panel used to list three invented key names with
            masked dots and a green shield, i.e. it claimed the client could see
            and validate production secrets. It cannot. Secrets are read only by
            Cloud Functions from their own environment configuration; the partner
            client holds none and has no API to list, mask or verify them. */}
        <div
          role="note"
          className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 space-y-3 shadow-xl"
        >
          <div className="flex items-center gap-2 text-white font-bold text-sm border-b border-gray-900 pb-2">
            <Lock size={16} className="text-gray-500" />
            <span className="uppercase text-xs font-black tracking-wider text-gray-300">
              Server-side secrets — not visible here
            </span>
          </div>
          <p className="text-[10px] text-gray-400 leading-relaxed">
            Payment, POS, push and AI credentials live only in the Cloud Functions
            environment configuration. This partner client reads none of them, so it
            cannot list, mask, or confirm that any key is set.
          </p>
          <p className="text-[10px] text-gray-500 leading-relaxed">
            To change a secret, update the Functions environment (or the deployment
            secret store) and redeploy. Nothing on this screen reports secret state.
          </p>
        </div>

        {/* Read-only unavailable parameter rows */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 space-y-4 shadow-xl">
            <div className="flex items-center gap-2 text-white font-bold text-sm border-b border-gray-900 pb-2">
              <Mail size={16} className="text-emerald-400" />
              <span className="uppercase text-[11px] font-black tracking-wider text-white">
                SMTP Email Relay Node
              </span>
            </div>

            <dl className="space-y-3">
              {emailRelayParams.map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg border border-gray-900 bg-black/40 p-3 flex items-start justify-between gap-4"
                >
                  <div>
                    <dt className="text-gray-400 font-bold uppercase text-[9px]">{item.label}</dt>
                    <dd className="text-[10px] text-gray-500 mt-0.5">{item.reason}</dd>
                  </div>
                  <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-gray-400">
                    {item.status}
                  </span>
                </div>
              ))}
            </dl>
          </div>

          <div className="p-6 rounded-[24px] bg-[#0c130e] border border-gray-800 space-y-4 shadow-xl">
            <div className="flex items-center gap-2 text-white font-bold text-sm border-b border-gray-900 pb-2">
              <Cpu size={16} className="text-emerald-400" />
              <span className="uppercase text-[11px] font-black tracking-wider text-white">
                Throttling &amp; Security Policy
              </span>
            </div>

            <dl className="space-y-3">
              {policyParams.map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg border border-gray-900 bg-black/40 p-3 flex items-start justify-between gap-4"
                >
                  <div>
                    <dt className="text-gray-400 font-bold uppercase text-[9px]">{item.label}</dt>
                    <dd className="text-[10px] text-gray-500 mt-0.5">{item.reason}</dd>
                  </div>
                  <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-gray-400">
                    {item.status}
                  </span>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
};
