import { Capacitor } from '@capacitor/core';

/**
 * Deep-link navigation for the partner app.
 *
 * Native builds mount `HashRouter` (App.tsx) because `BrowserRouter` cannot
 * resolve deep paths on a `file://` document — so assigning
 * `window.location.href = '/orders/x'` on device navigated the WebView to a
 * literal `file:///orders/x` document that does not exist, and the in-app
 * router never saw the route. Web keeps `BrowserRouter` and must NOT be given
 * a hash path.
 *
 * Returns the assignment target for the current platform:
 *   native  → `#/orders/x` (HashRouter)
 *   web     → `/orders/x`  (BrowserRouter)
 */
/**
 * True only for a same-origin in-app path starting with exactly one `/`.
 * Rejects protocol-relative (`//evil.com`, `///evil`), backslash variants
 * (`/\evil`, any `\` — browsers treat `\` as `/` for http(s)), whitespace/
 * controls, `//` anywhere in the pathname, and dot segments in raw or
 * (repeatedly) percent-encoded form (`/./`, `/../`, `/%2e%2e/`, `/%2f…`
 * decoding to a separator). Query/fragment are not path segments.
 */
export function isSafeInAppPath(path: unknown): boolean {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (/[\s\u0000-\u001F\u007F\\]/.test(path)) return false;
  if (!path.startsWith('/')) return false;
  if (path.length > 1 && path[1] === '/') return false;
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  if (!pathname.startsWith('/') || pathname.includes('//')) return false;
  for (const segment of pathname.split('/')) {
    if (segment.length === 0) continue;
    let decoded = segment;
    try {
      for (let i = 0; i < 3; i += 1) {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      }
    } catch {
      return false;
    }
    if (decoded === '.' || decoded === '..') return false;
    if (decoded.includes('/') || decoded.includes('\\')) return false;
  }
  return true;
}

export function inAppRouteHref(path: string, native?: boolean): string {
  const isNative = native ?? Capacitor.isNativePlatform();
  const fallback = isNative ? '#/' : '/';
  if (typeof path !== 'string' || path.length === 0) return fallback;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!isSafeInAppPath(normalized)) return fallback;
  return isNative ? `#${normalized}` : normalized;
}

/**
 * Navigates the SPA to an in-app route on either router flavour. No full
 * reload: assigning hash/path lets react-router react in place.
 */
export function navigateInApp(path: string): void {
  if (typeof window === 'undefined') return;
  if (typeof path !== 'string' || path.length === 0) return;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  // Defense in depth: never assign a protocol-relative/backslash/dot-segment
  // path to location.href — `//evil.com` would leave the origin on web.
  if (!isSafeInAppPath(normalized)) return;
  const target = inAppRouteHref(normalized);
  if (target.startsWith('#')) {
    window.location.hash = target;
  } else {
    window.location.href = target;
  }
}

/**
 * Picks the outlet a push deep-link should open, clamped to the session's
 * RBAC scope. The UI selection is user-writable (localStorage), so a
 * `branchId` carried in a push payload must never widen access — it is only
 * honoured when `resolveScopedBranchIds` already allows it. Returns null when
 * nothing safe can be selected (caller navigates without changing outlet).
 */
export function clampPushBranchSelection(
  payloadBranchId: string | null | undefined,
  scopedBranchIds: string[]
): string | null {
  if (!payloadBranchId) return null;
  return scopedBranchIds.includes(payloadBranchId) ? payloadBranchId : null;
}
