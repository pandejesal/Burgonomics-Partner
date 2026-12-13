import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { EmptyState, FailureFeedbackState } from "../components/FeedbackStates";
import { useAuthStore } from "@/stores/authStore";
import { useBranches } from "@/hooks/useBranches";
import { isBrandRole } from "@/core/auth/routePolicy";
import {
  AdminRatingsError,
  adminRatingsService,
  ratingsErrorMessage,
  type AdminRatingsResponse,
} from "../services/adminRatingsService";

/**
 * Guest ratings for one branch.
 *
 * Scope rules mirrored from the server (`ratingsReadService.resolveRatingsBranch`):
 * a scoped role reads the branch(es) it holds, a brand admin may read any branch
 * but MUST name one — v1 does not aggregate across branches, so an implicit
 * choice would show one outlet's scores as another's.
 *
 * The payload carries no customer identity by design; this page renders only
 * the allowlisted fields (orderId, stars, tags, comment, createdAt).
 */

const BRANCH_SELECT_ID = "ratings-branch";
const BRANCH_HINT_ID = "ratings-branch-hint";
/** Newest N ratings per branch; the server clamps to 1..200. */
export const RATINGS_PAGE_LIMIT = 50;

export interface BranchOption {
  id: string;
  label: string;
}

type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: AdminRatingsResponse }
  | { status: "error"; error: AdminRatingsError };

/**
 * Branch choices for the selector.
 *
 * - Scoped roles: their own `branchIds` (the server refuses anything else).
 * - Brand roles: the branch directory, because their `branchIds` is empty by
 *   design; only fall back to `branchIds` when the directory has not loaded.
 */
export function ratingsBranchOptions(
  branches: ReadonlyArray<{ id: string; name?: string }>,
  branchIds: readonly string[],
  brandRole: boolean,
): BranchOption[] {
  const names = new Map(branches.map((branch) => [branch.id, (branch.name ?? "").trim()]));
  const source = brandRole && branches.length > 0 ? branches.map((branch) => branch.id) : branchIds;

  const seen = new Set<string>();
  const options: BranchOption[] = [];
  for (const id of source) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = names.get(id) ?? "";
    options.push({ id, label: name || id });
  }
  return options;
}

function formatRatingDate(createdAt: string | null): string {
  if (!createdAt) return "Date unavailable";
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function RatingsLoadingSkeleton() {
  return (
    <div role="status" className="space-y-6">
      <span className="sr-only">Loading ratings</span>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3" aria-hidden="true">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="h-32 animate-pulse rounded-[20px] border border-gray-100 bg-white dark:border-gray-800 dark:bg-[#1A1A1A]"
          />
        ))}
      </div>
      <div
        className="h-40 animate-pulse rounded-[20px] border border-gray-100 bg-white dark:border-gray-800 dark:bg-[#1A1A1A]"
        aria-hidden="true"
      />
    </div>
  );
}

/** Stars stay visual; the score itself is real text for assistive tech. */
function StarScore({ stars }: { stars: number }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="font-mono text-sm tracking-widest text-accent dark:text-accent-light"
      >
        {"★".repeat(stars)}
        {"☆".repeat(5 - stars)}
      </span>
      <span className="sr-only">{stars} out of 5</span>
    </span>
  );
}

/** The wire parser keeps duplicate rows/tags; render each identity once. */
function uniqueRecentRatings(
  recent: AdminRatingsResponse["recent"],
): AdminRatingsResponse["recent"] {
  const seen = new Set<string>();
  return recent.filter((rating) => {
    if (seen.has(rating.orderId)) return false;
    seen.add(rating.orderId);
    return true;
  });
}

function uniqueTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}

function mergedTopTags(
  entries: AdminRatingsResponse["summary"]["topTags"],
): AdminRatingsResponse["summary"]["topTags"] {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.tag, (counts.get(entry.tag) ?? 0) + entry.count);
  return [...counts].map(([tag, count]) => ({ tag, count }));
}

function RatingsReport({ data }: { data: AdminRatingsResponse }) {
  const { summary } = data;
  const recent = uniqueRecentRatings(data.recent);
  const topTags = mergedTopTags(summary.topTags);

  if (summary.count === 0 && recent.length === 0) {
    return (
      <EmptyState
        title="No ratings for this branch yet"
        description="Guest ratings appear here after customers rate an order from this outlet."
      />
    );
  }

  const distributionRows = (["5", "4", "3", "2", "1"] as const).map((key) => {
    const count = summary.distribution[key];
    const percent = summary.count > 0 ? Math.round((count / summary.count) * 100) : 0;
    return { stars: Number(key), count, percent };
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <AdminCard className="space-y-1">
          <span className="block text-[9px] font-black uppercase tracking-widest text-gray-400">
            Average rating
          </span>
          <span className="block break-words text-3xl font-black font-mono tracking-tight text-gray-900 dark:text-white">
            {summary.averageStars === null ? "No ratings yet" : summary.averageStars.toFixed(1)}
          </span>
          <span className="block text-[10px] font-medium text-gray-400">
            {summary.averageStars === null ? "No stars recorded in this window" : "Out of 5 stars"}
          </span>
        </AdminCard>

        <AdminCard className="space-y-1">
          <span className="block text-[9px] font-black uppercase tracking-widest text-gray-400">
            Ratings counted
          </span>
          <span className="block text-3xl font-black font-mono tracking-tight text-gray-900 dark:text-white">
            {summary.count}
          </span>
          <span className="block text-[10px] font-medium text-gray-400">
            Most recent {summary.count} rating{summary.count === 1 ? "" : "s"} returned for this
            branch, not a lifetime total.
          </span>
        </AdminCard>

        <AdminCard title="Star distribution" subtitle="Counts within the returned window">
          <ul aria-label="Star distribution" className="space-y-2">
            {distributionRows.map((row) => (
              <li key={row.stars}>
                <div className="flex items-center justify-between gap-3 text-[11px] font-bold text-gray-500 dark:text-gray-400">
                  <span>
                    {row.stars} star{row.stars === 1 ? "" : "s"}
                  </span>
                  <span>
                    {row.count}{" "}
                    <span className="font-mono text-gray-400">({row.percent}%)</span>
                  </span>
                </div>
                <div
                  className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"
                  aria-hidden="true"
                >
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${row.percent}%` }}
                  />
                </div>
                <span className="sr-only">
                  {row.stars} stars: {row.count} ratings, {row.percent} percent of this window
                </span>
              </li>
            ))}
          </ul>
        </AdminCard>
      </div>

      <AdminCard title="What guests mention" subtitle="Tags attached to the returned ratings">
        {topTags.length === 0 ? (
          <p className="text-xs font-medium text-gray-400">
            No tags were attached to these ratings.
          </p>
        ) : (
          <ul aria-label="Most mentioned tags" className="flex flex-wrap gap-2">
            {topTags.map((entry) => (
              <li
                key={entry.tag}
                className="rounded-full border border-gray-200 px-3 py-1 text-[11px] font-bold text-gray-700 dark:border-gray-800 dark:text-gray-300"
              >
                {entry.tag} <span className="font-mono text-gray-400">({entry.count})</span>
              </li>
            ))}
          </ul>
        )}
      </AdminCard>

      <AdminCard
        title="Recent ratings"
        subtitle={`Newest ratings for this branch (${recent.length} shown)`}
      >
        {recent.length === 0 ? (
          <p className="text-xs font-medium text-gray-400">
            No individual ratings were returned for this window.
          </p>
        ) : (
          <ul aria-label="Recent ratings" className="divide-y divide-gray-100 dark:divide-gray-800">
            {recent.map((rating) => (
              <li key={rating.orderId} className="space-y-2 py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StarScore stars={rating.stars} />
                    <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                      {formatRatingDate(rating.createdAt)}
                    </span>
                  </div>
                  <Link
                    to={`/orders/${encodeURIComponent(rating.orderId)}`}
                    className="rounded text-[11px] font-bold text-primary hover:underline focus:outline-none focus:ring-2 focus:ring-primary/30 dark:text-emerald-400"
                  >
                    Order {rating.orderId}
                  </Link>
                </div>

                {uniqueTags(rating.tags).length > 0 && (
                  <ul
                    aria-label={`Tags for order ${rating.orderId}`}
                    className="flex flex-wrap gap-1.5"
                  >
                    {uniqueTags(rating.tags).map((tag) => (
                      <li
                        key={tag}
                        className="rounded-full bg-gray-50 px-2 py-0.5 text-[10px] font-bold text-gray-500 dark:bg-gray-900 dark:text-gray-400"
                      >
                        {tag}
                      </li>
                    ))}
                  </ul>
                )}

                {rating.comment && (
                  // React escapes text: a comment is shown verbatim, never as HTML.
                  <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-gray-600 dark:text-gray-300">
                    {rating.comment}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </AdminCard>
    </div>
  );
}

export const AdminRatingsPage: React.FC = () => {
  const { user } = useAuthStore();
  const { branches, isLoading: branchesLoading } = useBranches();

  const branchIds = user?.branchIds ?? [];
  const brandRole = isBrandRole(user?.role);

  const options = useMemo(
    () => ratingsBranchOptions(branches, branchIds, brandRole),
    [branches, branchIds, brandRole],
  );

  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>({ status: "idle" });
  const autoSelectedRef = useRef(false);
  const errorRegionRef = useRef<HTMLDivElement>(null);
  const reportHeadingRef = useRef<HTMLHeadingElement>(null);
  const errorShownRef = useRef(false);
  const recoveryFocusRef = useRef(false);

  // A single reachable branch needs no choice. A brand admin gets the whole
  // directory and must pick one; preselecting the first outlet would attribute
  // one branch's scores to another.
  useEffect(() => {
    if (autoSelectedRef.current) return;
    if (selectedBranchId !== "") {
      autoSelectedRef.current = true;
      return;
    }
    if (options.length === 1) {
      autoSelectedRef.current = true;
      setSelectedBranchId(options[0].id);
    }
  }, [options, selectedBranchId]);

  // Declared after auto-select so its reset is not overwritten in the same
  // commit. A revoked/deleted branch must not stay selected (the select
  // would show blank while stale data loads); clearing lets a sole
  // replacement branch auto-select on the next commit. Skip while the
  // branch directory is still loading (brand options are transiently empty).
  useEffect(() => {
    if (branchesLoading || selectedBranchId === "") return;
    if (options.some((option) => option.id === selectedBranchId)) return;
    autoSelectedRef.current = false;
    setSelectedBranchId("");
  }, [branchesLoading, options, selectedBranchId]);

  useEffect(() => {
    if (!selectedBranchId) {
      setLoadState({ status: "idle" });
      return;
    }
    let active = true;
    setLoadState({ status: "loading" });

    adminRatingsService
      .fetchBranchRatings({ branchId: selectedBranchId, limit: RATINGS_PAGE_LIMIT })
      .then((data) => {
        if (active) setLoadState({ status: "ready", data });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLoadState({
          status: "error",
          error:
            error instanceof AdminRatingsError
              ? error
              : new AdminRatingsError("NETWORK", null),
        });
      });

    // A branch switch or retry supersedes this request; its late answer is
    // dropped rather than rendered under the new branch.
    return () => {
      active = false;
    };
  }, [selectedBranchId, retryCount]);

  // role=alert announces the failure but does not move focus; a keyboard user
  // would otherwise be left on the branch selector. Move to the alert once per
  // failure, then to the report heading once a retry recovers.
  useEffect(() => {
    if (loadState.status === "error") {
      if (!errorShownRef.current) {
        errorShownRef.current = true;
        recoveryFocusRef.current = false;
        errorRegionRef.current?.focus();
      }
      return;
    }
    if (loadState.status === "loading") {
      // A load started from an error owns focus: recovery or the next failure.
      recoveryFocusRef.current = errorShownRef.current;
      errorShownRef.current = false;
      return;
    }
    // A retried promise can resolve before the loading state is ever painted,
    // so a recovery is signalled by either ref.
    if (loadState.status === "ready" && (errorShownRef.current || recoveryFocusRef.current)) {
      errorShownRef.current = false;
      recoveryFocusRef.current = false;
      reportHeadingRef.current?.focus();
    }
    if (loadState.status === "idle") {
      errorShownRef.current = false;
      recoveryFocusRef.current = false;
    }
  }, [loadState]);

  const branchHint =
    options.length === 0
      ? branchesLoading
        ? "Loading the branch list…"
        : "No branch is assigned to this account, so ratings cannot be read."
      : selectedBranchId === ""
        ? "Choose a branch to read its ratings. Brand accounts read one branch at a time."
        : "Ratings are read one branch at a time.";

  return (
    <div className="space-y-6 font-sans text-xs">
      <PageHeader
        title="Guest Ratings & Feedback"
        description="Per-branch star scores, tag mentions and recent comments from customers. No customer identity is included in this read."
        breadcrumbs={[{ label: "Ratings" }]}
      />

      <div className="max-w-md">
        <label
          htmlFor={BRANCH_SELECT_ID}
          className="block text-[10px] font-black uppercase tracking-widest text-gray-400"
        >
          Branch
        </label>
        <select
          id={BRANCH_SELECT_ID}
          value={selectedBranchId}
          disabled={options.length === 0}
          aria-describedby={BRANCH_HINT_ID}
          onChange={(event) => setSelectedBranchId(event.target.value)}
          className="mt-1.5 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-bold text-gray-800 focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:bg-gray-50 disabled:text-gray-400 dark:border-gray-800 dark:bg-[#1A1A1A] dark:text-gray-200"
        >
          <option value="">Select a branch…</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
        <p id={BRANCH_HINT_ID} className="mt-1.5 text-[11px] font-medium text-gray-400">
          {branchHint}
        </p>
      </div>

      {loadState.status === "idle" && (
        <AdminCard>
          <p role="status" className="text-sm font-bold text-gray-500 dark:text-gray-400">
            {options.length > 0
              ? "Select a branch to view its ratings."
              : branchesLoading
                ? "Loading the branch list…"
                : "No branch is available to read."}
          </p>
          <p className="mt-1.5 text-xs font-medium text-gray-400">
            A branch is required before this screen can read ratings.
          </p>
        </AdminCard>
      )}

      {loadState.status === "loading" && <RatingsLoadingSkeleton />}

      {loadState.status === "error" && (
        <div role="alert" ref={errorRegionRef} tabIndex={-1}>
          <FailureFeedbackState
            title="Ratings could not be loaded"
            description={ratingsErrorMessage(loadState.error)}
            onRetry={() => setRetryCount((count) => count + 1)}
          />
        </div>
      )}

      {loadState.status === "ready" && (
        <>
          <h2 id="ratings-report-heading" ref={reportHeadingRef} tabIndex={-1} className="sr-only">
            Ratings report for {loadState.data.branchId}
          </h2>
          <RatingsReport data={loadState.data} />
        </>
      )}
    </div>
  );
};

export default AdminRatingsPage;
