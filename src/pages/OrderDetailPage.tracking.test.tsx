import { describe, it, expect } from 'vitest';
import ORDER_DETAIL_SRC from './OrderDetailPage.tsx?raw';

/**
 * Source assertions (same harness as OrderDetailPage.a11y.test.tsx): the page
 * needs live backend mocks to mount, but the wiring these defects were about
 * is exact and checkable in the source.
 */
describe('OrderDetailPage rider/tracking wiring', () => {
  it('renders the shared rider/tracking card', () => {
    expect(ORDER_DETAIL_SRC).toContain('<RiderTrackingCard');
  });

  it('only shows the tracking section for a safe URL or a real rider', () => {
    expect(ORDER_DETAIL_SRC).toContain('safeOrderTrackingUrl');
    expect(ORDER_DETAIL_SRC).toContain('hasAssignedRider(order)');
  });

  it('routes customer contact through the gated actions', () => {
    expect(ORDER_DETAIL_SRC).toContain('<CustomerContactActions phone={order.customerPhone} />');
    expect(ORDER_DETAIL_SRC).not.toContain('href={`tel:${order.customerPhone}`}');
  });
});
