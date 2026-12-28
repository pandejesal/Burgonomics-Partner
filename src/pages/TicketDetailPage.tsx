import React, { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTicket } from '@/hooks/useTicket';
import { useAuthStore } from '@/stores/authStore';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';
import { validatePartialRefundAmount } from '@/utils/refundValidation';
import { navigateBackOrReplace } from '@/utils/backNavigation';
import { useRefundableBalance } from '@/hooks/useRefundableBalance';
import {
  normalizeTimeline,
  resolveTicketTier,
  canEscalateToTier,
  type CanonicalTierLevel,
} from '@/utils/ticketContract';
import { TicketEvidence } from '@/components/tickets/TicketEvidence';
import { istDateTimeLabel } from '@/utils/istDay';
import {
  canEscalateTicketRole,
  canResolveTicketRole,
} from '@/features/tickets/ticketRoles';
import {
  ArrowLeft,
  ShieldAlert,
  Clock,
  CheckCircle2,
  Store,
  User,
  AlertCircle,
  AlertTriangle,
  DollarSign,
  Gift,
  Building,
  Cpu,
  Zap,
  Copy,
  Check,
  Send,
  Lock,
  MessageSquare,
  FileCode,
  ShoppingBag,
} from 'lucide-react';

/**
 * IST label for a ticket timestamp, or an honest unknown.
 *
 * The old header rendered `toLocaleString()` on the device clock and said
 * "Recent" when createdAt was absent — a device-timezone time and an invented
 * freshness claim. Timestamps are business facts in Asia/Kolkata; absence is
 * "not recorded".
 */
function ticketCreatedAtLabel(createdAt: unknown): string {
  const candidate = createdAt as { toDate?: () => unknown } | null | undefined;
  const value =
    candidate && typeof candidate.toDate === 'function' ? candidate.toDate() : candidate;
  return istDateTimeLabel(value as number | string | Date | null | undefined) ?? 'not recorded';
}

/**
 * The server reports a possibly-money-moved refund failure with code
 * REFUND_RECONCILIATION_REQUIRED (claim retained — see classifyRefundFailure
 * in functions razorpay.service.ts). Never call such a failure
 * "no money moved".
 */
export function isUncertainRefundError(err: unknown): boolean {
  const text =
    typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : '';
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  return (
    code === 'REFUND_RECONCILIATION_REQUIRED' ||
    /REFUND_RECONCILIATION_REQUIRED|outcome (is )?uncertain|reconcile before issuing another refund/i.test(
      text,
    )
  );
}

/**
 * A gateway `pending` refund is accepted, not settled (the server only
 * treats `processed` as proven settlement) — say pending, never "executed".
 */
export function ticketRefundSuccessMessage(
  refundType: 'full' | 'partial',
  amount: number | undefined,
  refundResult: unknown,
): string {
  const result =
    refundResult && typeof refundResult === 'object'
      ? (refundResult as { refundId?: unknown; id?: unknown; status?: unknown })
      : null;
  const refundId =
    typeof result?.refundId === 'string'
      ? result.refundId
      : typeof result?.id === 'string'
        ? result.id
        : undefined;
  const status = typeof result?.status === 'string' ? result.status.toLowerCase() : '';
  const suffix = refundId ? ` (refund ${refundId})` : '';
  if (status === 'pending') {
    return refundType === 'full'
      ? `Full refund accepted by gateway — pending confirmation${suffix}. Ticket resolved; settlement not yet confirmed.`
      : `Partial refund of ₹${amount} accepted by gateway — pending confirmation${suffix}. Ticket resolved; settlement not yet confirmed.`;
  }
  return refundType === 'full'
    ? `Full refund executed server-side${suffix}. Ticket resolved.`
    : `Partial refund of ₹${amount} executed server-side${suffix}. Ticket resolved.`;
}

export function ticketRefundErrorMessage(err: unknown): string {
  if (isUncertainRefundError(err)) {
    const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    return `Refund outcome uncertain — reconcile before retrying. Ticket left open — do not re-issue until reconciled.${detail ? ` (${detail})` : ''}`;
  }
  return err instanceof Error
    ? err.message
    : 'Refund failed server-side — ticket left open, no money moved. Retry or escalate.';
}

export function TicketDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { ticket, isLoading, error, staffNotesUnavailable, addMessage } = useTicket(id || '');
  const queryClient = useQueryClient();
  // E5 (session 20261129): what the linked order can still have refunded, so
  // the partial-refund form bounds by it instead of learning it from a 400.
  const refundable = useRefundableBalance(ticket?.orderId);

  // A captured order that already carries a partial refund CANNOT take
  // `full_refund`: the server refuses it with REFUND_PARTIALS_EXIST. When the
  // balance is known, open the form on an explicit partial for the remainder
  // instead of offering a full refund that can only fail. A null balance keeps
  // the original behaviour — we cannot know, so the server stays authoritative.
  const priorPartial =
    refundable.balance !== null &&
    refundable.balance.refundedPaise > 0 &&
    refundable.balance.remainingPaise > 0
      ? refundable.balance
      : null;
  const priorPartialRemainingPaise = priorPartial?.remainingPaise ?? null;
  const defaultRefundAmount = priorPartial
    ? String(Math.floor(priorPartial.remainingPaise / 100))
    : '99';

  // 5 Tabs: 'refund' | 'goodwill' | 'escalate_brand' | 'escalate_dev' | 'standard'
  const [activeActionTab, setActiveActionTab] = useState<
    'refund' | 'goodwill' | 'escalate_brand' | 'escalate_dev' | 'standard'
  >('refund');

  const [refundType, setRefundType] = useState<'full' | 'partial'>(
    priorPartial ? 'partial' : 'full'
  );
  const [refundAmountInput, setRefundAmountInput] = useState(defaultRefundAmount);
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [replyText, setReplyText] = useState('');
  // Explicit composer mode: a staff-only note must never be sent by accident
  // through the customer-visible reply path (and vice versa).
  const [replyMode, setReplyMode] = useState<'customer' | 'internal'>('customer');
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [isResolving, setIsResolving] = useState(false);
  // Synchronous in-flight guard for replies: Enter in the reply box bypasses
  // the disabled Send button, and `isPending` is state (stale until rerender),
  // so a second Enter during a pending send would duplicate the message.
  const replySendingRef = useRef(false);
  // Synchronous in-flight guard for ticket resolution/escalation actions:
  // `isResolving` state stays false until React commits a re-render, so a
  // same-frame double-click or Enter+click would dispatch duplicate requests.
  const actionSubmittingRef = useRef(false);

  // Route param changes do not remount this page (same /tickets/:id element),
  // so per-ticket drafts must not bleed into the next ticket: notes/reply for
  // ticket A submitted from ticket B's screen would resolve/reply on B.
  // Declared before the priorPartial effect below so a known remainder for the
  // new ticket still wins over the reset defaults. `priorPartial`/`defaultRefundAmount`
  // are render-derived and intentionally read fresh each id change, not deps.
  useEffect(() => {
    setActiveActionTab('refund');
    setRefundType(priorPartial ? 'partial' : 'full');
    setRefundAmountInput(defaultRefundAmount);
    setResolutionNotes('');
    setReplyText('');
    setReplyMode('customer');
    setSuccessMessage('');
    setActionError('');
    setCopiedPayload(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // The balance is read from Firestore and can arrive after the first render;
  // adopt the remainder default as soon as it does. Depend on the scalar, not
  // the balance object: a refetch that returns the same remainder must not
  // overwrite what the operator has typed.
  useEffect(() => {
    if (priorPartialRemainingPaise !== null) {
      setRefundType('partial');
      setRefundAmountInput(String(Math.floor(priorPartialRemainingPaise / 100)));
    }
  }, [priorPartialRemainingPaise]);

  if (isLoading) {
    return (
      <div className="p-16 text-center text-zinc-400 text-xs">Loading incident details...</div>
    );
  }

  if (error) {
    const isTicketNotFound = error instanceof Error && error.message === 'Ticket not found.';
    if (!isTicketNotFound) {
      // A read failure is NOT "ticket not found" — an incident page must not
      // conflate an outage with absence (Runbook §8 partial-data honesty).
      return (
        <div className="p-16 text-center bg-surface rounded-2xl border border-[#5A2A10] text-white space-y-3">
          <AlertTriangle className="w-10 h-10 mx-auto text-orange-400" />
          <h3 className="font-bold text-sm">Could not load ticket</h3>
          <p className="text-xs text-zinc-400 max-w-sm mx-auto">
            The ticket read failed from Firestore — this is a connection/backend
            outage, not a deleted ticket. Check the connection, then return to
            the incident queue to reload this ticket.
          </p>
          <p className="text-xs text-orange-300 max-w-sm mx-auto font-mono break-words">
            {error instanceof Error ? error.message : String(error)}
          </p>
          <button
            onClick={() => navigateBackOrReplace(navigate, '/tickets')}
            className="px-4 py-2 bg-accent text-white text-xs font-semibold rounded-xl cursor-pointer"
          >
            Return to Incident Queue
          </button>
        </div>
      );
    }
  }

  if (!ticket) {
    return (
      <div className="p-16 text-center bg-surface rounded-2xl border border-border text-white space-y-3">
        <AlertCircle className="w-10 h-10 mx-auto text-accent-light" />
        <h3 className="font-bold text-sm">Ticket Not Found</h3>
        <button
          onClick={() => navigateBackOrReplace(navigate, '/tickets')}
          className="px-4 py-2 bg-accent text-white text-xs font-semibold rounded-xl cursor-pointer"
        >
          Return to Incident Queue
        </button>
      </div>
    );
  }

  const isResolved = ticket.status === 'resolved' || ticket.status === 'closed';
  // Tier truth comes from the shared resolver (canonical first, legacy
  // fallback, unknown stays unknown). The old `normalizeTier` call defaulted
  // every unknown/legacy token to the L1 branch queue.
  const assignedLevel: CanonicalTierLevel | 'unknown' = resolveTicketTier(ticket);
  const assignedTierToken: 'branch' | 'brand_support' | 'developer_team' | null =
    assignedLevel === 'L1_STORE'
      ? 'branch'
      : assignedLevel === 'L2_REGIONAL'
        ? 'brand_support'
        : assignedLevel === 'L3_EXECUTIVE'
          ? 'developer_team'
          : null;
  const assignedTierLabel = assignedTierToken
    ? assignedTierToken.replace('_', ' ')
    : 'Unknown tier — assignment not recorded';
  // Upward-only escalation controls: a same-or-lower tier action is disabled
  // here rather than sent to the server to be rejected (or worse, applied).
  const canEscalateToBrand = canEscalateToTier(ticket, 'brand_support');
  const canEscalateToDeveloper = canEscalateToTier(ticket, 'developer_team');
  const escalationAvailability: Record<string, boolean> = {
    escalate_brand: canEscalateToBrand,
    escalate_dev: canEscalateToDeveloper,
  };
  const diagnostics = (ticket as any).diagnostics || {};
  const timeline = normalizeTimeline((ticket as any).timeline);
  // Diagnostics (raw error stacks, payload copy) are a developer/brand-owner
  // tool — fail-closed: any other or missing role is denied.
  const canViewDiagnostics = user?.role === 'developer' || user?.role === 'brand_owner';
  // Mirror the server ticket route role matrices: resolve/resolveNote and
  // escalate are distinct gates (branch_staff may escalate only;
  // regional_manager may do neither). Only offer the tabs this role may call.
  const canResolveTicket = canResolveTicketRole(user?.role);
  const canEscalateTicket = canEscalateTicketRole(user?.role);
  const visibleResolutionTabs = (
    [
      { key: 'refund', label: 'Refund & Settle', icon: DollarSign },
      { key: 'goodwill', label: 'Goodwill Voucher', icon: Gift },
      { key: 'escalate_brand', label: 'Escalate to Brand (Tier 2)', icon: Building },
      { key: 'escalate_dev', label: 'Escalate to Dev (Tier 3)', icon: Cpu },
      { key: 'standard', label: 'Standard Resolve', icon: CheckCircle2 },
    ] as const
  ).filter(({ key }) => {
    const isEscalation = key === 'escalate_brand' || key === 'escalate_dev';
    return isEscalation ? canEscalateTicket : canResolveTicket;
  });
  const currentActionTab = visibleResolutionTabs.some((tab) => tab.key === activeActionTab)
    ? activeActionTab
    : (visibleResolutionTabs[0]?.key ?? null);

  const handleCopyPayload = async () => {
    const payload = JSON.stringify(
      {
        ticketId: ticket.id,
        ticketNumber: (ticket as any).ticketNumber,
        category: ticket.category,
        branchId: ticket.branchId,
        orderId: ticket.orderId,
        diagnostics,
        message: ticket.message,
      },
      null,
      2
    );
    // M5: the clipboard write is async and can reject (denied permission,
    // insecure context, absent API). Announce the copy only after it resolves;
    // otherwise report an honest failure instead of faking success.
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedPayload(true);
      toast.success('Diagnostics payload copied to clipboard.');
      setTimeout(() => setCopiedPayload(false), 2000);
    } catch {
      toast.error('Copy failed — select the payload and copy it manually.');
    }
  };

  // Partial-refund validation lives in utils/refundValidation (unit-tested):
  // invalid input blocks execution with an inline error — never a fake refund.
  const partialRefundError: string | null =
    currentActionTab === 'refund' && refundType === 'partial'
      ? validatePartialRefundAmount(refundAmountInput, refundable.balance)
      : null;
  const fullyRefunded = refundable.balance !== null && refundable.balance.remainingPaise <= 0;
  const rupees = (paise: number) =>
    `₹${(paise / 100).toLocaleString('en-IN', {
      minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;

  const handleExecuteAction = async () => {
    if (actionSubmittingRef.current) return;
    setSuccessMessage('');
    setActionError('');
    if (currentActionTab === null) return;
    if (
      (currentActionTab === 'refund' ||
        currentActionTab === 'goodwill' ||
        currentActionTab === 'standard') &&
      !canResolveTicket
    ) {
      setActionError('Your role cannot resolve tickets.');
      return;
    }
    if (
      (currentActionTab === 'escalate_brand' || currentActionTab === 'escalate_dev') &&
      !canEscalateTicket
    ) {
      setActionError('Your role cannot escalate tickets.');
      return;
    }
    // Server requires non-empty notes; never send a blank resolution.
    const notes = resolutionNotes.trim() || 'Approved by operator';
    const refreshTicket = async () => {
      await queryClient.invalidateQueries({ queryKey: ['ticket', id] });
      await queryClient.invalidateQueries({ queryKey: ['tickets'] });
    };

    // Loop 3: money-affecting actions resolve SERVER-side (POST
    // /tickets/resolve runs autoRefund / loyalty ledger). A direct Firestore
    // status flip moves no money — success is claimed only on server proof.
    if (currentActionTab === 'refund') {
      if (partialRefundError) return;
      if (fullyRefunded) {
        setActionError('This order is already fully refunded — nothing left to refund.');
        return;
      }
      if (priorPartial && refundType === 'full') {
        setActionError(
          `A partial refund of ${rupees(priorPartial.refundedPaise)} already exists — refund the remaining ${rupees(priorPartial.remainingPaise)} with the partial option; the server refuses a full refund (REFUND_PARTIALS_EXIST).`
        );
        return;
      }
      const action = refundType === 'full' ? 'full_refund' : 'partial_refund';
      const amount = refundType === 'partial' ? Number(refundAmountInput) : undefined;
      actionSubmittingRef.current = true;
      setIsResolving(true);
      try {
        const result = await partnerFunctionsApi.resolveTicket({
          ticketId: id || '',
          action,
          ...(amount !== undefined ? { amount } : {}),
          notes,
        });
        const refundResult = (result as any)?.resolution?.refundResult;
        await refreshTicket();
        setSuccessMessage(ticketRefundSuccessMessage(refundType, amount, refundResult));
        setResolutionNotes(''); // clear only on success — retries keep the notes
      } catch (err) {
        setActionError(ticketRefundErrorMessage(err));
      } finally {
        actionSubmittingRef.current = false;
        setIsResolving(false);
      }
      return;
    } else if (currentActionTab === 'goodwill') {
      actionSubmittingRef.current = true;
      setIsResolving(true);
      try {
        // Loyalty retirement (owner decision 2026-11-20): the coin-credit
        // branch is gone. `POST /tickets/resolve` now refuses the retired
        // coin-credit action with `LOYALTY_RETIRED` (409), so offering it could
        // only ever fail. Coupon requests are still recorded honestly (no issue
        // endpoint exists), never claimed as issued.
        await partnerFunctionsApi.resolveTicket({
          ticketId: id || '',
          action: 'discount_coupon',
          notes: `Coupon request (₹100 goodwill): ${notes}`,
        });
        await refreshTicket();
        setSuccessMessage('Coupon request recorded on the ticket — voucher NOT auto-minted (no issuance endpoint yet). Issue manually via dashboard.');
        setResolutionNotes(''); // clear only on success — retries keep the notes
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : 'Goodwill action failed server-side — ticket left open, nothing issued. Retry or escalate.'
        );
      } finally {
        actionSubmittingRef.current = false;
        setIsResolving(false);
      }
      return;
    } else {
      // The three non-money actions: one guard so a rejected server call can
      // never look like a success (spinner, error banner, ticket unchanged).
      // Routes: POST /tickets/escalate (branch-scoped, notified) and
      // POST /tickets/resolveNote (staff-only, timeline-appended).
      actionSubmittingRef.current = true;
      setIsResolving(true);
      try {
        if (currentActionTab === 'escalate_brand') {
          if (!canEscalateToBrand) {
            throw new Error(
              'This ticket is already at or above Tier 2 (or its tier is unknown) — escalation was not sent.'
            );
          }
          await partnerFunctionsApi.escalateTicket({
            ticketId: id || '',
            targetTier: 'brand_support',
            reason: resolutionNotes.trim() || 'Franchise/Brand policy review required',
          });
          await refreshTicket();
          setSuccessMessage('Escalated to Tier 2 (Brand Support) — the ticket timeline is updated.');
        } else if (currentActionTab === 'escalate_dev') {
          if (!canEscalateToDeveloper) {
            throw new Error(
              'This ticket is already at Tier 3 (or its tier is unknown) — escalation was not sent.'
            );
          }
          const result: any = await partnerFunctionsApi.escalateTicket({
            ticketId: id || '',
            targetTier: 'developer_team',
            reason: resolutionNotes.trim() || 'Technical investigation / API gateway timeout',
          });
          await refreshTicket();
          const snapshotId = result?.snapshotId;
          setSuccessMessage(
            `Escalated to Tier 3 (Developer Team).${snapshotId ? ` Diagnostic snapshot ${snapshotId} recorded.` : ''}`
          );
        } else {
          await partnerFunctionsApi.resolveTicketNote({
            ticketId: id || '',
            resolution: resolutionNotes.trim() || `Resolved by ${user?.name || 'Staff'} (${user?.role || 'team'})`,
          });
          await refreshTicket();
          setSuccessMessage('Incident marked as resolved.');
        }
        setResolutionNotes('');   // clear only on success — retries keep the notes
      } catch (err) {
        setActionError(
          err instanceof Error
            ? err.message
            : 'Request failed — the ticket was not changed. Retry or escalate later.'
        );
      } finally {
        actionSubmittingRef.current = false;
        setIsResolving(false);
      }
    }
  };

  const handleSendReply = async () => {
    if (!replyText.trim() || replySendingRef.current) return;
    replySendingRef.current = true;
    // authorRole is intentionally NOT sent: the server binds the sender and
    // its role to the verified caller, and there is no client-side timeline
    // fallback left to stamp a role into.
    // L5: a rejected send must be reported, not swallowed — and the draft is
    // cleared only once the server call resolves.
    try {
      await addMessage.mutateAsync({
        text: replyText.trim(),
        authorName: user?.name || 'Store Staff',
        visibility: replyMode,
      });
      setReplyText('');
      // Back to the customer-visible default: a one-off internal note must not
      // make the NEXT message silently staff-only.
      setReplyMode('customer');
    } catch (err) {
      toast.error('Reply NOT sent.', {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      replySendingRef.current = false;
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6 select-none">
      {/* Top Bar */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => navigateBackOrReplace(navigate, '/tickets')}
          className="flex min-h-11 items-center space-x-2 px-2 text-xs font-semibold text-zinc-400 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Incident Tickets</span>
        </button>

        <div className="flex items-center space-x-2.5">
          <span
            className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-black ${
              isResolved
                ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800/60'
                : 'bg-rose-950/80 text-rose-400 border border-rose-800/60'
            }`}
          >
            {isResolved ? 'Status: Resolved' : 'Status: Active / Open'}
          </span>
        </div>
      </div>

      {staffNotesUnavailable && (
        <div
          role="alert"
          className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-3 text-xs font-semibold text-amber-200"
        >
          Internal staff notes could not be loaded right now — the timeline below may be missing staff-only notes.
        </div>
      )}

      {/* 3-Tier Progression Stepper */}
      <div className="bg-[#112415] border border-border rounded-2xl p-4 flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-surface-hover text-accent-light">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
              Escalator Level
            </h3>
            <p className="text-sm font-black text-white capitalize">
              {assignedTierLabel}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full md:w-auto">
          {/* Tier 1 */}
          <div
            className={`flex-1 md:flex-initial flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
              assignedTierToken === 'branch'
                ? 'bg-emerald-950 text-emerald-300 border-emerald-600'
                : 'bg-bg text-zinc-500 border-border'
            }`}
          >
            <Store className="w-3.5 h-3.5" />
            <span>Tier 1: Branch</span>
          </div>

          <span className="text-zinc-600">/</span>

          {/* Tier 2 */}
          <div
            className={`flex-1 md:flex-initial flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
              assignedTierToken === 'brand_support'
                ? 'bg-purple-950 text-purple-300 border-purple-600'
                : 'bg-bg text-zinc-500 border-border'
            }`}
          >
            <Building className="w-3.5 h-3.5" />
            <span>Tier 2: Brand Review</span>
          </div>

          <span className="text-zinc-600">/</span>

          {/* Tier 3 */}
          <div
            className={`flex-1 md:flex-initial flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
              assignedTierToken === 'developer_team'
                ? 'bg-rose-950 text-rose-300 border-rose-600 animate-pulse'
                : 'bg-bg text-zinc-500 border-border'
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>Tier 3: Dev Team</span>
          </div>
        </div>
      </div>

      {/* Main Incident Card */}
      <div className="bg-surface border border-border rounded-2xl p-6 space-y-6 text-white shadow-xl">
        {/* Title & Metadata */}
        <div className="border-b border-border pb-5 space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-xl font-bold text-white tracking-wide">
                {ticket.title || (ticket as any).subject || ticket.message?.slice(0, 70)}
              </h1>
              <p className="text-xs text-zinc-400">
                Ticket ID: <span className="font-mono text-zinc-200">{(ticket as any).ticketNumber || ticket.id}</span>
                {ticket.orderId && (
                  <span className="ml-3">
                    Linked Order:{' '}
                    <Link
                      to={`/orders/${ticket.orderId}`}
                      className="font-mono text-amber-400 hover:underline inline-flex items-center gap-1"
                    >
                      <ShoppingBag className="w-3 h-3" />
                      #{ticket.orderId}
                    </Link>
                  </span>
                )}
              </p>
            </div>

            <div className="p-3 rounded-2xl bg-surface-hover text-accent-light shrink-0">
              <ShieldAlert className="w-6 h-6" />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-300 pt-2">
            <span className="flex items-center gap-1.5 bg-bg px-3 py-1 rounded-xl border border-border">
              <Store className="w-3.5 h-3.5 text-accent-light" />
              <span>{ticket.branchName || ticket.branchId}</span>
            </span>

            <span className="flex items-center gap-1.5 bg-bg px-3 py-1 rounded-xl border border-border">
              <User className="w-3.5 h-3.5 text-zinc-400" />
              <span>Customer: {ticket.raisedByName || ticket.raisedById}</span>
            </span>

            {(ticket as any).customerPhone && (
              <span className="bg-bg px-3 py-1 rounded-xl border border-border font-mono text-zinc-400">
                {(ticket as any).customerPhone}
              </span>
            )}

            <span className="flex items-center gap-1.5 bg-bg px-3 py-1 rounded-xl border border-border">
              <Clock className="w-3.5 h-3.5 text-zinc-400" />
              <span>
                {ticketCreatedAtLabel(ticket.createdAt)}
              </span>
            </span>
          </div>
        </div>

        {/* Issue Description */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold text-zinc-400 uppercase tracking-wider">
            Issue Description
          </h3>
          <div className="bg-bg border border-border rounded-xl p-4 text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap">
            {ticket.message || (ticket as any).description || 'No description provided.'}
          </div>
        </div>

        {/* Customer photo evidence — the attachments the customer uploaded.
            Renders nothing when there are none. TicketEvidence validates each
            customer-supplied URL against OUR configured Storage bucket and the
            support-evidence/<uid>/ shape; refused references get an explicit
            "could not be verified" state, never a foreign-host fetch. */}
        <TicketEvidence
          attachments={ticket.attachments}
          ticketLabel={(ticket as any).ticketNumber || ticket.id}
        />

        {/* Developer Diagnostics Drawer — role-gated (developer/brand_owner
            only, fail-closed) and only for Tier 3 or when diagnostics present) */}
        {canViewDiagnostics && (assignedTierToken === 'developer_team' || Object.keys(diagnostics).length > 0) && (
          <div className="bg-[#0A0C0A] border-2 border-rose-800/60 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCode className="w-4 h-4 text-rose-400" />
                <h4 className="text-xs font-black text-rose-300 uppercase tracking-wider">
                  Tier 3 Developer Diagnostics Snapshot
                </h4>
              </div>

              <button
                onClick={handleCopyPayload}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-hover hover:bg-[#284f30] text-emerald-300 text-[11px] font-bold border border-[#2e5e39] transition-colors cursor-pointer"
              >
                {copiedPayload ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedPayload ? 'Copied Payload!' : 'Copy Payload'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px] font-mono">
              <div className="bg-[#112415] p-2.5 rounded-xl border border-border">
                <span className="text-zinc-500 block">Razorpay Payment ID</span>
                <span className="text-amber-400 font-bold">{diagnostics.razorpayPaymentId || 'N/A'}</span>
              </div>
              <div className="bg-[#112415] p-2.5 rounded-xl border border-border">
                <span className="text-zinc-500 block">Petpooja Order ID</span>
                <span className="text-emerald-400 font-bold">{diagnostics.petpoojaOrderId || 'N/A'}</span>
              </div>
              <div className="bg-[#112415] p-2.5 rounded-xl border border-border">
                <span className="text-zinc-500 block">Client Platform</span>
                <span className="text-cyan-400 font-bold">{diagnostics.clientAppVersion || 'Unknown'}</span>
              </div>
            </div>

            {diagnostics.errorStack && (
              <pre className="bg-[#050705] p-3 rounded-xl border border-rose-900/40 text-[10px] font-mono text-rose-300 overflow-x-auto">
                {diagnostics.errorStack}
              </pre>
            )}
          </div>
        )}

        {/* Resolution Summary if already resolved */}
        {isResolved && ticket.resolution && (
          <div role="status" className="bg-emerald-950/40 border border-emerald-800/60 rounded-xl p-4 space-y-1.5 text-xs">
            <div className="flex items-center space-x-2 text-emerald-400 font-bold">
              <CheckCircle2 className="w-4 h-4" />
              <span>Resolution Applied</span>
            </div>
            <p className="text-zinc-200 leading-relaxed">{ticket.resolution}</p>
          </div>
        )}

        {/* Success Alert Banner */}
        {successMessage && (
          <div role="status" className="bg-emerald-950 border border-emerald-700 rounded-xl p-3.5 text-xs text-emerald-300 font-bold flex items-center space-x-2 shadow-md">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>{successMessage}</span>
          </div>
        )}

        {/* Server-action failure banner — money did NOT move, ticket left open */}
        {actionError && (
          <div role="alert" className="bg-red-950 border border-red-700 rounded-xl p-3.5 text-xs text-red-300 font-bold flex items-center space-x-2 shadow-md">
            <AlertCircle className="w-4 h-4 text-red-400" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Read-only role: the server refuses this role's ticket writes, so say
            so instead of offering resolution/escalation controls. */}
        {!isResolved && currentActionTab === null && (
          <div
            role="note"
            className="bg-bg border border-border rounded-2xl p-4 text-xs font-bold text-amber-200"
          >
            Read-only: your role can view this ticket but cannot resolve, refund, or escalate it.
          </div>
        )}

        {/* Unified 5-Tab Action Panel (Active if not resolved or for updates) */}
        {!isResolved && currentActionTab !== null && (
          <div className="bg-bg border border-border rounded-2xl p-5 space-y-4">
            <h3 className="text-xs font-bold text-zinc-300 uppercase tracking-wider flex items-center gap-2">
              <Zap className="w-4 h-4 text-accent-light" />
              <span>Ticket resolution</span>
            </h3>

            {/* Action Tabs */}
            <div className="flex flex-wrap gap-2">
              {visibleResolutionTabs.map(({ key, label }) => {
                const isEscalationTab = key === 'escalate_brand' || key === 'escalate_dev';
                const isDisabled = isEscalationTab && escalationAvailability[key] === false;
                return (
                  <button
                    key={key}
                    onClick={() => setActiveActionTab(key)}
                    disabled={isDisabled}
                    title={
                      isDisabled
                        ? 'This ticket is already at or above this tier (or its tier is unknown) — escalation would not move it up.'
                        : undefined
                    }
                    aria-disabled={isDisabled}
                    aria-pressed={currentActionTab === key}
                    aria-selected={currentActionTab === key}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                      isDisabled
                        ? 'bg-surface text-zinc-600 border border-border cursor-not-allowed opacity-60'
                        : currentActionTab === key
                          ? 'bg-accent text-white shadow-sm cursor-pointer'
                          : 'bg-surface text-zinc-400 hover:text-white border border-border cursor-pointer'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Tab 1: Refund & Settle */}
            {currentActionTab === 'refund' && (
              <div className="bg-[#112415] p-4 rounded-xl border border-border space-y-3">
                <div className="flex items-center gap-3 text-xs">
                  <label
                    className={`flex items-center gap-1.5 text-white font-bold ${
                      priorPartial ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                    }`}
                  >
                    <input
                      type="radio"
                      name="refundType"
                      checked={refundType === 'full'}
                      disabled={priorPartial !== null}
                      aria-disabled={priorPartial !== null}
                      title={
                        priorPartial
                          ? 'A partial refund already exists — the server refuses a full refund (REFUND_PARTIALS_EXIST).'
                          : undefined
                      }
                      onChange={() => setRefundType('full')}
                      className="accent-[#D95D0F]"
                    />
                    <span>100% Full Order Refund</span>
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer text-white font-bold">
                    <input
                      type="radio"
                      name="refundType"
                      checked={refundType === 'partial'}
                      onChange={() => setRefundType('partial')}
                      className="accent-[#D95D0F]"
                    />
                    <span>Custom Partial Refund (INR)</span>
                  </label>
                </div>

                {priorPartial && (
                  <p role="note" className="text-[11px] font-bold text-amber-300">
                    A partial refund of {rupees(priorPartial.refundedPaise)} was already issued - a full refund is refused. Refund only the remaining {rupees(priorPartial.remainingPaise)} explicitly.
                    {priorPartial.remainingPaise % 100 !== 0 && (
                      <> The {rupees(priorPartial.remainingPaise % 100)} below one rupee cannot be entered here - refund the whole rupees and escalate that remainder.</>
                    )}
                  </p>
                )}

                {refundType === 'partial' && (
                  <div className="max-w-xs space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-zinc-400 font-bold">₹</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="Amount to refund (e.g. 99)"
                        aria-label="Partial refund amount in rupees"
                        value={refundAmountInput}
                        onChange={(e) => setRefundAmountInput(e.target.value)}
                        aria-invalid={!!partialRefundError}
                        aria-describedby={partialRefundError ? 'partial-refund-error' : undefined}
                        className="w-full px-3 py-1.5 bg-bg border border-border rounded-xl text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
                      />
                    </div>
                    {partialRefundError && (
                      <p id="partial-refund-error" role="alert" className="text-[11px] font-bold text-rose-400">
                        {partialRefundError}
                      </p>
                    )}
                  </div>
                )}

                <p className="text-[11px] text-zinc-300" data-testid="refund-balance">
                  {refundable.isLoading
                    ? 'Loading the refundable balance…'
                    : refundable.balance
                      ? `Captured ${rupees(refundable.balance.capturedPaise)} · already refunded ${rupees(refundable.balance.refundedPaise)} · ${rupees(refundable.balance.remainingPaise)} left to refund`
                      : 'Refundable balance unavailable for this order — the server still refuses anything above what was captured.'}
                </p>

                <p className="text-[11px] text-zinc-400">
                  Refunds are processed server-side. Nothing moves until the server confirms, and the result appears in this ticket's audit trail.
                </p>
              </div>
            )}

            {/* Tab 2: Goodwill Voucher — the coin-credit option is retired
                (loyalty is off and the server refuses the retired coin
                action). */}
            {currentActionTab === 'goodwill' && (
              <div className="bg-[#112415] p-4 rounded-xl border border-border space-y-3">
                <p className="text-[11px] text-zinc-400">
                  Goodwill is recorded as a coupon REQUEST on the ticket. No voucher is minted automatically.
                </p>
              </div>
            )}

            {/* Tab 3: Escalate to Brand Support */}
            {currentActionTab === 'escalate_brand' && (
              <div className="bg-[#112415] p-4 rounded-xl border border-border text-xs text-purple-300 space-y-1">
                <span className="font-bold">Franchise & Policy Escalation:</span>
                <p className="text-[11px] text-zinc-400">
                  Reassigns this ticket to Brand Owner & Regional Support desk with SMS/Push alert for franchise boundary mediation or customer compensation exception.
                </p>
              </div>
            )}

            {/* Tab 4: Escalate to Dev Team */}
            {currentActionTab === 'escalate_dev' && (
              <div className="bg-[#112415] p-4 rounded-xl border border-border text-xs text-rose-300 space-y-1">
                <span className="font-bold">P0 Bug Escalation:</span>
                <p className="text-[11px] text-zinc-400">
                  Sends this ticket to the developer team with technical context (order, transaction, and error references) attached for investigation.
                </p>
              </div>
            )}

            {/* Resolution Notes Input */}
            <div className="space-y-1.5">
              <label htmlFor="ticket-resolution-notes" className="text-[11px] font-bold text-zinc-400">Resolution / Escalation Notes</label>
              <textarea
                id="ticket-resolution-notes"
                rows={2}
                placeholder="Explain the resolution or reason for escalation..."
                value={resolutionNotes}
                onChange={(e) => setResolutionNotes(e.target.value)}
                className="w-full p-3 bg-bg border border-border rounded-xl text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
              />
            </div>

            {/* Submit Action Button */}
            <button
              onClick={handleExecuteAction}
              disabled={isResolving || !!partialRefundError}
              className="w-full py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-white font-black text-xs uppercase tracking-wider shadow-md transition-colors cursor-pointer min-h-[44px]"
            >
              {isResolving ? 'Processing Server Action…' : (
                <>
                  {currentActionTab === 'refund' && 'Execute Refund & Resolve'}
                  {currentActionTab === 'goodwill' && 'Issue Goodwill & Resolve'}
                  {currentActionTab === 'escalate_brand' && 'Confirm Escalation to Brand Support'}
                  {currentActionTab === 'escalate_dev' && 'Dispatch P0 Snapshot to Developer Team'}
                  {currentActionTab === 'standard' && 'Confirm Resolution'}
                </>
              )}
            </button>
          </div>
        )}

        {/* Timeline & Reply Thread */}
        <div className="border-t border-border pt-5 space-y-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-accent-light" />
            <h3 className="text-xs font-bold text-zinc-300 uppercase tracking-wider">
              Incident Audit Trail & Messages ({timeline.length})
            </h3>
          </div>

          <div className="space-y-2.5">
            {timeline.length === 0 ? (
              <p className="text-xs text-zinc-500 italic">No messages logged yet.</p>
            ) : (
              timeline.map((event: any, idx: number) => (
                <div
                  key={idx}
                  className="bg-bg p-3 rounded-xl border border-border text-xs space-y-1"
                >
                  <div className="flex items-center justify-between text-zinc-400">
                    <span className="font-bold text-white">
                      {event.actorName} <span className="text-[10px] text-zinc-500 capitalize">({event.actorRole})</span>
                      {event.visibility === 'internal' && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-800/60 text-[9px] font-bold uppercase tracking-wider">
                          Internal
                        </span>
                      )}
                    </span>
                    <span className="text-[10px] font-mono">{event.timestamp}</span>
                  </div>
                  <p className="text-zinc-200">{event.message}</p>
                </div>
              ))
            )}
          </div>

          {/* Composer: the mode is explicit, so staff-only text and the
              customer-visible reply can never share one ambiguous box. */}
          <div className="space-y-2 pt-2">
            <div
              role="tablist"
              aria-label="Message visibility"
              className="inline-flex items-center gap-1 p-1 bg-bg border border-border rounded-xl"
            >
              <button
                type="button"
                role="tab"
                aria-selected={replyMode === 'customer'}
                onClick={() => setReplyMode('customer')}
                className={`min-h-11 px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer flex items-center gap-1.5 ${
                  replyMode === 'customer'
                    ? 'bg-emerald-950/80 text-emerald-300 border border-emerald-800/60'
                    : 'text-zinc-400 hover:text-white border border-transparent'
                }`}
              >
                <Send className="w-3 h-3" />
                Reply to customer
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={replyMode === 'internal'}
                onClick={() => setReplyMode('internal')}
                className={`min-h-11 px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer flex items-center gap-1.5 ${
                  replyMode === 'internal'
                    ? 'bg-amber-950/80 text-amber-300 border border-amber-800/60'
                    : 'text-zinc-400 hover:text-white border border-transparent'
                }`}
              >
                <Lock className="w-3 h-3" />
                Internal note
              </button>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label={replyMode === 'internal' ? 'Internal note (staff only)' : 'Reply to customer'}
                placeholder={
                  replyMode === 'internal'
                    ? 'Add a staff-only note (the customer never sees it)...'
                    : 'Reply to the customer...'
                }
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSendReply()}
                className="flex-1 min-h-11 px-4 py-2.5 bg-bg border border-border rounded-xl text-base sm:text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
              />
              <button
                onClick={handleSendReply}
                disabled={!replyText.trim() || addMessage.isPending}
                className={`min-h-11 px-4 py-2.5 border font-bold text-xs rounded-xl transition-colors disabled:opacity-50 cursor-pointer flex items-center gap-1.5 ${
                  replyMode === 'internal'
                    ? 'bg-amber-950/60 hover:bg-amber-900/60 text-amber-300 border-amber-800/60'
                    : 'bg-surface-hover hover:bg-[#284f30] text-emerald-300 border-[#2e5e39]'
                }`}
              >
                {replyMode === 'internal' ? (
                  <Lock className="w-3.5 h-3.5" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{replyMode === 'internal' ? 'Save note' : 'Send'}</span>
              </button>
            </div>
            {replyMode === 'internal' && (
              <p className="text-[10px] text-amber-300/80">
                Internal notes are visible to staff only — the customer is never shown
                this text and is never notified.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default TicketDetailPage;
