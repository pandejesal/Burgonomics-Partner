import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CustomerAvatar, customerInitials } from './CustomerAvatar';

/**
 * Fix 3 — no fake face, no customer id shipped to a third party.
 *
 * Defect: a missing avatar became `https://i.pravatar.cc/150?u=<firestoreId>`,
 * which sent the customer document id to an external host and rendered a stock
 * photo for a real person. A customer without a stored photo now renders local
 * initials; a non-https value (javascript:, data:, blank) never reaches an
 * <img src>.
 */

const render = (props: Partial<Parameters<typeof CustomerAvatar>[0]>) =>
  renderToStaticMarkup(<CustomerAvatar fullName="Loop Probe" {...props} />);

describe('customerInitials', () => {
  it('derives up to two uppercase initials', () => {
    expect(customerInitials('Loop Probe')).toBe('LP');
    expect(customerInitials('  asha   patel  ')).toBe('AP');
    expect(customerInitials('madonna')).toBe('M');
  });

  it('falls back to a neutral marker for a nameless record', () => {
    expect(customerInitials('')).toBe('?');
    expect(customerInitials('   ')).toBe('?');
  });
});

describe('CustomerAvatar', () => {
  it('renders initials, not a remote placeholder, when the customer has no photo', () => {
    const html = render({ avatarUrl: null });

    expect(html).not.toContain('<img');
    expect(html).not.toContain('pravatar');
    expect(html).toContain('>LP<');
  });

  it('treats an empty stored avatar as "no photo"', () => {
    const html = render({ avatarUrl: '' });
    expect(html).not.toContain('<img');
    expect(html).toContain('>LP<');
  });

  it('renders a stored https photo', () => {
    const html = render({ avatarUrl: 'https://cdn.burgonomics.test/avatar/lp.jpg' });
    expect(html).toContain('src="https://cdn.burgonomics.test/avatar/lp.jpg"');
    expect(html).toContain('alt="Loop Probe"');
  });

  it('never hands a non-https value to the browser', () => {
    for (const unsafe of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'http://insecure.test/a.png']) {
      const html = render({ avatarUrl: unsafe });
      expect(html).not.toContain('<img');
      expect(html).not.toContain(unsafe);
      expect(html).toContain('>LP<');
    }
  });
});
