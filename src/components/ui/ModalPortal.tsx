import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModalPortalProps {
  children: ReactNode;
}

/**
 * Mounts a modal as a direct child of `<body>` instead of inside the page
 * content.
 *
 * The KDS 86 drawer renders after `<main>`, so in DOM order every ticket sits
 * between the trigger and the dialog: assistive tech and Tab walk the whole
 * makeline first. A portal removes that ordering, and the shared
 * `useDialogFocusTrap` keeps Tab inside the dialog.
 *
 * Portals need a document, so a server / `renderToString` pass renders the
 * children inline rather than throwing.
 */
export function ModalPortal({ children }: ModalPortalProps) {
  if (typeof document === 'undefined') return <>{children}</>;
  return createPortal(children, document.body);
}

export default ModalPortal;
