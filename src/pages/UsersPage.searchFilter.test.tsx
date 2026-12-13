/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roster = [
  { id: 'u1', name: 'Asha Patel', email: 'asha@example.in', phone: '+91 98765-43210', role: 'branch_staff', active: true },
  { id: 'u2', name: 'Rahul Verma', email: 'rahul@example.in', phone: '+91 11111-22222', role: 'branch_owner', active: true },
  { id: 'u3', name: 'Support Sam', email: 'sam@example.in', role: 'support', active: true },
];

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'brand-1', role: 'brand_owner' } }),
}));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/hooks/useUsers', () => ({
  isPartialProfileUpdateError: () => false,
  useUsers: () => ({
    users: roster,
    isLoading: false,
    error: null,
    inviteUser: { isPending: false, mutateAsync: vi.fn() },
    updateUser: { isPending: false, mutateAsync: vi.fn() },
    toggleUserStatus: { isPending: false, mutate: vi.fn() },
    revokeUser: { isPending: false, mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/features/users/components/StaffMemberTable', () => ({
  StaffMemberTable: ({ users }: { users: { name: string }[] }) => (
    <ul data-testid="roster">{users.map((u) => <li key={u.name}>{u.name}</li>)}</ul>
  ),
}));
vi.mock('@/features/users/components/CreateStaffModal', () => ({ CreateStaffModal: () => null }));
vi.mock('@/components/users/EditUserModal', () => ({ EditUserModal: () => null }));

import { UsersPage } from './UsersPage';

function setSearch(container: HTMLElement, value: string): void {
  const input = container.querySelector('input[aria-label="Search staff by name, email, or phone"]') as HTMLInputElement;
  if (!input) throw new Error('search input not rendered');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('no value setter');
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function filterButton(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes(label));
  if (!btn) throw new Error(`filter ${label} not rendered`);
  return btn as HTMLButtonElement;
}

describe('UsersPage search + role filter a11y', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => { root?.render(<UsersPage />); });
  });

  afterEach(async () => {
    if (root) await act(async () => { root?.unmount(); });
    container.remove();
    root = null;
  });

  it('matches a formatted phone query and trims surrounding whitespace', async () => {
    await act(async () => { setSearch(container, '  98765 432  '); });
    expect(container.textContent).toContain('Asha Patel');
    expect(container.textContent).not.toContain('Rahul Verma');

    await act(async () => { setSearch(container, '  asha '); });
    expect(container.textContent).toContain('Asha Patel');
    expect(container.textContent).not.toContain('Rahul Verma');
  });

  it('exposes the active role filter to assistive tech via aria-pressed', async () => {
    const group = container.querySelector('[role="group"][aria-label="Filter team members by role"]');
    expect(group).toBeTruthy();
    expect(filterButton(container, 'All Team Members').getAttribute('aria-pressed')).toBe('true');

    await act(async () => { filterButton(container, 'Store Managers & Staff').click(); });
    expect(filterButton(container, 'Store Managers & Staff').getAttribute('aria-pressed')).toBe('true');
    expect(filterButton(container, 'All Team Members').getAttribute('aria-pressed')).toBe('false');
    expect(container.textContent).not.toContain('Support Sam');
  });
});
