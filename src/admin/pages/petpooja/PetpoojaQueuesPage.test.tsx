/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const gateway = vi.hoisted(() => ({ getQueues: vi.fn() }));

vi.mock('@/core/integrations/petpooja', () => ({ petpoojaGateway: gateway }));
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }));

import { PetpoojaQueuesPage } from './PetpoojaQueuesPage';
import type { QueueOverview } from '@/core/integrations/petpooja/types';

const emptyOverview: QueueOverview = {
  status: 'standby',
  activeJobsCount: 0,
  waitingJobsCount: 0,
  failedJobsCount: 0,
  delayedJobsCount: 0,
  completedJobsCount: 0,
  jobs: [],
};

function buttonByExactText(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === label,
  );
  if (!btn) throw new Error(`button "${label}" not rendered`);
  return btn as HTMLButtonElement;
}

describe('PetpoojaQueuesPage getQueues failure state', () => {
  let root: Root | null = null;
  let container: HTMLDivElement;

  beforeEach(async () => {
    gateway.getQueues.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => { root?.unmount(); });
    container.remove();
    root = null;
  });

  it('rejection shows unavailable + Retry (never "Queue is idle"); retry success shows idle', async () => {
    gateway.getQueues.mockRejectedValueOnce(new Error('gateway down'));
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    expect(gateway.getQueues).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Queue status unavailable');
    expect(container.textContent).toContain('gateway down');
    expect(container.textContent).not.toContain('Queue is idle');

    gateway.getQueues.mockResolvedValueOnce(emptyOverview);
    await act(async () => { buttonByExactText(container, 'Retry').click(); });

    expect(gateway.getQueues).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Queue is idle');
    expect(container.textContent).not.toContain('Queue status unavailable');
  });

  it('control: successful empty response still shows the truthful idle claim, no Retry', async () => {
    gateway.getQueues.mockResolvedValue(emptyOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    expect(container.textContent).toContain('Queue is idle');
    expect(container.textContent).not.toContain('Queue status unavailable');
    expect(
      Array.from(container.querySelectorAll('button')).some((b) => (b.textContent ?? '').trim() === 'Retry'),
    ).toBe(false);
  });
});
