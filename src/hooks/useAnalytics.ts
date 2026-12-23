import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { db } from '@/config/firebase';
import {
  collection,
  doc,
  getDoc,
  query,
  where,
  limit,
  getDocs,
  orderBy,
  startAfter,
  Timestamp,
} from 'firebase/firestore';
import { subDays } from 'date-fns';
import { fetchAliasedStoreOrders, normalizeOrderDoc } from '@/utils/orderContract';
import {
  billableOrders,
  isCompletedOrder,
  isCountedSaleOrder,
  istDayKey,
  istDayRange,
  istHourOfDay,
  istMonthKey,
  orderNetEarnings,
  orderPaymentChannel,
  startOfIstDay,
  startOfIstMonth,
  startOfIstWeek,
  summarizeCountedSales,
  summarizeOrderRevenue,
} from '@/utils/analyticsMath';
import {
  chunkOrderBranchIds,
  isGlobalRole,
  resolveOrderReadScope,
  resolveScopedBranchIds,
} from '@/utils/branchScope';
import { fetchOrdersForBranchChunks } from '@/utils/analyticsOrders';

/**
 * Brand-wide outlet directory read: Firestore pages of this size, followed by
 * startAfter until exhausted. MAX_BRANCH_PAGES bounds the read (1000 outlets);
 * hitting the bound is disclosed in `warnings`, never silent.
 */
export const BRANCH_PAGE_SIZE = 100;
export const MAX_BRANCH_PAGES = 10;

export interface DailyRevenue {
  date: string;
  revenue: number;
  orders: number;
}

export interface TopItem {
  name: string;
  category: string;
  quantity: number;
  revenue: number;
  image?: string;
  isVeg: boolean;
}

export interface BranchStats {
  branchId: string;
  branchName: string;
  city: string;
  orders: number;
  revenue: number;
  /** Branch earnings from gateway-paid orders (net of courier fee). */
  razorpayRevenue: number;
  razorpayOrders: number;
  /** Counter/cash earnings collected at the outlet (completed orders only). */
  cashRevenue: number;
  cashOrders: number;
  /** In-progress counter orders: a receivable, never earned yet. */
  cashPendingOrders: number;
  /** Completed counter-UPI sales, separate from cash. */
  counterUpiRevenue: number;
  counterUpiOrders: number;
  unpaidOrders: number;
  averageOrderValue: number;
  linkedAccountId: string;
  linkedStatus: 'active' | 'pending' | 'verified' | 'retired';
  deliveryOrders: number;
  takeawayOrders: number;
  dineinOrders: number;
}

export interface HourlyRushData {
  hour: number;
  label: string;
  orders: number;
  revenue: number;
  avgPrepMinutes: number;
  isPeak: boolean;
}

export interface ChannelStat {
  channel: 'delivery' | 'takeaway' | 'dinein';
  label: string;
  orders: number;
  revenue: number;
  percentage: number;
  avgTicket: number;
}

export interface LogisticsSummary {
  deliveryFeesCollected: number;
  porterIncurredCost: number;
  netMargin: number;
  totalDeliveryTrips: number;
  avgDeliveryDistanceKm: number;
}

export interface AnalyticsResult {
  period: 'week' | 'month' | 'year';
  totalRevenue: number;
  totalOrders: number;
  averageOrderValue: number;
  razorpayRevenue: number;
  razorpayOrders: number;
  cashRevenue: number;
  cashOrders: number;
  cashPendingOrders: number;
  /** Counter-UPI earnings are not cash; optional for older fixtures. */
  counterUpiRevenue?: number;
  counterUpiOrders?: number;
  unpaidOrders: number;
  dailyRevenue: DailyRevenue[];
  topItems: TopItem[];
  branchStats: BranchStats[];
  hourlyRush: HourlyRushData[];
  fulfillmentBreakdown: ChannelStat[];
  logistics: LogisticsSummary;
  /** Data sources that failed — numbers below may be partial. Never silent. */
  warnings: string[];
  /**
   * True when any `orders` page hit its bound (`ORDER_CAP`). The figures are a
   * window, not the full period — surfaced instead of presented as complete.
   */
  windowCapped: boolean;
}

export function useAnalytics(period: 'week' | 'month' | 'year' = 'month') {
  const { user } = useAuthStore();
  const { selectedBranchId, selectedCity } = useAppStore();
  // Branch assignment is part of the identity of this report: a reassignment
  // under the same uid/role must not keep serving the OLD scope's entry.
  const branchAssignmentKey = Array.isArray(user?.branchIds)
    ? [...new Set(user.branchIds)].sort().join(',')
    : '';

  return useQuery<AnalyticsResult>({
    queryKey: [
      'analytics',
      user?.id,
      user?.role,
      branchAssignmentKey,
      selectedBranchId,
      selectedCity,
      period,
    ],
    queryFn: async (): Promise<AnalyticsResult> => {
      if (!user) throw new Error('Not authenticated');

      const warnings: string[] = [];
      // The role THIS report runs under: the RENDER-captured identity, which is
      // what the query key pins. Not `getState()` — the rest of this queryFn
      // builds its scope from the same closure, and a live role read could pair
      // a new role with an old scope, widening the privileged alias read.
      // `isGlobalRole` is a SELECTION test, never an order-access proof, so it
      // is not used here.
      const readRole = user?.role ?? null;
      let branchIds: string[] = [];
      // Filled ONLY from real branch documents (directory or scoped getDoc).
      // The old hardcoded Surat/Ahmedabad seeds named outlets that might not
      // exist and put a fabricated city beside their orders.
      const branchMeta: Record<
        string,
        { name: string; city: string }
      > = {};

      // Empty, honest result for fail-closed scopes (assigned branches
      // missing) — never unfiltered brand-wide numbers for a scoped role.
      const emptyResult = (warning: string | string[]): AnalyticsResult => {
        return {
          period,
          totalRevenue: 0,
          totalOrders: 0,
          averageOrderValue: 0,
          razorpayRevenue: 0,
          razorpayOrders: 0,
          cashRevenue: 0,
          cashOrders: 0,
          cashPendingOrders: 0,
          counterUpiRevenue: 0,
          counterUpiOrders: 0,
          unpaidOrders: 0,
          dailyRevenue: [],
          topItems: [],
          branchStats: [],
          hourlyRush: [],
          fulfillmentBreakdown: [],
          logistics: {
            deliveryFeesCollected: 0,
            porterIncurredCost: 0,
            netMargin: 0,
            totalDeliveryTrips: 0,
            avgDeliveryDistanceKm: 0,
          },
          warnings: Array.isArray(warning) ? warning : [warning],
          windowCapped: false,
        };
      };

      // Scope resolution — branch_owner/branch_staff are CLAMPED to their
      // assigned branches. The old code read selectedBranchId straight from
      // localStorage (user-writable!) before any role check, so a forged
      // selection handed any branch owner the whole brand's revenue and
      // fee statement; and an unassigned scoped role fell through to an
      // unfiltered all-outlets read. resolveScopedBranchIds fails closed.
      if (!isGlobalRole(user.role)) {
        branchIds = resolveScopedBranchIds(user, selectedBranchId);
        if (branchIds.length === 0) {
          return emptyResult(
            'No branches are assigned to your account — analytics are scoped to your outlets.'
          );
        }
      }

      try {
        if (user.role === 'regional_manager') {
          // Regional managers are REGISTRY-scoped: the ONLY authority is the
          // server-confirmed admins/{uid} row (self read is rules-allowed),
          // resolved through the same resolveOrderReadScope contract as
          // useOrders. Session cityIds grant nothing — the backend mirrors
          // assigned cities into the registry's branchIds, so a forged or
          // stale localStorage `selectedBranchId` can only narrow, never
          // widen. An empty registry is a denial, never a city-wide set.
          let registry: unknown = null;
          try {
            const regSnap = await getDoc(doc(db, 'admins', user.id));
            registry = regSnap.exists() ? regSnap.data() : null;
          } catch {
            return emptyResult(
              'Could not resolve your outlet scope - analytics are not shown.'
            );
          }
          const scope = resolveOrderReadScope(
            user.role,
            user.branchIds ?? [],
            selectedBranchId && selectedBranchId !== 'all' ? selectedBranchId : null,
            registry,
          );
          branchIds = [...scope.branchIds];
          if (branchIds.length === 0) {
            // Mirrors useTickets: an unprovisioned registry is a denial, never
            // an unfiltered all-outlets read.
            return emptyResult(
              'Scope not provisioned for this account - analytics are scoped to your assigned outlets.'
            );
          }
        } else if (isGlobalRole(user.role)) {
          if (selectedBranchId && selectedBranchId !== 'all') {
            branchIds = [selectedBranchId];
          } else if (['brand_owner', 'developer', 'support'].includes(user.role)) {
            // Every outlet matters: a single limit(100) silently dropped the
            // 101st branch, and its orders were then filtered out in memory as
            // if the outlet did not exist. Page until exhausted with the same
            // document-id order (startAfter needs the matching orderBy), and
            // disclose a read that stops at the page bound instead of showing
            // a partial brand as complete.
            let lastBranchDoc: unknown = null;
            for (let page = 0; page < MAX_BRANCH_PAGES; page += 1) {
              const branchesSnap = await getDocs(
                query(
                  collection(db, 'branches'),
                  orderBy('__name__'),
                  ...(lastBranchDoc ? [startAfter(lastBranchDoc)] : []),
                  limit(BRANCH_PAGE_SIZE)
                )
              );
              branchesSnap.docs.forEach((d) => {
                branchIds.push(d.id);
                const data = d.data();
                branchMeta[d.id] = {
                  name: data.name || d.id,
                  city: data.city || '',
                };
              });
              if (branchesSnap.docs.length < BRANCH_PAGE_SIZE) break;
              lastBranchDoc = branchesSnap.docs[branchesSnap.docs.length - 1];
              if (page === MAX_BRANCH_PAGES - 1) {
                warnings.push(
                  `Outlet list truncated at ${MAX_BRANCH_PAGES * BRANCH_PAGE_SIZE} outlets - figures may exclude some outlets.`
                );
              }
            }
          }
        }
      } catch (err) {
        console.warn('Error querying branches for analytics:', err);
        // Fail CLOSED for every role whose scope needed this read: an
        // unresolved scope must never fall through to an unfiltered,
        // all-outlets orders read. Brand-wide roles are the only exception
        // (their empty scope genuinely means "all outlets").
        if (user.role === 'regional_manager' || !isGlobalRole(user.role)) {
          return emptyResult('Could not resolve your outlet scope - analytics are not shown.');
        }
        warnings.push('Branch list failed to load — figures cover all outlets.');
      }

      // Scoped roles (branch_owner/staff) did not read branch docs above; their
      // outlet NAMES are needed to label the per-branch report. Rules allow a
      // member to read their own branch. Commercial terms are NEVER read from
      // the branch directory (brand-only, via `branch_secrets`).
      try {
        const missing = branchIds.filter((id) => !branchMeta[id]).slice(0, 100);
        if (missing.length > 0) {
          const snaps = await Promise.all(missing.map((id) => getDoc(doc(db, 'branches', id))));
          snaps.forEach((snap, idx) => {
            if (!snap.exists()) return;
            const data = snap.data();
            branchMeta[missing[idx]] = {
              name: data.name || missing[idx],
              city: data.city || '',
            };
          });
        }
      } catch {
        warnings.push('Branch details could not be loaded — outlet labels may be missing.');
      }

      // The city switcher is a real scope dimension: useOrders and the customer
      // directory apply it. Analytics resolves a BRANCH set first, so narrow
      // that set to outlets whose branch document records the selected city.
      // An empty match is an explicit empty report with a warning - never a
      // silent fall-through, because `branchIds.length === 0` below means
      // "read every outlet".
      const cityFilter = selectedCity && selectedCity !== 'all' ? selectedCity.trim() : '';
      if (cityFilter) {
        if (branchIds.length === 0) {
          return emptyResult([
            ...warnings,
            `City filter "${cityFilter}" cannot be applied because no outlets were resolved - analytics are not shown.`,
          ]);
        }
        const wantedCity = cityFilter.toLowerCase();
        const cityBranchIds = branchIds.filter(
          (id) => (branchMeta[id]?.city || '').trim().toLowerCase() === wantedCity,
        );
        if (cityBranchIds.length === 0) {
          return emptyResult([
            ...warnings,
            `No loaded outlet is recorded in ${cityFilter} - analytics are empty for this selection.`,
          ]);
        }
        const citylessOutlets = branchIds.filter(
          (id) => !(branchMeta[id]?.city || '').trim(),
        ).length;
        if (citylessOutlets > 0) {
          warnings.push(
            `${citylessOutlets} outlet${citylessOutlets === 1 ? '' : 's'} with no recorded city ${citylessOutlets === 1 ? 'is' : 'are'} excluded by the ${cityFilter} city filter.`,
          );
        }
        branchIds = cityBranchIds;
      }

      // Loop 51/120: no hardcoded fallback outlets — empty scope means
      // unfiltered (all branches), never two invented ones.
      if (branchIds.length === 0) {
        warnings.push('No branch scope resolved — figures cover all outlets.');
      }

      // Date range calculation. PAR-01b: the fetch window is anchored to
      // Asia/Kolkata, exactly like the day buckets below — date-fns
      // startOfWeek/startOfMonth use the DEVICE timezone, so a non-IST device
      // asked Firestore for a window that started on a different IST day than
      // the chart bucketed into.
      const now = new Date();
      let startDate: Date;

      if (period === 'week') {
        startDate = startOfIstWeek(now);
      } else if (period === 'month') {
        startDate = startOfIstMonth(now);
      } else {
        // 365 IST buckets end today, so the first bucket starts 364 IST days
        // before today; anchor there instead of an arbitrary instant.
        startDate = startOfIstDay(subDays(now, 364));
      }

      const startTimestamp = Timestamp.fromDate(startDate);

      // Chart buckets must span exactly the fetch window above: week starts
      // Monday IST and month starts on the 1st IST, so a fixed 7/30-day
      // trailing range plotted pre-window days (never read) as false zeros.
      // Elapsed IST days from the anchored start through today; for year
      // this is already 365. Day-key arithmetic at UTC midnight is DST-free.
      const startDayKey = istDayKey(startDate);
      const todayKey = istDayKey(now);
      const elapsedIstDays =
        startDayKey && todayKey
          ? Math.round(
              (Date.parse(`${todayKey}T00:00:00Z`) -
                Date.parse(`${startDayKey}T00:00:00Z`)) /
                86_400_000
            ) + 1
          : 0;
      const chartDayRange: string[] = istDayRange(now, elapsedIstDays);

      let orders: any[] = [];
      let aliasedOrders: Array<{ id: string; data: Record<string, any> }> = [];
      // A capped page is a window, not the period: it travels with the result.
      let windowCapped = false;
      try {
        // Loop 51/120: bounded — a year view must not pull unbounded history.
        const ORDER_CAP = 2000;
        // `in` + `createdAt >=` + `orderBy createdAt` needs the composite
        // index. An undeployed index is a query error, never an unordered
        // page: arbitrary documents must not be presented as period totals.
        let rawDocs: Array<{ id: string; data: Record<string, any> }>;
        if (branchIds.length > 0) {
          // The ten-value `in` cap is PER QUERY. Slicing the scope to ten
          // silently dropped every outlet past the tenth, so a regional
          // manager's "total" was really "the first ten branches' total".
          // Read one chunk per ten branches with the same window/limit and
          // merge the pages by document id.
          const scopedWindow = await fetchOrdersForBranchChunks(
            db,
            branchIds,
            startDate,
            ORDER_CAP
          );
          rawDocs = scopedWindow.docs;
          windowCapped = scopedWindow.windowCapped;
          if (windowCapped) {
            // The chunk helper pages oldest-first, so a saturated page kept
            // the period's OLDEST orders and silently dropped the newest —
            // current-month revenue could read as near-zero on a busy outlet.
            // An uncapped page is complete either way, so only a capped window
            // is re-read, newest-first per chunk (same `in` chunking). The
            // window stays flagged `windowCapped`: still truncated, but now
            // it truncates the oldest orders instead of the newest.
            const newestById = new Map<string, { id: string; data: Record<string, any> }>();
            const newestPages = await Promise.all(
              chunkOrderBranchIds(branchIds).map((chunk) =>
                getDocs(
                  query(
                    collection(db, 'orders'),
                    where('branchId', 'in', chunk),
                    where('createdAt', '>=', startTimestamp),
                    orderBy('createdAt', 'desc'),
                    limit(ORDER_CAP)
                  )
                )
              )
            );
            for (const snap of newestPages) {
              for (const d of snap.docs) {
                if (!newestById.has(d.id)) {
                  newestById.set(d.id, { id: d.id, data: d.data() as Record<string, any> });
                }
              }
            }
            rawDocs = [...newestById.values()];
          }
        } else {
          // Newest-first: an oldest-first page that hits ORDER_CAP drops the
          // most recent orders — the ones this period's totals are about.
          // A capped page is still disclosed via `windowCapped` below.
          const ordersSnap = await getDocs(
            query(
              collection(db, 'orders'),
              where('createdAt', '>=', startTimestamp),
              orderBy('createdAt', 'desc'),
              limit(ORDER_CAP)
            )
          );
          rawDocs = ordersSnap.docs.map((d) => ({
            id: d.id,
            data: d.data() as Record<string, any>,
          }));
          if (ordersSnap.docs.length >= ORDER_CAP) windowCapped = true;
        }

        // Linked Delivery stores (registry; no extra reads when unmapped).
        if (branchIds.length > 0) {
          try {
            const aliased = await fetchAliasedStoreOrders(db, branchIds, { role: readRole });
            aliasedOrders = aliased;
            const seen = new Set(rawDocs.map((d) => d.id));
            for (const doc of aliased) {
              if (!seen.has(doc.id)) {
                seen.add(doc.id);
                rawDocs.push(doc);
              }
            }
          } catch (err) {
            console.warn('Alias store order fetch failed, using direct results:', err);
            warnings.push('Linked delivery stores could not be loaded.');
          }
        }
        // The aliased merge carries pre-range docs — narrow to the period in
        // memory, where Timestamp and ISO-string createdAt both compare
        // correctly. An unparseable date is excluded, never counted.
        orders = rawDocs
          .map((d) => normalizeOrderDoc(d.id, d.data))
          .filter((o: any) => !branchIds.length || (o.branchId && branchIds.includes(o.branchId)))
          .filter((o: any) => {
            const c = (o as any).createdAt;
            const ms = c?.toMillis?.() ?? (c?.toDate ? c.toDate().getTime() : new Date(c ?? 0).getTime());
            return Number.isFinite(ms) && ms >= startDate.getTime() &&
              (period !== 'month' || istMonthKey(c) === istMonthKey(now));
          });
      } catch (err) {
        console.warn('Error querying orders for analytics:', err);
        // The orders read is the report itself: swallowing it rendered zero
        // KPIs and an exportable CSV as if the period had no sales. Rethrow so
        // react-query surfaces the error panel (with Retry) and the page
        // suppresses KPIs/CSV while the data is incomplete. Alias-degradation
        // stays a warning above: that path is partial, not failed.
        throw err;
      }

      // Dev-only benchmark seed model (Runbook §8) — production with sparse
      // Firestore reports real (possibly zero) numbers, never invented revenue.
      const demo = import.meta.env.DEV;
      // DEV seed uses the same buckets the chart plots (year keeps its
      // 12-point demo shortcut over the last 12 of the 365 window days).
      const seedDates =
        period === 'year' ? chartDayRange.slice(-12) : chartDayRange;
      const seedDailyRevenue: DailyRevenue[] = [];
      const baseDailyRevs = [
        38420, 42150, 41200, 46800, 58900, 68400, 64200, 39100, 43500, 45200, 51000, 63400,
        71200, 66800, 41200, 44800, 47900, 52600, 65900, 74500, 69800, 43100, 46200, 49800,
        54200, 67800, 76200, 72400, 45100, 48900,
      ];

      if (demo) {
        seedDates.forEach((dateStr, idx) => {
          const rev =
            baseDailyRevs[idx % baseDailyRevs.length] + Math.floor(Math.random() * 2500);
          seedDailyRevenue.push({
            date: dateStr,
            revenue: rev,
            orders: Math.floor(rev / 480),
          });
        });
      }

      const summary = orders.length > 0 ? summarizeOrderRevenue(orders) : null;
      // Headline money/volume use the SAME shared rule as the dashboard
      // (summarizeCountedSales): only a server-marked Razorpay capture and a
      // completed cash/counter order count as a sale. An unpaid online order
      // never reached the kitchen, so it is not an order yet — it used to
      // inflate `totalOrders` and therefore deflate the Average Order Value.
      const countedSales = orders.length > 0 ? summarizeCountedSales(orders) : null;
      const totalRevenue = countedSales
        ? countedSales.revenue
        : demo
          ? seedDailyRevenue.reduce((s, d) => s + d.revenue, 0)
          : 0;

      // Cancelled and fully refunded orders are not billable, and neither are
      // unpaid online orders or in-progress counter orders — those never count
      // as orders at all.
      const totalOrders = countedSales
        ? countedSales.orderCount
        : demo
          ? seedDailyRevenue.reduce((s, d) => s + d.orders, 0)
          : 0;

      const averageOrderValue = countedSales
        ? countedSales.averageOrderValue
        : totalOrders > 0
          ? totalRevenue / totalOrders
          : 0;

      // Two real earnings streams: gateway-paid and cash/counter. Unpaid online
      // orders earn nothing — only the server `paymentChannel === "razorpay"`
      // marker proves a gateway capture. Commission and courier terms are
      // settled on the server statement (see features/settlements), never here.
      const razorpayRevenue = summary?.razorpayRevenue ?? 0;
      const razorpayOrders = summary?.razorpayOrders ?? 0;
      const cashRevenue = summary?.cashRevenue ?? 0;
      const cashOrders = summary?.cashOrders ?? 0;
      const cashPendingOrders = summary?.cashPendingOrders ?? 0;
      const counterUpiRevenue = summary?.counterUpiRevenue ?? 0;
      const counterUpiOrders = summary?.counterUpiOrders ?? 0;

      // Loop 51/120: everything below aggregates the REAL fetched orders.
      // The old code scaled fixed percentages (58/56 splits, 60/25/15
      // channels, menu images) off totals — fabricated analytics rendered
      // as measured. Unknowns stay zero/empty, never invented.
      type NormOrder = {
        branchId?: string;
        branchName?: string;
        city?: string;
        orderType?: string;
        total?: number;
        deliveryFee?: number;
        paymentChannel?: string;
        customerId?: string;
        paymentMethod?: string;
        refundStatus?: string;
        refundAmount?: number | null;
        refundedTotalPaise?: number;
        createdAt?: any;
        items?: Array<{ name?: string; quantity?: number; price?: number }>;
      };
      // PAR-01: cancelled / fully refunded orders are excluded from every
      // aggregation below (revenue, order volume, daily chart, top items,
      // hourly rush, channel split, delivery fees).
      if (windowCapped) {
        warnings.push(
          'Order window truncated: an outlet returned a full page of orders, so only the newest orders are counted and figures below may be incomplete.'
        );
      }

      const liveOrders = billableOrders(orders) as unknown as NormOrder[];
      // Unpaid online orders: billable, visible in the order list, but never a
      // sale — they earn nothing and do not count as orders (see
      // summarizeCountedSales, the single rule the dashboard also uses).
      const unpaidOrders = liveOrders.filter((o) => orderPaymentChannel(o) === 'unpaid').length;

      // Money aggregations use earnings (net of refunds and the courier fee).
      // Unpaid online orders are not sales: they stay out of item mix/delivery
      // fees and contribute 0 to every money total.
      const earningOrders = liveOrders.filter((o) => orderPaymentChannel(o) !== 'unpaid');
      // PAR-01: IST day buckets — `toISOString()` is UTC and split the Indian
      // business day at 05:30, so early-morning orders fell on the prior day.
      const orderDay = (o: NormOrder): string => istDayKey(o.createdAt);
      const dayRange: string[] = chartDayRange;
      const realDailyRevenue: DailyRevenue[] = dayRange.map((date) => {
        // Same counted-sale rule as the headline: a day chart that sums every
        // fetched order would disagree with its own totals above.
        const daySales = summarizeCountedSales(
          liveOrders.filter((o) => orderDay(o) === date)
        );
        return {
          date,
          revenue: daySales.revenue,
          orders: daySales.orderCount,
        };
      });
      const itemAgg = new Map<string, { name: string; quantity: number; revenue: number }>();
      for (const o of earningOrders) {
        for (const it of o.items || []) {
          const name = String(it?.name || "Item");
          const q = Number(it?.quantity) || 0;
          const rev = q * (Number(it?.price) || 0);
          const cur = itemAgg.get(name) || { name, quantity: 0, revenue: 0 };
          cur.quantity += q;
          cur.revenue += rev;
          itemAgg.set(name, cur);
        }
      }
      const realTopItems: TopItem[] = [...itemAgg.values()]
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 5)
        .map((t) => ({
          name: t.name,
          category: "Menu",
          quantity: t.quantity,
          revenue: Math.round(t.revenue),
          // Whole menu is pure veg; no image source exists for live items.
          isVeg: true,
        }));
      const branchAgg = new Map<
        string,
        {
          name: string;
          city: string;
          orders: number;
          revenue: number;
          razorpayRevenue: number;
          razorpayOrders: number;
          cashRevenue: number;
          cashOrders: number;
          cashPendingOrders: number;
          counterUpiRevenue: number;
          counterUpiOrders: number;
          unpaidOrders: number;
          delivery: number;
          takeaway: number;
          dinein: number;
        }
      >();
      for (const o of liveOrders) {
        const bid = String(o.branchId || "unassigned");
        const cur = branchAgg.get(bid) || {
          name: String(o.branchName || branchMeta[bid]?.name || bid),
          city: String(o.city || branchMeta[bid]?.city || ""),
          orders: 0,
          revenue: 0,
          razorpayRevenue: 0,
          razorpayOrders: 0,
          cashRevenue: 0,
          cashOrders: 0,
          cashPendingOrders: 0,
          counterUpiRevenue: 0,
          counterUpiOrders: 0,
          unpaidOrders: 0,
          delivery: 0,
          takeaway: 0,
          dinein: 0,
        };
        const stream = orderPaymentChannel(o);
        // Order count, revenue, channel mix and AOV all come from the same
        // counted-sale rule, so one card can never quote a total, a channel
        // split and an average that disagree with each other.
        if (isCountedSaleOrder(o)) {
          cur.orders += 1;
          cur.revenue += orderNetEarnings(o);
          const ch = String(o.orderType || "delivery");
          if (ch === "takeaway") cur.takeaway += 1;
          else if (ch === "dinein") cur.dinein += 1;
          else cur.delivery += 1;
        }
        const earnings = orderNetEarnings(o);
        if (stream === "razorpay") {
          cur.razorpayRevenue += earnings;
          cur.razorpayOrders += 1;
        } else if (stream === "cash") {
          if (isCompletedOrder(o)) {
            cur.cashRevenue += earnings;
            cur.cashOrders += 1;
          } else {
            cur.cashPendingOrders += 1;
          }
        } else if (stream === 'counterUpi') {
          // Collected at the till, but NOT cash: its own branch channel column.
          if (isCompletedOrder(o)) {
            cur.counterUpiRevenue += earnings;
            cur.counterUpiOrders += 1;
          }
        } else if (stream === 'unpaid') {
          cur.unpaidOrders += 1;
        }
        branchAgg.set(bid, cur);
      }

      // Top Selling Items — real line-item aggregation (see realTopItems
      // above). The old list scaled fixed percentages off totals with stock
      // food photos for items never ordered.
      const topItems: TopItem[] = realTopItems;

      // Multi-Branch Stats — real per-branch grouping, split into the three
      // earnings streams. Franchise settlement terms live on the server
      // statement (features/settlements), not in this report.
      const branchStats: BranchStats[] = [...branchAgg.entries()].map(([bid, b]) => {
        return {
          branchId: bid,
          branchName: b.name,
          city: b.city,
          orders: b.orders,
          revenue: Math.round(b.revenue),
          razorpayRevenue: Math.round(b.razorpayRevenue),
          razorpayOrders: b.razorpayOrders,
          cashRevenue: Math.round(b.cashRevenue),
          cashOrders: b.cashOrders,
          cashPendingOrders: b.cashPendingOrders,
          counterUpiRevenue: Math.round(b.counterUpiRevenue),
          counterUpiOrders: b.counterUpiOrders,
          unpaidOrders: b.unpaidOrders,
          averageOrderValue: b.orders > 0 ? Math.round(b.revenue / b.orders) : 0,
          // SEC-11: the Route linked account is retired; a row is never
          // "unlinked" as a failure state, it is simply not a concept.
          linkedAccountId: 'unlinked',
          linkedStatus: 'retired',
          deliveryOrders: b.delivery,
          takeawayOrders: b.takeaway,
          dineinOrders: b.dinein,
        };
      });

      // 24-Hour Peak Ordering Rush Heatmap — real per-hour buckets from
      // order timestamps. avgPrepMinutes is unmeasured: 0, never 13.5/8.2.
      const hourAgg = new Map<number, { orders: number; revenue: number }>();
      for (const o of liveOrders) {
        // Only counted sales shape the rush profile; unpaid online orders never
        // reached the kitchen and would fake a peak.
        if (!isCountedSaleOrder(o as any)) continue;
        const c = (o as any).createdAt;
        const d =
          c?.toDate?.() instanceof Date
            ? c.toDate()
            : c?.toMillis
              ? new Date(c.toMillis())
              : c
                ? new Date(c)
                : null;
        if (!d || isNaN(d.getTime())) continue;
        // F4 (W15): every other analytics bucket is IST; the device hour made
        // the rush heatmap shift with the viewer's timezone.
        const h = istHourOfDay(d);
        if (h === null) continue;
        const cur = hourAgg.get(h) || { orders: 0, revenue: 0 };
        cur.orders += 1;
        cur.revenue += orderNetEarnings(o as any);
        hourAgg.set(h, cur);
      }
      const hourlyRush: HourlyRushData[] = Array.from({ length: 24 }, (_, hour) => {
        const cur = hourAgg.get(hour) || { orders: 0, revenue: 0 };
        const isPeak = (hour >= 12 && hour <= 14) || (hour >= 19 && hour <= 22);
        const periodLabel = hour === 0 ? '12 AM' : hour < 12 ? `${hour} AM` : hour === 12 ? '12 PM' : `${hour - 12} PM`;

        return {
          hour,
          label: periodLabel,
          orders: cur.orders,
          revenue: Math.round(cur.revenue),
          avgPrepMinutes: 0,
          isPeak,
        };
      });

      // 3-Way Fulfillment Breakdown — real channel counts off orderType.
      const chanAgg = { delivery: { orders: 0, revenue: 0 }, takeaway: { orders: 0, revenue: 0 }, dinein: { orders: 0, revenue: 0 } };
      for (const o of liveOrders) {
        if (!isCountedSaleOrder(o as any)) continue;
        const ch = String((o as any).orderType || "delivery");
        const slot = ch === "takeaway" ? chanAgg.takeaway : ch === "dinein" ? chanAgg.dinein : chanAgg.delivery;
        slot.orders += 1;
        slot.revenue += orderNetEarnings(o as any);
      }
      const pct = (n: number) => (totalOrders > 0 ? Math.round((n / totalOrders) * 100) : 0);
      const ticket = (rev: number, n: number) => (n > 0 ? Math.round(rev / n) : 0);
      const fulfillmentBreakdown: ChannelStat[] = [
        {
          channel: 'delivery',
          label: 'Delivery',
          orders: chanAgg.delivery.orders,
          revenue: Math.round(chanAgg.delivery.revenue),
          percentage: pct(chanAgg.delivery.orders),
          avgTicket: ticket(chanAgg.delivery.revenue, chanAgg.delivery.orders),
        },
        {
          channel: 'takeaway',
          label: 'Takeaway',
          orders: chanAgg.takeaway.orders,
          revenue: Math.round(chanAgg.takeaway.revenue),
          percentage: pct(chanAgg.takeaway.orders),
          avgTicket: ticket(chanAgg.takeaway.revenue, chanAgg.takeaway.orders),
        },
        {
          channel: 'dinein',
          label: 'Dine-In',
          orders: chanAgg.dinein.orders,
          revenue: Math.round(chanAgg.dinein.revenue),
          percentage: pct(chanAgg.dinein.orders),
          avgTicket: ticket(chanAgg.dinein.revenue, chanAgg.dinein.orders),
        },
      ];

      // Logistics Margin Summary — delivery fees really collected; Porter
      // invoice costs are UNKNOWN (no porter billing source): 0 with margin
      // equal to collected, never a fabricated ₹31/trip cost.
      const deliveryFeesCollected = earningOrders
        .filter((o) => String((o as any).orderType || "delivery") === "delivery")
        .reduce((s, o) => s + (Number((o as any).deliveryFee) || 0), 0);
      const deliveryOrders = chanAgg.delivery.orders;

      // No Porter billing source is wired: the courier cost is UNKNOWN, not
      // zero. It is reported as 0 here and the UI withholds any margin verdict
      // while cost === 0 beside live trips (see FulfillmentDonut).
      const porterIncurredCost = 0;

      const logistics: LogisticsSummary = {
        deliveryFeesCollected: Math.round(deliveryFeesCollected),
        porterIncurredCost,
        netMargin: Math.round(deliveryFeesCollected - porterIncurredCost),
        totalDeliveryTrips: deliveryOrders,
        avgDeliveryDistanceKm: 0,
      };

      return {
        period,
        totalRevenue,
        totalOrders,
        warnings,
        windowCapped,
        averageOrderValue: Math.round(averageOrderValue),
        razorpayRevenue,
        razorpayOrders,
        cashRevenue,
        cashOrders,
        cashPendingOrders,
        counterUpiRevenue,
        counterUpiOrders,
        unpaidOrders,
        // Loop 51/120: real daily buckets; DEV-empty keeps the seeded demo
        // series (prod-empty is honest zeros).
        dailyRevenue: orders.length > 0 ? realDailyRevenue : seedDailyRevenue,
        topItems,
        branchStats,
        hourlyRush,
        fulfillmentBreakdown,
        logistics,
      };
    },
    enabled: !!user,
  });
}
