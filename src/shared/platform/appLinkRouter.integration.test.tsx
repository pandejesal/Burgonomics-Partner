/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

// Listener integration: a valid app link navigates the real router to the
// exact claimed path; invalid links navigate nowhere. Pre-fix there was no
// `App.addListener('appUrlOpen')` anywhere in src and no module delivering
// the route — a verified link opened the console at whatever route it was on.

const native = vi.fn(() => false);
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native() },
}));

import { DeepLinkRouter, handleAppLinkUrl, __resetAppLinkRoutingForTests } from './appLinkRouter';

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

function LocationProbe({ onChange }: { onChange: (path: string) => void }): React.ReactElement {
  const location = useLocation();
  React.useEffect(() => {
    onChange(location.pathname);
  }, [location, onChange]);
  return React.createElement('div', { 'data-testid': 'probe' });
}

function renderRouter(onChange: (path: string) => void): React.ReactElement {
  return (
    <MemoryRouter initialEntries={['/dashboard']}>
      <DeepLinkRouter />
      <Routes>
        <Route path="/dashboard" element={<div>dashboard</div>} />
        <Route path="/orders/:id" element={<div>order</div>} />
        <Route path="/tickets/:id" element={<div>ticket</div>} />
      </Routes>
      <LocationProbe onChange={onChange} />
    </MemoryRouter>
  );
}

describe('DeepLinkRouter integration', () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let seenPaths: string[] = [];

  beforeEach(() => {
    native.mockReturnValue(false);
    __resetAppLinkRoutingForTests();
    seenPaths = [];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(renderRouter((path) => seenPaths.push(path)));
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
    __resetAppLinkRoutingForTests();
  });

  it('navigates to the exact path on a valid warm link event', () => {
    act(() => {
      expect(handleAppLinkUrl('https://burgonomics.com/orders/ord_901/')).toBe('/orders/ord_901');
    });
    expect(seenPaths[seenPaths.length - 1]).toBe('/orders/ord_901');
  });

  it('navigates nowhere on invalid links', () => {
    const before = seenPaths.length;
    act(() => {
      expect(handleAppLinkUrl('https://evil.com/orders/ord_901')).toBeNull();
    });
    act(() => {
      expect(handleAppLinkUrl('http://burgonomics.com/tickets/t_1')).toBeNull();
    });
    act(() => {
      expect(handleAppLinkUrl('https://burgonomics.com/menu')).toBeNull();
    });
    expect(seenPaths.length).toBe(before);
    expect(seenPaths[seenPaths.length - 1]).toBe('/dashboard');
  });

  it('handles a cold-start launch URL exactly once (pending drained on mount)', () => {
    // Cold start: the launch link resolves BEFORE the router mounts (no
    // listener yet), so the pending path waits and the first mount consumes it.
    act(() => {
      root?.unmount();
    });
    expect(handleAppLinkUrl('https://partner.burgonomics.com/tickets/t_cold')).toBe(
      '/tickets/t_cold',
    );
    seenPaths = [];
    root = createRoot(container as HTMLDivElement);
    act(() => {
      root?.render(renderRouter((path) => seenPaths.push(path)));
    });
    expect(seenPaths[seenPaths.length - 1]).toBe('/tickets/t_cold');
    // A remount (StrictMode-style) must not navigate again — consumed once.
    const countAfterColdStart = seenPaths.length;
    act(() => {
      root?.unmount();
    });
    root = createRoot(container as HTMLDivElement);
    act(() => {
      root?.render(renderRouter((path) => seenPaths.push(path)));
    });
    expect(seenPaths[seenPaths.length - 1]).toBe('/dashboard');
    expect(seenPaths.length).toBeLessThanOrEqual(countAfterColdStart + 1);
  });
});
