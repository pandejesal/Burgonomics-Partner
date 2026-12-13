/**
 * Native Push Notifications Manager for Burgonomics Partner POS.
 *
 * Connects @capacitor/push-notifications with device token syncing to Firestore,
 * notification channel creation with custom sound (new_order.wav),
 * and foreground chime + toast alerts for incoming kitchen orders.
 */
import { Capacitor } from '@capacitor/core';
import { toast } from 'sonner';
import { logger } from '@/core/logging/logger';
import { secureStorage, SECURE_KEYS } from '@/core/storage/secureStorage';
import { isSafeDeepLink } from '@/utils/urlSafety';
import {
  clampPushBranchSelection,
  isSafeInAppPath,
  navigateInApp,
} from '@/shared/platform/deepLinkRouter';
import type { User } from '@/types';

let listenersAttached = false;
// In-flight attach, so concurrent init calls share one attempt instead of
// racing to attach twice while the guard is still false (see attachListenersOnce).
let listenersAttachPromise: Promise<void> | null = null;
let currentToken: string | null = null;
// Topics this device holds server-side (for unsubscribing stale branches on
// account/branch switch — otherwise old outlets keep paging this terminal).
// The in-memory list alone is lost on restart, so the accepted topics are
// also persisted per device token (below) and reloaded before reconciling.
let subscribedTopics: string[] = [];
// Token `subscribedTopics` belongs to load for this session; null = not loaded.
let subscribedTopicsToken: string | null = null;
// secureStorage key for the persisted { token, topics } record. Topics are
// not credentials, but they are keyed to the device token's identity, so they
// share its storage seam rather than plaintext localStorage.
const SUBSCRIBED_TOPICS_KEY = 'push.subscribedTopics';
// Tokens already registered server-side in this session. The register endpoint
// is idempotent, but skipping repeats keeps login-time traffic to one POST per
// token and makes "second login is a no-op" directly observable.
let lastRegisteredToken: string | null = null;

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

// Fallback only if a test double omits the real validator; production always
// uses isSafeInAppPath from deepLinkRouter (exactly one leading `/`, no
// `/\`, no dot segments raw or encoded).
const derivedPathIsSafe = (path: string): boolean =>
  typeof isSafeInAppPath === 'function'
    ? isSafeInAppPath(path)
    : path === '/' || /^\/[^\/\\]/.test(path);

/** Push order/ticket ids: word chars + dashes only (matches notificationTarget/appLinkRouter). */
const PUSH_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function safePushId(value: unknown): string | undefined {
  return typeof value === 'string' && PUSH_ID_PATTERN.test(value) ? value : undefined;
}

/**
 * Silent data-only badge pushes (`type: 'badge_clear'`): they exist solely to
 * reset the OS app-icon badge. Rendering them (chime + toast/inbox row) told
 * staff there was a new alert when the point was to clear one — drop them at
 * every push entry point.
 */
function isBadgeClearPush(data: Record<string, unknown>): boolean {
  return data.type === 'badge_clear';
}

/**
 * Navigates to a push/deep-link target without clearing the hash.
 *
 * Native shells mount HashRouter, so a raw path assignment
 * (`location.href = '/orders/x'` / `history.pushState`) drops the `#` and
 * lands on `/` (or a non-existent `file:///orders/x` document). On native we
 * therefore assign `window.location.hash` directly (`#/orders/x`); web keeps
 * `navigateInApp`'s BrowserRouter path. The `navigateInApp` call is retained
 * on native as well so its safety validation/flavour stays the single
 * authority — it resolves to the same hash target there.
 */
function navigatePushPath(path: string): void {
  if (!derivedPathIsSafe(path)) return;
  const target = path.startsWith('/') ? path : `/${path}`;
  if (isNativePlatform() && typeof window !== 'undefined') {
    window.location.hash = target;
  }
  navigateInApp(target);
}

/**
 * Cold-start drain, mirroring `appLinkRouter.initAppLinkRouting`: an app
 * launched FROM a link (or a push carrying a deepLink) never fires a warm
 * action/link event for itself, so resolve `App.getLaunchUrl()` once after
 * the listeners attach. The URL is attacker-controllable — only paths
 * `toInAppPath` can safely derive (allowlisted hosts / `burgonomics://`)
 * navigate, via the hash-safe `navigatePushPath`. Never throws.
 */
async function drainLaunchUrl(): Promise<void> {
  try {
    const appModule: any = await import('@capacitor/app').catch(() => null);
    const AppPlugin = appModule?.App;
    if (!AppPlugin || typeof AppPlugin.getLaunchUrl !== 'function') return;
    const launch: unknown = await AppPlugin.getLaunchUrl();
    const url =
      typeof launch === 'object' && launch !== null
        ? (launch as { url?: unknown }).url
        : null;
    if (typeof url !== 'string' || !url) return;
    const path = toInAppPath(url);
    if (path) navigatePushPath(path);
  } catch {
    // No launch URL — a normal foreground start.
  }
}

/**
 * Loop 11: map an allowlisted deep link to an in-app path.
 * burgonomics://menu/offers → /menu/offers; owned https → its path.
 * Returns null when nothing safe can be derived (caller skips). Derived
 * paths must start with exactly one `/` — `//evil%2ecom` from an allowlisted
 * host must never reach `window.location.href` as protocol-relative.
 */
export function toInAppPath(link: string): string | null {
  if (typeof link !== 'string') return null;
  const trimmed = link.trim();
  const appMatch = /^burgonomics:\/\/([^?#]+)((?:[?#].*)?)$/.exec(trimmed);
  if (appMatch) {
    const candidate = `/${appMatch[1]}${appMatch[2] || ''}`;
    return derivedPathIsSafe(candidate) ? candidate : null;
  }
  try {
    const u = new URL(trimmed);
    if (/^(burgonomics\.com|partner\.burgonomics\.com|burgonomics\.netlify\.app)$/.test(u.hostname)) {
      // URL parsing resolves dot segments (`/%2e%2e/x` → `/x`), so also
      // validate the raw path text — deny-by-default on any dot-segment form.
      const rawPath = /^https:\/\/[^/?#]+([^?#]*)/i.exec(trimmed)?.[1] ?? u.pathname;
      if (rawPath && !derivedPathIsSafe(rawPath)) return null;
      const candidate = `${u.pathname}${u.search}${u.hash}` || '/';
      return derivedPathIsSafe(candidate) ? candidate : null;
    }
  } catch {
    return null;
  }
  return null;
}

// Loop 22/120: the device token is device-identity material — on native shells
// it now lives in secureStorage (Keychain/Keystore) instead of plaintext
// localStorage. Legacy plaintext values under the old key are lifted once.
const LEGACY_TOKEN_KEY = 'burg_partner_device_token';

async function readPersistedToken(): Promise<string | null> {
  const fromSecure = await secureStorage.get(SECURE_KEYS.DEVICE_TOKEN);
  if (fromSecure !== null) return fromSecure;
  if (typeof window !== 'undefined' && window.localStorage) {
    const legacy = window.localStorage.getItem(LEGACY_TOKEN_KEY);
    if (legacy !== null) {
      await secureStorage.set(SECURE_KEYS.DEVICE_TOKEN, legacy);
      window.localStorage.removeItem(LEGACY_TOKEN_KEY);
    }
    return legacy;
  }
  return null;
}

async function writePersistedToken(token: string | null): Promise<void> {
  if (token) {
    await secureStorage.set(SECURE_KEYS.DEVICE_TOKEN, token);
  } else {
    await secureStorage.remove(SECURE_KEYS.DEVICE_TOKEN);
  }
}

/**
 * Loads the topics persisted for `token` (restart/switch reconcile needs the
 * previous session's list, which the in-memory copy cannot survive). A record
 * written for a different token is ignored — those topics belong to that
 * token server-side, never to this one.
 */
async function loadSubscribedTopicsForToken(token: string): Promise<void> {
  if (subscribedTopicsToken === token) return;
  let persisted: string[] = [];
  try {
    const raw = await secureStorage.get(SUBSCRIBED_TOPICS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        (parsed as { token?: unknown }).token === token &&
        Array.isArray((parsed as { topics?: unknown }).topics)
      ) {
        persisted = (parsed as { topics: unknown[] }).topics.filter(
          (topic): topic is string => typeof topic === 'string' && topic.length > 0
        );
      }
    }
  } catch {
    persisted = [];
  }
  subscribedTopics = [...new Set(persisted)];
  subscribedTopicsToken = token;
}

/** Persists the current accepted list for `token`; an empty list removes the record. Never throws. */
async function persistSubscribedTopics(token: string, topics: readonly string[]): Promise<void> {
  subscribedTopics = [...new Set(topics)];
  subscribedTopicsToken = token;
  try {
    if (subscribedTopics.length === 0) {
      await secureStorage.remove(SUBSCRIBED_TOPICS_KEY);
    } else {
      await secureStorage.set(
        SUBSCRIBED_TOPICS_KEY,
        JSON.stringify({ token, topics: subscribedTopics })
      );
    }
  } catch (err) {
    console.warn('[Push] Failed to persist subscribed topics:', err);
  }
}

async function clearPersistedSubscribedTopics(): Promise<void> {
  try {
    await secureStorage.remove(SUBSCRIBED_TOPICS_KEY);
  } catch (err) {
    console.warn('[Push] Failed to clear persisted subscribed topics:', err);
  }
}

export async function getCachedToken(): Promise<string | null> {
  if (currentToken) return currentToken;
  currentToken = await readPersistedToken();
  return currentToken;
}

async function setCachedToken(token: string | null): Promise<void> {
  currentToken = token;
  await writePersistedToken(token);
}

/**
 * Topics a chunk call actually applied. The endpoints return HTTP 200 with
 * `{ success: false, failures: n, subscribed|unsubscribed: <whole chunk> }`
 * on partial FCM failure — trusting that echoed list marked failed topics
 * applied, so they were persisted/dropped locally and NEVER retried. A
 * false `success` therefore accepts nothing from the chunk; the next
 * reconcile re-issues the (idempotent) chunk. Absent `success` (older
 * doubles) falls back to the echoed list intersected with the chunk.
 */
function acceptedChunkTopics(
  res: { success?: unknown; subscribed?: unknown; unsubscribed?: unknown } | null | undefined,
  field: 'subscribed' | 'unsubscribed',
  chunk: readonly string[],
): string[] {
  if (res?.success === false) return [];
  const applied: readonly unknown[] = Array.isArray(res?.[field]) ? (res[field] as unknown[]) : chunk;
  return applied.filter(
    (topic): topic is string => typeof topic === 'string' && chunk.includes(topic),
  );
}

/**
 * Unsubscribes every topic this device token holds server-side and clears
 * the persisted list. Used on logout (before the token is unregistered /
 * forgotten) so the previous outlet stops paging this terminal. Topics are
 * dropped from the persisted list only as their unsubscribe chunk succeeds,
 * so a failure leaves the remainder retryable on the next reconcile.
 */
export async function unsubscribeAllTopics(): Promise<void> {
  const token = await getCachedToken();
  if (!token) {
    subscribedTopics = [];
    subscribedTopicsToken = null;
    await clearPersistedSubscribedTopics();
    return;
  }
  await loadSubscribedTopicsForToken(token);
  if (subscribedTopics.length === 0) return;
  const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
  const TOPIC_CHUNK = 12;
  const topics = [...subscribedTopics];
  for (let i = 0; i < topics.length; i += TOPIC_CHUNK) {
    const chunk = topics.slice(i, i + TOPIC_CHUNK);
    const res = await partnerFunctionsApi.unsubscribeFromTopics(token, chunk);
    const dropped = acceptedChunkTopics(res, 'unsubscribed', chunk);
    if (dropped.length > 0) {
      await persistSubscribedTopics(
        token,
        subscribedTopics.filter((topic) => !dropped.includes(topic))
      );
    }
  }
}

// Loop 46/120: forget the device token on logout so a later user on shared
// hardware never reuses (or inherits pushes for) the previous token. Topics
// are unsubscribed first (best-effort); on failure the persisted list and
// token are kept so the unsubscribe can be retried (see below).
export async function clearCachedToken(): Promise<void> {
  lastRegisteredToken = null;
  let unsubscribeFailed = false;
  try {
    await unsubscribeAllTopics();
  } catch (err) {
    console.warn('[Push] Topic unsubscribe on token clear failed:', err);
    unsubscribeFailed = true;
  }
  // Keep the persisted record (and the token that keys it) on failure: a
  // thrown or soft-failed unsubscribe leaves topics server-side, and this
  // record is the only retry state. Wiping it here lost those topics
  // forever. The next clear/reconcile retries the (idempotent) unsubscribe.
  // Success here means every chunk was accepted, so the list is empty.
  if (unsubscribeFailed || subscribedTopics.length > 0) return;
  subscribedTopicsToken = null;
  await clearPersistedSubscribedTopics();
  await setCachedToken(null);
}

/**
 * Last-resort acoustic signal when the bundled foreground chime asset fails
 * (missing in a native WebView build): the synthesized KDS chime needs no
 * asset, plus a haptic buzz where the platform offers one. Best-effort —
 * never throws into the notification path.
 */
async function playForegroundFallbackChime(cause: unknown): Promise<void> {
  logger.warn('[Push] Foreground chime failed, using KDS fallback', cause);
  try {
    const { playKDSChime } = await import('@/utils/kdsAudio');
    playKDSChime();
  } catch {
    // Fallback chime is best-effort; the toast below still fires.
  }
  try {
    const { Haptics, NotificationType } = await import('@capacitor/haptics');
    await Haptics.notification({ type: NotificationType.Success });
  } catch {
    try {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate([30, 80, 30]);
      }
    } catch {
      // Vibration is best-effort on web builds without the Haptics plugin.
    }
  }
}

/**
 * Initializes notification channels and listeners. Listeners attach ONCE, but
 * topic subscription re-runs on every user/branch change: the old single
 * `isInitialized` guard made post-login calls no-ops, so branch/role
 * switches never re-subscribed (and stale topics were never released).
 */
export async function initPushNotifications(user?: User | null): Promise<void> {
  if (!isNativePlatform()) return;
  const freshUser = await currentStoreUser(user);
  await attachListenersOnce();
  await subscribeUserTopics(freshUser);
  // A token that arrived while logged out was cached locally but never sent
  // to the server (registration only ran inside the listener, gated on a
  // user). Reconcile it here on every authenticated init/login so server-side
  // direct staff dispatches resolve this terminal. Idempotent per token.
  if (freshUser) {
    const cached = await getCachedToken();
    if (cached) await registerTokenWithServer(cached);
  }
  // First-run prompt: previously nothing ever asked, so fresh installs that
  // never granted permission got no token despite tapping notification UIs.
  try {
    await requestPushPermissions();
  } catch {
    // Permission flow is best-effort; denial just means no pushes.
  }
}

async function currentStoreUser(fallback?: User | null): Promise<User | null> {
  try {
    const { useAuthStore } = await import('@/stores/authStore');
    return useAuthStore.getState().user || fallback || null;
  } catch {
    return fallback || null;
  }
}

/**
 * Opens an order/ticket push target.
 *
 * Two bugs fixed here:
 * 1. ROUTER FLAVOUR — native shells mount HashRouter (App.tsx), so
 *    `window.location.href = '/orders/x'` navigated the WebView to a literal
 *    `file:///orders/x` document that does not exist and the in-app router
 *    never saw the route. navigateInApp() picks `#/orders/x` on native and
 *    `/orders/x` on web.
 * 2. OUTLET — the deep link never selected an outlet, so the order screen
 *    opened scoped to whatever outlet happened to be persisted. The payload's
 *    branchId is now applied first, CLAMPED to the session's RBAC scope
 *    (a push payload is attacker-controllable input and must never widen
 *    what this operator may read).
 */
async function openPushTarget(path: string, branchId: unknown): Promise<void> {
  if (!derivedPathIsSafe(path)) return;
  if (typeof branchId === 'string' && branchId) {
    try {
      const [{ useAppStore }, { useAuthStore }, { resolveScopedBranchIds, isGlobalRole }] =
        await Promise.all([
          import('@/stores/appStore'),
          import('@/stores/authStore'),
          import('@/utils/branchScope'),
        ]);
      const user = useAuthStore.getState().user;
      // Global roles resolve to [] (brand-wide) from resolveScopedBranchIds;
      // translate to clamp's unrestricted `null` or their payload branch is
      // always rejected. Scoped roles keep the fail-closed list clamp.
      const allowed = clampPushBranchSelection(
        branchId,
        isGlobalRole(user?.role) ? null : resolveScopedBranchIds(user, null)
      );
      if (allowed) useAppStore.getState().setSelectedBranchId(allowed);
    } catch {
      // A store failure must never block navigation — the route still opens
      // against the currently selected outlet.
    }
  }
  navigatePushPath(path);
}

/** Desired topics for a user (branch + escalation fan-out per role). */
function desiredTopicsFor(user: User | null): string[] {
  if (!user) return [];
  const topics = (user.branchIds || []).flatMap((b) => [
    `branch_${b}_orders`,
    `branch_${b}_tickets`,
  ]);
  if (user.role === 'regional_manager' || user.role === 'support') {
    topics.push('regional_managers');
  }
  if (user.role === 'brand_owner' || user.role === 'developer') {
    topics.push('superadmins');
  }
  // Type-level only: UserRole has no 'customer' (server roles only), so the
  // string-widened comparison preserves the runtime guard exactly as-is.
  if ((user.role as string) !== 'customer') topics.push('tickets_escalated');
  return [...new Set(topics)];
}

/**
 * Registers a device token server-side (device_tokens is server-owned;
 * firestore.rules denies direct client writes). Skips tokens already
 * registered this session; failures stay unmarked so the next login retries.
 */
async function registerTokenWithServer(token: string): Promise<void> {
  if (!token || lastRegisteredToken === token) return;
  try {
    const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
    await partnerFunctionsApi.registerDeviceToken(token, Capacitor.getPlatform());
    lastRegisteredToken = token;
  } catch (dbErr) {
    console.warn('[Push] Failed to register token via server:', dbErr);
  }
}

/** Test-only reset for the module's once-guards and cached session state. */
export function __resetPushNotificationStateForTests(): void {
  listenersAttached = false;
  listenersAttachPromise = null;
  currentToken = null;
  subscribedTopics = [];
  subscribedTopicsToken = null;
  lastRegisteredToken = null;
}

/**
 * Reconciles device topic subscriptions with the current user: subscribes
 * missing topics, unsubscribes stale ones (old branches after a switch —
 * otherwise the previous outlet keeps paging this terminal).
 */
async function subscribeUserTopics(user: User | null): Promise<void> {
  const token = await getCachedToken();
  if (!token) return;
  // Reload the previous session's accepted topics first — after a restart
  // (or an account switch in a fresh session) the in-memory list is empty
  // and stale topics would otherwise never be dropped.
  await loadSubscribedTopicsForToken(token);
  const wanted = desiredTopicsFor(user);
  const toAdd = wanted.filter((t) => !subscribedTopics.includes(t));
  const toDrop = subscribedTopics.filter((t) => !wanted.includes(t));
  if (toAdd.length === 0 && toDrop.length === 0) return;
  try {
    const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
    // The server processes at most 12 topics per call and the request schema
    // rejects more than 50 — a 28-outlet brand builds 58 topics, so a single
    // request 400'd and subscribed NOTHING. Chunk both directions, and record
    // only what the server actually accepted so dropped topics are retried.
    // Persist after each successful chunk so a mid-reconcile failure keeps
    // exactly what the server has already applied.
    const TOPIC_CHUNK = 12;
    for (let i = 0; i < toAdd.length; i += TOPIC_CHUNK) {
      const chunk = toAdd.slice(i, i + TOPIC_CHUNK);
      const res = await partnerFunctionsApi.subscribeToTopics(token, chunk);
      const accepted = acceptedChunkTopics(res, 'subscribed', chunk);
      if (accepted.length > 0) {
        await persistSubscribedTopics(token, [...subscribedTopics, ...accepted]);
      }
    }
    for (let i = 0; i < toDrop.length; i += TOPIC_CHUNK) {
      const chunk = toDrop.slice(i, i + TOPIC_CHUNK);
      const res = await partnerFunctionsApi.unsubscribeFromTopics(token, chunk);
      const dropped = acceptedChunkTopics(res, 'unsubscribed', chunk);
      if (dropped.length > 0) {
        await persistSubscribedTopics(
          token,
          subscribedTopics.filter((topic) => !dropped.includes(topic))
        );
      }
    }
    // No unconditional "filter to wanted" persist here: it would erase a
    // soft-failed unsubscribe chunk from the persisted list (topic not
    // wanted) and lose its retry. Per-chunk persists above already record
    // exactly what the server applied; unapplied adds/drops stay pending
    // and are recomputed (retried) on the next reconcile.
  } catch (subErr) {
    console.warn('[Push] Topic subscription reconcile failed:', subErr);
  }
}

async function attachListenersOnce(): Promise<void> {
  if (listenersAttached) return;
  // Share one in-flight attempt across concurrent callers; the guard flag
  // itself is set only inside, after every listener is actually attached.
  listenersAttachPromise ??= attachListeners().finally(() => {
    listenersAttachPromise = null;
  });
  return listenersAttachPromise;
}

async function attachListeners(): Promise<void> {
  // Guard NOT set here: setting it before the import/attach meant a failed
  // import (or a throwing addListener) disabled push for the whole session
  // because later init calls short-circuited on the guard.
  try {
    const pushModule: any = await import('@capacitor/push-notifications').catch(() => null);
    if (!pushModule || !pushModule.PushNotifications) return;
    const PushNotifications = pushModule.PushNotifications;

    // 1. Create Android Notification Channels with high importance & custom sound
    if (Capacitor.getPlatform() === 'android') {
      try {
        await PushNotifications.createChannel({
          id: 'burgonomics_orders_channel',
          name: 'Kitchen & Order Alerts',
          description: 'High-priority notifications for new orders and preparation updates',
          importance: 5,
          visibility: 1,
          sound: 'new_order.wav',
          vibration: true,
          lights: true,
          lightColor: '#0E4825',
        });

        await PushNotifications.createChannel({
          id: 'burgonomics_updates_channel',
          name: 'General Operational Updates',
          description: 'Standard updates, messages and support notices',
          importance: 4,
          visibility: 1,
          sound: 'default',
          vibration: true,
        });
      } catch (channelErr) {
        console.warn('[Push] Channel creation warning:', channelErr);
      }
    }

    // 2. Token Registration Listener
    PushNotifications.addListener('registration', async (token: { value: string }) => {
      if (!token?.value) return;
      // Never log token material, even truncated — prefixes are stable
      // identifiers. Dev-only debug through the gated logger.
      logger.debug('[Push] FCM/APNs registration received');
      await setCachedToken(token.value);

      // ALWAYS resolve the user fresh (never the init-time closure) for both
      // topic subscription and the Firestore registry write.
      const freshUser = await currentStoreUser();
      await subscribeUserTopics(freshUser);

      if (freshUser) {
        await registerTokenWithServer(token.value);
      }
    });

    // 3. Registration Error Listener
    PushNotifications.addListener('registrationError', (err: any) => {
      console.warn('[Push] Registration error:', err);
    });

    // 4. Foreground Push Listener
    PushNotifications.addListener('pushNotificationReceived', (notification: any) => {
      const data = notification?.data || {};
      // badge_clear is a silent data-only badge reset: no chime, no toast.
      if (isBadgeClearPush(data)) return;
      logger.debug('[Push] Foreground notification received');

      // Play chime if available. A rejected play() (missing asset on a native
      // WebView build) must not swallow the kitchen's acoustic cue: fall back
      // to the asset-free KDS chime plus vibration, and log the failure so a
      // silent terminal is diagnosable. Success plays exactly once — the
      // fallback runs only on failure.
      try {
        const audio = new Audio('/sounds/new_order.wav');
        const playback: unknown = audio.play();
        if (playback && typeof (playback as Promise<void>).catch === 'function') {
          (playback as Promise<void>).catch((playErr: unknown) => {
            void playForegroundFallbackChime(playErr);
          });
        }
      } catch (playErr) {
        // `new Audio()` itself threw (no Audio seam on this shell).
        void playForegroundFallbackChime(playErr);
      }

      // Typed payload only: a generic targetId used to route chats, campaigns
      // and announcements into /orders/<id>. Unknown types surface a toast
      // with NO navigation instead of a full reload to a wrong page.
      const title = notification?.title || 'New alert';
      const body = notification?.body || '';
      const kind = data.type as string | undefined;
      const orderId = safePushId(data.orderId);
      const ticketId = safePushId(data.ticketId);
      const action =
        orderId && (!kind || kind === 'order' || kind === 'NEW_KOT' || kind === 'payment_captured')
          ? {
              label: 'View Order',
              onClick: () => {
                void openPushTarget(`/orders/${orderId}`, data.branchId);
              },
            }
          : ticketId && (!kind || kind === 'ticket' || kind === 'ticket_escalated' || kind === 'ticket_reminder')
            ? {
                label: 'View Ticket',
                onClick: () => {
                  void openPushTarget(`/tickets/${ticketId}`, data.branchId);
                },
              }
            : undefined;

      toast(title, {
        description: body,
        duration: 8000,
        action,
      });
    });

    // 5. System Tray Click Action Listener
    PushNotifications.addListener('pushNotificationActionPerformed', (action: any) => {
      const data = action?.notification?.data || {};
      if (isBadgeClearPush(data)) return;
      const kind = data.type as string | undefined;
      const orderId = safePushId(data.orderId);
      const ticketId = safePushId(data.ticketId);

      if (orderId && (!kind || kind === 'order' || kind === 'NEW_KOT' || kind === 'payment_captured')) {
        setTimeout(() => {
          void openPushTarget(`/orders/${orderId}`, data.branchId);
        }, 100);
      } else if (ticketId && (!kind || kind === 'ticket' || kind === 'ticket_escalated' || kind === 'ticket_reminder')) {
        setTimeout(() => {
          void openPushTarget(`/tickets/${ticketId}`, data.branchId);
        }, 100);
      } else if (typeof data.deepLink === 'string' && isSafeDeepLink(data.deepLink)) {
        // Loop 11: campaign deep links (burgonomics://menu, owned https) used
        // to die — no native scheme handler exists. Route allowlisted links
        // through the in-app router instead. Unknown schemes/hosts rejected
        // by isSafeDeepLink, never navigated.
        const path = toInAppPath(data.deepLink);
        if (path) {
          setTimeout(() => {
            navigatePushPath(path);
          }, 100);
        }
      }
    });

    // All listeners attached — only now mark the session guarded, so a
    // failure above (import/addListener) leaves the next init free to retry,
    // while a failure below cannot double-attach them.
    listenersAttached = true;

    // 5b. Cold start: drain the launch URL once (see drainLaunchUrl) — a
    // launch from a link/push never fires the warm listeners above.
    await drainLaunchUrl();

    // 6. Check existing permissions and register if already granted
    const permStatus = await PushNotifications.checkPermissions();
    if (permStatus?.receive === 'granted') {
      await PushNotifications.register();
    }
  } catch (err) {
    console.warn('[Push] Initialization failed:', err);
  }
}

/**
 * Requests push notification permissions and registers the device.
 */
export async function requestPushPermissions(): Promise<boolean> {
  if (!isNativePlatform()) return true;

  try {
    const pushModule: any = await import('@capacitor/push-notifications').catch(() => null);
    if (!pushModule || !pushModule.PushNotifications) return false;
    const PushNotifications = pushModule.PushNotifications;

    let permStatus = await PushNotifications.checkPermissions();
    if (permStatus?.receive === 'prompt' || permStatus?.receive === 'prompt-with-rationale') {
      permStatus = await PushNotifications.requestPermissions();
    }

    if (permStatus?.receive === 'granted') {
      await PushNotifications.register();
      return true;
    }

    return false;
  } catch (err) {
    console.error('[Push] Request permissions error:', err);
    return false;
  }
}
