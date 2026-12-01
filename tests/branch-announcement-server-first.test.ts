/**
 * Loop 5 / review MEDIUM — a launch broadcast is SERVER-FIRST.
 *
 * The vitiated order recorded the announcement in `branch_announcements`, then
 * fanned out over FCM. A refused fan-out therefore left a customer-app bulletin
 * for subscribers who were never pushed, and the operator's only evidence was a
 * toast: the row said "announcement", the world said "nobody was told".
 *
 * Now the fan-out runs first. A refusal rejects and writes NOTHING (the modal
 * then reports "NOT notified"); only an accepted fan-out earns the audit record,
 * and that record states `fanoutStatus: 'sent'`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  mutations: [] as any[],
  addDoc: vi.fn(async (_ref: unknown, _data: Record<string, unknown>) => ({ id: 'ann_1' })),
  broadcastToTopic: vi.fn(async (_payload: unknown) => ({ success: true })),
  /** Ordered log of the two side effects, to prove the sequence. */
  order: [] as string[],
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [], isLoading: false, error: null }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: (options: any) => {
    h.mutations.push(options);
    return { mutateAsync: (vars: any) => options.mutationFn(vars), isPending: false };
  },
}));

vi.mock('@/config/firebase', () => ({ db: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, path: string) => ({ path }),
  doc: (_db: unknown, path: string, id: string) => ({ path, id }),
  getDocs: vi.fn(async () => ({ docs: [] })),
  addDoc: (ref: any, data: Record<string, unknown>) => {
    h.order.push('record');
    return h.addDoc(ref, data);
  },
  updateDoc: vi.fn(async () => undefined),
  setDoc: vi.fn(async () => undefined),
  Timestamp: { now: () => ({ seconds: 1 }), fromDate: (d: Date) => ({ seconds: d.getTime() / 1000 }) },
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'uid_1', role: 'brand_owner', branchIds: [] } }),
}));

vi.mock('@/utils/branchSecrets', () => ({
  BRANCH_SECRET_KEYS: ['petpoojaStoreId'],
  restIDsForStoreId: () => [],
  canReadBranchSecrets: () => true,
  readBranchSecrets: async () => null,
  writeBranchSecrets: async () => undefined,
}));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    broadcastToTopic: async (payload: unknown) => {
      h.order.push('fanout');
      return h.broadcastToTopic(payload);
    },
  },
}));

import { useBranches } from '@/hooks/useBranches';

/** The hook declares five mutations; index 1 is `broadcastLaunchAlert`. */
function broadcastMutation(): { mutationFn: (vars: any) => Promise<any> } {
  h.mutations.length = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- test harness invokes the hook directly
  useBranches();
  expect(h.mutations).toHaveLength(5);
  return h.mutations[1];
}

const alert = {
  branchId: 'branch_vadodara_future',
  branchName: 'Burgonomics Vadodara Alkapuri',
  title: 'Opening soon',
  body: 'Grills are warming up.',
};

beforeEach(() => {
  h.mutations.length = 0;
  h.order.length = 0;
  h.addDoc.mockClear().mockResolvedValue({ id: 'ann_1' });
  h.broadcastToTopic.mockReset().mockResolvedValue({ success: true });
});

describe('useBranches.broadcastLaunchAlert — fan-out first, record second', () => {
  it('writes no announcement at all when the push server refuses the fan-out', async () => {
    h.broadcastToTopic.mockResolvedValueOnce({ success: false });
    const { mutationFn } = broadcastMutation();

    await expect(mutationFn(alert)).rejects.toThrow(/NOT sent/i);

    // No "sent" record, and in fact no record: the customer app must not show
    // a bulletin for subscribers who were never pushed.
    expect(h.addDoc).not.toHaveBeenCalled();
    expect(h.order).toEqual(['fanout']);
  });

  it('writes no announcement when the fan-out call itself rejects', async () => {
    h.broadcastToTopic.mockRejectedValueOnce(new Error('functions/unavailable'));
    const { mutationFn } = broadcastMutation();

    await expect(mutationFn(alert)).rejects.toThrow('functions/unavailable');
    expect(h.addDoc).not.toHaveBeenCalled();
  });

  it('records the announcement only after an accepted fan-out, flagged sent', async () => {
    const { mutationFn } = broadcastMutation();

    await mutationFn(alert);

    expect(h.order).toEqual(['fanout', 'record']);
    expect(h.addDoc).toHaveBeenCalledTimes(1);
    const [ref, data] = h.addDoc.mock.calls[0] as [any, Record<string, unknown>];
    expect(ref.path).toBe('branch_announcements');
    expect(data).toMatchObject({
      branchId: alert.branchId,
      branchName: alert.branchName,
      title: alert.title,
      body: alert.body,
      targetTopic: `upcoming_${alert.branchId}`,
      fanoutStatus: 'sent',
    });
  });

  it('sends the fan-out to the outlet topic the record names', async () => {
    const { mutationFn } = broadcastMutation();

    await mutationFn(alert);

    expect(h.broadcastToTopic).toHaveBeenCalledWith({
      topic: `upcoming_${alert.branchId}`,
      title: alert.title,
      body: alert.body,
    });
  });
});
