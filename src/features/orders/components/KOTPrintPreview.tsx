import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, Check, Copy, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { formatOrderForKOT, generateASCIIReceipt } from '../services/thermalPrinterService';
import { printSlipDocument, SLIP_COLUMNS } from '@/utils/printDocument';
import { getStoredPrinterConfig } from '@/utils/printerConfig';
import { petpoojaKotNeedsResolution } from '@/utils/orderContract';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';
import type { Order } from '@/types';

interface KOTPrintPreviewProps {
  order: Order;
  isOpen: boolean;
  onClose: () => void;
}

export function KOTPrintPreview({ order, isOpen, onClose }: KOTPrintPreviewProps) {
  // A7 #7: start from the outlet's SAVED printer configuration instead of a
  // hardcoded 80mm. A 58mm roll configured in Settings used to be formatted at
  // 48 columns, so item names wrapped mid-token and the Amount column clipped.
  const [paperWidth, setPaperWidth] = useState<'80mm' | '58mm'>(
    () => getStoredPrinterConfig().paperSize,
  );
  const [copied, setCopied] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  // Synchronous double-print guard: `disabled` alone relies on a re-render,
  // so two taps in one frame could both enter handlePrint and open two slip
  // windows (double KOT). The ref closes that window before state flushes.
  const printInFlightRef = useRef(false);
  const printResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (printResetTimerRef.current) clearTimeout(printResetTimerRef.current);
    },
    []
  );

  // Printer-config freshness: this preview stays MOUNTED on the order detail
  // page (toggled via isOpen), so the useState initializer above only reads
  // the saved config once at page load. Re-read it every time the dialog
  // opens, otherwise an outlet that switched 80mm -> 58mm in Settings (or
  // another tab) keeps getting 48-column slips that clip on the 58mm roll.
  useEffect(() => {
    if (isOpen) {
      setPaperWidth(getStoredPrinterConfig().paperSize);
      setCopied(false);
    }
  }, [isOpen]);

  // A malformed order doc must never white-screen the whole order page —
  // the preview degrades to an explicit error panel instead of throwing
  // out of render (print is the LAST thing a rush can afford to lose).
  let kotData: ReturnType<typeof formatOrderForKOT>;
  let asciiKOT = '';
  let formatError: string | null = null;
  try {
    kotData = formatOrderForKOT(order);
    asciiKOT = generateASCIIReceipt(kotData, paperWidth === '80mm' ? 48 : 32);
  } catch (err) {
    formatError = err instanceof Error ? err.message : 'Unknown KOT formatting error.';
    kotData = {
      orderId: (order as any)?.id ?? 'unknown',
      shortCode: '#NA',
      orderType: 'UNKNOWN',
      branchName: 'Burgonomics Store',
      createdAtFormatted: '',
      items: [],
      subtotal: 0,
      tax: 0,
      total: 0,
    };
  }

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    active: isOpen,
    onEscape: onClose,
  });

  if (!isOpen) return null;

  // A local print proves nothing about the POS ticket: it sets nothing on the
  // order (NEVER set `kotPrinted` here — only the resolver records the human
  // answer). On an ambiguous order the unconfirmed banner + resolver stay the
  // source of truth, so the success toast and the inline note below must
  // point staff at that decision instead of leaving a stale banner that
  // nudges "No, send again" and a double cook.
  const needsKotResolution = petpoojaKotNeedsResolution(order);

  const handlePrint = () => {
    if (printInFlightRef.current) return;
    // Formatting failed: never send an empty/broken slip to the printer (the
    // error panel promises exactly that). Refresh-and-retry is the recovery.
    if (formatError || !asciiKOT) {
      toast.error('KOT formatting failed — nothing was sent to the printer. Refresh and retry.');
      return;
    }
    printInFlightRef.current = true;
    setIsPrinting(true);
    // A7-HIGH: `window.print()` printed the WHOLE Partner shell first — sidebar,
    // board, other customers' orders, today's revenue — before the slip, which
    // is both a wasted ticket and a customer-PII leak on the counter. The slip
    // now prints from its own document that contains nothing else, at the
    // outlet's configured width and copy count.
    const config = getStoredPrinterConfig();
    const outcome = printSlipDocument({
      title: `Burgonomics KOT ${kotData.shortCode}`,
      text: asciiKOT,
      columns: SLIP_COLUMNS[paperWidth],
      copies: config.copies,
    });
    if (outcome.started) {
      if (needsKotResolution) {
        toast.warning('Slip sent to the print dialog — POS status still unconfirmed.', {
          description:
            'Check the Petpooja printer, then record what you see in the “Did the kitchen receive this order?” resolver on the order page. This local print does not confirm the POS ticket.',
        });
      } else {
        toast.success('Slip sent to the print dialog — confirm it prints.');
      }
      // Hold the lock briefly after a STARTED print so a double tap (or an
      // impatient re-tap while the OS dialog opens) cannot queue a second job.
      printResetTimerRef.current = setTimeout(() => {
        printInFlightRef.current = false;
        setIsPrinting(false);
      }, 800);
      return;
    }
    // Print never started (popup blocked / write failed): release the lock
    // immediately so the retry tap works without waiting out the timer.
    printInFlightRef.current = false;
    setIsPrinting(false);
    toast.error(
      outcome.reason === 'popup-blocked'
        ? 'Print window blocked — allow popups for this site, then print again.'
        : 'The slip could not be written to a print window.',
      {
        description:
          outcome.reason === 'popup-blocked'
            ? 'Nothing was sent to the printer.'
            : 'Use Copy ASCII and print from a text editor instead.',
      }
    );
  };

  const handleCopy = () => {
    // Formatting failed: asciiKOT is '' — never copy an empty string or
    // claim "Copied" for it (mirrors the print guard).
    if (formatError || !asciiKOT) {
      toast.error('KOT formatting failed — nothing to copy. Refresh and retry.');
      return;
    }
    // M6: no clipboard API (insecure context / unsupported browser) means
    // nothing is copied — say so instead of showing a fake "Copied".
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      toast.error('Clipboard not available — select the slip text and copy it manually.');
      return;
    }
    try {
      navigator.clipboard
        .writeText(asciiKOT)
        .then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        })
        .catch(() => {
          toast.error('Copy failed — select the slip text and copy manually.');
        });
    } catch {
      toast.error('Copy failed — select the slip text and copy manually.');
    }
  };

  return (
    <>
      {/* Interactive Modal */}
      <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 print:hidden">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="kot-preview-title"
          tabIndex={-1}
          className="bg-[#0F0F0F] border border-neutral-800 rounded-3xl w-full max-w-lg shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        >
          {/* Header */}
          <div className="p-4 bg-neutral-900 border-b border-neutral-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Printer className="w-5 h-5 text-[#FF6600]" />
              <h2 id="kot-preview-title" className="text-base font-black text-white">
                Thermal KOT Slip Preview ({paperWidth})
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex bg-neutral-950 p-0.5 rounded-lg border border-neutral-800 text-[11px] font-bold">
                <button
                  type="button"
                  aria-pressed={paperWidth === '80mm'}
                  onClick={() => setPaperWidth('80mm')}
                  className={`px-2 py-0.5 rounded ${
                    paperWidth === '80mm' ? 'bg-[#0E4825] text-emerald-300' : 'text-neutral-400'
                  }`}
                >
                  80mm
                </button>
                <button
                  type="button"
                  aria-pressed={paperWidth === '58mm'}
                  onClick={() => setPaperWidth('58mm')}
                  className={`px-2 py-0.5 rounded ${
                    paperWidth === '58mm' ? 'bg-[#0E4825] text-emerald-300' : 'text-neutral-400'
                  }`}
                >
                  58mm
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 text-neutral-400 hover:text-white rounded-lg hover:bg-neutral-800"
               aria-label="Close">
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Formatting failure — never a blank modal, always an explanation */}
          {formatError && (
            <div className="mx-4 mt-4 p-3 rounded-xl bg-rose-950/40 border border-rose-800/60 flex items-start gap-2 text-rose-300 text-xs font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                KOT formatting failed for this order ({formatError}). Refresh and retry — the
                printer was NOT sent a broken slip, and there is nothing to copy.
              </span>
            </div>
          )}

          {/* Ordering truth: this local slip proves nothing about the POS
              ticket. Staff must settle it in the resolver, not by re-sending. */}
          {needsKotResolution && (
            <div
              data-testid="kot-print-resolver-guidance"
              className="mx-4 mt-4 p-3 rounded-xl bg-amber-950/40 border border-amber-800/60 flex items-start gap-2 text-amber-200 text-xs font-semibold"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                POS unconfirmed for this order — after checking the printer, record what you
                see in the “Did the kitchen receive this order?” resolver on the order page.
                This local print does not confirm the POS ticket.
              </span>
            </div>
          )}

          {/* Thermal Paper Container */}
          <div className="p-6 bg-neutral-950/80 overflow-y-auto max-h-[60vh] flex justify-center">
            <div
              className={`bg-white text-black p-5 rounded-lg font-mono text-[12px] leading-relaxed shadow-lg border-t-8 border-dashed border-neutral-400 ${
                paperWidth === '80mm' ? 'w-full max-w-[320px]' : 'w-full max-w-[240px] text-[11px]'
              }`}
            >
              <div className="text-center pb-2 border-b-2 border-dashed border-black">
                <h3 className="font-black text-sm uppercase tracking-wider">BURGONOMICS</h3>
                <p className="text-[10px] font-bold">{kotData.branchName}</p>
                <p className="text-[10px] font-bold uppercase mt-1">*** KITCHEN ORDER TICKET ***</p>
              </div>

              <div className="py-2 border-b border-dashed border-black space-y-0.5 text-[11px]">
                <div className="flex justify-between font-black">
                  <span>Order #:</span>
                  <span>{kotData.shortCode}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Type:</span>
                  <span>{kotData.orderType}</span>
                </div>
                {kotData.tableNumber && (
                  <div className="flex justify-between font-bold">
                    <span>Table:</span>
                    <span>{kotData.tableNumber}</span>
                  </div>
                )}
                <div className="flex justify-between text-[10px]">
                  <span>Date:</span>
                  <span>{kotData.createdAtFormatted}</span>
                </div>
              </div>

              {/* Items List */}
              <div className="py-2 border-b border-dashed border-black space-y-2">
                <div className="flex justify-between font-black text-[11px] pb-1 border-b border-black">
                  <span>ITEM</span>
                  <span>QTY</span>
                </div>
                {kotData.items.map((item, idx) => (
                  <div key={idx} className="space-y-0.5">
                    <div className="flex justify-between font-bold">
                      <span className="truncate pr-2">{item.name}</span>
                      <span className="font-black">x{item.quantity}</span>
                    </div>
                    {item.modifiers &&
                      item.modifiers.map((mod, mIdx) => (
                        <p key={mIdx} className="text-[10px] pl-2 text-neutral-700">
                          + {mod}
                        </p>
                      ))}
                    {item.specialInstructions && (
                      <p className="text-[10px] pl-2 text-red-600 font-bold">
                        * {item.specialInstructions}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* Special Note */}
              {kotData.specialNotes && (
                <div className="py-2 border-b border-dashed border-black">
                  <span className="font-bold text-[10px] uppercase">Special Notes:</span>
                  <p className="text-[11px] font-black text-red-700 mt-0.5">
                    {kotData.specialNotes}
                  </p>
                </div>
              )}

              {/* Footer: customer contact, delivery address, table. The
                  condition matches thermalPrinterService.generateASCIIReceipt:
                  a table-only (dine-in) or address-only ticket must still print
                  its handover lines, and the "Customer: —" line is only
                  rendered when a name/phone actually exists. */}
              {(kotData.customerName ||
                kotData.customerPhone ||
                kotData.deliveryAddress ||
                kotData.tableNumber) && (
                <div className="pt-2 text-[10px] font-bold">
                  {(kotData.customerName || kotData.customerPhone) && (
                    <p>
                      Customer: {kotData.customerName || '—'}
                      {kotData.customerPhone ? ` · Ph: ${kotData.customerPhone}` : ''}
                    </p>
                  )}
                  {kotData.deliveryAddress && (
                    <p className="font-normal">Address: {kotData.deliveryAddress}</p>
                  )}
                  {kotData.tableNumber && <p>Table: {kotData.tableNumber}</p>}
                </div>
              )}

              {/* Footer */}
              <div className="pt-3 text-center text-[10px] font-bold">
                <p>Total Items: {kotData.items.reduce((a, b) => a + b.quantity, 0)}</p>
                <p className="mt-1 border-t border-dotted border-black pt-1">
                  Printed from Burgonomics Partner
                </p>
              </div>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="p-4 bg-neutral-900 border-t border-neutral-800 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleCopy}
              disabled={!!formatError || !asciiKOT}
              className="px-3 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy ASCII'}</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              disabled={isPrinting || !!formatError}
              className="flex-1 py-2.5 rounded-xl bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Printer className="w-4 h-4" />
              <span>{isPrinting ? 'Sending to Printer…' : 'Print KOT Now'}</span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export default KOTPrintPreview;
