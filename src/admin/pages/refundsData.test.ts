import { describe, it, expect, vi, afterEach } from 'vitest';
import { partnerFunctionsApi, type ListedRefundRow } from '@/services/partnerFunctionsApi';
import { loadRefundsFromServer, mapListedRefund } from './refundsData';

const serverRow = (overrides: Partial<ListedRefundRow> = {}): ListedRefundRow => ({
  id: 'refund_cancel_BUR_UPI_9001',
  orderId: 'BUR_UPI_9001',
  branchId: 'br_surat',
  status: 'PENDING',
  amountPaise: 35000,
  channel: 'counter_upi',
  settlementMethod: 'counter_upi',
  gatewayStatus: '',
  reason: 'ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT',
  createdAt: '2026-08-01T10:00:00.000Z',
  ...overrides,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('refundsData — server ledger projection', () => {
  it('maps the server row without fabricating a gateway id, customer, store or processor', () => {
    const mapped = mapListedRefund(
      serverRow({
        counterReturn: {
          outstandingBeforePaise: 35000,
          returnedPaise: 12500,
          outstandingPaise: 22500,
          fullyReturned: false,
          returnMethod: 'upi',
        },
      }),
    );

    expect(mapped).toMatchObject({
      id: 'refund_cancel_BUR_UPI_9001',
      orderId: 'BUR_UPI_9001',
      branchId: 'br_surat',
      status: 'PENDING',
      amountPaise: 35000,
      channel: 'counter_upi',
      settlementMethod: 'counter_upi',
      reason: 'ORDER_CANCELLED_AFTER_COUNTER_UPI_PAYMENT',
    });
    expect(mapped.paymentId).toBe('');
    expect(mapped.customerName).toBe('');
    expect(mapped.storeName).toBe('');
    expect(mapped.processedBy).toBe('');
    expect(mapped.source).toBeNull();
    expect(mapped.counterReturn).toEqual({
      outstandingBeforePaise: 35000,
      returnedPaise: 12500,
      outstandingPaise: 22500,
      fullyReturned: false,
      returnMethod: 'upi',
    });
  });

  it('carries the server brand-only-dispose marker for a machine refund', () => {
    expect(mapListedRefund(serverRow({ requiresBrandDispose: true })).requiresBrandDispose).toBe(
      true,
    );
    // Older backends omit it; absence must not hide a human-created row.
    expect(mapListedRefund(serverRow()).requiresBrandDispose).toBeUndefined();
  });

  it('quarantines an unrecognized status and survives a missing timestamp', () => {
    const mapped = mapListedRefund(serverRow({ status: 'PROCESSING', createdAt: '' }));
    expect(mapped.status).toBe('UNKNOWN');
    expect(mapped.createdAt).toBe('Unknown');
  });

  it('reads every role\'s ledger through the endpoint and ignores malformed rows', async () => {
    const list = vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [serverRow(), null as unknown as ListedRefundRow],
      nextCursor: null,
    });

    const result = await loadRefundsFromServer({ limit: 200 });

    expect(list).toHaveBeenCalledWith({ limit: 200 });
    expect(result.refunds).toHaveLength(1);
    expect(result.refunds[0].id).toBe('refund_cancel_BUR_UPI_9001');
    expect(result.truncated).toBe(false);
    expect(result.nextCursor).toBeNull();
  });

  it('follows nextCursor until the ledger is exhausted', async () => {
    const list = vi.spyOn(partnerFunctionsApi, 'listRefunds')
      .mockResolvedValueOnce({
        refunds: [serverRow({ id: 'refund_1', orderId: 'ord_1' })],
        nextCursor: 'refund_1',
      })
      .mockResolvedValueOnce({
        refunds: [serverRow({ id: 'refund_2', orderId: 'ord_2' })],
        nextCursor: null,
      });

    const result = await loadRefundsFromServer({ limit: 1 });

    expect(list).toHaveBeenLastCalledWith({ limit: 1, cursor: 'refund_1' });
    expect(result.refunds.map((row) => row.id)).toEqual(['refund_1', 'refund_2']);
    expect(result.truncated).toBe(false);
    expect(result.pagesFetched).toBe(2);
  });

  it('discloses truncation and keeps the resume cursor when the page bound is hit', async () => {
    vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [serverRow({ id: 'refund_1', orderId: 'ord_1' })],
      nextCursor: 'refund_1',
    });

    const result = await loadRefundsFromServer({ limit: 1, maxPages: 1 });

    expect(result.refunds.map((row) => row.id)).toEqual(['refund_1']);
    expect(result.truncated).toBe(true);
    expect(result.nextCursor).toBe('refund_1');
  });
});
