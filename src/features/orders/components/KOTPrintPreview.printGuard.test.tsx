/**
 * KOT print guards (partner features):
 *
 * 1. Printer-config freshness — KOTPrintPreview stays mounted on the order
 *    detail page (toggled by isOpen), so it must re-read the SAVED paper size
 *    when opened, not only once at page load.
 * 2. Double print — rapid double taps on "Print KOT Now" / "Test Print KOT"
 *    must open exactly one slip window (synchronous ref guard, not just the
 *    async `disabled` state).
 * 3. Retry — a print that never started (popup blocked) must release the
 *    lock immediately so the next tap retries instead of being swallowed.
 * 4. Config copy — the Settings card must state the real SLIP_COLUMNS width
 *    (80mm = 48), not a stale "42 columns".
 */
/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KOTPrintPreview } from './KOTPrintPreview';
import { ThermalPrinterSettings } from '../../settings/components/ThermalPrinterSettings';
import { PRINTER_CONFIG_KEY } from '@/utils/printerConfig';
import type { Order } from '@/types';

const order = {
  id: 'ord_print_guard_1',
  customerId: 'cust_1',
  customerName: 'Test Customer',
  branchId: 'branch_surat_01',
  branchName: 'Surat Adajan',
  items: [{ itemId: 'itm_1', name: 'Paneer Burger', quantity: 1, price: 199 }],
  subtotal: 199,
  tax: 10,
  deliveryFee: 0,
  total: 209,
  orderType: 'delivery',
  status: 'preparing',
  paymentMethod: 'razorpay',
  paymentStatus: 'completed',
  specialInstructions: '',
  createdAt: { toDate: () => new Date('2026-08-31T20:30:00Z') },
  updatedAt: { toDate: () => new Date('2026-08-31T20:30:00Z') },
} as unknown as Order;

let container: HTMLDivElement;
let root: Root;
const originalOpen = window.open;

function fakeSlipWindow() {
  return {
    opener: null as unknown,
    document: { write: vi.fn(), close: vi.fn() },
    close: vi.fn(),
    focus: vi.fn(),
    print: vi.fn(),
  };
}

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
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.open = originalOpen;
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('KOTPrintPreview print guards', () => {
  it('re-reads the saved paper size when the dialog opens (mounted preview)', async () => {
    localStorage.setItem(
      PRINTER_CONFIG_KEY,
      JSON.stringify({ paperSize: '80mm', connectionType: 'usb', copies: 1 })
    );
    await act(async () => {
      root.render(<KOTPrintPreview order={order} isOpen={false} onClose={() => {}} />);
    });
    // Outlet switches to a 58mm roll in Settings / another tab while mounted.
    localStorage.setItem(
      PRINTER_CONFIG_KEY,
      JSON.stringify({ paperSize: '58mm', connectionType: 'usb', copies: 1 })
    );
    await act(async () => {
      root.render(<KOTPrintPreview order={order} isOpen onClose={() => {}} />);
    });
    expect(container.textContent).toContain('Thermal KOT Slip Preview (58mm)');
  });

  it('double tap opens exactly one slip window', async () => {
    const open = vi.fn(() => fakeSlipWindow());
    window.open = open as unknown as typeof window.open;
    await act(async () => {
      root.render(<KOTPrintPreview order={order} isOpen onClose={() => {}} />);
    });
    const btn = buttonByText('Print KOT Now');
    // Two taps in the same frame, before any re-render can disable the button.
    await act(async () => {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('popup-blocked print releases the lock so retry works immediately', async () => {
    const open = vi.fn(() => null);
    window.open = open as unknown as typeof window.open;
    await act(async () => {
      root.render(<KOTPrintPreview order={order} isOpen onClose={() => {}} />);
    });
    const btn = buttonByText('Print KOT Now');
    await tap(btn);
    await tap(btn);
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe('ThermalPrinterSettings print guards', () => {
  it('states the real column counts from SLIP_COLUMNS (80mm = 48, not 42)', async () => {
    await act(async () => {
      root.render(<ThermalPrinterSettings />);
    });
    expect(container.textContent).toContain('48 columns');
    expect(container.textContent).not.toContain('42 columns');
    expect(container.textContent).toContain('32 cols');
  });

  it('double tap on Test Print opens exactly one slip window', async () => {
    const open = vi.fn(() => fakeSlipWindow());
    window.open = open as unknown as typeof window.open;
    await act(async () => {
      root.render(<ThermalPrinterSettings />);
    });
    const btn = buttonByText('Test Print KOT');
    await act(async () => {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(open).toHaveBeenCalledTimes(1);
  });
});
