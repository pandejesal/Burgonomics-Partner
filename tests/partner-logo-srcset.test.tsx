import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Logo } from '../src/components/ui/Logo';

/**
 * The wordmark source is a 977x1024 735KB PNG rendered at 30-32px. These
 * assertions pin the two halves of the fix to each other: the component must
 * publish the brand WebP candidates, and the candidates must exist (a stale
 * generator run would otherwise be invisible until the header 404'd).
 */
const brandDir = path.resolve(import.meta.dirname, '../public/images/brand');
const logoPng = path.resolve(import.meta.dirname, '../public/burgonomics-logo.png');

function srcSetOf(html: string): string {
  const match = html.match(/(?:srcset|srcSet)="([^"]+)"/i);
  return match?.[1] ?? '';
}

describe('Partner logo — responsive wordmark', () => {
  it('offers 32/64/96/128 WebP candidates at the rendered size', () => {
    const html = renderToStaticMarkup(<Logo size={32} showText />);
    expect(srcSetOf(html)).toBe(
      [
        '/images/brand/burgonomics-logo-32.webp 32w',
        '/images/brand/burgonomics-logo-64.webp 64w',
        '/images/brand/burgonomics-logo-96.webp 96w',
        '/images/brand/burgonomics-logo-128.webp 128w',
      ].join(', '),
    );
    expect(html).toContain('sizes="32px"');
    expect(html).toContain('decoding="async"');
  });

  it('keeps the plain PNG as the fallback src', () => {
    const html = renderToStaticMarkup(<Logo />);
    expect(html).toContain('src="/burgonomics-logo.png"');
  });

  it('has a file on disk for every candidate, each far smaller than the PNG', () => {
    const html = renderToStaticMarkup(<Logo size={32} />);
    const candidates = srcSetOf(html)
      .split(', ')
      .map((candidate) => candidate.split(' ')[0]);

    expect(candidates.length).toBe(4);
    const pngBytes = fs.statSync(logoPng).size;
    for (const url of candidates) {
      const file = path.join(brandDir, path.basename(url));
      expect(fs.existsSync(file), file).toBe(true);
      expect(fs.statSync(file).size).toBeLessThan(pngBytes / 10);
    }
  });
});
