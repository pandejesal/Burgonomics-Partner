import { useQuery } from '@tanstack/react-query';
import { db } from '@/config/firebase';
import { doc, getDoc, collection, query, where, getDocs, orderBy, limit } from 'firebase/firestore';
import type { Customer, Order } from '@/types';
import { normalizeOrderDoc } from '@/utils/orderContract';

/**
 * Newest-first window for one customer's order history. Both queries use
 * existing `(customerId, createdAt DESC)` / `(userId, createdAt DESC)`
 * composite indexes, so `limit` after `orderBy` needs no new index.
 */
export const CUSTOMER_RECENT_ORDERS_LIMIT = 100;

interface CustomerWithOrders extends Customer {
  orders: Order[];
  totalSpent: number;
  orderCount: number;
  /** True when either alias query filled its 100-row page, so older orders exist outside the loaded window. */
  recentOrdersCapped?: boolean;
}

export function useCustomer(customerId: string) {
  return useQuery<CustomerWithOrders>({
    queryKey: ['customer', customerId],
    queryFn: async () => {
      const customerRef = doc(db, 'customers', customerId);
      const customerSnap = await getDoc(customerRef);

      if (!customerSnap.exists()) {
        throw new Error('Customer not found');
      }

      const customerData = {
        id: customerSnap.id,
        ...customerSnap.data(),
      } as Customer;

      // Legacy orders carry `userId` instead of `customerId`; query BOTH (the
      // same dual-shape rule the CRM directory, rules and backend use) and
      // dedupe, otherwise a legacy customer's lifetime spend collapses to ₹0.
      const byId = new Map<string, any>();
      let recentOrdersCapped = false;
      for (const field of ["customerId", "userId"] as const) {
        const ordersSnap = await getDocs(
          query(
            collection(db, 'orders'),
            where(field, '==', customerId),
            orderBy('createdAt', 'desc'),
            limit(CUSTOMER_RECENT_ORDERS_LIMIT)
          )
        );
        if (ordersSnap.docs.length >= CUSTOMER_RECENT_ORDERS_LIMIT) {
          recentOrdersCapped = true;
        }
        for (const d of ordersSnap.docs) {
          if (!byId.has(d.id)) {
            byId.set(d.id, normalizeOrderDoc(d.id, d.data() as Record<string, any>));
          }
        }
      }
      const millis = (o: any): number => {
        const v = o?.createdAt;
        const t =
          typeof v === 'string'
            ? Date.parse(v)
            : typeof v?.toMillis === 'function'
              ? v.toMillis()
              : Number(v);
        return Number.isFinite(t) ? t : 0;
      };
      const orders = Array.from(byId.values())
        .sort((a, b) => millis(b) - millis(a))
        .slice(0, CUSTOMER_RECENT_ORDERS_LIMIT);

      return {
        ...customerData,
        orders,
        totalSpent: orders.reduce((sum, o) => sum + (o.total || 0), 0),
        orderCount: orders.length,
        recentOrdersCapped,
      };
    },
    enabled: !!customerId,
  });
}
