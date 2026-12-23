/** @vitest-environment jsdom */
/**
 * Brand-level grants are ceiling-gated: the server refuses a brand_owner/
 * developer grant unless the CALLER is a Brand Owner (`assertBrandTierCeiling`).
 * The invite modal used to offer those options to every brand caller, so a
 * developer session filled the whole form and got a raw 403. The options are
 * now filtered by the caller's tier, and a forced brand-level target is refused
 * client-side with readable copy before the request is sent.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  branches: [{ id: 'b1', name: 'Surat Vesu', city: 'Surat' }],
}));

vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: state.branches,
    isError: false,
    error: null,
    refetch: vi.fn(),
    isFetching: false,
  }),
}));

import {
  CreateStaffModal,
  canGrantBrandLevelRole,
  isBrandLevelRole,
} from './CreateStaffModal';
import type { UserRole } from '@/types';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderModal(callerRole: UserRole | null, onInvite = vi.fn(async () => {})) {
  act(() => {
    root.render(
      <CreateStaffModal
        isOpen
        onClose={vi.fn()}
        onInvite={onInvite}
        callerRole={callerRole}
      />,
    );
  });
  return onInvite;
}

const roleOptionValues = () =>
  Array.from(
    container.querySelectorAll<HTMLOptionElement>('#staff-role option'),
  ).map((option) => option.value);

const fillRequired = () => {
  const set = (id: string, value: string) => {
    const el = container.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement;
    const proto = Object.getPrototypeOf(el) as object;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    act(() => {
      descriptor?.set?.call(el, value);
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    });
  };
  set('staff-name', 'Asha Verma');
  set('staff-email', 'asha@example.test');
};

describe('CreateStaffModal brand-tier ceiling', () => {
  it('a DEVELOPER session is not offered brand-level roles', () => {
    renderModal('developer');
    const values = roleOptionValues();
    expect(values).not.toContain('brand_owner');
    expect(values).not.toContain('developer');
    expect(values).toContain('branch_owner');
    expect(values).toContain('branch_staff');
  });

  it('a null/unknown caller is not offered brand-level roles either', () => {
    renderModal(null);
    expect(roleOptionValues()).not.toContain('brand_owner');
    expect(roleOptionValues()).not.toContain('developer');
  });

  it('a BRAND OWNER session can still grant either brand role', () => {
    renderModal('brand_owner');
    expect(roleOptionValues()).toContain('brand_owner');
    expect(roleOptionValues()).toContain('developer');
  });

  it('the refusal helper blocks every non-top-tier caller and allows only a Brand Owner', () => {
    // The same predicate the submit guard and the option filter use.
    expect(canGrantBrandLevelRole('brand_owner')).toBe(true);
    for (const role of [
      'developer',
      'support',
      'regional_manager',
      'branch_owner',
      'branch_staff',
      'customer',
      null,
      undefined,
    ] as const) {
      expect(canGrantBrandLevelRole(role as UserRole | null | undefined)).toBe(false);
    }
    expect(isBrandLevelRole('brand_owner')).toBe(true);
    expect(isBrandLevelRole('developer')).toBe(true);
    expect(isBrandLevelRole('branch_owner')).toBe(false);
    expect(isBrandLevelRole('branch_staff')).toBe(false);
  });
});
