import React from 'react';
import {
  Clock,
  ChefHat,
  Package,
  Bike,
  CheckCircle2,
  XCircle,
  RotateCcw,
} from 'lucide-react';
import type { OrderStatus, OrderType, Order } from '@/types';
import { orderPaymentChannel } from '@/utils/analyticsMath';
import {
  canAdvanceToDispatched,
  NO_RIDER_DISPATCH_COPY,
} from '@/features/delivery/riderEvidence';

/**
 * Server statuses that name a step this stepper already models.
 *
 * `accepted` is the server's alias for a confirmed order — the just-placed
 * state, which this stepper shows as `pending`. Mapping it explicitly keeps a
 * real accepted order actionable instead of treating it as an unmapped status
 * with no controls (see `isUnmapped` in the component below).
 */
const STATUS_ALIASES: Record<string, string> = {
  accepted: 'pending',
};

interface OrderStatusStepperProps {
  currentStatus: OrderStatus | string;
  orderType?: OrderType;
  onUpdateStatus: (nextStatus: OrderStatus) => Promise<void> | void;
  isSubmitting?: boolean;
  className?: string;
  /** Read-only roles see the progression but cannot trigger status writes. */
  readOnly?: boolean;
  /**
   * The order itself, so the dispatch handover can check for a real rider.
   * Optional for backwards compatibility, but WITHOUT it a delivery order is
   * treated as having no rider (fail-closed) — see canAdvanceToDispatched.
   */
  order?: Order | Record<string, any> | null;
}

const getSteps = (orderType?: OrderType): Array<{ key: OrderStatus; label: string; icon: any }> => {
  if (orderType === 'dinein') {
    return [
      { key: 'pending', label: 'Placed', icon: Clock },
      { key: 'preparing', label: 'In Kitchen', icon: ChefHat },
      { key: 'ready', label: 'Ready to Serve', icon: Package },
      { key: 'delivered', label: 'Served', icon: CheckCircle2 },
    ];
  }
  if (orderType === 'takeaway') {
    return [
      { key: 'pending', label: 'Placed', icon: Clock },
      { key: 'preparing', label: 'In Kitchen', icon: ChefHat },
      { key: 'ready', label: 'Ready for Pickup', icon: Package },
      { key: 'delivered', label: 'Picked Up', icon: CheckCircle2 },
    ];
  }
  return [
    { key: 'pending', label: 'Placed', icon: Clock },
    { key: 'preparing', label: 'In Kitchen', icon: ChefHat },
    { key: 'ready', label: 'Ready', icon: Package },
    { key: 'out_for_delivery', label: 'Dispatched', icon: Bike },
    { key: 'delivered', label: 'Delivered', icon: CheckCircle2 },
  ];
};

export function OrderStatusStepper({
  currentStatus,
  orderType,
  onUpdateStatus,
  isSubmitting = false,
  className = '',
  order = null,
  readOnly = false,
}: OrderStatusStepperProps) {
  const steps = getSteps(orderType);
  const rawStatus = (currentStatus as string).toLowerCase();
  const normalizedStatus = STATUS_ALIASES[rawStatus] ?? rawStatus;
  const isCancelled = normalizedStatus === 'cancelled' || normalizedStatus === 'failed';

  const currentIndex = steps.findIndex((s) => s.key === normalizedStatus);
  // Fail closed: a status with no step here (e.g. quarantine) is NOT silently
  // treated as "Placed". No circle is current or actionable, every circle is
  // labelled unavailable, and neither progression control is offered — an
  // operator must not move an order whose state this workflow does not model.
  const isUnmapped = currentIndex === -1;
  const effectiveIndex = isUnmapped ? 0 : currentIndex;

  const getNextStatus = (): OrderStatus | null => {
    if (isCancelled || isUnmapped || effectiveIndex >= steps.length - 1) return null;
    return steps[effectiveIndex + 1].key;
  };

  const getPreviousStatus = (): OrderStatus | null => {
    if (isCancelled || isUnmapped || effectiveIndex <= 0) return null;
    // Terminal orders are FROZEN server-side (orderStatus writes refuse them),
    // so a Rollback control only ever produced a guaranteed 409 error.
    if (effectiveIndex >= steps.length - 1) return null;
    return steps[effectiveIndex - 1].key;
  };

  const nextStatus = getNextStatus();
  const prevStatus = getPreviousStatus();
  const isTerminalStep = effectiveIndex >= steps.length - 1;
  // Payment truth outranks convenience: an online order whose money never
  // landed cannot enter the kitchen. The server refuses the bump; this stops
  // the tap first so staff never print a KOT for an unpaid order.
  const unpaidOnline = order
    ? orderPaymentChannel(order) === 'unpaid' && order.paymentStatus !== 'completed'
    : false;
  const paymentBlocksAdvance = nextStatus !== null && unpaidOnline;

  const requestUpdate = (target: OrderStatus) => {
    if (isTerminalStep) {
      const ok = window.confirm(
        'This order is already completed. Rolling it back reopens delivery and invalidates the handover proof. Continue?',
      );
      if (!ok) return;
    }
    onUpdateStatus(target);
  };

  // P1-G (item 11): "Dispatched" claims a rider is carrying the order. A
  // delivery order may only be moved there when one really exists — otherwise
  // the customer tracker promises food on the way with nobody coming. The
  // server refuses this with 409 DISPATCH_RIDER_REQUIRED (backend 15e839c);
  // this stops the tap before it happens and says what to do instead.
  const nextIsDispatched = nextStatus === 'out_for_delivery';
  const riderReady = !nextIsDispatched || canAdvanceToDispatched(order);

  return (
    <div className={`p-5 rounded-2xl bg-neutral-900 border border-neutral-800 space-y-4 ${className}`}>
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-black uppercase tracking-wider text-neutral-400">
          Order Status Progression
        </h3>
        {isCancelled && (
          <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-400">
            <XCircle className="w-3.5 h-3.5" />
            <span>Order Cancelled</span>
          </span>
        )}
        {isUnmapped && (
          <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-400">
            <XCircle className="w-3.5 h-3.5" />
            <span>Status unavailable</span>
          </span>
        )}
      </div>

      {/* Visual Stepper */}
      <div className={`grid gap-2 relative ${steps.length === 4 ? 'grid-cols-4' : 'grid-cols-5'}`}>
        {steps.map((step, idx) => {
          const isCompleted = !isCancelled && !isUnmapped && idx <= effectiveIndex;
          const isCurrent = !isCancelled && !isUnmapped && idx === effectiveIndex;
          const Icon = step.icon;
          // E2 (session 20261129): a circle acts only for the step right
          // before (recall) or right after (advance) the current one - the
          // same moves the Previous/Next controls offer - and the forward
          // circle obeys the same rider check. A far circle used to jump a
          // placed order straight to "Picked Up", and the Dispatched circle
          // skipped the rider check entirely.
          const isPrevious = idx === effectiveIndex - 1;
          const isNext = idx === effectiveIndex + 1;
          // A terminal order is frozen server-side: no backward circle either.
          const isTerminal = effectiveIndex >= steps.length - 1;
          const actionable =
            !readOnly &&
            !isCancelled &&
            !isUnmapped &&
            !isSubmitting &&
            ((isPrevious && !isTerminal) || (isNext && riderReady && !paymentBlocksAdvance));
          const stepName = isUnmapped
            ? `${step.label} (unavailable — status not in this workflow)`
            : isCurrent
              ? `${step.label} (current status)`
              : actionable
                ? `${step.label} - ${isPrevious ? 'move back to this status' : 'advance to this status'}`
                : `${step.label} (not available from the current status)`;

          return (
            <div key={step.key} className="flex flex-col items-center text-center relative z-10">
              <button
                type="button"
                data-step={step.key}
                aria-label={stepName}
                title={stepName}
                disabled={!actionable}
                onClick={() => {
                  if (actionable) void requestUpdate(step.key);
                }}
                className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center border transition-all cursor-pointer ${
                  isCurrent
                    ? 'bg-accent border-accent text-white shadow-md scale-105'
                    : isCompleted
                    ? 'bg-[#0E4825] border-emerald-500/40 text-emerald-300'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-500 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
              <span
                className={`text-[10px] sm:text-xs font-bold mt-1.5 ${
                  isCurrent
                    ? 'text-[#FF6600]'
                    : isCompleted
                    ? 'text-emerald-400'
                    : 'text-neutral-500'
                }`}
              >
                {step.label}
              </span>
            </div>
          );
        })}
      </div>

      {/* Quick Action Progression Controls - withheld entirely for an unmapped
          status, so neither Rollback nor Advance can act on it; read-only roles
          get the truthful status view without dead-end write controls. */}
      {!isCancelled && !isUnmapped && readOnly && (
        <p className="pt-2 border-t border-neutral-800 text-[11px] font-semibold text-neutral-400">
          Read-only: your role can view this order but cannot change its status.
        </p>
      )}
      {!isCancelled && !isUnmapped && !readOnly && (
        <div className="flex items-center justify-between pt-2 border-t border-neutral-800">
          {prevStatus ? (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => requestUpdate(prevStatus)}
              className="min-h-11 px-3 py-1.5 rounded-xl bg-neutral-950 border border-neutral-700 text-neutral-400 hover:text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Rollback</span>
            </button>
          ) : (
            <div />
          )}

          {nextStatus && riderReady && !paymentBlocksAdvance && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => requestUpdate(nextStatus)}
              className="min-h-11 px-4 py-2 rounded-xl bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 font-black text-xs uppercase tracking-wider flex items-center gap-1.5 shadow-md transition-all cursor-pointer"
            >
              <span>Advance to {steps[effectiveIndex + 1].label}</span>
            </button>
          )}

          {nextStatus && paymentBlocksAdvance && (
            <p className="max-w-[22rem] text-[11px] font-semibold text-rose-300/90 leading-relaxed text-right">
              Payment has not completed. The kitchen must not receive this order until the money
              lands; collect payment or cancel it.
            </p>
          )}

          {/* No rider on a delivery order: the handover action is not offered.
              This is the case that moved a real order to OUT_FOR_DELIVERY with
              nobody assigned. */}
          {nextStatus && !riderReady && (
            <p className="max-w-[22rem] text-[11px] font-semibold text-amber-300/90 leading-relaxed text-right">
              {NO_RIDER_DISPATCH_COPY}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default OrderStatusStepper;
