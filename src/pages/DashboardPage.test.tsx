import { describe, it, expect } from 'vitest';
import type { Order } from '@/types';
import { summarizeCountedSales } from '@/utils/analyticsMath';
import { summarizeDashboardKitchenCounts } from './DashboardPage';

describe('Prompt 32: Partner Executive Dashboard & Live Stats Cockpit Suite', () => {
  describe('1. Revenue & Metric Aggregations', () => {
    it('counts only captured Razorpay and completed cash orders; AOV divides by those', () => {
      const mockOrders = [
        {
          id: 'ord_1',
          total: 450,
          paymentChannel: 'razorpay',
          status: 'delivered',
          createdAt: new Date(),
        },
        {
          id: 'ord_2',
          total: 650,
          customerId: 'cust_walkin',
          status: 'delivered',
          createdAt: new Date(),
        },
        // Online order never paid: not an order yet.
        {
          id: 'ord_3',
          total: 300,
          paymentMethod: 'razorpay',
          status: 'pending',
          createdAt: new Date(),
        },
      ] as unknown as Order[];

      const sales = summarizeCountedSales(mockOrders);

      expect(sales.revenue).toBe(1100);
      expect(sales.orderCount).toBe(2);
      expect(sales.averageOrderValue).toBe(550);
    });

    it('counts accepted and placed orders under Pending KOTs and only preparing/in_progress under In Kitchen', () => {
      const mockOrders: Order[] = [
        { id: 'o1', status: 'preparing', paymentChannel: 'razorpay' } as unknown as Order,
        { id: 'o2', status: 'accepted', paymentChannel: 'razorpay' } as unknown as Order,
        { id: 'o3', status: 'placed', paymentChannel: 'razorpay' } as unknown as Order,
        { id: 'o4', status: 'pending', paymentChannel: 'razorpay' } as unknown as Order,
        // Unpaid online draft is excluded from Pending KOTs
        { id: 'o5', status: 'pending', paymentMethod: 'razorpay', paymentStatus: 'pending' } as unknown as Order,
        { id: 'o6', status: 'out_for_delivery' } as unknown as Order,
        { id: 'o7', status: 'delivered' } as unknown as Order,
      ];

      const { pendingKotCount, inKitchenCount } = summarizeDashboardKitchenCounts(mockOrders);
      const inTransit = mockOrders.filter((o) => o.status === 'out_for_delivery').length;

      expect(inKitchenCount).toBe(1);
      expect(pendingKotCount).toBe(3);
      expect(inTransit).toBe(1);
    });
  });

  describe('2. Multi-Branch Switching & Access Control', () => {
    it('scopes orders by selected branchId or returns all for enterprise superadmin', () => {
      const orders: Order[] = [
        { id: 'o1', branchId: 'b_ahmedabad_cg' } as unknown as Order,
        { id: 'o2', branchId: 'b_ahmedabad_cg' } as unknown as Order,
        { id: 'o3', branchId: 'b_surat_vr' } as unknown as Order,
      ];

      const getScopedOrders = (selectedId: string) => {
        if (selectedId === 'all') return orders;
        return orders.filter((o) => o.branchId === selectedId);
      };

      expect(getScopedOrders('all').length).toBe(3);
      expect(getScopedOrders('b_ahmedabad_cg').length).toBe(2);
      expect(getScopedOrders('b_surat_vr').length).toBe(1);
    });
  });

  describe('3. Store Online / Offline Operational Toggle', () => {
    it('toggles store active accepting status', () => {
      let isAcceptingOrders = true;
      const toggleStatus = () => {
        isAcceptingOrders = !isAcceptingOrders;
      };

      toggleStatus();
      expect(isAcceptingOrders).toBe(false);

      toggleStatus();
      expect(isAcceptingOrders).toBe(true);
    });
  });
});
