import type { TopItem } from '@/hooks/useAnalytics';
import { Award, Flame } from 'lucide-react';

/**
 * Widths the menu thumbnail generator emits for this app
 * (`scripts/compress-menu-images.mjs`, target `partner`).
 */
const THUMB_WIDTHS = [32, 64, 96] as const;
const MENU_PREFIX = '/images/menu/';
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const GENERATED = /-(?:32|64|96)\.webp$/;

/**
 * Mirrors `variantBase()` in `scripts/compress-menu-images.mjs`: the path
 * relative to `/images/menu`, minus its extension, accents folded, lowercased,
 * every non-alphanumeric run collapsed to `-`. Folder names stay in the stem so
 * two same-named files in different folders cannot share one thumbnail.
 */
function thumbBase(menuRelativePath: string): string {
  return menuRelativePath
    .replace(IMAGE_EXT, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A 32px row thumbnail used to download the same 900-1200px JPEG the customer
 * app served (155KB average; ~0.4KB as a 32px WebP). Only local menu photos get
 * candidates: an upstream/CDN URL was never through the generator, so claiming
 * a `thumbs/` file for it would turn a working image into a 404.
 *
 * Every candidate is also guarded at render time — a missing thumb (a photo
 * added without re-running the script) strips `srcSet` and falls back to the
 * original instead of showing a broken image.
 */
function menuThumbSrcSet(image?: string): string | null {
  if (!image || !image.startsWith(MENU_PREFIX)) return null;
  const rel = image.slice(MENU_PREFIX.length);
  if (!IMAGE_EXT.test(rel) || GENERATED.test(rel) || rel.startsWith('thumbs/')) return null;
  const base = thumbBase(rel);
  if (!base) return null;
  return THUMB_WIDTHS.map((width) => `${MENU_PREFIX}thumbs/${base}-${width}.webp ${width}w`).join(
    ', ',
  );
}

/** Drop the candidates and retry the original once; never loop. */
function handleThumbError(image?: string) {
  return (event: { currentTarget: HTMLImageElement }) => {
    const img = event.currentTarget;
    if (!img.hasAttribute('srcset')) return;
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    if (image) img.src = image;
  };
}

interface TopItemsProps {
  items: TopItem[];
}

export function TopItems({ items }: TopItemsProps) {
  const maxRevenue = items[0]?.revenue || 1;

  return (
    <div className="bg-surface rounded-2xl border border-border p-6 shadow-xl space-y-4 select-none">
      <div className="flex items-center justify-between border-b border-border pb-4">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-surface-hover text-accent-light border border-border">
            <Award className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-white text-base tracking-wide">Top-Selling Items Velocity</h3>
            <p className="text-xs text-zinc-400">Popularity and revenue generation by SKU</p>
          </div>
        </div>

        <span className="px-2.5 py-1 rounded-xl bg-bg border border-border text-[10px] font-bold text-emerald-400">
          Pure Veg Menu
        </span>
      </div>

      <div className="space-y-3">
        {items.length === 0 ? (
          <p className="text-zinc-500 text-center py-8 text-xs">
            No item sales data recorded for this timeframe
          </p>
        ) : (
          items.map((item, index) => {
            const widthPercent = Math.round((item.revenue / maxRevenue) * 100);
            const srcSet = menuThumbSrcSet(item.image);

            return (
              <div
                key={index}
                className="bg-bg p-3 rounded-xl border border-border hover:border-accent/60 transition-all space-y-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-black shrink-0 ${
                        index === 0
                          ? 'bg-accent text-white shadow-sm'
                          : index === 1
                          ? 'bg-amber-600 text-white'
                          : index === 2
                          ? 'bg-surface-hover text-emerald-300 border border-[#2e5e39]'
                          : 'bg-[#112415] text-zinc-400'
                      }`}
                    >
                      {index + 1}
                    </span>

                    {item.image && (
                      <img
                        src={item.image}
                        srcSet={srcSet ?? undefined}
                        sizes={srcSet ? '32px' : undefined}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                        onError={handleThumbError(item.image)}
                        className="w-8 h-8 rounded-lg object-cover border border-border shrink-0"
                      />
                    )}

                    <div className="min-w-0">
                      <p className="font-bold text-white text-xs truncate flex items-center gap-1.5">
                        <span>{item.name}</span>
                        {index === 0 && (
                          <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-accent/20 text-accent-light border border-accent/40 flex items-center gap-0.5">
                            <Flame className="w-2.5 h-2.5" />
                            #1 BESTSELLER
                          </span>
                        )}
                      </p>
                      <p className="text-[10px] text-zinc-400">
                        {item.category} • <strong className="text-zinc-200">{item.quantity} units sold</strong>
                      </p>
                    </div>
                  </div>

                  <p className="font-black text-white text-xs whitespace-nowrap ml-4 font-mono">
                    ₹{item.revenue.toLocaleString()}
                  </p>
                </div>

                {/* Progress bar velocity */}
                <div className="w-full bg-[#112415] h-1.5 rounded-full overflow-hidden">
                  <div
                    className="bg-gradient-to-r from-accent to-emerald-500 h-full rounded-full transition-all duration-500"
                    style={{ width: `${widthPercent}%` }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default TopItems;
