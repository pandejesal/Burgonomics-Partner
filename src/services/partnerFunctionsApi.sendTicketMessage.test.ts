import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/config/firebase', () => ({
  auth: { currentUser: null },
  getAppCheckToken: async () => null,
}));

import { partnerFunctionsApi } from './partnerFunctionsApi';

/**
 * Contract test for the ticket-message wire shape: the composer's explicit
 * Reply / Internal note mode must survive the client layer. The SERVER is what
 * enforces who may see the message; this only pins that the client does not
 * silently drop `visibility` (which would turn every internal note into a
 * customer-visible reply).
 */
describe('partnerFunctionsApi.sendTicketMessage', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_API_URL', 'https://example.invalid/api');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  function stubFetch() {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function sentBody(fetchMock: ReturnType<typeof stubFetch>): Record<string, unknown> {
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.invalid/api/tickets/message');
    expect(init.method).toBe('POST');
    return JSON.parse(String(init.body)) as Record<string, unknown>;
  }

  it('forwards an internal note as visibility "internal"', async () => {
    const fetchMock = stubFetch();

    await partnerFunctionsApi.sendTicketMessage({
      ticketId: 'tk_1',
      text: 'Suspected fraud — do not tell customer',
      visibility: 'internal',
    });

    expect(sentBody(fetchMock)).toEqual({
      ticketId: 'tk_1',
      text: 'Suspected fraud — do not tell customer',
      visibility: 'internal',
    });
  });

  it('forwards a customer reply as visibility "customer"', async () => {
    const fetchMock = stubFetch();

    await partnerFunctionsApi.sendTicketMessage({
      ticketId: 'tk_1',
      text: 'Your refund is on the way.',
      visibility: 'customer',
    });

    expect(sentBody(fetchMock)).toMatchObject({
      ticketId: 'tk_1',
      visibility: 'customer',
    });
  });

  it('omits visibility when the caller does not choose one (legacy reply path)', async () => {
    const fetchMock = stubFetch();

    await partnerFunctionsApi.sendTicketMessage({ ticketId: 'tk_1', text: 'Hello?' });

    // The server defaults a missing visibility to "customer", so the legacy
    // callers keep working exactly as before.
    expect(sentBody(fetchMock)).toEqual({ ticketId: 'tk_1', text: 'Hello?' });
  });
});
