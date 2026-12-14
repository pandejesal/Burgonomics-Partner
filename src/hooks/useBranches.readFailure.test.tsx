/** @vitest-environment jsdom */
/**
 * The outlet query must not turn a FAILED read into an empty list.
 *
 * `useBranches` used to catch every Firestore error, log it, and return [] (in
 * production). Every consumer then rendered that [] as "No branches yet", a
 * collapsed switcher or a closed store, and the branch page invited the
 * operator to create a duplicate outlet.
 *
 * Contract pinned here with the real hook + real React Query (only Firestore
 * is mocked):
 *  - a rejected read sets isError/error and never seeds fixtures (even in DEV);
 *  - refetch re-runs the query and recovers to the successful result;
 *  - a successful empty read in production stays an honest empty list.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const getDocsMock = vi.hoisted(() => vi.fn());

vi.mock('@/config/firebase', () => ({ db: { id: 'hermetic-fake-db' } }));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: null }),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, name: string) => ({ name })),
  getDocs: getDocsMock,
  getDoc: vi.fn(),
  doc: vi.fn(),
  addDoc: vi.fn(),
  deleteDoc: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  Timestamp: {
    now: () => ({ toMillis: () => Date.now() }),
    fromMillis: (millis: number) => ({ toMillis: () => millis }),
  },
}));

import { useBranches } from './useBranches';

function Probe() {
  const { branches, isLoading, isError, error, refetch } = useBranches();
  return (
    <div>
      <span data-testid="state">
        {isLoading ? 'loading' : isError ? 'error' : `ok:${branches.length}`}
      </span>
      <span data-testid="error">{error instanceof Error ? error.message : ''}</span>
      <button type="button" onClick={() => void refetch()}>
        Retry
      </button>
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  getDocsMock.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllEnvs();
});

async function renderProbe() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
  });
}

function stateText(): string {
  return container.querySelector('[data-testid="state"]')?.textContent ?? '';
}

function errorText(): string {
  return container.querySelector('[data-testid="error"]')?.textContent ?? '';
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  if (!predicate()) throw new Error(`timed out; state=${stateText()} error=${errorText()}`);
}

describe('useBranches outlet read failure', () => {
  it('surfaces a rejected read (no DEV seeds) and recovers when the refetch succeeds', async () => {
    // Default test lane has DEV=true: a failure must still reject, never seed.
    getDocsMock.mockRejectedValueOnce(new Error('permission-denied: branches'));
    await renderProbe();
    await waitFor(() => stateText() === 'error');

    expect(errorText()).toContain('permission-denied: branches');
    expect(stateText()).not.toMatch(/^ok:/);

    getDocsMock.mockResolvedValueOnce({ docs: [] });
    await act(async () => {
      const retry = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Retry',
      );
      retry?.click();
    });
    // Refetch re-ran the query: the successful empty read now returns the DEV
    // seed fixtures (dev-only), i.e. recovery is visible, not stuck on error.
    await waitFor(() => stateText().startsWith('ok:'));
    expect(getDocsMock).toHaveBeenCalledTimes(2);
    expect(stateText()).not.toBe('ok:0');
  });

  it('a successful empty read in production stays an honest empty list', async () => {
    vi.stubEnv('DEV', false);
    getDocsMock.mockResolvedValueOnce({ docs: [] });
    await renderProbe();
    await waitFor(() => stateText() === 'ok:0');
    expect(errorText()).toBe('');
  });
});
