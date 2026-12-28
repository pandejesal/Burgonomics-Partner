import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { AdminCard } from "@/admin/components/Cards";
import { AdminButton } from "@/admin/components/Buttons";
import { petpoojaGateway, type WebhookRecord } from "@/core/integrations/petpooja";
import {
  PETPOOJA_INGRESS_ROUTES,
  petpoojaIngressUrl,
} from "@/core/integrations/petpooja/endpoints";
import {
  Activity,
  Search,
  Copy,
  Check,
  Code,
  Play,
  Pause,
  Info,
} from "lucide-react";
import { toast } from "sonner";
import { istDateTimeLabel, istTimeLabel } from "@/utils/istDay";
import {
  WEBHOOK_FEED_EMPTY_NOTICE,
  WEBHOOK_FEED_SCOPE_NOTICE,
  WEBHOOK_STATUS_UNKNOWN_LABEL,
  WEBHOOK_TYPE_UNKNOWN_LABEL,
  webhookListenerLabel,
  webhookStatusTone,
  webhookSubscriptionState,
} from "./webhookFeedTruth";

/** Signed Petpooja callbacks, rendered from the shared route constants. */
const INGRESS_ROUTES = [
  {
    label: "Menu sync callback",
    hint: "Vendor menu push",
    route: PETPOOJA_INGRESS_ROUTES.menuSync,
  },
  {
    label: "Order status callback",
    hint: "Order and terminal events",
    route: PETPOOJA_INGRESS_ROUTES.orderEvents,
  },
  {
    label: "Item stock callback",
    hint: "Out-of-stock (86ing) updates",
    route: PETPOOJA_INGRESS_ROUTES.stock,
  },
] as const;



export function PetpoojaWebhooksPage() {
  const [webhooks, setWebhooks] = useState<WebhookRecord[]>([]);
  const [isPlaying, setIsPlaying] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedWh, setSelectedWh] = useState<WebhookRecord | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [jsonSearchQuery, setJsonSearchQuery] = useState("");
  const [subscribeError, setSubscribeError] = useState<string | null>(null);
  // The subscription must not be torn down when the operator clicks a row.
  // The old effect listed `selectedWh` in its deps, so every selection
  // resubscribed the Firestore listener (and replayed the latest snapshot).
  const selectedWhRef = useRef<WebhookRecord | null>(null);

  useEffect(() => {
    selectedWhRef.current = selectedWh;
  }, [selectedWh]);

  useEffect(() => {
    if (!isPlaying) return;
    setSubscribeError(null);

    // P0-2: subscribeWebhookLogs() throws synchronously when the gateway flag
    // is off — defer it into the promise chain, cancel-safe: cleanup may run
    // before the deferred subscribe resolves, so the subscription is handed
    // straight back (unsubscribed) in that case instead of leaking.
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    void Promise.resolve()
      .then(() =>
        petpoojaGateway.subscribeWebhookLogs(
          (records) => {
            if (cancelled) return;
            setSubscribeError(null);
            setWebhooks(records);
            // Auto-select the first record only while nothing is selected;
            // the ref keeps that check current without resubscribing.
            if (records.length > 0 && !selectedWhRef.current) {
              selectedWhRef.current = records[0];
              setSelectedWh(records[0]);
            }
          },
          (error: Error) => {
            if (cancelled) return;
            setSubscribeError(error?.message || "Webhook subscription failed.");
          },
        ),
      )
      .then((sub) => {
        unsubscribe = sub;
        if (cancelled) sub();
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSubscribeError(
          error instanceof Error && error.message ? error.message : "Webhook subscription failed.",
        );
      });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
    // Deliberately only `isPlaying`: selection changes must not resubscribe.
  }, [isPlaying]);

  const listenerState = webhookSubscriptionState(isPlaying, subscribeError);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId("copied");
      toast.success("Payload copied to clipboard.");
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      toast.error("Could not copy payload to clipboard. Please try again.");
    }
  };

  // Search filter for webhook list
  const filteredWebhooks = webhooks.filter(
    (wh) =>
      wh.storeName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      wh.type.toLowerCase().includes(searchQuery.toLowerCase()) ||
      wh.status.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  // Formatted JSON string generator with search highlighting
  const renderFormattedJson = (obj: any, search: string) => {
    const jsonStr = JSON.stringify(obj, null, 2);
    if (!search) return jsonStr;

    const escapedSearch = search.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
    const regex = new RegExp(`(${escapedSearch})`, "gi");
    return jsonStr.split(regex).map((part, i) =>
      regex.test(part) ? (
        <mark key={i} className="bg-amber-400/30 text-amber-300 px-0.5 rounded">
          {part}
        </mark>
      ) : (
        part
      ),
    );
  };

  return (
    <div className="space-y-6">
      {/* Petpooja callback routes (rendered from the shared server constants). */}
      <div className="bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-[20px] p-5 shadow-sm font-sans">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-2">
          <h3 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Activity size={16} /> Petpooja callback routes
          </h3>
          <span
            className={`px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-wider border font-mono ${
              listenerState === "subscribed"
                ? "bg-emerald-50 text-emerald-700 border-emerald-500/20"
                : listenerState === "failed"
                  ? "bg-red-50 text-red-700 border-red-500/20"
                  : "bg-gray-100 text-gray-600 border-gray-300 dark:bg-gray-900 dark:text-gray-400 dark:border-gray-800"
            }`}
          >
            Listener: {webhookListenerLabel(listenerState)}
          </span>
        </div>
        <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-3 max-w-2xl">
          These are the server routes in functions/src/index.ts. Petpooja calls them with its API
          key; this page cannot activate or deactivate them.
        </p>
        <p className="flex items-start gap-2 rounded-xl border border-amber-200/60 bg-amber-50/60 p-3 text-[11px] font-semibold text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300">
          <Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{WEBHOOK_FEED_SCOPE_NOTICE}</span>
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono">
          {INGRESS_ROUTES.map((entry) => (
            <div
              key={entry.route}
              className="bg-gray-50 dark:bg-[#141414] p-3 rounded-xl border border-gray-100 dark:border-gray-800/80"
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="block text-[10px] font-black uppercase text-gray-400">
                  {entry.label}
                </span>
                <span className="px-2 py-0.5 rounded text-[9px] font-bold bg-gray-200/60 text-gray-600 dark:bg-gray-800 dark:text-gray-300 border border-gray-300/50 dark:border-gray-700">
                  POST
                </span>
              </div>
              <span className="block text-gray-700 dark:text-gray-300 break-all">
                {petpoojaIngressUrl(entry.route)}
              </span>
              <span className="block text-[10px] text-gray-400 mt-1">{entry.hint}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Stream Controls */}
      <div className="flex flex-col sm:flex-row justify-between items-center gap-4 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800/80 rounded-[20px] p-4 shadow-sm font-sans">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-2xl ${
              isPlaying
                ? "bg-amber-50 text-amber-700 dark:bg-amber-950/20 dark:text-amber-300"
                : "bg-gray-100 text-gray-500"
            }`}
          >
            <Activity size={18} />
          </div>
          <div>
            <span className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
              Webhook Listener Feed
            </span>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${isPlaying ? "bg-amber-500" : "bg-gray-400"}`}
              />
              <span className="text-xs font-bold text-gray-800 dark:text-gray-200">
                {!isPlaying
                  ? "BROWSER FEED PAUSED"
                  : subscribeError
                    ? "BROWSER FEED FAILED — subscription error"
                    : "BROWSER FEED SUBSCRIBED — no delivery writer feeds this collection"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <AdminButton
            variant="outline"
            size="sm"
            onClick={() => setIsPlaying(!isPlaying)}
            className="flex items-center gap-1.5"
          >
            {isPlaying ? (
              <>
                <Pause size={12} />
                <span>Pause Stream</span>
              </>
            ) : (
              <>
                <Play size={12} />
                <span>Resume Stream</span>
              </>
            )}
          </AdminButton>
        </div>
      </div>

      {/* Split view: Table list vs Raw JSON Viewer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Table Panel */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between font-sans">
            <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
              Webhook Log Rows ({filteredWebhooks.length})
            </span>

            <div className="relative w-64">
              <Search
                size={13}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
              />
              <input
                type="text"
                placeholder="Filter webhook records..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 bg-white dark:bg-[#1A1A1A] border border-gray-100 dark:border-gray-800 rounded-xl text-[11px] font-bold outline-none focus:border-emerald-500 transition-colors"
              />
            </div>
          </div>

          <div className="overflow-x-auto no-scrollbar border border-gray-100 dark:border-gray-800 rounded-2xl bg-white dark:bg-[#1A1A1A] shadow-sm">
            <table className="w-full text-left border-collapse font-sans">
              <thead>
                <tr className="border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/40 text-[10px] font-black uppercase tracking-wider text-gray-400 font-mono">
                  <th scope="col" className="py-3.5 px-4">Timestamp</th>
                  <th scope="col" className="py-3.5 px-4">Merchant Node</th>
                  <th scope="col" className="py-3.5 px-4">Event Topic</th>
                  <th scope="col" className="py-3.5 px-4">Status</th>
                  <th scope="col" className="py-3.5 px-4">Latency</th>
                </tr>
              </thead>
              <tbody className="text-xs divide-y divide-gray-100 dark:divide-gray-800/40 font-semibold text-gray-700 dark:text-gray-300">
                {subscribeError && filteredWebhooks.length > 0 && (
                  <tr>
                    <td
                      colSpan={5}
                      role="alert"
                      className="py-3 px-4 bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400 font-semibold"
                    >
                      Live feed interrupted — showing previously loaded rows: {subscribeError}
                    </td>
                  </tr>
                )}
                {filteredWebhooks.length === 0 ? (
                  subscribeError ? (
                    <tr>
                      <td
                        colSpan={5}
                        role="alert"
                        className="py-8 text-center text-red-600 dark:text-red-400 font-semibold"
                      >
                        <span className="block">Webhook deliveries could not be loaded.</span>
                        <span className="block mt-1 text-xs">{subscribeError}</span>
                      </td>
                    </tr>
                  ) : (
                    <tr>
                      <td colSpan={5} className="py-8 px-6 text-center text-gray-400 font-semibold">
                        {WEBHOOK_FEED_EMPTY_NOTICE}
                      </td>
                    </tr>
                  )
                ) : (
                  filteredWebhooks.map((wh) => (
                    <tr
                      key={wh.id}
                      onClick={() => setSelectedWh(wh)}
                      className={`cursor-pointer hover:bg-gray-50/50 dark:hover:bg-gray-900/20 transition-all ${
                        selectedWh?.id === wh.id
                          ? "bg-primary/[0.02] dark:bg-accent/[0.02] border-l-2 border-primary dark:border-accent"
                          : ""
                      }`}
                    >
                      <td className="py-4 px-4 font-mono text-[10px] text-gray-400">
                        {wh.timestamp ? (istTimeLabel(wh.timestamp) ?? "not recorded") : "not recorded"}
                      </td>
                      <td className="py-4 px-4 font-black text-gray-900 dark:text-white">
                        {wh.storeName.replace("Burgonomics ", "")}
                      </td>
                      <td className="py-4 px-4 font-mono text-[10px]">
                        <span className="px-1.5 py-0.5 bg-gray-100 dark:bg-gray-800 rounded font-black text-gray-600 dark:text-gray-300">
                          {wh.type === "unknown" ? WEBHOOK_TYPE_UNKNOWN_LABEL : wh.type}
                        </span>
                      </td>
                      <td className="py-4 px-4">
                        {webhookStatusTone(wh.status) === "success" ? (
                          <span className="text-emerald-600 font-black uppercase text-[10px] flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                            <span>Delivered</span>
                          </span>
                        ) : webhookStatusTone(wh.status) === "ignored" ? (
                          <span className="text-gray-400 font-black uppercase text-[10px] flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-gray-400" />
                            <span>Ignored</span>
                          </span>
                        ) : webhookStatusTone(wh.status) === "unknown" ? (
                          <span className="text-gray-400 font-black uppercase text-[10px] flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-gray-300" />
                            <span>{WEBHOOK_STATUS_UNKNOWN_LABEL}</span>
                          </span>
                        ) : (
                          <span className="text-red-500 font-black uppercase text-[10px] flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                            <span>{wh.status}</span>
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-4 font-mono text-[10px] text-gray-500">
                        {wh.executionTimeMs == null ? "not recorded" : `${wh.executionTimeMs}ms`}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* JSON Viewer and Diff Analyzer */}
        <div className="lg:col-span-5 space-y-4">
          <AnimatePresence mode="wait">
            {selectedWh ? (
              <motion.div
                key={selectedWh.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.15 }}
                className="space-y-4"
              >
                <div className="flex items-center justify-between font-sans">
                  <span className="text-xs font-bold text-gray-400 uppercase tracking-wider">
                    Raw Webhook Payload Reader
                  </span>
                </div>

                <AdminCard
                  title={`Packet ID: ${selectedWh.id}`}
                  subtitle={`Dispatched at ${selectedWh.timestamp ? (istDateTimeLabel(selectedWh.timestamp) ?? "not recorded") : "not recorded"}`}
                  extra={
                    <div className="flex gap-1">
                      <AdminButton
                        variant="outline"
                        size="sm"
                        className="py-1 px-2.5 rounded-lg"
                        onClick={() => handleCopy(JSON.stringify(selectedWh.payload, null, 2))}
                      >
                        {copiedId === "copied" ? <Check size={11} /> : <Copy size={11} />}
                        <span>Copy</span>
                      </AdminButton>
                    </div>
                  }
                >
                  <div className="space-y-4">
                    {/* Embedded search field within raw payload viewer */}
                    <div className="relative font-sans">
                      <Search
                        size={12}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                      />
                      <input
                        type="text"
                        placeholder="Search keys, values or objects inside JSON..."
                        value={jsonSearchQuery}
                        onChange={(e) => setJsonSearchQuery(e.target.value)}
                        className="w-full pl-8 pr-3 py-1.5 bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-xl text-[10px] font-bold outline-none focus:border-emerald-500"
                      />
                    </div>

                    <div className="p-4 rounded-xl bg-gray-950 text-gray-300 border border-gray-800 font-mono text-[10px] h-[360px] overflow-y-auto leading-relaxed whitespace-pre select-all no-scrollbar">
                      {renderFormattedJson(selectedWh.payload, jsonSearchQuery)}
                    </div>

                    <div className="flex justify-between items-center text-[9px] font-bold text-gray-400 uppercase tracking-wider font-mono">
                      <span>Datagram Size: ~{JSON.stringify(selectedWh.payload).length} B</span>
                      {/* W8-R3-F4: this console cannot inspect the TLS ingress
                          or verify a signature, so it must not stamp "Verified". */}
                      <span>Transport verification: not verified by this console</span>
                    </div>
                  </div>
                </AdminCard>
              </motion.div>
            ) : (
              <div className="text-center py-12 border border-dashed border-gray-100 dark:border-gray-800 rounded-[20px] bg-white dark:bg-[#1A1A1A] text-gray-400 font-sans">
                <Code size={24} className="mx-auto text-gray-300 mb-2" />
                <p className="text-xs font-semibold">
                  Select a webhook to examine the structured payload.
                </p>
              </div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
