import { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { WifiOff, ShieldAlert } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';

/**
 * Connectivity only — one boolean from the browser. Deliberately does NOT
 * queue, retry or sync anything: data staleness is a display problem here,
 * and existing per-screen behaviour (KDS outbox, mutations) is untouched.
 */
export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    // Non-browser test/render environments (node) have no window/document;
    // hooks are often exercised there directly. Treat connectivity as online
    // and skip listener wiring instead of throwing during render.
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return undefined;
    // Local liveness guard: a callback captured before unmount must not write
    // state afterwards.
    let alive = true;
    const readNow = () => {
      if (!alive) return;
      setIsOnline(navigator.onLine);
    };
    const goOnline = () => {
      if (alive) setIsOnline(true);
    };
    const goOffline = () => {
      if (alive) setIsOnline(false);
    };

    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    // A hint is not proof: focus and visibility re-read the CURRENT value,
    // which may be either true or false. Never assume recovering == online.
    window.addEventListener('focus', readNow);
    const doc = typeof document !== 'undefined' ? document : null;
    const onVisibility = () => {
      if (doc?.visibilityState === 'visible') readNow();
    };
    doc?.addEventListener('visibilitychange', onVisibility);

    // The event pair is not exhaustive (e.g. resume from sleep); re-read once.
    setIsOnline(navigator.onLine);
    return () => {
      alive = false;
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('focus', readNow);
      doc?.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return isOnline;
}

interface OfflineBannerProps {
  isOnline: boolean;
}

/**
 * Global "you are offline, what you see may be stale" banner (A11Y-21).
 * Orders, Menu and the admin portal all keep rendering their last data when
 * the network drops; without this they look live.
 */
export function OfflineBanner({ isOnline }: OfflineBannerProps) {
  if (isOnline) return null;

  return (
    <div
      role="alert"
      data-testid="partner-offline-banner"
      className="bg-amber-600 text-black px-4 py-2 flex items-center justify-center gap-2 text-xs font-black uppercase tracking-wider shadow-md z-50"
    >
      <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>
        You are offline — orders, stock and admin data on screen may be stale.
        Reconnect before acting on them.
      </span>
    </div>
  );
}

/**
 * Router-aware wrapper for the authenticated shell. KDS and the login page
 * already render their own, more specific offline notices, so they are not
 * doubled up here.
 *
 * The offline-GRACE notice is separate: a session restored from the on-device
 * cache keeps the LAST VERIFIED role, and a server-side role change or
 * suspension made since then is not reflected until the profile is re-resolved.
 * Without this banner the operator saw a stale role with no in-app warning.
 */
export function GlobalOfflineBanner() {
  const isOnline = useOnlineStatus();
  const { pathname } = useLocation();
  const offlineNotice = useAuthStore((state) => state.offlineNotice);
  if (pathname === '/login') return null;
  return (
    <>
      {pathname !== '/kds' && <OfflineBanner isOnline={isOnline} />}
      {offlineNotice && (
        <div
          role="status"
          data-testid="partner-cached-session-banner"
          className="bg-sky-700 text-white px-4 py-2 flex items-center justify-center gap-2 text-xs font-semibold shadow-md z-50"
        >
          <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{offlineNotice}</span>
        </div>
      )}
    </>
  );
}

export default OfflineBanner;
