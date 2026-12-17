import type { UnmatchedPetpoojaRow } from '@/services/partnerFunctionsApi';

/**
 * Read helpers for the Petpooja parked-event review queues.
 *
 * The server list helpers return `{ id, data }` rows whose `data` is an
 * arbitrary park document (item86ingSync.ts:5060-5134). Rows written by
 * different webhook handlers carry different field subsets, and legacy rows
 * may predate `receivedAt` entirely. Everything here therefore reads
 * DEFENSIVELY: an absent/oddly-typed field becomes `null` (rendered as
 * "Unknown"/"—"), never a fabricated value and never a crash.
 */

export type UnmatchedPetpoojaKind = 'order' | 'stock';
export type UnmatchedPetpoojaVerdict = 'open' | 'reviewed' | 'ignored';

export interface UnmatchedPetpoojaHistoryView {
  count: number;
  latestLabel: string | null;
}

export interface UnmatchedPetpoojaRowView {
  /** Stable React key: kind + park doc id (falls back to the row index). */
  key: string;
  kind: UnmatchedPetpoojaKind;
  /** Park document id — the review target; null when the server sent none. */
  id: string | null;
  /** Local partner order id, the only ref a staff member can open. */
  orderId: string | null;
  posOrderId: string | null;
  callbackOrderId: string | null;
  rawStatus: string | null;
  reason: string | null;
  restId: string | null;
  branchId: string | null;
  /** Stock parks only. */
  itemId: string | null;
  /** Stock parks only: the requested availability. */
  inStock: boolean | null;
  /** Signature trust verdict for order callbacks; null when not recorded. */
  trusted: boolean | null;
  /** Raw `status` field on the park doc (usually `needs_review`). */
  parkStatus: string | null;
  verdict: UnmatchedPetpoojaVerdict;
  receivedAtLabel: string;
  reviewedBy: string | null;
  reviewedAtLabel: string | null;
  reviewNote: string | null;
  historyCount: number;
  latestHistoryLabel: string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Park evidence for one row: nested `data` fields plus any flat fields on the
 * row itself (a deployment that flattens rows still reads correctly). The
 * row's own fields win — `id` must stay the park doc id.
 */
export function unmatchedPetpoojaEvidence(row: UnmatchedPetpoojaRow): Record<string, unknown> {
  const flat = asRecord(row);
  const nested = asRecord(flat.data);
  return { ...nested, ...flat };
}

function readText(source: Record<string, unknown>, key: string): string | null {
  const raw = source[key];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed || null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return null;
}

function readFlag(source: Record<string, unknown>, key: string): boolean | null {
  return typeof source[key] === 'boolean' ? (source[key] as boolean) : null;
}

/**
 * Epoch ms from every shape this field has taken: a number (ms), a Firestore
 * Timestamp (`seconds`/`nanoseconds` or `toMillis()`), a `Date`, a numeric
 * string, or a parseable date string. Anything else (including an unresolved
 * serverTimestamp sentinel) is null, rendered as "Unknown".
 */
export function unmatchedTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.toMillis === 'function') {
      const ms = Number((record.toMillis as () => unknown)());
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof record.seconds === 'number' && Number.isFinite(record.seconds)) {
      const nanos =
        typeof record.nanoseconds === 'number' && Number.isFinite(record.nanoseconds)
          ? Math.floor(record.nanoseconds / 1e6)
          : 0;
      return record.seconds * 1000 + nanos;
    }
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    if (/^\d{8,}$/.test(text)) return Number(text);
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** Local-time label for an evidence timestamp; "Unknown" when absent/legacy. */
export function unmatchedTimeLabel(value: unknown): string {
  const ms = unmatchedTimestampMs(value);
  if (ms === null) return 'Unknown';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * Bounded `history` summary (order parks only). Each event keeps `type`,
 * `rawStatus` and `receivedAtMs`; the latest event is the last entry. A
 * non-array (legacy/absent) history reads as zero events.
 */
export function unmatchedHistoryView(value: unknown): UnmatchedPetpoojaHistoryView {
  if (!Array.isArray(value) || value.length === 0) {
    return { count: 0, latestLabel: null };
  }
  const latest = asRecord(value[value.length - 1]);
  const type = readText(latest, 'type');
  const rawStatus = readText(latest, 'rawStatus');
  const canonicalStatus = readText(latest, 'canonicalStatus');
  const status = rawStatus ?? canonicalStatus;
  const label = type && status ? `${type} · ${status}` : type ?? status;
  return { count: value.length, latestLabel: label };
}

/**
 * Null unless the park doc actually carries a resolvable review timestamp —
 * an absent/legacy timestamp is not shown as "Unknown" evidence.
 */
function reviewedAtLabel(evidence: Record<string, unknown>): string | null {
  const value = evidence.reviewedAtMs !== undefined ? evidence.reviewedAtMs : evidence.reviewedAt;
  if (value === undefined) return null;
  const ms = unmatchedTimestampMs(value);
  return ms === null ? null : unmatchedTimeLabel(ms);
}

/**
 * Normalises one raw queue row for rendering and for the action gate.
 *
 * `verdict` is terminal only for an exact reviewed/ignored `status`; any other
 * stored status (`needs_review`, legacy text, missing) stays OPEN — mirroring
 * the server's `isOpenUnmatchedPark`.
 */
export function unmatchedPetpoojaRowView(
  row: UnmatchedPetpoojaRow,
  kind: UnmatchedPetpoojaKind,
  index: number,
): UnmatchedPetpoojaRowView {
  const evidence = unmatchedPetpoojaEvidence(row);
  const id = readText(evidence, 'id');
  const parkStatus = readText(evidence, 'status');
  const normalizedStatus = parkStatus?.toLowerCase() ?? '';
  const verdict: UnmatchedPetpoojaVerdict =
    normalizedStatus === 'reviewed' || normalizedStatus === 'ignored'
      ? (normalizedStatus as UnmatchedPetpoojaVerdict)
      : 'open';
  const history = unmatchedHistoryView(evidence.history);
  const receivedAt = evidence.receivedAtMs ?? evidence.receivedAt;
  return {
    key: id ? `${kind}:${id}` : `${kind}:row-${index}`,
    kind,
    id,
    orderId: readText(evidence, 'orderId'),
    // The park writer stores the same POS id under both names.
    posOrderId: readText(evidence, 'posOrderId') ?? readText(evidence, 'petpoojaOrderId'),
    callbackOrderId: readText(evidence, 'callbackOrderId'),
    rawStatus: readText(evidence, 'rawStatus'),
    reason: readText(evidence, 'reason'),
    restId: readText(evidence, 'restId'),
    branchId: readText(evidence, 'branchId'),
    itemId: readText(evidence, 'itemId'),
    inStock: readFlag(evidence, 'inStock'),
    trusted: readFlag(evidence, 'trusted'),
    parkStatus,
    verdict,
    receivedAtLabel: unmatchedTimeLabel(receivedAt),
    reviewedBy: readText(evidence, 'reviewedBy'),
    reviewedAtLabel: reviewedAtLabel(evidence),
    reviewNote: readText(evidence, 'reviewNote'),
    historyCount: history.count,
    latestHistoryLabel: history.latestLabel,
  };
}
