import React, { useState, useMemo, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useOrders, aliasStoreDegradedNotice } from '@/hooks/useOrders';
import { useAuthStore } from '@/stores/authStore';
import { canCreateWalkInOrders } from '@/core/auth/routePolicy';
import { exportToCsv } from '@/utils/exportCsv';
import {
  OrderFiltersBar,
  OrderTableList,
  ManualOrderCreateModal,
  KOTPrintPreview,
} from '@/features/orders';
import { useQueryClient } from '@tanstack/react-query';
import { partnerFunctionsApi } from '@/services/partnerFunctionsApi';
import { orderPaymentChannel } from '@/utils/analyticsMath';
import { orderWindowTruncationNotice } from '@/utils/orderWindow';
import { walkInPaymentNotice } from '@/utils/orderContract';
import type { PaymentFilter } from '@/features/orders/components/OrderFiltersBar';
import {
  ChefHat,
  Download,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Order, OrderStatus, OrderType } from '@/types';

export function OrdersPage() {
  const { user } = useAuthStore();
  // Rules admit a walk-in create only for branch_owner/branch_staff.
  const canCreateWalkInOrder = canCreateWalkInOrders(user?.role);

  // Filters/search live in the URL so a detail round-trip (open an order,
  // Android BACK) restores them exactly. Values are validated against the
  // known vocabularies — a forged param falls back to 'all', never a crash.
  const [searchParams, setSearchParams] = useSearchParams();
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const raw = searchParams.get(key);
    return raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
  };
  const channelFilter = pick<OrderType | 'all'>('channel', ['all', 'delivery', 'takeaway', 'dinein'] as OrderType[], 'all');
  const paymentFilter = pick<PaymentFilter>('payment', ['all', 'razorpay', 'cash', 'unpaid'], 'all');
  const statusFilter = pick<OrderStatus | 'all'>(
    'status',
    ['all', 'pending', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'cancelled', 'quarantine'] as OrderStatus[],
    'all',
  );
  const dateRange = pick<'today' | 'week' | 'month' | 'all'>('range', ['today', 'week', 'month', 'all'], 'all');
  const searchQuery = searchParams.get('q') ?? '';

  const setParam = useCallback(
    (key: string, value: string, fallback: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === fallback || value === '') next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setChannelFilter = useCallback((v: OrderType | 'all') => setParam('channel', v, 'all'), [setParam]);
  const setPaymentFilter = useCallback((v: PaymentFilter) => setParam('payment', v, 'all'), [setParam]);
  const setStatusFilter = useCallback((v: OrderStatus | 'all') => setParam('status', v, 'all'), [setParam]);
  const setDateRange = useCallback(
    (v: 'today' | 'week' | 'month' | 'all') => setParam('range', v, 'all'),
    [setParam],
  );
  const setSearchQuery = useCallback((v: string) => setParam('q', v, ''), [setParam]);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [printOrder, setPrintOrder] = useState<Order | null>(null);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const { orders = [], isLoading, error: ordersError, refetch: refetchOrders, windowCapped, aliasStoreDegraded, aliasStoreError } = useOrders({
    status: statusFilter,
    dateRange,
  });

  // Filtered orders computation
  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      // 1. Channel Filter
      if (channelFilter !== 'all' && o.orderType !== channelFilter) {
        return false;
      }

      // 1b. Payment stream (only the server marker proves Razorpay). Counter
      // UPI is money collected at the store, so it belongs under "Cash & counter".
      if (paymentFilter !== 'all') {
        const stream = orderPaymentChannel(o);
        const matches =
          stream === paymentFilter ||
          (paymentFilter === 'cash' && stream === 'counterUpi');
        if (!matches) return false;
      }

      // 2. Status Filter
      if (statusFilter !== 'all' && o.status !== statusFilter) {
        return false;
      }

      // 3. Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        // Legacy docs may store the code as a number — String() avoids a
        // .toLowerCase() crash that would blank the whole board.
        const shortCode = String((o as any).shortCode || (o as any).orderNumber || o.id || '');
        const matchesId =
          shortCode.toLowerCase().includes(q) || String(o.id || '').toLowerCase().includes(q);
        const matchesCustomer = (o.customerName || '').toLowerCase().includes(q);
        // Phones arrive formatted (+91 98251-12345); compare digit-only forms
        // so a typed 10-digit number still finds the order.
        const queryDigits = q.replace(/\D/g, '');
        const phoneDigits = String(o.customerPhone || '').replace(/\D/g, '');
        const matchesPhone =
          queryDigits.length > 0
            ? phoneDigits.includes(queryDigits)
            : (o.customerPhone || '').toLowerCase().includes(q);
        const matchesBranch = (o.branchName || '').toLowerCase().includes(q);

        if (!matchesId && !matchesCustomer && !matchesPhone && !matchesBranch) {
          return false;
        }
      }

      return true;
    });
  }, [orders, channelFilter, paymentFilter, statusFilter, searchQuery]);

  // Bulk export is a manager/brand tool: kitchen staff never see it, and
  // customer phone numbers only leave the device for brand/developer roles.
  const canExportOrders =
    user?.role === 'brand_owner' ||
    user?.role === 'developer' ||
    user?.role === 'support' ||
    user?.role === 'regional_manager' ||
    user?.role === 'branch_owner';
  const canExportPhone =
    user?.role === 'brand_owner' || user?.role === 'developer';

  const handleExportCsv = () => {
    if (!canExportOrders) return;
    exportToCsv('Burgonomics_Live_Orders_Report', filteredOrders, [
      { header: 'Order ID', accessor: (o) => (o as any).shortCode || o.id },
      { header: 'Customer Name', accessor: (o) => o.customerName },
      ...(canExportPhone
        ? [{ header: 'Customer Phone', accessor: (o: Order) => o.customerPhone }]
        : []),
      { header: 'Branch', accessor: (o) => o.branchName || o.branchId },
      { header: 'City', accessor: (o) => o.city || 'N/A' },
      { header: 'Order Type', accessor: (o) => o.orderType },
      { header: 'Status', accessor: (o) => o.status },
      { header: 'Payment Method', accessor: (o) => o.paymentMethod },
      { header: 'Payment Stream', accessor: (o) => orderPaymentChannel(o) },
      { header: 'Payment Status', accessor: (o) => o.paymentStatus },
      { header: 'Subtotal (INR)', accessor: (o) => o.subtotal },
      { header: 'Tax (INR)', accessor: (o) => o.tax },
      { header: 'Delivery Fee (INR)', accessor: (o) => o.deliveryFee },
      { header: 'Total (INR)', accessor: (o) => o.total },
      { header: 'Petpooja POS ID', accessor: (o) => o.petpoojaOrderId || 'N/A' },
      // Absence is not proof of sync: the POS state is server-owned and a
      // just-created walk-in order has no state until orderPush writes it.
      { header: 'Petpooja Sync', accessor: (o) => o.petpoojaSyncStatus || 'pending' },
    ]);
  };

  // Row actions do REAL work: print opens the thermal-slip preview (which
  // prints), dispatch books a live Porter rider. The old handlers toasted
  // success and did nothing — orders sat in Ready while staff moved on.
  const handlePrintKot = (order: Order) => {
    setPrintOrder(order);
  };

  const handleDispatchPorter = async (orderId: string) => {
    if (dispatchingId) return;
    setDispatchingId(orderId);
    try {
      const staffName = user?.name || user?.email || 'Branch Staff';
      const res = await partnerFunctionsApi.bookPorterRider(orderId, staffName);
      toast.success(`Porter rider ${res.riderName} dispatched (${res.porterOrderId})`);
      queryClient.invalidateQueries({ queryKey: ['orders'] });
    } catch (err: any) {
      toast.error(err?.message || 'Porter dispatch failed — no rider was booked');
    } finally {
      setDispatchingId(null);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Top Operations Header */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-white tracking-wide flex flex-wrap items-center gap-2.5 min-w-0 max-w-full">
            <span>Live Orders & Petpooja Billing</span>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#0E4825] border border-emerald-500/40 text-emerald-300 font-bold">
              Updates every 30s
            </span>
          </h1>
          <p className="text-xs text-neutral-400">
            Customer order board. Petpooja is the billing authority — the POS badge above shows
            whether this outlet is linked and syncing.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Link
            to="/kds"
            className="flex min-h-11 items-center gap-2 px-4 py-2.5 bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 border border-emerald-500/40 rounded-xl font-bold text-xs transition-colors shadow-sm cursor-pointer"
          >
            <ChefHat className="w-4 h-4 text-emerald-300" />
            <span>Open Kitchen KDS</span>
          </Link>

          {canExportOrders && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="flex min-h-11 items-center gap-2 px-4 py-2.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 hover:text-white rounded-xl font-semibold text-xs transition-colors shadow-xs cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Export CSV</span>
            </button>
          )}
        </div>
      </div>

      {/* Multi-Filter & Search Bar */}
      <OrderFiltersBar
        channelFilter={channelFilter}
        onChannelChange={setChannelFilter}
        paymentFilter={paymentFilter}
        onPaymentChange={setPaymentFilter}
        statusFilter={statusFilter}
        onStatusChange={setStatusFilter}
        dateRange={dateRange}
        onDateRangeChange={setDateRange}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onOpenCreateModal={() => setIsCreateModalOpen(true)}
        canCreateWalkInOrder={canCreateWalkInOrder}
        totalCount={orders.length}
        filteredCount={filteredOrders.length}
      />

      {/* A capped page is not "all tickets": disclose it like KDS/Admin do. */}
      {orderWindowTruncationNotice(windowCapped) && (
        <p
          role="status"
          className="rounded-2xl border border-amber-500/40 bg-amber-950/40 px-4 py-2.5 text-[11px] font-semibold text-amber-200"
        >
          {orderWindowTruncationNotice(windowCapped)}
        </p>
      )}

      {/* Degraded alias read: direct orders shown, Delivery ones missing — say so. */}
      {aliasStoreDegradedNotice({ degraded: aliasStoreDegraded, error: aliasStoreError }) && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-500/40 bg-amber-950/40 px-4 py-2.5 text-[11px] font-semibold text-amber-200 flex flex-wrap items-center justify-between gap-3"
        >
          <span>{aliasStoreDegradedNotice({ degraded: aliasStoreDegraded, error: aliasStoreError })}</span>
          <button
            type="button"
            onClick={() => refetchOrders()}
            className="px-4 py-2 rounded-xl bg-[#0E4825] text-amber-200 font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Stream error is NOT an empty shift: distinct panel with Retry */}
      {ordersError && !isLoading && (
        <div role="alert" className="rounded-2xl border border-rose-500/50 bg-rose-950/60 p-4 text-xs font-bold text-rose-200 flex flex-wrap items-center justify-between gap-3">
          <span>Order stream failed — {ordersError.message || 'check connection and permissions.'}</span>
          <button
            type="button"
            onClick={() => refetchOrders()}
            className="px-4 py-2 rounded-xl bg-[#0E4825] text-emerald-300 font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* High-Contrast Data Table List */}
      <OrderTableList
        orders={filteredOrders}
        isLoading={isLoading}
        onPrintKot={handlePrintKot}
        onDispatchPorter={handleDispatchPorter}
        onClearFilters={() => {
          // ONE atomic reset: five sequential param setters would each
          // compute from the same pre-batch location and only the last
          // would survive the router's replace navigation.
          setSearchParams(new URLSearchParams(), { replace: true });
        }}
      />

      {/* Walk-in Order Creation Modal (branch roles only) */}
      {canCreateWalkInOrder && (
        <ManualOrderCreateModal
          isOpen={isCreateModalOpen}
          onClose={() => setIsCreateModalOpen(false)}
          onOrderCreated={(receipt) => {
            // Name the REAL outlet the server booked the sale to. An older
            // backend may omit it; the id is still honest, a guess is not.
            const where = receipt.branchName || receipt.branchId;
            // Counter-UPI returns paymentStatus 'completed' at runtime —
            // walkInPaymentNotice reads it instead of assuming pending.
            const paymentNotice = walkInPaymentNotice(receipt);
            toast.success(
              where
                ? `Order #${receipt.orderId} created for ${where}. ${paymentNotice}`
                : `Order #${receipt.orderId} created. ${paymentNotice}`,
            );
          }}
        />
      )}

      {/* Row-level KOT print (real preview → real print) */}
      {printOrder && (
        <KOTPrintPreview
          order={printOrder}
          isOpen={!!printOrder}
          onClose={() => setPrintOrder(null)}
        />
      )}
    </div>
  );
}

export default OrdersPage;
