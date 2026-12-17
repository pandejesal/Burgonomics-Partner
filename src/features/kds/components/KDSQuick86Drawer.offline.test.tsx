/** @vitest-environment jsdom */
/**
 * Offline gate for the 86/stock drawer: while the device is offline the
 * toggles are disabled with an explicit alert, so a stock flip can never
 * optimistic-update into a memory-only queue that a reload discards.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/menu/hooks/useBranchMenu', () => ({
  useBranchMenu: () => ({
    items: [
      {
        id: 'item-1',
        name: 'Classic Smash Burger',
        description: '',
        price: 199,
        categoryId: 'burgers',
        category: 'Burgers',
        inStock: true,
        isAvailable: true,
        available: true,
      },
    ],
    toggleAvailability: { mutate: vi.fn(), isPending: false },
    markItem86: { mutate: vi.fn(), isPending: false },
  }),
}));

import { KDSQuick86Drawer } from './KDSQuick86Drawer';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let originalOnLine: PropertyDescriptor | undefined;

beforeEach(() => {
  originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  if (originalOnLine) Object.defineProperty(window.navigator, 'onLine', originalOnLine);
});

describe('KDSQuick86Drawer offline gate', () => {
  it('shows the offline alert and disables stock toggles while offline', async () => {
    await act(async () => {
      root.render(<KDSQuick86Drawer isOpen onClose={() => undefined} />);
    });
    expect(document.body.textContent).toContain('You are offline');
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="86-toggle-item-1"]');
    expect(toggle).not.toBeNull();
    expect(toggle!.disabled).toBe(true);
  });
});
