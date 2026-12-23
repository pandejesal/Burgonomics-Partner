import React, { useCallback, useEffect, useRef, useState } from "react";
import { Gift, Plus, ToggleLeft, ToggleRight, Percent, Loader2, BarChart3 } from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard } from "../components/Cards";
import { ResponsiveTable, TableColumn } from "../components/TableSystem";
import { StatusBadge } from "../components/Badges";
import { AdminButton } from "../components/Buttons";
import { toast } from "sonner";
import { partnerFunctionsApi, type PartnerCoupon, type PartnerCouponUsage } from "../../services/partnerFunctionsApi";
import { endOfIstDayMs, istDateLabel, istDateTimeLabel } from "@/utils/istDay";

/**
 * Coupon manager — REAL as of 2026-11-20.
 *
 * This screen used to be three bundled fixture rows whose own copy said "this
 * screen does not read or write the Firestore /coupons collection" and
 * "Creation is not wired" (audit §1.7). It now reads and writes the ONE
 * server-side coupon authority: list, create, disable/enable and usage all go
 * through /coupons/* routes, which are owner/brand-role only.
 *
 * The app never computes a discount here — every number on this page is what
 * the server stored or counted.
 */

interface CreateForm {
  code: string;
  title: string;
  discountType: "percent" | "flat";
  value: string;
  minOrder: string;
  maxDiscount: string;
  totalCap: string;
  perCustomerLimit: string;
  validTo: string;
}

// A11Y lane 3: a disabled control must still say WHY it cannot be edited.
export const MAX_DISCOUNT_UNAVAILABLE_REASON =
  "Only applies to percent coupons — choose Percent as the discount type to enter a maximum discount.";

const CREATE_FORM_ID = "coupon-create-form";

const EMPTY_FORM: CreateForm = {
  code: "",
  title: "",
  discountType: "flat",
  value: "",
  minOrder: "",
  maxDiscount: "",
  totalCap: "",
  perCustomerLimit: "",
  validTo: "",
};

function optionalInt(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.floor(parsed) : null;
}

function formatValue(coupon: PartnerCoupon): string {
  return coupon.discountType === "percent"
    ? `${coupon.value}% OFF${coupon.maxDiscount ? ` (max ₹${coupon.maxDiscount})` : ""}`
    : `₹${coupon.value} OFF`;
}

// The server rejects redemption once usage reaches totalCap (totalCap 0 is
// therefore already exhausted), so a coupon must never be described as usable
// without this check. Null/undefined cap means unlimited.
function isCapExhausted(totalCap: number | null | undefined, used: number): boolean {
  return totalCap !== null && totalCap !== undefined && used >= totalCap;
}

function couponUsedCount(coupon: PartnerCoupon): number {
  const totalUsed = Number(coupon.totalUsed);
  if (coupon.totalUsed !== null && coupon.totalUsed !== undefined && Number.isFinite(totalUsed)) {
    return totalUsed;
  }
  return (Number(coupon.committed) || 0) + (Number(coupon.reserved) || 0);
}

export const AdminCouponsPage: React.FC = () => {
  const [coupons, setCoupons] = useState<PartnerCoupon[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyCodes, setBusyCodes] = useState<readonly string[]>([]);
  // Synchronous re-entry set: state updates are async, so a fast second tap
  // could start a second toggle while the first is still in flight.
  const busyCodesRef = useRef(new Set<string>());
  // Usage panels are race-prone: a late response for coupon A must never
  // overwrite coupon B's panel or clear its spinner.
  const usageRequestRef = useRef(0);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<CreateForm>(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [usage, setUsage] = useState<PartnerCouponUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  // W12-R6-F3: the server list is capped and reports `truncated`; the page
  // must never present that page as the complete coupon set.
  const [truncated, setTruncated] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await partnerFunctionsApi.listCoupons();
      setCoupons(Array.isArray(result?.coupons) ? result.coupons : []);
      setTruncated(result?.truncated === true);
    } catch (err: any) {
      // Honest empty state: an unreadable list is an error, never "no coupons".
      setLoadError(err?.message || "Could not load coupons. Please try again.");
      setTruncated(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleActive = async (coupon: PartnerCoupon) => {
    if (busyCodesRef.current.has(coupon.code)) return;
    busyCodesRef.current.add(coupon.code);
    setBusyCodes([...busyCodesRef.current]);
    try {
      await partnerFunctionsApi.setCouponActive(coupon.code, !coupon.active);
      if (!coupon.active && isCapExhausted(coupon.totalCap, couponUsedCount(coupon))) {
        toast.success(
          `${coupon.code} is now active, but its total-use cap (${coupon.totalCap}) has been reached - customers cannot use it until the cap is raised.`,
        );
      } else {
        toast.success(`${coupon.code} is now ${coupon.active ? "disabled" : "active"}.`);
      }
      await load();
    } catch (err: any) {
      toast.error(err?.message || `Could not update ${coupon.code}.`);
    } finally {
      // Release ONLY this coupon: a shared slot re-enabled another in-flight
      // row the moment the first one finished.
      busyCodesRef.current.delete(coupon.code);
      setBusyCodes([...busyCodesRef.current]);
    }
  };

  const openUsage = async (coupon: PartnerCoupon) => {
    const requestId = (usageRequestRef.current += 1);
    setUsageLoading(true);
    setUsage({ code: coupon.code, committed: 0, reserved: 0, rows: [] });
    try {
      const result = await partnerFunctionsApi.couponUsage(coupon.code);
      if (requestId !== usageRequestRef.current) return;
      setUsage(result);
    } catch (err: any) {
      if (requestId !== usageRequestRef.current) return;
      toast.error(err?.message || `Could not load usage for ${coupon.code}.`);
      setUsage(null);
    } finally {
      if (requestId === usageRequestRef.current) setUsageLoading(false);
    }
  };

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = optionalInt(form.value);
    if (!form.code.trim()) {
      toast.error("A coupon code is required.");
      return;
    }
    if (value === null || value <= 0) {
      toast.error("Enter a discount value greater than zero.");
      return;
    }
    if (form.discountType === "percent" && value > 100) {
      toast.error("A percentage coupon cannot exceed 100%.");
      return;
    }
    if (form.validTo) {
      // W4-R3-F5: the coupon's last day is an IST business day, not the
      // device's. `new Date('…T23:59:59')` read as UTC expired the coupon
      // 5h30m early for any admin whose device was not on IST.
      const validToMs = endOfIstDayMs(form.validTo);
      if (validToMs === null || validToMs < Date.now()) {
        toast.error(
          "Valid until cannot be in the past — choose today or a future date, or leave it blank for no end date.",
        );
        return;
      }
    }
    setCreating(true);
    const totalCap = optionalInt(form.totalCap);
    try {
      const result = await partnerFunctionsApi.createCoupon({
        code: form.code.trim().toUpperCase(),
        ...(form.title.trim() ? { title: form.title.trim() } : {}),
        discountType: form.discountType,
        value,
        minOrder: optionalInt(form.minOrder) ?? 0,
        maxDiscount: form.discountType === "percent" ? optionalInt(form.maxDiscount) : null,
        totalCap,
        perCustomerLimit: optionalInt(form.perCustomerLimit),
        validToMs: form.validTo ? endOfIstDayMs(form.validTo) : null,
      });
      const savedCoupon = result?.coupon;
      const effectiveCap = savedCoupon?.totalCap ?? totalCap;
      const used = savedCoupon ? couponUsedCount(savedCoupon) : 0;
      if (isCapExhausted(effectiveCap, used)) {
        toast.success(
          `Coupon ${form.code.trim().toUpperCase()} saved, but its total-use cap (${effectiveCap}) has been reached — customers cannot use it until the cap is raised.`,
        );
      } else {
        toast.success(`Coupon ${form.code.trim().toUpperCase()} saved — customers can use it now.`);
      }
      setForm(EMPTY_FORM);
      setShowCreate(false);
      await load();
    } catch (err: any) {
      toast.error(err?.message || "Could not save the coupon.");
    } finally {
      setCreating(false);
    }
  };

  const activeCount = coupons.filter((c) => c.active).length;
  const redeemedCount = coupons.reduce((sum, c) => sum + (c.committed || 0), 0);
  const usageHasActivity = (usage?.committed || 0) + (usage?.reserved || 0) > 0;
  const maxDiscountUnavailable = form.discountType !== "percent";

  const columns: TableColumn<PartnerCoupon & { id: string }>[] = [
    {
      header: "Promo Code",
      accessorKey: "code",
      cell: (row) => (
        <code className="text-sm font-black font-mono bg-orange-50 dark:bg-orange-950/20 px-2 py-1 rounded-lg border border-orange-200/50 text-accent dark:text-accent-light">
          {row.code}
        </code>
      ),
    },
    { header: "Title", accessorKey: "title" },
    {
      header: "Value",
      accessorKey: "value",
      cell: (row) => <span className="font-mono font-bold">{formatValue(row)}</span>,
    },
    {
      header: "Min order",
      accessorKey: "minOrder",
      cell: (row) => <span className="font-mono text-gray-500">₹{row.minOrder}</span>,
    },
    {
      header: "Used",
      accessorKey: "totalUsed",
      cell: (row) => (
        <span className="font-mono">
          {row.totalUsed}
          {row.totalCap !== null ? ` / ${row.totalCap}` : ""}
        </span>
      ),
    },
    {
      header: "Valid until",
      accessorKey: "validToMs",
      cell: (row) => {
        // W5-R3-F5: `validToMs` is the LAST millisecond of the IST end day
        // (18:29:59.999Z). Formatting it with the device locale showed the
        // next calendar day anywhere east of IST, so the stored business day
        // is formatted in Asia/Kolkata — the same rule as settlementDateLabel.
        const label = row.validToMs ? istDateLabel(row.validToMs) : null;
        return label ?? <span className="text-gray-400">No end date</span>;
      },
    },
    {
      header: "Status",
      accessorKey: "active",
      cell: (row) => (
        <StatusBadge status={row.active ? "active" : "inactive"} label={row.active ? "Active" : "Disabled"} />
      ),
    },
    {
      header: "Actions",
      accessorKey: "operations",
      sortable: false,
      cell: (row) => (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void toggleActive(row)}
            disabled={busyCodes.includes(row.code)}
            aria-label={row.active ? `Disable ${row.code}` : `Enable ${row.code}`}
            title={row.active ? "Disable this coupon" : "Enable this coupon"}
            className="p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            {busyCodes.includes(row.code) ? (
              <Loader2 size={22} className="animate-spin text-gray-400" />
            ) : row.active ? (
              <ToggleRight size={28} className="text-primary" />
            ) : (
              <ToggleLeft size={28} className="text-gray-300" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void openUsage(row)}
            aria-label={`View usage for ${row.code}`}
            title="View usage"
            className="p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <BarChart3 size={18} className="text-gray-500" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Promo Coupons"
        description="Live coupons validated by the server at checkout. Creating or disabling a code here changes what customers can use."
        breadcrumbs={[{ label: "Coupons" }]}
        actions={
          <AdminButton
            variant="primary"
            size="sm"
            onClick={() => setShowCreate((v) => !v)}
            aria-expanded={showCreate}
            aria-controls={CREATE_FORM_ID}
          >
            <Plus size={14} />
            <span>{showCreate ? "Close form" : "Create coupon"}</span>
          </AdminButton>
        }
      />

      {showCreate && (
        <form
          id={CREATE_FORM_ID}
          onSubmit={submitCreate}
          className="grid grid-cols-1 gap-3 rounded-xl border border-gray-100 bg-white p-4 dark:border-gray-800 dark:bg-[#1A1A1A] md:grid-cols-4"
        >
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            Code
            <input
              required
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="SAVE100"
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 font-mono text-xs font-bold uppercase dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            Title
            <input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Flat ₹100 off"
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            Type
            <select
              value={form.discountType}
              onChange={(e) =>
                setForm({ ...form, discountType: e.target.value as "percent" | "flat" })
              }
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs font-bold dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            >
              <option value="flat">Flat amount</option>
              <option value="percent">Percent</option>
            </select>
          </label>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            {form.discountType === "percent" ? "Percent off" : "Rupees off"}
            <input
              required
              type="number"
              min={1}
              value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs font-bold dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            Min order (₹)
            <input
              type="number"
              min={0}
              value={form.minOrder}
              onChange={(e) => setForm({ ...form, minOrder: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <div>
            <label
              htmlFor="coupon-max-discount"
              className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono"
            >
              Max discount (₹)
            </label>
            <input
              id="coupon-max-discount"
              aria-label="Max discount (₹)"
              type="number"
              min={0}
              // A11Y lane 3: stay in the tab order with a discoverable reason
              // instead of a native `disabled` + tooltip only.
              readOnly={maxDiscountUnavailable}
              aria-disabled={maxDiscountUnavailable || undefined}
              aria-describedby={maxDiscountUnavailable ? "coupon-max-discount-reason" : undefined}
              value={form.maxDiscount}
              onChange={(e) => setForm({ ...form, maxDiscount: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs aria-disabled:opacity-50 dark:border-gray-800 dark:bg-gray-900 dark:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
            />
            {maxDiscountUnavailable && (
              <span id="coupon-max-discount-reason" className="sr-only">
                {MAX_DISCOUNT_UNAVAILABLE_REASON}
              </span>
            )}
          </div>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            Total uses (blank = none)
            <input
              type="number"
              min={0}
              value={form.totalCap}
              onChange={(e) => setForm({ ...form, totalCap: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono">
            Uses per customer
            <input
              type="number"
              min={0}
              value={form.perCustomerLimit}
              onChange={(e) => setForm({ ...form, perCustomerLimit: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <label className="text-[10px] font-bold uppercase tracking-widest text-gray-400 font-mono md:col-span-2">
            Valid until
            <input
              type="date"
              value={form.validTo}
              onChange={(e) => setForm({ ...form, validTo: e.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-150 bg-gray-50 p-2 text-xs dark:border-gray-800 dark:bg-gray-900 dark:text-white"
            />
          </label>
          <div className="flex items-end md:col-span-2">
            <AdminButton type="submit" variant="primary" size="sm" className="w-full" disabled={creating}>
              {creating ? "Saving…" : "Save coupon"}
            </AdminButton>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <StatCard
          title="Total promo codes"
          value={truncated ? `${coupons.length}+` : coupons.length}
          icon={Gift}
        />
        <StatCard
          title="Active"
          value={`${activeCount}${truncated ? "+" : ""} / ${coupons.length}${truncated ? "+" : ""}`}
          icon={Percent}
        />
        <StatCard
          title="Redemptions"
          value={truncated ? `${redeemedCount}+` : redeemedCount}
          icon={BarChart3}
        />
      </div>

      {!loading && !loadError && truncated && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300"
        >
          Capped list: the server returned only part of the coupon set, so more coupons exist
          than are shown. The table and the counts above are lower bounds.
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-gray-100 p-6 text-xs text-gray-500 dark:border-gray-800">
          <Loader2 size={16} className="animate-spin" />
          <span>Loading coupons…</span>
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700 dark:border-red-900/40 dark:bg-red-950/20 dark:text-red-300">
          <span className="block font-extrabold">Could not load coupons</span>
          <span className="mt-0.5 block">{loadError}</span>
          <AdminButton variant="outline" size="sm" className="mt-3" onClick={() => void load()}>
            Retry
          </AdminButton>
        </div>
      ) : coupons.length === 0 ? (
        <div className="rounded-xl border border-gray-100 p-6 text-xs text-gray-500 dark:border-gray-800">
          No coupons yet. Create one to offer it at checkout, subject to any total-use cap you set.
        </div>
      ) : (
        <ResponsiveTable
          data={coupons.map((coupon) => ({ ...coupon, id: coupon.code }))}
          columns={columns}
          searchPlaceholder="Search coupons by code or title..."
          searchFields={["code", "title"]}
          exportFileName="coupons"
        />
      )}

      {usage && (
        <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-gray-800 dark:bg-[#1A1A1A]">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-black uppercase tracking-tight text-gray-900 dark:text-white">
                Usage — {usage.code}
              </h3>
              <p className="text-[10px] text-gray-400">
                {usage.committed} redeemed, {usage.reserved} held by a checkout in progress.
              </p>
            </div>
            <AdminButton variant="outline" size="sm" onClick={() => setUsage(null)}>
              Close
            </AdminButton>
          </div>
          {usageLoading ? (
            <div className="flex items-center gap-2 text-xs text-gray-500">
              <Loader2 size={14} className="animate-spin" /> Loading…
            </div>
          ) : usage.rows.length === 0 ? (
            usageHasActivity ? (
              <span className="text-xs text-gray-500">
                No redemption details returned, although the counters show {usage.committed} redeemed and{" "}
                {usage.reserved} held by a checkout in progress.
              </span>
            ) : (
              <span className="text-xs text-gray-500">No redemptions yet.</span>
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead>
                  <tr className="border-b border-gray-100 text-[9px] uppercase tracking-wider text-gray-400 dark:border-gray-800">
                    <th className="py-2 px-2">Order</th>
                    <th className="py-2 px-2">Customer</th>
                    <th className="py-2 px-2">Discount</th>
                    <th className="py-2 px-2">Status</th>
                    <th className="py-2 px-2">When</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.rows.map((row) => (
                    <tr key={row.orderId} className="border-b border-gray-50 dark:border-gray-900">
                      <td className="py-2 px-2 font-mono">{row.orderId}</td>
                      <td className="py-2 px-2 font-mono">{row.customerId || "—"}</td>
                      <td className="py-2 px-2 font-mono">₹{row.discount}</td>
                      <td className="py-2 px-2">{row.status}</td>
                      <td className="py-2 px-2 text-gray-500">
                        {/* W14-R3-F3: the server uses 0 as "no timestamp" — it is
                            not 01 Jan 1970 05:30 IST, so treat it as missing. */}
                        {row.reservedAtMs
                          ? (istDateTimeLabel(row.reservedAtMs) ?? "No time recorded")
                          : "No time recorded"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default AdminCouponsPage;
