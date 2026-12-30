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
import { queryClient } from '@/core/query/queryClient';
import { secureStorage, SECURE_KEYS } from '@/core/storage/secureStorage';
import { isSafeDeepLink } from '@/utils/urlSafety';
import {
  clampPushBranchSelection,
  isSafeInAppPath,
  navigateInApp,
} from '@/shared/platform/deepLinkRouter';
import type { User } from '@/types';
import { parseAppLinkToInAppPath } from './appLinkRouter';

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
// Tokens already registered server-side in this session. Keyed by
// `${uid}:${token}`: the old single-token guard was global, so a NEW operator
// signing in on the same device could inherit the previous one's "already
// registered" shortcut and skip registration entirely (push-dead session).
let lastRegisteredKey: string | null = null;
// Operator the key above belongs to; a change resets the shortcut.
let lastRegisteredUid: string | null = null;
// A detach that failed at logout must survive the process: the token stays
// bound to the old uid server-side, so the next launch/login replays it.
const PENDING_DETACH_KEY = 'push.pendingDetach';

interface PendingDetach {
  token: string;
  uid: string | null;
  queuedAt: number;
  /** Replay failures so far; bounded by PENDING_DETACH_MAX_ATTEMPTS. */
  attempts?: number;
}

/** A pending detach older than this is dropped, not replayed forever. */
export const PENDING_DETACH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Replay attempts before the record is abandoned (token is re-registered
 * fresh on next login anyway, so an ancient record only misleads). */
export const PENDING_DETACH_MAX_ATTEMPTS = 5;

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
 * In-app route for a push payload, resolved from the STABLE ID the server
 * sends rather than from a hardcoded type list.
 *
 * Server templates and services use many `data.type` values (NEW_KOT,
 * ORDER_STATUS_UPDATE, TICKET_ESCALATION, REFUND_REVIEW_REQUIRED, POS
 * pending/dead-letter alerts, porter/dispatch trouble, lowercase
 * ticket_escalated/ticket_reminder, ...) and new ones keep appearing. The old
 * handlers only routed `order`, `NEW_KOT`, `payment_captured`, `ticket`,
 * `ticket_escalated`, `ticket_reminder`, so every other type was a dead tray
 * tap. An id-first resolver makes a new type land correctly by construction;
 * the type only disambiguates a payload that carries BOTH ids.
 */
export function pushTargetPath(
  data: Record<string, unknown> | null | undefined
): string | null {
  if (!data || typeof data !== 'object') return null;
  const orderId = safePushId(data.orderId);
  const ticketId = safePushId(data.ticketId);
  const kind = typeof data.type === 'string' ? data.type.toLowerCase() : '';
  // Ticket-typed payloads win when both ids are present: a ticket detail can
  // reference its order, but the tap should open the ticket.
  if (ticketId && (kind.includes('ticket') || !orderId)) return `/tickets/${ticketId}`;
  if (orderId) return `/orders/${orderId}`;
  if (ticketId) return `/tickets/${ticketId}`;
  return null;
}

/** Toast action label for a resolved push target. */
function pushActionLabel(path: string): string {
  return path.startsWith('/tickets/') ? 'View Ticket' : 'View Order';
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
 * Inbox freshness on push: the bell/badge reads the notifications and
 * unread-count queries (useNotifications), and the foreground/tap handlers
 * used to only chime/toast, leaving both stale until a manual reload.
 * Invalidate by the two key prefixes the hook owns:
 * ['notifications', uid] and ['notifications-unread-count', uid].
 * Best-effort: a cache failure must never swallow the alert itself.
 */
function invalidateNotificationQueries(): void {
  try {
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    void queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
  } catch {
    // Invalidation is an enhancement; the chime/toast/navigation still runs.
  }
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
 * launched FROM a link never fires a warm action/link event for itself, so
 * resolve `App.getLaunchUrl()` once after the listeners attach.
 *
 * STRICT parser only: the OS launch URL is fully attacker-controllable (any
 * app/website can bounce a link into the shell), so it goes through
 * `parseAppLinkToInAppPath` — allowlisted https host + exactly
 * `/orders/<id>` or `/tickets/<id>` with a charset-gated id, CONSTRUCTED
 * path — never the permissive `toInAppPath` used for server-sent push
 * payloads. That permissive drain was a bypass: any path on an allowlisted
 * host (login, settings, admin…) navigated cold. Never throws.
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
    const path = parseAppLinkToInAppPath(url);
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
    // Netlify is retired (ledger P-85): only live brand hosts route in-app.
    if (/^(burgonomics\.com|partner\.burgonomics\.com)$/.test(u.hostname)) {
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
 * HTTP status of an API failure (ApiRequestError exposes `status`). Duck-typed
 * so this module never has to import the API layer just for the type.
 */
function pushErrorStatus(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * A push-lifecycle failure is more than a console line when the server
 * REFUSED the caller (403/409): the terminal is then push-dead or still bound
 * to the previous operator, and only a human can fix it. Log always; toast the
 * two actionable refusals. Never throws into logout.
 */
export function surfacePushError(scope: string, err: unknown): void {
  const status = pushErrorStatus(err);
  const detail = err instanceof Error ? err.message : String(err);
  logger.error(`[Push] ${scope} failed${status ? ` (HTTP ${status})` : ''}: ${detail}`);
  if (status !== 403 && status !== 409) return;
  const message =
    status === 409
      ? 'Push notifications: this device is linked to another account. Sign out and sign in again.'
      : 'Push notifications: this device is not authorized for the selected branch. Ask an admin to check your role.';
  try {
    const toastFn = toast as unknown as { error?: (text: string) => unknown };
    if (typeof toastFn.error === 'function') toastFn.error(message);
    else toast(message);
  } catch {
    // A toast failure must never block logout.
  }
}

async function readPendingDetach(): Promise<PendingDetach | null> {
  try {
    const raw = await secureStorage.get(PENDING_DETACH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingDetach> | null;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;
    const record: PendingDetach = {
      token: parsed.token,
      uid: typeof parsed.uid === 'string' && parsed.uid ? parsed.uid : null,
      queuedAt: typeof parsed.queuedAt === 'number' ? parsed.queuedAt : 0,
      attempts:
        typeof parsed.attempts === 'number' && parsed.attempts > 0
          ? Math.floor(parsed.attempts)
          : 0,
    };
    // TTL + attempt bound: an expired/exhausted record is dropped loudly
    // instead of replaying (and failing) on every launch forever.
    const ageMs = Date.now() - record.queuedAt;
    if (
      record.queuedAt <= 0 ||
      ageMs < 0 ||
      ageMs > PENDING_DETACH_TTL_MS ||
      (record.attempts ?? 0) >= PENDING_DETACH_MAX_ATTEMPTS
    ) {
      logger.warn('[Push] Dropping stale pending token detach (TTL/attempts exceeded)');
      await clearPendingDetach();
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

/** Persists a failed detach so the next authenticated launch can replay it.
 * `prior` preserves the ORIGINAL queuedAt/attempts across replays so the
 * TTL clock is never reset by a failing retry. */
export async function queuePendingDetach(
  token: string,
  uid?: string | null,
  prior?: Pick<PendingDetach, 'queuedAt' | 'attempts'>,
): Promise<void> {
  if (!token) return;
  try {
    const record: PendingDetach = {
      token,
      uid: typeof uid === 'string' && uid ? uid : null,
      queuedAt: prior?.queuedAt ?? Date.now(),
      attempts: prior?.attempts ?? 0,
    };
    await secureStorage.set(PENDING_DETACH_KEY, JSON.stringify(record));
  } catch (err) {
    logger.error('[Push] Failed to persist pending token detach', err);
  }
}

async function clearPendingDetach(): Promise<void> {
  try {
    await secureStorage.remove(PENDING_DETACH_KEY);
  } catch {
    // Best-effort: a stale record replays idempotently next launch.
  }
}

/**
 * Replays a detach that failed at logout. Runs on the next authenticated
 * launch/login BEFORE registration, so the token is released (or its failure
 * surfaced) before anyone tries to bind it again. Only the recorded owner's
 * session replays it: the server refuses to detach another account's token,
 * so pretending success under a new operator would silently drop the record.
 *
 * Topic release is retried FIRST: /notifications/unsubscribe authorizes by
 * device_tokens ownership, so once the token is unregistered a stale FCM
 * topic can never be released again. A logout that could not confirm the
 * release keeps the token and queues this record (see detachPushSession).
 */
export async function replayPendingDetach(uid?: string | null): Promise<boolean> {
  const pending = await readPendingDetach();
  if (!pending) return false;
  if (pending.uid && uid && pending.uid !== uid) {
    logger.warn('[Push] Pending token detach belongs to another operator; keeping it for their next login');
    return false;
  }
  let topicReleaseUnconfirmed = false;
  try {
    // Only when the cached identity is the pending one: the persisted topic
    // record is keyed by token, and unsubscribeAllTopics clears it when no
    // token is cached. Another token's topics must never be touched here.
    if ((await getCachedToken()) === pending.token) {
      await unsubscribeAllTopics();
      topicReleaseUnconfirmed = subscribedTopics.length > 0;
    }
  } catch (err) {
    topicReleaseUnconfirmed = true;
    surfacePushError('pending topic release', err);
  }
  if (topicReleaseUnconfirmed) {
    // The unsubscribe endpoint refuses once the token doc is gone, so keep
    // the token + topics record and retry the release on the next replay.
    await queuePendingDetach(pending.token, pending.uid, {
      queuedAt: pending.queuedAt,
      attempts: (pending.attempts ?? 0) + 1,
    });
    return false;
  }
  try {
    const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
    await partnerFunctionsApi.unregisterDeviceToken(pending.token);
  } catch (err) {
    surfacePushError('pending token detach', err);
    // Count the failure; readPendingDetach drops the record at the bound.
    await queuePendingDetach(pending.token, pending.uid, {
      queuedAt: pending.queuedAt,
      attempts: (pending.attempts ?? 0) + 1,
    });
    return false;
  }
  await clearPendingDetach();
  // The token identity is gone server-side: drop it locally so this device
  // never re-registers a dead/foreign token under the next operator. A
  // surviving topics record is retry state and is never wiped with it.
  if ((await getCachedToken()) === pending.token && subscribedTopics.length === 0) {
    await forgetCachedToken();
  }
  return true;
}

/**
 * Forgets the device token and its topic record without contacting the
 * server. Callers use it only AFTER a confirmed detach (or when the token is
 * already dead), never in place of one.
 */
export async function forgetCachedToken(): Promise<void> {
  lastRegisteredKey = null;
  lastRegisteredUid = null;
  subscribedTopics = [];
  subscribedTopicsToken = null;
  await clearPersistedSubscribedTopics();
  await setCachedToken(null);
}

export type PushSessionEndOutcome = 'no_token' | 'detached' | 'retained';

/**
 * The ONE bounded best-effort push cleanup for every session end: explicit
 * sign-out, expiry, a denied operator, and Firebase's null event.
 *
 * Order matters: release this token's topics first, then detach the token,
 * all while the caller's auth is still usable (the endpoints require it). The
 * cached token is forgotten ONLY after a confirmed detach AND a confirmed
 * topic release; otherwise a failed detach is persisted for replay on the
 * next launch/login instead. The previous code
 * cleared the token unconditionally, so it stayed bound to the old uid: the
 * next operator was push-dead (409 on register) while the old one kept
 * receiving this device's pushes.
 *
 * `uidHint` is for callers whose auth is already gone (the null event): it
 * names who the pending detach belongs to, so another operator never replays
 * it. Never throws.
 */
export async function detachPushSession(
  uidHint?: string | null
): Promise<PushSessionEndOutcome> {
  try {
    const token = await getCachedToken();
    if (!token) return 'no_token';
    let unsubscribeFailed = false;
    try {
      await unsubscribeAllTopics();
    } catch (err) {
      unsubscribeFailed = true;
      surfacePushError('session-end topic unsubscribe', err);
    }
    const uid =
      (typeof uidHint === 'string' && uidHint ? uidHint : null) ??
      (await currentStoreUser())?.id ??
      null;
    if (!uid) {
      // No identity to detach with: leave the token cached so a later
      // authenticated session can release it. Never queue an anonymous
      // detach that would delete the token out from under its next login.
      console.warn('[Push] Session-end token detach deferred: no authenticated uid available');
      return 'retained';
    }
    // A thrown chunk or a soft {success:false} leaves topics in
    // subscribedTopics (and in the persisted record). The unsubscribe
    // endpoint authorizes by this token's device_tokens ownership, so
    // unregistering now would make the release permanently unretryable while
    // forgetCachedToken() would erase the only retry state. Keep both and
    // queue the detach: the next authorized launch replays it, releasing the
    // remaining topics before it unregisters the token.
    if (unsubscribeFailed || subscribedTopics.length > 0) {
      await queuePendingDetach(token, uid);
      return 'retained';
    }
    try {
      const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
      await partnerFunctionsApi.unregisterDeviceToken(token);
    } catch (err) {
      await queuePendingDetach(token, uid);
      surfacePushError('session-end token detach', err);
      return 'retained';
    }
    await forgetCachedToken();
    return 'detached';
  } catch (err) {
    console.warn('[Push] Session-end push cleanup skipped:', err);
    return 'retained';
  }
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
  await forgetCachedToken();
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
  if (freshUser) {
    // A detach that failed at the previous logout is replayed FIRST, while
    // this session is authenticated and before anything re-registers the
    // token: the server still has it bound to the old uid otherwise.
    await replayPendingDetach(freshUser.id);
  }
  // Registration runs inside subscribeUserTopics, BEFORE any topic call: the
  // server requires device_tokens/{token}.userId === caller uid there, so a
  // token cached while signed out must be (re)registered first on this login.
  await subscribeUserTopics(freshUser);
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

/**
 * Desired topics for a user (branch + escalation fan-out per role). Exported
 * for the role-gating tests — this list is the client mirror of the server
 * subscribe allowlist (functions modules/notifications/topics.ts).
 */
export function desiredTopicsFor(user: User | null): string[] {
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
  // tickets_escalated is the CROSS-BRANCH escalation fan-out: the server
  // narrowed it to brand/support/regional only, because subscribing every
  // staffer paged outlet B's branch staff with outlet A's escalations.
  // Branch-scoped roles keep their own branch_<id>_tickets topic (above),
  // which still carries their own escalations. Asking the server for
  // tickets_escalated as branch_staff/branch_owner only earns a filtered
  // (dropped) subscription — don't ask.
  if (
    user.role === 'brand_owner' ||
    user.role === 'developer' ||
    user.role === 'support' ||
    user.role === 'regional_manager'
  ) {
    topics.push('tickets_escalated');
  }
  return [...new Set(topics)];
}

/**
 * Registers a device token server-side (device_tokens is server-owned;
 * firestore.rules denies direct client writes). The once-guard is keyed by
 * `${uid}:${token}` and reset when the operator changes, so a new uid on the
 * same device can never inherit the previous session's skip. Failures stay
 * unmarked so the next login retries; returns whether the token is (now)
 * registered for this uid.
 */
async function registerTokenWithServer(
  token: string,
  uid?: string | null
): Promise<boolean> {
  if (!token) return false;
  const owner =
    typeof uid === 'string' && uid ? uid : (await currentStoreUser())?.id ?? null;
  if (!owner) return false;
  if (lastRegisteredUid !== owner) {
    lastRegisteredKey = null;
    lastRegisteredUid = owner;
  }
  const key = `${owner}:${token}`;
  if (lastRegisteredKey === key) return true;
  try {
    const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
    await partnerFunctionsApi.registerDeviceToken(token, Capacitor.getPlatform());
    lastRegisteredKey = key;
    return true;
  } catch (dbErr) {
    surfacePushError('token registration', dbErr);
    return false;
  }
}

/** Test-only reset for the module's once-guards and cached session state. */
export function __resetPushNotificationStateForTests(): void {
  listenersAttached = false;
  listenersAttachPromise = null;
  currentToken = null;
  subscribedTopics = [];
  subscribedTopicsToken = null;
  lastRegisteredKey = null;
  lastRegisteredUid = null;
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
  if (user) {
    // Register BEFORE subscribing. The server now requires device_tokens/
    // {token}.userId === caller uid for topic calls, so on a first login
    // whose token arrived earlier (cached while signed out) a subscribe-first
    // order 403'd every topic and the device stayed push-dead.
    const registered = await registerTokenWithServer(token, user.id);
    if (!registered) return; // no proven ownership -> no topic calls
  }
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
    // 403/409 here is an authorization refusal (token not owned / foreign
    // binding), not a transient blip: surface it beyond the log.
    surfacePushError('topic subscription reconcile', subErr);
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
      // topic subscription and the Firestore registry write. subscribeUserTopics
      // registers the token first (the server requires an owned token doc).
      const freshUser = await currentStoreUser();
      await subscribeUserTopics(freshUser);
    });

    // 3. Registration Error Listener
    PushNotifications.addListener('registrationError', (err: any) => {
      console.warn('[Push] Registration error:', err);
    });

    // 4. Foreground Push Listener
    PushNotifications.addListener('pushNotificationReceived', (notification: any) => {
      const data = notification?.data || {};
      // badge_clear is a silent data-only badge reset: no chime, no toast - but
      // the server JUST marked the inbox read, so the bell must refresh.
      if (isBadgeClearPush(data)) {
        invalidateNotificationQueries();
        return;
      }
      logger.debug('[Push] Foreground notification received');
      // The inbox/badge queries are stale the moment a push lands.
      invalidateNotificationQueries();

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
      // and announcements into /orders/<id>. The target is resolved id-first
      // (pushTargetPath), so every server type with an order/ticket id opens
      // its record; unknown payloads surface a toast with NO navigation
      // instead of a full reload to a wrong page.
      const title = notification?.title || 'New alert';
      const body = notification?.body || '';
      const target = pushTargetPath(data as Record<string, unknown>);
      const action = target
        ? {
            label: pushActionLabel(target),
            onClick: () => {
              void openPushTarget(target, data.branchId);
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
      // A tap is also evidence the inbox may have new rows / a stale badge.
      invalidateNotificationQueries();
      // Id-first for EVERY server template type (NEW_KOT, TICKET_ESCALATION,
      // REFUND_REVIEW_REQUIRED, POS alerts, ...): the type list is open-ended,
      // the stable ids are not.
      const target = pushTargetPath(data as Record<string, unknown>);
      if (target) {
        setTimeout(() => {
          void openPushTarget(target, data.branchId);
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
