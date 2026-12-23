/** @vitest-environment jsdom */
/**
 * A branch owner may hold SEVERAL outlets. The edit modal used to bind a single
 * select to `branchIds[0]` and replace the WHOLE array with `[value]` when the
 * operator touched it, silently dropping the owner's other outlets (the server
 * then revoked their tokens). The outlet control is now a checkbox group that
 * adds/removes one id and preserves everything else.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [
    { id: 'branch_a', name: 'Outlet A', city: 'Surat' },
    { id: 'branch_b', name: 'Outlet B', city: 'Ahmedabad' },
    { id: 'branch_c', name: 'Outlet C', city: 'Vadodara' },
  ],
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({ branches: state.branches }),
}));

import { EditUserModal } from '@/components/users/EditUserModal';
import type { TeamUser } from '@/hooks/useUsers';

let container: HTMLDivElement;
let root: Root;

const twoOutletOwner: TeamUser = {
  id: 'uid_owner',
  name: 'Ramesh Patel',
  email: 'ramesh@burgonomics.in',
  phone: '+91 90000 00000',
  role: 'branch_owner',
  branchIds: ['branch_a', 'branch_b'],
  cityIds: ['Surat'],
};

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderModal(onSave: (id: string, updates: Partial<TeamUser>) => Promise<void>) {
  act(() => {
    root.render(
      <EditUserModal
        isOpen
        onClose={vi.fn()}
        user={twoOutletOwner}
        onSave={onSave}
      />
    );
  });
}

function outletCheckbox(id: string): HTMLInputElement {
  const boxes = Array.from(
    container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  );
  const index = state.branches.findIndex((branch) => branch.id === id);
  // The outlet group renders first (cities only appear for regional_manager).
  const box = boxes[index];
  if (!box) throw new Error(`outlet checkbox ${id} not found`);
  return box;
}

describe('EditUserModal multi-outlet editing', () => {
  it("keeps a two-outlet owner's existing outlets when another is added", async () => {
    const onSave = vi.fn(async () => {});
    renderModal(onSave);

    // Both existing outlets are ticked (neither is narrowed to branchIds[0]).
    expect(outletCheckbox('branch_a').checked).toBe(true);
    expect(outletCheckbox('branch_b').checked).toBe(true);
    expect(outletCheckbox('branch_c').checked).toBe(false);

    act(() => outletCheckbox('branch_c').click());
    expect(outletCheckbox('branch_c').checked).toBe(true);

    const save = Array.from(container.querySelectorAll('button')).find((button) =>
      /Save Changes/i.test(button.textContent ?? ''),
    );
    await act(async () => save!.click());
    await act(async () => {});

    expect(onSave).toHaveBeenCalledTimes(1);
    const updates = (onSave as any).mock.calls[0][1];
    expect(updates.branchIds).toEqual(['branch_a', 'branch_b', 'branch_c']);
  });

  it('removes only the unticked outlet and preserves the other', async () => {
    const onSave = vi.fn(async () => {});
    renderModal(onSave);
    act(() => outletCheckbox('branch_b').click());
    const save = Array.from(container.querySelectorAll('button')).find((button) =>
      /Save Changes/i.test(button.textContent ?? ''),
    );
    await act(async () => save!.click());
    await act(async () => {});

    const updates = (onSave as any).mock.calls[0][1];
    expect(updates.branchIds).toEqual(['branch_a']);
  });
});
