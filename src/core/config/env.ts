export type AppEnvironment = "development" | "staging" | "production";

const readEnv = (key: string, fallback = ""): string => {
  const meta = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return (meta?.[key] ?? fallback).trim();
};

/** Allowlist the environment name; an unknown value must not silently disable gates. */
const normalizeAppEnvironment = (value: string): AppEnvironment => {
  const normalized = value.trim().toLowerCase();
  return normalized === "production" || normalized === "staging" || normalized === "development"
    ? normalized
    : "development";
};

/** Bounded integer for timeouts: `Number("15s")` is NaN and aborts every request. */
const readPositiveInt = (key: string, fallback: number): number => {
  const value = Number(readEnv(key, ""));
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
};

/**
 * Opt-in feature flags are OFF unless configured exactly "true" (after trim).
 * Anything else - "1", "yes", "TRUE", a typo - stays off, so a bad value can
 * never silently enable an operator path.
 */
export const parseEnabledFlag = (value: string | undefined | null): boolean =>
  (value ?? "").trim() === "true";

/**
 * Guards a build-time variable that selects a backend.
 *
 * A production bundle must never guess one: silently falling back to a
 * hardcoded host means the app talks to an endpoint nobody configured, which is
 * worse than a loud startup failure. DEV keeps a staging fallback so local
 * development needs no `.env`.
 *
 * `value` is passed in (rather than looked up by `key`) so callers can use the
 * STATIC `import.meta.env.<KEY>` form, which Vite inlines at build time.
 * `prodBuild` is injectable so both branches are testable from the DEV-mode
 * unit lane.
 */
export const requireConfiguredEnv = (
  key: string,
  value: string | undefined | null,
  devFallback: string,
  prodBuild: boolean = import.meta.env.PROD,
): string => {
  const configured = (value ?? "").trim();
  if (configured !== "") return configured;

  if (prodBuild) {
    throw new Error(
      `Missing required environment variable "${key}". Production builds must not fall back to a ` +
        `guessed backend — set ${key} in the build environment.`,
    );
  }

  return devFallback;
};

const ENV_NAME: AppEnvironment = normalizeAppEnvironment(readEnv("VITE_APP_ENV", "development"));

/**
 * Local-development only: keeps `npm run dev` usable without a `.env` file by
 * targeting the real staging Cloud Functions API (matches `.env.staging` and
 * `.env.example`). Netlify hosting is retired (ledger P-85), so its host must
 * never be a fallback. Production never uses this (`requireConfiguredEnv`
 * throws when unset in a prod build).
 */
export const DEV_API_BASE_FALLBACK =
  "https://asia-south1-burgonomics-7faa8.cloudfunctions.net/api";

export interface AppConfig {
  env: AppEnvironment;
  appName: string;
  appVersion: string;
  api: {
    baseUrl: string;
    timeoutMs: number;
    retry: { attempts: number; backoffMs: number };
  };
  featureFlags: {
    offlineMode: boolean;
    orderTracking: boolean;
    referrals: boolean;
    adminOps: boolean;
    /**
     * Operator-only in-house rider assignment UI. Default OFF: the pilot has
     * no in-house riders. Enabling it is configuration
     * (`VITE_INHOUSE_RIDERS_ENABLED`), not a code edit - and it only reveals
     * the manual path; server-side dispatch validation still enforces what may
     * actually be assigned.
     */
    inHouseRidersEnabled: boolean;
  };
  analytics: {
    enabled: boolean;
    writeKey: string;
  };
  push: {
    enabled: boolean;
    vapidPublicKey: string;
  };
  integrations: {
    razorpayKeyId: string;
    paymentsApiBaseUrl: string;
    petpoojaEnabled: boolean;
    mapsApiKey: string;
    firebaseConfig: string;
  };
}

const resolvedApiBaseUrl = requireConfiguredEnv(
  "VITE_API_BASE",
  import.meta.env.VITE_API_BASE,
  DEV_API_BASE_FALLBACK,
);

export const appConfig: AppConfig = {
  env: ENV_NAME,
  appName: readEnv("VITE_APP_NAME", "Burgonomics Partner"),
  appVersion: readEnv("VITE_APP_VERSION", "1.0.0"),
  api: {
    baseUrl: resolvedApiBaseUrl,
    timeoutMs: readPositiveInt("VITE_API_TIMEOUT_MS", 15000),
    retry: { attempts: 2, backoffMs: 500 },
  },
  featureFlags: {
    offlineMode: readEnv("VITE_FF_OFFLINE_MODE", "false") === "true",
    orderTracking: true,
    referrals: false,
    adminOps: true,
    inHouseRidersEnabled: parseEnabledFlag(readEnv("VITE_INHOUSE_RIDERS_ENABLED")),
  },
  analytics: {
    enabled: false,
    writeKey: readEnv("VITE_ANALYTICS_WRITE_KEY", ""),
  },
  push: {
    enabled: true,
    vapidPublicKey: readEnv("VITE_FCM_VAPID_KEY", ""),
  },
  integrations: {
    razorpayKeyId: readEnv("VITE_RAZORPAY_KEY_ID", ""),
    // Payments routes mount at `${apiBase}/payments` on the Cloud Functions
    // Express app (see functions/src/index.ts `/payments/createPaymentOrder`).
    paymentsApiBaseUrl: `${resolvedApiBaseUrl.replace(/\/+$/, "")}/payments`,
    petpoojaEnabled: readEnv("VITE_PETPOOJA_ENABLED", "false") === "true",
    mapsApiKey: readEnv("VITE_MAPS_API_KEY", ""),
    firebaseConfig: "",
  },
};

// A release bundle must never report itself as dev just because VITE_APP_ENV
// was missing (the default label is "development"). Dev-only branches key on
// this, so require the compiler's own DEV flag too.
export const isDev = (): boolean => import.meta.env.DEV && appConfig.env !== "production";
export const isProd = (): boolean => appConfig.env === "production" && !import.meta.env.DEV;
