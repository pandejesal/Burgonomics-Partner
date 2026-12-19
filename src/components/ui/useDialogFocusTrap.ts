import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

interface DialogFocusTrapOptions {
  /** Whether the dialog is currently mounted and visible. */
  active: boolean;
  /** Called on Escape. The caller decides whether closing is allowed. */
  onEscape?: () => void;
  /**
   * Control that receives focus when the dialog opens. Defaults to the first
   * focusable element, which suits most dialogs; a destructive confirm points
   * this at its safe action and the 86 drawer at its search field.
   */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Minimal modal a11y contract (A11Y-05): while `active`
 *  - focus moves into the dialog,
 *  - Tab / Shift+Tab wrap inside it instead of escaping to the page behind,
 *  - Escape invokes `onEscape`,
 *  - focus returns to the previously focused trigger on unmount/close.
 *
 * Returns the ref to attach to the dialog element. Deliberately does not
 * render anything or manage roles — those stay with each modal's markup.
 */
export function useDialogFocusTrap<T extends HTMLElement>({
  active,
  onEscape,
  initialFocusRef,
}: DialogFocusTrapOptions): RefObject<T | null> {
  const ref = useRef<T>(null);
  // Latest callback without re-running the effect on every parent render.
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    // The trap is a DOM contract: node-env harnesses (and SSR) have no
    // document to attach to, so there is nothing to trap.
    if (typeof document === 'undefined') return;
    const node = ref.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const focusables = (): HTMLElement[] =>
      node ? Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) : [];

    if (node) {
      const preferred = initialFocusRef?.current;
      const first = focusables()[0];
      (preferred ?? first ?? node).focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      // A nested dialog (confirm, receipt preview) owns focus while it is open.
      // This trap must not handle keys meant for the layer above it: Tab was
      // already guarded, and Escape must defer too or one press would close
      // both the nested dialog and the layer underneath.
      const activeEl = document.activeElement;
      const activeDialog =
        activeEl && typeof (activeEl as Element).closest === 'function'
          ? (activeEl as Element).closest('[role="dialog"]')
          : null;
      if (activeDialog && activeDialog !== node) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        onEscapeRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !node) return;

      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];

      if (!node.contains(activeEl)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && activeEl === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeEl === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // A nested dialog still owns focus: closing this layer must not yank
      // focus back to a trigger behind the modal that remains open.
      const activeEl = document.activeElement;
      const activeDialog =
        activeEl && typeof (activeEl as Element).closest === 'function'
          ? (activeEl as Element).closest('[role="dialog"]')
          : null;
      if (activeDialog && activeDialog !== node) return;
      previouslyFocused?.focus?.();
    };
  }, [active]);

  return ref;
}

export default useDialogFocusTrap;
