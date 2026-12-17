/**
 * RaiseTicketModal intake forwarding (audit fix 1): the order ID, customer
 * phone and attachment URL fields must reach onSubmit (and from there
 * useTickets → server), and the Initial Escalation Tier select must be part
 * of the submitted payload.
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

const EVIDENCE_URL =
  'https://firebasestorage.googleapis.com/v0/b/test-bucket.appspot.com/o/support-evidence%2Fuid123%2FtktRef%2Fphoto.jpg';

type SubmitData = Parameters<React.ComponentProps<typeof RaiseTicketModal>['onSubmit']>[0];

let host: HTMLDivElement;
let root: Root;
let onSubmit: ReturnType<typeof vi.fn<(data: SubmitData) => Promise<void>>>;

function setValue(el: Element, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

function fieldByPlaceholder(placeholderPart: string): Element {
  const el = [...host.querySelectorAll('input, textarea')].find((n) =>
    (n.getAttribute('placeholder') ?? '').includes(placeholderPart),
  );
  if (!el) throw new Error(`field not found: ${placeholderPart}`);
  return el;
}

beforeEach(async () => {
  onSubmit = vi.fn<(data: SubmitData) => Promise<void>>(async () => {});
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <RaiseTicketModal
        isOpen
        onClose={() => {}}
        onSubmit={onSubmit}
        defaultBranchId="b1"
        defaultBranchName="Outlet One"
      />,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe('RaiseTicketModal forwarding', () => {
  it('submits attachments, orderId, customerPhone and targetTier', async () => {
    await act(async () => {
      setValue(fieldByPlaceholder('Missing Fries'), 'Missing fries in bag');
      setValue(fieldByPlaceholder('Describe the incident'), 'Fries missing from sealed bag');
      setValue(fieldByPlaceholder('e.g. ord_901'), 'ord_77');
      setValue(fieldByPlaceholder('+91 98251'), '+91 98251 12345');
      setValue(fieldByPlaceholder('firebasestorage.googleapis.com'), EVIDENCE_URL);
      const tierSelect = [...host.querySelectorAll('select')].find((s) =>
        [...s.options].some((o) => o.value === 'developer_team'),
      );
      if (!tierSelect) throw new Error('tier select not found');
      setValue(tierSelect, 'developer_team');
    });

    const submit = [...host.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Dispatch Ticket'),
    );
    if (!submit) throw new Error('submit button not found');
    await act(async () => {
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'b1',
        targetTier: 'developer_team',
        attachments: [EVIDENCE_URL],
        orderId: 'ord_77',
        customerPhone: '+91 98251 12345',
      }),
    );
  });

  it('refuses an unverifiable attachment URL at intake instead of storing it', async () => {
    await act(async () => {
      setValue(fieldByPlaceholder('Missing Fries'), 'Missing fries in bag');
      setValue(fieldByPlaceholder('Describe the incident'), 'Fries missing');
      setValue(fieldByPlaceholder('firebasestorage.googleapis.com'), 'https://evil.example/x.jpg');
    });

    const submit = [...host.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Dispatch Ticket'),
    );
    if (!submit) throw new Error('submit button not found');
    await act(async () => {
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain('could not be verified');
  });
});
