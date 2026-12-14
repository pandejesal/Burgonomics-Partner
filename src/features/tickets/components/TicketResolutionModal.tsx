import React, { useState, useEffect } from "react";
import {
  X,
  CheckCircle2,
  AlertCircle,
  CreditCard,
  UtensilsCrossed,
  MessageSquare,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useDialogFocusTrap } from "@/components/ui/useDialogFocusTrap";
import type { Ticket } from "@/types";

/**
 * Loyalty retirement (owner decision 2026-11-20: loyalty is off).
 * The `CREDIT_GRILL_COINS` action was the modal's default and posted the
 * retired coin-credit action to `POST /tickets/resolve`, which now refuses it
 * with `LOYALTY_RETIRED` (409). The action code, its coin picker and its
 * payload field are gone rather than hidden, so no caller can offer a path
 * whose only outcome is a refusal. Money still moves only through
 * `REFUND_ORDER` (server refund), and `REMAKE_BURGER` / `EXPLAINED_TO_CUSTOMER`
 * stay as recorded non-money resolutions.
 */
export type ResolutionActionCode =
  "REFUND_ORDER" | "REMAKE_BURGER" | "EXPLAINED_TO_CUSTOMER";

export interface TicketResolutionPayload {
  ticketId: string;
  action: ResolutionActionCode;
  notes: string;
  refundAmount?: number;
  isInternalOnly?: boolean;
}

interface TicketResolutionModalProps {
  ticket: Ticket | null;
  isOpen: boolean;
  onClose: () => void;
  onConfirmResolution: (
    payload: TicketResolutionPayload,
  ) => Promise<void> | void;
}

const ACTION_OPTIONS: {
  code: ResolutionActionCode;
  label: string;
  icon: LucideIcon;
  description: string;
}[] = [
  {
    code: "REFUND_ORDER",
    label: "Order Refund via Razorpay",
    icon: CreditCard,
    description: "Process full or partial payment refund to customer account",
  },
  {
    code: "REMAKE_BURGER",
    // Honest log only: resolving records that staff handled a remake manually
    // in-store. No kitchen ticket is dispatched automatically by this action.
    label: "Manual remake — logged only",
    icon: UtensilsCrossed,
    description:
      "Record a remake handled manually in-store; no kitchen ticket is sent automatically",
  },
  {
    code: "EXPLAINED_TO_CUSTOMER",
    label: "Apology & Customer Explanation",
    icon: MessageSquare,
    description:
      "Clarify delivery delay or store policy directly with customer",
  },
];

export function TicketResolutionModal({
  ticket,
  isOpen,
  onClose,
  onConfirmResolution,
}: TicketResolutionModalProps) {
  const [action, setAction] = useState<ResolutionActionCode>(
    "EXPLAINED_TO_CUSTOMER",
  );
  const [refundAmount, setRefundAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    // A resolution is ticket-specific. The old effect only cleared the error, so
    // opening ticket B prefilled ticket A's action and notes — and a refund
    // could be executed under the previous ticket's reason.
    setAction("EXPLAINED_TO_CUSTOMER");
    setRefundAmount("");
    setNotes("");
    setSubmitError(null);
  }, [isOpen, ticket?.id]);

  // Do not abandon a money-moving submission mid-flight: unmounting would
  // lose the outcome of the refund request.
  const requestClose = () => {
    if (isSubmitting) return;
    onClose();
  };

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen && !!ticket,
    onEscape: requestClose,
  });

  if (!isOpen || !ticket) return null;

  const shortCode =
    (ticket as any).ticketNumber || ticket.id.slice(-6).toUpperCase();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notes.trim()) {
      toast.error("Please enter resolution notes");
      return;
    }
    const refundRupees =
      action === "REFUND_ORDER" ? Number(refundAmount) : undefined;
    if (
      action === "REFUND_ORDER" &&
      (!Number.isFinite(refundRupees) || (refundRupees as number) <= 0)
    ) {
      toast.error(
        "Enter the refund amount in rupees before resolving with a refund.",
      );
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onConfirmResolution({
        ticketId: ticket.id,
        action,
        notes: notes.trim(),
        ...(action === "REFUND_ORDER" ? { refundAmount: refundRupees } : {}),
      });
      toast.success(`Ticket #${shortCode} successfully resolved`);
      onClose();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to resolve support ticket";
      setSubmitError(msg);
      toast.error("Failed to resolve support ticket");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ticket-resolution-title"
        tabIndex={-1}
        className="bg-[#0F0F0F] border border-neutral-800 rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="p-4 bg-neutral-900 border-b border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-[#0E4825] border border-emerald-500/40 text-emerald-400">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="ticket-resolution-title"
                className="text-base font-black text-white"
              >
                Resolve Support Ticket
              </h2>
              <p className="text-[11px] text-neutral-400">
                Ticket #{shortCode} •{" "}
                {ticket.title || (ticket as any).subject || "Customer Issue"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={requestClose}
            disabled={isSubmitting}
            className="h-11 w-11 flex items-center justify-center text-neutral-400 hover:text-white rounded-lg hover:bg-neutral-800 cursor-pointer disabled:opacity-50"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          {/* Action Code Selector */}
          <div className="space-y-1.5">
            <span
              id="ticket-resolution-action-label"
              className="block text-xs font-bold uppercase text-neutral-400"
            >
              Resolution Action Code
            </span>
            <div
              role="group"
              aria-labelledby="ticket-resolution-action-label"
              className="grid grid-cols-1 sm:grid-cols-2 gap-2"
            >
              {ACTION_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  aria-pressed={action === opt.code}
                  onClick={() => setAction(opt.code)}
                  className={`p-3 rounded-2xl border text-left transition-colors cursor-pointer ${
                    action === opt.code
                      ? "bg-[#0E4825] border-emerald-500 text-white shadow-xs"
                      : "bg-neutral-900 border-neutral-800 text-neutral-300 hover:text-white"
                  }`}
                >
                  <opt.icon
                    className="w-4 h-4 mb-1 text-neutral-300"
                    aria-hidden
                  />
                  <span className="font-bold text-xs block leading-tight">
                    {opt.label}
                  </span>
                  <span className="text-[10px] text-neutral-400 block mt-0.5 leading-snug">
                    {opt.description}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {action === "REFUND_ORDER" && (
            <div className="space-y-1.5">
              <label
                htmlFor="ticket-refund-amount"
                className="block text-xs font-bold uppercase text-neutral-400"
              >
                Refund Amount (INR)
              </label>
              <input
                id="ticket-refund-amount"
                type="number"
                min={1}
                step="0.01"
                inputMode="decimal"
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                placeholder="e.g. 249"
                className="w-full px-3 py-2 rounded-2xl bg-neutral-900 border border-neutral-700 text-white text-xs placeholder-neutral-500 focus:outline-none focus:border-[#FF6600]"
                required
              />
              <p className="text-[10px] text-neutral-500">
                Sent to Razorpay server-side. The amount cannot exceed the
                order's remaining refundable balance.
              </p>
            </div>
          )}

          {/* Resolution Notes */}
          <div className="space-y-1.5">
            <label
              htmlFor="ticket-resolution-notes"
              className="block text-xs font-bold uppercase text-neutral-400"
            >
              Resolution Note & Customer Reply
            </label>
            <textarea
              id="ticket-resolution-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Apologized for the delay and issued a refund. Customer satisfied."
              className="w-full px-3 py-2 rounded-2xl bg-neutral-900 border border-neutral-700 text-white text-xs placeholder-neutral-500 focus:outline-none focus:border-[#FF6600]"
              required
            />
          </div>

          {submitError && (
            <div
              role="alert"
              className="p-3 rounded-2xl bg-rose-950/40 border border-rose-800/60 text-rose-300 text-xs flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-800">
            <button
              type="button"
              onClick={requestClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-xl bg-neutral-900 text-neutral-300 hover:text-white font-bold cursor-pointer disabled:opacity-50"
              aria-label="Close"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={isSubmitting || !notes.trim()}
              className="px-5 py-2.5 rounded-xl bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 font-black text-xs uppercase tracking-wider shadow-md transition-all active:scale-95 cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? "Saving..." : "Confirm & Close Ticket"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default TicketResolutionModal;
