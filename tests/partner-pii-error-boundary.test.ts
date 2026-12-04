import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Privacy lane — componentDidCatch must emit one allowlisted diagnostic line.
 * The raw error and the React component stack can both carry document paths,
 * customer identifiers and source internals, so neither may reach the console.
 */

import { AppErrorBoundary } from '@/core/errors/AppErrorBoundary';

const SECRET = 'permission-denied users/abc';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PII — AppErrorBoundary diagnostic', () => {
  it('logs a shaped mutation.error entry instead of the error or component stack', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boundary = new AppErrorBoundary({ children: null });

    boundary.componentDidCatch(new Error(SECRET), {
      componentStack: `\n    at SecretPanel (${SECRET})`,
    });

    expect(errorSpy).toHaveBeenCalled();
    const lines = errorSpy.mock.calls.map((args) => args.map(String).join(' '));
    expect(lines.join('\n')).not.toContain('users/abc');
    expect(lines.join('\n')).not.toContain('componentStack');
    expect(lines).toHaveLength(1);

    // Exactly one JSON argument, with only allowlisted fields.
    expect(typeof errorSpy.mock.calls[0]?.[0]).toBe('string');
    const entry = JSON.parse(errorSpy.mock.calls[0][0] as string);
    expect(entry).toMatchObject({
      v: 1,
      level: 'error',
      event: 'mutation.error',
      type: 'Error',
    });
    expect(entry).not.toHaveProperty('message');
    expect(entry).not.toHaveProperty('stack');
  });
});
