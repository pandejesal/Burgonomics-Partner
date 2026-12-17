/**
 * The launch-broadcast path was REMOVED (audit fix 3): it fanned out to
 * `upcoming_<branchId>`, a topic the server rejects (unknown_topic) and no
 * customer device subscribes to, so every send failed — first over a
 * recorded announcement, later cleanly, but always pointlessly. This file
 * previously pinned the server-first ordering of that dead path; it now
 * pins its absence so it cannot silently return. BranchesPage carries the
 * honest "Launch push unavailable" state instead (see
 * BranchesPage.store-list-edge.test.tsx).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) =>
  readFileSync(join(process.cwd(), rel), 'utf8');

describe('launch broadcast dead topic — removed, stays removed', () => {
  it('useBranches defines no broadcast mutation and never writes branch_announcements', () => {
    const src = read('src/hooks/useBranches.ts');
    expect(src).not.toContain('broadcastToTopic');
    expect(src).not.toContain('upcoming_${');
    expect(src).not.toContain('branch_announcements');
    expect(src).not.toContain('broadcastLaunchAlert,');
  });

  it('partnerFunctionsApi exposes no broadcastToTopic fan-out', () => {
    const src = read('src/services/partnerFunctionsApi.ts');
    expect(src).not.toContain('broadcastToTopic');
  });

  it('the LaunchBroadcastModal component file is gone', () => {
    expect(() =>
      readFileSync(join(process.cwd(), 'src/components/stores/LaunchBroadcastModal.tsx'), 'utf8'),
    ).toThrow();
  });
});
