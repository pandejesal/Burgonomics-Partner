import React, { useState } from 'react';
import { AlertCircle, ImageOff, ShieldX } from 'lucide-react';
import { STORAGE_BUCKET } from '@/config/storageBucket';

/**
 * Customer photo evidence on a support ticket.
 *
 * `ticket.attachments` is CUSTOMER-SUPPLIED INPUT, including on legacy tickets
 * written before the server bound attachments to the caller's folder. A
 * host-only allowlist is not a boundary: firebasestorage.googleapis.com and
 * storage.googleapis.com are shared by every Firebase project, so a foreign
 * project's URL would make every staff member who opens the ticket fetch it
 * and leak their IP/Referer. A `javascript:` or `data:` URL is worse.
 *
 * Only the canonical getDownloadURL() shape is rendered:
 *   https://firebasestorage.googleapis.com/v0/b/<OUR BUCKET>/o/support-evidence%2F<uid>%2F...
 * with a bounded length, no traversal, and no other host. Everything else is
 * shown as an explicit "reference could not be verified" state — never a
 * broken image, never a silent hide, never a fetch to a foreign origin.
 */

/** The only host getDownloadURL() returns; the shared GCS host is not accepted. */
const EVIDENCE_HOST = 'firebasestorage.googleapis.com';
const EVIDENCE_ROOT = 'support-evidence';
/** support-evidence/<uid>/<ticketRef>/<file> — the same floor the server uses. */
const MIN_OBJECT_SEGMENTS = 4;
/** Firebase uids are opaque but never path separators. */
const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** Bound the string before parsing or putting it in an attribute. */
export const MAX_EVIDENCE_URL_LENGTH = 2048;

/** Max thumbnails shown; the client caps uploads at 3, this is a display guard. */
const MAX_THUMBS = 5;

/**
 * Returns the URL unchanged only when it is a canonical https download URL
 * into OUR configured bucket under support-evidence/<uid>/. Exported so the
 * rule is unit-testable on its own and reusable by the intake form.
 */
export function safeEvidenceUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_EVIDENCE_URL_LENGTH) return null;
  // new URL() parses javascript:/data: as schemes; the explicit test keeps the
  // intent obvious and refuses them before any further handling.
  if (/^(javascript|data)\s*:/i.test(trimmed)) return null;
  // Misconfigured Storage must not turn into "accept every bucket".
  if (!STORAGE_BUCKET) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname.toLowerCase() !== EVIDENCE_HOST) return null;

  const match = /^\/v0\/b\/([^/]+)\/o\/(.+)$/.exec(url.pathname);
  if (!match) return null;

  let bucket: string;
  let objectPath: string;
  try {
    bucket = decodeURIComponent(match[1]);
    objectPath = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (bucket !== STORAGE_BUCKET) return null;

  // getDownloadURL() percent-encodes the object path. Require that canonical
  // form so a raw '/', a double-encoded separator or a sibling bucket cannot
  // slip through a decoded-prefix check.
  const encodedObject = match[2];
  if (encodedObject.includes('/') || !/^support-evidence%2f/i.test(encodedObject)) return null;

  const segments = objectPath.split('/');
  if (segments.length < MIN_OBJECT_SEGMENTS) return null;
  if (segments[0] !== EVIDENCE_ROOT) return null;
  if (!UID_PATTERN.test(segments[1])) return null;
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  if (objectPath.includes('\\')) return null;

  return trimmed;
}

interface TicketEvidenceProps {
  /** Raw `ticket.attachments` — untrusted, filtered here. */
  attachments?: unknown;
  /** Used in alt text so screen readers can name the ticket. Defaults to the id-less form. */
  ticketLabel?: string;
  /**
   * URLs to render as already-failed. Exists so the fallback is reachable in
   * static-markup tests; production never passes it.
   */
  initialFailedUrls?: string[];
}

export function TicketEvidence({
  attachments,
  ticketLabel,
  initialFailedUrls,
}: TicketEvidenceProps) {
  const [failed, setFailed] = useState<Set<string>>(
    () => new Set(initialFailedUrls ?? []),
  );

  const rawList = Array.isArray(attachments) ? attachments : [];
  if (rawList.length === 0) return null;

  const verified: string[] = [];
  const refusedIndexes: number[] = [];
  rawList.forEach((raw, index) => {
    const url = safeEvidenceUrl(raw);
    if (url !== null) verified.push(url);
    else refusedIndexes.push(index);
  });

  // Deduplicate: the same photo twice is noise, not two pieces of evidence.
  const unique = Array.from(new Set(verified));
  const shown = unique.slice(0, MAX_THUMBS);
  const withheld = unique.length - shown.length;
  const label = ticketLabel ? ` for ticket ${ticketLabel}` : '';

  return (
    <div className="space-y-2" data-evidence-section>
      <div className="flex items-center gap-2">
        <AlertCircle className="w-4 h-4 text-accent-light" aria-hidden />
        <h3 className="text-xs font-bold text-zinc-300 uppercase tracking-wider">
          Customer photo evidence ({unique.length})
        </h3>
      </div>

      <ul className="flex flex-wrap gap-3">
        {shown.map((url, index) => {
          const isFailed = failed.has(url);
          const alt = `Customer evidence photo ${index + 1} of ${unique.length}${label}`;
          return (
            <li key={url}>
              {/*
                The anchor — not the img — carries the >=44px hit area so the
                tap target stays reachable on a phone even for small images.
                href is the validated URL only; no window.open anywhere.
              */}
              <a
                href={isFailed ? undefined : url}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                aria-label={isFailed ? alt : `${alt} (opens in a new tab)`}
                style={{
                  minWidth: '44px',
                  minHeight: '44px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                className="rounded-xl border border-border bg-bg overflow-hidden cursor-pointer"
                onClick={isFailed ? (event) => event.preventDefault() : undefined}
              >
                {isFailed ? (
                  <PhotoFallback index={index} alt={alt} />
                ) : (
                  <img
                    src={url}
                    alt={alt}
                    width={80}
                    height={80}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="w-20 h-20 object-cover"
                    onError={() =>
                      setFailed((prev) => {
                        const next = new Set(prev);
                        next.add(url);
                        return next;
                      })
                    }
                  />
                )}
              </a>
            </li>
          );
        })}

        {refusedIndexes.map((index) => (
          <li key={`unverified-${index}`} data-evidence-unverified>
            {/*
              Explicit state, never a silent drop: the raw reference is NOT
              echoed into the DOM (it may carry a download-token credential).
            */}
            <span
              role="img"
              aria-label={`Unverified attachment ${index + 1}${label}`}
              className="w-20 h-20 flex flex-col items-center justify-center gap-1 bg-rose-950/40 border border-rose-800/60 rounded-xl p-1 text-rose-300"
            >
              <ShieldX className="w-5 h-5" aria-hidden />
              <span className="text-[9px] font-bold leading-tight text-center">
                Attachment reference could not be verified
              </span>
            </span>
          </li>
        ))}
      </ul>

      {withheld > 0 && (
        <p className="text-[11px] text-zinc-500">
          {withheld} more photo{withheld === 1 ? '' : 's'} not shown.
        </p>
      )}
    </div>
  );
}

/** Visible replacement for a broken thumbnail — never a silent broken icon. */
function PhotoFallback({ index, alt }: { index: number; alt: string }) {
  return (
    <span
      data-evidence-fallback
      role="img"
      aria-label={alt}
      className="w-20 h-20 flex flex-col items-center justify-center gap-1 bg-surface-hover text-zinc-500"
    >
      <ImageOff className="w-5 h-5" aria-hidden />
      <span className="text-[9px] font-bold leading-tight text-center px-1">
        Image unavailable (#{index + 1})
      </span>
    </span>
  );
}

export default TicketEvidence;
