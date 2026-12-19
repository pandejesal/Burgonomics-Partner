/**
 * Asia/Kolkata calendar-day helpers for date-only form inputs.
 *
 * Why this exists (W4-R3-F5): a coupon "valid until" date was turned into an
 * instant with `new Date('YYYY-MM-DDT23:59:59')`, which the JS engine reads in
 * the DEVICE timezone. On a device set to UTC that coupon expired 5h30m *early*
 * (18:29:59Z is already 23:59:59 IST); on a device set to IST it happened to be
 * right, so the bug only showed up for admins travelling or on a non-IST
 * machine. A coupon's end of day is a business-day fact and must not depend on
 * the browser's clock settings.
 *
 * IST is UTC+05:30 year-round (no DST), so the last instant of an IST calendar
 * day is a fixed UTC instant: `Date.UTC(y, m-1, d, 18, 29, 59, 999)`.
 */

/** IST's fixed offset from UTC. */
export const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

export interface IstDateParts {
  year: number;
  month: number;
  day: number;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse a `YYYY-MM-DD` calendar date into its parts.
 *
 * Rejects anything that is not exactly that shape and rejects roll-overs
 * (`2026-02-31` would otherwise silently become 3 March).
 */
export function parseIstDateOnly(value: string | null | undefined): IstDateParts | null {
  if (typeof value !== 'string') return null;
  const match = DATE_ONLY.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (![year, month, day].every((part) => Number.isFinite(part))) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject roll-overs: a real UTC date built from these parts must round-trip.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * The final millisecond of an IST calendar day as an absolute instant
 * (23:59:59.999 IST). `null` when the input is not a real `YYYY-MM-DD` date.
 */
export function endOfIstDayMs(value: string | null | undefined): number | null {
  const parts = parseIstDateOnly(value);
  if (!parts) return null;
  return Date.UTC(parts.year, parts.month - 1, parts.day, 18, 29, 59, 999);
}

const IST_DATE_FORMAT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const IST_SHORT_DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kolkata',
  month: 'short',
  day: 'numeric',
});

const IST_DATE_TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const IST_TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function toValidDate(
  instant: number | string | Date | null | undefined,
): Date | null {
  if (instant === null || instant === undefined || instant === '') return null;
  const date = instant instanceof Date ? instant : new Date(instant);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Format an absolute instant as an IST calendar date ("17 Dec 2026").
 *
 * W5-R3-F5: a stored end-of-IST-day instant (18:29:59.999Z) rendered with
 * `toLocaleDateString()` shows the NEXT day on a device east of IST, so the
 * calendar date must be formatted in `Asia/Kolkata` rather than the device
 * timezone. `null` when the value is not a finite instant.
 */
export function istDateLabel(
  instant: number | string | Date | null | undefined,
): string | null {
  const date = toValidDate(instant);
  if (!date) return null;
  return IST_DATE_FORMAT.format(date);
}

/**
 * Format an absolute instant as a short IST day ("Dec 17") — the chart/bucket
 * label shape. `null` when the value is not a finite instant.
 */
export function istShortDayLabel(
  instant: number | string | Date | null | undefined,
): string | null {
  const date = toValidDate(instant);
  if (!date) return null;
  return IST_SHORT_DAY_FORMAT.format(date);
}

/**
 * Format an absolute instant as an IST date-time ("31 Jan 2030, 23:59").
 *
 * A business timestamp rendered with `toLocaleString()` follows the DEVICE
 * timezone, so an admin abroad can see a different day than the IST business
 * record. Parts are assembled explicitly so the output does not depend on the
 * device timezone or on ICU locale ordering. `null` when the value is not a
 * finite instant.
 */
export function istDateTimeLabel(
  instant: number | string | Date | null | undefined,
): string | null {
  const date = toValidDate(instant);
  if (!date) return null;
  const parts = IST_DATE_TIME_FORMAT.formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')}, ${part('hour')}:${part('minute')}`;
}

/**
 * Format an absolute instant as IST time only ("23:59").
 *
 * Device-timezone `toLocaleTimeString()` shifts a business timestamp for any
 * viewer outside IST; time-of-day on this product's surfaces is Asia/Kolkata.
 * `null` when the value is not a finite instant.
 */
export function istTimeLabel(
  instant: number | string | Date | null | undefined,
): string | null {
  const date = toValidDate(instant);
  if (!date) return null;
  const parts = IST_TIME_FORMAT.formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('hour')}:${part('minute')}`;
}
