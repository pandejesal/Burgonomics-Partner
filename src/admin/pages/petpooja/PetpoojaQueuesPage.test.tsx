/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const gateway = vi.hoisted(() => ({ getQueues: vi.fn(), replayWebhook: vi.fn() }));

vi.mock('@/core/integrations/petpooja', () => ({
  petpoojaGateway: gateway,
  PETPOOJA_OUTBOX_QUEUE: 'petpooja-outbox',
}));
vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
// The review panel has its own suite; this one only checks the page wiring.
vi.mock('./PetpoojaUnmatchedPanel', () => ({
  PetpoojaUnmatchedPanel: () => (
    <div data-testid="unmatched-panel-stub">Unmatched events review queue stub</div>
  ),
}));

import { PetpoojaQueuesPage } from './PetpoojaQueuesPage';
import type { QueueOverview } from '@/core/integrations/petpooja/types';
import { toast } from 'sonner';

const emptyOverview: QueueOverview = {
  status: 'standby',
  activeJobsCount: 0,
  waitingJobsCount: 0,
  failedJobsCount: 0,
  delayedJobsCount: 0,
  completedJobsCount: 0,
  jobs: [],
};

const outboxOverview: QueueOverview = {
  status: 'active',
  activeJobsCount: 0,
  waitingJobsCount: 1,
  failedJobsCount: 0,
  delayedJobsCount: 0,
  completedJobsCount: 0,
  jobs: [
    {
      id: 'ob_1',
      name: 'pushOrder ord_1',
      queue: 'petpooja-outbox',
      state: 'waiting',
      attempts: 0,
      maxAttempts: 10,
      createdAt: '2026-12-16T10:00:00.000Z',
      processedAt: null,
      durationMs: null,
      payload: { orderId: 'ord_1' },
      errorMessage: null,
    },
  ],
};

const failedOverview: QueueOverview = {
  status: 'active',
  activeJobsCount: 0,
  waitingJobsCount: 0,
  failedJobsCount: 1,
  delayedJobsCount: 0,
  completedJobsCount: 0,
  jobs: [
    {
      id: 'ob_2',
      name: 'pushOrder ord_2',
      queue: 'petpooja-outbox',
      state: 'failed',
      attempts: 10,
      maxAttempts: 10,
      createdAt: '2026-12-16T09:00:00.000Z',
      processedAt: '2026-12-16T10:30:00.000Z',
      durationMs: null,
      payload: { orderId: 'ord_2' },
      errorMessage: 'proxy down — replay did not reach the POS',
    },
  ],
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
    vi.clearAllMocks();
    gateway.getQueues.mockReset();
    gateway.replayWebhook.mockReset();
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

  it('renders the real petpooja-outbox queue and its jobs, not invented queues', async () => {
    gateway.getQueues.mockResolvedValue(outboxOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    const text = container.textContent ?? '';
    expect(text).toContain('petpooja-outbox');
    expect(text).toContain('pushOrder ord_1');
    expect(text).toContain('ACTIVE');
    expect(text).not.toContain('petpooja-menu-sync');
    expect(text).not.toContain('petpooja-webhook-handler');
    expect(text).not.toContain('petpooja-stock-reconciler');
    // No backend exists for these; the controls must not be offered.
    const labels = Array.from(container.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
    expect(labels).not.toContain('Pause Queue');
    expect(labels).not.toContain('Drain Queue');
    expect(labels).not.toContain('Clean Completed');
  });

  it('renders the persisted last error and a bounded attempt count for a failed job', async () => {
    gateway.getQueues.mockResolvedValue(failedOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    // The failed job is on the 'failed' tab, not silently hidden under waiting.
    const failedTab = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').trim().toLowerCase().startsWith('failed'),
    );
    expect(failedTab).toBeDefined();
    await act(async () => { failedTab!.click(); });

    const text = container.textContent ?? '';
    expect(text).toContain('pushOrder ord_2');
    expect(text).toContain('Attempt: 10 of 10');
    expect(text).not.toMatch(/Attempt: 1[1-9] of 10/);
    expect(text).toContain('Fault Threshold Triggered');
    // Honest panel name + the persisted reason, never "No error recorded".
    expect(text).toContain('Last Attempt Error');
    expect(text).not.toContain('Diagnostics Stacktrace');
    expect(text).toContain('proxy down — replay did not reach the POS');
    expect(text).not.toContain('No failed attempt recorded');
  });

  it('a waiting job with no recorded failure says so without inventing a stacktrace', async () => {
    gateway.getQueues.mockResolvedValue(outboxOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    const text = container.textContent ?? '';
    expect(text).toContain('Last Attempt Error');
    expect(text).toContain('No failed attempt recorded for this job yet.');
    expect(text).not.toContain('Diagnostics Stacktrace');
  });

  it('Retry Pushes replays the real outbox and reports the acknowledged outcome', async () => {
    gateway.getQueues.mockResolvedValue(outboxOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    gateway.replayWebhook.mockResolvedValue({ acknowledged: true });
    // The replay's reload sees the drained outbox.
    gateway.getQueues.mockResolvedValueOnce(emptyOverview);
    await act(async () => {
      buttonByExactText(container, 'Retry Pushes').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(gateway.replayWebhook).toHaveBeenCalledWith('petpooja-outbox');
    const success = vi.mocked(toast.success).mock.calls.map((c) => String(c[0]));
    expect(success.some((m) => m.includes('Replayed 1 queued push') && m.includes('outbox is now empty'))).toBe(true);
    expect(container.textContent).toContain('Queue is idle');
  });

  it('Retry Pushes warns, never claims success, when the replay is not acknowledged', async () => {
    gateway.getQueues.mockResolvedValue(outboxOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    gateway.replayWebhook.mockResolvedValue({ acknowledged: false });
    await act(async () => {
      buttonByExactText(container, 'Retry Pushes').click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const warnings = vi.mocked(toast.warning).mock.calls.map((c) => String(c[0]));
    expect(warnings.some((m) => m.includes('did not acknowledge'))).toBe(true);
    const success = vi.mocked(toast.success).mock.calls.map((c) => String(c[0]));
    expect(success.some((m) => m.includes('outbox is now empty'))).toBe(false);
  });

  it('switches between the queue dashboard and the unmatched-events review panel', async () => {
    gateway.getQueues.mockResolvedValue(emptyOverview);
    await act(async () => { root?.render(<PetpoojaQueuesPage />); });

    const tab = (label: string): HTMLButtonElement => {
      const found = Array.from(container.querySelectorAll('button')).find(
        (b) => (b.textContent ?? '').trim() === label,
      );
      if (!found) throw new Error(`tab "${label}" not rendered`);
      return found as HTMLButtonElement;
    };

    expect(container.textContent).toContain('Queue Jobs');
    expect(tab('Queue dashboard').getAttribute('aria-pressed')).toBe('true');
    expect(tab('Unmatched events').getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      tab('Unmatched events').click();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Unmatched events review queue stub');
    expect(container.textContent).not.toContain('Queue Jobs');
    expect(tab('Unmatched events').getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      tab('Queue dashboard').click();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Queue Jobs');
    expect(container.textContent).not.toContain('Unmatched events review queue stub');
    expect(tab('Queue dashboard').getAttribute('aria-pressed')).toBe('true');
  });
});
