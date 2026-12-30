/**
 * RaiseTicketModal scenario presets must be honest category templates — they
 * must never insert fabricated customer names, payment ids, order numbers or
 * specific rupee refund amounts into a live ticket body, even outside DEV.
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/storageBucket', () => ({ STORAGE_BUCKET: 'test-bucket.appspot.com' }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { RaiseTicketModal } from './RaiseTicketModal';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const FORBIDDEN_FAKE_FACTS = [
  /pay_Rzp\d+/i,
  /#ord_901/,
  /Customer Aarav/,
  /₹99\b/,
  /₹552\b/,
  /₹150\b/,
  /Peri-Peri Fries/,
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubEnv('DEV', false);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
});

function fieldValues(): string[] {
  return [...host.querySelectorAll('input, textarea')].map(
    (el) => (el as HTMLInputElement | HTMLTextAreaElement).value,
  );
}

function expectNoFabricatedFacts() {
  const surfaces = [host.textContent ?? '', host.innerHTML, ...fieldValues()];
  for (const surface of surfaces) {
    for (const pattern of FORBIDDEN_FAKE_FACTS) {
      expect(surface).not.toMatch(pattern);
    }
  }
}

describe('RaiseTicketModal presets in production (DEV=false)', () => {
  it('renders zero fabricated payment refs, order ids or customer names on open', async () => {
    await act(async () => {
      root.render(
        <RaiseTicketModal
          isOpen
          onClose={() => {}}
          onSubmit={async () => {}}
          defaultBranchId="b1"
          defaultBranchName="Outlet One"
        />,
      );
    });
    expectNoFabricatedFacts();
  });

  it('clicking each preset fills honest template scaffolding without fabricated facts', async () => {
    await act(async () => {
      root.render(
        <RaiseTicketModal
          isOpen
          onClose={() => {}}
          onSubmit={async () => {}}
          defaultBranchId="b1"
          defaultBranchName="Outlet One"
        />,
      );
    });

    const presetLabels = [
      'Missing Item in Delivery Bag',
      'UPI Paid but Order Pending (API Timeout)',
      'Thermal Printer 2 Driver Jammed',
      'Delivery SLA Delay > 45 Mins',
    ];

    for (const label of presetLabels) {
      const button = [...host.querySelectorAll('button')].find((b) =>
        (b.textContent ?? '').includes(label),
      );
      expect(button, `preset button ${label}`).toBeTruthy();
      await act(async () => {
        button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

      const titleInput = host.querySelector<HTMLInputElement>('input[type="text"][required]');
      const textarea = host.querySelector('textarea');
      expect(titleInput?.value.trim().length).toBeGreaterThan(0);
      expect(textarea?.value.trim().length).toBeGreaterThan(0);
      // Templates ask staff to supply real facts via bracketed placeholders.
      expect(textarea?.value).toContain('[');
      expect(textarea?.value).toMatch(/order ID|order/i);
      expectNoFabricatedFacts();
    }
  });

  it('payment template prompts for a payment reference instead of supplying a fake pay_Rzp id', async () => {
    await act(async () => {
      root.render(
        <RaiseTicketModal
          isOpen
          onClose={() => {}}
          onSubmit={async () => {}}
          defaultBranchId="b1"
        />,
      );
    });
    const button = [...host.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('UPI Paid but Order Pending'),
    )!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const textarea = host.querySelector('textarea')!;
    expect(textarea.value).toContain('Payment reference (if known): [enter payment reference]');
    expect(textarea.value).not.toMatch(/pay_Rzp/i);
    expectNoFabricatedFacts();
  });
});
