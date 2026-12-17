/**
 * Canonical Petpooja server routes, mirrored from the Cloud Functions route
 * table (`functions/src/index.ts`):
 *
 *   POST /petpooja/menu-sync     vendor menu PUSH callback
 *   POST /petpooja/webhook       order/status callback
 *   POST /petpooja/stockWebhook  item stock (86ing) callback
 *   POST /petpooja/syncMenu      staff-triggered pull (not listed here)
 *
 * Admin pages render these instead of hand-typed spellings: the Webhook Monitor
 * used to display `/api/webhooks/petpooja/menu` and `/api/webhooks/petpooja/status`,
 * neither of which exists on the deployed API, and an outbox queue card used a
 * `petpooja-menu-sync` name no route ever produced.
 */

export const PETPOOJA_INGRESS_ROUTES = {
  menuSync: "/petpooja/menu-sync",
  orderEvents: "/petpooja/webhook",
  stock: "/petpooja/stockWebhook",
} as const;

export type PetpoojaIngressRoute =
  (typeof PETPOOJA_INGRESS_ROUTES)[keyof typeof PETPOOJA_INGRESS_ROUTES];

/** The queue name the live gateway's outbox actually reports (getQueues). */
export const PETPOOJA_OUTBOX_QUEUE = "petpooja-outbox";

/** Path prefix the Cloud Functions host serves under (app is mounted at /api). */
const FUNCTIONS_PATH_PREFIX = "/api";

/**
 * Functions base for this build, or null when the build knows no host (tests,
 * a static preview). Null is a real answer: callers then show the path form
 * rather than inventing a hostname.
 */
export function petpoojaIngressBaseUrl(): string | null {
  const env = import.meta.env as Record<string, string | undefined>;
  const configured = env.VITE_PETPOOJA_PROXY_URL || env.VITE_FUNCTIONS_API_URL;
  if (configured) return configured.replace(/\/$/, "");
  const projectId = env.VITE_FIREBASE_PROJECT_ID;
  if (projectId) return `https://asia-south1-${projectId}.cloudfunctions.net/api`;
  return null;
}

/** The route as it appears under the API prefix, e.g. `/api/petpooja/webhook`. */
export function petpoojaIngressPath(route: string): string {
  return `${FUNCTIONS_PATH_PREFIX}${route}`;
}

/** Absolute callback URL when the build knows its Functions host, else the path. */
export function petpoojaIngressUrl(route: string): string {
  const base = petpoojaIngressBaseUrl();
  return base ? `${base}${route}` : petpoojaIngressPath(route);
}
