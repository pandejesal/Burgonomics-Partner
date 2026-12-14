/**
 * CustomerContactActions: only real numbers become Call/WhatsApp links, and
 * wa.me always carries a country code (a bare 10-digit Indian number used to
 * open WhatsApp for a stranger).
 *
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CustomerContactActions } from './CustomerContactActions';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

async function render(phone?: string | null) {
  await act(async () => root.render(<CustomerContactActions phone={phone} />));
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('CustomerContactActions', () => {
  it('renders nothing for a blank phone', async () => {
    await render('   ');
    expect(host.querySelectorAll('a')).toHaveLength(0);
    expect(host.textContent).toBe('');
  });

  it('renders nothing when no phone is supplied', async () => {
    await render(undefined);
    expect(host.querySelectorAll('a')).toHaveLength(0);
  });

  it('turns a bare 10-digit number into a 91-prefixed wa.me link', async () => {
    await render('9825055443');
    expect(host.querySelector('a[href="tel:9825055443"]')).not.toBeNull();
    expect(host.querySelector('a[href="https://wa.me/919825055443"]')).not.toBeNull();
  });

  it('normalizes a formatted +91 number for both links', async () => {
    await render('+91 98250 55443');
    expect(host.querySelector('a[href="tel:+91 98250 55443"]')).not.toBeNull();
    expect(host.querySelector('a[href="https://wa.me/919825055443"]')).not.toBeNull();
  });

  it('renders nothing for a number that cannot be dialled', async () => {
    await render('call me maybe');
    expect(host.querySelectorAll('a')).toHaveLength(0);
  });
});
