import { describe, it, expect } from 'vitest';
import type { UnmatchedPetpoojaRow } from '@/services/partnerFunctionsApi';
import {
  unmatchedHistoryView,
  unmatchedPetpoojaEvidence,
  unmatchedPetpoojaRowView,
  unmatchedTimeLabel,
  unmatchedTimestampMs,
} from './unmatchedPetpoojaRows';

/**
 * Park rows come from two collections written by different handlers over time,
 * so every read must tolerate the server's nested `{ id, data }` shape, a flat
 * legacy row, and garbage/absent fields — without inventing evidence.
 */
describe('unmatchedPetpoojaRowView', () => {
  it('reads the server helper shape ({ id, data }) and keeps the park id', () => {
    const row: UnmatchedPetpoojaRow = {
      id: 'upo_ref_1',
      data: {
        orderId: 'ord_1',
        posOrderId: 'pos_9',
        petpoojaOrderId: 'pos_9',
        callbackOrderId: 'cb_3',
        rawStatus: 'DELIVERED',
        restId: 'rest_1',
        branchId: 'br_1',
        status: 'needs_review',
        trusted: true,
        reason: 'no local order matched',
        receivedAtMs: 1765900000000,
        history: [
          { type: 'status_update', rawStatus: 'delivered', receivedAtMs: 1765900000000 },
          { type: 'status_update', rawStatus: 'rejected', receivedAtMs: 1765900000500 },
        ],
      },
    };

    const view = unmatchedPetpoojaRowView(row, 'order', 0);
    expect(view.id).toBe('upo_ref_1');
    expect(view.key).toBe('order:upo_ref_1');
    expect(view.verdict).toBe('open');
    expect(view.orderId).toBe('ord_1');
    expect(view.posOrderId).toBe('pos_9');
    expect(view.callbackOrderId).toBe('cb_3');
    expect(view.rawStatus).toBe('DELIVERED');
    expect(view.restId).toBe('rest_1');
    expect(view.branchId).toBe('br_1');
    expect(view.trusted).toBe(true);
    expect(view.reason).toBe('no local order matched');
    expect(view.receivedAtLabel).toBe('16 Dec 2025, 21:16');
    expect(view.historyCount).toBe(2);
    expect(view.latestHistoryLabel).toBe('status_update · rejected');
    expect(view.reviewedBy).toBeNull();
    expect(view.reviewedAtLabel).toBeNull();
  });

  it('reads a flat legacy row and falls back to petpoojaOrderId', () => {
    const view = unmatchedPetpoojaRowView(
      {
        id: 'upo_flat',
        orderId: 'ord_flat',
        petpoojaOrderId: 'pos_flat',
        status: 'REVIEWED',
        reviewedBy: 'uid_1',
        reviewNote: 'handled',
        reviewedAtMs: 1765900000000,
      },
      'order',
      3,
    );

    expect(view.orderId).toBe('ord_flat');
    expect(view.posOrderId).toBe('pos_flat');
    expect(view.verdict).toBe('reviewed');
    expect(view.reviewedBy).toBe('uid_1');
    expect(view.reviewNote).toBe('handled');
    expect(view.reviewedAtLabel).toBe('16 Dec 2025, 21:16');
  });

  it('keeps legacy/unknown values absent instead of fabricating them', () => {
    const view = unmatchedPetpoojaRowView(
      {
        // data written by a webhook handler that predates receivedAt/trusted
        id: 'upo_legacy',
        data: {
          orderId: '',
          status: undefined,
          history: 'not-an-array',
          receivedAt: { _methodName: 'FieldValue.serverTimestamp' },
        },
        inStock: 'yes' as unknown as boolean,
      },
      'stock',
      1,
    );

    expect(view.id).toBe('upo_legacy');
    expect(view.orderId).toBeNull();
    expect(view.rawStatus).toBeNull();
    expect(view.reason).toBeNull();
    expect(view.trusted).toBeNull();
    expect(view.inStock).toBeNull();
    expect(view.receivedAtLabel).toBe('Unknown');
    expect(view.parkStatus).toBeNull();
    expect(view.verdict).toBe('open');
    expect(view.historyCount).toBe(0);
    expect(view.latestHistoryLabel).toBeNull();
  });

  it('maps only reviewed/ignored to a terminal verdict (needs_review stays open)', () => {
    expect(unmatchedPetpoojaRowView({ status: 'needs_review' }, 'order', 0).verdict).toBe('open');
    expect(unmatchedPetpoojaRowView({ status: 'open' }, 'order', 0).verdict).toBe('open');
    expect(unmatchedPetpoojaRowView({ status: 'ignored' }, 'stock', 0).verdict).toBe('ignored');
    expect(unmatchedPetpoojaRowView({ status: 'IGNORED' }, 'stock', 0).verdict).toBe('ignored');
  });

  it('uses a collision-safe key when the park id is missing', () => {
    const first = unmatchedPetpoojaRowView({ orderId: 'ord_1' }, 'order', 0);
    const second = unmatchedPetpoojaRowView({ orderId: 'ord_1' }, 'stock', 0);
    expect(first.key).toBe('order:row-0');
    expect(second.key).toBe('stock:row-0');
    expect(first.key).not.toBe(second.key);
  });

  it('never crashes on a non-object row or non-object data', () => {
    expect(() =>
      unmatchedPetpoojaRowView({ data: 'nope' } as unknown as UnmatchedPetpoojaRow, 'order', 0),
    ).not.toThrow();
  });
});

describe('unmatchedPetpoojaEvidence', () => {
  it('flattens nested data under the row so the park id still wins', () => {
    const evidence = unmatchedPetpoojaEvidence({
      id: 'park_1',
      data: { id: 'not-the-park-id', reason: 'nested' },
      reason: 'flat',
    });
    expect(evidence.id).toBe('park_1');
    expect(evidence.reason).toBe('flat');
  });
});

describe('unmatchedTimestampMs / unmatchedTimeLabel', () => {
  it('accepts ms, numeric strings, ISO strings, Timestamp shapes and Dates', () => {
    expect(unmatchedTimestampMs(1765900000000)).toBe(1765900000000);
    expect(unmatchedTimestampMs('1765900000000')).toBe(1765900000000);
    expect(unmatchedTimestampMs('2026-12-16T10:00:00.000Z')).toBe(
      Date.parse('2026-12-16T10:00:00.000Z'),
    );
    expect(unmatchedTimestampMs({ seconds: 1765900000, nanoseconds: 500000000 })).toBe(
      1765900000500,
    );
    expect(unmatchedTimestampMs({ toMillis: () => 1765900000000 })).toBe(1765900000000);
    const date = new Date('2026-12-16T10:00:00.000Z');
    expect(unmatchedTimestampMs(date)).toBe(date.getTime());
  });

  it('reads absent, sentinel and garbage timestamps as Unknown (never a fake date)', () => {
    expect(unmatchedTimestampMs(undefined)).toBeNull();
    expect(unmatchedTimestampMs(null)).toBeNull();
    expect(unmatchedTimestampMs({})).toBeNull();
    expect(unmatchedTimestampMs({ _methodName: 'FieldValue.serverTimestamp' })).toBeNull();
    expect(unmatchedTimestampMs('not-a-date')).toBeNull();
    expect(unmatchedTimestampMs(Number.NaN)).toBeNull();
    expect(unmatchedTimeLabel(undefined)).toBe('Unknown');
    expect(unmatchedTimeLabel('not-a-date')).toBe('Unknown');
  });

  it('labels evidence on the IST clock, not the device clock (F6)', () => {
    // 10:00Z is 15:30 IST; 19:00Z is 00:30 IST the next day.
    expect(unmatchedTimeLabel(Date.UTC(2026, 11, 16, 10, 0))).toBe('16 Dec 2026, 15:30');
    expect(unmatchedTimeLabel(Date.UTC(2026, 11, 16, 19, 0))).toBe('17 Dec 2026, 00:30');
  });
});

describe('unmatchedHistoryView', () => {
  it('counts the bounded history and labels the latest event', () => {
    expect(
      unmatchedHistoryView([{ type: 'status_update' }, { type: 'callback', rawStatus: 'X' }]),
    ).toEqual({ count: 2, latestLabel: 'callback · X' });
  });

  it('reads a non-array or empty history as zero events', () => {
    expect(unmatchedHistoryView(undefined)).toEqual({ count: 0, latestLabel: null });
    expect(unmatchedHistoryView([])).toEqual({ count: 0, latestLabel: null });
    expect(unmatchedHistoryView({})).toEqual({ count: 0, latestLabel: null });
    expect(unmatchedHistoryView(['legacy-string'])).toEqual({ count: 1, latestLabel: null });
  });
});
