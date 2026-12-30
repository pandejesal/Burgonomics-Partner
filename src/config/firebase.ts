import { Capacitor } from '@capacitor/core';
import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const requiredFirebaseKeys = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
] as const;

const missingFirebaseKeys = requiredFirebaseKeys.filter((key) => !import.meta.env[key]);

/** True when every Firebase env key is present (boot diagnostics). */
export const isFirebaseConfigured = missingFirebaseKeys.length === 0;

/**
 * Typed boot failure naming the missing variables. The partner shell catches
 * it and renders ConfigErrorScreen instead of an opaque `auth/invalid-api-key`
 * later, matching the customer app.
 */
export class FirebaseConfigMissingKeysError extends Error {
  readonly missingKeys: readonly string[];

  constructor(missingKeys: readonly string[]) {
    super(
      `[Firebase] Missing required environment variables: ${missingKeys.join(', ')}. ` +
        `Set these before initializing Firebase (see .env.example for the full list).`,
    );
    this.name = 'FirebaseConfigMissingKeysError';
    this.missingKeys = missingKeys;
  }
}

if (!isFirebaseConfigured) {
  throw new FirebaseConfigMissingKeysError(missingFirebaseKeys);
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const app = initializeApp(firebaseConfig);
// getAuth() installs the browser popup/redirect resolver, and Auth's start-up
// then waits on an authDomain iframe that never answers inside the iOS
// WKWebView (capacitor://): onAuthStateChanged never fired and the app sat on
// its spinner (run 41583409655). Email sign-in needs no resolver, so native
// shells drop it and keep getAuth()'s persistence order, preserving sessions.
export const auth = Capacitor.isNativePlatform()
  ? initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
    })
  : getAuth(app);
export const db = getFirestore(app);

// Storage discipline (same as core): Firebase Auth owns token persistence —
// NEVER copy ID/refresh tokens into secureStorage/localStorage. The
// secureStorage cache holds only server-validated random session ids with
// short TTLs; presence alone grants nothing.

// Web FCM is deliberately NOT imported here. Partner push runs on native
// shells only, through @capacitor/push-notifications (see
// src/shared/platform/pushNotifications.ts, which returns early on web). A
// static `firebase/messaging` import would pull the whole messaging + FCM
// token-service stack onto the boot path of every route for a module nothing
// reads; add it back as an `await import()` at the one call site that needs it
// if a web push path is ever built.

let appCheckInstance: import('firebase/app-check').AppCheck | null = null;
let appCheckInitPromise: Promise<boolean> | null = null;
let nativeAppCheckReady = false;

function isAppCheckReady(): boolean {
  return nativeAppCheckReady || appCheckInstance !== null;
}

/**
 * Initializes Firebase App Check on every platform. Web uses reCAPTCHA v3
 * (needs VITE_RECAPTCHA_SITE_KEY). Native shells (Capacitor) use Play
 * Integrity on Android / App Attest on iOS via @capacitor-firebase/app-check
 * (needs `npx cap sync` after install + Firebase-console app registration —
 * see PRODUCTION_RUNBOOK). No-ops without a site key (web), when already
 * initialized, or when the native plugin is missing (graceful null tokens —
 * server runs monitor mode until enforced). Safe to call at boot.
 */
async function attemptInitAppCheck(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) {
      try {
        const { FirebaseAppCheck } = await import('@capacitor-firebase/app-check');
        await FirebaseAppCheck.initialize();
        await FirebaseAppCheck.setTokenAutoRefreshEnabled({ enabled: true });
        nativeAppCheckReady = true;
      } catch {
        // Native plugin not synced/registered — tokens stay null until the
        // next `npx cap sync` + console enrollment. Never throws at boot.
      }
      return nativeAppCheckReady;
    }
    const siteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined;
    if (!siteKey) return false;
    const { initializeAppCheck, ReCaptchaV3Provider } = await import('firebase/app-check');
    if (import.meta.env.DEV && window.location.hostname === 'localhost') {
      // Debug tokens must never be minted by a production bundle, including
      // one served from a localhost hostname (a Capacitor shell or a local
      // reverse proxy). Only the dev server may register one.
      (self as any).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    }
    appCheckInstance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(siteKey),
      isTokenAutoRefreshEnabled: true,
    });
    return true;
  } catch {
    // Attestation unavailable — server runs monitor mode until enforced.
    return false;
  }
}

/**
 * Memoized init: concurrent and repeat callers share one attempt while it is
 * in flight (and after it succeeds). A failed attempt clears itself so the
 * next caller retries instead of being poisoned forever.
 */
function startAppCheckInit(): Promise<boolean> {
  const initPromise = attemptInitAppCheck();
  appCheckInitPromise = initPromise;
  void initPromise.then((ready) => {
    if (!ready && appCheckInitPromise === initPromise) {
      appCheckInitPromise = null;
    }
  });
  return initPromise;
}

export function initAppCheck(): Promise<void> {
  return (appCheckInitPromise ?? startAppCheckInit()).then(() => undefined);
}

/**
 * Awaits the memoized init (starting it when boot has not), with one retry
 * when the first attempt failed — prevents early boot calls from dropping
 * X-Firebase-AppCheck while initAppCheck() is still dynamically importing.
 */
async function ensureAppCheckReady(): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (isAppCheckReady()) return true;
    const ready = await (appCheckInitPromise ?? startAppCheckInit());
    if (ready || isAppCheckReady()) return true;
  }
  return isAppCheckReady();
}

/**
 * Hard ceiling on a single App Check token fetch (init wait + native Play
 * Integrity / web reCAPTCHA bridge). App Check runs in monitor mode on prod,
 * so a wedged bridge must degrade to a missing header instead of hanging
 * every HTTP caller forever.
 */
export const APP_CHECK_TOKEN_TIMEOUT_MS = 4000;

const APP_CHECK_TIMEOUT_WARN_INTERVAL_MS = 60_000;
let lastAppCheckTimeoutWarnAtMs = Number.NEGATIVE_INFINITY;

function warnAppCheckTimeoutThrottled(): void {
  const now = Date.now();
  if (now - lastAppCheckTimeoutWarnAtMs < APP_CHECK_TIMEOUT_WARN_INTERVAL_MS) return;
  lastAppCheckTimeoutWarnAtMs = now;
  console.warn(
    `[Firebase] App Check token fetch exceeded ${APP_CHECK_TOKEN_TIMEOUT_MS}ms; omitting X-Firebase-AppCheck header.`,
  );
}

/**
 * Current App Check token for the X-Firebase-AppCheck header, or null when
 * uninitialized or when init/token retrieval exceeds APP_CHECK_TOKEN_TIMEOUT_MS.
 * A timed-out underlying attempt is not cancelled; its late settlement is
 * swallowed so it can never surface as an unhandled rejection.
 */
export async function getAppCheckToken(): Promise<string | null> {
  const underlying = (async (): Promise<string | null> => {
    if (!(await ensureAppCheckReady())) return null;
    if (nativeAppCheckReady) {
      try {
        const { FirebaseAppCheck } = await import('@capacitor-firebase/app-check');
        const { token } = await FirebaseAppCheck.getToken({ forceRefresh: false });
        return token || null;
      } catch {
        return null;
      }
    }
    if (!appCheckInstance) return null;
    try {
      const { getToken } = await import('firebase/app-check');
      const res = await getToken(appCheckInstance, false);
      return res.token;
    } catch {
      return null;
    }
  })();
  void underlying.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      warnAppCheckTimeoutThrottled();
      resolve(null);
    }, APP_CHECK_TOKEN_TIMEOUT_MS);
  });

  try {
    return await Promise.race([underlying, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}



