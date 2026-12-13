import React, { useEffect, useRef, useState } from 'react';
import { BellRing, VolumeX } from 'lucide-react';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

interface KDSAudioUnlockModalProps {
  open: boolean;
  /**
   * May resolve `false` (or reject) when the browser still blocks audio.
   * The modal then stays open, announces the block, and offers a retry.
   * A `void` result keeps the historical fire-and-forget contract.
   */
  onEnable: () => void | Promise<boolean | void>;
  onDismiss: () => void;
}

/**
 * One-time onboarding modal explaining why audio must be unlocked.
 * Persist the dismissal in localStorage so it never repeats.
 */
export function KDSAudioUnlockModal({ open, onEnable, onDismiss }: KDSAudioUnlockModalProps) {
  const [enabling, setEnabling] = useState(false);
  const [blocked, setBlocked] = useState(false);
  // Ref guard (not just `disabled`) so rapid double-taps / Enter repeats in
  // the same tick still fire a single unlock attempt, and so an attempt
  // settling after the modal closed cannot resurrect an error on reopen.
  const enablingRef = useRef(false);
  const attemptRef = useRef(0);

  useEffect(() => {
    if (open) return;
    attemptRef.current += 1;
    enablingRef.current = false;
    setEnabling(false);
    setBlocked(false);
  }, [open]);

  const handleDismiss = () => {
    // Dismissing mid-attempt races the outcome: a late success would
    // dismiss the intro (and unmute) after the user chose silence.
    if (enablingRef.current) return;
    onDismiss();
  };

  const handleEnable = async () => {
    if (enablingRef.current) return;
    enablingRef.current = true;
    const attempt = ++attemptRef.current;
    setEnabling(true);
    setBlocked(false);
    try {
      const result = await onEnable();
      if (attemptRef.current === attempt && result === false) setBlocked(true);
    } catch {
      // A thrown/rejected unlock is a blocked-audio outcome, not a crash:
      // keep the modal open so the kitchen can retry or choose silence.
      if (attemptRef.current === attempt) setBlocked(true);
    } finally {
      if (attemptRef.current === attempt) {
        enablingRef.current = false;
        setEnabling(false);
      }
    }
  };

  // Same modal contract as the other dialogs: focus enters on the primary
  // action, Tab stays inside, Escape is the "Not now" path, and focus returns
  // to whatever opened the intro.
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: open,
    onEscape: handleDismiss,
  });

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="kds-audio-title"
        aria-describedby="kds-audio-description"
        className="max-w-md w-full rounded-2xl border border-neutral-700 bg-[#0A0A0A] p-6 shadow-2xl"
      >
        <div className="flex items-start gap-4">
          <span className="shrink-0 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/20 border border-amber-500/50">
            <BellRing aria-hidden="true" className="h-6 w-6 text-amber-400" />
          </span>
          <div>
            <h2 id="kds-audio-title" className="text-lg font-black text-white tracking-tight">
              Enable Kitchen Audio Alarms
            </h2>
            <p id="kds-audio-description" className="mt-1 text-sm text-neutral-400">
              Browsers block sound until you tap once. Enable audio so new KOTs and the
              repeating alarm can alert the kitchen — the alarm always follows the live
              order stream.
            </p>
          </div>
        </div>

        {blocked && (
          <p
            id="kds-audio-error"
            role="alert"
            className="mt-4 rounded-xl border border-red-900/60 bg-red-950/40 p-3 text-sm font-semibold text-rose-200"
          >
            Audio is still blocked by the browser. Try again, or choose
            “Not now” to keep the kitchen silent.
          </p>
        )}

        <div className="mt-6 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void handleEnable()}
            disabled={enabling}
            aria-busy={enabling || undefined}
            aria-describedby={blocked ? 'kds-audio-error' : undefined}
            className="flex items-center justify-center gap-2 rounded-xl bg-amber-500 py-3 px-4 text-sm font-black text-black hover:bg-amber-400 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
          >
            <BellRing aria-hidden="true" className="h-4 w-4" />
            {enabling ? 'Enabling audio…' : blocked ? 'Retry — Enable Audio Alarm' : 'Enable Audio Alarm'}
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            disabled={enabling}
            className="flex items-center justify-center gap-2 rounded-xl border border-neutral-700 py-3 px-4 text-sm font-bold text-neutral-300 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
          >
            <VolumeX aria-hidden="true" className="h-4 w-4" />
            Not now — keep silent
          </button>
        </div>
      </div>
    </div>
  );
}

export default KDSAudioUnlockModal;
