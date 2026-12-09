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

  it('quarantines an unrecognized status and survives a missing timestamp', () => {
    const mapped = mapListedRefund(serverRow({ status: 'PROCESSING', createdAt: '' }));
    expect(mapped.status).toBe('UNKNOWN');
    expect(mapped.createdAt).toBe('Unknown');
  });

  it('reads every role\'s ledger through the endpoint and ignores malformed rows', async () => {
    const list = vi.spyOn(partnerFunctionsApi, 'listRefunds').mockResolvedValue({
      refunds: [serverRow(), null as unknown as ListedRefundRow],
    });

    const rows = await loadRefundsFromServer({ limit: 200 });

    expect(list).toHaveBeenCalledWith({ limit: 200 });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('refund_cancel_BUR_UPI_9001');
  });
});
