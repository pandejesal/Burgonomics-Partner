import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appConfig } from "@/core/config/env";

/**
 * `GET /admin/ratings` contract.
 *
 * The route is the only partner-facing read of the server-only
 * `order_ratings` collection. These tests pin four things the UI depends on:
 * the Bearer token, the exact query, a validated success mapping, and typed
 * refusals whose message is OUR copy — never the server's body.
 */

const authMocks = vi.hoisted(() => ({
  getToken: vi.fn(),
  firebaseUser: { getIdToken: vi.fn() } as {
    getIdToken: (forceRefresh?: boolean) => Promise<string>;
  } | null,
}));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: {
    getState: () => ({ firebaseUser: authMocks.firebaseUser }),
  },
}));

import {
  AdminRatingsError,
  DEFAULT_RATINGS_LIMIT,
  adminRatingsService,
  fetchBranchRatings,
  parseAdminRatingsResponse,
  ratingsErrorMessage,
} from "./adminRatingsService";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const successPayload = {
  ok: true,
  branchId: "br_surat",
  summary: {
    count: 3,
    averageStars: 4.33,
    distribution: { "1": 0, "2": 0, "3": 1, "4": 0, "5": 2 },
    topTags: [{ tag: "tasty", count: 2 }],
  },
  recent: [
    {
      orderId: "BUR-1001",
      stars: 5,
      tags: ["tasty"],
      comment: "Great burger",
      createdAt: "2026-07-19T12:00:00.000Z",
    },
    {
      orderId: "BUR-1002",
      stars: 4,
      tags: [],
      createdAt: "2026-07-18T12:00:00.000Z",
    },
    { orderId: "BUR-1003", stars: 4, tags: ["tasty"], createdAt: null },
  ],
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  authMocks.getToken.mockReset();
  authMocks.getToken.mockResolvedValue("id-token-123");
  authMocks.firebaseUser = { getIdToken: authMocks.getToken };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("fetchBranchRatings — request shape", () => {
  it("calls the ratings endpoint with the branch id, limit and Firebase Bearer token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(successPayload));

    await fetchBranchRatings({ branchId: "br_surat", limit: 25 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith(`${appConfig.api.baseUrl}/admin/ratings?`)).toBe(true);
    const query = new URL(url).searchParams;
    expect(query.get("branchId")).toBe("br_surat");
    expect(query.get("limit")).toBe("25");
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ Authorization: "Bearer id-token-123" });
    expect(authMocks.getToken).toHaveBeenCalledTimes(1);
  });

  it("sends the documented default limit when the caller omits one", async () => {
    fetchMock.mockResolvedValue(jsonResponse(successPayload));

    await fetchBranchRatings({ branchId: "br_surat" });

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(new URL(url).searchParams.get("limit")).toBe(String(DEFAULT_RATINGS_LIMIT));
  });

  it("refuses to call the API without a signed-in Firebase user", async () => {
    authMocks.firebaseUser = null;

    await expect(fetchBranchRatings({ branchId: "br_surat" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      status: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a blank branch id before any network call (BRANCH_REQUIRED)", async () => {
    await expect(fetchBranchRatings({ branchId: "   " })).rejects.toMatchObject({
      code: "BRANCH_REQUIRED",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchBranchRatings — success mapping", () => {
  it("maps the wire payload into the typed response", async () => {
    fetchMock.mockResolvedValue(jsonResponse(successPayload));

    const result = await adminRatingsService.fetchBranchRatings({ branchId: "br_surat" });

    expect(result).toEqual({
      ok: true,
      branchId: "br_surat",
      summary: {
        count: 3,
        averageStars: 4.33,
        distribution: { "1": 0, "2": 0, "3": 1, "4": 0, "5": 2 },
        topTags: [{ tag: "tasty", count: 2 }],
      },
      recent: [
        {
          orderId: "BUR-1001",
          stars: 5,
          tags: ["tasty"],
          comment: "Great burger",
          createdAt: "2026-07-19T12:00:00.000Z",
        },
        {
          orderId: "BUR-1002",
          stars: 4,
          tags: [],
          createdAt: "2026-07-18T12:00:00.000Z",
        },
        { orderId: "BUR-1003", stars: 4, tags: ["tasty"], createdAt: null },
      ],
    });
  });

  it("drops a row whose stars are not a 1..5 integer instead of coercing it", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...successPayload,
        recent: [
          ...successPayload.recent,
          { orderId: "BUR-BAD", stars: "5", tags: [], createdAt: null },
          { orderId: "BUR-BAD2", stars: 9, tags: [], createdAt: null },
        ],
      }),
    );

    const result = await fetchBranchRatings({ branchId: "br_surat" });
    expect(result.recent.map((rating) => rating.orderId)).toEqual([
      "BUR-1001",
      "BUR-1002",
      "BUR-1003",
    ]);
  });

  it("rejects a structurally broken success body rather than inventing zeroes", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ok: true, branchId: "br_surat", summary: { count: 2 }, recent: [] }),
    );

    await expect(fetchBranchRatings({ branchId: "br_surat" })).rejects.toMatchObject({
      code: "MALFORMED_RESPONSE",
      status: 200,
    });
  });
});

describe("fetchBranchRatings — typed refusals", () => {
  it("maps 401 to UNAUTHORIZED with safe copy and no server text", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: "Unauthorized: Token verification failed or revoked" }, 401),
    );

    const error = await fetchBranchRatings({ branchId: "br_surat" }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(AdminRatingsError);
    expect(error).toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    expect((error as AdminRatingsError).message).toBe(
      "Your session has expired. Sign in again to view ratings.",
    );
    expect((error as AdminRatingsError).message).not.toContain("Token verification");
  });

  it("retries a 401 exactly once with a forced refresh and uses the fresh token", async () => {
    authMocks.getToken.mockResolvedValueOnce("expired").mockResolvedValueOnce("fresh");
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ code: "UNAUTHORIZED" }, 401))
      .mockResolvedValueOnce(jsonResponse(successPayload));

    const result = await fetchBranchRatings({ branchId: "br_surat" });

    expect(result).toMatchObject({ ok: true, branchId: "br_surat" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authMocks.getToken.mock.calls).toEqual([[], [true]]);
    const [, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(firstInit.headers).toMatchObject({ Authorization: "Bearer expired" });
    expect(secondInit.headers).toMatchObject({ Authorization: "Bearer fresh" });
  });

  it("concedes UNAUTHORIZED after a second 401 with no third request", async () => {
    authMocks.getToken.mockResolvedValueOnce("expired").mockResolvedValueOnce("fresh");
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "Token verification failed or revoked" }, 401))
      .mockResolvedValueOnce(jsonResponse({ error: "still unauthorized" }, 401));

    const error = (await fetchBranchRatings({ branchId: "br_surat" }).catch(
      (err: unknown) => err,
    )) as AdminRatingsError;

    expect(error).toBeInstanceOf(AdminRatingsError);
    expect(error).toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    expect(error.message).toBe("Your session has expired. Sign in again to view ratings.");
    expect(error.message).not.toContain("unauthorized");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authMocks.getToken).toHaveBeenCalledTimes(2);
    expect(authMocks.getToken).toHaveBeenLastCalledWith(true);
  });

  it("passes the 403 BRANCH_FORBIDDEN code through so the UI can explain a scope denial", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { code: "BRANCH_FORBIDDEN", error: "Forbidden: branch is outside your assigned branches" },
        403,
      ),
    );

    await expect(fetchBranchRatings({ branchId: "br_other" })).rejects.toMatchObject({
      code: "BRANCH_FORBIDDEN",
      status: 403,
    });
  });

  it("maps a 403 without a typed code to FORBIDDEN, not to the raw body", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: "Forbidden: Insufficient privileges for this operation" }, 403),
    );

    const error = (await fetchBranchRatings({ branchId: "br_surat" }).catch(
      (err: unknown) => err,
    )) as AdminRatingsError;

    expect(error).toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(error.message).not.toContain("Insufficient privileges");
  });

  it("ignores a server code that does not match the status class", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ code: "RATINGS_UNAVAILABLE", error: "nonsense pairing" }, 403),
    );

    await expect(fetchBranchRatings({ branchId: "br_surat" })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
  });

  it("passes the 400 BRANCH_REQUIRED code through", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { code: "BRANCH_REQUIRED", error: "branchId is required: ratings are read one branch at a time" },
        400,
      ),
    );

    await expect(fetchBranchRatings({ branchId: "br_surat" })).rejects.toMatchObject({
      code: "BRANCH_REQUIRED",
      status: 400,
    });
  });

  it("maps a 500 to RATINGS_UNAVAILABLE with a safe message even when the body leaks internals", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          code: "RATINGS_UNAVAILABLE",
          error:
            "Failed to load branch ratings: 9 FAILED_PRECONDITION https://console.firebase.google.com/index",
        },
        500,
      ),
    );

    const error = (await fetchBranchRatings({ branchId: "br_surat" }).catch(
      (err: unknown) => err,
    )) as AdminRatingsError;

    expect(error).toMatchObject({ code: "RATINGS_UNAVAILABLE", status: 500 });
    expect(error.message).toBe("Ratings are temporarily unavailable. Try again shortly.");
    expect(error.message).not.toContain("firebase");
    expect(error.message).not.toContain("FAILED_PRECONDITION");
  });

  it("maps an unreachable backend to NETWORK with safe copy", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    const error = (await fetchBranchRatings({ branchId: "br_surat" }).catch(
      (err: unknown) => err,
    )) as AdminRatingsError;

    expect(error).toMatchObject({ code: "NETWORK", status: null });
    expect(error.message).not.toContain("Failed to fetch");
  });
});

describe("fetchBranchRatings — timeout", () => {
  it("aborts the request after appConfig.api.timeoutMs and reports TIMEOUT", async () => {
    vi.useFakeTimers();
    let seenSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          seenSignal = init.signal ?? undefined;
          init.signal?.addEventListener("abort", () => {
            const abortError = new Error("aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        }),
    );

    const promise = fetchBranchRatings({ branchId: "br_surat" });
    const assertion = expect(promise).rejects.toMatchObject({ code: "TIMEOUT", status: null });

    // Let the token await settle so the request (and its timeout) is live.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(appConfig.api.timeoutMs + 10);
    await assertion;

    expect(seenSignal?.aborted).toBe(true);
  });

  it("clears the timeout on a resolved request (no late abort)", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(jsonResponse(successPayload));

    const result = await fetchBranchRatings({ branchId: "br_surat" });
    expect(result.branchId).toBe("br_surat");
    // The timer was cleared, so advancing past the deadline is a no-op.
    await vi.advanceTimersByTimeAsync(appConfig.api.timeoutMs + 10);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("parseAdminRatingsResponse", () => {
  it("accepts null averageStars and zero counts for an empty branch", () => {
    const parsed = parseAdminRatingsResponse({
      ok: true,
      branchId: "br_empty",
      summary: {
        count: 0,
        averageStars: null,
        distribution: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 },
        topTags: [],
      },
      recent: [],
    });

    expect(parsed.summary.averageStars).toBeNull();
    expect(parsed.recent).toEqual([]);
  });

  it("rejects a payload that is not an object or lacks ok:true", () => {
    expect(() => parseAdminRatingsResponse(null)).toThrow(AdminRatingsError);
    expect(() => parseAdminRatingsResponse([])).toThrow(AdminRatingsError);
    expect(() => parseAdminRatingsResponse({ ok: false })).toThrow(AdminRatingsError);
  });
});

describe("ratingsErrorMessage", () => {
  it("returns safe copy for a typed error and a generic line for anything else", () => {
    expect(ratingsErrorMessage(new AdminRatingsError("TIMEOUT", null))).toBe(
      "The ratings request timed out. Check your connection and try again.",
    );
    expect(ratingsErrorMessage(new Error("raw internals"))).not.toContain("raw internals");
  });
});
