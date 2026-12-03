/** @vitest-environment jsdom */
/**
 * Store pause/re-open confirmation contract (audit finding 4 — HIGH).
 *
 * The destructive "stop all orders" confirmation in `BranchSwitcher` was a
 * bare `<div>` overlay: no dialog, no focus move, no trap, no Escape and no
 * restore.
 *
 * Asserted here:
 *  - role=dialog named by its visible heading;
 *  - initial focus lands on CANCEL — the safe action — not on the destructive
 *    confirmation;
 *  - Escape dismisses without firing `onToggleStoreStatus`, and focus returns
 *    to the store toggle that opened it.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getByRole, queryByRole } from '@/test/a11yQueries';
import { BranchSwitcher } from './BranchSwitcher';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function pressEscape() {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
}

async function renderSwitcher(onToggleStoreStatus = vi.fn()) {
  await act(async () => {
    root.render(
      <BranchSwitcher
        branches={[{ id: 'branch_b', name: 'Pal Road', city: 'Surat', isAcceptingOrders: true }]}
        selectedBranchId="branch_b"
        isSuperadmin={false}
        onSelectBranch={() => {}}
        onToggleStoreStatus={onToggleStoreStatus}
      />,
    );
  });
  return { onToggleStoreStatus };
}

describe('BranchSwitcher store confirmation dialog', () => {
  it('exposes role=dialog named by the pause heading, with focus on Cancel', async () => {
    await renderSwitcher();
    await click(getByRole(document.body, 'button', { name: 'Store Online' }));

    const dialog = getByRole(document.body, 'dialog', { name: 'Pause Store Operations?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    const cancel = getByRole(document.body, 'button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
  });

  it('closes on Escape without pausing the store, restoring focus to the toggle', async () => {
    const { onToggleStoreStatus } = await renderSwitcher();

    const toggle = getByRole(document.body, 'button', { name: 'Store Online' });
    await act(async () => (toggle as HTMLElement).focus());
    await click(toggle);
    expect(queryByRole(document.body, 'dialog')).not.toBeNull();

    await pressEscape();

    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(onToggleStoreStatus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(toggle);
  });
});
