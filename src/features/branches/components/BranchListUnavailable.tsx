import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { branchReadErrorMessage } from '@/utils/branchReadError';

export interface BranchListUnavailableProps {
  /** The query error (Error, string, or anything thrown by the read). */
  error?: unknown;
  /** Re-runs the branches query. Omit when the surface has no retry control. */
  onRetry?: () => void;
  /** True while the retry is in flight. */
  retrying?: boolean;
  /** What the failed read blocks, in one sentence. */
  children?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

/**
 * Honest stand-in for a FAILED outlet read.
 *
 * The branches query used to swallow its error and return [], so this state
 * rendered as "No branches yet" (plus an Add-New-Branch invitation), as a
 * collapsed switcher, or as a closed store. Neither an empty list nor a closed
 * gate is known here: the read failed, so every dependent control is
 * unavailable until a retry succeeds.
 */
export function BranchListUnavailable({
  error,
  onRetry,
  retrying = false,
  children,
  compact = false,
  className = '',
}: BranchListUnavailableProps) {
  return (
    <div
      role="alert"
      className={`rounded-2xl border border-rose-900/60 bg-rose-950/30 text-rose-100 ${
        compact ? 'p-3' : 'p-6'
      } ${className}`}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          className={`shrink-0 text-rose-400 ${compact ? 'w-4 h-4 mt-0.5' : 'w-5 h-5 mt-0.5'}`}
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1.5">
          <p className={`font-bold text-rose-200 ${compact ? 'text-xs' : 'text-sm'}`}>
            Outlet list unavailable
          </p>
          <p className={`text-rose-200/80 ${compact ? 'text-[11px]' : 'text-xs'}`}>
            {children ?? 'The outlet read failed. This is not an empty network.'}
          </p>
          <p className="text-[11px] font-mono text-rose-300/80 break-words">
            {branchReadErrorMessage(error)}
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={retrying}
              className="mt-1 min-h-11 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-900/50 hover:bg-rose-900 border border-rose-700 text-rose-100 font-bold text-xs disabled:opacity-50 disabled:cursor-wait cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} aria-hidden="true" />
              {retrying ? 'Retrying…' : 'Retry'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default BranchListUnavailable;
