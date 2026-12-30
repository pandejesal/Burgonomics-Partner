import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/authStore";
import { useAppStore } from "@/stores/appStore";
import { db } from "@/config/firebase";
import {
  collection,
  doc,
  getDoc,
  query,
  getDocs,
  orderBy,
  limit,
  where,
  Timestamp,
} from "firebase/firestore";
import type { Customer, Order } from "@/types";
import { resolveOrderReadScope } from "@/utils/branchScope";
import { summarizeCountedSales } from "@/utils/analyticsMath";
import { normalizeOrderDoc } from "@/utils/orderContract";

/**
 * Lifetime spend / order count / AOV under the shared counted-sale rule
 * (Dashboard/Analytics): unpaid online orders, cancelled orders and fully
 * refunded orders never count; partial refunds are netted; cash counts only
 * once completed. The stored customer aggregates are not used — nothing
 * maintains them on order events, so they can include void/unpaid orders.
 */
export function withCountedLifetime(
  customer: Customer,
  orders: readonly Order[],
): Customer {
  const lifetime = summarizeCountedSales(orders);
  return {
    ...customer,
    totalSpend: lifetime.revenue,
    totalOrders: lifetime.orderCount,
    averageOrderValue: lifetime.averageOrderValue,
  };
}

// Loop 39/120: seed CRM fills ONLY an empty directory in DEV builds. Pure
// gate so tests pin it: prod empty stays empty, errors throw in prod.
export function shouldSeedDirectory(
  liveCount: number,
  isDev: boolean,
): boolean {
  return liveCount === 0 && isDev;
}

/**
 * Directory page size. The UI discloses this cap (CustomersPage).
 *
 * Honesty note — what the cap actually windows, per path:
 * - Unfiltered brand-wide: `orderBy("createdAt", "desc")` runs server-side
 *   BEFORE the limit, so this is genuinely the newest 500 overall.
 * - Outlet/city-filtered (global roles) and branch-scoped roles: the query
 *   is per-outlet (`favoriteBranchId ==`, one query each) or per-city
 *   (`favoriteCity ==`), so a quiet outlet is never crowded out of a
 *   brand-wide newest-500 window. firestore.indexes.json has no
 *   favoriteBranchId/favoriteCity + createdAt composite index, so each
 *   per-outlet/per-city limit applies in document-id order BEFORE the
 *   fetched rows are sorted newest-first in memory: the slice is
 *   newest-first among the fetched window, NOT guaranteed newest overall
 *   for that outlet/city. Rows with no favoriteBranchId/favoriteCity are
 *   excluded by the server-side equality when that filter is active.
 */
export const CUSTOMER_DIRECTORY_CAP = 500;

/**
 * Per-query bound for the CRM order recompute fan-out. A single `in` chunk of
 * 10 customer ids never downloads more than 250 order documents. No `orderBy`
 * is added: `where(field, 'in', chunk)` (+ optional `branchId ==`) with `limit`
 * needs NO composite index, and branch-scoped readers lack a
 * branchId+customerId+createdAt index.
 */
export const CUSTOMER_ORDER_CHUNK_LIMIT = 250;

/** Max concurrent chunk `getDocs` calls during the CRM order fan-out. */
export const CUSTOMER_ORDER_QUERY_CONCURRENCY = 8;

/** Disclosure copy for the cap above; CustomersPage should render this. */
export const CUSTOMER_DIRECTORY_CAP_NOTICE =
  "Shows up to 500 profiles. No outlet/city filter: the newest 500 by " +
  "createdAt. Outlet/city filter: queried per outlet/city server-side " +
  "(500 cap per query, in document-id order), then sorted newest-first — " +
  "newest among that window, not guaranteed newest overall.";

/**
 * True when the directory read is capped BEFORE its in-memory newest-first
 * sort, so the rows are not guaranteed to be the newest overall. Only the
 * unfiltered brand-wide path orders by createdAt server-side.
 *
 * `regional_manager` resolves its scope from the `admins` registry at read
 * time; this pure helper cannot see it, so regional is treated as filtered.
 * That renders the notice that is honest in both cases instead of
 * overclaiming "newest 500".
 */
export function customerDirectoryIsFiltered(input: {
  role?: string | null;
  selectedCity?: string | null;
  selectedBranchId?: string | null;
}): boolean {
  if (input.selectedCity && input.selectedCity !== 'all') return true;
  if (input.selectedBranchId && input.selectedBranchId !== 'all') return true;
  return !['brand_owner', 'developer', 'support'].includes(input.role ?? '');
}

function createdAtMillis(customer: Customer): number {
  const value: unknown = customer.createdAt;
  if (value && typeof value === "object" && "toMillis" in value) {
    const toMillis = (value as { toMillis: unknown }).toMillis;
    if (typeof toMillis === "function")
      return (toMillis as () => number).call(value);
  }
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value) || 0;
  return 0;
}

/** Newest-first among an already-fetched (possibly document-id-ordered)
 * window, capped — see the honesty note on CUSTOMER_DIRECTORY_CAP. */
function newestFirstCapped(customers: Customer[]): Customer[] {
  return [...customers]
    .sort((a, b) => createdAtMillis(b) - createdAtMillis(a))
    .slice(0, CUSTOMER_DIRECTORY_CAP);
}

export function useCustomers() {
  const { user } = useAuthStore();
  const { selectedCity, selectedBranchId } = useAppStore();

  const customersQuery = useQuery<{
    customers: Customer[];
    lifetimeDegraded: boolean;
    ordersWindowCapped: boolean;
  }>({
    queryKey: [
      "customers",
      user?.id,
      user?.role,
      user?.branchIds,
      selectedCity,
      selectedBranchId,
    ],
    queryFn: async () => {
      // Outer scope state so the DEV seed fallback below clamps to the same
      // scope (defaults fail-closed for every non-brand-wide role).
      let branchScoped =
        !!user && !["brand_owner", "developer", "support"].includes(user.role);
      let assignedBranchIds: string[] = [];
      try {
        // Branch-scoped roles must never download the whole collection
        // (names/phones/emails/addresses) and filter PII in memory: the
        // scope is a server-side `where` on favoriteBranchId, queried
        // PER OUTLET below (one equality query each) so a quiet outlet
        // sharing a window with busier ones is not starved out. No
        // orderBy here — firestore.indexes.json has no
        // favoriteBranchId+createdAt composite index. HONEST CAP: each
        // per-outlet limit applies in document-id order (Firestore's
        // default) BEFORE the in-memory newest-first sort, so the slice
        // is newest-first among fetched rows only, not newest overall.
        // See CUSTOMER_DIRECTORY_CAP_NOTICE. (The unfiltered brand-wide
        // path below does order by createdAt desc server-side, so its
        // cap is genuinely newest-500.)
        // Loop 39/120: bounded — the customers collection grows without
        // bound; dashboard counts stay exact at real scale under this cap.
        // `regional_manager` is global for outlet SELECTION only
        // (isGlobalRole) — taking the unfiltered path here handed it
        // brand-wide PII. Its only authority is the server-confirmed
        // admins/{uid} registry (self read is rules-allowed), resolved
        // through resolveOrderReadScope like useAnalytics/useOrders:
        // session branchIds and a forged selection can only narrow,
        // never widen, and an empty/unconfirmed registry fails closed.
        const selection =
          selectedBranchId && selectedBranchId !== "all"
            ? selectedBranchId
            : null;
        let registry: unknown = null;
        if (user && user.role === "regional_manager") {
          try {
            const regSnap = await getDoc(doc(db, "admins", user.id));
            registry =
              !regSnap.exists() ||
              regSnap.metadata?.fromCache ||
              regSnap.metadata?.hasPendingWrites
                ? null
                : regSnap.data();
          } catch {
            return { customers: [], lifetimeDegraded: false, ordersWindowCapped: false }; // unresolved scope grants nothing — never fall through unfiltered
          }
        }
        const scope = resolveOrderReadScope(
          user?.role,
          user?.branchIds ?? [],
          selection,
          registry,
        );
        branchScoped = !scope.global;
        assignedBranchIds = branchScoped ? scope.branchIds : [];

        let list: Customer[];
        if (branchScoped) {
          if (assignedBranchIds.length === 0) {
            return { customers: [], lifetimeDegraded: false, ordersWindowCapped: false }; // fail closed, no fetch
          }
          const snaps = await Promise.all(
            assignedBranchIds.map((branchId) =>
              getDocs(
                query(
                  collection(db, "customers"),
                  where("favoriteBranchId", "==", branchId),
                  limit(CUSTOMER_DIRECTORY_CAP),
                ),
              ),
            ),
          );
          const byId = new Map<string, Customer>();
          for (const snap of snaps) {
            for (const d of snap.docs) {
              if (!byId.has(d.id))
                byId.set(d.id, { id: d.id, ...d.data() } as Customer);
            }
          }
          list = newestFirstCapped([...byId.values()]);
        } else if (selection || (selectedCity && selectedCity !== "all")) {
          // Filtered brand-wide read: query server-side per selected
          // outlet (preferred — most specific) or per city, BEFORE any
          // cap. Taking the newest 500 brand-wide first and filtering in
          // memory let a quiet/older outlet appear empty whenever other
          // outlets filled the window. No orderBy: no composite
          // favoriteBranchId/favoriteCity+createdAt index exists, so the
          // per-query limit applies in document-id order and rows are
          // sorted newest-first in memory (see CUSTOMER_DIRECTORY_CAP).
          // The legacy in-memory city/branch filter below still runs as
          // a re-check.
          const customersSnap = await getDocs(
            selection
              ? query(
                  collection(db, "customers"),
                  where("favoriteBranchId", "==", selection),
                  limit(CUSTOMER_DIRECTORY_CAP),
                )
              : query(
                  collection(db, "customers"),
                  where("favoriteCity", "==", selectedCity),
                  limit(CUSTOMER_DIRECTORY_CAP),
                ),
          );
          list = newestFirstCapped(
            customersSnap.docs.map((d) => ({
              id: d.id,
              ...d.data(),
            })) as Customer[],
          );
        } else {
          const customersSnap = await getDocs(
            query(
              collection(db, "customers"),
              orderBy("createdAt", "desc"),
              limit(CUSTOMER_DIRECTORY_CAP),
            ),
          );
          list = customersSnap.docs.map((d) => ({
            id: d.id,
            ...d.data(),
          })) as Customer[];
        }

        // Seed rich CRM data if empty or sparse for live testing — DEV ONLY.
        // Loop 39/120: an empty prod collection must stay empty, never fill
        // with fake people (names/phones/emails/home addresses as live rows).
        // Build-time DEV gate (round-1 idiom from paymentsData.ts): the
        // `shouldSeedDirectory()` helper takes the DEV flag as a call
        // argument, which the bundler cannot fold, so these fixture bytes
        // shipped inside the production chunk. The inline ternary below
        // folds to `[]` in production; DEV seeds exactly as before.
        let seeded = false;
        if (list.length === 0) {
          seeded = true;
          list = import.meta.env.DEV
            ? [
                {
                  id: "cust_01",
                  name: "Aarav Mehta",
                  phone: "+91 98251 12345",
                  email: "aarav.mehta@gmail.com",
                  loyaltyPoints: 420,
                  totalOrders: 18,
                  totalSpend: 4890,
                  averageOrderValue: 271,
                  favoriteBranchId: "branch_surat_01",
                  favoriteBranchName: "Surat Adajan",
                  favoriteCity: "Surat",
                  segment: "VIP",
                  lastOrderDate: "2026-08-23",
                  addresses: [
                    {
                      id: "addr_1",
                      label: "Home",
                      full: "Flat 402, Riverview Apts, Adajan, Surat",
                      lat: 21.195,
                      lng: 72.793,
                      isDefault: true,
                    },
                  ],
                  createdAt: Timestamp.now(),
                },
                {
                  id: "cust_02",
                  name: "Pooja Patel",
                  phone: "+91 99099 87654",
                  email: "pooja.p@outlook.com",
                  loyaltyPoints: 210,
                  totalOrders: 9,
                  totalSpend: 2450,
                  averageOrderValue: 272,
                  favoriteBranchId: "branch_ahmedabad_01",
                  favoriteBranchName: "Ahmedabad SG Highway",
                  favoriteCity: "Ahmedabad",
                  segment: "Regular",
                  lastOrderDate: "2026-08-21",
                  addresses: [
                    {
                      id: "addr_2",
                      label: "Office",
                      full: "Titanium Square, Thaltej, Ahmedabad",
                      lat: 23.052,
                      lng: 72.512,
                      isDefault: true,
                    },
                  ],
                  createdAt: Timestamp.now(),
                },
                {
                  id: "cust_03",
                  name: "Rohan Sharma",
                  phone: "+91 98791 23456",
                  email: "rohan.s@gmail.com",
                  loyaltyPoints: 50,
                  totalOrders: 2,
                  totalSpend: 540,
                  averageOrderValue: 270,
                  favoriteBranchId: "branch_surat_01",
                  favoriteBranchName: "Surat Adajan",
                  favoriteCity: "Surat",
                  segment: "New",
                  lastOrderDate: "2026-08-24",
                  addresses: [
                    {
                      id: "addr_3",
                      label: "Home",
                      full: "G-12, Green City, Vesu, Surat",
                      lat: 21.15,
                      lng: 72.77,
                      isDefault: true,
                    },
                  ],
                  createdAt: Timestamp.now(),
                },
                {
                  id: "cust_04",
                  name: "Neha Kothari",
                  phone: "+91 98240 55678",
                  email: "neha.k@gmail.com",
                  loyaltyPoints: 650,
                  totalOrders: 26,
                  totalSpend: 7890,
                  averageOrderValue: 303,
                  favoriteBranchId: "branch_ahmedabad_01",
                  favoriteBranchName: "Ahmedabad SG Highway",
                  favoriteCity: "Ahmedabad",
                  segment: "VIP",
                  lastOrderDate: "2026-08-22",
                  addresses: [
                    {
                      id: "addr_4",
                      label: "Home",
                      full: "Bodakdev, Ahmedabad",
                      lat: 23.04,
                      lng: 72.52,
                      isDefault: true,
                    },
                  ],
                  createdAt: Timestamp.now(),
                },
                {
                  id: "cust_05",
                  name: "Vikram Joshi",
                  phone: "+91 97234 88990",
                  email: "vikram.j@yahoo.com",
                  loyaltyPoints: 30,
                  totalOrders: 4,
                  totalSpend: 980,
                  averageOrderValue: 245,
                  favoriteBranchId: "branch_surat_01",
                  favoriteBranchName: "Surat Adajan",
                  favoriteCity: "Surat",
                  segment: "At-Risk",
                  lastOrderDate: "2026-07-15",
                  addresses: [
                    {
                      id: "addr_5",
                      label: "Home",
                      full: "Citylight, Surat",
                      lat: 21.17,
                      lng: 72.8,
                      isDefault: true,
                    },
                  ],
                  createdAt: Timestamp.now(),
                },
              ]
            : [];
        }

        // Branch-scoped roles were already narrowed server-side above.
        // Global roles with an outlet/city selection were narrowed
        // server-side per outlet/city above; this in-memory pass is now
        // only a re-check (and a no-op with no filter active).
        if (!branchScoped) {
          // City & Branch Filtering for Brand Owner / Dev / Support / Regional
          if (selectedCity && selectedCity !== "all") {
            list = list.filter(
              (c) =>
                !c.favoriteCity ||
                c.favoriteCity.toLowerCase() === selectedCity.toLowerCase(),
            );
          }

          if (selectedBranchId && selectedBranchId !== "all") {
            list = list.filter(
              (c) =>
                !c.favoriteBranchId || c.favoriteBranchId === selectedBranchId,
            );
          }
        }

        // Recompute spend / order count from each listed customer's fetched
        // orders under the counted-sale rule (see withCountedLifetime) —
        // never the stored aggregates, which nothing maintains on order
        // events. One `in` query per ten customers (Firestore's per-query
        // cap), bounded at CUSTOMER_ORDER_CHUNK_LIMIT (250) docs per query
        // and capped at CUSTOMER_ORDER_QUERY_CONCURRENCY (8) in-flight
        // requests so a 500-profile visit never pulls unbounded all-time
        // order PII or fires 100 simultaneous reads. Without `orderBy` the
        // per-chunk window is document-id order (Firestore's default), not
        // strictly the newest; when ANY chunk fills its 250-doc bound,
        // `ordersWindowCapped` is set so the UI discloses that spend/counts
        // reflect a bounded sample, not complete lifetime totals. The DEV
        // seed above keeps its fixture aggregates. On failure the stored
        // fields are kept and the failure is logged, not hidden behind
        // zeroes.
        // Legacy orders carry `userId` instead of `customerId`, so both
        // fields are queried (normalizeOrderDoc maps userId→customerId);
        // an order matching both queries is counted once via `seen`.
        //
        // ONE `in` group per query. The previous shape ANDed
        // `customerId in (10)` with `branchId in (chunk)`: Firestore rejects
        // an AND of OR groups past 30 disjunctions, so scoped readers with
        // >=4 outlets failed every chunk and silently kept stored aggregates.
        // Now scoped callers iterate outlets one at a time with an equality
        // `branchId == outlet` (not an `in`), keeping disjunctions at <=10
        // while staying provably inside the orders read rules
        // (regionalOrderRead / ownsBranch need the branch constraint in the
        // query). Results are also re-filtered by branch in memory below.
        let lifetimeDegraded = false;
        let ordersWindowCapped = false;
        if (!seeded && list.length > 0) {
          try {
            const byCustomer = new Map<string, Order[]>();
            const ids = list.map((c) => c.id);
            const chunks: string[][] = [];
            for (let i = 0; i < ids.length; i += 10)
              chunks.push(ids.slice(i, i + 10));
            const assignedBranchSet = branchScoped
              ? new Set(assignedBranchIds)
              : null;
            const outletFilters: (string | null)[] = branchScoped
              ? [...assignedBranchIds]
              : [null];
            // Lazy task thunks: nothing fires until its concurrency batch runs.
            const readTasks: Array<() => ReturnType<typeof getDocs>> = [];
            for (const chunk of chunks) {
              for (const field of ["customerId", "userId"] as const) {
                for (const branchId of outletFilters) {
                  readTasks.push(() =>
                    getDocs(
                      query(
                        collection(db, "orders"),
                        where(field, "in", chunk),
                        ...(branchId ? [where("branchId", "==", branchId)] : []),
                        limit(CUSTOMER_ORDER_CHUNK_LIMIT),
                      ),
                    ),
                  );
                }
              }
            }
            const snaps: Array<Awaited<ReturnType<typeof getDocs>>> = [];
            for (
              let i = 0;
              i < readTasks.length;
              i += CUSTOMER_ORDER_QUERY_CONCURRENCY
            ) {
              const batch = await Promise.all(
                readTasks
                  .slice(i, i + CUSTOMER_ORDER_QUERY_CONCURRENCY)
                  .map((run) => run()),
              );
              for (const snap of batch) {
                if (snap.docs.length >= CUSTOMER_ORDER_CHUNK_LIMIT) {
                  ordersWindowCapped = true;
                }
                snaps.push(snap);
              }
            }
            const seen = new Set<string>();
            for (const snap of snaps) {
              for (const d of snap.docs) {
                const raw = d.data() as Record<string, any>;
                const order = normalizeOrderDoc(d.id, raw);
                // Scoped callers: drop any order outside assigned outlets
                // (defense in depth behind the per-outlet equality query).
                if (
                  assignedBranchSet &&
                  !(order.branchId && assignedBranchSet.has(order.branchId))
                )
                  continue;
                if (d.id) {
                  if (seen.has(d.id)) continue;
                  seen.add(d.id);
                }
                const cid =
                  order.customerId ||
                  String(raw.customerId ?? raw.userId ?? "");
                if (!cid) continue;
                const bucket = byCustomer.get(cid) ?? [];
                bucket.push(order);
                byCustomer.set(cid, bucket);
              }
            }
            list = list.map((c) =>
              withCountedLifetime(c, byCustomer.get(c.id) ?? []),
            );
          } catch (err) {
            lifetimeDegraded = true;
            console.warn(
              "Customer lifetime recompute failed, keeping stored aggregates:",
              err,
            );
          }
        }

        return { customers: list, lifetimeDegraded, ordersWindowCapped };
      } catch (err) {
        // Production must surface the error, not mask it with fake customers
        // (Runbook §8). Dev keeps the rich seed CRM for offline work.
        if (!import.meta.env.DEV) throw err;
        console.warn("Error fetching customers, returning rich seed CRM:", err);
        // Build-time DEV gate (round-1 idiom): the ternary folds to `[]` in
        // production so these fixture bytes never reach `dist`. DEV behaviour
        // (rich seed CRM on read failure) is unchanged.
        let list: Customer[] = import.meta.env.DEV
          ? [
              {
                id: "cust_01",
                name: "Aarav Mehta",
                phone: "+91 98251 12345",
                email: "aarav.mehta@gmail.com",
                loyaltyPoints: 420,
                totalOrders: 18,
                totalSpend: 4890,
                averageOrderValue: 271,
                favoriteBranchId: "branch_surat_01",
                favoriteBranchName: "Surat Adajan",
                favoriteCity: "Surat",
                segment: "VIP",
                lastOrderDate: "2026-08-23",
                addresses: [],
                createdAt: Timestamp.now(),
              },
              {
                id: "cust_02",
                name: "Pooja Patel",
                phone: "+91 99099 87654",
                email: "pooja.p@outlook.com",
                loyaltyPoints: 210,
                totalOrders: 9,
                totalSpend: 2450,
                averageOrderValue: 272,
                favoriteBranchId: "branch_surat_01",
                favoriteBranchName: "Surat Adajan",
                favoriteCity: "Surat",
                segment: "Regular",
                lastOrderDate: "2026-08-20",
                addresses: [],
                createdAt: Timestamp.now(),
              },
              {
                id: "cust_03",
                name: "Rahul Shah",
                phone: "+91 98980 43210",
                email: "rahul.shah@gmail.com",
                loyaltyPoints: 85,
                totalOrders: 3,
                totalSpend: 820,
                averageOrderValue: 273,
                favoriteBranchId: "branch_ahmedabad_01",
                favoriteBranchName: "Ahmedabad SG Highway",
                favoriteCity: "Ahmedabad",
                segment: "New",
                lastOrderDate: "2026-08-24",
                addresses: [],
                createdAt: Timestamp.now(),
              },
              {
                id: "cust_04",
                name: "Neha Kapoor",
                phone: "+91 91234 56789",
                email: "neha.k@gmail.com",
                loyaltyPoints: 650,
                totalOrders: 26,
                totalSpend: 7890,
                averageOrderValue: 303,
                favoriteBranchId: "branch_ahmedabad_01",
                favoriteBranchName: "Ahmedabad SG Highway",
                favoriteCity: "Ahmedabad",
                segment: "VIP",
                lastOrderDate: "2026-08-22",
                addresses: [],
                createdAt: Timestamp.now(),
              },
            ]
          : [];

        // Guarded DEV-only: production rethrows above (`if (!DEV) throw`),
        // so this branch path is unreachable in prod builds — the explicit
        // DEV gate keeps the bundler from shaping it into live code paths
        // and makes the reachability honest. Registry/session scope only —
        // regional session branchIds are never trusted here, and an empty
        // scope fails closed to [].
        if (import.meta.env.DEV && branchScoped) {
          return {
            customers: list.filter(
              (c) =>
                !!c.favoriteBranchId &&
                assignedBranchIds.includes(c.favoriteBranchId),
            ),
            lifetimeDegraded: false,
            ordersWindowCapped: false,
          };
        }

        if (selectedCity && selectedCity !== "all") {
          list = list.filter(
            (c) =>
              !c.favoriteCity ||
              c.favoriteCity.toLowerCase() === selectedCity.toLowerCase(),
          );
        }

        return { customers: list, lifetimeDegraded: false, ordersWindowCapped: false };
      }
    },
    enabled: !!user,
  });

  return {
    ...customersQuery,
    data: customersQuery.data?.customers,
    lifetimeDegraded: customersQuery.data?.lifetimeDegraded ?? false,
    ordersWindowCapped: customersQuery.data?.ordersWindowCapped ?? false,
  };
}
