import { describe, it, expect, vi } from 'vitest';
import { canGoBackInApp, navigateBackOrReplace } from './backNavigation';

function fakeWindow(idx: unknown): Window {
  return {
    history: { state: idx === undefined ? null : { idx } },
  } as unknown as Window;
}

describe('backNavigation', () => {
  it('reads react-router idx, not history.length', () => {
    expect(canGoBackInApp(fakeWindow(0))).toBe(false);
    expect(canGoBackInApp(fakeWindow(2))).toBe(true);
    expect(canGoBackInApp(fakeWindow(undefined))).toBe(false);
    expect(canGoBackInApp(fakeWindow('1'))).toBe(false);
  });

  it('goes back when history has a previous entry', () => {
    const navigate = vi.fn();
    navigateBackOrReplace(navigate as never, '/orders', fakeWindow(1));
    expect(navigate).toHaveBeenCalledWith(-1);
  });

  it('replaces to the fallback on a cold-start entry', () => {
    const navigate = vi.fn();
    navigateBackOrReplace(navigate as never, '/orders', fakeWindow(0));
    expect(navigate).toHaveBeenCalledWith('/orders', { replace: true });
  });
});
