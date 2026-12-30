import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';

/**
 * Verified-app-link routing for the Partner console.
 *
 * The router accepts verified https hosts (Android `autoVerify` filter in
 * `AndroidManifest.xml`, iOS `applinks:` in `App.entitlements`, paths
 * `/orders/*` and `/tickets/*` in `generate-aasa.mjs`) but nothing ever
 * listened for the link: a verified tap opened the console at whatever route
 * it was already on. This module closes that gap.
 *
 * Design (no full page reload — HashRouter on native cannot resolve a deep
 * `file://` document, see `deepLinkRouter.ts`):
 *   1. `parseAppLinkToInAppPath` — pure, deny-by-default URL → route parser.
 *   2. A tiny singleton holds the pending path and dispatches
 *      {@link APP_LINK_NAVIGATE_EVENT} on `window`.
 *   3. `<DeepLinkRouter />` (mounted inside `<Router>` in App.tsx) consumes the
 *      pending path with react-router's `useNavigate`.
 *   4. `initAppLinkRouting` registers `App.addListener('appUrlOpen')` ONCE
 *      during platform bootstrap and drains `App.getLaunchUrl()` for the cold-
 *      start case (a launch link never fires `appUrlOpen` for itself).
 *
 * Security: the URL is attacker-controllable. Only `https:` + an exact
 * allowlisted host + `/orders/<id>` or `/tickets/<id>` navigates; the id is
 * charset/length gated and the in-app path is CONSTRUCTED, never the raw URL.
 */

/**
 * Trusted https hosts for in-app app-link navigation — exact match only,
 * never suffix. Netlify is retired (ledger P-85), so its old host is NOT
 * trusted here even if an older native binary still declares it.
 */
export const APP_LINK_HOSTS: readonly string[] = Object.freeze([
  'burgonomics.com',
  'partner.burgonomics.com',
]);

/** Claimed path sections — mirrors the AASA `paths` and the in-app routes. */
const APP_LINK_SECTIONS = ['orders', 'tickets'] as const;

/**
 * Order/ticket id charset: word chars + dashes, 1–128 chars. Slashes, dots,
 * schemes and whitespace are rejected — a path is built from this, never the
 * raw URL text.
 */
const APP_LINK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Window event fired whenever a valid app link resolves to an in-app path. */
export const APP_LINK_NAVIGATE_EVENT = 'burg:app-link-navigate';

/**
 * Parses a candidate app-link URL into an in-app route (`/orders/<id>` or
 * `/tickets/<id>`), or null when nothing safe can be derived. Deny by
 * default: wrong scheme/host/path, unknown section, missing or unsafe id,
 * unparseable input and non-string input all return null. Trailing slashes
 * and query/fragment parts are tolerated (ignored, never navigated to).
 */
export function parseAppLinkToInAppPath(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!APP_LINK_HOSTS.includes(url.hostname.toLowerCase())) return null;
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length !== 2) return null;
  const [section, rawId] = segments as [string, string];
  if (section !== APP_LINK_SECTIONS[0] && section !== APP_LINK_SECTIONS[1]) return null;
  let id: string;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!APP_LINK_ID_PATTERN.test(id)) return null;
  return `/${section}/${id}`;
}

/** Pending in-app path waiting for the router (warm link or cold start). */
let pendingAppLinkPath: string | null = null;

/** Test seam: read without consuming. */
export function getPendingAppLinkPath(): string | null {
  return pendingAppLinkPath;
}

/** Takes the pending path exactly once (StrictMode double-mount safe). */
export function consumePendingAppLinkPath(): string | null {
  const path = pendingAppLinkPath;
  pendingAppLinkPath = null;
  return path;
}

function dispatchAppLinkNavigate(path: string): void {
  pendingAppLinkPath = path;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent<string>(APP_LINK_NAVIGATE_EVENT, { detail: path }));
  }
}

/**
 * Warm-start (and late cold-start) entry point: parse a URL the OS delivered,
 * store the route and notify `<DeepLinkRouter />`. Returns the in-app path,
 * or null when the URL is not a claimed app link (navigates nowhere).
 */
export function handleAppLinkUrl(rawUrl: unknown): string | null {
  const path = parseAppLinkToInAppPath(rawUrl);
  if (!path) return null;
  dispatchAppLinkNavigate(path);
  return path;
}

/** Minimal `@capacitor/app` surface this module needs (injectable for tests). */
export interface AppLinkPluginLike {
  addListener: (
    event: 'appUrlOpen',
    listener: (event: { url: string }) => void | Promise<void>,
  ) => Promise<unknown> | unknown;
  getLaunchUrl?: () => Promise<{ url?: string } | null | undefined> | { url?: string } | null | undefined;
}

/** Once-guard: bootstrap (and HMR re-runs) must never double-register. */
let appLinkInitDone = false;

/** Test-only reset for the once-guard and the pending path. */
export function __resetAppLinkRoutingForTests(): void {
  appLinkInitDone = false;
  pendingAppLinkPath = null;
}

/**
 * Registers the `appUrlOpen` listener once and drains the cold-start launch
 * URL. No-ops on web (the browser loads the https URL directly and
 * BrowserRouter resolves it) unless a plugin is explicitly injected (tests).
 * Never throws — a missing/unsynced plugin leaves the OS default handling.
 */
export async function initAppLinkRouting(options?: { app?: AppLinkPluginLike }): Promise<void> {
  if (appLinkInitDone) return;
  appLinkInitDone = true;
  if (!options?.app && !Capacitor.isNativePlatform()) return;
  try {
    const app: AppLinkPluginLike | undefined =
      options?.app ?? (await import('@capacitor/app')).App as AppLinkPluginLike | undefined;
    if (!app) return;
    try {
      await app.addListener('appUrlOpen', (event) => {
        handleAppLinkUrl(event?.url);
      });
    } catch {
      // App plugin not synced: the OS default link handling stays in place.
    }
    // Cold start: the app was launched FROM a link, so no `appUrlOpen` fires
    // for the launch URL itself — resolve it here; `<DeepLinkRouter />` (or
    // the event it just dispatched) delivers it without a reload.
    try {
      const launch = await app.getLaunchUrl?.();
      const launchUrl =
        typeof launch === 'object' && launch !== null
          ? (launch as { url?: unknown }).url
          : null;
      if (typeof launchUrl === 'string' && launchUrl) handleAppLinkUrl(launchUrl);
    } catch {
      // No launch URL — a normal foreground start.
    }
  } catch {
    // `@capacitor/app` missing on this shell — nothing to listen on.
  }
}

/**
 * Consumes verified app links inside the router — no full page reload.
 *
 * Mounted once inside `<Router>` (App.tsx). On mount it drains any pending
 * path (cold start via `App.getLaunchUrl()`, or a warm link that arrived
 * before this mounted); afterwards it listens for
 * {@link APP_LINK_NAVIGATE_EVENT} and navigates with react-router's
 * `useNavigate`, so HashRouter (native) and BrowserRouter (web) both react in
 * place. Invalid links never produce a pending path, so this navigates
 * nowhere for them. Renders nothing.
 */
export function DeepLinkRouter(): null {
  const navigate = useNavigate();
  useEffect(() => {
    const pending = consumePendingAppLinkPath();
    if (pending) navigate(pending);
    const onAppLink = (): void => {
      const path = consumePendingAppLinkPath();
      if (path) navigate(path);
    };
    window.addEventListener(APP_LINK_NAVIGATE_EVENT, onAppLink);
    return () => window.removeEventListener(APP_LINK_NAVIGATE_EVENT, onAppLink);
  }, [navigate]);
  return null;
}
