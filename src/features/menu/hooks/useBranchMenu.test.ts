import { describe, it, expect } from 'vitest';
import {
  posPushLedgerAction,
  resolveRetryPosPush,
  stockPushStatusFromAck,
} from './useBranchMenu';

const entry = { branchId: 'branch_1', itemId: 'pp_1', wantInStock: false };

describe('resolveRetryPosPush (retry re-reads current product, never the stale row)', () => {
  it('pushes the CURRENT inStock when the recorded want is stale', () => {
    // Staff re-listed the item after the failed 86 push: want=false is stale.
    const d = resolveRetryPosPush(entry, {
      branchId: 'branch_1', petpoojaItemId: 'pp_1', inStock: true, stockVersion: 7,
    });
    expect(d).toEqual({ kind: 'push', inStock: true, petpoojaItemId: 'pp_1', stockVersion: 7, refreshed: true });
  });

  it('pushes the recorded want when it still matches current state', () => {
    const d = resolveRetryPosPush(entry, {
      branchId: 'branch_1', petpoojaItemId: 'pp_1', inStock: false,
    });
    expect(d).toEqual({ kind: 'push', inStock: false, petpoojaItemId: 'pp_1', refreshed: false });
  });

  it('treats non-boolean inStock as not in stock (canonical strict gate)', () => {
    const d = resolveRetryPosPush({ ...entry, wantInStock: true }, {
      branchId: 'branch_1', petpoojaItemId: 'pp_1', inStock: 'true',
    });
    expect(d.kind).toBe('push');
    if (d.kind === 'push') expect(d.inStock).toBe(false);
  });

  it('refreshes to the current POS id after a relink', () => {
    const d = resolveRetryPosPush(entry, {
      branchId: 'branch_1', petpoojaItemId: 'pp_new', inStock: false,
    });
    expect(d).toEqual({ kind: 'push', inStock: false, petpoojaItemId: 'pp_new', refreshed: true });
  });

  it('drops the row when the product is gone', () => {
    expect(resolveRetryPosPush(entry, null)).toEqual({ kind: 'drop' });
    expect(resolveRetryPosPush(entry, undefined)).toEqual({ kind: 'drop' });
  });

  it('drops the row when the product has no current POS identity', () => {
    expect(resolveRetryPosPush(entry, { branchId: 'branch_1', inStock: false })).toEqual({ kind: 'drop' });
  });

  it('drops the row when the product belongs to another outlet', () => {
    expect(resolveRetryPosPush(entry, {
      branchId: 'branch_2', petpoojaItemId: 'pp_1', inStock: false,
    })).toEqual({ kind: 'drop' });
  });

  describe('POS-managed acknowledgements (Petpooja owns availability)', () => {
    it('a posManaged ack yields pos-managed, never synced', () => {
      expect(stockPushStatusFromAck({ success: true, posManaged: true })).toBe('pos-managed');
      expect(stockPushStatusFromAck({
        success: true,
        posManaged: true,
        message: 'Item availability is managed on the Petpooja POS.',
      })).toBe('pos-managed');
    });

    it('a normal enabled ack is still synced', () => {
      expect(stockPushStatusFromAck({ success: true })).toBe('synced');
      expect(stockPushStatusFromAck({ success: true, posManaged: false })).toBe('synced');
    });

    it('records NO divergence row for pos-managed (it is not a failure)', () => {
      expect(posPushLedgerAction('pos-managed')).toBe('none');
    });

    it('keeps the existing ledger rules: failure reports, sync clears, skip does nothing', () => {
      expect(posPushLedgerAction('failed')).toBe('report');
      expect(posPushLedgerAction('synced')).toBe('clear');
      expect(posPushLedgerAction('skipped')).toBe('none');
    });
  });
});
