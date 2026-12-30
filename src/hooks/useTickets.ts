import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { db } from '@/config/firebase';
import {
  collection,
  doc,
  getDoc,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  Timestamp,
} from 'firebase/firestore';
import type { Ticket, TicketStatus, TicketType } from '@/types';
import {
  chunkOrderBranchIds,
  resolveOrderReadScope,
} from '@/utils/branchScope';
import {
  normalizeTicketDoc,
  normalizeSupportTicketDoc,
  resolveTicketTier,
  isTerminalTicketStatus,
} from '@/utils/ticketContract';

interface UseTicketsParams {
  status?: TicketStatus | 'all';
  tier?: 'all' | 'branch' | 'brand_support' | 'developer_team' | 'resolved';
}

/** Bounded newest-first window for ticket list reads (matches OPEN_ORDER_PAGE_SIZE). */
export const TICKETS_LIST_LIMIT = 500;

function ticketCreatedAtMs(ticket: Ticket): number {
  const value: unknown = (ticket as { createdAt?: unknown }).createdAt;
  if (value && typeof value === 'object' && 'toMillis' in value) {
    const toMillis = (value as { toMillis?: unknown }).toMillis;
    if (typeof toMillis === 'function') return (toMillis as () => number).call(value);
  }
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value) || 0;
  return 0;
}

export function useTickets(params: UseTicketsParams = {}) {
  const { user } = useAuthStore();
  const { selectedBranchId } = useAppStore();
  const queryClient = useQueryClient();

  const { data, isLoading, error, refetch } = useQuery<{ tickets: Ticket[]; warnings: string[]; ticketsWindowCapped?: boolean }>({
    queryKey: ['tickets', user?.id, user?.role, selectedBranchId, params],
    queryFn: async (): Promise<{ tickets: Ticket[]; warnings: string[]; ticketsWindowCapped?: boolean }> => {
      if (!user) throw new Error('Not authenticated');
      const warnings: string[] = [];

      let branchIds: string[] = [];

      // Loop 7: clamp explicit selection to the caller's authorized scope —
      // the old code trusted selectedBranchId verbatim (localStorage-forgeable
      // → foreign-branch queries). Global roles select freely; scoped roles
      // only their branches. A regional manager has NO city-derived scope:
      // the ONLY authority is the server-confirmed admins/{uid} registry
      // (self read is rules-allowed), resolved through the same
      // resolveOrderReadScope contract as useOrders. Session cityIds grant
      // nothing — the backend mirrors assigned cities into branchIds, and an
      // empty registry is a denial, never a city-wide set.
      const GLOBAL_ROLES = ['brand_owner', 'developer', 'support'];
      const selection = selectedBranchId && selectedBranchId !== 'all' ? selectedBranchId : null;
      if (selection) {
        if (GLOBAL_ROLES.includes(user.role)) {
          branchIds = [selection];
        } else if (user.role === 'regional_manager') {
          let registry: unknown = null;
          try {
            const regSnap = await getDoc(doc(db, 'admins', user.id));
            registry = regSnap.exists() ? regSnap.data() : null;
          } catch {
            warnings.push(
              'Could not resolve your outlet scope - tickets are not shown.'
            );
            return { tickets: [], warnings };
          }
          branchIds = resolveOrderReadScope(
            user.role,
            user.branchIds ?? [],
            selection,
            registry,
          ).branchIds;
        } else if ((user.branchIds || []).includes(selection)) {
          branchIds = [selection];
        } else {
          branchIds = [];
        }
      } else {
        if (GLOBAL_ROLES.includes(user.role)) {
          const branchesSnap = await getDocs(collection(db, 'branches'));
          branchIds = branchesSnap.docs.map((d) => d.id);
        } else if (user.role === 'regional_manager') {
          let registry: unknown = null;
          try {
            const regSnap = await getDoc(doc(db, 'admins', user.id));
            registry = regSnap.exists() ? regSnap.data() : null;
          } catch {
            warnings.push(
              'Could not resolve your outlet scope - tickets are not shown.'
            );
            return { tickets: [], warnings };
          }
          branchIds = resolveOrderReadScope(
            user.role,
            user.branchIds ?? [],
            null,
            registry,
          ).branchIds;
        } else {
          branchIds = user.branchIds || [];
        }
      }

      // Loop 7: scoped role with no branches sees NOTHING. A regional
      // manager whose registry row carries no branchIds is not scoped to any
      // outlet — fail closed with an honest scope warning, never a city-wide
      // query (the backend mirrors assigned cities into the registry).
      if (branchIds.length === 0) {
        // An unprovisioned regional scope is a denial, not a silent empty list.
        if (user.role === 'regional_manager') {
          warnings.push(
            'Scope not provisioned for this account - tickets are scoped to your assigned outlets.'
          );
        }
        return { tickets: [], warnings };
      }

      // Dual-collection fetch, fired concurrently: the old code awaited
      // support_tickets → tickets serially (2× latency). Dedup is Set-based
      // (the old list.some() was O(n²) — ~4M comparisons at 2k+2k tickets).
      // Scoped reads are chunked past the Firestore `in` cap (the same
      // chunkOrderBranchIds contract as useOrders): a 12-outlet scope reads
      // two chunks, never a silent first-10 slice.
      const ticketChunks = chunkOrderBranchIds(branchIds);
      const buildConstraints = (chunk: string[]): any[] => {
        const constraints: any[] = [where("branchId", "in", chunk)];
        if (params.status && params.status !== "all") {
          // Equality filters sit before sort fields so existing
          // (status, branchId, createdAt desc) / (branchId, createdAt desc)
          // composite indexes serve the query; limit follows orderBy and
          // requires no additional index.
          constraints.push(where("status", "==", params.status));
        }
        constraints.push(orderBy("createdAt", "desc"), limit(TICKETS_LIST_LIMIT));
        return constraints;
      };

      let fetchFailed = false;
      let chunkLimitHit = false;

      const fetchSupportTickets = async (chunk: string[]): Promise<Ticket[]> => {
        try {
          const supportSnap = await getDocs(
            query(collection(db, 'support_tickets'), ...buildConstraints(chunk))
          );
          const out: Ticket[] = [];
          supportSnap.forEach((d) => {
            out.push(normalizeSupportTicketDoc(d.id, d.data() as Record<string, any>));
          });
          if (out.length >= TICKETS_LIST_LIMIT) chunkLimitHit = true;
          return out;
        } catch (err) {
          console.warn('[useTickets] support_tickets fetch fallback:', err);
          fetchFailed = true;
          warnings.push('Support tickets could not be loaded.');
          return [];
        }
      };

      const fetchLegacyTickets = async (chunk: string[]): Promise<Ticket[]> => {
        try {
          const ticketsSnap = await getDocs(
            query(collection(db, 'tickets'), ...buildConstraints(chunk))
          );
          const out: Ticket[] = [];
          ticketsSnap.forEach((d) => {
            out.push(normalizeTicketDoc(d.id, d.data() as Record<string, any>));
          });
          if (out.length >= TICKETS_LIST_LIMIT) chunkLimitHit = true;
          return out;
        } catch (err) {
          console.warn('[useTickets] tickets collection fetch fallback:', err);
          fetchFailed = true;
          warnings.push('Legacy tickets could not be loaded.');
          return [];
        }
      };

      const [supportList, legacyList] = await Promise.all([
        Promise.all(ticketChunks.map(fetchSupportTickets)).then((pages) => pages.flat()),
        Promise.all(ticketChunks.map(fetchLegacyTickets)).then((pages) => pages.flat()),
      ]);
      const merged: Ticket[] = [...supportList];
      const seenIds = new Set(supportList.map((t) => t.id));
      for (const t of legacyList) {
        if (!seenIds.has(t.id)) {
          seenIds.add(t.id);
          merged.push(t);
        }
      }
      // Both bounds are disclosed: a full chunk page proves that chunk has
      // older rows outside the window, and a merged dedupe larger than the
      // page limit is sliced newest-first to the same disclosed window.
      merged.sort((a, b) => ticketCreatedAtMs(b) - ticketCreatedAtMs(a));
      const ticketsWindowCapped = chunkLimitHit || merged.length > TICKETS_LIST_LIMIT;
      const list: Ticket[] = merged.slice(0, TICKETS_LIST_LIMIT);

      if (list.length > 0) {
        let filtered = list;
        if (params.tier && params.tier !== 'all') {
          if (params.tier === 'resolved') {
            filtered = filtered.filter((t) => isTerminalTicketStatus(t.status));
          } else {
            // Resolve the tier the same way the queue does — canonical
            // assignedTo.tier first, legacy assignedToTier/escalationLevel as
            // fallback. Comparing only assignedTo.tier dropped legacy rows.
            const targetLevel =
              params.tier === 'branch'
                ? 'L1_STORE'
                : params.tier === 'brand_support'
                  ? 'L2_REGIONAL'
                  : 'L3_EXECUTIVE';
            filtered = filtered.filter(
              (t) => resolveTicketTier(t) === targetLevel && !isTerminalTicketStatus(t.status),
            );
          }
        }
        // Only attach the flag when true so exact `{ tickets, warnings }`
        // shape assertions on uncapped results keep passing.
        return {
          tickets: filtered,
          warnings,
          ...(ticketsWindowCapped ? { ticketsWindowCapped: true } : {}),
        };
      }

      // Dev-only seed tickets (Runbook §8) — ONLY when the backend is
      // genuinely empty. A collection read failure must stay surfaced (the
      // partial-data warnings already record it and never invert into fake
      // tickets making broken wiring look like a quiet queue).
      if (fetchFailed || !import.meta.env.DEV)
        return {
          tickets: [],
          warnings,
          ...(ticketsWindowCapped ? { ticketsWindowCapped: true } : {}),
        };

      // Fallback rich 3-tier dataset with live timestamps
      const nowMillis = Date.now();
      const seventyFiveMinsAgo = Timestamp.fromMillis(nowMillis - 75 * 60 * 1000);
      const thirtyMinsAgo = Timestamp.fromMillis(nowMillis - 30 * 60 * 1000);
      const twoHoursAgo = Timestamp.fromMillis(nowMillis - 120 * 60 * 1000);
      const tenMinsAgo = Timestamp.fromMillis(nowMillis - 10 * 60 * 1000);

      const defaultTickets: Ticket[] = [
        {
          id: 'tkt_001',
          ticketNumber: 'DEMO-TICK-0001',
          title: '[DEMO] Missing item in delivery order #ord_901',
          branchId: 'branch_surat_01',
          branchName: 'Surat Adajan',
          city: 'Surat',
          category: 'wrong_item' as any,
          priority: 'high',
          message: 'Demo ticket: customer received 2x Paneer Burgers but the Peri-Peri Fries was not included in the bag. Narrative fixture — do not act on it.',
          orderId: 'ord_901',
          status: 'open',
          raisedById: 'cust_01',
          raisedByName: '[DEMO] Aarav Mehta',
          raisedByRole: 'customer',
          assignedTo: { tier: 'branch' } as any,
          createdAt: seventyFiveMinsAgo, // 75 mins ago -> triggers >60m Inactivity Warning!
          updatedAt: seventyFiveMinsAgo,
        },
        {
          id: 'tkt_002',
          ticketNumber: 'DEMO-TICK-0002',
          title: '[DEMO] Franchise delivery radius dispute (narrative fixture)',
          branchId: 'branch_ahmedabad_01',
          branchName: 'Ahmedabad SG Highway',
          city: 'Ahmedabad',
          category: 'customer_escalation' as any,
          priority: 'medium',
          message: 'Demo ticket: customer address on Bopal border rejected by automated geofence. Narrative fixture — do not act on it.',
          status: 'in_progress',
          raisedById: 'user_branch_01',
          raisedByName: '[DEMO] Sanjay Patel (Branch Owner)',
          raisedByRole: 'branch_owner',
          assignedTo: { tier: 'brand_support' } as any,
          createdAt: thirtyMinsAgo,
          updatedAt: thirtyMinsAgo,
        },
        {
          id: 'tkt_003',
          ticketNumber: 'DEMO-TICK-0003',
          title: '[DEMO] Payment issue narrative fixture (order #ord_903)',
          branchId: 'branch_surat_01',
          branchName: 'Surat Adajan',
          city: 'Surat',
          category: 'payment_refund' as any,
          priority: 'urgent',
          message: 'Demo ticket: narrative fixture about a payment flow — no real payment event, no fabricated gateway ids.',
          orderId: 'ord_903',
          status: 'open',
          raisedById: 'user_branch_01',
          raisedByName: '[DEMO] Sanjay Patel (Branch Owner)',
          raisedByRole: 'branch_owner',
          assignedTo: { tier: 'developer_team' } as any,
          createdAt: tenMinsAgo,
          updatedAt: tenMinsAgo,
        },
        {
          id: 'tkt_004',
          ticketNumber: 'DEMO-TICK-0004',
          title: '[DEMO] Packaging issue narrative fixture (order #ord_904)',
          branchId: 'branch_ahmedabad_01',
          branchName: 'Ahmedabad SG Highway',
          city: 'Ahmedabad',
          category: 'app_bug' as any,
          priority: 'low',
          message: 'Demo ticket: narrative fixture about packaging. No real rider, no real replacement dispatch.',
          orderId: 'ord_904',
          status: 'resolved',
          resolution: 'Demo narrative: replacement recorded as a fixture event — do not treat as a real dispatch.',
          resolvedByName: '[DEMO] Alex (Lead Dev)',
          raisedById: 'cust_04',
          raisedByName: '[DEMO] Neha Kothari',
          raisedByRole: 'customer',
          assignedTo: { tier: 'branch' } as any,
          createdAt: twoHoursAgo,
          updatedAt: twoHoursAgo,
        },
      ];

      let filtered = defaultTickets;
      if (params.tier && params.tier !== 'all') {
        if (params.tier === 'resolved') {
          filtered = filtered.filter((t) => isTerminalTicketStatus(t.status));
        } else {
          const targetLevel =
            params.tier === 'branch'
              ? 'L1_STORE'
              : params.tier === 'brand_support'
                ? 'L2_REGIONAL'
                : 'L3_EXECUTIVE';
          filtered = filtered.filter(
            (t) => resolveTicketTier(t) === targetLevel && !isTerminalTicketStatus(t.status),
          );
        }
      }

      if (['branch_owner', 'branch_staff'].includes(user?.role || '') && user?.branchIds?.length) {
        filtered = filtered.filter((t) => t.branchId === user.branchIds[0]);
      }

      return { tickets: filtered, warnings };
    },
    enabled: !!user,
  });

  const createTicket = useMutation({
    mutationFn: async (ticketData: {
      branchId: string;
      category?: string;
      type?: TicketType;
      message: string;
      title?: string;
      orderId?: string;
      customerPhone?: string;
      attachments?: string[];
      priority?: 'urgent' | 'high' | 'medium' | 'low';
      targetTier?: 'branch' | 'brand_support' | 'developer_team';
    }) => {
      // Server-side creation (POST /tickets/create): spam guards, branch
      // assignment, and caller-bound identity run server-side. The old
      // direct addDoc skipped all three (no guards, client-chosen ids).
      // Category maps onto the server enum; anything operational falls back
      // to general_inquiry (never a 400 on a staffer filing a ticket).
      const rawCategory = ticketData.category || ticketData.type || 'other';
      const category =
        rawCategory === 'payment_refund' || rawCategory === 'payment_issue'
          ? 'payment_issue'
          : rawCategory === 'wrong_item' || rawCategory === 'late_delivery' || rawCategory === 'food_quality' || rawCategory === 'app_bug'
            ? rawCategory
            : 'general_inquiry';
      const subject = (ticketData.title || ticketData.message).trim().slice(0, 120);
      const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
      // Forward every field the server schema supports (createTicketSchema:
      // customerPhone ≤20 chars, orderId, attachments ≤3 evidence URLs).
      // Attachments are trimmed/deduped and capped at the server's max of 3;
      // blank optional fields stay absent rather than empty strings.
      const attachments = [
        ...new Set((ticketData.attachments ?? []).map((url) => url.trim()).filter(Boolean)),
      ].slice(0, 3);
      const created = await partnerFunctionsApi.createTicket({
        customerName: user?.name || user?.email || 'Store Staff',
        branchId: ticketData.branchId,
        category: category as 'wrong_item' | 'late_delivery' | 'food_quality' | 'payment_issue' | 'app_bug' | 'general_inquiry',
        priority: ticketData.priority,
        subject: subject.length >= 4 ? subject : `${subject} (ticket)`.slice(0, 120),
        description: ticketData.message,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(ticketData.orderId?.trim() ? { orderId: ticketData.orderId.trim() } : {}),
        ...(ticketData.customerPhone?.trim() ? { customerPhone: ticketData.customerPhone.trim() } : {}),
      });
      // The server always creates at Branch tier — the modal's Initial
      // Escalation Tier select only reaches the server by escalating the
      // just-created ticket (POST /tickets/escalate). Without this step a
      // Tier 2/3 choice was silently recorded as Tier 1.
      const targetTier = ticketData.targetTier;
      if (targetTier === 'brand_support' || targetTier === 'developer_team') {
        try {
          await partnerFunctionsApi.escalateTicket({
            ticketId: created.id,
            targetTier,
            reason: `Initial tier requested at creation by ${user?.name || user?.email || 'Store Staff'}.`,
          });
        } catch (err) {
          // The ticket EXISTS at Branch tier — say so plainly (with its
          // number) instead of reporting a clean failure that invites a
          // duplicate raise. The queue row can be escalated from there.
          throw new Error(
            `Ticket ${created.ticketNumber || created.id} was created at Branch tier, but escalation to ${targetTier} failed: ${
              err instanceof Error ? err.message : String(err)
            }. Open it in the queue to escalate — do not raise a duplicate.`
          );
        }
        return { ...created, escalatedToTier: targetTier };
      }
      return created;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tickets'] });
    },
  });

  const updateTicket = useMutation({
    mutationFn: async (_unused: {
      ticketId: string;
      status: TicketStatus;
      resolution?: string;
      assignedToTier?: 'branch' | 'brand_support' | 'developer_team';
    }) => {
      // Retired: status/resolution/escalation writes go through the server
      // ticket routes (resolveTicket / resolveTicketNote / escalateTicket).
      // Kept as a loud stub so any missed caller fails visibly.
      throw new Error(
        "Ticket updates must go through the server ticket routes — this direct-write path was retired."
      );
    },
  });

  return {
    tickets: data?.tickets ?? [],
    isLoading,
    error,
    warnings: data?.warnings ?? [],
    ticketsWindowCapped: data?.ticketsWindowCapped ?? false,
    createTicket,
    updateTicket,
    refetch,
  };
}
