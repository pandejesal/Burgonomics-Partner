import type { Plugin } from "vite";

const PLACEHOLDER_HOST_SUFFIXES = [".example", ".invalid", ".test", ".local"];
const PLACEHOLDER_SUBSTRINGS = ["example", "placeholder", "undefined", "localhost", "changeme"];

/**
 * Production backend identity, in ONE place.
 *
 * The old guard only asked "is this string shaped like a project id?". Both
 * `burgonomics-prod` and the STAGING project `burgonomics-7faa8` are validly
 * shaped, so a production-mode build pointed at staging passed the guard.
 * Production now requires the allowlisted production project id, and a known
 * non-production id is refused outright.
 *
 * W11-F1/F2: the guard also owns every API DESTINATION variable, not just the
 * functions override. `VITE_API_BASE` is required (the app cannot boot without
 * it) and, like `VITE_FUNCTIONS_API_URL` and `VITE_PETPOOJA_PROXY_URL` when
 * set, must be HTTPS on the exact production Cloud Functions host. A staging,
 * other-region or look-alike host fails closed. Firebase SDK URLs (auth domain,
 * storage bucket, ...) are deliberately not inspected here: they are not
 * destinations this guard owns, and the project-id allowlist is what pins the
 * SDK identity.
 */
export const PRODUCTION_PROJECT_ID = "burgonomics-prod";
export const NON_PRODUCTION_PROJECT_IDS = ["burgonomics-7faa8"] as const;

/**
 * The production Cloud Functions region. The owner constraint is India-only, so
 * the production host must be exactly `asia-south1` — a valid-looking host in
 * any other region used to pass (`[a-z0-9-]+-burgonomics-prod...`), which would
 * ship a bundle that calls a non-India deployment. Region is not a "shape"
 * property: it is pinned, fail-closed, and never inferred from the project id.
 */
export const PRODUCTION_FUNCTIONS_REGION = "asia-south1";

/** `asia-south1-burgonomics-prod.cloudfunctions.net` */
const PRODUCTION_FUNCTIONS_HOSTNAME = `${PRODUCTION_FUNCTIONS_REGION}-${PRODUCTION_PROJECT_ID}.cloudfunctions.net`;

function isKnownNonProductionProjectId(value: string): boolean {
  const lowered = value.trim().toLowerCase();
  return (NON_PRODUCTION_PROJECT_IDS as readonly string[]).includes(lowered);
}

function isProductionFunctionsUrl(value: string): boolean {
  if (isPlaceholder(value)) return false;
  try {
    const url = new URL(value.trim());
    return (
      url.protocol === "https:" &&
      url.hostname === PRODUCTION_FUNCTIONS_HOSTNAME &&
      (url.port === "" || url.port === "443")
    );
  } catch {
    return false;
  }
}

/**
 * W11-F1: a destination variable is the address the bundle will call. Pointing
 * one at staging, another region or a look-alike host is not a cosmetic
 * mistake, so it fails closed with the variable named.
 */
function requireProductionDestination(key: string, value: string): void {
  if (!isProductionFunctionsUrl(value)) {
    throw new Error(
      `Production requires ${key} to point at the production Cloud Functions base ` +
        `(https://${PRODUCTION_FUNCTIONS_HOSTNAME}/...; region must be ${PRODUCTION_FUNCTIONS_REGION}), ` +
        "not a staging, other-region or look-alike host.",
    );
  }
}

function isPlaceholder(value: string): boolean {
  const lowered = value.trim().toLowerCase();
  if (lowered.length === 0) return true;
  if (PLACEHOLDER_SUBSTRINGS.some((marker) => lowered.includes(marker))) return true;
  try {
    const url = new URL(lowered);
    if (url.protocol !== "https:") return true;
    if (url.hostname === "localhost") return true;
    if (PLACEHOLDER_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix))) return true;
    return false;
  } catch {
    return true;
  }
}

function isPlaceholderProjectId(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  const lowered = trimmed.toLowerCase();
  if (PLACEHOLDER_SUBSTRINGS.some((marker) => lowered.includes(marker))) return true;
  // Firebase project ids are lowercase letters, digits and hyphens.
  return !/^[a-z0-9][a-z0-9-]{4,28}[a-z0-9]$/.test(trimmed);
}

export function assertReleaseConfig(mode: string, env: Record<string, string | undefined>): void {
  if (mode === "development") return;
  // Staging points at non-production backends by design and stays
  // unaffected. Every other non-production mode (test harnesses, ad-hoc
  // modes) also skips: only a production-mode build makes backend promises.
  // CI is deliberately NOT exempt — a production-mode CI build without env
  // SHOULD fail here rather than ship a bundle pointed at a guessed backend.
  if (mode === "staging") return;
  if (mode !== "production") return;

  const projectId = env.VITE_FIREBASE_PROJECT_ID?.trim() || "";

  // A known non-production project is refused outright: pointing a production
  // build at the staging Firebase project must not be "fixed" by also setting a
  // production functions URL, because the bundled web SDK config would still
  // authenticate and read/write against staging.
  if (isKnownNonProductionProjectId(projectId)) {
    throw new Error(
      `Production requires VITE_FIREBASE_PROJECT_ID to be the allowlisted production project id ` +
        `(${PRODUCTION_PROJECT_ID}); ${projectId} is a non-production (staging/demo) project.`,
    );
  }

  // W11-F2: an empty project id used to be accepted when a functions override
  // was present ("override-only configuration"). That bundle still cannot boot:
  // src/config/firebase.ts and partnerFunctionsApi read the project id. It must
  // now always be the allowlisted production project.
  if (isPlaceholderProjectId(projectId)) {
    throw new Error(
      `Production requires VITE_FIREBASE_PROJECT_ID to be the allowlisted production project id ` +
        `(${PRODUCTION_PROJECT_ID}); the value is missing or a placeholder.`,
    );
  }
  if (projectId.toLowerCase() !== PRODUCTION_PROJECT_ID) {
    throw new Error(
      `Production requires VITE_FIREBASE_PROJECT_ID to be the allowlisted production project id ` +
        `(${PRODUCTION_PROJECT_ID}), got a different project.`,
    );
  }

  const functionsOverride = env.VITE_FUNCTIONS_API_URL?.trim() || "";
  if (functionsOverride !== "") {
    requireProductionDestination("VITE_FUNCTIONS_API_URL", functionsOverride);
  }

  // W11-F1/F2: VITE_API_BASE is the base for direct API calls (ratings read,
  // payments) and is required to boot (src/core/config/env.ts calls
  // requireConfiguredEnv). Leaving it unset or pointing it elsewhere ships a
  // bundle that either crashes or calls another backend.
  const apiBase = env.VITE_API_BASE?.trim() || "";
  if (apiBase === "") {
    throw new Error(
      "Production requires VITE_API_BASE with the production Cloud Functions base " +
        `(https://${PRODUCTION_FUNCTIONS_HOSTNAME}/...); the app cannot boot without it.`,
    );
  }
  requireProductionDestination("VITE_API_BASE", apiBase);

  // The Petpooja proxy is optional (the functions base is the default), but
  // when configured it is the destination for every POS call.
  const petpoojaProxy = env.VITE_PETPOOJA_PROXY_URL?.trim() || "";
  if (petpoojaProxy !== "") {
    requireProductionDestination("VITE_PETPOOJA_PROXY_URL", petpoojaProxy);
  }
}

export function releaseConfigGuard(): Plugin {
  return {
    name: "partner-production-release-config",
    configResolved(config) {
      if (config.command === "build") assertReleaseConfig(config.mode, config.env);
    },
  };
}
