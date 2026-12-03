/** @vitest-environment jsdom */
/**
 * KDS dialog contract (audit findings 1 — CRITICAL).
 *
 * The 86 drawer and the audio-unlock modal both carried `role="dialog"
 * aria-modal="true"` and nothing else: no focus entry, no Tab containment, no
 * Escape, and the drawer rendered after `<main>`, so a keyboard user had to
 * tab through every ticket before the dialog was reachable.
 *
 * Asserted here:
 *  - the drawer is named by its visible heading and does not live inside the
 *    page content (portal), so DOM/Tab order cannot walk the makeline first;
 *  - opening moves focus to the item search field;
 *  - Escape closes and focus returns to the control that opened it;
 *  - the audio modal contains focus, dismisses on Escape and restores focus.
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

import { getByRole, queryByRole } from '@/test/a11yQueries';
import { KDSQuick86Drawer } from './KDSQuick86Drawer';
import { KDSAudioUnlockModal } from './KDSAudioUnlockModal';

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

function DrawerHarness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div>
      <main>
        <button type="button">Ticket 1</button>
        <button type="button" onClick={() => setOpen(true)}>
          86 / Stock
        </button>
      </main>
      <KDSQuick86Drawer
        isOpen={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
        branchId="branch_b"
        branchName="Pal Road"
      />
    </div>
  );
}

function AudioHarness({ onDismiss }: { onDismiss: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open audio intro
      </button>
      <KDSAudioUnlockModal
        open={open}
        onEnable={() => {}}
        onDismiss={() => {
          setOpen(false);
          onDismiss();
        }}
      />
    </div>
  );
}

describe('KDSQuick86Drawer dialog contract', () => {
  it('exposes role=dialog named by its heading, outside the page content', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<DrawerHarness onClose={onClose} />));
    await click(getByRole(document.body, 'button', { name: '86 / Stock' }));

    const dialog = getByRole(document.body, 'dialog', { name: '86 / Stock' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    // Portalled to <body>: the ticket list is not an ancestor/prerequisite.
    expect(dialog.parentElement).toBe(document.body);
  });

  it('moves initial focus to the item search field', async () => {
    await act(async () => root.render(<DrawerHarness onClose={vi.fn()} />));
    await click(getByRole(document.body, 'button', { name: '86 / Stock' }));

    const search = getByRole(document.body, 'textbox', { name: 'Search menu items' });
    expect(document.activeElement).toBe(search);
  });

  it('closes on Escape and returns focus to the 86 / Stock trigger', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<DrawerHarness onClose={onClose} />));

    const trigger = getByRole(document.body, 'button', { name: '86 / Stock' });
    await act(async () => (trigger as HTMLElement).focus());
    await click(trigger);
    expect(queryByRole(document.body, 'dialog')).not.toBeNull();

    await pressEscape();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('KDSAudioUnlockModal dialog contract', () => {
  it('keeps focus inside the dialog and opens on its primary action', async () => {
    await act(async () => root.render(<AudioHarness onDismiss={vi.fn()} />));
    await click(getByRole(document.body, 'button', { name: 'Open audio intro' }));

    const dialog = getByRole(document.body, 'dialog', { name: 'Enable Kitchen Audio Alarms' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(
      getByRole(document.body, 'button', { name: 'Enable Audio Alarm' }),
    );
  });

  it('dismisses on Escape and returns focus to the trigger', async () => {
    const onDismiss = vi.fn();
    await act(async () => root.render(<AudioHarness onDismiss={onDismiss} />));

    const trigger = getByRole(document.body, 'button', { name: 'Open audio intro' });
    await act(async () => (trigger as HTMLElement).focus());
    await click(trigger);

    await pressEscape();

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
