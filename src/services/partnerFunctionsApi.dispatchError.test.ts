import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './partnerFunctionsApi';
import { formatDispatchFailureMessage } from '@/features/delivery/utils/formatDispatchFailure';

describe('formatDispatchFailureMessage', () => {
  it('surfaces an actionable wallet-balance message for Borzo insufficient_balance', () => {
    const err = new ApiRequestError(
      502,
      {
        code: 'DISPATCH_FAILED',
        error: 'All delivery providers failed to accept this booking — retry, or assign an in-house rider.',
        attempts: [
          {
            provider: 'borzo',
            outcome: 'transient_failure',
            error: 'borzo HTTP 400 insufficient_balance (transient)',
          },
        ],
      },
      'Fallback error',
    );
    expect(formatDispatchFailureMessage(err, 'Fallback')).toBe(
      'Borzo wallet balance is insufficient — top up Borzo or assign an in-house rider.',
    );
  });

  it('appends sanitized provider details and redacts long token-like strings', () => {
    const err = new ApiRequestError(
      502,
      {
        code: 'DISPATCH_FAILED',
        error: 'All delivery providers failed.',
        attempts: [
          {
            provider: 'borzo',
            outcome: 'transient_failure',
            error: 'HTTP 401 bad token abcdefghijklmnopqrstuvwxyz1234567890',
          },
        ],
      },
      'Fallback',
    );
    const formatted = formatDispatchFailureMessage(err, 'Fallback');
    expect(formatted).toContain('borzo: HTTP 401 bad token [redacted]');
    expect(formatted).not.toContain('abcdefghijklmnopqrstuvwxyz1234567890');
  });

  it('falls back cleanly for generic Error and non-Error inputs', () => {
    expect(formatDispatchFailureMessage(new Error('Network down'), 'Fallback')).toBe('Network down');
    expect(formatDispatchFailureMessage(null, 'Fallback')).toBe('Fallback');
  });
});
