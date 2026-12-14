import { MessageCircle, Phone } from 'lucide-react';
import { isSafeTelNumber, toWhatsAppNumber } from '@/utils/urlSafety';

interface CustomerContactActionsProps {
  phone?: string | null;
}

/**
 * One-tap contact for the customer, rendered only for numbers that can
 * actually be dialled or messaged.
 *
 * A blank number used to produce a dead `tel:` link and a `wa.me` link with no
 * country code; a bare 10-digit Indian number opened WhatsApp for a stranger.
 * isSafeTelNumber gates the call, toWhatsAppNumber applies the 91 prefix.
 */
export function CustomerContactActions({ phone }: CustomerContactActionsProps) {
  const raw = (phone ?? '').trim();
  const callable = isSafeTelNumber(raw) ? raw : null;
  const whatsApp = toWhatsAppNumber(raw);
  if (!callable && !whatsApp) return null;

  return (
    <div className="grid grid-cols-2 gap-2 pt-1">
      {callable && (
        <a
          href={`tel:${callable}`}
          className="min-h-11 py-2 px-3 rounded-xl bg-neutral-950 hover:bg-neutral-800 border border-neutral-700 text-neutral-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
        >
          <Phone className="w-3.5 h-3.5 text-emerald-400" />
          <span>Call Client</span>
        </a>
      )}

      {whatsApp && (
        <a
          href={`https://wa.me/${whatsApp}`}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-11 py-2 px-3 rounded-xl bg-emerald-950/60 hover:bg-emerald-900 border border-emerald-800/60 text-emerald-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
        >
          <MessageCircle className="w-3.5 h-3.5" />
          <span>WhatsApp</span>
        </a>
      )}
    </div>
  );
}

export default CustomerContactActions;
