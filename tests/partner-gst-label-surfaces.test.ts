import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Partner GST label contract (owner decision 2026-12-16).
 *
 * New orders are stamped `pricing.taxModel: "exclusive"`: menu prices EXCLUDE
 * GST and 5% is ADDED at checkout on the net food and the packaging fee.
 * Legacy docs carry no stamp and are GST-inclusive.
 *
 * The audit finding was copy, not math: the Journal/drawer/till rows said
 * "included" for a GST that had just been ADDED — staff read a bill that
 * looked over-charged and could not reconcile the invoice against the total.
 * These are source guards (not render assertions) because the audit screens
 * need auth stores, Firestore and router context, while the contract is about
 * the wording and the single helper every row must go through.
 */

const read = (path: string) => readFileSync(path, 'utf8');

/** The retired claim: every one of these told staff the tax was inside the price. */
const RETIRED_INCLUSIVE_CLAIM =
  /GST \(5%, included\)|GST 5%, included|Taxes \(GST 5%, included\)|GST-inclusive prices/;

/** Screens that print a GST row inside the totals math. */
const GST_ROWS = [
  'src/admin/pages/AdminOrdersPage.tsx',
  'src/pages/OrderDetailPage.tsx',
];

describe('Partner GST labels follow the server tax model', () => {
  it.each(GST_ROWS)('%s routes its GST row through gstDisplayFor', (path) => {
    const source = read(path);
    expect(source).toMatch(/gstDisplayFor\s*\(/);
    expect(source).not.toMatch(RETIRED_INCLUSIVE_CLAIM);
  });

  it('AdminOrdersPage labels the row from the order tax model, not a constant', () => {
    const source = read('src/admin/pages/AdminOrdersPage.tsx');
    // The label is the helper's (exclusive → "GST (5%)", legacy → "Incl. GST (5%)").
    expect(source).toMatch(/const gst = gstDisplayFor\(selectedOrder\.totals\)/);
    expect(source).toMatch(/\{gst\.label\}/);
  });

  it('OrderDetailPage labels the row from the order tax model, not a constant', () => {
    const source = read('src/pages/OrderDetailPage.tsx');
    expect(source).toMatch(/const gstDisplay = gstDisplayFor\(order\)/);
    expect(source).toMatch(/\{gstDisplay\.label\}/);
    expect(source).not.toMatch(/GST \(5%[, ]/);
  });

  it('the walk-in till labels its always-exclusive quote "GST (5%)"', () => {
    const source = read('src/features/orders/components/ManualOrderCreateModal.tsx');
    expect(source).toMatch(/<p>GST \(5%\) ₹\{totals\.gst\.toFixed\(2\)\}<\/p>/);
    expect(source).not.toMatch(RETIRED_INCLUSIVE_CLAIM);
  });

  it('the developer diagnostics state the current tax model', () => {
    const source = read('src/components/admin/DevDiagnosticsModal.tsx');
    expect(source).toMatch(/EX-GST/);
    expect(source).toMatch(/5% GST added at checkout on food \+ packaging/);
    // Legacy wording is allowed ONLY as the explicit legacy note.
    expect(source).not.toMatch(/with GST-inclusive menu prices/);
    expect(source).not.toMatch(/with GST-inclusive prices/);
  });

  it('the printed invoice adds the exclusive GST and only discloses legacy GST', () => {
    const source = read('src/admin/pages/ordersData.ts');
    // The GST row is printed ONLY when it is additive, and it is one component.
    expect(source).toMatch(/if \(gst\.added && taxPaise > 0\)/);
    expect(source).toMatch(/\(gst\.added \? taxPaise : 0\)/);
    // The inclusive disclosure is gated to legacy orders and their CGST/SGST
    // rows keep the "incl." suffix only on that branch.
    expect(source).toMatch(/if \(!gst\.added\) \{\n\s+emit\("of which GST included in above total"\);/);
    expect(source).toMatch(/const gstPartLabel = gst\.added \? "\(2\.5%\)" : "\(2\.5%, incl\.\)";/);
  });
});
