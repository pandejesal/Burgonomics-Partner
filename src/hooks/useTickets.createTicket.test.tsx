/**
 * useTickets.createTicket wire contract (audit fix 1):
 * - attachments/orderId/customerPhone from the modal must reach
 *   partnerFunctionsApi.createTicket (server schema), trimmed/deduped/capped,
 *   with blank optionals omitted rather than sent empty.
 * - a non-branch Initial Tier must reach the server by escalating the
 *   just-created ticket (POST /tickets/escalate) — the server always creates
 *   at Branch tier, so without this step Tier 2/3 choices were silently
 *   recorded as Tier 1.
 * - if that escalation fails, the error must say the ticket EXISTS at Branch
 *   tier (with its number), never a clean failure that invites a duplicate.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  createTicket: vi.fn(),
  escalateTicket: vi.fn(),
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    createTicket: api.createTicket,
    escalateTicket: api.escalateTicket,
  },
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({
    user: { id: 'u1', role: 'branch_staff', name: 'Staff One', email: 's@x.in', branchIds: ['b1'] },
  }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedBranchId: 'b1' }),
}));
vi.mock('@/config/firebase', () => ({ db: { __mockDb: true } }));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments }),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments }),
  getDoc: async () => ({ exists: () => false, data: () => undefined }),
  query: (base: unknown, ...constraints: unknown[]) => ({ base, constraints }),
  where: (...args: unknown[]) => ({ kind: 'where', args }),
  orderBy: (...args: unknown[]) => ({ kind: 'orderBy', args }),
  limit: (n: number) => ({ kind: 'limit', count: n }),
  getDocs: async () => ({ docs: [], forEach: () => {} }),
  Timestamp: {
    fromMillis: (ms: number) => ({ toMillis: () => ms }),
    now: () => ({ toMillis: () => Date.now() }),
  },
}));

import { useTickets } from './useTickets';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let hook: ReturnType<typeof useTickets>;
let client: QueryClient;

function Harness() {
  hook = useTickets({ tier: 'all' });
  return null;
}

beforeEach(async () => {
  api.createTicket.mockReset();
  api.escalateTicket.mockReset();
  api.createTicket.mockResolvedValue({ id: 'tkt_new', ticketNumber: 'TKT-1001' });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.clearAllMocks();
});

describe('useTickets.createTicket forwarding + initial-tier escalation', () => {
  it('forwards trimmed/deduped attachments, orderId and customerPhone to the server', async () => {
    await act(async () => {
      await hook.createTicket.mutateAsync({
        branchId: 'b1',
        title: 'Missing fries',
        message: 'Fries missing from bag',
        attachments: ['  https://a/x.jpg ', 'https://a/x.jpg', '', ' https://a/y.jpg'],
        orderId: '  ord_77 ',
        customerPhone: ' +91 98251 12345 ',
      });
    });

    expect(api.createTicket).toHaveBeenCalledTimes(1);
    expect(api.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'b1',
        attachments: ['https://a/x.jpg', 'https://a/y.jpg'],
        orderId: 'ord_77',
        customerPhone: '+91 98251 12345',
      }),
    );
    expect(api.escalateTicket).not.toHaveBeenCalled();
  });

  it('omits blank optional fields instead of sending empty strings', async () => {
    await act(async () => {
      await hook.createTicket.mutateAsync({
        branchId: 'b1',
        title: 'Bag issue',
        message: 'Bag tore open',
        attachments: [],
        orderId: '   ',
        customerPhone: '',
      });
    });

    const sent = api.createTicket.mock.calls[0][0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('attachments');
    expect(sent).not.toHaveProperty('orderId');
    expect(sent).not.toHaveProperty('customerPhone');
  });

  it('escalates the just-created ticket when a non-branch tier is chosen', async () => {
    api.escalateTicket.mockResolvedValue({ success: true });
    let result: unknown;
    await act(async () => {
      result = await hook.createTicket.mutateAsync({
        branchId: 'b1',
        title: 'Payment stuck',
        message: 'UPI captured, POS silent',
        targetTier: 'developer_team',
      });
    });

    expect(api.escalateTicket).toHaveBeenCalledTimes(1);
    expect(api.escalateTicket).toHaveBeenCalledWith(
      expect.objectContaining({ ticketId: 'tkt_new', targetTier: 'developer_team' }),
    );
    expect(result).toMatchObject({ id: 'tkt_new', escalatedToTier: 'developer_team' });
  });

  it('branch tier does not call escalate', async () => {
    await act(async () => {
      await hook.createTicket.mutateAsync({
        branchId: 'b1',
        title: 'Printer jam',
        message: 'Printer 2 jammed',
        targetTier: 'branch',
      });
    });

    expect(api.createTicket).toHaveBeenCalledTimes(1);
    expect(api.escalateTicket).not.toHaveBeenCalled();
  });

  it('escalation failure says the ticket exists at Branch tier — no duplicate raise', async () => {
    api.escalateTicket.mockRejectedValue(new Error('tier not allowed'));
    await act(async () => {
      await expect(
        hook.createTicket.mutateAsync({
          branchId: 'b1',
          title: 'Refund dispute',
          message: 'Customer disputes refund',
          targetTier: 'brand_support',
        }),
      ).rejects.toThrow(/was created at Branch tier.*do not raise a duplicate/i);
    });
    expect(api.createTicket).toHaveBeenCalledTimes(1);
  });
});
