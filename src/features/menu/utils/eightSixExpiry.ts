/**
 * "Rest of day" 86 expiry, computed on the IST clock — never the device clock.
 *
 * The kitchen closes its day at 06:00 IST (an 86 placed at 02:00 expires at
 * 06:00 the same morning; anything later expires at 06:00 tomorrow). The old
 * code used `new Date(now)` + `setHours(6)`, which resolves 06:00 in whatever
 * timezone the tablet is set to: a till left on UTC (common on freshly imaged
 * Android hardware) stretched a "rest of day" 86 by 5.5 hours.
 *
 * IST has no DST, so a fixed +05:30 offset is exact.
 */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

/**
 * The next 06:00 IST strictly after `now`. An instant exactly on the boundary
 * rolls to the following day (the boundary itself is not "after now").
 */
export function nextIstSixAm(now: Date): Date {
  const ms = now.getTime();
  if (!Number.isFinite(ms)) return new Date(ms);
  // Day index of the IST calendar day containing `now`.
  const istDayIndex = Math.floor((ms + IST_OFFSET_MS) / MS_PER_DAY);
  // 06:00 IST on that IST day, expressed as an epoch instant.
  const boundary = istDayIndex * MS_PER_DAY - IST_OFFSET_MS + SIX_HOURS_MS;
  return new Date(boundary > ms ? boundary : boundary + MS_PER_DAY);
}
