import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  queryOpts: null as null | { queryFn: () => Promise<any> },
  user: { id: 'u_brand', role: 'brand_owner', branchIds: [] } as Record<string, any> | null,
}));

vi.mock('@/config/firebase', () => ({ db: { kind: 'db' } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign(() => ({ user: h.user }), {
    getState: () => ({ user: h.user }),
  }),
}));
vi.mock('@/stores/appStore', () => ({
  useAppStore: () => ({ selectedCity: 'all', selectedBranchId: 'all' }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryFn: () => Promise<any> }) => {
    h.queryOpts = opts;
    return { data: undefined, isLoading: false, isError: false, error: null, refetch: vi.fn() };
  },
  useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/'), id: segments.at(-1) }),
  query: (target: { path: string }) => target,
  where: (...args: unknown[]) => ({ __where: args }),
  orderBy: (...args: unknown[]) => ({ __orderBy: args }),
  limit: (n: number) => ({ __limit: n }),
  getDoc: (ref: { path: string }) => h.getDoc(ref),
  getDocs: (ref: { path: string }) => h.getDocs(ref),
  Timestamp: { now: () => ({ toMillis: () => Date.now() }), fromMillis: (ms: number) => ({ toMillis: () => ms }) },
}));

import { readAllBranchSecrets, readBranchSecrets } from '../src/utils/branchSecrets';
import { normalizeOrderDoc } from '../src/utils/orderContract';
import { useCustomers } from '../src/hooks/useCustomers';
import { useTicket } from '../src/hooks/useTicket';
import { useUsers } from '../src/hooks/useUsers';

beforeEach(() => {
  vi.clearAllMocks();
  h.queryOpts = null;
  h.user = { id: 'u_brand', role: 'brand_owner', branchIds: [] };
});

describe('Wave D4 honesty regressions (Partner)', () => {
  it('readBranchSecrets and readAllBranchSecrets propagate Firestore errors', async () => {
    h.getDoc.mockRejectedValueOnce(new Error('permission-denied'));
    await expect(readBranchSecrets('hl-road')).rejects.toThrow('permission-denied');

    h.getDocs.mockRejectedValueOnce(new Error('unavailable'));
    await expect(readAllBranchSecrets()).rejects.toThrow('unavailable');
  });

  it('normalizeOrderDoc preserves packagingFee and discount/promoDiscount', () => {
    const order = normalizeOrderDoc('ord_d4', {
      status: 'confirmed',
      subtotal: 300,
      tax: 16,
      deliveryFee: 40,
      total: 326,
      pricing: { packagingFee: 20, taxModel: 'exclusive' },
      totals: { promoDiscount: 50 },
    });
    expect(order.packagingFee).toBe(20);
    expect(order.discount).toBe(50);
  });

  it('useCustomers marks lifetimeDegraded=true when order recomputation fails', async () => {
    h.getDocs.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'customers') {
        return {
          docs: [
            { id: 'c1', data: () => ({ name: 'A', phone: '+919999999999', totalSpend: 999, totalOrders: 3 }) },
          ],
          forEach(cb: (d: any) => void) {
            this.docs.forEach(cb);
          },
        };
      }
      throw new Error('permission-denied');
    });

    useCustomers();
    const res = await h.queryOpts!.queryFn();
    expect(res.lifetimeDegraded).toBe(true);
    expect(res.customers).toHaveLength(1);
  });

  it('useTicket sets staffNotesUnavailable=true when staff_notes read fails', async () => {
    h.getDoc.mockResolvedValue({
      exists: () => true,
      id: 'tkt_d4',
      data: () => ({
        title: 'Test',
        message: 'Help',
        status: 'open',
        branchId: 'hl-road',
        timeline: [],
      }),
    });
    h.getDocs.mockRejectedValueOnce(new Error('permission-denied'));

    useTicket('tkt_d4');
    const res = await h.queryOpts!.queryFn();
    expect(res.staffNotesUnavailable).toBe(true);
    expect(res.ticket.id).toBe('tkt_d4');
  });

  it('useUsers flags profileReadFailed=true when users/{uid} read fails', async () => {
    h.getDocs.mockResolvedValueOnce({
      docs: [{ id: 'staff_1', data: () => ({ role: 'branch_owner', branchIds: ['hl-road'] }) }],
      forEach(cb: (d: any) => void) {
        this.docs.forEach(cb);
      },
    });
    h.getDoc.mockRejectedValueOnce(new Error('unavailable'));

    useUsers();
    const rows = await h.queryOpts!.queryFn();
    expect(rows).toHaveLength(1);
    expect(rows[0].profileReadFailed).toBe(true);
  });
});
