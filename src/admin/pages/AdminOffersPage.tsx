/**
 * RETIRED (W10-R3-F12) — this module is intentionally NOT routed.
 *
 * The /admin/offers route redirects to the server-backed coupon console
 * (/admin/coupons). Rows here were written to this browser's localStorage and
 * never reached the customer coupon authority. Kept only because the
 * repository's copy guards still read this file; do not import it into a route.
 */
import React, { useEffect, useState } from "react";
import {
  Gift,
  Plus,
  ToggleLeft,
  ToggleRight,
  Percent,
  Calendar,
  Store,
  Trash2,
  Sparkles,
  Tag,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { StatCard, AdminCard } from "../components/Cards";
import { ResponsiveTable, TableColumn } from "../components/TableSystem";
import { StatusBadge } from "../components/Badges";
import { AdminButton } from "../components/Buttons";
import { ConfirmDialog } from "../components/Utilities";
import { marketingStorage, MarketingOffer } from "./marketingData";

export interface OfferFormInput {
  name: string;
  type: MarketingOffer["type"];
  validFrom: string;
  validTo: string;
  discountValue?: number;
  minOrderValue?: number;
}

function isRealCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Returns a user-facing error, or null when the offer may be created. */
export function validateOfferInput(input: OfferFormInput): string | null {
  if (!input.name.trim()) return "Offer name is required.";
  if (!input.validFrom.trim() || !input.validTo.trim())
    return "Valid From and Valid Until are required.";
  if (!isRealCalendarDate(input.validFrom.trim()) || !isRealCalendarDate(input.validTo.trim()))
    return "Valid From and Valid Until must be real calendar dates (YYYY-MM-DD).";
  if (input.validTo.trim() < input.validFrom.trim())
    return "Valid Until must be on or after Valid From — this offer would already have ended before it starts.";
  if (
    input.discountValue !== undefined &&
    (!Number.isFinite(input.discountValue) || input.discountValue <= 0)
  )
    return "Value must be greater than 0.";
  if (
    input.type === "Percentage Discount" &&
    input.discountValue !== undefined &&
    input.discountValue > 100
  )
    return "Percentage discount cannot exceed 100%.";
  if (
    input.minOrderValue !== undefined &&
    (!Number.isFinite(input.minOrderValue) || input.minOrderValue < 0)
  )
    return "Min cart value cannot be negative.";
  return null;
}

export const AdminOffersPage: React.FC = () => {
  const [offers, setOffers] = useState<MarketingOffer[]>([]);
  const [selectedOffer, setSelectedOffer] = useState<MarketingOffer | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Form State
  const [offerName, setOfferName] = useState("");
  const [offerDesc, setOfferDesc] = useState("");
  const [offerType, setOfferType] = useState<MarketingOffer["type"]>("BOGO");
  const [formError, setFormError] = useState<string | null>(null);
  const [discountValue, setDiscountValue] = useState("");
  const [minOrder, setMinOrder] = useState("");
  const [validFrom, setValidFrom] = useState("");
  const [validTo, setValidTo] = useState("");

  useEffect(() => {
    setOffers(marketingStorage.getOffers());
    const sub = marketingStorage.subscribe(() => {
      setOffers(marketingStorage.getOffers());
    });
    return () => {
      sub();
    };
  }, []);

  const toggleOfferStatus = (id: string) => {
    const offer = offers.find((o) => o.id === id);
    if (offer) {
      const nextStatus = offer.status === "Active" ? "Inactive" : "Active";
      marketingStorage.updateOfferStatus(id, nextStatus);
    }
  };

  const handleDeleteOffer = (id: string) => {
    marketingStorage.deleteOffer(id);
  };

  const handleCreateOffer = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedDiscount = discountValue.trim() === "" ? undefined : Number(discountValue);
    const parsedMinOrder = minOrder.trim() === "" ? undefined : Number(minOrder);
    const validationError = validateOfferInput({
      name: offerName,
      type: offerType,
      validFrom,
      validTo,
      discountValue: parsedDiscount,
      minOrderValue: parsedMinOrder,
    });
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError(null);

    marketingStorage.createOffer({
      name: offerName.trim(),
      description: offerDesc,
      type: offerType,
      discountValue: parsedDiscount,
      minOrderValue: parsedMinOrder,
      status: "Active",
      validFrom,
      validTo,
    });

    // Reset Form
    setOfferName("");
    setOfferDesc("");
    setOfferType("BOGO");
    setDiscountValue("");
    setMinOrder("");
    setValidFrom("");
    setValidTo("");
    setShowCreateModal(false);
  };

  const activeCount = offers.filter((o) => o.status === "Active").length;

  const columns: TableColumn<MarketingOffer>[] = [
    {
      header: "Offer Name",
      accessorKey: "name",
      cell: (row) => (
        <div className="space-y-1">
          <span className="font-bold text-sm text-gray-900 dark:text-white block">{row.name}</span>
          <p className="text-xs text-gray-400 line-clamp-1 max-w-[240px]">{row.description}</p>
          <span className="text-[10px] font-mono text-gray-400 font-bold uppercase tracking-widest">
            {row.id}
          </span>
        </div>
      ),
    },
    {
      header: "Offer Type",
      accessorKey: "type",
      cell: (row) => (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-50 dark:bg-orange-950/20 border border-orange-200/20 px-2.5 py-1 text-xs font-bold text-accent dark:text-accent-light">
          <Tag size={12} />
          {row.type}
        </span>
      ),
    },
    {
      header: "Value Constraints",
      accessorKey: "discountValue",
      cell: (row) => (
        <div className="space-y-0.5 text-xs">
          {row.discountValue && (
            <span className="font-mono font-bold block text-gray-800 dark:text-gray-200">
              {row.type === "Percentage Discount"
                ? `${row.discountValue}% OFF`
                : `₹${row.discountValue} OFF`}
            </span>
          )}
          {row.minOrderValue ? (
            <span className="font-mono text-gray-400 block">Min cart: ₹{row.minOrderValue}</span>
          ) : (
            <span className="text-gray-400 block">No bounds</span>
          )}
        </div>
      ),
    },
    {
      header: "Validity Period",
      accessorKey: "validTo",
      cell: (row) => (
        <div className="text-xs font-medium text-gray-500 font-mono space-y-0.5">
          <span>From: {row.validFrom}</span>
          <span className="block">To: {row.validTo}</span>
        </div>
      ),
    },
    {
      header: "Stores Scope",
      accessorKey: "stores",
      cell: (row) => (
        <span className="text-xs text-gray-400 flex items-center gap-1">
          <Store size={12} />
          {row.stores && row.stores.length > 0
            ? `${row.stores.length} Outlets`
            : "Not configured (local draft)"}
        </span>
      ),
    },
    {
      header: "Status",
      accessorKey: "status",
      cell: (row) => (
        <StatusBadge status={row.status === "Active" ? "active" : "inactive"} label={row.status} />
      ),
    },
    {
      header: "State Toggles",
      accessorKey: "id",
      sortable: false,
      cell: (row) => (
        <div className="flex items-center gap-1">
          <button
            type="button"
            role="switch"
            aria-checked={row.status === "Active"}
            aria-label={`${row.status === "Active" ? "Suspend" : "Activate"} offer ${row.name}`}
            onClick={() => toggleOfferStatus(row.id)}
            className="p-1.5 hover:text-primary cursor-pointer"
            title={row.status === "Active" ? "Suspend Offer" : "Activate Offer"}
          >
            {row.status === "Active" ? (
              <ToggleRight size={28} className="text-primary" />
            ) : (
              <ToggleLeft size={28} className="text-gray-300" />
            )}
          </button>
          <button
            type="button"
            aria-label={`Delete offer ${row.name}`}
            onClick={() => setSelectedOffer(row)}
            className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-xl border border-gray-100 dark:border-gray-800 transition-all cursor-pointer"
            title="Delete Offer"
          >
            <Trash2 size={14} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Promotional Offers & Rewards"
        description="Configure Buy-One-Get-One deals, student and festival percentages, and free delivery thresholds. Offers on this page are local drafts stored in this browser and are not synced to checkout."
        breadcrumbs={[{ label: "Marketing Hub", to: "/admin/marketing" }, { label: "Offers" }]}
        actions={
          <AdminButton
            variant="primary"
            size="sm"
            onClick={() => {
              setFormError(null);
              setShowCreateModal(true);
            }}
          >
            <Plus size={14} />
            <span>Create Promo Offer</span>
          </AdminButton>
        }
      />

      {/* KPI Section */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <StatCard title="Total Configured Offers" value={offers.length} icon={Gift} />
        <StatCard
          title="Active Draft Offers"
          value={`${activeCount} / ${offers.length}`}
          icon={Percent}
          subtext="Local list — not synced to checkout"
        />
        <AdminCard className="flex items-center justify-between">
          <div>
            <span className="block text-xs font-bold text-gray-400 uppercase tracking-widest">
              Geo Targeting
            </span>
            <span className="block text-2xl font-black text-primary dark:text-emerald-400 mt-1">
              Not configured
            </span>
            <p className="text-[10px] text-gray-400 mt-0.5">
              No geo targeting configured — offers on this page are local drafts.
            </p>
          </div>
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-orange-50 text-accent">
            <Store size={20} />
          </span>
        </AdminCard>
      </div>

      {/* Offers Grid & Table split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Visual Offer Cards Layout */}
        <div className="lg:col-span-1 space-y-4">
          <h3 className="text-sm font-black text-gray-800 dark:text-gray-200 uppercase tracking-wider font-mono">
            Active Store Offers Preview
          </h3>

          <div className="space-y-4 max-h-[500px] overflow-y-auto pr-2">
            {offers
              .filter((o) => o.status === "Active")
              .map((offer) => (
                <div
                  key={offer.id}
                  className="rounded-2xl p-4 border border-primary/15 bg-gradient-to-br from-primary/5 to-transparent relative overflow-hidden flex flex-col justify-between h-40 shadow-sm"
                >
                  {/* Diagonal background accent badge */}
                  <div className="absolute top-0 right-0 h-16 w-16 bg-accent/10 rounded-bl-full flex items-center justify-end p-2.5 text-accent dark:text-accent-light">
                    <Sparkles size={16} />
                  </div>

                  <div className="space-y-1">
                    <span className="inline-block px-2 py-0.5 rounded-lg text-[9px] font-black uppercase tracking-widest bg-emerald-50 dark:bg-emerald-950/20 text-primary">
                      {offer.type}
                    </span>
                    <h4 className="font-extrabold text-sm text-gray-900 dark:text-white line-clamp-1 max-w-[200px]">
                      {offer.name}
                    </h4>
                    <p className="text-xs text-gray-400 line-clamp-2 max-w-[220px]">
                      {offer.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between text-[10px] font-bold text-gray-400 uppercase tracking-wider font-mono pt-2 border-t border-gray-100 dark:border-gray-800/50">
                    <span className="flex items-center gap-1">
                      <Calendar size={10} />
                      Valid till: {offer.validTo}
                    </span>
                    {offer.discountValue && (
                      <span className="text-accent dark:text-accent-light font-black">
                        Value:{" "}
                        {offer.type === "Percentage Discount"
                          ? `${offer.discountValue}%`
                          : `₹${offer.discountValue}`}
                      </span>
                    )}
                  </div>
                </div>
              ))}
          </div>
        </div>

        {/* Structured Offers Table */}
        <div className="lg:col-span-2">
          <div className="bg-white dark:bg-[#1A1A1A] rounded-[20px] border border-gray-100 dark:border-gray-800 overflow-hidden shadow-sm">
            <ResponsiveTable
              data={offers}
              columns={columns}
              searchPlaceholder="Search offer ledger by name, type or outlet..."
              searchFields={["name", "type"]}
              exportFileName="offers-ledger"
            />
          </div>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {selectedOffer && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setSelectedOffer(null)}
          onConfirm={() => {
            handleDeleteOffer(selectedOffer.id);
            setSelectedOffer(null);
          }}
          title="Delete Promotional Offer?"
          description={`WARNING: Deleting offer "${selectedOffer.name}" removes it from this local list only — checkout coupons come from the server coupons collection, which this board does not write.`}
          confirmLabel="Delete Offer"
        />
      )}

      {/* Create Offer Sliding Overlay / Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]">
          <AdminCard
            title="Configure New Promotional Offer"
            subtitle="Setup Buy-One-Get-One, Combo pricing, or cart discount boundaries"
            className="w-full max-w-lg shadow-2xl animate-scaleIn border border-gray-100"
          >
            <form onSubmit={handleCreateOffer} className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="offer-name" className="text-xs font-bold text-gray-400 uppercase block">
                  Offer Name
                </label>
                <input
                  id="offer-name"
                  type="text"
                  required
                  value={offerName}
                  onChange={(e) => setOfferName(e.target.value)}
                  placeholder="e.g. Free Pepsi On Midweek Combos"
                  className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-3 py-2 text-sm focus:outline-none dark:text-white"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="offer-description" className="text-xs font-bold text-gray-400 uppercase block">
                  Description / Terms
                </label>
                <textarea
                  id="offer-description"
                  value={offerDesc}
                  onChange={(e) => setOfferDesc(e.target.value)}
                  placeholder="Offer details visible to customers at checkout..."
                  className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-3 py-2 text-sm focus:outline-none dark:text-white h-20 resize-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label htmlFor="offer-type" className="text-xs font-bold text-gray-400 uppercase block">
                    Offer Type
                  </label>
                  <select
                    id="offer-type"
                    value={offerType}
                    onChange={(e) => setOfferType(e.target.value as MarketingOffer["type"])}
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-3 py-2 text-sm focus:outline-none dark:text-white"
                  >
                    <option value="BOGO">BOGO (Buy 1 Get 1)</option>
                    <option value="Combo Offer">Combo Offer</option>
                    <option value="Flat Discount">Flat Discount</option>
                    <option value="Percentage Discount">Percentage Discount</option>
                    <option value="Free Delivery">Free Delivery</option>
                    <option value="Limited Time">Limited Time Deal</option>
                    <option value="Festival Offer">Festival Offer</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="offer-value" className="text-xs font-bold text-gray-400 uppercase block">
                    Value (Percentage or INR)
                  </label>
                  <input
                    id="offer-value"
                    type="number"
                    min="0"
                    max={offerType === "Percentage Discount" ? 100 : undefined}
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    placeholder="e.g. 50 or 150"
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-3 py-2 text-sm focus:outline-none dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label htmlFor="offer-valid-from" className="text-xs font-bold text-gray-400 uppercase block">
                    Valid From
                  </label>
                  <input
                    id="offer-valid-from"
                    type="date"
                    required
                    value={validFrom}
                    onChange={(e) => setValidFrom(e.target.value)}
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-3 py-2 text-sm focus:outline-none dark:text-white"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="offer-valid-until" className="text-xs font-bold text-gray-400 uppercase block">
                    Valid Until
                  </label>
                  <input
                    id="offer-valid-until"
                    type="date"
                    required
                    value={validTo}
                    onChange={(e) => setValidTo(e.target.value)}
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-3 py-2 text-sm focus:outline-none dark:text-white"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="offer-min-cart" className="text-xs font-bold text-gray-400 uppercase block">
                  Min Cart Value Boundary (Optional)
                </label>
                <input
                  id="offer-min-cart"
                  type="number"
                  min="0"
                  value={minOrder}
                  onChange={(e) => setMinOrder(e.target.value)}
                  placeholder="e.g. 299"
                  className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-3 py-2 text-sm focus:outline-none dark:text-white"
                />
              </div>

              {formError && (
                <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
                  {formError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-4 border-t border-gray-100 dark:border-gray-800 mt-4">
                <AdminButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setFormError(null);
                    setShowCreateModal(false);
                  }}
                >
                  Cancel
                </AdminButton>
                <AdminButton type="submit" variant="primary" size="sm">
                  Launch Offer
                </AdminButton>
              </div>
            </form>
          </AdminCard>
        </div>
      )}
    </div>
  );
};
