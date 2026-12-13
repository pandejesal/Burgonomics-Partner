import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MenuItemToggleRow } from './MenuItemToggleRow';
import type { MenuItem } from '@/types';

const baseItem: MenuItem = {
  id: 'item_paneer_tikka',
  name: 'Paneer Tikka',
  description: 'Charred paneer',
  price: 249,
  categoryId: 'cat_starters',
  inStock: true,
  isAvailable: true,
  available: true,
};

function render(item: MenuItem) {
  return renderToStaticMarkup(
    <MenuItemToggleRow item={item} canEdit onToggleStock={() => {}} />,
  );
}

describe('MenuItemToggleRow edge cases', () => {
  it('fails closed when availability fields are missing (was: defaulted In Stock)', () => {
    const { inStock: _i, isAvailable: _a, available: _v, ...rest } = baseItem;
    const html = render(rest as MenuItem);
    expect(html).toMatch(/aria-checked="false"/);
    expect(html).toContain('86ed (Unavailable)');
    expect(html).not.toContain('In Stock (Active)');
  });

  it('fails closed on explicitlyDisabled even when isAvailable/inStock are true', () => {
    const html = render({ ...baseItem, explicitlyDisabled: true });
    expect(html).toMatch(/aria-checked="false"/);
    expect(html).toContain('86ed (Unavailable)');
  });

  it('never renders ₹NaN for a priceInvalid item and reports it unavailable', () => {
    const html = render({ ...baseItem, price: NaN, priceInvalid: true });
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('₹NaN');
    expect(html).toContain('Price unavailable');
    expect(html).toMatch(/aria-checked="false"/);
  });

  it('never renders ₹undefined when price is missing at runtime', () => {
    const html = render({
      ...baseItem,
      price: undefined as unknown as number,
    });
    expect(html).not.toContain('undefined');
    expect(html).toContain('Price unavailable');
    expect(html).toMatch(/aria-checked="false"/);
  });

  it('still renders a valid price and In Stock state', () => {
    const html = render(baseItem);
    expect(html).toContain('₹249');
    expect(html).toContain('In Stock (Active)');
    expect(html).toMatch(/aria-checked="true"/);
  });
});
