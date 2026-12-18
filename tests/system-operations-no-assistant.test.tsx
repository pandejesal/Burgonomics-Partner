import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { SystemOperationsLayout } from '../src/admin/layouts/SystemOperationsLayout';

it('does not offer a diagnostics assistant without a backend', () => {
  const html = renderToStaticMarkup(<MemoryRouter><SystemOperationsLayout /></MemoryRouter>);
  expect(html).not.toContain('Ask about queues');
  expect(html).not.toContain('MISSION CONTROL DIAGNOSTICS');
});

/**
 * W7-R3-F7 — residual fabricated chrome in the HUD/nav:
 *
 *  • the nav tab read "Redis Explorer", naming a cache console for a backend
 *    that runs no cache service (the tab itself says so);
 *  • a "SYNC IN 10s" countdown counted down a timer that fired no request.
 */
it('names no cache console for an undeployed cache, and shows no fake sync countdown', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <SystemOperationsLayout />
    </MemoryRouter>,
  );
  expect(html).not.toContain('Redis Explorer');
  expect(html).not.toMatch(/sync in\s*\d+\s*s/i);
  expect(html).toContain('Cache Telemetry');
});

/**
 * W7-R3-F7 — residual fabricated chrome, source-level: the automation canvas
 * described a "background redis worker queue" (no runtime exists) and the
 * dashboard alerts carried a dead job-queue branch fed by a stub that always
 * returns [].
 */
it('carries no cache-worker or job-queue product copy in the automation page or dashboard alerts', () => {
  const read = (path: string) => readFileSync(path, 'utf8');
  for (const file of [
    'src/admin/pages/AdminAutomationPage.tsx',
    'src/admin/dashboard/components/widgets/GlobalAlerts.tsx',
  ]) {
    const source = read(file);
    expect(source, `${file} still names a cache`).not.toMatch(/redis/i);
    expect(source, `${file} still names a job queue product`).not.toMatch(/bullmq/i);
  }
  expect(read('src/admin/pages/AdminAutomationPage.tsx')).toMatch(
    /no automation runtime is\s+deployed/,
  );
});
