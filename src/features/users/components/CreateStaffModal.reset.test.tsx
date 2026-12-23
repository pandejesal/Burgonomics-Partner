/** @vitest-environment jsdom */
/**
 * The staff-invite modal is rendered permanently by the Users page and only
 * hides itself when closed, so its component state used to SURVIVE a
 * close/reopen: reopening to invite a cashier kept the previous invite's role,
 * outlet and phone (and the server accepts a brand-level role from a brand
 * caller), minting the wrong kind of admin with an old phone.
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
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
    isFetching: false,
  }),
}));

import { CreateStaffModal } from './CreateStaffModal';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  state.branches = [{ id: 'b1', name: 'Surat Vesu', city: 'Surat' }];
  state.isError = false;
  state.error = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(open: boolean) {
  act(() => {
    root.render(
      <CreateStaffModal
        isOpen={open}
        onClose={vi.fn()}
        onInvite={vi.fn().mockResolvedValue(undefined)}
        callerRole="brand_owner"
      />
    );
  });
}

function setField(id: string, value: string) {
  const el = container.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement | null;
  if (!el) throw new Error(`field #${id} not found`);
  const proto = Object.getPrototypeOf(el) as object;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  act(() => {
    descriptor?.set?.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}

const valueOf = (id: string) =>
  (container.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement | null)?.value;

describe('CreateStaffModal reset on close', () => {
  it('a reopened invite never inherits the previous role, outlet, phone, name or error', async () => {
    render(true);
    // A branch role with NO outlet produces a client validation error, so the
    // form carries a stale error into the close (name/email are filled so the
    // browser's native `required` check does not block the submit).
    setField('staff-name', 'Asha Verma');
    setField('staff-email', 'asha@example.test');
    const submit = Array.from(container.querySelectorAll('button')).find((button) =>
      /Complete Onboarding/i.test(button.textContent ?? ''),
    );
    act(() => submit!.click());
    expect(container.textContent).toContain('Please select an assigned store outlet');

    setField('staff-phone', '9876543210');
    setField('staff-outlet', 'b1');
    setField('staff-role', 'brand_owner');

    render(false); // closed by the operator
    render(true); // reopened for the NEXT invite

    expect(valueOf('staff-role')).toBe('branch_staff');
    expect(valueOf('staff-name')).toBe('');
    expect(valueOf('staff-email')).toBe('');
    expect(valueOf('staff-phone')).toBe('');
    expect(valueOf('staff-outlet')).toBe('');
    // No stale validation message is shown on the fresh form.
    expect(container.textContent).not.toContain('Please select an assigned store outlet');
  });
});
