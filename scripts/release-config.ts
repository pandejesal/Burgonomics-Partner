import type { Plugin } from "vite";

const PLACEHOLDER_HOST_SUFFIXES = [".example", ".invalid", ".test", ".local"];
const PLACEHOLDER_SUBSTRINGS = ["example", "placeholder", "undefined", "localhost", "changeme"];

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
  if (functionsOverride !== "") {
    if (isPlaceholder(functionsOverride)) {
      throw new Error(
        "Production requires VITE_FUNCTIONS_API_URL with a real HTTPS Cloud Functions base URL (not a placeholder).",
      );
    }
  } else {
    const projectId = env.VITE_FIREBASE_PROJECT_ID?.trim() || "";
    if (isPlaceholderProjectId(projectId)) {
      throw new Error(
        "Production requires VITE_FIREBASE_PROJECT_ID with the real Firebase project id " +
          "(or set VITE_FUNCTIONS_API_URL to the real HTTPS Cloud Functions base).",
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
