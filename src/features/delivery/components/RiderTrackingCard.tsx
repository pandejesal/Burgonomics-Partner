import { Bike, ExternalLink, Phone } from 'lucide-react';
import type { Order } from '@/types';
import { hasAssignedRider } from '@/features/delivery/riderEvidence';
import { resolveOrderTrackingUrl } from '@/utils/orderContract';
import { isSafeTelNumber, isSafeTrackingUrl } from '@/utils/urlSafety';

interface RiderTrackingCardProps {
  order: Order;
  /**
   * Whether a rider really owns this order. Defaults to the shared evidence
   * test; the delivery card also treats its in-house pill state as assigned.
   */
  riderAssigned?: boolean;
}

/**
 * Rider identity + live tracking, shown only when something is actually on
 * record. A stale `riderName` is not evidence of a rider (hasAssignedRider),
 * and the tracking link is independent of the phone: a booking can have a
 * tracking page without a callable number, and it used to disappear with it.
 */
export function RiderTrackingCard({
  order,
  riderAssigned = hasAssignedRider(order),
}: RiderTrackingCardProps) {
  const trackingUrl = resolveOrderTrackingUrl(order);
  const safeTrackingUrl = trackingUrl && isSafeTrackingUrl(trackingUrl) ? trackingUrl : null;

  if (!riderAssigned && !safeTrackingUrl) return null;

  return (
    <div className="p-3 rounded-2xl bg-neutral-950 border border-neutral-800 space-y-1.5 text-xs">
      {riderAssigned && (
        <div className="flex items-center justify-between">
          <span className="font-bold text-white flex items-center gap-1.5">
            <Bike className="w-4 h-4 text-cyan-400" />
            <span>{order.riderName || 'In-House Staff'}</span>
          </span>
          {order.riderVehicleNumber && (
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-300 font-bold">
              {order.riderVehicleNumber}
            </span>
          )}
        </div>
      )}

      {riderAssigned && order.riderPhone && (
        <div className="pt-1">
          {isSafeTelNumber(order.riderPhone) ? (
            <a
              href={`tel:${order.riderPhone}`}
              className="min-h-11 text-emerald-400 font-bold text-[11px] flex items-center gap-1 hover:underline"
            >
              <Phone className="w-3 h-3" />
              <span>Call Courier ({order.riderPhone})</span>
            </a>
          ) : (
            <span className="text-[11px] font-bold text-neutral-500">{order.riderPhone}</span>
          )}
        </div>
      )}

      {safeTrackingUrl && (
        <div className={riderAssigned ? 'pt-1' : ''}>
          <a
            href={safeTrackingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-11 text-cyan-400 font-bold text-[11px] inline-flex items-center gap-1 hover:underline"
          >
            <span>Live GPS Tracking</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}
    </div>
  );
}

export default RiderTrackingCard;
