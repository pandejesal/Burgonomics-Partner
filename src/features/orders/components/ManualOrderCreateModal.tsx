import React, { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { useBranches } from '@/hooks/useBranches';
import { useStrictWalkInMenu, type WalkInIneligibilityReason } from '@/hooks/useMenu';
import { resolveScopedBranchIds } from '@/utils/branchScope';
import { resolveWalkInBranchName } from '@/utils/walkInBranch';
import { useWalkInQuote } from '@/features/orders/hooks/useWalkInQuote';
import { ApiRequestError, partnerFunctionsApi, type WalkInReceipt, type WalkInTender } from '@/services/partnerFunctionsApi';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';

interface ManualOrderCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOrderCreated?: (receipt: WalkInReceipt) => void;
}

const reasons: Record<WalkInIneligibilityReason, string> = {
  branch_mismatch: 'Unavailable at this branch', out_of_stock: 'Out of stock',
  invalid_price: 'Price unavailable', price_unavailable: 'Price unavailable',
  invalid_name: 'Item details unavailable', configurable_unsupported: 'Customizable items are unavailable',
};

function newRequestId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function ManualOrderCreateModal({ isOpen, onClose, onOrderCreated }: ManualOrderCreateModalProps) {
  const { user } = useAuthStore();
  const { selectedBranchId } = useAppStore();
  // `'all'` is the dashboard's aggregate VIEW, never a till: a walk-in sale is
  // booked to ONE authorised outlet. resolveScopedBranchIds treats 'all' as no
  // selection and clamps the (localStorage-forgeable) stored id to the session's
  // assigned branches, so only a scope that resolves to exactly one outlet can
  // book; a multi-outlet aggregate stays null and the form is disabled below
  // instead of booking to 'all' or branchIds[0].
  const scopedBranchIds = resolveScopedBranchIds(user, selectedBranchId);
  const branchId = scopedBranchIds.length === 1 ? scopedBranchIds[0] : null;
  const menu = useStrictWalkInMenu(branchId);
  const { branches } = useBranches();
  // The outlet this sale is booked to. Read from the branch registry, never
  // guessed from the id: the old modal derived the name from a two-value
  // ternary, which filed 15 of 17 outlets' counter revenue under the wrong
  // store. The server stamps the same name on the order; this is only the
  // pre-submit confirmation for the cashier.
  const branchName = resolveWalkInBranchName(branches, branchId);
  const [orderType, setOrderType] = useState<'takeaway' | 'dinein'>('takeaway');
  const [tender, setTender] = useState<WalkInTender>('cash');
  // Bumped on every open/close transition so a submit still in flight from a
  // previous ticket is recognised as stale and cannot clear or close the new one.
  const ticketRef = useRef(0);
  // A till ticket is one sale: nothing from the previous customer may carry
  // over (order type, tender, name, phone, table, notes, cart or cash). Reset on open.
  useEffect(() => {
    ticketRef.current += 1;
    if (!isOpen) return;
    setOrderType('takeaway');
    setSubmitting(false);
    setTender('cash');
    setTableNumber('');
    setCustomerName('Walk-in Customer');
    setCustomerPhone('');
    setNotes('');
    setCart([]);
    setCash('');
    setError(null);
    setPriceChange(null);
    // A new customer means a new sale: the previous request id must never be
    // reused. After an ambiguous failed submit the server may already have
    // booked the old basket; replaying its id for an identical new basket
    // would return the OLD receipt instead of booking this one.
    identity.current = null;
  }, [isOpen]);
  const [tableNumber, setTableNumber] = useState('');
  const [customerName, setCustomerName] = useState('Walk-in Customer');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [cart, setCart] = useState<Array<{ productId: string; quantity: number }>>([]);
  const [cash, setCash] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [priceChange, setPriceChange] = useState<{ fingerprint: string; paise: number; total: number } | null>(null);
  const identity = useRef<{ fingerprint: string; id: string } | null>(null);

  // F4: the bill shown here is the SERVER's bill. The modal used to compute
  // food + an inline GST + a separately fetched packaging fee, and HL Road's
  // ₹15 packaging went missing from the preview while the booking charged it.
  // One pricing builder on the server now feeds both the preview and the
  // booking, so what the cashier reads is what the customer is charged.
  const quoteState = useWalkInQuote({
    branchId: branchId ?? undefined,
    orderType,
    items: cart,
    enabled: isOpen && !!branchId && cart.length > 0,
  });
  const totals = quoteState.quote?.totals ?? null;
  // While the cart is empty there is nothing to price; once it has items the
  // total is unknown until the server answers.
  const quotePending = cart.length > 0 && totals === null;

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen,
    onEscape: onClose,
  });

  if (!isOpen) return null;
  const selected = cart.map(line => ({ ...line, item: menu.eligibleItems.find(item => item.id === line.productId) }));
  const validCart = selected.length > 0 && selected.every(line => line.item && line.quantity <= 99);
  const payload = {
    branchId: branchId ?? '', orderType, tender, items: cart,
    ...(orderType === 'dinein' && tableNumber.trim() ? { tableNumber: tableNumber.trim() } : {}),
    ...(notes.trim() ? { notes: notes.trim() } : {}),
    ...(customerName.trim() ? { customerName: customerName.trim() } : {}),
    ...(customerPhone.trim() ? { customerPhone: customerPhone.trim() } : {}),
  };
  // The fingerprint is the CART + its tender, not the price. The server hashes
  // the tender into order identity, so re-submitting the same basket under a
  // different tender is an IDEMPOTENCY_CONFLICT, not a replay. A new tender
  // therefore needs a new request id; the confirmed total stays a price check
  // only (F5) and never rotates the id on a PRICE_CHANGED retry.
  const fingerprint = JSON.stringify(payload);
  const confirmedPrice = priceChange?.fingerprint === fingerprint ? priceChange : null;
  const expectedTotalPaise = confirmedPrice?.paise ?? totals?.split.totalAmountPaise ?? null;
  const payable = expectedTotalPaise === null ? null : expectedTotalPaise / 100;
  const amountLabel = payable === null ? '—' : `₹${payable}`;
  const submitLabel = submitting
    ? 'Creating order…'
    : confirmedPrice
      ? `Confirm ${amountLabel} and ${tender === 'upi' ? 'ring order (UPI collected)' : 'create order'}`
      : tender === 'upi'
        ? `Create order — UPI collected at till (${amountLabel})`
        : `Create order — payment pending (${amountLabel})`;

  function add(productId: string) {
    setPriceChange(null);
    setCart(previous => previous.some(line => line.productId === productId)
      ? previous.map(line => line.productId === productId ? { ...line, quantity: Math.min(99, line.quantity + 1) } : line)
      : [...previous, { productId, quantity: 1 }]);
  }
  function remove(productId: string) {
    setPriceChange(null);
    setCart(previous => previous.flatMap(line => line.productId !== productId ? [line] : line.quantity > 1 ? [{ ...line, quantity: line.quantity - 1 }] : []));
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || !branchId || !validCart || expectedTotalPaise === null) return;
    // The retry after PRICE_CHANGED is the SAME order: the cashier has not
    // changed the basket, only confirmed the server's corrected total. A fresh
    // request id per confirmation is exactly what made staging's replay
    // unrecoverable (F5), so the id is keyed on the cart + details only.
    const requestFingerprint = JSON.stringify(payload);
    if (identity.current?.fingerprint !== requestFingerprint) identity.current = { fingerprint: requestFingerprint, id: newRequestId() };
    const requestId = identity.current.id;
    const ticket = ticketRef.current;
    setSubmitting(true); setError(null);
    try {
      const receipt = await partnerFunctionsApi.createWalkInOrder({ ...payload, branchId, expectedTotalPaise, requestId });
      if (ticketRef.current !== ticket) return;
      identity.current = null; setPriceChange(null); setCart([]);
      onOrderCreated?.(receipt); onClose();
    } catch (err: unknown) {
      if (ticketRef.current !== ticket) return;
      if (err instanceof ApiRequestError && (err.code === 'PRICE_CHANGED' || err.code === 'IDEMPOTENCY_CONFLICT')) {
        if (err.code === 'PRICE_CHANGED' && err.totals && Number.isSafeInteger(err.totals.split?.totalAmountPaise)) {
          setPriceChange({ fingerprint, paise: err.totals.split.totalAmountPaise, total: err.totals.grandTotal });
        } else setPriceChange(null);
        // A price refusal is a NEW confirmation of the same order, so the id is
        // kept: rotating it would orphan the order the server may have booked.
      }
      setError(err instanceof Error ? err.message : 'Order could not be created. Please retry.');
    } finally { if (ticketRef.current === ticket) setSubmitting(false); }
  }

  return <div
    className="fixed inset-0 h-[100dvh] z-50 overflow-y-auto bg-black/80 p-4 flex items-center justify-center"
    style={{
      // Fixed overlays sit outside #root's bottom inset (index.css:111), so the
      // panel must clear the status bar and gesture area itself. max() keeps the
      // 1rem floor WITHOUT stacking it on top of the device inset (no doubling).
      paddingTop: 'max(1rem, env(safe-area-inset-top, 0px))',
      paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))',
    }}
  >
    <div className="bg-neutral-950 text-white border border-neutral-700 rounded-2xl w-full max-w-2xl max-h-full overflow-y-auto p-5" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="walk-in-title">
      <div className="flex justify-between items-center"><h2 id="walk-in-title" className="text-lg font-bold">New walk-in order</h2><button type="button" className="min-h-11 min-w-11 px-3 cursor-pointer" onClick={onClose} aria-label="Close">Close</button></div>
      <p className="text-sm text-neutral-300" data-testid="walk-in-tender-hint">
        {tender === 'upi'
          ? 'Payment collected at the till — confirm the UPI transfer before ringing the order'
          : 'Cash tender · Payment pending'}
      </p>
      <p className="text-sm text-neutral-400" data-testid="walk-in-branch">
        Booking to: <strong>{branchName ?? branchId ?? 'no outlet selected'}</strong>
      </p>
      <form onSubmit={submit} className="space-y-4 mt-4">
        <fieldset><legend>Fulfillment mode</legend><div className="flex gap-2">
          <button type="button" className="min-h-11 px-3 cursor-pointer" aria-pressed={orderType === 'takeaway'} onClick={() => setOrderType('takeaway')}>Takeaway</button>
          <button type="button" className="min-h-11 px-3 cursor-pointer" aria-pressed={orderType === 'dinein'} onClick={() => setOrderType('dinein')}>Dine-In</button>
        </div></fieldset>
        <fieldset><legend>Tender</legend><div className="flex gap-2">
          <label htmlFor="tender-cash"><input id="tender-cash" type="radio" name="tender" value="cash" checked={tender === 'cash'} onChange={() => setTender('cash')} /> Cash</label>
          <label htmlFor="tender-upi"><input id="tender-upi" type="radio" name="tender" value="upi" checked={tender === 'upi'} onChange={() => setTender('upi')} /> Counter UPI</label>
        </div></fieldset>
        <label className="block">Customer name <input className="block bg-neutral-800 p-2" value={customerName} onChange={e => setCustomerName(e.target.value)} maxLength={200} /></label>
        <label className="block">Phone number (optional) <input className="block bg-neutral-800 p-2" value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} maxLength={32} /></label>
        {orderType === 'dinein' && <label className="block">Table number <input className="block bg-neutral-800 p-2" value={tableNumber} onChange={e => setTableNumber(e.target.value)} maxLength={64} /></label>}
        <label className="block">Notes (optional) <textarea className="block bg-neutral-800 p-2" value={notes} onChange={e => setNotes(e.target.value)} maxLength={1000} /></label>
        <section><h3 className="font-bold">Add items from menu</h3>
          {menu.isLoading && <p>Loading menu…</p>}{menu.error && <p role="alert">Menu could not be loaded. Close and try again, or contact support if it keeps failing.</p>}
          {!menu.isLoading && !menu.error && menu.allItems.length === 0 && <p>No menu items available.</p>}
          <div className="flex flex-wrap gap-2">{menu.eligibleItems.map(item => <button className="bg-neutral-800 rounded p-2 min-h-11" type="button" key={item.id} onClick={() => add(item.id)}>{item.name} ₹{item.price}</button>)}
            {menu.ineligibleItems.map(item => <button className="bg-neutral-800 rounded p-2 opacity-60 min-h-11" type="button" key={item.id} disabled>{item.name} — {reasons[item.reason]}</button>)}</div>
        </section>
        <section><h3 className="font-bold">Cart items ({cart.length})</h3>{selected.map(line => <div key={line.productId} className="flex gap-3 items-center"><span>{line.item?.name ?? 'Item unavailable'} × {line.quantity}</span><button type="button" className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-neutral-700 text-lg font-bold cursor-pointer" onClick={() => remove(line.productId)} aria-label={`Remove one ${line.item?.name ?? 'item'}`}>−</button><button type="button" className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg border border-neutral-700 text-lg font-bold cursor-pointer" onClick={() => add(line.productId)} aria-label={`Add one ${line.item?.name ?? 'item'}`}>+</button></div>)}{!validCart && cart.length > 0 && <p role="alert">A cart item is unavailable; remove it before creating the order.</p>}</section>
        {tender === 'cash' && <section data-testid="walk-in-cash-calculator"><h3>Cash tender</h3><label>Change calculator (not recorded) <input type="number" min="0" className="bg-neutral-800 p-2" value={cash} onChange={e => setCash(e.target.value)} /></label><p>Change: ₹{payable === null ? '—' : Math.max(0, (Number(cash) || 0) - payable).toFixed(2)}</p></section>}
        <section>
          {cart.length === 0 ? <p>Add items to see the server's bill.</p> : quoteState.isLoading ? <p role="status">Bill: pricing on the server…</p> : quoteState.error ? <div role="alert"><p>{quoteState.error}</p><button type="button" onClick={quoteState.retry}>Retry bill</button></div> : totals ? (
            <>
              <p>Subtotal ₹{totals.foodSubtotal}</p>
              {/* The counter quote is always the server's exclusive model: 5%
                  GST is ADDED at checkout on the net food + the packaging fee,
                  so the row must not claim it is "included" in the subtotal. */}
              <p>GST (5%) ₹{totals.gst.toFixed(2)}</p>
              <p>Store Packaging ₹{totals.packagingFee}</p>
              <p>Total ₹{totals.grandTotal}</p>
            </>
          ) : <p>Bill unavailable; retry before creating the order.</p>}
        </section>
        {error && <p role="alert">{error}</p>}
        {confirmedPrice && <p role="alert">Server total is ₹{confirmedPrice.total}. Review and submit again to confirm this price.</p>}
        {!branchId && <p role="alert">Select one outlet to continue.</p>}
        <button type="submit" className="bg-emerald-800 rounded p-3 min-h-11 disabled:opacity-50" disabled={!branchId || !validCart || submitting || quotePending || quoteState.isLoading || expectedTotalPaise === null}>{submitLabel}</button>
      </form>
    </div>
  </div>;
}

export default ManualOrderCreateModal;
