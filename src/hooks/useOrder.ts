import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { db } from '@/config/firebase';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import type { Order, OrderStatus } from '@/types';
import { normalizeOrderDoc } from '@/utils/orderContract';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';
import { logger } from '@/core/logging/logger';
import { isStaleOrderConflict } from '@/utils/orderConflict';
import { toast } from 'sonner';

function notifyMutationError(action: string) {
  return (err: unknown) => {
    const message = err instanceof Error ? err.message : 'Order update failed with no details.';
    console.error(`[useOrder] ${action} failed:`, err);
    toast.error(`${action} failed`, { description: message });
  };
}

export function useOrder(orderId: string) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!orderId) return;
    const orderRef = doc(db, 'orders', orderId);
    const unsubscribe = onSnapshot(
      orderRef,
      (snapshot) => {
        if (snapshot.exists()) {
          const liveOrder = normalizeOrderDoc(snapshot.id, snapshot.data() as Record<string, any>);
          queryClient.setQueryData(['order', orderId], liveOrder);
        }
      },
      (err) => {
        // A dead listener looks exactly like an idle order — surface it.
        logger.warn('useOrder listener stalled', { orderId, message: (err as any)?.message });
        toast.error('Live order updates stalled — reopen the order', {
          description: (err as any)?.message,
        });
      }
    );
    return () => unsubscribe();
  }, [orderId, queryClient]);

  const { data: order, isLoading, error } = useQuery<Order>({
    queryKey: ['order', orderId],
    queryFn: async () => {
      const orderRef = doc(db, 'orders', orderId);
      const orderSnap = await getDoc(orderRef);

      if (!orderSnap.exists()) {
        throw new Error('Order not found');
      }

      return normalizeOrderDoc(orderSnap.id, orderSnap.data() as Record<string, any>);
    },
    enabled: !!orderId,
  });


  const updateStatus = useMutation({
    mutationFn: async ({
      status,
      cancellationReason,
      expectedStatus,
    }: {
      status: OrderStatus;
      cancellationReason?: string;
      /** The status the screen currently shows — lost-update precondition. */
      expectedStatus?: OrderStatus;
    }) => {
      // Server-side bump (POST /orders/bumpStatus): branch-checked write.
      // expectedStatus carries what this screen believes the order is in;
      // transaction-side lost-update enforcement is owned by the backend
      // lane — the client only sends the value.
      await partnerFunctionsApi.bumpOrderStatus({
        orderId,
        status,
        ...(expectedStatus ? { expectedStatus } : {}),
        ...(cancellationReason ? { cancellationReason } : {}),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['order', orderId] });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: (error) => {
      // Stale screen (409 conflict): refresh the single order and board feed so
      // staff see the server's current status. Toast stays single-sourced here
      // (callers must not emit a second generic status-update toast).
      if (isStaleOrderConflict(error)) {
        queryClient.invalidateQueries({ queryKey: ['order', orderId] });
        queryClient.invalidateQueries({ queryKey: ['orders'] });
      }
      notifyMutationError('Status update')(error);
    },
  });

  const pushToPetpooja = useMutation({
    mutationFn: async () => {
      return await partnerFunctionsApi.pushOrderToPetpooja(orderId);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['order', orderId] });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
    onError: notifyMutationError('Petpooja KOT push'),
  });

  return {
    order,
    isLoading,
    error,
    updateStatus,
    pushToPetpooja,
  };
}
