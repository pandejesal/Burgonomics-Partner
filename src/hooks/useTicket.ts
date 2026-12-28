import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { db } from '@/config/firebase';
import { collection, doc, getDoc, getDocs, query, where, Timestamp } from 'firebase/firestore';
import type { Ticket, TicketStatus } from '@/types';
import { mergeStaffNotes, normalizeTicketDoc } from '@/utils/ticketContract';
import { useAuthStore } from '@/stores/authStore';
import { readOrderReadScope } from '@/utils/liveRegistryScope';
import { chunkOrderBranchIds } from '@/utils/branchScope';
import { planStaffNotesRead } from '@/utils/ticketNotesScope';

export function useTicket(ticketId: string) {
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery<{ ticket: Ticket; staffNotesUnavailable: boolean }>({
    queryKey: ['ticket', ticketId],
    queryFn: async () => {
      let fetchError: unknown = null;
      try {
        // Check support_tickets collection first
        let ticketRef = doc(db, 'support_tickets', ticketId);
        let ticketSnap = await getDoc(ticketRef);
        const isSupportTicket = ticketSnap.exists();

        if (!ticketSnap.exists()) {
          // Fallback to legacy tickets collection
          ticketRef = doc(db, 'tickets', ticketId);
          ticketSnap = await getDoc(ticketRef);
        }

        if (ticketSnap.exists()) {
          const normalized = normalizeTicketDoc(
            ticketSnap.id,
            ticketSnap.data() as Record<string, any>,
          );
          // Legacy tickets have no staff_notes subcollection; keep that
          // fallback exactly as it was.
          if (!isSupportTicket) {
            return { ticket: normalized, staffNotesUnavailable: false };
          }

          // Internal note text lives in a staff-only subcollection (the parent
          // ticket document is customer-readable), so the thread is reassembled
          // from the parent markers plus these notes. A notes read failure must
          // not hide the whole ticket: the markers still render with their
          // badge, and the failure is logged rather than shown as empty text.
          //
          // W10-R5-F1: the rules admit a branch_owner only through the
          // owner-only `ownsBranchAsOwner(resource.data.branchId)` helper (not
          // the staff-inclusive `ownsBranch`) and a regional_manager only
          // through `regionalOrderRead(...)`. Rules are not filters, so the list
          // query MUST carry the same `branchId` predicate or it is denied
          // outright. Brand roles keep the unfiltered estate read; a role with
          // no readable arm issues no query at all.
          let staffNotes: Record<string, any>[] = [];
          let staffNotesUnavailable = false;
          try {
            const scope = await readOrderReadScope(useAuthStore.getState().user);
            const plan = planStaffNotesRead(
              useAuthStore.getState().user?.role,
              scope.branchIds,
            );
            if (plan.mode !== 'none') {
              const notesCollection = collection(db, 'support_tickets', ticketSnap.id, 'staff_notes');
              const snapshots =
                plan.mode === 'brand'
                  ? [await getDocs(notesCollection)]
                  : await Promise.all(
                      chunkOrderBranchIds(plan.branchIds).map((chunk) =>
                        getDocs(query(notesCollection, where('branchId', 'in', chunk))),
                      ),
                    );
              const merged = new Map<string, Record<string, any>>();
              for (const snap of snapshots) {
                snap.docs.forEach((d) => {
                  merged.set(d.id, { id: d.id, ...(d.data() as Record<string, any>) });
                });
              }
              staffNotes = [...merged.values()];
            }
          } catch (notesErr) {
            staffNotesUnavailable = true;
            console.warn('[useTicket] staff notes could not be read:', notesErr);
          }

          return {
            ticket: {
              ...normalized,
              timeline: mergeStaffNotes((normalized as any).timeline, staffNotes),
            } as Ticket,
            staffNotesUnavailable,
          };
        }
      } catch (e) {
        fetchError = e;
      }
      // A FAILED read must fail visible in dev AND prod alike (Runbook §8:
      // no fake data may mask broken wiring). In production a genuinely
      // unknown ticketId must ALSO fail visible — the dev demo tickets
      // below are reachable ONLY for an unknown id in dev.
      if (fetchError) {
        throw fetchError instanceof Error
          ? fetchError
          : new Error('Ticket unavailable — check connection and retry.');
      }
      if (!import.meta.env.DEV) {
        throw new Error('Ticket not found.');
      }

      // Rich Mock Ticket Fallbacks for Dev/Demo — Runbook §8 honesty: titles
      // carry a "[DEMO]" marker and NO invented payment/POS diagnostics
      // (no fabricated razorpay ids / petpooja ids / error stacks). A demo
      // narrative must not read as a real payment incident.
      const mockSnapshots: Record<string, any> = {
        tkt_001: {
          id: 'tkt_001',
          ticketNumber: 'DEMO-TICK-0001',
          title: '[DEMO] Missing item in delivery order #ord_901',
          branchId: 'branch_surat_01',
          branchName: 'Surat Adajan',
          city: 'Surat',
          category: 'wrong_item',
          priority: 'high',
          message: 'Demo ticket: customer received 2x Paneer Makhani Burst Burgers but the fries were missing. Narrative fixture only — do not act on it.',
          orderId: 'ord_901',
          status: 'open',
          raisedById: 'cust_01',
          raisedByName: '[DEMO] Aarav Mehta',
          raisedByRole: 'customer',
          assignedTo: { tier: 'branch' },
          timeline: [
            {
              action: 'ticket_created',
              actorName: '[DEMO] Aarav Mehta',
              actorRole: 'customer',
              message: 'Demo ticket raised: narrative fixture, not a real incident.',
              timestamp: new Date(Date.now() - 75 * 60 * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            },
          ],
          createdAt: Timestamp.fromMillis(Date.now() - 75 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 75 * 60 * 1000),
        },
        tkt_003: {
          id: 'tkt_003',
          ticketNumber: 'DEMO-TICK-0003',
          title: '[DEMO] Payment issue demo ticket for order #ord_903',
          branchId: 'branch_surat_01',
          branchName: 'Surat Adajan',
          city: 'Surat',
          category: 'payment_refund',
          priority: 'urgent',
          message: 'Demo ticket: narrative fixture about a payment flow — no real payment event, no fabricated gateway ids or error stacks.',
          orderId: 'ord_903',
          status: 'open',
          raisedById: 'user_branch_01',
          raisedByName: '[DEMO] Sanjay Patel (Branch Owner)',
          raisedByRole: 'branch_owner',
          assignedTo: { tier: 'developer_team' },
          timeline: [
            {
              action: 'ticket_created',
              actorName: '[DEMO] Sanjay Patel (Branch Owner)',
              actorRole: 'branch_owner',
              message: 'Demo ticket raised: narrative fixture, not a real payment event.',
              timestamp: new Date(Date.now() - 10 * 60 * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            },
          ],
          createdAt: Timestamp.fromMillis(Date.now() - 10 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 10 * 60 * 1000),
        },
      };

      return {
        ticket: (mockSnapshots[ticketId] || {
          id: ticketId,
          ticketNumber: `DEMO-TICK-${ticketId.toUpperCase()}`,
          title: '[DEMO] Customer Support Incident',
          branchId: 'branch_surat_01',
          branchName: 'Surat Adajan',
          city: 'Surat',
          category: 'customer_escalation',
          priority: 'medium',
          message: 'Demo ticket: narrative fixture, not a real incident.',
          status: 'open',
          raisedById: 'cust_sample',
          raisedByName: '[DEMO] Customer',
          raisedByRole: 'customer',
          assignedTo: { tier: 'branch' },
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }) as Ticket,
        staffNotesUnavailable: false,
      };
    },
    enabled: !!ticketId,
  });

  const updateTicket = useMutation({
    mutationFn: async (_unused: {
      status: TicketStatus;
      resolution?: string;
      assignedToTier?: string;
      resolutionAction?: string;
      refundAmount?: number;
    }) => {
      // Retired: all status/resolution/escalation writes go through the
      // server ticket routes (resolveTicket / resolveTicketNote /
      // escalateTicket), which enforce staff role, branch scope, and audit
      // trails. The old direct Firestore write skipped all three (and its
      // dev_error_snapshots side-write leaked free-text PII). Kept as a
      // loud stub so any missed caller fails visibly instead of silently.
      throw new Error(
        "Ticket updates must go through the server ticket routes — this direct-write path was retired."
      );
    },
  });

  const addMessage = useMutation({
    mutationFn: async (messageData: {
      text: string;
      authorName: string;
      /**
       * "internal" = staff-only note. The customer never sees it and is never
       * push-notified; "customer"/absent = the normal reply.
       */
      visibility?: 'customer' | 'internal';
    }) => {
      // Server-side thread write (POST /tickets/message): sender identity and
      // role bind to the verified caller, and the server sends the
      // notifications the fan-out needs.
      //
      // NO client-side fallback. The old one appended to the document's
      // `timeline` array with an actorRole re-derived from the session store —
      // still a client assertion, still silent to notifications, and still a
      // write the rules deny for support/regional_manager. A reply that the
      // server did not accept must look unsent: this rejects, and the screen
      // keeps the typed draft for a retry.
      const { partnerFunctionsApi } = await import('@/services/partnerFunctionsApi');
      try {
        return await partnerFunctionsApi.sendTicketMessage({
          ticketId,
          text: messageData.text,
          senderName: messageData.authorName,
          visibility: messageData.visibility ?? 'customer',
        });
      } catch (serverErr) {
        throw new Error(
          'Reply not sent — ticket server unavailable. Your draft is kept; retry shortly.',
          { cause: serverErr }
        );
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] });
    },
  });

  return {
    // Back-compat with test doubles that return a bare Ticket from useQuery.
    ticket: (data as any)?.ticket ?? (data as any),
    isLoading,
    error,
    staffNotesUnavailable: data?.staffNotesUnavailable ?? false,
    updateTicket,
    addMessage,
  };
}
