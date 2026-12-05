import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The live payments ledger must follow `admins/{uid}`, not the login-time
 * session. A relink tears down the old branch listeners; a demotion, a
 * cached/pending doc or an empty registry opens no `orders` listener at all.
 */

const fake = vi.hoisted(() => {
  const db = { id: 'hermetic-fake-db' };
  return {
    db,
    collection: vi.fn((_db: unknown, name: string) => ({ kind: 'collection', name })),
    doc: vi.fn((_db: unknown, collectionName: string, id: string) => ({
      kind: 'doc',
      collection: collectionName,
      id,
    })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ kind: 'where', field, op, value })),
    orderBy: vi.fn((field: string, direction: string) => ({ kind: 'orderBy', field, direction })),
    limit: vi.fn((count: number) => ({ kind: 'limit', count })),
    query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
    onSnapshot: vi.fn(),
  };
});

const session = vi.hoisted(() => ({
  user: null as null | { id: string; role: string; branchIds: string[] },
}));

vi.mock('@/core/config/firebase', () => ({ db: fake.db }));
vi.mock('firebase/firestore', () => ({
  collection: fake.collection,
  doc: fake.doc,
  where: fake.where,
  orderBy: fake.orderBy,
  limit: fake.limit,
  query: fake.query,
  onSnapshot: fake.onSnapshot,
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: { getState: () => ({ user: session.user }) },
}));

import { adminPaymentsService } from './adminPaymentsService';

type FakeConstraint = { kind: string; field?: string; op?: string; value?: unknown; count?: number };
type FakeQuery = { source: unknown; constraints: FakeConstraint[] };
type RegistryCallback = (snapshot: unknown) => void;

const registryCallbacks: RegistryCallback[] = [];
const registryErrorCallbacks: Array<(error: Error) => void> = [];

/** Registry snapshots are emitted explicitly, so cached/pending paths are testable. */
function routeSnapshots() {
  fake.onSnapshot.mockImplementation((target: unknown, ...rest: unknown[]) => {
    const reference = target as { kind?: string; collection?: string };
    if (reference.kind === 'doc' && reference.collection === 'admins') {
      const callbacks = rest.filter((entry) => typeof entry === 'function');
      registryCallbacks.push(callbacks[0] as RegistryCallback);
      registryErrorCallbacks.push(callbacks[1] as (error: Error) => void);
      return () => {};
    }
    return () => {};
  });
}

function emitRegistry(
  data: unknown,
  metadata = { fromCache: false, hasPendingWrites: false },
  callback = registryCallbacks[registryCallbacks.length - 1],
): void {
  expect(callback, 'registry subscription was not opened').toBeTypeOf('function');
  callback({
    exists: () => data !== null,
    metadata,
    data: () => data,
  });
}

function orderQueries(): FakeQuery[] {
  return fake.onSnapshot.mock.calls
    .filter((call) => (call[0] as { kind?: string }).kind !== 'doc')
    .map((call) => call[0] as unknown as FakeQuery);
}

function inOperands(): unknown[][] {
  return fake.where.mock.calls
    .filter((call) => call[0] === 'branchId' && call[1] === 'in')
    .map((call) => call[2] as unknown[]);
}

function capturedOrder(id: string, branchId: string): { id: string; data: () => unknown } {
  return {
    id,
    data: () => ({
      branchId,
      payment: { status: 'captured', capturedAmountPaise: 50000, razorpayPaymentId: 'pay_live' },
      createdAt: '2026-01-02T00:00:00.000Z',
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  registryCallbacks.length = 0;
  registryErrorCallbacks.length = 0;
  session.user = { id: 'admin_live', role: 'regional_manager', branchIds: ['stale_session'] };
  routeSnapshots();
});

describe('adminPaymentsService live admin registry scope', () => {
  it('honours a registry change between two subscriptions', () => {
    const unsubscribe = adminPaymentsService.listenLiveTransactions(
      () => {},
      () => {},
      200,
    );
    emitRegistry({ role: 'regional_manager', branchIds: ['branch_old'] });
    expect(inOperands()).toEqual([['branch_old']]);

    unsubscribe();
    fake.onSnapshot.mockClear();
    fake.where.mockClear();
    registryCallbacks.length = 0;
    registryErrorCallbacks.length = 0;

    adminPaymentsService.listenLiveTransactions(() => {}, () => {}, 200);
    emitRegistry({ role: 'regional_manager', branchIds: ['branch_new'] });
    expect(inOperands()).toEqual([['branch_new']]);
  });

  it('ignores a stale registry callback after the session changes', () => {
    adminPaymentsService.listenLiveTransactions(() => {}, () => {}, 200);
    const staleCallback = registryCallbacks[registryCallbacks.length - 1];

    session.user = { id: 'admin_other', role: 'regional_manager', branchIds: ['stale_session'] };
    emitRegistry({ role: 'regional_manager', branchIds: ['branch_live'] }, undefined, staleCallback);

    expect(orderQueries()).toHaveLength(0);
    expect(inOperands()).toEqual([]);
  });

  it('empty registry -> no orders listener and an empty ledger update', () => {
    const received: unknown[][] = [];
    adminPaymentsService.listenLiveTransactions((rows) => received.push(rows), () => {}, 200);
    emitRegistry({ role: 'regional_manager', branchIds: [] });

    expect(orderQueries()).toHaveLength(0);
    expect(received).toEqual([[]]);
  });

  it('cached and pending registry snapshots open no orders listener', () => {
    const received: unknown[][] = [];
    adminPaymentsService.listenLiveTransactions((rows) => received.push(rows), () => {}, 200);

    emitRegistry(
      { role: 'regional_manager', branchIds: ['branch_live'] },
      { fromCache: true, hasPendingWrites: false },
    );
    emitRegistry(
      { role: 'regional_manager', branchIds: ['branch_live'] },
      { fromCache: false, hasPendingWrites: true },
    );
    expect(orderQueries()).toHaveLength(0);

    emitRegistry({ role: 'regional_manager', branchIds: ['branch_live'] });
    expect(inOperands()).toEqual([['branch_live']]);
    // Each rejected snapshot published an explicitly empty ledger; no cached
    // or pending registry ever produced an orders listener.
    expect(received).toHaveLength(3);
    expect(received.every((rows) => rows.length === 0)).toBe(true);
  });

  it('demotion in the registry opens no orders listener', () => {
    adminPaymentsService.listenLiveTransactions(() => {}, () => {}, 200);
    emitRegistry({ role: 'branch_owner', branchIds: ['branch_live'] });

    expect(orderQueries()).toHaveLength(0);
    expect(inOperands()).toEqual([]);
  });

  it('registry error -> no orders listener, empty update and surfaced error', () => {
    const received: unknown[][] = [];
    const errors: Error[] = [];
    adminPaymentsService.listenLiveTransactions(
      (rows) => received.push(rows),
      (error) => errors.push(error),
      200,
    );

    registryErrorCallbacks[registryErrorCallbacks.length - 1](new Error('registry-denied'));

    expect(orderQueries()).toHaveLength(0);
    expect(received).toEqual([[]]);
    expect(errors.map((error) => error.message)).toEqual(['registry-denied']);
  });

  it('registry-scoped listener still receives live rows from its branch', () => {
    const received: Array<Array<{ orderId: string }>> = [];
    adminPaymentsService.listenLiveTransactions(
      (rows) => received.push(rows as Array<{ orderId: string }>),
      () => {},
      200,
    );
    emitRegistry({ role: 'regional_manager', branchIds: ['branch_live'] });

    const orderCallback = fake.onSnapshot.mock.calls.find(
      (call) => (call[0] as { kind?: string }).kind !== 'doc',
    )?.[1] as ((snapshot: unknown) => void) | undefined;
    expect(orderCallback).toBeTypeOf('function');
    const docs = [capturedOrder('ord_live', 'branch_live')];
    orderCallback!({ forEach: (callback: (doc: unknown) => void) => docs.forEach(callback) });

    expect(received[received.length - 1].map((row) => row.orderId)).toEqual(['ord_live']);
  });
});
