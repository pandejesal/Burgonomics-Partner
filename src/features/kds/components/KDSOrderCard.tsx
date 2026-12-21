import React from 'react';
import {
  Bike,
  ShoppingBag,
  UtensilsCrossed,
  CheckCircle2,
  ChefHat,
  Flame,
  Check,
  RotateCcw,
  Sparkles,
  AlertTriangle,
  Lock,
} from 'lucide-react';
import { KOTTimerBadge } from './KOTTimerBadge';
import { DeliveryFeeUnverifiedWarning } from '@/features/orders/components/DeliveryFeeUnverifiedWarning';
import { orderRef } from '@/features/orders/utils/orderRef';
import { modifierLabelsFrom, petpoojaKotNeedsResolution } from '@/utils/orderContract';
import { canAdvanceToDispatched } from '@/features/delivery/riderEvidence';
import type { Order, OrderStatus } from '@/types';

/** Loop 10 (DPDP): wall-screen phones show last-5 only; tap-to-call keeps full number in href. */
function maskKitchenPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 5) return '•••••';
  return `••••• ${digits.slice(-5)}`;
}

interface KDSOrderCardProps {
  order: Order;
  checkedItems: Record<string, boolean>;
  onToggleItemCheck: (orderId: string, itemIdx: number) => void;
  onBumpOrder: (orderId: string, targetStatus: OrderStatus) => void;
  /**
   * May the signed-in role change order status? Required (no fail-open
   * default): support and regional_manager can READ the makeline but the
   * server refuses their bump writes, so the card must not offer one.
   */
  canWrite: boolean;
  /** True while this order's bump mutation is in flight (button locks). */
  isBumping?: boolean;
  /** Fired once when this order's SLA timer enters the overdue tier. */
  onSlaBreach?: (orderId: string) => void;
  className?: string;
}

export function KDSOrderCard({
  order,
  checkedItems,
  onToggleItemCheck,
  onBumpOrder,
  canWrite,
  isBumping = false,
  onSlaBreach,
  className = '',
}: KDSOrderCardProps) {
  const shortOrderNumber =
    orderRef(order);

  const orderType = order.orderType || 'delivery';
  const isDelivery = orderType === 'delivery';
  const isTakeaway = orderType === 'takeaway';
  const isDineIn = orderType === 'dinein';

  // Check if all items on ticket are checked off. An order with no item
  // lines has nothing to verify, so it counts as complete (otherwise the
  // bump would brick with no way to clear it).
  const allItemsChecked =
    !order.items || order.items.length === 0
      ? true
      : order.items.every((_, idx) => !!checkedItems[`${order.id}::${idx}`]);

  // Determine bump action based on current status. `accepted` is the server's
  // alias for a confirmed, just-placed order (OrderStatusStepper maps it to
  // pending too), so it takes the Accept/Start Prep action, never the
  // ready-marking one.
  const isPending =
    order.status === 'pending' ||
    (order.status as any) === 'placed' ||
    order.status === 'accepted';
  const isPreparing = order.status === 'preparing';
  const isReady = order.status === 'ready' || (order.status as any) === 'ready_for_pickup';

  // The preparing → ready bump certifies the food is packed: it stays locked
  // until every item line is checked. Other transitions need no checklist.
  const bumpGated = isPreparing && !allItemsChecked;
  // A delivery ticket cannot be bumped to out-for-delivery without a rider.
  // The stepper already enforces this; the KDS bar did not, so it announced a
  // dispatch that was not happening.
  const riderGate = isReady && isDelivery && !canAdvanceToDispatched(order);
  // Terminal/unknown statuses (out_for_delivery, delivered, cancelled,
  // quarantine) have no bump: rendering the bar anyway produced an empty,
  // nameless, clickable-looking 56px button whose press was a silent no-op.
  const hasBumpAction = isPending || isPreparing || isReady;
  const bumpReasonId = `kds-bump-reason-${order.id}`;

  const handleBump = () => {
    // Read-only roles have no bump bar at all; this guard keeps a programmatic
    // activation from firing the mutation if one is ever rendered by mistake.
    if (!canWrite) return;
    // Defense in depth alongside the hook ref guard: programmatic/
    // assistive-tech activation must not double-fire either. The gated
    // (checklist-incomplete) press is a no-op — the button stays focusable
    // (aria-disabled, never native disabled) so keyboard/AT users can reach
    // the reason, which is a visible element referenced by aria-describedby.
    if (isBumping || bumpGated || riderGate) return;
    if (isPending) {
      onBumpOrder(order.id, 'preparing');
    } else if (isPreparing) {
      onBumpOrder(order.id, 'ready');
    } else if (isReady) {
      onBumpOrder(order.id, isDelivery ? 'out_for_delivery' : 'delivered');
    }
  };

  return (
    <div
      className={`flex flex-col justify-between rounded-2xl bg-[#0D0D0D] border-2 transition-all shadow-lg overflow-hidden select-none ${
        isPending
          ? 'border-emerald-500/50 shadow-emerald-950/20'
          : isPreparing
          ? 'border-[#FF6600]/60 shadow-orange-950/20'
          : 'border-blue-500/50 shadow-blue-950/20'
      } ${className}`}
    >
      {/* Top Header Strip.
          Finding 12: the reference, a fulfilment pill and the SLA timer all
          competed in one non-wrapping row, so at a 1024px three-column KDS the
          ticket clipped to "#OR…" — the kitchen could not identify the order.
          The strip now wraps, and the reference itself never truncates. */}
      <div className="p-3.5 bg-neutral-900/90 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-mono text-base sm:text-lg font-black text-white tracking-wider shrink-0 whitespace-nowrap">
            #{shortOrderNumber}
          </span>

          {/* Fulfillment Badge */}
          {isDelivery && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-500/20 border border-orange-500/40 text-orange-400 text-[10px] sm:text-xs font-black uppercase tracking-wider shrink-0">
              <Bike className="w-3 h-3" />
              <span>Delivery</span>
            </span>
          )}
          {isTakeaway && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 text-[10px] sm:text-xs font-black uppercase tracking-wider shrink-0">
              <ShoppingBag className="w-3 h-3" />
              <span>Takeaway</span>
            </span>
          )}
          {isDineIn && order.tableNumber ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/20 border border-cyan-500/40 text-cyan-400 text-[10px] sm:text-xs font-black uppercase tracking-wider shrink-0">
              <UtensilsCrossed className="w-3 h-3" />
              <span>Table {order.tableNumber}</span>
            </span>
          ) : null}
        </div>

        {/* Live SLA Countdown Timer Badge */}
        <KOTTimerBadge
          createdAt={order.createdAt}
          onSlaBreach={onSlaBreach ? () => onSlaBreach(order.id) : undefined}
        />
      </div>

      {/* Customer / Ticket Sub-info */}
      <div className="px-3.5 py-2 bg-neutral-950/80 border-b border-neutral-800/80 flex items-center justify-between text-xs text-neutral-400">
        <div className="truncate">
          <span className="text-white font-bold">{order.customerName || 'Customer'}</span>
          {order.customerPhone && (
            <a
              href={`tel:${order.customerPhone.replace(/[^+\d]/g, '')}`}
              className="text-neutral-500 ml-1.5 font-mono text-[11px] underline decoration-dotted underline-offset-2"
              title="Tap to call customer"
            >
              ({maskKitchenPhone(order.customerPhone)})
            </a>
          )}
        </div>
        <span className="font-mono font-bold text-neutral-400">
          {order.items?.length || 0} {order.items?.length === 1 ? 'Item' : 'Items'}
        </span>
      </div>

      {/* Special Kitchen Cooking Instructions */}
      {order.specialInstructions && (
        <div className="mx-3 my-2 p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[13px] md:text-sm font-semibold flex items-start gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          {/* overflow-wrap:anywhere: an unbroken token (address fragment, pasted
              allergy note) otherwise sizes the flex row to min-content and is
              clipped unreadable by the card's overflow-hidden. */}
          <span className="min-w-0 [overflow-wrap:anywhere]">Note: "{order.specialInstructions}"</span>
        </div>
      )}

      {/* P1-K: the POS may or may not have printed this ticket. The kitchen is
          the one place where that matters, so the same state shown on the order
          pages appears here — never as a silent "pending". */}
      {petpoojaKotNeedsResolution(order) && (
        <div
          className="mx-3 my-2 p-2 rounded-xl bg-orange-500/15 border border-orange-500/40 text-orange-300 text-[11px] font-bold flex items-start gap-1.5"
          title="The POS did not confirm a printed ticket. A manager confirms the print from the order screen."
        >
          <AlertTriangle className="w-3.5 h-3.5 text-orange-400 shrink-0 mt-0.5" />
          <span>POS unconfirmed: check the printer</span>
        </div>
      )}

      {/* Cash fee warning: the courier quote could not be verified. */}
      <DeliveryFeeUnverifiedWarning order={order} className="mx-3 my-2" />

      {/* Items Checklist for Chefs. UX #14: this used to be its own
          `max-h-[320px] overflow-y-auto` pane INSIDE a scrolling column inside
          a scrolling `main` — three nested vertical scrollers, so a drag over a
          ticket scrolled the ticket's item list instead of the makeline and a
          long ticket hid its bump bar. The column now owns scrolling and this
          list grows with the card, keeping the bump bar at the card's bottom. */}
      <div className="p-3.5 flex-1 space-y-2.5">
        {order.items && order.items.length > 0 ? (
          order.items.map((item, idx) => {
            const isChecked = !!checkedItems[`${order.id}::${idx}`];
            // Add-ons live under `modifiers` (normalized) or `customizations`/
            // `addons` (raw docs). Every entry is collapsed to a label so an
            // `{ name, price }` object can never reach JSX and white-screen
            // the whole kitchen wall mid-rush.
            const modifiers = modifierLabelsFrom(item);

            // The tick certifies quantity + add-ons + the item note: the
            // accessible name carries all three (aria-checked already carries
            // the done state, so no '(done)' suffix here).
            const itemAccessibleName = [
              `${item.quantity}x ${item.name}`,
              ...modifiers,
              item.specialInstructions ? `note: ${item.specialInstructions}` : '',
            ]
              .filter(Boolean)
              .join(', ');

            return (
              <button
                key={idx}
                type="button"
                role="checkbox"
                aria-checked={isChecked}
                aria-label={itemAccessibleName}
                onClick={() => onToggleItemCheck(order.id, idx)}
                className={`p-2.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3 w-full text-left ${
                  isChecked
                    ? 'bg-neutral-900/40 border-neutral-800/60 opacity-50'
                    : 'bg-neutral-900/90 border-neutral-700/80 hover:border-neutral-600'
                }`}
              >
                {/* Touch Checkbox */}
                <span
                  aria-hidden
                  className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                    isChecked
                      ? 'bg-emerald-500 border-emerald-500 text-black'
                      : 'border-neutral-500 bg-neutral-800'
                  }`}
                >
                  {isChecked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                </span>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <p
                      className={`text-sm font-bold text-white leading-tight [overflow-wrap:anywhere] ${
                        isChecked ? 'line-through text-neutral-400' : ''
                      }`}
                    >
                      <span className="font-mono text-[#FF6600] font-black mr-1.5 text-base">
                        {item.quantity}x
                      </span>
                      {item.name}
                    </p>
                  </div>

                  {/* Modifiers & Customizer Badges (Highlighted in #FF6600 / High Contrast) */}
                  {modifiers.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {modifiers.map((mod: string, mIdx: number) => (
                        <span
                          key={mIdx}
                          className="inline-block px-1.5 py-0.5 rounded bg-[#FF6600]/20 border border-[#FF6600]/40 text-[#FF6600] text-[11px] md:text-[13px] font-bold"
                        >
                          + {mod}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Item-level Special Instructions */}
                  {item.specialInstructions && (
                    <p className="text-[13px] md:text-sm text-amber-400 font-medium italic [overflow-wrap:anywhere]">
                      "{item.specialInstructions}"
                    </p>
                  )}
                </div>
              </button>
            );
          })
        ) : (
          <p className="text-xs text-neutral-500 italic py-2">No items listed on KOT ticket.</p>
        )}
      </div>

      {/* 1-Tap Bump Bar Action Button (Minimum 56px height for Palm/Finger Ergonomics).
          Read-only roles (support / regional_manager) get the same truthful
          strip instead: the server refuses their status writes, so a button
          would only open a 403 dead end. */}
      {hasBumpAction && (
      <div className="p-3 bg-neutral-950 border-t border-neutral-800/80">
        {canWrite ? (
          <>
        <button
          type="button"
          onClick={handleBump}
          aria-disabled={isBumping || bumpGated || riderGate}
          aria-busy={isBumping}
          aria-describedby={bumpGated || riderGate ? bumpReasonId : undefined}
          className={`w-full h-14 min-h-[56px] rounded-xl font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-md transition-all active:scale-[0.98] ${
            isBumping || bumpGated || riderGate
              ? 'cursor-not-allowed'
              : 'cursor-pointer'
          } ${
            bumpGated || riderGate
              ? 'bg-neutral-800 text-neutral-500 border border-neutral-700'
              : isPending
              ? 'bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 border border-emerald-500/50 shadow-emerald-950/50 animate-pulse'
              : isPreparing
              ? 'bg-accent hover:bg-accent-hover text-white shadow-orange-950/50'
              : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-950/50'
          }`}
        >
          {isPending && (
            <>
              <ChefHat className="w-5 h-5 stroke-[2.5]" />
              <span>Accept KOT (Start Prep)</span>
            </>
          )}

          {isPreparing && (
            <>
              <Flame className="w-5 h-5 stroke-[2.5]" />
              <span>
                {bumpGated ? 'Check All Items to Mark Ready' : 'Mark Food Ready / Packed'}
              </span>
            </>
          )}

          {isReady && (
            <>
              <CheckCircle2 className="w-5 h-5 stroke-[2.5]" />
              <span>
                {riderGate
                  ? 'Assign a rider in Delivery Queue'
                  : isDelivery
                    ? 'Mark out for delivery'
                    : 'Hand over to customer'}
              </span>
            </>
          )}
        </button>
        {(bumpGated || riderGate) && (
          <p id={bumpReasonId} className="mt-1.5 text-[11px] font-bold text-neutral-400">
            {bumpGated
              ? 'Check every item line before marking ready'
              : 'This delivery has no rider yet — assign one in the Delivery Queue first'}
          </p>
        )}
          </>
        ) : (
          <p
            role="note"
            className="min-h-[56px] rounded-xl border border-neutral-800 bg-neutral-900/60 px-3 flex items-center justify-center gap-2 text-center text-[11px] font-bold uppercase tracking-wider text-neutral-400"
          >
            <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Read-only: this role can view the KOT but cannot change its status</span>
          </p>
        )}
      </div>
      )}
    </div>
  );
}

export default KDSOrderCard;
