/**
 * D10 (session 20261129, partner-native verification, Medium): the KDS tablet
 * must not fall asleep mid-service.
 *
 * Nothing held the screen awake anywhere in the partner app, so a kitchen
 * tablet left on the KDS followed the device sleep policy: the screen went
 * dark, the page was frozen and the new-order chime stopped arriving until
 * someone touched it.
 *
 * This uses the Screen Wake Lock API (`navigator.wakeLock`), which the Chromium
 * WebView on Android and Safari 16.4+ on iPadOS both implement. It is scoped to
 * the KDS screen (the hook is mounted by `KDSPage` only), re-acquires when the
 * tab becomes visible again - the lock is dropped whenever the page is hidden -
 * and degrades to a no-op where the API is absent, so nothing breaks on an
 * older WebView.
 */
import { useEffect } from "react";

export interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
}

export interface WakeLockLike {
  request: (type: "screen") => Promise<WakeLockSentinelLike>;
}

export interface KeepAwakeEnv {
  document?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  navigator?: { wakeLock?: WakeLockLike };
}

/**
 * Acquires a screen wake lock and returns the disposer that releases it.
 * Exported as a plain function so the lifecycle is testable without React.
 */
export function installKeepAwake(env: KeepAwakeEnv = {}): () => void {
  const doc =
    env.document ?? (typeof document !== "undefined" ? (document as KeepAwakeEnv["document"]) : undefined);
  const nav =
    env.navigator ?? (typeof navigator !== "undefined" ? (navigator as KeepAwakeEnv["navigator"]) : undefined);
  const api = nav?.wakeLock;
  if (!doc || !api || typeof api.request !== "function") return () => {};

  let sentinel: WakeLockSentinelLike | null = null;
  let disposed = false;

  const acquire = () => {
    api
      .request("screen")
      .then((lock) => {
        if (disposed) {
          void lock.release().catch(() => {});
          return;
        }
        sentinel = lock;
      })
      // A refused request (low battery mode, unsupported context) must never
      // break the kitchen screen; it just sleeps as it did before.
      .catch(() => {});
  };

  const onVisibility = () => {
    if (doc.visibilityState === "visible") acquire();
  };

  acquire();
  doc.addEventListener("visibilitychange", onVisibility);

  return () => {
    disposed = true;
    doc.removeEventListener("visibilitychange", onVisibility);
    const lock = sentinel;
    sentinel = null;
    if (lock && !lock.released) void lock.release().catch(() => {});
  };
}

/** Keeps the screen awake while `enabled` (default true). Mount on the KDS only. */
export function useKeepAwake(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    return installKeepAwake();
  }, [enabled]);
}
