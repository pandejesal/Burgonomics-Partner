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
import { clampPushBranchSelection, navigateInApp } from '@/shared/platform/deepLinkRouter';
import type { User } from '@/types';

let listenersAttached = false;
let currentToken: string | null = null;
// Topics this device holds server-side (for unsubscribing stale branches on
// account/branch switch — otherwise old outlets keep paging this terminal).
let subscribedTopics: string[] = [];
// Tokens already registered server-side in this session. The register endpoint
// is idempotent, but skipping repeats keeps login-time traffic to one POST per
// token and makes "second login is a no-op" directly observable.
let lastRegisteredToken: string | null = null;

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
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

export async function getCachedToken(): Promise<string | null> {
  if (currentToken) return currentToken;
  currentToken = await readPersistedToken();
  return currentToken;
}

async function setCachedToken(token: string | null): Promise<void> {
  currentToken = token;
  await writePersistedToken(token);
}

// Loop 46/120: forget the device token on logout so a later user on shared
// hardware never reuses (or inherits pushes for) the previous token.
export async function clearCachedToken(): Promise<void> {
  lastRegisteredToken = null;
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
  if (typeof branchId === 'string' && branchId) {
    try {
      const [{ useAppStore }, { useAuthStore }, { resolveScopedBranchIds }] = await Promise.all([
        import('@/stores/appStore'),
        import('@/stores/authStore'),
        import('@/utils/branchScope'),
      ]);
      const user = useAuthStore.getState().user;
      const allowed = clampPushBranchSelection(branchId, resolveScopedBranchIds(user, null));
      if (allowed) useAppStore.getState().setSelectedBranchId(allowed);
    } catch {
      // A store failure must never block navigation — the route still opens
      // against the currently selected outlet.
    }
  }
  navigateInApp(path);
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
  currentToken = null;
  subscribedTopics = [];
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
    const TOPIC_CHUNK = 12;
    const accepted: string[] = [];
    for (let i = 0; i < toAdd.length; i += TOPIC_CHUNK) {
      const chunk = toAdd.slice(i, i + TOPIC_CHUNK);
      const res = await partnerFunctionsApi.subscribeToTopics(token, chunk);
      const applied = Array.isArray(res?.subscribed) ? res.subscribed : chunk;
      accepted.push(...applied.filter((topic) => chunk.includes(topic)));
    }
    for (let i = 0; i < toDrop.length; i += TOPIC_CHUNK) {
      await partnerFunctionsApi.unsubscribeFromTopics(
        token,
        toDrop.slice(i, i + TOPIC_CHUNK)
      );
    }
    subscribedTopics = Array.from(
      new Set([...subscribedTopics, ...accepted])
    ).filter((topic) => wanted.includes(topic));
  } catch (subErr) {
    console.warn('[Push] Topic subscription reconcile failed:', subErr);
  }
}

async function attachListenersOnce(): Promise<void> {
  if (listenersAttached) return;
  listenersAttached = true;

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
      const data = notification?.data || {};
      const title = notification?.title || 'New alert';
      const body = notification?.body || '';
      const kind = data.type as string | undefined;
      const orderId = typeof data.orderId === 'string' && data.orderId ? data.orderId : undefined;
      const ticketId = typeof data.ticketId === 'string' && data.ticketId ? data.ticketId : undefined;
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

    // Loop 11: map an allowlisted deep link to an in-app path.
    // burgonomics://menu/offers → /menu/offers; owned https → its path.
    // Returns null when nothing safe can be derived (caller skips).
    const toInAppPath = (link: string): string | null => {
      const appMatch = /^burgonomics:\/\/([^?#]+)((?:[?#].*)?)$/.exec(link.trim());
      if (appMatch) return `/${appMatch[1]}${appMatch[2] || ''}`;
      try {
        const u = new URL(link.trim());
        if (/^(burgonomics\.com|partner\.burgonomics\.com|burgonomics\.netlify\.app)$/.test(u.hostname)) {
          return `${u.pathname}${u.search}${u.hash}` || '/';
        }
      } catch {
        return null;
      }
      return null;
    };

    // 5. System Tray Click Action Listener
    PushNotifications.addListener('pushNotificationActionPerformed', (action: any) => {
      const data = action?.notification?.data || {};
      const kind = data.type as string | undefined;
      const orderId = typeof data.orderId === 'string' && data.orderId ? data.orderId : undefined;
      const ticketId = typeof data.ticketId === 'string' && data.ticketId ? data.ticketId : undefined;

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
            navigateInApp(path);
          }, 100);
        }
      }
    });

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
