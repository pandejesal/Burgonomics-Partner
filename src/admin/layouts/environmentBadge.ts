import type { AppEnvironment } from "@/core/config/env";

/**
 * W10-R3-F10 — the Control Room header used to print a hardcoded `PROD-A`
 * badge, so every build (local dev included) claimed to be a specific
 * production node. The badge is now derived from the build's own configuration.
 *
 * `prodBuild` is `import.meta.env.PROD`; an environment name of "production"
 * alone is not proof, because the default label is "development" and a bundle
 * can be compiled with a staging env name.
 */
export type EnvironmentBadge = "PROD" | "STAGING" | "DEV";

export function environmentBadge(
  env: AppEnvironment,
  prodBuild: boolean,
): EnvironmentBadge {
  if (env === "production" && prodBuild) return "PROD";
  if (env === "staging") return "STAGING";
  return "DEV";
}
