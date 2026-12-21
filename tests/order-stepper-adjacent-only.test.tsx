/**
 * E2 (session 20261129, partner-logic verification, High -> resolved here).
 *
 * Every circle in the order stepper was a live button, so one tap moved a
 * PLACED order straight to "Picked Up"/"Served" (skipping accept, kitchen and
 * ready), and tapping the "Dispatched" circle skipped the client rider check
 * that guards only the Next button.
 *
 * The server already enforces the money- and handover-critical transitions
 * (delivery completion needs the customer OTP; "out for delivery" needs a real
 * rider; kitchen admission needs payment; terminal orders are frozen; a stale
 * screen is refused). What it deliberately leaves to the KDS is the order of
 * the kitchen steps. So the resolution is in the UI: a circle acts only for the
 * step immediately before or after the current one - exactly the moves the
 * Previous/Next controls offer - and the forward circle obeys the same rider
 * check. Every circle carries an accessible name.
 *
 * Also pins two fail-closed rules: `accepted` (the server's alias for a
 * confirmed/just-placed order) behaves like `pending`, while a status this
 * workflow does not model (e.g. `quarantine`) leaves no current step and no
 * actionable control.
 *
 * The rider gate is NOT mocked here: these fixtures run against the real
 * riderEvidence.ts, so a regression in that gate fails this file.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { OrderStatusStepper } from '@/features/orders/components/OrderStatusStepper';
import { canAdvanceToDispatched } from '@/features/delivery/riderEvidence';

/** A live carrier booking — exactly the fields the real gate checks. */
const LIVE_COURIER = {
  orderType: 'delivery',
  deliveryStatus: 'dispatched',
  dispatchProvider: 'borzo',
  borzoOrderId: 'BZ-42',
  // Paid: this fixture isolates the RIDER gate, not the kitchen payment gate.
  paymentStatus: 'completed',
  paymentMethod: 'cash',
};
/** Nothing assigned: the real gate refuses to hand this order to a rider. */
const NO_RIDER = {};

function circles(html: string): Array<{ label: string; disabled: boolean }> {
  const out: Array<{ label: string; disabled: boolean }> = [];
  const re = /<button([^>]*data-step="[^"]+"[^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const label = /aria-label="([^"]*)"/.exec(attrs)?.[1] ?? '';
    out.push({ label, disabled: /\sdisabled(=""|\s|$)/.test(attrs) });
  }
  return out;
}

const render = (props: Record<string, unknown>) =>
  circles(renderToStaticMarkup(<OrderStatusStepper onUpdateStatus={() => {}} {...(props as any)} />));

describe('order stepper circles act only on adjacent steps (E2)', () => {
  it('a placed takeaway order cannot be jumped straight to Picked Up', () => {
    const c = render({ currentStatus: 'pending', orderType: 'takeaway' });
    expect(c).toHaveLength(4);
    const byLabel = (s: string) => c.find((x) => x.label.startsWith(s))!;
    expect(byLabel('Placed').disabled).toBe(true); // current
    expect(byLabel('In Kitchen').disabled).toBe(false); // next
    expect(byLabel('Ready for Pickup').disabled).toBe(true);
    expect(byLabel('Picked Up').disabled).toBe(true);
  });

  it('allows recall to the previous step and advance to the next one', () => {
    const c = render({ currentStatus: 'preparing', orderType: 'dinein' });
    const byLabel = (s: string) => c.find((x) => x.label.startsWith(s))!;
    expect(byLabel('Placed').disabled).toBe(false); // previous (recall)
    expect(byLabel('Ready to Serve').disabled).toBe(false); // next
    expect(byLabel('Served').disabled).toBe(true); // two ahead
  });

  it('the Dispatched circle obeys the REAL rider gate, like the Next button', () => {
    // Gate fixtures first: if the real check drifts, these fail directly.
    expect(canAdvanceToDispatched(LIVE_COURIER)).toBe(true);
    expect(canAdvanceToDispatched(NO_RIDER)).toBe(false);
    expect(canAdvanceToDispatched(null)).toBe(false);

    const noRider = render({ currentStatus: 'ready', orderType: 'delivery', order: NO_RIDER });
    expect(noRider.find((x) => x.label.startsWith('Dispatched'))!.disabled).toBe(true);
    const withRider = render({
      currentStatus: 'ready',
      orderType: 'delivery',
      order: LIVE_COURIER,
    });
    expect(withRider.find((x) => x.label.startsWith('Dispatched'))!.disabled).toBe(false);
  });

  it('every circle has an accessible name, and the current one says so', () => {
    const c = render({ currentStatus: 'ready', orderType: 'takeaway' });
    for (const circle of c) expect(circle.label.length).toBeGreaterThan(0);
    expect(c.find((x) => x.label.startsWith('Ready for Pickup'))!.label).toContain('current');
  });

  it('a cancelled order has no actionable circle', () => {
    const c = render({ currentStatus: 'cancelled', orderType: 'takeaway' });
    expect(c.every((x) => x.disabled)).toBe(true);
  });

  it('keeps 4 steps for dine-in/takeaway and 5 for delivery', () => {
    expect(render({ currentStatus: 'pending', orderType: 'dinein' })).toHaveLength(4);
    expect(render({ currentStatus: 'pending', orderType: 'takeaway' })).toHaveLength(4);
    expect(render({ currentStatus: 'pending', orderType: 'delivery' })).toHaveLength(5);
  });

  it('quarantine (unmapped): all circles disabled + unavailable, no advance control', () => {
    const c = render({ currentStatus: 'quarantine', orderType: 'delivery' });
    expect(c).toHaveLength(5);
    expect(c.every((x) => x.disabled)).toBe(true);
    for (const circle of c) expect(circle.label).toContain('unavailable');

    const html = renderToStaticMarkup(
      <OrderStatusStepper
        currentStatus="quarantine"
        orderType="delivery"
        onUpdateStatus={() => {}}
        order={LIVE_COURIER}
      />
    );
    expect(html).not.toMatch(/Advance to/i);
    expect(html).not.toContain('Rollback');
    expect(html).toContain('Status unavailable');
  });

  it('readOnly hides every write control and keeps every circle disabled', () => {
    const html = renderToStaticMarkup(
      <OrderStatusStepper
        currentStatus="preparing"
        orderType="delivery"
        order={LIVE_COURIER}
        onUpdateStatus={() => {}}
        readOnly
      />,
    );
    const c = circles(html);
    expect(c).toHaveLength(5);
    expect(c.every((x) => x.disabled)).toBe(true);
    expect(html).not.toContain('Rollback');
    expect(html).not.toMatch(/Advance to/i);
    expect(html).toContain('Read-only');
  });

  it('accepted (server alias of confirmed) behaves like pending: next step enabled', () => {
    const alias = render({ currentStatus: 'accepted', orderType: 'takeaway' });
    const pending = render({ currentStatus: 'pending', orderType: 'takeaway' });
    expect(alias.map((x) => x.disabled)).toEqual(pending.map((x) => x.disabled));
    expect(alias.find((x) => x.label.startsWith('Placed'))!.label).toContain('current');
    expect(alias.find((x) => x.label.startsWith('In Kitchen'))!.disabled).toBe(false);

    const html = renderToStaticMarkup(
      <OrderStatusStepper currentStatus="accepted" orderType="takeaway" onUpdateStatus={() => {}} />
    );
    expect(html).toMatch(/Advance to In Kitchen/i);
  });
});
