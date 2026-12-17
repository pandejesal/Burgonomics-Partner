import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TopItems } from '../src/components/analytics/TopItems';
import type { TopItem } from '../src/hooks/useAnalytics';

/**
 * The analytics widget renders a 32px (w-8) thumbnail per SKU. It used to load
 * the menu's full JPEG for that square; the generator now emits 32/64/96px WebP
 * thumbnails in `public/images/menu/thumbs`. Pin the render to the files.
 */
const menuDir = path.resolve(import.meta.dirname, '../public/images/menu');

const item = (overrides: Partial<TopItem> = {}): TopItem => ({
  name: 'Hero Burger',
  category: 'Burgers',
  quantity: 42,
  revenue: 12558,
  ...overrides,
});

const srcSetOf = (html: string): string => html.match(/(?:srcset|srcSet)="([^"]+)"/i)?.[1] ?? '';

describe('TopItems — 32px thumbnails', () => {
  const photo = 'classic-burgers/hero-burger.jpg';
  const original = `/images/menu/${photo}`;

  it('serves 32/64/96 WebP candidates at sizes=32px for a local menu photo', () => {
    const html = renderToStaticMarkup(<TopItems items={[item({ image: original })]} />);

    expect(srcSetOf(html)).toBe(
      [
        '/images/menu/thumbs/classic-burgers-hero-burger-32.webp 32w',
        '/images/menu/thumbs/classic-burgers-hero-burger-64.webp 64w',
        '/images/menu/thumbs/classic-burgers-hero-burger-96.webp 96w',
      ].join(', '),
    );
    expect(html).toContain('sizes="32px"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    // The original stays as the src: candidates are the optimisation, not the
    // only way to render the row.
    expect(html).toContain(`src="${original}"`);
  });

  it('has a file on disk for every candidate, and the 32px one is tiny', () => {
    const html = renderToStaticMarkup(<TopItems items={[item({ image: original })]} />);
    const candidates = srcSetOf(html)
      .split(', ')
      .map((candidate) => candidate.split(' ')[0]);

    expect(candidates.length).toBe(3);
    const originalBytes = fs.statSync(path.join(menuDir, photo)).size;
    for (const url of candidates) {
      const file = path.join(menuDir, 'thumbs', path.basename(url));
      expect(fs.existsSync(file), file).toBe(true);
      expect(fs.statSync(file).size).toBeLessThan(originalBytes);
    }
    // 32px thumbnail: a few hundred bytes against a 100KB+ JPEG.
    expect(
      fs.statSync(path.join(menuDir, 'thumbs', 'classic-burgers-hero-burger-32.webp')).size,
    ).toBeLessThan(8 * 1024);
  });

  it('leaves an upstream/CDN photo (and a missing image) on its plain src', () => {
    const html = renderToStaticMarkup(
      <TopItems
        items={[
          item({ image: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/menu%2Fburger.jpg' }),
          item({ name: 'No Photo Item' }),
        ]}
      />,
    );

    expect(srcSetOf(html)).toBe('');
    expect(html).not.toContain('sizes=');
    // With no image at all the row still renders its number, name and revenue.
    expect(html).toContain('No Photo Item');
  });
});
