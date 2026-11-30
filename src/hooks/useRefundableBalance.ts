import { useQuery } from '@tanstack/react-query';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/config/firebase';
import { refundableBalance, type RefundableBalance } from '@/utils/refundValidation';

/**
 * E5 (session 20261129): the refundable remainder of the order a ticket is
 * about, read from the RAW order document (the normalized `Order` shape drops
 * the capture and ledger fields the server's cap uses).
 *
 * A failed or forbidden read yields `balance: null` with `unavailable: true` -
 * never a guessed number. The refund form then says the balance is unknown and
 * the server, which always has it, remains the enforcement point.
 */
export function useRefundableBalance(orderId: string | null | undefined): {
  balance: RefundableBalance | null;
  isLoading: boolean;
  unavailable: boolean;
} {
  const id = typeof orderId === 'string' ? orderId.trim() : '';
  const { data, isLoading, isError, isRefetchError } = useQuery({
    queryKey: ['order-refundable-balance', id],
    enabled: id.length > 0,
    queryFn: async () => {
      const snap = await getDoc(doc(db, 'orders', id));
      return snap.exists() ? refundableBalance(snap.data() as Record<string, unknown>) : null;
    },
    staleTime: 15_000,
  });
  const failed = isError || isRefetchError;
  return {
    balance: failed ? null : (data ?? null),
    isLoading: id.length > 0 && isLoading,
    unavailable: id.length === 0 || failed || (!isLoading && !data),
  };
}
