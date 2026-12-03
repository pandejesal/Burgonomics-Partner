/** @vitest-environment jsdom */
/**
 * Instant 86 modal contract (audit finding 3 — HIGH).
 *
 * The modal had no dialog semantics or focus management, the duration radios
 * were not grouped (no fieldset/legend), the reason `<select>` had a `<label>`
 * with no `htmlFor`, and the Cancel button's `aria-label="Close"` overrode its
 * visible text (WCAG 2.5.3 "Label in Name").
 *
 * Asserted here:
 *  - role=dialog with an accessible name, focus containment, Escape close and
 *    focus restored to the trigger;
 *  - one `group` named "Select 86 Duration" containing all three radios;
 *  - the reason select resolves by its label;
 *  - `getByRole('button', { name: 'Cancel' })` resolves exactly one control.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '@/types';

import { getAllByRole, getByRole, queryByRole } from '@/test/a11yQueries';
import { Instant86ingModal } from './Instant86ingModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ITEM: MenuItem = {
  id: 'item-fixture-86',
  name: 'Classic Smash Burger',
  description: '',
  price: 199,
  categoryId: 'burgers',
  category: 'Burgers',
  inStock: true,
};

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

function Instant86Harness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        86 Classic Smash Burger
      </button>
      <Instant86ingModal
        isOpen={open}
        item={ITEM}
        onConfirm86={async () => {}}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
      />
    </div>
  );
}

async function openModal(onClose = vi.fn()) {
  await act(async () => root.render(<Instant86Harness onClose={onClose} />));
  await click(getByRole(document.body, 'button', { name: '86 Classic Smash Burger' }));
  return onClose;
}

describe('Instant86ingModal dialog contract', () => {
  it('exposes role=dialog named by its heading and contains focus', async () => {
    await openModal();

    const dialog = getByRole(document.body, 'dialog', {
      name: '86 Item (Mark Out of Stock)',
    });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('groups the duration radios under a fieldset named Select 86 Duration', async () => {
    await openModal();

    const group = getByRole(document.body, 'group', { name: 'Select 86 Duration' });
    expect(group.tagName).toBe('FIELDSET');

    const radios = getAllByRole(document.body, 'radio');
    expect(radios).toHaveLength(3);
    for (const radio of radios) {
      expect(group.contains(radio)).toBe(true);
    }
  });

  it('resolves the reason select by its label', async () => {
    await openModal();

    const select = getByRole(document.body, 'combobox', { name: 'Reason / Kitchen Notes' });
    expect(select.tagName).toBe('SELECT');
  });

  it('exposes exactly one button named Cancel (label in name)', async () => {
    await openModal();

    const cancel = getByRole(document.body, 'button', { name: 'Cancel' });
    expect(cancel.textContent?.trim()).toBe('Cancel');
  });

  it('closes on Escape and returns focus to the 86 trigger', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(<Instant86Harness onClose={onClose} />));

    const trigger = getByRole(document.body, 'button', { name: '86 Classic Smash Burger' });
    await act(async () => (trigger as HTMLElement).focus());
    await click(trigger);
    expect(queryByRole(document.body, 'dialog')).not.toBeNull();

    await pressEscape();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
