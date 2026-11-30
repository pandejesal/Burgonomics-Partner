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
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/delivery/riderEvidence', () => ({
  canAdvanceToDispatched: (order: any) => Boolean(order?.riderName),
  NO_RIDER_DISPATCH_COPY: 'Assign a rider first.',
}));

import { OrderStatusStepper } from '@/features/orders/components/OrderStatusStepper';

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

  it('the Dispatched circle obeys the rider check, like the Next button', () => {
    const noRider = render({ currentStatus: 'ready', orderType: 'delivery', order: {} });
    expect(noRider.find((x) => x.label.startsWith('Dispatched'))!.disabled).toBe(true);
    const withRider = render({
      currentStatus: 'ready',
      orderType: 'delivery',
      order: { riderName: 'Asha' },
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
});
