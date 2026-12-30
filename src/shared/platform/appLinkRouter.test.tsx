/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// App-link routing handles verified /orders/* and /tickets/* links on trusted
// Burgonomics https hosts. Netlify is retired (ledger P-85) and is NOT a
// trusted in-app host; these tests pin the routing contract.

const native = vi.fn(() => false);
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native() },
}));

import {
  APP_LINK_HOSTS,
  consumePendingAppLinkPath,
  getPendingAppLinkPath,
  handleAppLinkUrl,
  initAppLinkRouting,
  parseAppLinkToInAppPath,
  __resetAppLinkRoutingForTests,
  type AppLinkPluginLike,
} from './appLinkRouter';

beforeEach(() => {
  native.mockReturnValue(false);
  __resetAppLinkRoutingForTests();
});

describe('parseAppLinkToInAppPath — allowlist and path mapping', () => {
  it.each([...APP_LINK_HOSTS])('maps /orders/<id> on allowlisted host %s', (host) => {
    expect(parseAppLinkToInAppPath(`https://${host}/orders/ord_901`)).toBe('/orders/ord_901');
  });

  it.each([...APP_LINK_HOSTS])('maps /tickets/<id> on allowlisted host %s', (host) => {
    expect(parseAppLinkToInAppPath(`https://${host}/tickets/tkt_001`)).toBe('/tickets/tkt_001');
  });

  it('ignores a trailing slash, query string and fragment', () => {
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/ord_1/?ref=push#top')).toBe(
      '/orders/ord_1',
    );
    expect(parseAppLinkToInAppPath('https://partner.burgonomics.com/tickets/t_2/')).toBe(
      '/tickets/t_2',
    );
  });

  it('accepts uppercase hosts and surrounding whitespace', () => {
    expect(parseAppLinkToInAppPath('  https://Partner.Burgonomics.COM/orders/abc  ')).toBe(
      '/orders/abc',
    );
  });
});

describe('parseAppLinkToInAppPath — deny by default', () => {
  it('rejects unclaimed hosts, including lookalike suffix/prefix tricks', () => {
    expect(parseAppLinkToInAppPath('https://evil.com/orders/ord_1')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com.evil.com/orders/ord_1')).toBeNull();
    expect(parseAppLinkToInAppPath('https://evilburgonomics.com/orders/ord_1')).toBeNull();
    expect(parseAppLinkToInAppPath('https://sub.burgonomics.com/orders/ord_1')).toBeNull();
  });

  // Netlify is retired (ledger P-85): links to the dead host must never be
  // treated as trusted in-app navigation targets.
  it('rejects the retired Netlify host in APP_LINK_HOSTS, parsing and routing', () => {
    expect(APP_LINK_HOSTS.some((host) => host.includes('netlify.app'))).toBe(false);
    expect(parseAppLinkToInAppPath('https://burgonomics.netlify.app/orders/ord_1')).toBeNull();
    expect(handleAppLinkUrl('https://burgonomics.netlify.app/orders/ord_1')).toBeNull();
    expect(getPendingAppLinkPath()).toBeNull();
  });

  it('rejects non-https schemes', () => {
    expect(parseAppLinkToInAppPath('http://burgonomics.com/orders/ord_1')).toBeNull();
    expect(parseAppLinkToInAppPath('javascript://burgonomics.com/orders/ord_1')).toBeNull();
    expect(parseAppLinkToInAppPath('burgonomics://orders/ord_1')).toBeNull();
    expect(parseAppLinkToInAppPath('file:///orders/ord_1')).toBeNull();
  });

  it('rejects unclaimed paths — only /orders/<id> and /tickets/<id> navigate', () => {
    expect(parseAppLinkToInAppPath('https://burgonomics.com/menu')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/a/b')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/admin/orders/x')).toBeNull();
  });

  it('rejects encoded traversal and path-breaking ids', () => {
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/%2e%2e%2fadmin')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/a%2Fb')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/a b')).toBeNull();
    expect(parseAppLinkToInAppPath('https://burgonomics.com/tickets/a/b')).toBeNull();
  });

  it('rejects oversized ids (constructed paths stay bounded)', () => {
    const tooLong = `https://burgonomics.com/orders/${'a'.repeat(129)}`;
    expect(parseAppLinkToInAppPath(tooLong)).toBeNull();
    const maxOk = `https://burgonomics.com/orders/${'a'.repeat(128)}`;
    expect(parseAppLinkToInAppPath(maxOk)).toBe(`/orders/${'a'.repeat(128)}`);
  });

  it('rejects garbage and non-string input', () => {
    expect(parseAppLinkToInAppPath('')).toBeNull();
    expect(parseAppLinkToInAppPath('   ')).toBeNull();
    expect(parseAppLinkToInAppPath('not a url')).toBeNull();
    expect(parseAppLinkToInAppPath(null)).toBeNull();
    expect(parseAppLinkToInAppPath(undefined)).toBeNull();
    expect(parseAppLinkToInAppPath(42)).toBeNull();
    expect(parseAppLinkToInAppPath({ url: 'https://burgonomics.com/orders/x' })).toBeNull();
  });

  it('constructs the path from the validated id — raw URL text never flows through', () => {
    // Percent-encoded word chars decode to the same safe id; anything else dies.
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/%41%42%43')).toBe('/orders/ABC');
    expect(parseAppLinkToInAppPath('https://burgonomics.com/orders/%')).toBeNull();
  });
});

describe('handleAppLinkUrl — singleton store + event', () => {
  it('stores the pending path and notifies listeners on a valid link', () => {
    const seen: string[] = [];
    window.addEventListener('burg:app-link-navigate', (event) => {
      seen.push((event as CustomEvent<string>).detail);
    });
    expect(handleAppLinkUrl('https://partner.burgonomics.com/tickets/t_7?x=1')).toBe(
      '/tickets/t_7',
    );
    expect(getPendingAppLinkPath()).toBe('/tickets/t_7');
    expect(seen).toEqual(['/tickets/t_7']);
  });

  it('stores nothing and notifies nobody on an invalid link', () => {
    const listener = vi.fn();
    window.addEventListener('burg:app-link-navigate', listener);
    expect(handleAppLinkUrl('https://evil.com/orders/x')).toBeNull();
    expect(getPendingAppLinkPath()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('initAppLinkRouting — once-only listener + cold start', () => {
  function fakeApp(launchUrl?: string): AppLinkPluginLike & {
    listeners: Array<(event: { url: string }) => void>;
  } {
    const listeners: Array<(event: { url: string }) => void> = [];
    return {
      listeners,
      addListener: vi.fn(async (_event: 'appUrlOpen', listener: (event: { url: string }) => void) => {
        listeners.push(listener);
        return { remove: () => undefined };
      }),
      getLaunchUrl: vi.fn(async () => (launchUrl ? { url: launchUrl } : null)),
    };
  }

  it('registers appUrlOpen once and routes warm links through it', async () => {
    const app = fakeApp();
    await initAppLinkRouting({ app });
    await initAppLinkRouting({ app });
    expect(app.addListener).toHaveBeenCalledTimes(1);
    expect(app.addListener).toHaveBeenCalledWith('appUrlOpen', expect.any(Function));
    app.listeners[0]?.({ url: 'https://burgonomics.com/orders/ord_warm/' });
    expect(getPendingAppLinkPath()).toBe('/orders/ord_warm');
  });

  it('ignores invalid warm links at the listener', async () => {
    const app = fakeApp();
    await initAppLinkRouting({ app });
    app.listeners[0]?.({ url: 'https://evil.com/orders/x' });
    expect(getPendingAppLinkPath()).toBeNull();
  });

  it('handles the cold-start launch URL exactly once', async () => {
    const app = fakeApp('https://partner.burgonomics.com/tickets/t_cold?utm=1');
    await initAppLinkRouting({ app });
    expect(app.getLaunchUrl).toHaveBeenCalledTimes(1);
    expect(consumePendingAppLinkPath()).toBe('/tickets/t_cold');
    // Consumed once — a second drain (StrictMode remount) finds nothing.
    expect(consumePendingAppLinkPath()).toBeNull();
  });

  it('does nothing on web without an injected plugin', async () => {
    native.mockReturnValue(false);
    await initAppLinkRouting();
    expect(getPendingAppLinkPath()).toBeNull();
  });
});
