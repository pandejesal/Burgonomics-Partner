/**
 * User-scoped localStorage keys the Partner app writes on this device.
 *
 * Shared by `clearAppCaches` (sign-out, account switch, expiry) and
 * `sessionSafety` (stale-session teardown) so both purge and detect the same
 * data. Device-level preferences (theme, KDS mute) are intentionally NOT here.
 */
export const PETPOOJA_OUTBOX_STORAGE_KEY = "burgonomics.petpooja.outbox.v1";
export const POS_SYNC_PENDING_KEY_PREFIX = "burgonomics.partner.posSyncPending.";

export const USER_DATA_LOCALSTORAGE_KEYS = [
  // CRM (customersData.ts)
  'burg_crm_customers',
  'burg_crm_segments',

  // Marketing (marketingData.ts)
  'burg_mkt_campaigns',
  'burg_mkt_templates',
  'burg_mkt_offers',
  'burg_mkt_automations',
  'burg_mkt_history',
  'burg_mkt_push_logs',

  // KDS (KDSPage.tsx, useKDSRealtimeStream.ts)
  'kds-pending-bumps:v1',
  'kds-checklist:v1',
  'kds-audio-intro-seen:v1',

  // Printer settings (ThermalPrinterSettings.tsx)
  'burgonomics_printer_config',

  // Petpooja order-push outbox (httpGateway.ts) — customer PII in KOT payloads
  PETPOOJA_OUTBOX_STORAGE_KEY,

  // Admin theme (ThemeContext.tsx) — device preference, NOT cleared
  // KDS audio mute (kdsAudio.ts) — device preference, NOT cleared
] as const;

/**
 * Dynamic user-data key families, keyed per outlet/entity. Purged by iterating
 * localStorage keys because the suffix is learned at runtime:
 *   `burgonomics.partner.posSyncPending.<branchId>` (posSyncPending.ts)
 */
export const USER_DATA_LOCALSTORAGE_PREFIXES = [
  POS_SYNC_PENDING_KEY_PREFIX,
] as const;

/** Every key currently in `storage` that starts with one of `prefixes`. */
export function storageKeysWithPrefixes(
  storage: Pick<Storage, "length" | "key">,
  prefixes: readonly string[],
): string[] {
  const matched: string[] = [];
  if (prefixes.length === 0) return matched;
  try {
    for (let index = 0; index < storage.length; index += 1) {
      let key: string | null = null;
      try {
        key = storage.key(index);
      } catch {
        key = null;
      }
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) {
        matched.push(key);
      }
    }
  } catch {
    // Restricted storage: report no dynamic keys instead of throwing.
  }
  return matched;
}
