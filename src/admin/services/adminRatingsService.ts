import { appConfig } from "@/core/config/env";
import { useAuthStore } from "@/stores/authStore";

/**
 * Partner-facing read of `GET /admin/ratings`.
 *
 * The server owns scope and projection: `order_ratings` is server-only, the
 * route is `requireAuth` + staff role, and the payload deliberately carries no
 * `uid` / `customerId`. This module therefore only:
 *
 *  - attaches the signed-in operator's Firebase ID token,
 *  - bounds the request with `appConfig.api.timeoutMs`,
 *  - validates the wire shape before anything reaches the UI,
 *  - maps every refusal to a typed error with OUR safe message, so a server
 *    body (Firestore index URLs, stack text) can never be rendered.
 */

export const RATINGS_ENDPOINT_PATH = "/admin/ratings";
export const DEFAULT_RATINGS_LIMIT = 50;

export type AdminRatingsErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "BRANCH_FORBIDDEN"
  | "ACCOUNT_SUSPENDED"
  | "BRANCH_REQUIRED"
  | "INVALID_BRANCH"
  | "INVALID_LIMIT"
  | "BAD_REQUEST"
  | "RATINGS_UNAVAILABLE"
  | "MALFORMED_RESPONSE"
  | "TIMEOUT"
  | "NETWORK";

/**
 * Client-owned copy. Deliberately independent of the server's `error` field:
 * a 500 body can quote a Firestore index URL, and that must never be shown.
 */
const SAFE_ERROR_MESSAGES: Record<AdminRatingsErrorCode, string> = {
  UNAUTHORIZED: "Your session has expired. Sign in again to view ratings.",
  FORBIDDEN: "Your account is not allowed to read branch ratings.",
  BRANCH_FORBIDDEN: "Your account does not have access to this branch's ratings.",
  ACCOUNT_SUSPENDED: "This account is suspended. Contact a brand owner to restore access.",
  BRANCH_REQUIRED: "Ratings are read one branch at a time — choose a branch.",
  INVALID_BRANCH: "That branch id is not valid for the ratings read.",
  INVALID_LIMIT: "The ratings limit is not a valid number.",
  BAD_REQUEST: "The ratings request was rejected.",
  RATINGS_UNAVAILABLE: "Ratings are temporarily unavailable. Try again shortly.",
  MALFORMED_RESPONSE: "The ratings service returned an unreadable response. Try again.",
  TIMEOUT: "The ratings request timed out. Check your connection and try again.",
  NETWORK: "Could not reach the ratings service. Check your connection and try again.",
};

export class AdminRatingsError extends Error {
  readonly code: AdminRatingsErrorCode;
  /** HTTP status, or null when the failure never reached the server. */
  readonly status: number | null;

  constructor(
    code: AdminRatingsErrorCode,
    status: number | null,
    message: string = SAFE_ERROR_MESSAGES[code],
  ) {
    super(message);
    this.name = "AdminRatingsError";
    this.code = code;
    this.status = status;
  }
}

/** Safe, user-facing copy for any failure raised by this service. */
export function ratingsErrorMessage(error: unknown): string {
  if (error instanceof AdminRatingsError) return error.message;
  return SAFE_ERROR_MESSAGES.RATINGS_UNAVAILABLE;
}

export interface AdminRating {
  orderId: string;
  /** Integer 1..5; the server drops documents that are not. */
  stars: number;
  tags: string[];
  /** Present only when the customer left a non-empty comment. */
  comment?: string;
  /** ISO timestamp, or null when the stored value is unusable. */
  createdAt: string | null;
}

export interface AdminRatingsSummary {
  /** Ratings in the returned window (not a lifetime total). */
  count: number;
  averageStars: number | null;
  distribution: Record<"1" | "2" | "3" | "4" | "5", number>;
  topTags: Array<{ tag: string; count: number }>;
}

export interface AdminRatingsResponse {
  ok: true;
  branchId: string;
  summary: AdminRatingsSummary;
  recent: AdminRating[];
}

export interface FetchBranchRatingsInput {
  branchId: string;
  /** Server clamps to 1..200; absent means the server default. */
  limit?: number;
}

const DISTRIBUTION_KEYS = ["1", "2", "3", "4", "5"] as const;

/**
 * Server codes we echo, per status. The server's own code is honoured only
 * where it agrees with the refusal class — an unexpected pairing collapses to
 * the status-derived code so no unknown label reaches the UI.
 */
const PASSTHROUGH_BY_STATUS: Readonly<Record<number, ReadonlySet<AdminRatingsErrorCode>>> = {
  400: new Set(["BRANCH_REQUIRED", "INVALID_BRANCH", "INVALID_LIMIT"]),
  401: new Set(["UNAUTHORIZED"]),
  403: new Set(["BRANCH_FORBIDDEN", "ACCOUNT_SUSPENDED"]),
  500: new Set(["RATINGS_UNAVAILABLE"]),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCreatedAt(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : raw;
}

function readDistribution(
  raw: unknown,
): Record<"1" | "2" | "3" | "4" | "5", number> | null {
  if (!isRecord(raw)) return null;
  const distribution: Record<"1" | "2" | "3" | "4" | "5", number> = {
    "1": 0,
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
  };
  for (const key of DISTRIBUTION_KEYS) {
    const value = raw[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
    distribution[key] = value;
  }
  return distribution;
}

function readTopTags(raw: unknown): Array<{ tag: string; count: number }> | null {
  if (!Array.isArray(raw)) return null;
  const tags: Array<{ tag: string; count: number }> = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const { tag, count } = entry;
    if (typeof tag !== "string" || tag.trim() === "") continue;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) continue;
    tags.push({ tag: tag.trim(), count });
  }
  return tags;
}

function readRecentRatings(raw: unknown): AdminRating[] | null {
  if (!Array.isArray(raw)) return null;
  const ratings: AdminRating[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const orderId = typeof entry.orderId === "string" ? entry.orderId.trim() : "";
    const stars = entry.stars;
    // A row that cannot be displayed is dropped, not guessed at.
    if (!orderId) continue;
    if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 1 || stars > 5) continue;
    const tags = Array.isArray(entry.tags)
      ? entry.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "")
      : [];
    const rating: AdminRating = {
      orderId,
      stars,
      tags: tags.map((tag) => tag.trim()),
      createdAt: readCreatedAt(entry.createdAt),
    };
    if (typeof entry.comment === "string" && entry.comment.trim() !== "") {
      rating.comment = entry.comment;
    }
    ratings.push(rating);
  }
  return ratings;
}

/**
 * Validates the wire payload. Structural gaps are a refusal, not zeroes: a
 * missing distribution must not render as "0 ratings" over real data.
 */
export function parseAdminRatingsResponse(payload: unknown): AdminRatingsResponse {
  const malformed = () => new AdminRatingsError("MALFORMED_RESPONSE", null);

  if (!isRecord(payload) || payload.ok !== true) throw malformed();

  const branchId = typeof payload.branchId === "string" ? payload.branchId.trim() : "";
  if (!branchId) throw malformed();

  const summary = payload.summary;
  if (!isRecord(summary)) throw malformed();

  const count = summary.count;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) throw malformed();

  const rawAverage = summary.averageStars;
  const averageStars =
    rawAverage === null
      ? null
      : typeof rawAverage === "number" &&
          Number.isFinite(rawAverage) &&
          rawAverage >= 0 &&
          rawAverage <= 5
        ? rawAverage
        : undefined;
  if (averageStars === undefined) throw malformed();

  const distribution = readDistribution(summary.distribution);
  if (!distribution) throw malformed();

  const topTags = readTopTags(summary.topTags);
  if (!topTags) throw malformed();

  const recent = readRecentRatings(payload.recent);
  if (!recent) throw malformed();

  return { ok: true, branchId, summary: { count, averageStars, distribution, topTags }, recent };
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === "AbortError";
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function readServerCode(payload: unknown): AdminRatingsErrorCode | null {
  if (!isRecord(payload)) return null;
  const code = payload.code;
  if (typeof code !== "string") return null;
  return code.trim() as AdminRatingsErrorCode;
}

function codeForStatus(status: number, serverCode: AdminRatingsErrorCode | null): AdminRatingsErrorCode {
  if (serverCode && PASSTHROUGH_BY_STATUS[status]?.has(serverCode)) return serverCode;
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 400) return "BAD_REQUEST";
  if (status >= 500) return "RATINGS_UNAVAILABLE";
  return "BAD_REQUEST";
}

async function readIdToken(forceRefresh = false): Promise<string> {
  const firebaseUser = useAuthStore.getState().firebaseUser;
  if (!firebaseUser) throw new AdminRatingsError("UNAUTHORIZED", null);
  try {
    const token = forceRefresh
      ? await firebaseUser.getIdToken(true)
      : await firebaseUser.getIdToken();
    if (!token) throw new AdminRatingsError("UNAUTHORIZED", null);
    return token;
  } catch (error) {
    if (error instanceof AdminRatingsError) throw error;
    // Token refresh needs the auth backend; a failure here is connectivity,
    // not an authorization verdict.
    throw new AdminRatingsError("NETWORK", null);
  }
}

/** One bounded HTTP attempt; each attempt owns its own deadline. */
async function requestRatings(targetUrl: string, token: string): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), appConfig.api.timeoutMs);

  try {
    return await fetch(targetUrl, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
  } catch (error) {
    throw isAbortError(error)
      ? new AdminRatingsError("TIMEOUT", null)
      : new AdminRatingsError("NETWORK", null);
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchBranchRatings(
  input: FetchBranchRatingsInput,
): Promise<AdminRatingsResponse> {
  const branchId = input.branchId.trim();
  if (!branchId) throw new AdminRatingsError("BRANCH_REQUIRED", null);

  const token = await readIdToken();

  const query = new URLSearchParams({
    branchId,
    limit: String(input.limit ?? DEFAULT_RATINGS_LIMIT),
  });
  const baseUrl = appConfig.api.baseUrl.replace(/\/+$/, "");
  const targetUrl = `${baseUrl}${RATINGS_ENDPOINT_PATH}?${query.toString()}`;

  let response = await requestRatings(targetUrl, token);

  // A stale token is the one refusal worth a second attempt. Refresh exactly
  // once — never loop — and fall through to the same safe payload/status
  // mapping whether the retry succeeds or refuses again.
  if (response.status === 401) {
    const freshToken = await readIdToken(true);
    response = await requestRatings(targetUrl, freshToken);
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw new AdminRatingsError(
      codeForStatus(response.status, readServerCode(payload)),
      response.status,
    );
  }

  if (payload === null) throw new AdminRatingsError("MALFORMED_RESPONSE", response.status);

  try {
    return parseAdminRatingsResponse(payload);
  } catch (error) {
    throw error instanceof AdminRatingsError
      ? new AdminRatingsError(error.code, response.status)
      : new AdminRatingsError("MALFORMED_RESPONSE", response.status);
  }
}

export const adminRatingsService = {
  fetchBranchRatings,
};
