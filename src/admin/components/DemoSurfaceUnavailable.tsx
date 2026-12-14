import React from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ShieldAlert } from "lucide-react";

/**
 * Production stand-in for a board that has no live data source yet (E9).
 * It states the fact plainly instead of rendering fixture money.
 *
 * `backTo`/`backLabel` add an explicit way out when the unavailable surface
 * replaces a detail page the user navigated into.
 */
export const DemoSurfaceUnavailable: React.FC<{
  what: string;
  backTo?: string;
  backLabel?: string;
}> = ({ what, backTo, backLabel = "Go back" }) => (
  <div className="mx-auto max-w-2xl p-6">
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-foreground">{what} is not available</h2>
          <p className="text-sm text-muted-foreground">
            This screen is backed by a demo fixture in development builds only. There is no live
            source for it yet, so it is disabled here rather than showing fabricated payment
            records.
          </p>
          {backTo && (
            <Link
              to={backTo}
              className="mt-3 inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-primary hover:underline"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{backLabel}</span>
            </Link>
          )}
        </div>
      </div>
    </div>
  </div>
);

export default DemoSurfaceUnavailable;
