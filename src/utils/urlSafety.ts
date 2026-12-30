/**
 * URL safety gates: staff/operator-supplied links (campaign deep links, promo
 * images, courier tracking URLs) render in apps and push payloads. Unchecked
 * they become javascript:/data: navigation or phishing. Every check is
 * allowlist-based — unknown schemes/hosts are rejected, never sanitized.
 */

const APP_DEEP_LINK = /^burgonomics:\/\/(menu|offers|stores|orders|profile)([/?#][\w\-/?=&%#]*)?$/;
// Netlify is retired (ledger P-85): never treat its host as a campaign link.
const WEB_DEEP_LINK =
  /^https:\/\/(burgonomics\.com|partner\.burgonomics\.com)(\/[\w\-/?=&%#]*)?$/;

/** Marketing deep links: app scheme or owned https hosts only. */
export function isSafeDeepLink(url: string): boolean {
  const v = url.trim();
  return APP_DEEP_LINK.test(v) || WEB_DEEP_LINK.test(v);
}

/** Promo/campaign images: https only (no data:/javascript:/file:). */
export function isSafeImageUrl(url: string): boolean {
  const v = url.trim();
  return /^https:\/\/[^\s"'<>]+$/.test(v);
}

/**
 * Courier hosts whose tracking pages may be linked. Porter is the launch
 * carrier; Borzo and Shadowfax are the other live providers, and their
 * tracking links were silently dropped when only porter.in was allowed.
 */
const TRACKING_HOSTS: readonly string[] = [
  "porter.in",
  "borzo.in",
  "borzodelivery.com",
  "shadowfax.in",
];

/** Exact host or a subdomain of it — never a look-alike like notporter.in. */
function hostMatches(host: string, allowedHost: string): boolean {
  return host === allowedHost || host.endsWith(`.${allowedHost}`);
}

/**
 * Courier tracking links: https on an allowlisted courier host only.
 * `porterBaseHost` keeps the configured-base override for deployments that
 * front Porter on another host.
 */
export function isSafeTrackingUrl(url: string, porterBaseHost?: string): boolean {
  const v = url.trim();
  if (!/^https:\/\/[^\s"'<>]+$/.test(v)) return false;
  try {
    const parsed = new URL(v);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (TRACKING_HOSTS.some((allowed) => hostMatches(host, allowed))) return true;
    if (porterBaseHost && hostMatches(host, porterBaseHost.toLowerCase())) return true;
    return false;
  } catch {
    return false;
  }
}

/** tel: links: digits/spaces/dashes only, sane length. */
export function isSafeTelNumber(phone: string): boolean {
  return /^[+0-9][0-9\s-]{6,15}$/.test(phone.trim());
}

/**
 * wa.me target for a customer number, or null when there is no usable number.
 *
 * wa.me requires the full international number: a bare 10-digit Indian
 * subscriber number was opening WhatsApp for a stranger. Formatting is
 * stripped, a leading 0 or existing 91 is reconciled, and a bare 10-digit
 * number gets India's 91 prefix (this app only serves Indian outlets).
 */
export function toWhatsAppNumber(phone: string): string | null {
  if (!isSafeTelNumber(phone)) return null;
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  // Any longer number already carries a country code; keep it untouched.
  return digits.length > 10 ? digits : null;
}
