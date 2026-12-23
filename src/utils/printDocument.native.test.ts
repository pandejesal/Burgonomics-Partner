/** @vitest-environment jsdom */
/**
 * Native print honesty. The Capacitor WebView installs no window-creation
 * handler and has no `window.print()`, so the old flow toasted "allow popups
 * for this site" (unfollowable) or claimed a slip reached the print dialog
 * when nothing did.
 */
import { describe, expect, it, vi } from 'vitest';
import { printSlipDocument, slipPrintFailureMessage } from './printDocument';

describe('printSlipDocument on a native platform', () => {
  it('reports native-unsupported and never opens a slip window', () => {
    const open = vi.fn();
    const outcome = printSlipDocument(
      { title: 'KOT', text: 'BURGER 1' },
      open as unknown as typeof window.open,
      true,
    );
    expect(outcome).toEqual({ started: false, reason: 'native-unsupported' });
    expect(open).not.toHaveBeenCalled();
  });

  it('tells the operator what to do instead of blaming popups', () => {
    const copy = slipPrintFailureMessage('native-unsupported');
    expect(copy.title).not.toMatch(/popup/i);
    expect(copy.description).toMatch(/Copy ASCII/i);
  });

  it('does not describe a written slip as unwritable after print threw', () => {
    // `print-failed` = the document was written; the dialog did not open.
    expect(slipPrintFailureMessage('print-failed').title).not.toMatch(
      /could not be written/i,
    );
    expect(slipPrintFailureMessage('write-failed').title).toMatch(
      /could not be written/i,
    );
  });
});
