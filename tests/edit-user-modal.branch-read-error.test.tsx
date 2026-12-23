/** @vitest-environment jsdom */
/**
 * The edit modal read a failed outlet list as an empty one and offered a Save
 * that sent `branchIds: []` - which the server treats as an explicit scope
 * CLEAR (revoking the member's outlet access and tokens). It also hardcoded a
 * metro-city list. Now: a read error is an alert with Retry (not an empty list),
 * an empty branch scope is refused with readable copy, and cities come from the
 * real outlet list plus the member's existing cities.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [] as Array<{ id: string; name: string; city: string }>,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
  isFetching: false,
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
    isFetching: state.isFetching,
  }),
}));

import { EditUserModal } from '@/components/users/EditUserModal';
import type { TeamUser } from '@/hooks/useUsers';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  state.branches = [
    { id: 'branch_a', name: 'Outlet A', city: 'Surat' },
    { id: 'branch_b', name: 'Outlet B', city: 'Ahmedabad' },
  ];
  state.isError = false;
  state.error = null;
  state.refetch = vi.fn();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const owner: TeamUser = {
  id: 'uid_owner',
  name: 'Ramesh Patel',
  email: 'ramesh@burgonomics.in',
  phone: '+91 90000 00000',
  role: 'branch_owner',
  branchIds: ['branch_a'],
  cityIds: ['Surat'],
};

function renderModal(user: TeamUser, onSave = vi.fn(async () => {})) {
  act(() => {
    root.render(<EditUserModal isOpen onClose={vi.fn()} user={user} onSave={onSave} />);
  });
  return onSave;
}

const saveButton = () =>
  Array.from(container.querySelectorAll('button')).find((button) =>
    /Save Changes/i.test(button.textContent ?? ''),
  );

describe('EditUserModal outlet-read honesty', () => {
  it('a failed outlet read is an alert with Retry, never an empty outlet list', async () => {
    state.isError = true;
    state.error = new Error('permission denied reading branches');
    const onSave = renderModal(owner);

    expect(container.textContent).toContain('The outlet read failed');
    expect(container.textContent).toContain('permission denied reading branches');
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

    await act(async () => saveButton()!.click());
    await act(async () => {});

    // Nothing was written: a save here would have cleared the outlet scope.
    expect(onSave).not.toHaveBeenCalled();
    expect(container.textContent).toContain('the outlet read before saving');
  });

  it('retry calls the real refetch', () => {
    state.isError = true;
    state.error = new Error('boom');
    renderModal(owner);
    const retry = Array.from(container.querySelectorAll('button')).find((button) =>
      /Retry/i.test(button.textContent ?? ''),
    );
    act(() => retry!.click());
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });

  it('an empty outlet scope for a branch role is refused instead of clearing access', async () => {
    const noOutletOwner: TeamUser = { ...owner, branchIds: [] };
    const onSave = renderModal(noOutletOwner);

    await act(async () => saveButton()!.click());
    await act(async () => {});

    expect(onSave).not.toHaveBeenCalled();
    expect(container.textContent).toContain("clears the member's outlet access");
  });

  it('cities come from the real outlet list plus the member\'s own cities', () => {
    const regional: TeamUser = {
      ...owner,
      id: 'uid_regional',
      role: 'regional_manager',
      branchIds: [],
      cityIds: ['Mumbai'],
    };
    renderModal(regional);

    const cityLabels = Array.from(container.querySelectorAll('label span')).map(
      (span) => span.textContent,
    );
    // Real outlet cities: Surat + Ahmedabad; preserved grant: Mumbai.
    expect(cityLabels).toEqual(expect.arrayContaining(['Surat', 'Ahmedabad', 'Mumbai']));
    // A hardcoded city with no outlet behind it is NOT invented.
    expect(cityLabels).not.toContain('Pune');
    expect(cityLabels).not.toContain('Vadodara');
    expect(cityLabels).not.toContain('Rajkot');
  });
});
