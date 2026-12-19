import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Fix 3 — the live customer feed must not fabricate or leak an avatar.
 *
 * Defect: `avatar` fell back to `https://i.pravatar.cc/150?u=<docSnap.id>`,
 * sending the customer's Firestore document id to a third-party image host and
 * showing a stock face. The mapper now returns the stored photo or `null`; the
 * places that render it fall back to local initials (CustomerAvatar).
 */

const { onSnapshotMock } = vi.hoisted(() => ({ onSnapshotMock: vi.fn() }));

vi.mock('@/core/config/firebase', () => ({ db: { id: 'hermetic-fake-db' } }));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ name })),
  query: vi.fn((...args: unknown[]) => args[0]),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(),
  onSnapshot: onSnapshotMock,
}));

import { adminCustomersService } from './adminCustomersService';
import type { CustomerProfile } from '../pages/customersData';
import { assessChurnRisk } from '../pages/customerChurn';

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
}

const snapshotFor = (docs: FakeDoc[]) => ({
  forEach: (callback: (doc: { id: string; data: () => Record<string, unknown> }) => void) =>
    docs.forEach((doc) => callback({ id: doc.id, data: () => doc.data })),
});

const listen = (docs: FakeDoc[]): CustomerProfile[] => {
  let received: CustomerProfile[] = [];
  onSnapshotMock.mockImplementation(
    (_query: unknown, onNext: (snapshot: ReturnType<typeof snapshotFor>) => void) => {
      onNext(snapshotFor(docs));
      return () => {};
    },
  );

  adminCustomersService.listenLiveCustomers(
    (customers) => {
      received = customers;
    },
    (error) => {
      throw error;
    },
  );

  return received;
};

describe('adminCustomersService.listenLiveCustomers', () => {
  beforeEach(() => {
    onSnapshotMock.mockReset();
  });

  it('maps a customer without a stored photo to a null avatar', () => {
    const [customer] = listen([
      { id: 'cust_no_photo', data: { name: 'Loop Probe', email: 'probe@burgonomics.test' } },
    ]);

    expect(customer.avatar).toBeNull();
  });

  it('never builds an avatar URL from the document id', () => {
    const customers = listen([
      { id: 'cust_pii_marker_1', data: { name: 'Asha Patel' } },
      { id: 'cust_pii_marker_2', data: { name: 'Ravi Shah', photoURL: '' } },
    ]);

    const serialized = JSON.stringify(customers);
    expect(serialized).not.toContain('pravatar');
    // The document id may appear as the record key, but never inside a URL.
    expect(serialized).not.toMatch(/https?:\/\/[^"]*cust_pii_marker/);
    expect(customers.map((customer) => customer.avatar)).toEqual([null, null]);
  });

  it('keeps a stored avatar or photoURL unchanged', () => {
    const customers = listen([
      { id: 'c1', data: { name: 'A', avatar: 'https://cdn.burgonomics.test/a.jpg' } },
      { id: 'c2', data: { name: 'B', photoURL: 'https://cdn.burgonomics.test/b.jpg' } },
    ]);

    expect(customers[0].avatar).toBe('https://cdn.burgonomics.test/a.jpg');
    expect(customers[1].avatar).toBe('https://cdn.burgonomics.test/b.jpg');
  });

  it('leaves absent last-order and join timestamps empty instead of stamping "now"', () => {
    const [customer] = listen([
      { id: 'cust_undated', data: { name: 'Undated', ordersCount: 2 } },
    ]);

    expect(customer.lastOrderDate).toBe('');
    expect(customer.joinedAt).toBe('');
    // Consumers treat "" as unknown: churn is unmeasurable, not "active today".
    expect(
      assessChurnRisk(
        { ordersCount: customer.ordersCount, lastOrderDate: customer.lastOrderDate },
        Date.now(),
      ).level,
    ).toBe('unknown');
  });

  it('maps stored timestamps to their real dates', () => {
    const [customer] = listen([
      {
        id: 'cust_dated',
        data: {
          name: 'Dated',
          lastActiveAt: { seconds: 1_766_000_000 },
          createdAt: { seconds: 1_700_000_000 },
        },
      },
    ]);

    expect(customer.lastOrderDate).toBe(new Date(1_766_000_000 * 1000).toISOString());
    expect(customer.joinedAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
  });

  it('reads ISO-string and { toMillis } timestamps without aborting the snapshot', () => {
    const [customer] = listen([
      {
        id: 'cust_mixed_shapes',
        data: {
          name: 'Mixed',
          lastActiveAt: '2026-12-01T10:00:00.000Z',
          createdAt: { toMillis: () => 0 },
        },
      },
    ]);

    expect(customer.lastOrderDate).toBe('2026-12-01T10:00:00.000Z');
    expect(customer.joinedAt).toBe(new Date(0).toISOString());
  });

  it('returns an empty date for an unreadable timestamp shape instead of throwing', () => {
    const [customer] = listen([
      {
        id: 'cust_unreadable',
        data: { name: 'Unreadable', lastActiveAt: { seconds: 'nope' }, createdAt: {} },
      },
    ]);

    expect(customer.lastOrderDate).toBe('');
    expect(customer.joinedAt).toBe('');
  });

  it('keeps a finite epoch number that is outside Date range from aborting the snapshot', () => {
    // 1e20 / MAX_VALUE are finite but Invalid Dates: toISOString() throws.
    const [customer] = listen([
      {
        id: 'cust_epoch',
        data: {
          name: 'Epoch',
          lastActiveAt: 1_766_000_000_000,
          createdAt: Number.MAX_VALUE,
        },
      },
    ]);

    expect(customer.lastOrderDate).toBe(new Date(1_766_000_000_000).toISOString());
    expect(customer.joinedAt).toBe('');
  });

  it('reads a Date instance and rejects an invalid one', () => {
    const [customer] = listen([
      {
        id: 'cust_date_instance',
        data: {
          name: 'Date instance',
          lastActiveAt: new Date('2026-05-01T00:00:00.000Z'),
          createdAt: new Date(Number.NaN),
        },
      },
    ]);

    expect(customer.lastOrderDate).toBe('2026-05-01T00:00:00.000Z');
    expect(customer.joinedAt).toBe('');
  });

  it('reads a { toDate } timestamp and rejects an invalid date from it', () => {
    const [customer] = listen([
      {
        id: 'cust_to_date',
        data: {
          name: 'ToDate',
          lastActiveAt: { toDate: () => new Date('2026-06-01T00:00:00.000Z') },
          createdAt: { toDate: () => new Date('not a date') },
        },
      },
    ]);

    expect(customer.lastOrderDate).toBe('2026-06-01T00:00:00.000Z');
    expect(customer.joinedAt).toBe('');
  });

  it('rejects out-of-range seconds instead of throwing', () => {
    const [customer] = listen([
      { id: 'cust_huge_seconds', data: { name: 'Huge', lastActiveAt: { seconds: 1e20 } } },
    ]);

    expect(customer.lastOrderDate).toBe('');
  });
});
