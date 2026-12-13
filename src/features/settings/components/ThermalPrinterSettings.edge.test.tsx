/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThermalPrinterSettings } from './ThermalPrinterSettings';

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));

let container: HTMLDivElement;
let root: Root;

function buttonByText(text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes(text)
  );
  if (!btn) throw new Error(`button "${text}" not rendered`);
  return btn as HTMLButtonElement;
}

async function tap(btn: HTMLButtonElement) {
  await act(async () => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('ThermalPrinterSettings edge cases', () => {
  it('exposes selected width/interface/copies to assistive tech and flips on tap', async () => {
    await act(async () => {
      root.render(<ThermalPrinterSettings />);
    });
    const group = container.querySelector('[aria-labelledby="printer-paper-size-label"]');
    expect(group?.getAttribute('role')).toBe('group');
    expect(document.getElementById('printer-paper-size-label')?.textContent).toContain('Paper Roll Width');
    expect(buttonByText('80mm Standard').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('58mm Compact').getAttribute('aria-pressed')).toBe('false');
    expect(buttonByText('USB Cable').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('Bluetooth').getAttribute('aria-pressed')).toBe('false');

    await tap(buttonByText('58mm Compact'));
    await tap(buttonByText('Bluetooth'));
    expect(buttonByText('58mm Compact').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('80mm Standard').getAttribute('aria-pressed')).toBe('false');
    expect(buttonByText('Bluetooth').getAttribute('aria-pressed')).toBe('true');

    const twoCopies = buttonByText('2x');
    expect(twoCopies.getAttribute('aria-label')).toContain('2 copies');
    await tap(twoCopies);
    expect(twoCopies.getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText('1x').getAttribute('aria-pressed')).toBe('false');
  });

  it('reports a failed storage write instead of silently losing the setting', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    await act(async () => {
      root.render(<ThermalPrinterSettings />);
    });
    // Defaults match the (empty) store, so mount alone must not warn.
    expect(toastMocks.error).not.toHaveBeenCalled();

    await tap(buttonByText('58mm Compact'));
    expect(toastMocks.error).toHaveBeenCalledTimes(1);
    expect(String(toastMocks.error.mock.calls[0]?.[0])).toMatch(/could not save printer settings/i);
  });
});
