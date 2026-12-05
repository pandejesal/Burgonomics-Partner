import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Privacy lane — a dropped payment row must not copy its full Firestore doc id
 * or raw money/status values into a warning. The 6-char suffix keeps the row
 * diagnosable; the boolean reasons keep the drop reason auditable.
 */

vi.mock('@/core/config/firebase', () => ({ db: {} }));
vi.mock('@/stores/authStore', () => ({
  // The service under test reads the session for branch scope; these suites
  // pin pure row normalization, so no session is signed in.
  useAuthStore: { getState: () => ({ user: null }) },
}));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(() => () => undefined),
}));

import { normalizeTransactionSnapshotDoc } from '@/admin/services/adminPaymentsService';

const FULL_ID = 'pay_secret_identifier_9f8e7d';
const SUFFIX = FULL_ID.slice(-6);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PII — dropped payment warning', () => {
  it('never logs the full doc id or raw amount when amount is null', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const row = normalizeTransactionSnapshotDoc({
      id: FULL_ID,
      data: () => ({ amountPaise: null, status: 'CAPTURED', orderId: 'BUR-1' }),
    });

    expect(row).toBeNull();
    expect(warn).toHaveBeenCalled();
    const joined = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(joined).not.toContain(FULL_ID);
    expect(joined).not.toContain('null');
    expect(joined).not.toContain('CAPTURED');
    expect(joined).toContain(SUFFIX);
    expect(joined).toContain('bad_amount=true');
    expect(joined).toContain('bad_status=false');
  });

  it('reports a bad status as a boolean without echoing the raw status', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(
      normalizeTransactionSnapshotDoc({
        id: FULL_ID,
        data: () => ({ amountPaise: 42000, status: 'SOMETHING_PRIVATE' }),
      }),
    ).toBeNull();

    const joined = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(joined).not.toContain(FULL_ID);
    expect(joined).not.toContain('SOMETHING_PRIVATE');
    expect(joined).toContain('bad_amount=false');
    expect(joined).toContain('bad_status=true');
  });
});
