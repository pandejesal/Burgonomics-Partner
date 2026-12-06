import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('@/config/firebase', () => ({ db: {}, auth: {}, app: {} }));

import { demoSeedOrders } from '../src/hooks/useOrders';

describe('useOrders demo-seed honesty guard', () => {
  const seeds = demoSeedOrders();

  it('exposes each fabricated seed exactly once', () => {
    const ids = seeds.map((order) => order.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id === 'ord_901')).toHaveLength(1);
  });

  it('seeds carry honesty markers and no invented backend-state claims', () => {
    for (const order of seeds) {
      expect(order.customerName.startsWith('[DEMO]')).toBe(true);
      expect(order.paymentStatus).toBe('pending');
      expect(order.petpoojaSyncStatus).toBe('pending');
      expect(order.kotPrinted).toBe(false);
    }
  });

  it('every seed carries isDemoSeed so the KDS alarm path excludes fixtures', () => {
    for (const order of seeds) {
      expect(order.isDemoSeed).toBe(true);
    }
  });
});

describe('useOrders/useUsers/useMenu demo seeds cannot ship in a production bundle', () => {
  // Round-1 idiom (paymentsData.ts): fixture literals must live inside an
  // `import.meta.env.DEV ? ... : []` ternary so the minifier folds the whole
  // branch away from production builds. A bare `if (import.meta.env.DEV)`
  // around the CALLER is not enough — the exporting function body still ships.
  const seeds: Array<{ file: string; probes: string[] }> = [
    {
      file: '../src/hooks/useOrders.ts',
      probes: ['ord_901', 'isDemoSeed'],
    },
    { file: '../src/hooks/useUsers.ts', probes: ['user_aarav_brand'] },
    { file: '../src/hooks/useMenu.ts', probes: ['[DEMO] ${item.name}'] },
  ];

  for (const { file, probes } of seeds) {
    it(`${file} gates its fixture literals in a build-time DEV ternary`, () => {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      const gate = source.indexOf('import.meta.env.DEV');
      expect(gate, `${file} has no build-time DEV gate`).toBeGreaterThanOrEqual(0);
      const ternary = source.indexOf('?', gate);
      const fallback = source.indexOf(': []', ternary);
      expect(ternary, `${file} fixtures are not inside a DEV ternary`).toBeGreaterThan(gate);
      expect(fallback, `${file} DEV ternary has no empty production fallback`).toBeGreaterThan(ternary);
      for (const probe of probes) {
        const at = source.indexOf(probe);
        expect(at, `${file} no longer contains ${probe}`).toBeGreaterThanOrEqual(0);
        expect(at, `${probe} in ${file} is outside the DEV-gated branch`).toBeGreaterThan(ternary);
      }
    });
  }
});
