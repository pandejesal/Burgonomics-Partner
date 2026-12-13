// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const toastSpy = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastSpy }));

import { PetpoojaKotResolver } from '../src/features/orders/components/PetpoojaKotResolver';
import type { ResolvePetpoojaKotResult } from '../src/services/partnerFunctionsApi';

let root: Root | null = null;
let container: HTMLDivElement;

function render(orderId: string, onResolve: (p: { orderId: string; resolution: 'printed' | 'retry' }) => Promise<ResolvePetpoojaKotResult>, onResolved = vi.fn()) {
  const el = <PetpoojaKotResolver orderId={orderId} role="branch_staff" onResolve={onResolve} onResolved={onResolved} />;
  act(() => { root?.render(el); });
  return onResolved;
}
function printedButton(): HTMLButtonElement {
  return [...container.querySelectorAll('button')].find((b) => /printed|Recording/.test(b.textContent ?? '')) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

describe('PetpoojaKotResolver ack edge cases', () => {
  it('does not claim "marked printed" on a reused/mismatched ack', async () => {
    const onResolve = vi.fn(async (): Promise<ResolvePetpoojaKotResult> => ({ resolved: 'retry', orderId: 'ord_1', reused: true }));
    const onResolved = render('ord_1', onResolve);
    await act(async () => { printedButton().click(); });
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(toastSpy.success).not.toHaveBeenCalled();
    expect(toastSpy.info).toHaveBeenCalledWith(expect.stringContaining('Already settled'), expect.objectContaining({ description: expect.stringContaining('"retry"') }));
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale completion after orderId changes (no toast/refresh for the old order)', async () => {
    let settle!: (r: ResolvePetpoojaKotResult) => void;
    const onResolve = vi.fn(() => new Promise<ResolvePetpoojaKotResult>((res) => { settle = res; }));
    const onResolved = render('ord_old', onResolve);
    act(() => { printedButton().click(); });
    expect(printedButton().disabled).toBe(true);

    render('ord_new', vi.fn(async (): Promise<ResolvePetpoojaKotResult> => ({ resolved: 'printed', orderId: 'ord_new' })), onResolved);
    // New order is not stuck behind the old flight.
    expect(printedButton().disabled).toBe(false);

    await act(async () => { settle({ resolved: 'printed', orderId: 'ord_old' }); });
    expect(toastSpy.success).not.toHaveBeenCalled();
    expect(toastSpy.info).not.toHaveBeenCalled();
    expect(onResolved).not.toHaveBeenCalled();
    expect(printedButton().disabled).toBe(false);
  });

  it('still reports a genuine printed ack as success', async () => {
    const onResolve = vi.fn(async (): Promise<ResolvePetpoojaKotResult> => ({ resolved: 'printed', orderId: 'ord_1' }));
    render('ord_1', onResolve);
    await act(async () => { printedButton().click(); });
    expect(toastSpy.success).toHaveBeenCalledWith(expect.stringContaining('Marked printed'), expect.anything());
  });
});
