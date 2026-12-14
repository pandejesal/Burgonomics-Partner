/** @vitest-environment jsdom */
/**
 * The persisted outlet selection is a WRITE target: the dashboard's 'all'
 * aggregate sentinel must never survive in it (nor blank/whitespace ids).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'burgonomics-partner-app-storage';

async function freshStore() {
  vi.resetModules();
  const { useAppStore } = await import('./appStore');
  await useAppStore.persist.rehydrate();
  return useAppStore;
}

function seedPersisted(state: Record<string, unknown>, version: number): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ state, version }));
}

function persistedState(): Record<string, unknown> {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { state: Record<string, unknown> }).state : {};
}

beforeEach(() => {
  localStorage.clear();
});

describe("appStore selectedBranchId ('all' is a view, never a branch target)", () => {
  it("normalises 'all', '' and whitespace to null on set", async () => {
    const store = await freshStore();

    store.getState().setSelectedBranchId('all');
    expect(store.getState().selectedBranchId).toBeNull();

    store.getState().setSelectedBranchId('');
    expect(store.getState().selectedBranchId).toBeNull();

    store.getState().setSelectedBranchId('   ');
    expect(store.getState().selectedBranchId).toBeNull();
  });

  it('persists a concrete outlet and never persists the sentinel', async () => {
    const store = await freshStore();

    store.getState().setSelectedBranchId(' branch_a ');
    expect(store.getState().selectedBranchId).toBe('branch_a');
    expect(persistedState().selectedBranchId).toBe('branch_a');

    store.getState().setSelectedBranchId('all');
    expect(persistedState().selectedBranchId).toBeNull();
  });

  it("migrates an already-persisted 'all' (old version) to null on reload", async () => {
    seedPersisted({ selectedCity: 'all', selectedBranchId: 'all' }, 0);

    const store = await freshStore();

    expect(store.getState().selectedBranchId).toBeNull();
    // The city is a legitimate aggregate view and survives the migration.
    expect(store.getState().selectedCity).toBe('all');
  });

  it("clamps a persisted 'all' at the current version too (hand-edited storage)", async () => {
    seedPersisted({ selectedCity: 'Bengaluru', selectedBranchId: 'all' }, 1);

    const store = await freshStore();

    expect(store.getState().selectedBranchId).toBeNull();
    expect(store.getState().selectedCity).toBe('Bengaluru');
  });

  it('keeps a concrete persisted outlet across reload', async () => {
    seedPersisted({ selectedCity: 'Bengaluru', selectedBranchId: 'branch_a' }, 1);

    const store = await freshStore();

    expect(store.getState().selectedBranchId).toBe('branch_a');
  });
});
