import { useRef, useState } from 'react';
import { X, ShieldCheck, CheckCircle2, AlertTriangle } from 'lucide-react';
import { verifyDeliveryOtp } from '@/services/porterDelivery';
import { useAuthStore } from '@/stores/authStore';
import { Spinner } from '@/components/ui/Spinner';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

interface DeliveryOtpModalProps {
  orderId: string;
  customerName?: string;
  onVerified: (orderId: string) => void;
  onClose: () => void;
}

export function DeliveryOtpModal({
  orderId,
  customerName,
  onVerified,
  onClose,
}: DeliveryOtpModalProps) {
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  // Synchronous re-entry latch: React state has not committed between two
  // same-tick inputs (Enter keydown + button click), so `if (busy)` alone let
  // a double activation fire two server verifications / onVerified calls.
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const staffName = useAuthStore((s) => s.user?.name) || 'Branch Staff';

  // The OTP field is the point of this dialog: focus enters there, Tab stays
  // inside, Escape closes and focus returns to the "Mark Delivered" control.
  const otpInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: true,
    onEscape: onClose,
    initialFocusRef: otpInputRef,
  });

  const confirmWithOtp = async () => {
    // Re-entry guard: Enter-key + button double-taps must not fire
    // verifyDeliveryOtp twice (double server verification). The ref closes
    // the same-tick window before React commits the busy state.
    if (busyRef.current) return;
    if (!/^\d{4}$/.test(otp.trim())) {
      setError('Enter the 4-digit OTP from the customer screen.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await verifyDeliveryOtp({ orderId, otp: otp.trim(), staffName });
      onVerified(orderId);
    } catch (err) {
      setError((err as Error).message || 'Could not verify OTP. Check connectivity and retry.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 font-sans">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="delivery-otp-title"
        className="bg-surface rounded-2xl w-full max-w-sm p-6 border border-border shadow-2xl"
      >
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
          <h2
            id="delivery-otp-title"
            className="text-base font-bold text-text-primary flex items-center gap-2"
          >
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
            <span>Verify Handover OTP</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close handover OTP dialog"
            className="h-11 w-11 flex items-center justify-center hover:bg-primary/5 rounded-lg text-text-secondary cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <p className="text-xs text-text-secondary mb-4">
          Ask the customer for the 4-digit code on their order tracking screen
          {customerName ? ` (${customerName})` : ''}. This confirms delivery handover.
        </p>

        {/* Visually hidden: the placeholder is a shape hint, not a name. */}
        <label htmlFor="delivery-otp-input" className="sr-only">
          Handover OTP
        </label>
        <input
          ref={otpInputRef}
          id="delivery-otp-input"
          type="text"
          inputMode="numeric"
          pattern="[0-9]{4}"
          maxLength={4}
          value={otp}
          onChange={(e) => {
            setOtp(e.target.value.replace(/\D/g, ''));
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void confirmWithOtp();
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'delivery-otp-error' : undefined}
          placeholder="••••"
          className="w-full text-center text-3xl font-black tracking-[0.5em] py-3 bg-bg border border-border rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />

        {error && (
          <div
            id="delivery-otp-error"
            role="alert"
            className="mt-3 flex items-start gap-2 text-rose-500 text-xs font-semibold"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex gap-3 pt-4 mt-4 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 border border-border rounded-xl font-semibold text-xs hover:bg-primary/5 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirmWithOtp()}
            disabled={busy}
            className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold text-xs disabled:opacity-60 shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {busy ? <Spinner size="sm" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{busy ? 'Verifying...' : 'Verify & Deliver'}</span>
          </button>
        </div>

        {/*
          No OTP bypass exists here, in any build. A DEV-only "skip" control
          previously called onVerified() directly, which made a test/dev build
          report a completed delivery that never happened: no code, no server
          verification, no order write. Verification is only ever reported from
          a resolved verifyDeliveryOtp() call above.
        */}
      </div>
    </div>
  );
}