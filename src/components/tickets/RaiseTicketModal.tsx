import React, { useState, useEffect } from 'react';
import { X, Send, Paperclip, ShieldAlert, Sparkles } from 'lucide-react';
import { toast } from "sonner";
import type { TicketCategory, TicketPriority } from '@/types';
import { safeEvidenceUrl } from './TicketEvidence';

interface RaiseTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (ticketData: {
    title: string;
    category: TicketCategory;
    priority: TicketPriority;
    message: string;
    branchId: string;
    branchName?: string;
    targetTier?: 'branch' | 'brand_support' | 'developer_team';
    attachments?: string[];
    orderId?: string;
    customerPhone?: string;
  }) => Promise<void>;
  defaultBranchId?: string;
  defaultBranchName?: string;
  /**
   * Outlets the caller may file against. With a selector the operator picks the
   * REAL outlet (a brand-wide account has no branchIds, so it could never submit
   * at all; a multi-outlet owner was always filed against the first one).
   */
  branches?: Array<{ id: string; name: string }>;
  loading?: boolean;
}

export const RaiseTicketModal: React.FC<RaiseTicketModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
  // Loop 49/120: NO fallback branch — the old 'branch_surat_01' default
  // silently misrouted tickets from operators without branch context.
  defaultBranchId = '',
  defaultBranchName = '',
  branches = [],
  loading = false,
}) => {
  const [title, setTitle] = useState('');
  const [branchId, setBranchId] = useState(defaultBranchId);
  // The parent may change the default outlet (or open the modal for a different
  // one) while this component stays mounted; a stale selection would file the
  // ticket against the wrong outlet. Re-sync on open / prop change.
  useEffect(() => {
    if (isOpen) setBranchId(defaultBranchId);
  }, [isOpen, defaultBranchId]);
  const [category, setCategory] = useState<TicketCategory>('wrong_item' as any);
  const [priority, setPriority] = useState<TicketPriority>('high');
  const [targetTier, setTargetTier] = useState<'branch' | 'brand_support' | 'developer_team'>('branch');
  const [message, setMessage] = useState('');
  const [orderId, setOrderId] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [attachmentUrl, setAttachmentUrl] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  if (!isOpen) return null;

  // Category templates only — never prefill fabricated customer names, payment
  // references, order ids or rupee amounts into a live support ticket. Staff
  // replace the bracketed placeholders with the real order's facts.
  const presets = [
    {
      label: 'Missing Item in Delivery Bag',
      title: 'Missing item in delivery bag — [item name]',
      category: 'wrong_item' as TicketCategory,
      priority: 'high' as TicketPriority,
      tier: 'branch' as const,
      message:
        'Issue: An item was missing from the delivery bag.\nOrder ID: [enter order ID]\nCustomer name / phone: [enter customer details]\nMissing item(s): [enter item name(s)]\nCustomer request (refund or replacement, with amount if stated): [enter request]\nPacking / sealing check notes: [enter notes]',
    },
    {
      label: 'UPI Paid but Order Pending (API Timeout)',
      title: 'Online payment debited but order pending — [order ID]',
      category: 'payment_refund' as TicketCategory,
      priority: 'urgent' as TicketPriority,
      tier: 'developer_team' as const,
      message:
        'Issue: Payment was deducted or marked captured, but the order was not confirmed.\nOrder ID: [enter order ID]\nPayment reference (if known): [enter payment reference]\nAmount debited: [enter amount]\nGateway / app error observed (if any): [enter error message or timeout]\nPOS / KOT print status: [enter what POS shows]',
    },
    {
      label: 'Thermal Printer 2 Driver Jammed',
      title: 'Kitchen thermal printer not printing KOT — [station]',
      category: 'hardware_printer' as TicketCategory,
      priority: 'urgent' as TicketPriority,
      tier: 'branch' as const,
      message:
        'Issue: Kitchen thermal printer is offline, jammed, or failing to print KOTs.\nPrinter / station location: [enter printer or station]\nAffected order ID(s): [enter order IDs]\nObserved symptom / error: [enter offline, paper jam, driver error, etc.]\nOrders accumulating in KDS without paper KOT backup: [enter count / yes-no]',
    },
    {
      label: 'Delivery SLA Delay > 45 Mins',
      title: 'Delivery pickup / drop delayed — [order ID]',
      category: 'late_delivery' as any,
      priority: 'high' as TicketPriority,
      tier: 'brand_support' as const,
      message:
        'Issue: Courier pickup or delivery is running past the expected SLA.\nOrder ID: [enter order ID]\nCourier provider: [enter provider]\nDelay duration so far: [enter minutes]\nCustomer request: [enter cancellation, refund, or other request — do not promise compensation here]\nNotes: [enter details]',
    },
  ];

  const handleApplyPreset = (p: typeof presets[0]) => {
    setTitle(p.title);
    setCategory(p.category);
    setPriority(p.priority);
    setTargetTier(p.tier);
    setMessage(p.message);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!title.trim() || !message.trim()) {
      const msg = 'Please fill out the ticket summary and description';
      setFormError(msg);
      toast.error(msg);
      return;
    }
    if (!branchId) {
      const msg =
        branches.length > 0
          ? 'Select the outlet this ticket is about.'
          : 'No branch context — ask your manager to assign your outlet before raising tickets.';
      setFormError(msg);
      toast.error(msg);
      return;
    }
    // A pasted URL is untrusted input. Refuse at intake what the evidence
    // renderer must refuse on read, instead of storing a reference that every
    // staff member would only see as "could not be verified" (and that the
    // server rejects anyway).
    if (attachmentUrl.trim() && !safeEvidenceUrl(attachmentUrl)) {
      const msg =
        'Attachment reference could not be verified — paste a Firebase Storage download URL from this project (support-evidence/<customer>/<ticket>/<file>).';
      setFormError(msg);
      toast.error(msg);
      return;
    }

    await onSubmit({
      title: title.trim(),
      category,
      priority,
      targetTier,
      message: message.trim(),
      branchId,
      branchName: branches.find((branch) => branch.id === branchId)?.name || defaultBranchName,
      attachments: attachmentUrl.trim() ? [attachmentUrl.trim()] : [],
      ...(orderId.trim() ? { orderId: orderId.trim() } : {}),
      ...(customerPhone.trim() ? { customerPhone: customerPhone.trim() } : {}),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto p-4 bg-black/80 backdrop-blur-sm select-none"
      style={{
        // Fixed overlays sit outside #root's bottom inset. max() avoids
        // stacking the fallback 1rem on top of the device inset.
        paddingTop: "max(1rem, env(safe-area-inset-top, 0px))",
        paddingBottom: "max(1rem, env(safe-area-inset-bottom, 0px))",
      }}
    >
      <div className="bg-surface border border-border rounded-2xl w-full max-w-xl max-h-full flex flex-col overflow-hidden shadow-2xl text-white">
        {/* Header */}
        <div className="p-5 border-b border-border flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2 rounded-xl bg-rose-950/60 text-rose-400 border border-rose-800/40">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">Raise Support Incident Ticket</h2>
              <p className="text-xs text-zinc-400">
                Dispatches immediately to Branch Managers, Brand Support, or Developer Team
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-surface-hover cursor-pointer"
           aria-label="Close" type="button">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Quick Scenario Presets */}
        <div className="px-5 pt-4 pb-2 bg-bg border-b border-border">
          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1 mb-2">
            <Sparkles className="w-3 h-3 text-accent-light" />
            <span>Quick Scenario Templates (Fill &amp; Replace Bracketed Fields)</span>
          </span>
          <div className="grid grid-cols-2 gap-2">
            {presets.map((p, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => handleApplyPreset(p)}
                className="p-2 text-left bg-surface hover:bg-surface-hover border border-border hover:border-accent/60 rounded-xl transition-all cursor-pointer"
              >
                <div className="text-[11px] font-bold text-zinc-200 truncate">{p.label}</div>
                <div className="text-[9px] text-zinc-400 font-mono">
                  {p.tier === 'developer_team' ? 'Tier 3 (Dev)' : p.tier === 'brand_support' ? 'Tier 2 (Brand)' : 'Tier 1 (Branch)'}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 flex-1 min-h-0 overflow-y-auto">
          {formError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-950/60 border border-rose-800/60 text-rose-300 text-xs">{formError}</div>
          )}
          {branches.length > 0 && (
            <div>
              <label htmlFor="raise-ticket-outlet" className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Outlet this ticket is about <span className="text-accent-light">*</span>
              </label>
              <select
                id="raise-ticket-outlet"
                required
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="min-h-11 w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              >
                <option value="">Select outlet…</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Issue Summary / Headline <span className="text-accent-light">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Missing Fries in Delivery Bag"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as TicketCategory)}
                className="w-full px-3 py-2 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              >
                <option value="wrong_item">Missing / Wrong Item</option>
                <option value="payment_refund">Payment / Refund Issue</option>
                <option value="pos_sync">POS / Petpooja Discrepancy</option>
                <option value="hardware_printer">Kitchen Thermal Printer</option>
                <option value="late_delivery">Delivery SLA Delay</option>
                <option value="app_bug">Mobile / Web App Bug</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Initial Escalation Tier</label>
              <select
                value={targetTier}
                onChange={(e) => setTargetTier(e.target.value as any)}
                className="w-full px-3 py-2 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              >
                <option value="branch">Tier 1 (Branch Manager)</option>
                <option value="brand_support">Tier 2 (Brand Support)</option>
                <option value="developer_team">Tier 3 (Developer Team)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TicketPriority)}
                className="w-full px-3 py-2 text-xs bg-bg border border-border rounded-xl text-white focus:outline-none focus:border-accent"
              >
                <option value="urgent">Urgent (Operations Blocked)</option>
                <option value="high">High (Impacting Customer)</option>
                <option value="medium">Medium (General Dispute)</option>
                <option value="low">Low (Minor Inquiry)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Detailed Description & Diagnostics <span className="text-accent-light">*</span>
            </label>
            <textarea
              required
              rows={3}
              placeholder="Describe the incident, error code, customer phone or order ID..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Order ID (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. ord_901"
                value={orderId}
                onChange={(e) => setOrderId(e.target.value)}
                className="w-full px-3.5 py-2.5 text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                Customer Phone (Optional)
              </label>
              <input
                type="tel"
                placeholder="e.g. +91 98251 12345"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                className="w-full px-3.5 py-2 text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
              Attachment / Screenshot URL (Optional)
            </label>
            <div className="relative">
              <Paperclip className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="https://firebasestorage.googleapis.com/v0/b/.../o/support-evidence%2F..."
                value={attachmentUrl}
                onChange={(e) => setAttachmentUrl(e.target.value)}
                className="w-full pl-9 pr-3 py-2 text-xs bg-bg border border-border rounded-xl text-white placeholder-zinc-500 focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          {/* Footer */}
          <div className="pt-3 flex items-center justify-end space-x-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-surface-hover text-zinc-300 hover:text-white cursor-pointer"
             aria-label="Close">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 text-xs font-bold rounded-xl bg-accent hover:bg-accent-hover text-white disabled:opacity-50 flex items-center space-x-1.5 shadow-md cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>{loading ? 'Submitting...' : 'Dispatch Ticket'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default RaiseTicketModal;
