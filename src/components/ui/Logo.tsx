import { FC } from 'react';

interface LogoProps {
  size?: number;
  className?: string;
  showText?: boolean;
}

/**
 * Wordmark densities emitted by `scripts/compress-menu-images.mjs` (target
 * `partner-logo`) into `/images/brand/`. The source PNG is 977x1024 and 735KB;
 * it renders at 30-32px here, so the plain PNG is kept only as the fallback.
 */
const LOGO_SRC = '/burgonomics-logo.png';
const LOGO_WIDTHS = [32, 64, 96, 128] as const;
const LOGO_SRCSET = LOGO_WIDTHS.map(
  (width) => `/images/brand/burgonomics-logo-${width}.webp ${width}w`,
).join(', ');

/** Drop the candidates and retry the original PNG once; never loop. */
const handleLogoError = (event: { currentTarget: HTMLImageElement }) => {
  const img = event.currentTarget;
  if (!img.hasAttribute('srcset')) return;
  img.removeAttribute('srcset');
  img.removeAttribute('sizes');
  img.src = LOGO_SRC;
};

export const Logo: FC<LogoProps> = ({
  size = 32,
  className = '',
  showText = false,
}) => (
  <span className={`inline-flex min-w-0 max-w-full flex-wrap items-center gap-2 ${className}`.trim()}>
    <img
      src={LOGO_SRC}
      srcSet={LOGO_SRCSET}
      // The slot width is the rendered `size`; without it the browser assumes
      // 100vw and keeps picking the 128px candidate over the 32px one.
      sizes={`${size}px`}
      alt="Burgonomics"
      width={size}
      height={size}
      loading="eager"
      decoding="async"
      onError={handleLogoError}
      className="block shrink-0 select-none object-contain"
      draggable={false}
    />
    {showText && (
      /* MonstroSolid wordmark at 400 — never a synthesised bold Inter
         stand-in. Wraps rather than being clipped when text is enlarged. */
      <span
        aria-hidden="true"
        className="brand-wordmark min-w-0 text-white"
      >
        Burgonomics
      </span>
    )}
  </span>
);

export default Logo;
