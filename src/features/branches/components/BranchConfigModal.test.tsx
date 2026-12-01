import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BranchConfigModal,
  createEmptyBranchDraft,
  mergeBranchDraft,
  validateBranchDraft,
} from './BranchConfigModal';

/**
 * Fix 1 — a new-outlet form must not ship fabricated data.
 *
 * Defect: the create-mode draft defaulted `city:'Surat'`,
 * `expectedLaunchDate:'October 2026'`, an images.unsplash.com banner, and a
 * Surat pin (21.1959/72.7933). An untouched save wrote that fake banner and a
 * wrong geofence to `branches/*`, and every delivery quote trusted the pin.
 *
 * Pinned behaviour:
 *  - the empty draft carries no city / banner / launch month / coordinates;
 *  - submit is refused (with a clear message) until real coordinates and
 *    non-empty name/city/address exist;
 *  - edit mode still pre-fills from `initialData`, including coordinates.
 */

const render = (props: Partial<Parameters<typeof BranchConfigModal>[0]> = {}) =>
  renderToStaticMarkup(
    <BranchConfigModal isOpen onClose={() => {}} onSubmit={vi.fn()} {...props} />,
  );

describe('createEmptyBranchDraft', () => {
  it('fabricates no city, launch date, banner or coordinates', () => {
    const draft = createEmptyBranchDraft();
    expect(draft.city).toBe('');
    expect(draft.expectedLaunchDate).toBe('');
    expect(draft.bannerImage).toBe('');
    expect(draft.coordinates).toBeUndefined();
    expect(draft.name).toBe('');
    expect(draft.address).toBe('');
  });

  it('keeps the operational defaults that are decisions, not data', () => {
    const draft = createEmptyBranchDraft();
    expect(draft.status).toBe('active');
    expect(draft.deliveryRadiusKm).toBe(7);
    expect(draft.monthlyFee).toBe(2500);
  });
});

describe('validateBranchDraft — submit gate', () => {
  const complete = () => ({
    ...createEmptyBranchDraft(),
    name: 'Burgonomics Adajan',
    city: 'Surat',
    address: 'Shop 4, Prime Arcade, Adajan',
    coordinates: { lat: 21.1959, lng: 72.7933 },
  });

  it('rejects an untouched draft at the name step', () => {
    expect(validateBranchDraft(createEmptyBranchDraft())).toMatch(/branch name/i);
  });

  it('rejects a missing city', () => {
    const draft = { ...complete(), city: '   ' };
    expect(validateBranchDraft(draft)).toMatch(/metro city/i);
  });

  it('rejects a missing address', () => {
    const draft = { ...complete(), address: '' };
    expect(validateBranchDraft(draft)).toMatch(/physical outlet address/i);
  });

  it('rejects a missing geofence pin with an explicit message', () => {
    const draft = { ...complete(), coordinates: undefined };
    expect(validateBranchDraft(draft)).toMatch(/coordinates are required/i);
    expect(validateBranchDraft(draft)).toMatch(/No default location/i);
  });

  it('rejects non-finite coordinates instead of persisting NaN', () => {
    expect(
      validateBranchDraft({ ...complete(), coordinates: { lat: Number.NaN, lng: 72.79 } }),
    ).toMatch(/coordinates are required/i);
  });

  it('accepts a complete draft', () => {
    expect(validateBranchDraft(complete())).toBeNull();
  });

  it('still bounds the radius and the monthly fee', () => {
    expect(validateBranchDraft({ ...complete(), deliveryRadiusKm: 0 })).toMatch(/radius/i);
    expect(validateBranchDraft({ ...complete(), deliveryRadiusKm: 21 })).toMatch(/radius/i);
    expect(validateBranchDraft({ ...complete(), monthlyFee: -1 })).toMatch(/Monthly fee/i);
    expect(validateBranchDraft({ ...complete(), monthlyFee: 0 })).toBeNull();
  });
});

describe('mergeBranchDraft — edit mode', () => {
  it('applies stored record fields over the empty draft', () => {
    const merged = mergeBranchDraft(createEmptyBranchDraft(), {
      name: 'Burgonomics Adajan',
      city: 'Ahmedabad',
      address: 'Thaltej',
      bannerImage: 'https://cdn.burgonomics.test/outlet.jpg',
      expectedLaunchDate: 'March 2027',
      coordinates: { lat: 23.0525, lng: 72.512 },
    });

    expect(merged.name).toBe('Burgonomics Adajan');
    expect(merged.city).toBe('Ahmedabad');
    expect(merged.coordinates).toEqual({ lat: 23.0525, lng: 72.512 });
    expect(merged.bannerImage).toBe('https://cdn.burgonomics.test/outlet.jpg');
    expect(merged.expectedLaunchDate).toBe('March 2027');
  });

  it('does not invent values the record lacks', () => {
    const merged = mergeBranchDraft(createEmptyBranchDraft(), { name: 'New Outlet' });
    expect(merged.city).toBe('');
    expect(merged.bannerImage).toBe('');
    expect(merged.coordinates).toBeUndefined();
  });
});

describe('BranchConfigModal rendering', () => {
  it('create mode renders no stock banner, launch month or Surat pin', () => {
    const html = render();

    expect(html).not.toContain('images.unsplash.com');
    expect(html).not.toContain('i.pravatar.cc');
    expect(html).not.toContain('October 2026');
    expect(html).not.toContain('21.1959');
    expect(html).not.toContain('72.7933');
    // The city select starts on a placeholder, not a pre-picked metro.
    expect(html).toContain('Select metro city');
    // Nothing is pinned yet, and the panel says so.
    expect(html).toMatch(/location not set/i);
  });

  it('edit mode pre-fills the stored outlet record, coordinates included', () => {
    const html = render({
      initialData: {
        name: 'Burgonomics Adajan',
        city: 'Surat',
        address: 'Shop 4, Prime Arcade, Adajan',
        coordinates: { lat: 23.0525, lng: 72.512 },
      },
    });

    expect(html).toContain('Configure Store Outlet');
    expect(html).toContain('Burgonomics Adajan');
    expect(html).toContain('23.0525');
    expect(html).toContain('72.5120');
  });
});
