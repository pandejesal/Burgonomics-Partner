import { Capacitor } from '@capacitor/core';

/**
 * Thermal slip printing - one honest path for every "print" control.
 *
 * Three defects made printing lie in three different ways:
 *
 * 1. `window.open('', '_blank', 'noopener')` ALWAYS returns `null` (the
 *    `noopener` feature deliberately severs the reference), so "Print Ticket"
 *    silently did nothing while the Settings test print — which opens a real
 *    window — worked. Staff verified the printer on the test slip and then
 *    printed nothing at the counter.
 * 2. `window.print()` on the app document prints the whole Partner shell first
 *    (sidebar, board, other customers' orders): a wasted ticket AND customer
 *    PII on paper. Tailwind `print:hidden` cannot hide siblings that carry no
 *    such class.
 * 3. The slip document carried an inline `<script>` that called
 *    `window.print()`. The app's CSP (`script-src` without `'unsafe-inline'`)
 *    is inherited by the opened document, so the script never ran: the popup
 *    opened with the slip, no print dialog appeared, and this helper still
 *    reported `started: true`. The print request is now issued from the opener
 *    after `document.close()`, and a request that cannot be issued is reported
 *    as a failure.
 *
 * So every print goes into ITS OWN document that contains the slip and nothing
 * else. The reference is severed manually (`win.opener = null`) instead of
 * through the `noopener` flag, because that flag is exactly what makes the
 * window unusable.
 */

/** Paper roll → printable character width (Font A). */
export const SLIP_COLUMNS = { '80mm': 48, '58mm': 32 } as const;

export type SlipPaperSize = keyof typeof SLIP_COLUMNS;

export interface SlipPrintRequest {
  /** Document title (browser tab / print job name). */
  title: string;
  /** Slip text exactly as it should reach the roll. Printed verbatim. */
  text: string;
  /** 48 = 80mm roll, 32 = 58mm roll. Anything else falls back to 48. */
  columns?: number;
  /** 1 or 2 physical copies (Kitchen, or Kitchen + Customer). */
  copies?: number;
}

/**
 * Capacitor WebView printing. `window.open('', '_blank')` needs a window-creation
 * handler (the Android/iOS bridge installs none) and `window.print()` is not
 * implemented in the WebView, so every native print control used to toast
 * "allow popups for this site" - advice that cannot be followed inside the app -
 * or claim "Slip sent to the print dialog" when nothing reached a printer.
 * Until a print bridge ships, the native app reports the limitation honestly.
 */
export type SlipPrintFailureReason =
  | 'native-unsupported'
  | 'popup-blocked'
  | 'write-failed'
  | 'print-failed';

export type SlipPrintOutcome =
  | { started: true }
  | { started: false; reason: SlipPrintFailureReason };

/**
 * ONE authored copy for every print failure, so no caller re-guesses what a
 * reason means (`print-failed` = the slip WAS written but the dialog did not
 * open; it never means "could not be written").
 */
export function slipPrintFailureMessage(reason: SlipPrintFailureReason): {
  title: string;
  description: string;
} {
  switch (reason) {
    case 'native-unsupported':
      return {
        title: 'Printing is not available in the mobile app yet.',
        description:
          'Nothing was sent to the printer. Use Copy ASCII, or print from the partner console in a browser until a printer bridge is installed.',
      };
    case 'popup-blocked':
      return {
        title: 'Print window blocked - allow popups for this site, then print again.',
        description: 'Nothing was sent to the printer.',
      };
    case 'print-failed':
      return {
        title: 'The slip was written, but the print dialog did not open.',
        description:
          'The slip window is still open - print it from there, or use Copy ASCII.',
      };
    case 'write-failed':
      return {
        title: 'The slip could not be written to a print window.',
        description: 'Use Copy ASCII and print from a text editor instead.',
      };
  }
}

/** Escape slip text so a customer name/note can never become live HTML. */
export function escapeSlipHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function clampCopies(copies: number | undefined): number {
  if (!Number.isFinite(copies)) return 1;
  return Math.min(2, Math.max(1, Math.floor(copies as number)));
}

function resolvedColumns(columns: number | undefined): number {
  return columns === SLIP_COLUMNS['58mm'] ? SLIP_COLUMNS['58mm'] : SLIP_COLUMNS['80mm'];
}

/**
 * The complete print document. Contains ONLY the slip: no app shell, no board,
 * no other customer's data — no HTML injection surface (the text is escaped
 * before it is written) and no script (the opener issues the print request,
 * because an inline script is blocked by the app's CSP).
 */
export function buildSlipPrintHtml(request: SlipPrintRequest): string {
  const columns = resolvedColumns(request.columns);
  const copies = clampCopies(request.copies);
  const rollWidth = columns === SLIP_COLUMNS['58mm'] ? '58mm' : '80mm';
  const body = escapeSlipHtml(request.text);

  const slips: string[] = [];
  for (let copy = 0; copy < copies; copy += 1) {
    const last = copy === copies - 1;
    // One page break between copies; never a trailing blank page.
    slips.push(
      `<pre class="${last ? 'slip slip-last' : 'slip'}">${body}</pre>`
    );
  }

  return [
    '<!DOCTYPE html>',
    '<html><head><meta charset="utf-8">',
    `<title>${escapeSlipHtml(request.title)}</title>`,
    '<style>',
    `@page { size: ${rollWidth} auto; margin: 0; }`,
    'html, body { margin: 0; padding: 0; background: #fff; color: #000; }',
    '.slip { margin: 0; padding: 2mm 3mm; font-family: "Courier New", ui-monospace, monospace;',
    '        font-size: 12px; line-height: 1.35; white-space: pre-wrap; word-break: break-word;',
    '        page-break-after: always; break-after: page; }',
    '.slip-last { page-break-after: auto; break-after: auto; }',
    '</style></head><body>',
    slips.join('\n'),
    // No <script> here on purpose: this document inherits the app's CSP
    // (`script-src` without 'unsafe-inline'), so an inline print trigger is
    // silently dropped. printSlipDocument starts the job from the opener.
    '</body></html>',
  ].join('\n');
}

/**
 * Open the slip document in its own window and start the OS print dialog.
 *
 * Returns an OUTCOME, never a silent no-op: a blocked popup, a document that
 * could not be written, and a print request that could not be issued are all
 * reported so the caller can toast them. `open` is injectable for tests.
 */
export function printSlipDocument(
  request: SlipPrintRequest,
  open: typeof window.open | undefined = typeof window !== 'undefined'
    ? window.open.bind(window)
    : undefined,
  native = Capacitor.isNativePlatform()
): SlipPrintOutcome {
  // Native WebViews cannot open a slip window or run window.print(); report it
  // instead of a "allow popups" message nobody inside the app can act on.
  if (native) return { started: false, reason: 'native-unsupported' };
  if (!open) return { started: false, reason: 'popup-blocked' };

  // NO `noopener` in the feature string: it makes the returned reference null,
  // which is precisely the bug this module exists to remove. The relationship
  // is severed manually on the next line instead.
  //
  // Some embedded WebViews / sandboxed iframes THROW from window.open instead of
  // returning null. Left unguarded, that exception escaped the caller's latch
  // and pinned the print button on "Sending to Printer…" forever; the contract
  // here is an outcome, never a throw.
  let win: Window | null;
  try {
    win = open('', '_blank', 'width=380,height=640');
  } catch {
    return { started: false, reason: 'popup-blocked' };
  }
  if (!win) return { started: false, reason: 'popup-blocked' };

  try {
    win.opener = null;
  } catch {
    /* some embedded webviews expose opener as read-only — harmless */
  }

  try {
    win.document.write(buildSlipPrintHtml(request));
    win.document.close();
  } catch {
    try {
      win.close();
    } catch {
      /* already gone */
    }
    return { started: false, reason: 'write-failed' };
  }

  // Ask for the print job from the OPENER: this document carries no script
  // (CSP), and the reference is still ours. Focus best-effort, print honestly.
  try {
    win.focus();
  } catch {
    /* focus can be refused by the popup policy; print may still work */
  }
  try {
    win.print();
  } catch {
    // Keep the window: the slip is written and the operator can still print
    // it by hand. The caller is told nothing reached the print dialog.
    return { started: false, reason: 'print-failed' };
  }
  return { started: true };
}
