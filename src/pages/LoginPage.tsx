import { LegalLinks } from '@/components/LegalLinks';
import { useState, useRef, useEffect, type FormEvent } from 'react';
import { useAuthContext } from '@/core/auth/AuthContext';
import { useAuthStore } from '@/stores/authStore';
import {
  clearSessionScopedState,
  failClosedStaleSession,
} from '@/features/auth/sessionSafety';
import { useNavigate, useLocation, Navigate } from 'react-router-dom';
// Imported from the API layer (its source) rather than the authStore
// re-export so strictly-mocked authStore test doubles cannot break this page.
import { SESSION_EXPIRED_MESSAGE } from '@/services/partnerFunctionsApi';

/**
 * Transient (network) sign-in failures must not burn lockout strikes.
 * Mirrors authStore.isTransientAuthError's code/message classification;
 * kept local so this page never depends on a store export existing.
 */
export function isTransientSignInError(err: unknown): boolean {
  const record = (err ?? {}) as { code?: unknown; message?: unknown };
  const code = String(record.code ?? '');
  if (code === 'auth/network-request-failed') return true;
  if (code.includes('unavailable') || code.includes('deadline')) return true;
  if (code.includes('network') || code.includes('offline')) return true;
  const msg = String(record.message ?? '');
  return (
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError')
  );
}
import { isSafeInAppPath } from '@/shared/platform/deepLinkRouter';
import {
  ShieldCheck,
  Lock,
  Mail,
  Eye,
  EyeOff,
  AlertCircle,
  WifiOff,
} from 'lucide-react';

// Single generic message for ALL login failures — credential mismatch,
// unknown account, and missing operator role all read identically, so the
// form is not a user-enumeration oracle. Never surface err.message here.
const GENERIC_LOGIN_ERROR =
  'Invalid email or password, or your account lacks operator access.';

const MAX_ATTEMPTS_BEFORE_LOCKOUT = 5;
const BASE_LOCKOUT_MS = 30_000;
const MAX_LOCKOUT_MS = 5 * 60_000;

/**
 * Mascot densities emitted by `scripts/compress-menu-images.mjs` (target
 * `partner-logo`) into `/images/brand/`. The login lockup renders the mark at
 * 80px, so the plain 977x1024 PNG (735KB) is kept only as the fallback.
 */
const LOGIN_LOGO_SRC = '/burgonomics-logo.png';
const LOGIN_LOGO_SRCSET = [32, 64, 96, 128]
  .map((width) => `/images/brand/burgonomics-logo-${width}.webp ${width}w`)
  .join(', ');

/** Drop the candidates and retry the original PNG once; never loop. */
function handleLoginLogoError(event: { currentTarget: HTMLImageElement }) {
  const img = event.currentTarget;
  if (!img.hasAttribute('srcset')) return;
  img.removeAttribute('srcset');
  img.removeAttribute('sizes');
  img.src = LOGIN_LOGO_SRC;
}

function lockoutMsFor(failedAttempts: number): number {
  if (failedAttempts < MAX_ATTEMPTS_BEFORE_LOCKOUT) return 0;
  const exp = failedAttempts - MAX_ATTEMPTS_BEFORE_LOCKOUT;
  return Math.min(BASE_LOCKOUT_MS * 2 ** exp, MAX_LOCKOUT_MS);
}

/**
 * In-app path to return to after sign-in, read from ProtectedRoute's
 * `state.from`. Accepts a string or a Location-like object, and only follows a
 * path that isSafeInAppPath approves: protocol-relative (`//evil.com`),
 * absolute URLs, backslash variants and dot segments are rejected. /login is
 * rejected too, so a stale redirect state can never loop the form.
 */
export function safeReturnPath(state: unknown): string | null {
  const from = (state as { from?: unknown } | null | undefined)?.from;
  const candidate =
    typeof from === 'string'
      ? from
      : from !== null && typeof from === 'object'
        ? (() => {
            const loc = from as { pathname?: unknown; search?: unknown; hash?: unknown };
            if (typeof loc.pathname !== 'string') return null;
            const search = typeof loc.search === 'string' ? loc.search : '';
            const hash = typeof loc.hash === 'string' ? loc.hash : '';
            return `${loc.pathname}${search}${hash}`;
          })()
        : null;
  if (!candidate || !isSafeInAppPath(candidate)) return null;
  if (candidate.split(/[?#]/, 1)[0] === '/login') return null;
  return candidate;
}

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);

  // Credential errors mark BOTH fields invalid and move focus to the first
  // invalid field, so a screen-reader user lands on the problem.
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const LOGIN_ERROR_ID = 'operator-login-error';

  const { signIn, loading, user, firebaseUser, signOut, error: authError } = useAuthContext();
  const offlineNotice = useAuthStore((s) => s.offlineNotice);
  const navigate = useNavigate();
  const location = useLocation();

  // Shared-terminal hygiene, once the session has RESOLVED (never on a
  // still-loading first frame — that snapshot is empty even when a live
  // session is about to restore, and wiping then destroyed its KDS bumps):
  //  - a LIVE verified session is left completely alone — no cache wipe;
  //    the guest-only redirect below sends it back inside;
  //  - a stale/unverified session (cached offline grace, or a profile with
  //    no live Firebase user) fails CLOSED to a re-login — sign out and
  //    wipe caches instead of letting cached privileged UI stand;
  //  - otherwise (the normal post-sign-out landing) still clear the
  //    previous operator's outlet selection and cached order data, which
  //    authStore.signOut does not persistently clear.
  // The form stays disabled until hygiene settles so nobody can sign in
  // over a half-wiped terminal.
  const [hygieneDone, setHygieneDone] = useState(false);
  const hygieneRanRef = useRef(false);
  useEffect(() => {
    if (loading || hygieneRanRef.current) return;
    hygieneRanRef.current = true;
    const snapshot = { user, firebaseUser, offlineNotice };
    const liveVerified = !!user && !!firebaseUser && !offlineNotice;
    void (async () => {
      if (liveVerified) {
        setHygieneDone(true);
        return;
      }
      // The security-relevant step is the fail-closed decision (sign out a
      // stale session BEFORE any new sign-in can race it). Enable the form
      // once that settles; the cache purge finishing right after is fine.
      const forced = await failClosedStaleSession(snapshot, signOut);
      setHygieneDone(true);
      if (!forced) await clearSessionScopedState();
    })();
  }, [loading, user, firebaseUser, offlineNotice, signOut]);

  const lockedRemainingSec =
    lockedUntil != null ? Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000)) : 0;
  const isLocked = lockedRemainingSec > 0;

  // Re-render once a second while locked so the countdown actually ticks; the
  // old render-time subtraction froze on "retry in 42s" until the user typed.
  const [, setLockTick] = useState(0);
  useEffect(() => {
    if (lockedUntil == null || lockedUntil <= Date.now()) return;
    const timer = setInterval(() => {
      // Stop at expiry: clearing here (and dropping lockedUntil) is what ends
      // the ticker — cleanup alone only runs on unmount/lockedUntil change,
      // so without this the interval re-rendered the page every second forever.
      if (Date.now() >= lockedUntil) {
        clearInterval(timer);
        setLockedUntil(null);
        return;
      }
      setLockTick((value) => value + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  // Error focus must land even if hygiene is still disabling the inputs:
  // record the intent and replay it the moment the form enables.
  const pendingErrorFocusRef = useRef<'email' | 'password' | null>(null);
  const focusFirstInvalid = (target: 'email' | 'password' = 'email') => {
    pendingErrorFocusRef.current = target;
    const el = target === 'email' ? emailRef.current : passwordRef.current;
    el?.focus();
    if (document.activeElement === el) pendingErrorFocusRef.current = null;
  };
  useEffect(() => {
    if (hygieneDone && pendingErrorFocusRef.current) {
      const target = pendingErrorFocusRef.current;
      pendingErrorFocusRef.current = null;
      (target === 'email' ? emailRef.current : passwordRef.current)?.focus();
    }
  }, [hygieneDone]);

  // Guest-only route: a live verified session never sits on the login form.
  // Keep this AFTER every Hook above: react-hooks/rules-of-hooks requires
  // unconditional hook order on every render.
  if (!loading && user && firebaseUser && !offlineNotice) {
    return <Navigate to={safeReturnPath(location.state) ?? '/dashboard'} replace />;
  }

  const handleEmailSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLocalError(null);

    if (isLocked) {
      setLocalError(`Too many attempts. Try again in ${lockedRemainingSec} second(s).`);
      focusFirstInvalid('email');
      return;
    }

    if (!email.trim() || !password.trim()) {
      setLocalError('Please enter both your email and password.');
      if (!email.trim()) focusFirstInvalid('email');
      else focusFirstInvalid('password');
      return;
    }

    try {
      setIsSubmitting(true);
      await signIn(email.trim(), password);
      setFailedAttempts(0);
      setLockedUntil(null);
      setIsSubmitting(false);
      // Return to the push/app-link target that bounced through /login, but
      // only when it validates as a safe in-app path; otherwise /dashboard.
      navigate(safeReturnPath(location.state) ?? '/dashboard', { replace: true });
    } catch (err) {
      // Transient network failure is NOT a credential failure: honest copy,
      // and no lockout strikes for a connection problem nobody typed wrong.
      if (isTransientSignInError(err)) {
        setLocalError('Network unavailable. Check your connection and try again.');
        setIsSubmitting(false);
        focusFirstInvalid('email');
        return;
      }
      // Deliberately generic: see GENERIC_LOGIN_ERROR.
      const nextFailed = failedAttempts + 1;
      setFailedAttempts(nextFailed);
      const lockout = lockoutMsFor(nextFailed);
      if (lockout > 0) {
        setLockedUntil(Date.now() + lockout);
        setLocalError(
          `${GENERIC_LOGIN_ERROR} Too many attempts — try again in ${Math.ceil(lockout / 1000)} second(s).`
        );
      } else {
        setLocalError(GENERIC_LOGIN_ERROR);
      }
      setIsSubmitting(false);
      focusFirstInvalid('email');
    }
  };

  return (
    <main className="min-h-screen bg-[#0A0A0A] flex items-center justify-center p-4 text-white font-sans antialiased selection:bg-[#FF6600] selection:text-white">
      <div className="w-full max-w-md space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-3">
          <img
            src={LOGIN_LOGO_SRC}
            srcSet={LOGIN_LOGO_SRCSET}
            // The lockup renders the mark at 80px; without `sizes` the browser
            // assumes 100vw and always picks the 128px candidate.
            sizes="80px"
            alt="Burgonomics mascot"
            width={88}
            height={88}
            loading="eager"
            decoding="async"
            onError={handleLoginLogoError}
            draggable={false}
            className="mx-auto h-20 w-20 object-contain"
          />
          <div>
            <h1 className="text-2xl font-black text-white tracking-wide">Burgonomics Partner</h1>
            <p className="text-xs text-zinc-400 mt-1">
              Orders, kitchen and delivery for your outlet.
            </p>
          </div>
        </div>

        {/* Session-expired banner: the API/auth layer's dead-session verdict
            must be VISIBLE here, not a silent form reset. */}
        {authError === SESSION_EXPIRED_MESSAGE && (
          <div
            role="alert"
            className="p-3 rounded-2xl bg-rose-950/60 border border-rose-800/60 text-rose-300 text-xs flex items-center justify-center gap-1.5"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>Your session expired — please sign in again.</span>
          </div>
        )}

        {/* Offline grace banner — visible, never silent trust */}
        {offlineNotice && (
          <div
            role="status"
            className="p-3 rounded-2xl bg-amber-950/60 border border-amber-800/60 text-amber-300 text-xs flex items-center justify-center gap-1.5"
          >
            <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{offlineNotice}</span>
          </div>
        )}

        {/* Secure Form Card */}
        <div className="bg-[#112415] border border-[#1E3A24] rounded-3xl p-6 shadow-2xl space-y-5">
          <div className="flex items-center justify-between border-b border-[#1E3A24] pb-3">
            <div className="flex items-center space-x-2 text-xs font-bold text-[#4ADE80]">
              <ShieldCheck className="w-4 h-4 text-[#4ADE80]" />
              <span>Staff sign in</span>
            </div>
            <span className="text-[10px] font-mono text-zinc-400 uppercase tracking-wider bg-[#0A0A0A] px-2 py-0.5 rounded-md border border-[#1E3A24]">
              Staff access
            </span>
          </div>

          {/* noValidate: handler owns validation so its empty-field alert +
              focus-to-first-invalid-field a11y path actually runs; native
              required/type=email bubbles would pre-empt submit entirely. */}
          <form onSubmit={handleEmailSubmit} noValidate className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <label htmlFor="operator-email" className="block text-zinc-300 font-semibold text-xs">Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-zinc-500 absolute left-3.5 top-3" />
                <input
                  id="operator-email"
                  ref={emailRef}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={!hygieneDone}
                  className="min-h-11 w-full pl-10 pr-3.5 py-2.5 bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-base sm:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80] focus:ring-1 focus:ring-[#4ADE80] transition-all disabled:opacity-60"
                  placeholder="operator@burgonomics.com"
                  required
                  autoComplete="username"
                  aria-invalid={localError ? true : undefined}
                  aria-describedby={localError ? LOGIN_ERROR_ID : undefined}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="operator-password" className="block text-zinc-300 font-semibold text-xs">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-zinc-500 absolute left-3.5 top-3" />
                <input
                  id="operator-password"
                  ref={passwordRef}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={!hygieneDone}
                  className="min-h-11 w-full pl-10 pr-12 py-2.5 bg-[#0A0A0A] border border-[#1E3A24] rounded-xl text-base sm:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#4ADE80] focus:ring-1 focus:ring-[#4ADE80] transition-all disabled:opacity-60"
                  placeholder="••••••••••••"
                  required
                  autoComplete="current-password"
                  aria-invalid={localError ? true : undefined}
                  aria-describedby={localError ? LOGIN_ERROR_ID : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 min-h-11 min-w-11 inline-flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {localError && (
              <div id={LOGIN_ERROR_ID} role="alert" className="p-3 rounded-xl bg-rose-950/60 border border-rose-800/60 text-rose-300 text-xs flex items-start space-x-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{localError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!hygieneDone || loading || isSubmitting || isLocked}
              className="w-full py-3 bg-[#0E4825] hover:bg-[#155e32] text-white rounded-xl font-bold transition-all shadow-lg hover:shadow-[#4ADE80]/10 flex items-center justify-center space-x-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer border border-[#4ADE80]/30"
            >
              {loading || isSubmitting ? (
                <span>Signing in...</span>
              ) : isLocked ? (
                <span>Locked — retry in {lockedRemainingSec}s</span>
              ) : (
                <span>Sign in</span>
              )}
            </button>
          </form>
          <LegalLinks />
        </div>
      </div>
    </main>
  );
}

export default LoginPage;
