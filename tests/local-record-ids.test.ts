import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketingCampaign } from '../src/admin/pages/marketingData';
import type { CustomerProfile } from '../src/admin/pages/customersData';

/**
 * W7-R3-F6 — local record ids were `PREFIX-${Date.now().slice(-3|4)}`.
 *
 * Two records created inside the same millisecond (or in two seconds whose last
 * digits repeat — every 10s for a 4-digit suffix, every second for a 3-digit
 * one) shared an id: React keys merged rows and `deleteX(id)` removed BOTH
 * records. Ids now come from `crypto.randomUUID()` with a base36-timestamp +
 * counter + random fallback.
 */

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import { createLocalRecordId } from '../src/admin/pages/localRecordId';
import { marketingStorage } from '../src/admin/pages/marketingData';

const campaignPayload = (name: string): Omit<
  MarketingCampaign,
  'id' | 'createdAt' | 'stats'
> => ({
  name,
  description: 'Local draft',
  objective: 'Sales Conversion',
  channels: ['Push'],
  status: 'Draft',
  audienceType: 'Entire Base',
  messageTitle: 'Winter sale',
  messageBody: 'Burgers are back',
  createdBy: 'Brand Owner',
});

describe('createLocalRecordId', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the readable prefix and never repeats an id in one millisecond', () => {
    const frozenNow = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const ids = new Set(Array.from({ length: 200 }, () => createLocalRecordId('CAM')));
    frozenNow.mockRestore();

    expect(ids.size).toBe(200);
    for (const id of ids) expect(id.startsWith('CAM-')).toBe(true);
  });

  it('does not fall back to a truncated clock suffix', () => {
    const frozenNow = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_123_456);
    const id = createLocalRecordId('AUD');
    frozenNow.mockRestore();
    // The old scheme produced a 3-4 digit suffix that repeats constantly.
    const suffix = id.slice('AUD-'.length);
    expect(suffix.length).toBeGreaterThan(8);
  });
});

describe('marketing records created a second apart', () => {
  it('get distinct ids and deleting one leaves the other', () => {
    const first = marketingStorage.createCampaign(campaignPayload('Winter Sale'));
    const second = marketingStorage.createCampaign(campaignPayload('Winter Sale 2'));

    expect(first.id).not.toBe(second.id);
    const ids = marketingStorage.getCampaigns().map((campaign) => campaign.id);
    expect(ids).toContain(first.id);
    expect(ids).toContain(second.id);

    marketingStorage.deleteCampaign(first.id);
    const afterDelete = marketingStorage.getCampaigns().map((campaign) => campaign.id);
    expect(afterDelete).not.toContain(first.id);
    expect(afterDelete).toContain(second.id);
  });

  it('offers, templates and automations also mint unique ids', () => {
    const offerPayload = (name: string) => ({
      name,
      description: 'Local draft',
      type: 'Percentage Discount' as const,
      discountValue: 10,
      minOrderValue: 0,
      status: 'Inactive' as const,
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
    });
    const offerA = marketingStorage.createOffer(offerPayload('Offer A'));
    const offerB = marketingStorage.createOffer(offerPayload('Offer B'));
    expect(offerA.id).not.toBe(offerB.id);

    const templateA = marketingStorage.createTemplate({
      name: 'Tpl A',
      category: 'Promotions',
      channels: ['Push'],
      title: 'T',
      body: 'B',
      variables: [],
    });
    const templateB = marketingStorage.createTemplate({
      name: 'Tpl B',
      category: 'Promotions',
      channels: ['Push'],
      title: 'T',
      body: 'B',
      variables: [],
    });
    expect(templateA.id).not.toBe(templateB.id);

    const automationA = marketingStorage.createAutomation({
      name: 'Flow A',
      triggerType: 'Registration',
      status: 'Inactive',
      description: '',
      nodes: [],
      edges: [],
    });
    const automationB = marketingStorage.createAutomation({
      name: 'Flow B',
      triggerType: 'Registration',
      status: 'Inactive',
      description: '',
      nodes: [],
      edges: [],
    });
    expect(automationA.id).not.toBe(automationB.id);
  });
});

describe('CRM audit / loyalty / notification ids', () => {
  const CUSTOMERS_KEY = 'burg_crm_customers';
  let backing: Map<string, string>;

  const seed = (): CustomerProfile => ({
    id: 'cust_id_probe',
    fullName: 'Id Probe',
    phone: '+919000000002',
    email: 'id.probe@burgonomics.test',
    avatar: '',
    city: 'Surat',
    preferredStore: '',
    ordersCount: 1,
    totalSpent: 240,
    loyaltyTier: 'Bronze',
    lastOrderDate: '2026-01-05',
    status: 'Active',
    joinedAt: '2026-01-01',
    gender: 'Prefer not to say',
    birthday: '',
    preferredLanguage: 'English',
    notes: '',
    addresses: [],
    loyalty: {
      currentPoints: 10,
      lifetimePoints: 10,
      pointsExpiring: 0,
      expiringDate: '',
      tierProgress: 0,
      history: [],
    },
    coupons: [],
    notifications: [],
    supportHistory: [],
    auditLogs: [],
  });

  beforeEach(() => {
    backing = new Map<string, string>([[CUSTOMERS_KEY, JSON.stringify([seed()])]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (backing.has(key) ? (backing.get(key) as string) : null),
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
    });
    vi.stubGlobal('window', {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('two notifications/audit rows in the same run have distinct ids', async () => {
    const { customerStorage } = await import('../src/admin/pages/customersData');
    customerStorage.broadcastCampaign('Push', 'Probe', 'body', ['cust_id_probe'], 'id-probe');

    const customer = customerStorage.getCustomerById('cust_id_probe');
    expect(customer?.notifications).toHaveLength(1);
    expect(customer?.auditLogs).toHaveLength(1);
    const notificationId = customer!.notifications[0].id;
    const auditId = customer!.auditLogs[0].id;

    // A second write must not reuse either id (the old 4-digit suffix did).
    customerStorage.broadcastCampaign('Push', 'Probe 2', 'body', ['cust_id_probe'], 'id-probe');
    const again = customerStorage.getCustomerById('cust_id_probe');
    const notificationIds = again!.notifications.map((row) => row.id);
    const auditIds = again!.auditLogs.map((row) => row.id);
    expect(new Set(notificationIds).size).toBe(2);
    expect(new Set(auditIds).size).toBe(2);
    expect(auditIds).toContain(auditId);
    expect(notificationIds).toContain(notificationId);
  });
});
