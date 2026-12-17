import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/core/auth/AuthContext', () => ({
  useAuthContext: () => ({ signIn: vi.fn(), loading: false }),
}));

// Offline banner reads only this slice; keep the fixture online/quiet.
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { offlineNotice: string | null }) => unknown) =>
    selector({ offlineNotice: null }),
}));

import { LoginPage } from './LoginPage';

/**
 * The login lockup renders the mascot at 80px. It used to load the 977x1024
 * PNG (735KB); it now offers the generated 32/64/96/128 WebPs with a `sizes`
 * that matches the rendered box, and keeps the PNG as the plain `src` fallback
 * for browsers that cannot take the candidates.
 */
describe('LoginPage logo — responsive mascot', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <LoginPage />
    </MemoryRouter>
  );

  const logo = html.match(/<img[^>]*alt="Burgonomics mascot"[^>]*>/)?.[0] ?? '';

  it('keeps the PNG as the plain src fallback', () => {
    expect(logo).toContain('src="/burgonomics-logo.png"');
    expect(logo).toContain('alt="Burgonomics mascot"');
  });

  it('advertises the generated WebP densities with an 80px sizes', () => {
    expect(logo).toContain(
      'srcSet="/images/brand/burgonomics-logo-32.webp 32w, ' +
        '/images/brand/burgonomics-logo-64.webp 64w, ' +
        '/images/brand/burgonomics-logo-96.webp 96w, ' +
        '/images/brand/burgonomics-logo-128.webp 128w"'
    );
    expect(logo).toContain('sizes="80px"');
    expect(logo).toContain('decoding="async"');
    expect(logo).toContain('loading="eager"');
  });
});
