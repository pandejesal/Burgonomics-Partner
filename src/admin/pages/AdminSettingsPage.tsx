import React, { useState, useEffect } from "react";
import { Save, CheckCircle } from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { db } from "@/core/config/firebase";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { toast } from "sonner";
import { useBrandOnlyAccess } from "@/admin/components/BrandOnlyAccess";

// Loop 8/120: the single source of truth for partner-level operating config.
// Persisted at app_settings/partner_settings (rules: brand-only writes).
//
// HONESTY (W1-R3-F2): nothing in the repo READS gstRate or autoClose. The old
// form let a brand admin edit a GST rate and flip an "Emergency Auto-Close"
// switch that claimed to take every platform offline — neither value left any
// live path, so both controls are gone. The fields stay in the type (and in
// `mergePartnerSettings`) only so an existing doc still loads without loss;
// they are never written or presented as live settings again. GST is priced
// server-side under the documented India-only model (2026-12-16): 5%
// GST-exclusive, added on food + packaging.
export interface PartnerSettings {
  gstRate: number;
  deliveryFee: number;
  minOrder: number;
  supportPhone: string;
  autoClose: boolean;
}

export const DEFAULT_PARTNER_SETTINGS: PartnerSettings = {
  gstRate: 5.0,
  deliveryFee: 40.0,
  minOrder: 150.0,
  supportPhone: "",
  autoClose: true,
};

export const PARTNER_SETTINGS_DOC = "partner_settings";

/**
 * L1: the save handler validated only `supportPhone`, so a negative GST rate,
 * delivery fee or minimum order could be persisted — and then silently
 * reverted on reload by `mergePartnerSettings` (which rejects negatives,
 * making a "successful" save look like it never happened). Reject
 * non-finite/negative amounts before the write.
 */
export function validatePartnerFinancials(input: {
  /** Optional: the GST rate is no longer editable here (server-priced). */
  gstRate?: number;
  deliveryFee: number;
  minOrder: number;
}): string | null {
  const amounts: Array<[string, number | undefined]> = [
    ["GST tax rate", input.gstRate],
    ["base delivery fee", input.deliveryFee],
    ["minimum order", input.minOrder],
  ];
  for (const [label, value] of amounts) {
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0) {
      return `Enter nonnegative amounts — the ${label} must be a finite number of 0 or more.`;
    }
  }
  return null;
}

/** Overlay saved values on defaults; garbage numbers fall back to defaults. */
export function mergePartnerSettings(saved: Partial<PartnerSettings>): PartnerSettings {
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
  return {
    gstRate: num(saved.gstRate, DEFAULT_PARTNER_SETTINGS.gstRate),
    deliveryFee: num(saved.deliveryFee, DEFAULT_PARTNER_SETTINGS.deliveryFee),
    minOrder: num(saved.minOrder, DEFAULT_PARTNER_SETTINGS.minOrder),
    supportPhone:
      typeof saved.supportPhone === "string" ? saved.supportPhone : DEFAULT_PARTNER_SETTINGS.supportPhone,
    autoClose: typeof saved.autoClose === "boolean" ? saved.autoClose : DEFAULT_PARTNER_SETTINGS.autoClose,
  };
}

export const AdminSettingsPage: React.FC = () => {
  // app_settings is publicly readable (the customer app reads it) but its
  // WRITE is brand-only (`allow write: if isBrandOwner()`). A regional manager
  // legitimately holds admin.settings.manage to view this page; the save must
  // fail closed for them instead of offering an action Firestore denies.
  const canSaveSettings = useBrandOnlyAccess();
  const [deliveryFee, setDeliveryFee] = useState(DEFAULT_PARTNER_SETTINGS.deliveryFee);
  const [minOrder, setMinOrder] = useState(DEFAULT_PARTNER_SETTINGS.minOrder);
  const [supportPhone, setSupportPhone] = useState(DEFAULT_PARTNER_SETTINGS.supportPhone);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [saveSuccess, setSaveSuccess] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const snap = await getDoc(doc(db, "app_settings", PARTNER_SETTINGS_DOC));
        if (snap.exists()) {
          const merged = mergePartnerSettings((snap.data() || {}) as Partial<PartnerSettings>);
          setDeliveryFee(merged.deliveryFee);
          setMinOrder(merged.minOrder);
          setSupportPhone(merged.supportPhone);
        }
      } catch (err) {
        toast.error("Could not load shared settings.", {
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setIsLoading(false);
      }
    })();
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSaveSettings) {
      toast.error("Partner settings are brand-only — your role cannot save them.");
      return;
    }
    if (!supportPhone.trim()) {
      toast.error("Enter a real helpdesk number — blanks and placeholders are rejected.");
      return;
    }
    // L1: never persist negative financial configuration.
    const financialError = validatePartnerFinancials({ deliveryFee, minOrder });
    if (financialError) {
      toast.error(financialError);
      return;
    }
    setIsSaving(true);
    setSaveSuccess(false);
    try {
      // Only the fields a live consumer reads are written. `gstRate` and
      // `autoClose` are deliberately NOT persisted from this form: no reader
      // exists, and writing them would keep a value that looks live.
      await setDoc(
        doc(db, "app_settings", PARTNER_SETTINGS_DOC),
        { deliveryFee, minOrder, supportPhone: supportPhone.trim() },
        { merge: true }
      );
      setSaveSuccess(true);
    } catch (err) {
      toast.error("Settings were NOT saved.", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6 font-sans">
      <PageHeader
        title="Global Store Configurations"
        description="Brand-only shared settings: base delivery fee, minimum delivery order and the helpdesk number. GST is priced by the server and emergency auto-close is not wired, so neither is offered as a control here."
        breadcrumbs={[{ label: "Settings" }]}
      />

      <div className="max-w-2xl">
        {!canSaveSettings && (
          <div
            role="status"
            className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs font-semibold leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-200"
          >
            Read-only for your role: partner settings are a brand-only surface
            (app_settings writes are limited to brand owners and developers).
            The current values are shown, but saving is disabled.
          </div>
        )}
        <AdminCard
          title="Operating Configuration Form"
          subtitle="Saved to shared settings (app_settings/partner_settings). Only the fields below are written — no rate or kill-switch the backend does not read."
        >
          <fieldset disabled={!canSaveSettings} className="m-0 min-w-0 border-0 p-0">
          <form onSubmit={handleSaveSettings} className="space-y-5">
            {/* GST is server-priced and this form has no reader for it. A live
                rate input here implied that editing it changed tax on new
                orders, which it never did — state the documented model instead
                (India-only, 5% GST-exclusive on food + packaging, per the
                owner decision of 2026-12-16). */}
            <div className="p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/60">
              <span className="block text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider">
                GST — set by the server, not this form
              </span>
              <span className="text-[11px] text-gray-500 dark:text-gray-400 font-semibold block mt-1 leading-relaxed">
                5% GST-exclusive is added on food and packaging by the order
                backend for every new order (documented India-only model,
                2026-12-16). Checkout, invoices and receipts read the server, so
                there is no rate control here — editing one would not change tax.
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
                  Base Delivery Fee (₹)
                </label>
                <input
                  type="number"
                  step="1"
                  min={0}
                  value={deliveryFee}
                  onChange={(e) => setDeliveryFee(parseFloat(e.target.value))}
                  className="w-full p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-sm font-semibold focus:outline-none"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
                  Minimum Order For Delivery (₹)
                </label>
                <input
                  type="number"
                  step="5"
                  min={0}
                  value={minOrder}
                  onChange={(e) => setMinOrder(parseFloat(e.target.value))}
                  className="w-full p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-sm font-semibold focus:outline-none"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
                Helpdesk Support Number
              </label>
              <input
                type="text"
                value={supportPhone}
                onChange={(e) => setSupportPhone(e.target.value)}
                placeholder="e.g. +91 98765 43210"
                disabled={isLoading}
                className="w-full p-3 rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] text-sm font-semibold focus:outline-none"
                required
              />
            </div>

            {/* The old "Emergency Auto-Close Trigger" checkbox claimed to take
                every platform offline; no server action implements it and no
                reader consumes the flag, so the switch is gone rather than
                left looking live. */}
            <div className="p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800/60">
              <span className="block text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider">
                Emergency Auto-Close — not wired
              </span>
              <span className="text-[11px] text-gray-500 dark:text-gray-400 font-semibold block mt-1 leading-relaxed">
                No server action closes checkout or the POS across platforms, so
                this page offers no auto-close switch. Close the outlet from the
                branch operating-status control (and the POS itself) instead.
              </span>
            </div>

            {saveSuccess && (
              <div className="p-3.5 rounded-2xl bg-emerald-50 text-emerald-800 text-xs font-semibold flex items-center gap-2">
                <CheckCircle size={15} />
                <span>
                  Saved: delivery fee, minimum order and helpdesk number
                  (app_settings/partner_settings).
                </span>
              </div>
            )}

            <div className="flex justify-end pt-2">
              <AdminButton type="submit" variant="primary" isLoading={isSaving || isLoading} className="px-6">
                <Save size={14} />
                <span>Commit Settings Override</span>
              </AdminButton>
            </div>
          </form>
          </fieldset>
        </AdminCard>
      </div>
    </div>
  );
};
