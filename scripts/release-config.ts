import type { Plugin } from "vite";

const PLACEHOLDER_HOST_SUFFIXES = [".example", ".invalid", ".test", ".local"];
const PLACEHOLDER_SUBSTRINGS = ["example", "placeholder", "undefined", "localhost", "changeme"];

/**
 * Production backend identity, in ONE place.
 *
 * The old guard only asked "is this string shaped like a project id?". Both
 * `burgonomics-prod` and the STAGING project `burgonomics-7faa8` are validly
 * shaped, so a production-mode build pointed at staging passed the guard — and
 * the test suite enshrined that as correct. Production now needs an allowlisted
 * id (or an explicit functions URL on the production host), and a known
 * non-production id is refused even when an override is present.
 *
 * R4-F2: the functions-URL override used to bypass the project-id allowlist
 * entirely, so an override plus any other project id (e.g. staging) passed.
 * A configured project id must now always be the allowlisted production id;
 * only an EMPTY id with a valid production functions URL is accepted.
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

/** `https://asia-south1-burgonomics-prod.cloudfunctions.net/...` */
const PRODUCTION_FUNCTIONS_HOST = new RegExp(
  `^${PRODUCTION_FUNCTIONS_REGION}-${PRODUCTION_PROJECT_ID}\\.cloudfunctions\\.net$`,
);

function isKnownNonProductionProjectId(value: string): boolean {
  const lowered = value.trim().toLowerCase();
  return (NON_PRODUCTION_PROJECT_IDS as readonly string[]).includes(lowered);
}

function isProductionFunctionsUrl(value: string): boolean {
  if (isPlaceholder(value)) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && PRODUCTION_FUNCTIONS_HOST.test(url.hostname);
  } catch {
    return false;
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

  const functionsOverride = env.VITE_FUNCTIONS_API_URL?.trim() || "";
  const projectId = env.VITE_FIREBASE_PROJECT_ID?.trim() || "";

  // A known non-production project is refused outright: pointing a production
  // build at the staging Firebase project must not be "fixed" by also setting a
  // production functions URL, because the bundled web SDK config would still
  // authenticate and read/write against staging.
  if (isKnownNonProductionProjectId(projectId)) {
    throw new Error(
      `Production requires VITE_FIREBASE_PROJECT_ID to be the production project id ` +
        `(${PRODUCTION_PROJECT_ID}); ${projectId} is a non-production (staging/demo) project.`,
    );
  }

  if (functionsOverride !== "") {
    if (!isProductionFunctionsUrl(functionsOverride)) {
      throw new Error(
        "Production requires VITE_FUNCTIONS_API_URL with the production Cloud Functions base " +
          `(https://${PRODUCTION_FUNCTIONS_REGION}-${PRODUCTION_PROJECT_ID}.cloudfunctions.net/...; ` +
          `region must be ${PRODUCTION_FUNCTIONS_REGION}), not a staging or other-region host.`,
      );
    }
    // R4-F2: a valid functions override used to switch the project-id check
    // off entirely, so a production bundle could carry a staging (or any
    // other) Firebase web SDK config and merely talk to the production
    // functions host itself. Whenever a project id IS configured it must be
    // the allowlisted production project; only an empty id (override-only
    // configuration) is accepted without it.
    if (projectId !== "" && projectId.toLowerCase() !== PRODUCTION_PROJECT_ID) {
      throw new Error(
        `Production requires VITE_FIREBASE_PROJECT_ID to be the allowlisted production project id ` +
          `(${PRODUCTION_PROJECT_ID}) whenever it is set; got a different project. ` +
          "Leave it empty to rely on VITE_FUNCTIONS_API_URL alone.",
      );
    }
  } else {
    if (isPlaceholderProjectId(projectId)) {
      throw new Error(
        "Production requires VITE_FIREBASE_PROJECT_ID with the real Firebase project id " +
          "(or set VITE_FUNCTIONS_API_URL to the real HTTPS Cloud Functions base).",
      );
    }
    if (projectId.toLowerCase() !== PRODUCTION_PROJECT_ID) {
      throw new Error(
        `Production requires VITE_FIREBASE_PROJECT_ID to be the allowlisted production project id ` +
          `(${PRODUCTION_PROJECT_ID}), got a different project.`,
      );
    }
  }

  const apiBase = env.VITE_API_BASE?.trim() || "";
  if (apiBase !== "" && isPlaceholder(apiBase)) {
    throw new Error(
      "Production requires VITE_API_BASE with a real HTTPS URL (not a placeholder).",
    );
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
