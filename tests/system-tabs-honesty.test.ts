import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement, type ComponentType } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync, readdirSync } from 'node:fs';

import { SystemQueueTab } from '../src/admin/pages/system/SystemQueueTab';
import { SystemFeatureFlagsTab } from '../src/admin/pages/system/SystemFeatureFlagsTab';
import { SystemLogsTab } from '../src/admin/pages/system/SystemLogsTab';
import { SystemCacheTab } from '../src/admin/pages/system/SystemCacheTab';
import { SystemDatabaseTab } from '../src/admin/pages/system/SystemDatabaseTab';
import { SystemMetricsTab } from '../src/admin/pages/system/SystemMetricsTab';

/**
 * #30 / O6 — SystemLogsTab must not present fabricated (DEV-simulated) rows as
 * server events or expose a streaming control in production. The assertions
 * execute the components through ReactDOM server with `import.meta.env.DEV`
 * stubbed via `vi.stubEnv`, so only rendered output is treated as evidence.
 */
const renderTab = (Tab: ComponentType) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Tab)));

// `import.meta.env.DEV` is a boolean; the vitest `stubEnv` type only accepts a
// string, so pass the boolean through a cast (verified to land as boolean).
const setDev = (dev: boolean) => vi.stubEnv('DEV', dev as unknown as string);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('SystemLogsTab — fabrication is DEV-only (rendered)', () => {
  // The six fixture rows carry timestamps 10:04:12..16.
  const seededRows = (html: string) => (html.match(/\[10:04:1\d\]/g) ?? []).length;

  it('DEV=false: no seeded rows, no simulation notice, no streaming control', () => {
    setDev(false);
    const html = renderTab(SystemLogsTab);
    expect(seededRows(html)).toBe(0);
    expect(html).not.toContain('DEV simulation');
    expect(html).not.toContain('simulated log stream');
    // production is an empty local buffer, stated honestly
    expect(html).toContain('No log lines in the local buffer');
    expect(html).toContain('no server log stream is wired');
  });

  it('DEV=true: seeded rows render, labeled as a simulation', () => {
    setDev(true);
    const html = renderTab(SystemLogsTab);
    expect(seededRows(html)).toBe(6);
    expect(html).toContain(
      'DEV simulation — fabricated log lines and severity labels; not server events',
    );
  });

  it('the streaming control renders only in DEV and names the simulation', () => {
    setDev(true);
    const dev = renderTab(SystemLogsTab);
    expect(dev).toContain('aria-label="Pause the simulated log stream"');

    setDev(false);
    const prod = renderTab(SystemLogsTab);
    expect(prod).not.toContain('simulated log stream');
  });
});

describe('system diagnostic tabs — honesty copy is rendered, not merely commented', () => {
  it('SystemQueueTab renders the no-endpoint standby', () => {
    // The tab links to the measured Petpooja outbox, so it needs a Router.
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(SystemQueueTab)),
    );
    expect(html).toContain('No Queue Telemetry');
    expect(html).toMatch(/no server-side queue executor/i);
    // W6-R3-F9: no product name in the heading, and no product claim at all.
    expect(html).toContain('QUEUE EXECUTOR — NOT DEPLOYED');
    expect(html).not.toMatch(/bullmq/i);
    expect(html).not.toContain('EXECUTOR REGISTRY');
  });

  it('SystemFeatureFlagsTab renders the no-flag-service standby', () => {
    const html = renderTab(SystemFeatureFlagsTab);
    expect(html).toContain('No Flag Service Wired');
    expect(html).toMatch(/no flag service/i);
  });

  it('SystemLogsTab never claims a live server stream or a false audit result', () => {
    setDev(true);
    const dev = renderTab(SystemLogsTab);
    setDev(false);
    const prod = renderTab(SystemLogsTab);

    for (const html of [dev, prod]) {
      expect(html).not.toMatch(/Real-time stdout stream/);
      expect(html).not.toMatch(/DATADOG/i);
      expect(html).not.toContain('No audit records found');
      expect(html).toContain('no server log stream is wired');
      // W9-R3-F2: the audit ledger is real — the panel points at it instead of
      // denying an endpoint exists.
      expect(html).toContain('admin_audit_logs');
      expect(html).toContain('Administrative Audit Ledger');
      expect(html).toContain('href="/admin/system/audit"');
      expect(html).not.toMatch(/no audit endpoint/i);
      expect(html).not.toContain('Audit records are not available');
    }
  });
});

describe('cache / database tabs offer no controls over an unwired source (W1-R3-F8)', () => {
  it('SystemCacheTab renders a standby, not a key search or value inspector', () => {
    const html = renderTab(SystemCacheTab);
    expect(html).toContain('Cache telemetry — not wired');
    expect(html).toMatch(/no source to read/i);
    // No live-looking controls over an array nothing fills.
    expect(html).not.toContain('<input');
    expect(html).not.toContain('KEYS *');
    expect(html).not.toContain('Key Inspector');
    expect(html).not.toContain('memory dump');
    expect(html).not.toMatch(/TTL:/);
  });

  it('SystemDatabaseTab keeps Firestore wording and hides the table inspector', () => {
    const html = renderTab(SystemDatabaseTab);
    expect(html).toContain('FIRESTORE COLLECTION METADATA');
    expect(html).toContain('Collection Manifest');
    // SQL vocabulary must not describe a Firestore backend.
    expect(html).not.toMatch(/SQL/i);
    expect(html).not.toContain('Foreign Key');
    expect(html).not.toContain('Table Identifier');
    expect(html).not.toContain('Table Metadata');
    // The inspector is stated unavailable, with no selectable rows/controls.
    expect(html).toMatch(/Collection Inspector/);
    expect(html).toMatch(/Unavailable/i);
    expect(html).not.toContain('<table');
    expect(html).not.toContain('<input');
  });
});

describe('W6-R3-F13: dashboard telemetry names the backend that exists', () => {
  it('has no PostgreSQL or Redis strings anywhere under src/admin/dashboard', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (entry.name.includes('.test.')) continue;
        const source = readFileSync(full, 'utf8');
        if (/postgres|redis/i.test(source)) offenders.push(full);
      }
    };
    walk('src/admin/dashboard');
    expect(offenders).toEqual([]);
  });

  it('SystemHealth labels the datastore as Firestore and the cache as not deployed', () => {
    const source = readFileSync(
      'src/admin/dashboard/components/widgets/SystemHealth.tsx',
      'utf8',
    );
    expect(source).toContain('Firestore Datastore');
    expect(source).toContain('Cache Layer');
    expect(source).toContain('No cache service is deployed');
    expect(source).toContain('● Not deployed');
  });
});

/**
 * W7-R3-F1 — the metrics tab used to render six chart frames and three profiler
 * panels captioned with a metrics collector, a SQL query-statistics view, a
 * cache hit ratio, host CPU counters and a "monitoring pipeline". None of those
 * sources exists. The screen must measure the two things it can (API liveness,
 * the KOT outbox) and say plainly that everything else is unmeasured.
 */
describe('W7-R3-F1: system metrics measure or say they cannot', () => {
  const stripComments = (source: string): string =>
    source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  it('renders a measured API panel, not empty "wire up scraping" chart frames', () => {
    const html = renderTab(SystemMetricsTab);
    expect(html).toContain('API Liveness');
    expect(html).toContain('Not measured yet');
    // The old fabricated frames and their promises are gone.
    expect(html).not.toContain('No live telemetry yet');
    expect(html).not.toMatch(/wire .*scraping/i);
    expect(html).not.toContain('Slowest REST APIs');
    expect(html).not.toContain('Largest Payload Sizes');
    expect(html).not.toMatch(/monitoring pipeline/i);
    // Nothing on the panel is presented as a measured number before a probe.
    expect(html).not.toMatch(/\d+(\.\d+)?%/);
  });

  it('names no undeployed datastore, cache or collector anywhere in the system tabs', () => {
    const offenders: string[] = [];
    const banned = /postgres|redis|prometheus|pg_stat|node_cpu/i;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (entry.name.includes('.test.')) continue;
        const copy = stripComments(readFileSync(full, 'utf8'));
        if (banned.test(copy)) offenders.push(full);
      }
    };
    walk('src/admin/pages/system');
    expect(offenders).toEqual([]);
  });

  it('states the infrastructure panel is unmeasured instead of drawing empty charts', () => {
    const source = stripComments(
      readFileSync('src/admin/pages/system/SystemMetricsTab.tsx', 'utf8'),
    );
    expect(source).toContain('Not measured — no source');
    expect(source).toContain('Firestore is the only datastore');
    expect(source).toContain('No cache service is deployed');
    expect(source).toMatch(/No server-side queue\s+executor/);
  });
});
