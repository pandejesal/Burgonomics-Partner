/**
 * TicketDetailPage — a captured order with a prior partial refund cannot take
 * `full_refund` (the server refuses it with REFUND_PARTIALS_EXIST). When the
 * refundable balance is known, the form must open on the explicit remainder:
 * full option disabled, partial selected, amount prefilled with the remaining
 * rupees, and a short note explaining why.
 *
 * A null balance is deliberately left alone — the server stays authoritative.
 *
 * Node-env render harness copied from
 * tests/coder-wave2-ticket-detail-honesty.test.tsx (no DOM / no jsdom).
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Balance = { capturedPaise: number; refundedPaise: number; remainingPaise: number };

const reactState = vi.hoisted(() => ({
  index: 0,
  overrides: new Map<number, unknown>(),
  setters: [] as Array<(value: unknown) => void>,
}));

const ticketState = vi.hoisted(() => ({
  ticket: {} as Record<string, unknown>,
  addMessage: { mutateAsync: vi.fn(), isPending: false },
}));

const balanceState = vi.hoisted(() => ({
  balance: null as Balance | null,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const hookIndex = reactState.index;
      reactState.index += 1;
      const setter = vi.fn();
      reactState.setters.push(setter);
      const value = reactState.overrides.has(hookIndex)
        ? reactState.overrides.get(hookIndex)
        : initial;
      return [value, setter];
    },
    useEffect: vi.fn(),
    // The page now uses a synchronous in-flight ref; direct component calls in
    // this node harness have no React dispatcher, so provide a plain ref.
    useRef: (initial: unknown) => ({ current: initial }),
  };
});

vi.mock('react-router-dom', () => ({
  Link: () => null,
  useParams: () => ({ id: 'ticket_1' }),
  useNavigate: () => vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

// The one thing this file changes from the honesty harness: a known partial
// balance instead of the unknown/null state.
vi.mock('@/hooks/useRefundableBalance', () => ({
  useRefundableBalance: () => ({
    balance: balanceState.balance,
    isLoading: false,
    unavailable: balanceState.balance === null,
  }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { role: 'branch_owner', name: 'Store Owner' } }),
}));

vi.mock('@/hooks/useTicket', () => ({
  useTicket: () => ({
    ticket: ticketState.ticket,
    isLoading: false,
    addMessage: ticketState.addMessage,
  }),
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    resolveTicket: vi.fn(),
    escalateTicket: vi.fn(),
    resolveTicketNote: vi.fn(),
  },
}));

vi.mock('@/utils/ticketContract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/ticketContract')>();
  return {
    ...actual,
    normalizeTier: (raw: unknown) => (typeof raw === 'string' ? raw : 'branch'),
    normalizeTimeline: (raw: unknown) => (Array.isArray(raw) ? raw : []),
  };
});

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { TicketDetailPage } from '@/pages/TicketDetailPage';
import { validatePartialRefundAmount } from '@/utils/refundValidation';

function walk(node: ReactNode, visit: (el: ReactElement<any>) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!isValidElement(node)) return;
  visit(node as ReactElement<any>);
  walk((node.props as { children?: ReactNode }).children, visit);
}

function flattenText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map((child) => flattenText(child)).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return flattenText(node.props.children);
  return '';
}

/** Render the element tree and collect the inputs / text the assertions need. */
function snapshot() {
  const tree = TicketDetailPage();
  const radios: Array<ReactElement<any>> = [];
  const amountInputs: Array<ReactElement<any>> = [];
  let note = '';
  walk(tree, (el) => {
    if (el.type === 'input' && el.props.name === 'refundType' && el.props.type === 'radio') {
      radios.push(el);
    }
    if (
      el.type === 'input' &&
      el.props['aria-label'] === 'Partial refund amount in rupees'
    ) {
      amountInputs.push(el);
    }
    if (el.type === 'p' && el.props.role === 'note') note = flattenText(el);
  });
  return { tree, radios, amountInputs, note };
}

describe('TicketDetailPage: partial refund already exists', () => {
  beforeEach(() => {
    reactState.index = 0;
    reactState.overrides.clear();
    reactState.setters.length = 0;
    vi.clearAllMocks();
    ticketState.addMessage.mutateAsync = vi.fn();
    ticketState.ticket = {
      id: 'ticket_1',
      ticketNumber: 'TKT-1',
      title: 'Cold burger',
      category: 'food_quality',
      branchId: 'branch_1',
      branchName: 'Surat Adajan',
      orderId: 'ord_1',
      message: 'Burger arrived cold',
      raisedByName: 'Aarav',
      status: 'open',
      assignedTo: { tier: 'branch' },
      diagnostics: {},
      timeline: [],
      createdAt: { toDate: () => new Date('2026-10-01T10:00:00Z') },
    };
  });

  it('disables full, selects partial and prefills the remainder (₹200 of ₹500 refunded)', () => {
    // captured ₹500, already refunded ₹200 → ₹300 left.
    balanceState.balance = {
      capturedPaise: 50000,
      refundedPaise: 20000,
      remainingPaise: 30000,
    };

    const { radios, amountInputs, note, tree } = snapshot();

    expect(radios).toHaveLength(2);
    const [full, partial] = radios;
    expect(full.props.disabled).toBe(true);
    expect(full.props['aria-disabled']).toBe(true);
    expect(full.props.checked).toBe(false);
    expect(partial.props.checked).toBe(true);
    expect(partial.props.disabled).not.toBe(true);

    expect(amountInputs).toHaveLength(1);
    expect(amountInputs[0].props.value).toBe('300');

    expect(note).toContain('already issued');
    expect(note).toContain('Refund only the remaining ₹300 explicitly');
    expect(flattenText(tree)).toContain('already refunded ₹200');
  });

  it('floors a fractional remainder to whole rupees and explains the paise', () => {
    // captured 50000, refunded 30050 -> remaining 19950 (199.50 rupees).
    balanceState.balance = {
      capturedPaise: 50000,
      refundedPaise: 30050,
      remainingPaise: 19950,
    };

    const { amountInputs, note } = snapshot();

    expect(amountInputs).toHaveLength(1);
    expect(amountInputs[0].props.value).toBe('199');
    expect(validatePartialRefundAmount('199', balanceState.balance)).toBeNull();
    // The 50 paise cannot be entered through the whole-rupee field; the note
    // must say so rather than leave a silently unsubmittable form.
    expect(note).toContain('below one rupee');
    expect(note).toContain('0.50');
  });

  it('an unknown (null) balance keeps the original full-refund default', () => {
    balanceState.balance = null;

    const { radios, amountInputs, note } = snapshot();

    const [full, partial] = radios;
    expect(full.props.disabled).not.toBe(true);
    expect(full.props.checked).toBe(true);
    expect(partial.props.checked).toBe(false);
    expect(amountInputs).toHaveLength(0);
    expect(note).toBe('');
    expect(flattenText(snapshot().tree)).toContain('balance unavailable');
  });

  it('a capture with no prior partial still offers the full refund', () => {
    balanceState.balance = {
      capturedPaise: 50000,
      refundedPaise: 0,
      remainingPaise: 50000,
    };

    const { radios, note } = snapshot();

    expect(radios[0].props.disabled).not.toBe(true);
    expect(radios[0].props.checked).toBe(true);
    expect(note).toBe('');
  });
});
