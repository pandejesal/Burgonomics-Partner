// @vitest-environment jsdom
/**
 * Branch-staff navigation contract: a ticket push/app-link targets
 * /tickets/:id, so ProtectedRoute must let branch_staff through there (the
 * server and firestore.rules already scope them as branch ticket staff).
 * The old policy bounced every branch_staff non-KDS route to /kds.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = vi.hoisted(() => ({
  user: null as User | null,
}));

vi.mock('./AuthContext', () => ({
  useAuthContext: () => ({
    user: session.user,
    loading: false,
    isAuthenticated: session.user !== null,
    isSessionLocked: false,
    unlockSession: vi.fn(async () => ({ success: true })),
    signOut: vi.fn(async () => {}),
  }),
}));

import { ProtectedRoute } from './ProtectedRoute';

const branchStaffUser = {
  id: 'staff_1',
  name: 'Branch Staff',
  email: 'staff@example.com',
  role: 'branch_staff',
  branchIds: ['b1'],
  cityIds: ['c1'],
  phone: '+910000000000',
  createdAt: {},
} as unknown as User;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mountAt(path: string) {
  session.user = branchStaffUser;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/tickets/:id" element={<div>ticket detail</div>} />
            <Route path="/tickets" element={<div>ticket list</div>} />
            <Route path="/notifications" element={<div>inbox</div>} />
            <Route path="/kds" element={<div>kds screen</div>} />
            <Route path="/dashboard" element={<div>dashboard screen</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe('ProtectedRoute — branch_staff ticket routes', () => {
  it('ticket tap reaches the ticket detail instead of /kds', async () => {
    await mountAt('/tickets/tkt_001');
    expect(container!.textContent).toContain('ticket detail');
    expect(container!.textContent).not.toContain('kds screen');
  });

  it('ticket list is reachable too', async () => {
    await mountAt('/tickets');
    expect(container!.textContent).toContain('ticket list');
    expect(container!.textContent).not.toContain('kds screen');
  });

  it('keeps the inbox denied and still bounces branch_staff to /kds', async () => {
    await mountAt('/notifications');
    expect(container!.textContent).toContain('kds screen');
    expect(container!.textContent).not.toContain('inbox');
  });
});
