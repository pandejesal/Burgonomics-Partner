import { ApiRequestError } from '@/services/partnerFunctionsApi';

function sanitizeAttemptText(value: unknown, maxLen = 120): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{28,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Turns a failed `dispatchBook` / `dispatchRebook` error (including
 * `ApiRequestError.attempts`) into an honest, actionable staff message without
 * leaking raw tokens or stack traces.
 */
export function formatDispatchFailureMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiRequestError && Array.isArray(err.attempts) && err.attempts.length > 0) {
    const parsed = err.attempts
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
      .map((entry) => ({
        provider: sanitizeAttemptText(entry.provider, 32),
        error: sanitizeAttemptText(entry.error, 140),
        outcome: sanitizeAttemptText(entry.outcome, 40),
      }));
    const fundingHit = parsed.find((a) =>
      /\b(?:insufficient_balance|insufficient_funds)\b/i.test(a.error),
    );
    if (fundingHit) {
      const label = fundingHit.provider
        ? fundingHit.provider.charAt(0).toUpperCase() + fundingHit.provider.slice(1)
        : 'Courier';
      return `${label} wallet balance is insufficient — top up ${label} or assign an in-house rider.`;
    }
    const details = parsed
      .map((a) => {
        const who = a.provider || 'provider';
        return a.error ? `${who}: ${a.error}` : a.outcome ? `${who}: ${a.outcome}` : who;
      })
      .filter(Boolean);
    if (details.length > 0) {
      return `${err.message} (${details.join('; ')})`;
    }
  }
  return err instanceof Error && err.message ? err.message : fallback;
}
