import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Item 5 (api-contract-audit): `/petpooja/stores` does not exist on the
 * backend (the only /petpooja routes are syncMenu, pushOrder, pushStock,
 * testRunner, stockWebhook, menu-sync, webhook). The partner gateway POSTed to
 * it, the catch block returned [], and PetpoojaStoresPage rendered a
 * permanently blank table that looked like "no outlets connected".
 *
 * The fix reads the Firestore `stores` collection — the same source the rest
 * of the console uses (public read; firestore.rules:550-553) — and a FAILED
 * load surfaces as a rejection rather than an empty list.
 *
 * Real document shape (partner src/features/stores/models/Store.ts and the
 * server's stores/{id}.petpoojaRestId / partnerBranchId lookups in
 * functions/src/modules/petpooja/testRunner.ts and menuSyncWebhook.ts).
 */

const { getDocs, collectionRef } = vi.hoisted(() => ({
  getDocs: vi.fn(),
  collectionRef: vi.fn((...args: unknown[]) => args),
}));

vi.mock('@/config/firebase', () => ({ db: {}, auth: { currentUser: null } }));
vi.mock('firebase/firestore', () => ({
  collection: collectionRef,
  getDocs,
  limit: vi.fn((n: unknown) => n),
  query: vi.fn((...args: unknown[]) => args),
  orderBy: vi.fn(),
  onSnapshot: vi.fn(),
}));

import { HttpPetpoojaGateway } from '../src/core/integrations/petpooja/httpGateway';

function snapOf(docs: Array<{ id: string; data: Record<string, unknown> }>) {
  return {
    empty: docs.length === 0,
    docs: docs.map((d) => ({ id: d.id, data: () => d.data })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('petpooja store list reads GET /admin/stores (paged), never raw Firestore stores', () => {
  it('maps paged GET /admin/stores rows into GatewayStore rows without touching Firestore', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = (async (url: RequestInfo | URL) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target === 'https://proxy.test/api/admin/stores') {
        return new Response(
          JSON.stringify({
            stores: [
              {
                id: 'store_surat_01',
                name: 'Burgonomics Surat Adajan',
                address: 'Shop 4, Prime Arcade',
                addressLine1: 'Shop 4, Prime Arcade',
                city: 'Surat',
                area: 'Adajan',
                lat: 21.1959,
                lng: 72.7933,
                phone: '+91 98765 43210',
                isOpen: true,
                petpoojaRestId: 'PP-SURAT-01',
                partnerBranchId: 'branch_surat_01',
              },
            ],
            limit: 1,
            nextCursor: 'cursor_2',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (target === 'https://proxy.test/api/admin/stores?cursor=cursor_2') {
        return new Response(
          JSON.stringify({
            stores: [
              {
                id: 'store_ahd_01',
                name: 'Burgonomics Ahmedabad',
                city: 'Ahmedabad',
                lat: 23.0525,
                lng: 72.512,
                petpoojaRestId: null,
              },
            ],
            limit: 1,
            nextCursor: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    }) as unknown as typeof fetch;

    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl,
    });

    const stores = await gw.getStores();

    expect(requestedUrls).toEqual([
      'https://proxy.test/api/admin/stores',
      'https://proxy.test/api/admin/stores?cursor=cursor_2',
    ]);
    expect(collectionRef).not.toHaveBeenCalled();
    expect(getDocs).not.toHaveBeenCalled();
    expect(stores).toHaveLength(2);
    expect(stores[0]).toMatchObject({
      id: 'store_surat_01',
      name: 'Burgonomics Surat Adajan',
      city: 'Surat',
      lat: 21.1959,
      lng: 72.7933,
      petpoojaRestId: 'PP-SURAT-01',
    });
    // Second row has no petpoojaRestId: honest empty string, never invented.
    expect(stores[1].petpoojaRestId).toBe('');
  });

  it('rejects on a failed read so the page can show an error instead of an empty table', async () => {
    const gw = new HttpPetpoojaGateway({
      functionsBaseUrl: 'https://proxy.test/api',
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: 'denied' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })) as unknown as typeof fetch,
    });

    await expect(gw.getStores()).rejects.toThrow(/Server error 403/);
  });
});
