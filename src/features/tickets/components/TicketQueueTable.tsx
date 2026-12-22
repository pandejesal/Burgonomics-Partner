import React from 'react';
import { Link } from 'react-router-dom';
import {
  Phone,
  ChevronRight,
  AlertCircle,
  CheckCircle2,
  ArrowUpRight,
  ImageIcon,
  RefreshCw,
  Timer,
  UtensilsCrossed,
  CreditCard,
  Bug,
  MessageSquare,
  Package,
  Ticket as TicketIcon,
  type LucideIcon,
} from 'lucide-react';
import { EscalationTierBadge } from './EscalationTierBadge';
import type { Ticket } from '@/types';
import { resolveTicketTier } from '@/utils/ticketContract';
import { safeEvidenceUrl } from '@/components/tickets/TicketEvidence';

/** How many trusted evidence photos a ticket carries (for the queue hint). */
function countEvidencePhotos(ticket: Ticket): number {
  const list = Array.isArray(ticket.attachments) ? ticket.attachments : [];
  return new Set(list.map((raw) => safeEvidenceUrl(raw)).filter((u): u is string => u !== null)).size;
}

interface TicketQueueTableProps {
  tickets: Ticket[];
  isLoading?: boolean;
  error?: Error | unknown | null;
  warnings?: string[];
  onRetry?: () => void;
  onOpenResolveModal: (ticket: Ticket) => void;
  onQuickEscalate: (ticket: Ticket) => void;
  onClearFilters?: () => void;
  /** Server role matrix: resolve/resolveNote roles (default allows existing standalone callers). */
  canResolve?: boolean;
  /** Server role matrix: escalate roles (also admits branch_staff). */
  canEscalate?: boolean;
}

/**
 * Category glyph for the queue row. Decorative only — the ticket title and
 * category badge carry the meaning, so the icon is aria-hidden.
 */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  wrong_item: RefreshCw,
  late_delivery: Timer,
  food_quality: UtensilsCrossed,
  payment_issue: CreditCard,
  app_bug: Bug,
  general_inquiry: MessageSquare,
  LATE_DELIVERY: Timer,
  MISSING_ITEM: Package,
  FOOD_QUALITY: UtensilsCrossed,
  WRONG_ORDER: RefreshCw,
  PAYMENT_ISSUE: CreditCard,
  OTHER: MessageSquare,
};

export function TicketQueueTable({
  tickets,
  isLoading = false,
  error = null,
  warnings = [],
  onRetry,
  onOpenResolveModal,
  onQuickEscalate,
  onClearFilters,
  canResolve = true,
  canEscalate = true,
}: TicketQueueTableProps) {
  if (isLoading) {
    return (
      <div
        data-testid="tickets-loading"
        className="rounded-3xl border border-neutral-800 bg-[#090909] p-12 text-center shadow-xl"
      >
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-2 border-emerald-500 border-t-transparent mb-3" />
        <h3 className="font-bold text-white text-base">Loading Support Queue...</h3>
        <p className="text-xs text-neutral-400 mt-1">Connecting to live branch tickets</p>
      </div>
    );
  }

  if (error || (warnings && warnings.length > 0 && tickets.length === 0)) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : error
          ? String(error)
          : warnings?.[0] || "Failed to load support tickets";

    return (
      <div
        role="alert"
        data-testid="tickets-error"
        className="text-center py-12 bg-rose-950/20 rounded-3xl border border-rose-800/40 p-8 shadow-xl"
      >
        <AlertCircle className="w-10 h-10 mx-auto text-rose-500 mb-2" />
        <h3 className="font-bold text-white text-base">Unable to Load Support Queue</h3>
        <p className="text-xs text-rose-300 mt-1 max-w-md mx-auto">{errorMessage}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors cursor-pointer min-h-[44px]"
          >
            Retry Loading Queue
          </button>
        )}
      </div>
    );
  }

  if (tickets.length === 0) {
    return (
      <div className="text-center py-16 bg-neutral-900/40 rounded-3xl border border-dashed border-neutral-800 p-8">
        <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500 mb-2" />
        <h3 className="font-bold text-white text-base">Support Queue All Clear!</h3>
        <p className="text-xs text-neutral-500 mt-1">
          No customer tickets in this queue. Great job on customer happiness!
        </p>
        {onClearFilters && (
          <button
            type="button"
            onClick={onClearFilters}
            className="mt-3 px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold transition-colors cursor-pointer min-h-[44px]"
          >
            Clear filters
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-3xl border border-neutral-800 bg-[#090909] overflow-hidden shadow-xl">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs text-neutral-300">
          <thead className="bg-neutral-900/80 border-b border-neutral-800 text-neutral-400 font-bold uppercase tracking-wider text-[10px]">
            <tr>
              <th className="py-3.5 px-4">Ticket & Category</th>
              <th className="py-3.5 px-4">Customer</th>
              <th className="py-3.5 px-4">Order Link</th>
              <th className="py-3.5 px-4">3-Tier Escalation SLA</th>
              <th className="py-3.5 px-4">Priority</th>
              <th className="py-3.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-850">
            {tickets.map((t) => {
              const shortCode =
                (t as any).ticketNumber || t.id.slice(-6).toUpperCase();
              const CatIcon = CATEGORY_ICONS[t.category] || TicketIcon;
              const orderId = t.orderId || (t as any).orderShortCode;
              const isResolved = t.status === 'resolved' || t.status === 'closed';
              // Whitespace-only title/subject/message is truthy, so the old
              // `||` chain rendered a blank link (no accessible name). Trim
              // each candidate and fall through to the generic label.
              const displayTitle =
                [t.title, (t as any).subject, t.message]
                  .map((v) => (typeof v === 'string' ? v.trim() : ''))
                  .find(Boolean) || 'Support Ticket';
              const displayCustomerName =
                typeof t.customerName === 'string' && t.customerName.trim()
                  ? t.customerName.trim()
                  : 'Customer';

              const level = resolveTicketTier(t);

              return (
                <tr key={t.id} className="hover:bg-neutral-900/50 transition-colors">
                  {/* Ticket & Category */}
                  <td className="py-3 px-4">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-black text-white text-xs">
                          #{shortCode}
                        </span>
                        <CatIcon className="w-3.5 h-3.5 text-neutral-400" aria-hidden />
                        {/* Evidence hint: lets staff see a ticket carries photos
                            without opening it. Counts only https Storage URLs,
                            the same filter the detail view renders. */}
                        {countEvidencePhotos(t) > 0 && (
                          <span
                            title={`${countEvidencePhotos(t)} customer photo(s) attached`}
                            className="inline-flex items-center gap-0.5 rounded-md bg-neutral-800 px-1.5 py-0.5 text-[10px] font-bold text-neutral-300"
                          >
                            <ImageIcon className="w-3 h-3" aria-hidden />
                            {countEvidencePhotos(t)}
                          </span>
                        )}
                      </div>
                      <Link
                        to={`/tickets/${t.id}`}
                        title={displayTitle}
                        className="font-bold text-neutral-200 hover:text-[#FF6600] transition-colors block truncate max-w-[200px]"
                      >
                        {displayTitle}
                      </Link>
                    </div>
                  </td>

                  {/* Customer Info */}
                  <td className="py-3 px-4">
                    <div>
                      <span
                        className="font-bold text-white block truncate max-w-[140px]"
                        title={displayCustomerName}
                      >
                        {displayCustomerName}
                      </span>
                      {t.customerPhone && (
                        <a
                          href={`tel:${t.customerPhone}`}
                          className="text-[11px] text-neutral-400 hover:text-emerald-400 flex items-center gap-1 font-mono"
                        >
                          <Phone className="w-2.5 h-2.5" />
                          <span>{t.customerPhone}</span>
                        </a>
                      )}
                    </div>
                  </td>

                  {/* Order Link */}
                  <td className="py-3 px-4">
                    {orderId ? (
                      <Link
                        to={`/orders/${orderId}`}
                        className="inline-flex items-center gap-1 font-mono font-bold text-xs text-[#FF6600] hover:underline"
                      >
                        <span>#{orderId.slice(-6).toUpperCase()}</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </Link>
                    ) : (
                      <span className="text-neutral-500 font-mono text-[11px]">N/A</span>
                    )}
                  </td>

                  {/* Escalation Tier Badge */}
                  <td className="py-3 px-4">
                    <EscalationTierBadge
                      level={level}
                      createdAt={t.createdAt}
                      showTimer={!isResolved}
                    />
                  </td>

                  {/* Priority */}
                  <td className="py-3 px-4">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                        t.priority === 'urgent'
                          ? 'bg-rose-950/80 text-rose-300 border-rose-500/40'
                          : t.priority === 'high'
                          ? 'bg-amber-950/80 text-amber-300 border-amber-500/40'
                          : 'bg-neutral-800 text-neutral-300 border-neutral-700'
                      }`}
                    >
                      {t.priority || 'normal'}
                    </span>
                  </td>

                  {/* Actions */}
                  <td className="py-3 px-4 text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {!isResolved && (canResolve || canEscalate) && (
                        <>
                          {canResolve && (
                            <button
                              type="button"
                              onClick={() => onOpenResolveModal(t)}
                              className="px-2.5 py-1 rounded-xl bg-[#0E4825] hover:bg-[#135d30] border border-emerald-500/40 text-emerald-300 text-[11px] font-bold transition-colors cursor-pointer"
                            >
                              Resolve
                            </button>
                          )}

                          {canEscalate && (
                            <button
                              type="button"
                              onClick={() => onQuickEscalate(t)}
                              className="px-2 py-1 rounded-xl bg-amber-950/80 hover:bg-amber-900 border border-amber-500/40 text-amber-300 text-[11px] font-bold transition-colors cursor-pointer"
                              title="Escalate Tier Level"
                            >
                              Escalate
                            </button>
                          )}
                        </>
                      )}

                      <Link
                        to={`/tickets/${t.id}`}
                        className="p-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-400 hover:text-white transition-colors"
                        title="View Full Ticket Details"
                        aria-label={`View details for ticket ${shortCode}`}
                      >
                        <ChevronRight className="w-3.5 h-3.5" aria-hidden />
                      </Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default TicketQueueTable;
