/** @vitest-environment jsdom */
/**
 * Edge cases beyond the a11y contract in kds-dialogs.a11y.test.tsx:
 * blocked audio (resolve false / reject), retry, in-flight double-tap and
 * dismissal races, and description association for screen readers.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getByRole, queryByRole } from '@/test/a11yQueries';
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

type Enable = () => void | Promise<boolean | void>;

async function render(onEnable: Enable, onDismiss = vi.fn()) {
  await act(async () => {
    root.render(<KDSAudioUnlockModal open onEnable={onEnable} onDismiss={onDismiss} />);
  });
  return onDismiss;
}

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

const enableButton = () =>
  getByRole(document.body, 'button', { name: /Enable Audio Alarm/ }) as HTMLButtonElement;

describe('KDSAudioUnlockModal blocked-audio handling', () => {
  it('announces a blocked unlock (resolves false) and allows a successful retry', async () => {
    const onEnable = vi
      .fn<Enable>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await render(onEnable);

    await click(enableButton());

    const alert = getByRole(document.body, 'alert');
    expect(alert.textContent).toContain('still blocked');
    expect(enableButton().getAttribute('aria-describedby')).toBe(alert.id);
    expect(enableButton().disabled).toBe(false);
    expect(enableButton().textContent).toContain('Retry');

    await click(enableButton());
    expect(onEnable).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'alert')).toBeNull();
    expect(enableButton().disabled).toBe(false);
  });

  it('treats a rejected unlock as blocked instead of crashing', async () => {
    const onEnable = vi.fn<Enable>().mockRejectedValueOnce(new Error('NotAllowedError'));
    await render(onEnable);

    await click(enableButton());

    expect(getByRole(document.body, 'alert').textContent).toContain('still blocked');
    expect(enableButton().disabled).toBe(false);
  });
});

describe('KDSAudioUnlockModal in-flight guards', () => {
  it('fires one unlock for rapid repeats and blocks dismissal until it settles', async () => {
    let resolveEnable!: (value: boolean) => void;
    const onEnable = vi.fn<Enable>(
      () =>
        new Promise<boolean>((resolve) => {
          resolveEnable = resolve;
        }),
    );
    const onDismiss = await render(onEnable);
    const button = enableButton();

    await click(button);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');

    // Repeat tap (disabled buttons still receive dispatched events in jsdom)
    // and every dismissal path must be inert while the attempt is pending.
    await click(button);
    await pressEscape();
    await click(getByRole(document.body, 'button', { name: /Not now/ }));
    expect(onEnable).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();

    await act(async () => resolveEnable(false));
    expect(button.disabled).toBe(false);
    await pressEscape();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('KDSAudioUnlockModal description association', () => {
  it('links the explanatory paragraph to the dialog and hides decorative icons', async () => {
    await render(() => {});

    const dialog = getByRole(document.body, 'dialog', { name: 'Enable Kitchen Audio Alarms' });
    const descriptionId = dialog.getAttribute('aria-describedby');
    expect(descriptionId).toBeTruthy();
    const description = document.getElementById(descriptionId as string);
    expect(description?.textContent).toContain('Browsers block sound');

    for (const svg of dialog.querySelectorAll('svg')) {
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    }
  });
});
