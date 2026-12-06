import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Partner authenticity contract (owner spec): role and category surfaces speak
 * in plain staff language. Emoji are not used as role icons, and the marketing
 * middot subtitle pattern ("A · B") is not used for interface copy.
 *
 * These are source guards rather than render assertions on purpose: the screens
 * need auth stores, Firestore and router context, while the contract is about
 * the copy that ships. A plain-text scan fails loudly on any reintroduction.
 */

const read = (path: string) => readFileSync(path, 'utf8');

/** Emoji that previously shipped as role/category interface glyphs. */
const RETIRED_INTERFACE_EMOJI = [
  '👑',
  '💻',
  '🎧',
  '🏢',
  '🏪',
  '👨‍🍳',
  '🎁',
  '🔄',
  '⏱',
  '🍔',
  '💳',
  '🐛',
  '💬',
  '📦',
  '🎫',
  '✅',
];

/** Files whose role, badge, filter or category labels carried those glyphs. */
const ROLE_LABEL_SURFACES = [
  'src/pages/SettingsPage.tsx',
  'src/pages/ChatPage.tsx',
  'src/pages/UsersPage.tsx',
  'src/pages/TicketDetailPage.tsx',
  'src/features/users/components/CreateStaffModal.tsx',
  'src/features/users/components/RolePermissionBadge.tsx',
  'src/features/tickets/components/TicketQueueTable.tsx',
  'src/features/tickets/components/TicketResolutionModal.tsx',
];

/**
 * Files whose subtitle was rewritten off the "A · B" pattern. None of them
 * carry a legitimate data separator, so a middot anywhere in the file is a
 * regression.
 */
const PLAIN_SUBTITLE_SURFACES = [
  'src/pages/ChatPage.tsx',
  'src/pages/LoginPage.tsx',
  'src/admin/pages/AdminAnalyticsPage.tsx',
  'src/admin/pages/AdminReconciliationPage.tsx',
  'src/admin/pages/system/SystemDashboardTab.tsx',
  'src/components/dashboard/RecentOrders.tsx',
];

describe('partner authenticity copy', () => {
  it('keeps emoji out of role, badge, filter and category labels', () => {
    for (const file of ROLE_LABEL_SURFACES) {
      const source = read(file);
      for (const glyph of RETIRED_INTERFACE_EMOJI) {
        expect(source, `${file} still renders ${glyph}`).not.toContain(glyph);
      }
    }
  });

  it('keeps role words intact after the glyph removal', () => {
    const settings = read('src/pages/SettingsPage.tsx');
    expect(settings).toContain("brand_owner: 'Brand Owner / Global Admin'");
    expect(settings).toContain("branch_staff: 'Kitchen Staff (KDS Operator)'");

    const badges = read('src/features/users/components/RolePermissionBadge.tsx');
    expect(badges).toContain('Brand Executive');
    expect(badges).toContain('Regional Manager');
    expect(badges).toContain('Branch Owner / GM');
    expect(badges).toContain('Kitchen Staff');
    expect(badges).toContain('Support Specialist');
    expect(badges).toContain('Lead Engineer');

    const tickets = read('src/pages/TicketDetailPage.tsx');
    expect(tickets).toContain("label: 'Escalate to Brand (Tier 2)'");
    expect(tickets).toContain("label: 'Escalate to Dev (Tier 3)'");
  });

  it('renders category and action glyphs as aria-hidden Lucide components', () => {
    const queue = read('src/features/tickets/components/TicketQueueTable.tsx');
    expect(queue).toContain('const CATEGORY_ICONS: Record<string, LucideIcon>');
    expect(queue).toContain('aria-hidden');

    const modal = read('src/features/tickets/components/TicketResolutionModal.tsx');
    expect(modal).toContain('icon: LucideIcon');
    expect(modal).toContain('aria-hidden');
  });

  it('does not use the middot slogan pattern in interface subtitles', () => {
    for (const file of PLAIN_SUBTITLE_SURFACES) {
      expect(read(file), `${file} reintroduced a middle-dot slogan`).not.toContain('·');
    }
  });

  it('keeps the rewritten subtitles in plain sentences', () => {
    const analytics = read('src/admin/pages/AdminAnalyticsPage.tsx');
    expect(analytics).toContain('Last ${rangeDays} days, net of refunds');
    expect(analytics).toContain('Units sold, last ${rangeDays} days');

    const chat = read('src/pages/ChatPage.tsx');
    expect(chat).toContain('Direct messages and branch rooms. Messages are stored in Firestore.');

    const system = read('src/admin/pages/system/SystemDashboardTab.tsx');
    expect(system).toContain('Probes run every 30 seconds. Per-service probes are pending.');

    const recent = read('src/components/dashboard/RecentOrders.tsx');
    expect(recent).toContain('View all live orders');
    expect(recent).not.toContain('View All Live Orders');
  });

  it('keeps the login screen in plain staff language', () => {
    const login = read('src/pages/LoginPage.tsx');
    expect(login).toContain('Orders, kitchen and delivery for your outlet.');
    expect(login).toContain('Staff sign in');
    expect(login).toContain('Staff access');
    expect(login).toContain('>Email<');
    expect(login).not.toContain('Enterprise Operations');
    expect(login).not.toContain('Operator Authentication');
    expect(login).not.toContain('Operator Email');
    expect(login).not.toContain('RBAC v2.4');
  });
});
