import { describe, it, expect } from 'vitest';
import ORDER_DETAIL_SRC from './OrderDetailPage.tsx?raw';

/**
 * Lane 2 (1) sweep: the back and copy-ID icon buttons on the order detail
 * header had only `title` attributes — no accessible name for AT.
 *
 * A source assertion (same pattern as Header.focus-clearance.test.tsx): the
 * page needs live backend mocks to mount, and the assertion targets the exact
 * accessible-name wiring.
 */
describe('OrderDetailPage icon buttons accessible names', () => {
  it('names the back-to-orders button', () => {
    expect(ORDER_DETAIL_SRC).toContain('aria-label="Back to Orders Stream"');
  });

  it('names the copy-ID button and announces the copied state', () => {
    expect(ORDER_DETAIL_SRC).toContain(
      "aria-label={copiedId ? 'Order ID copied to clipboard' : 'Copy full order ID'}"
    );
  });
});
