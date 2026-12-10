import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  pages: new Map<string, { stores: Array<Record<string, any>>; limit: number; nextCursor: string | null }>(),
  requestedCursors: [] as Array<string | undefined>,
  privateRows: [] as Array<{ id: string; data: Record<string, any> }>,
  queriedCollections: [] as string[],
  docs: new Map<string, Record<string, any>>(),
  writes: [] as Array<{ collection: string; id: string; data: Record<string, any> }>,
  resolveWrites: [] as Array<{ storeId: string; publicDoc: Record<string, unknown> }>,
}));

vi.mock('@/core/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));
vi.mock('@/config/firebase', () => ({ app: {}, auth: { currentUser: null }, db: {} }));

vi.mock('@/services/partnerFunctionsApi', () => ({
  partnerFunctionsApi: {
    listAdminStores: vi.fn(async (params?: { cursor?: string }) => {
      state.requestedCursors.push(params?.cursor);
      const page = state.pages.get(params?.cursor ?? '');
      return page ?? { stores: [], limit: 50, nextCursor: null };
    }),
    getStoreLink: vi.fn(async (storeId: string) => {
      if (storeId === 'str_closed') return { storeId, branchId: 'br_closed', restId: 'rest_closed' };
      if (storeId === 'str_open') return { storeId, branchId: 'br_open', restId: 'rest_open' };
      return null;
    }),
    resolveAdminStoreWrite: vi.fn(async (input: { storeId: string; publicDoc: Record<string, unknown> }) => {
      state.resolveWrites.push(input);
      return { ok: true };
    }),
  },
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ kind: 'collection', collection: name }),
  doc: (_db: unknown, collection: string, id: string) => ({ kind: 'doc', collection, id }),
  query: (ref: unknown) => ref,
  getDocs: async (ref: { collection: string }) => {
    state.queriedCollections.push(ref.collection);
    if (ref.collection !== 'admin_stores_private') {
      throw new Error(`Unexpected Firestore collection read: ${ref.collection}`);
    }
    const entries = state.privateRows.map((row) => ({ id: row.id, data: () => row.data }));
    return {
      empty: entries.length === 0,
      size: entries.length,
      docs: entries,
      forEach: (cb: (d: { id: string; data: () => Record<string, any> }) => void) => entries.forEach(cb),
    };
  },
  getDoc: async (ref: { collection: string; id: string }) => {
    const data = state.docs.get(`${ref.collection}/${ref.id}`);
    return { exists: () => data !== undefined, id: ref.id, data: () => data };
  },
  writeBatch: () => {
    const staged: typeof state.writes = [];
    return {
      set: (ref: { collection: string; id: string }, data: Record<string, any>) => {
        staged.push({ collection: ref.collection, id: ref.id, data });
      },
      commit: async () => {
        state.writes.push(...staged);
      },
    };
  },
  runTransaction: async (
    _db: unknown,
    fn: (tx: {
      get: (ref: { collection: string; id: string }) => Promise<unknown>;
      set: (ref: { collection: string; id: string }, data: Record<string, any>) => void;
    }) => Promise<unknown>,
  ) => {
    const staged: typeof state.writes = [];
    const res = await fn({
      get: async (ref: { collection: string; id: string }) => {
        const data = state.docs.get(`${ref.collection}/${ref.id}`);
        return { exists: () => data !== undefined, id: ref.id, data: () => data };
      },
      set: (ref, data) => {
        staged.push({ collection: ref.collection, id: ref.id, data });
      },
    });
    state.writes.push(...staged);
    return res;
  },
  limit: (n: number) => n,
}));

import {
  adminStoresService,
  PUBLIC_STORE_KEYS,
  toPublicStoreDoc,
  toPrivateStoreDoc,
} from '../src/admin/services/adminStoresService';
import { clearStoreLinkCache } from '../src/utils/branchScope';

describe('partner private outlet IDs contract', () => {
  beforeEach(() => {
    clearStoreLinkCache();
    state.pages.clear();
    state.requestedCursors.length = 0;
    state.privateRows.length = 0;
    state.queriedCollections.length = 0;
    state.docs.clear();
    state.writes.length = 0;
    state.resolveWrites.length = 0;
  });

  it('loads admin store directory through GET /admin/stores following nextCursor to the end', async () => {
    state.pages.set('', {
      stores: [
        {
          id: 'str_1',
          name: 'Adajan',
          city: 'Surat',
          address: 'Adajan Rd',
          lat: 21.19,
          lng: 72.79,
          isOpen: true,
          partnerBranchId: 'br_1',
          petpoojaRestId: 'rest_1',
        },
      ],
      limit: 1,
      nextCursor: 'cur_2',
    });
    state.pages.set('cur_2', {
      stores: [
        {
          id: 'str_2',
          name: 'Vesu',
          city: 'Surat',
          address: 'Vesu Rd',
          lat: 21.15,
          lng: 72.78,
          isOpen: false,
          partnerBranchId: 'br_2',
          petpoojaRestId: 'rest_2',
        },
      ],
      limit: 1,
      nextCursor: null,
    });
    state.privateRows.push(
      { id: 'str_1', data: { email: 'adajan@example.test', todayRevenue: 12000 } },
      { id: 'str_2', data: { email: 'vesu@example.test', todayRevenue: 8000 } },
    );

    const brandRes = await adminStoresService.listStores({ mode: 'brand' });
    expect(brandRes.success).toBe(true);
    if (!brandRes.success) return;
    expect(state.requestedCursors).toEqual([undefined, 'cur_2']);
    expect(state.queriedCollections).toEqual(['admin_stores_private']);
    expect(brandRes.data.map((s) => s.id)).toEqual(['str_1', 'str_2']);
    expect(brandRes.data[0]).toMatchObject({
      id: 'str_1',
      name: 'Adajan',
      petpoojaRestId: 'rest_1',
      partnerBranchId: 'br_1',
      email: 'adajan@example.test',
      todayRevenue: 12000,
    });
    expect(brandRes.data[1]).toMatchObject({
      id: 'str_2',
      name: 'Vesu',
      petpoojaRestId: 'rest_2',
      partnerBranchId: 'br_2',
      email: 'vesu@example.test',
    });

    // Branch/public-only mode respects server scope and does not query private or public Firestore
    state.requestedCursors.length = 0;
    state.queriedCollections.length = 0;
    state.pages.clear();
    state.pages.set('', {
      stores: [
        {
          id: 'str_1',
          name: 'Adajan',
          city: 'Surat',
          address: 'Adajan Rd',
          partnerBranchId: 'br_1',
          petpoojaRestId: 'rest_1',
        },
      ],
      limit: 50,
      nextCursor: null,
    });
    const scopedRes = await adminStoresService.listStores({ mode: 'public-only' });
    expect(scopedRes.success).toBe(true);
    if (!scopedRes.success) return;
    expect(state.queriedCollections).toEqual([]);
    expect(scopedRes.data).toHaveLength(1);
    expect(scopedRes.data[0].petpoojaRestId).toBe('rest_1');
    expect((scopedRes.data[0] as any).partnerBranchId).toBe('br_1');
    expect(scopedRes.data[0].privateDataUnavailable).toBe(true);
  });

  it('never writes petpoojaRestId or partnerBranchId in projections, create, update, or resolveWrite', async () => {
    expect(PUBLIC_STORE_KEYS).not.toContain('petpoojaRestId');
    expect(PUBLIC_STORE_KEYS).not.toContain('partnerBranchId');

    const input = {
      id: 'str_open',
      name: 'Open Outlet',
      city: 'Surat',
      address: 'Main Rd',
      petpoojaRestId: 'rest_open',
      partnerBranchId: 'br_open',
      email: 'mgr@example.test',
    };

    const pub = toPublicStoreDoc(input);
    const priv = toPrivateStoreDoc(input);
    expect('petpoojaRestId' in pub).toBe(false);
    expect('partnerBranchId' in pub).toBe(false);
    expect('petpoojaRestId' in priv).toBe(false);
    expect('partnerBranchId' in priv).toBe(false);

    // Open transaction update
    state.docs.set('admin_stores/str_open', {
      name: 'Old',
      city: 'Surat',
      isOpen: true,
      petpoojaRestId: 'rest_legacy',
      partnerBranchId: 'br_open',
    });
    state.docs.set('admin_stores_private/str_open', { email: 'mgr@example.test' });
    state.docs.set('branches/br_open', { active: true, acceptingOrdersStatus: 'open' });

    const openRes = await adminStoresService.updateStore('str_open', {
      name: 'New Open',
      petpoojaRestId: 'rest_new',
    } as any);
    expect(openRes.success).toBe(true);
    for (const w of state.writes) {
      expect('petpoojaRestId' in w.data).toBe(false);
      expect('partnerBranchId' in w.data).toBe(false);
    }

    // Closed resolveWrite update
    state.docs.set('admin_stores/str_closed', {
      name: 'Closed',
      city: 'Surat',
      isOpen: false,
      storeStatusOverride: true,
      petpoojaRestId: 'rest_closed',
      partnerBranchId: 'br_closed',
    });
    const closedRes = await adminStoresService.updateStore('str_closed', {
      name: 'New Closed',
      petpoojaRestId: 'rest_attempt',
    } as any);
    expect(closedRes.success).toBe(true);
    expect(state.resolveWrites).toHaveLength(1);
    expect('petpoojaRestId' in state.resolveWrites[0].publicDoc).toBe(false);
    expect('partnerBranchId' in state.resolveWrites[0].publicDoc).toBe(false);
  });

  it('grep-based contract: no partner source file reads petpoojaRestId/partnerBranchId from raw store docs or writes them', () => {
    const srcRoot = path.resolve(import.meta.dirname, '..', 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'test' || entry.name === '__tests__') continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
          files.push(full);
        }
      }
    };
    walk(srcRoot);

    const readRel = (rel: string) => fs.readFileSync(path.join(srcRoot, rel), 'utf8');

    // 1. branchScope.ts and storeOperatingStatus.ts must not read partnerBranchId from a store doc
    expect(readRel('utils/branchScope.ts')).not.toMatch(/\.\s*partnerBranchId|\['partnerBranchId'\]|\["partnerBranchId"\]/);
    expect(readRel('features/stores/services/storeOperatingStatus.ts')).not.toMatch(/partnerBranchId/);

    // 2. adminStoresService.ts must not list stores from Firestore admin_stores or emit petpoojaRestId/partnerBranchId in PUBLIC_STORE_KEYS/toPublicStoreDoc
    const adminService = readRel('admin/services/adminStoresService.ts');
    expect(adminService).not.toMatch(/getDocs\s*\(\s*query\s*\(\s*collection\s*\(\s*db\s*,\s*STORES_COLLECTION/);
    const publicKeysBlock = adminService.match(/export const PUBLIC_STORE_KEYS = \[[\s\S]*?\] as const;/);
    expect(publicKeysBlock?.[0] ?? '').not.toMatch(/petpoojaRestId|partnerBranchId/);
    const toPublicFn = adminService.match(/export function toPublicStoreDoc[\s\S]*?\n\}/);
    expect(toPublicFn?.[0] ?? '').not.toMatch(/petpoojaRestId|partnerBranchId/);

    // 3. httpGateway.ts must not read raw Firestore `stores` collection
    const httpGateway = readRel('core/integrations/petpooja/httpGateway.ts');
    expect(httpGateway).not.toMatch(/collection\s*\(\s*db\s*,\s*['"]stores['"]\s*\)/);
    expect(httpGateway).not.toMatch(/petpoojaStoreId/);

    // 4. AdminStoresPage.tsx must not stage/write petpoojaRestId via saveStores or buildNewStore
    const storesPage = readRel('admin/pages/AdminStoresPage.tsx');
    expect(storesPage).not.toMatch(/editingPetpoojaId|newStorePetpoojaId|Petpooja Rest ID updated/);

    // 5. Across all partner source files, no direct Firestore getDoc/getDocs on `stores` or `admin_stores`
    //    may be coupled with ANY access to `petpoojaRestId` or `partnerBranchId`:
    //    `record.partnerBranchId`, `store['partnerBranchId']`, `raw.get('petpoojaRestId')`, ...
    const rawOutletLinkAccess =
      /[.\[]\s*['"]?(partnerBranchId|petpoojaRestId)['"]?\]?|\.get\(\s*['"](partnerBranchId|petpoojaRestId)['"]\s*\)/;

    // The only sanctioned accesses live in the two projections of GET /admin/stores
    // server rows into the view model, plus the caller-patch relink refusal (the
    // caller is not a raw document). Exclude whole function bodies so an allowed
    // identifier cannot hide a raw read elsewhere in the same file.
    const serverProjectionFns = [
      /export function joinAdminStoreDocs[\s\S]*?\n\}/,
      /export function publicOnlyStoreView[\s\S]*?\n\}/,
    ];
    const sanctionedAccesses = [/patch\s*[.\[]\s*['"]?partnerBranchId['"]?\]?/g];

    const assertNoRawOutletLinkReads = (file: string): void => {
      const content = fs.readFileSync(file, 'utf8');
      const touchesRawStoresDoc =
        /(collection|doc)\s*\(\s*db\s*,\s*['"](stores|admin_stores)['"]/.test(content) ||
        /(collection|doc)\s*\(\s*db\s*,\s*STORES_COLLECTION/.test(content);
      if (!touchesRawStoresDoc) return;
      let scanned = content;
      for (const fn of serverProjectionFns) scanned = scanned.replace(fn, '');
      for (const sanctioned of sanctionedAccesses) scanned = scanned.replace(sanctioned, '');
      expect(scanned, `${path.relative(srcRoot, file)} reads raw outlet link`).not.toMatch(
        rawOutletLinkAccess,
      );
    };
    for (const file of files) assertNoRawOutletLinkReads(file);

    // Canary: every forbidden access shape must be rejected, not just the old
    // `data.`/`existing.` spellings. The file is removed in `finally` so it
    // never becomes part of the suite or the build.
    const canaryPath = path.join(srcRoot, '__outlet_link_canary.ts');
    const canaryProbes = [
      'record.partnerBranchId',
      'store["partnerBranchId"]',
      'raw?.get("petpoojaRestId")',
    ];
    try {
      for (const probe of canaryProbes) {
        fs.writeFileSync(
          canaryPath,
          `const db = {};\ncollection(db, 'stores');\nexport const probe = (record: any, store: any, raw: any) => ${probe};\n`,
          'utf8',
        );
        expect(() => assertNoRawOutletLinkReads(canaryPath)).toThrow(/reads raw outlet link/);
      }
    } finally {
      if (fs.existsSync(canaryPath)) fs.unlinkSync(canaryPath);
    }
  });
});
