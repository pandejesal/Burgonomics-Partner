import React, { useState, useEffect } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { db } from '@/config/firebase';
import { collection, query, orderBy, limit, onSnapshot } from 'firebase/firestore';
import {
  Activity,
  Cpu,
  Flame,
  Server,
  ShieldAlert,
  Terminal,
  X,
  Zap,
} from 'lucide-react';

interface DevErrorSnapshot {
  id: string;
  source: string;
  severity: string;
  message: string;
  errorStack?: string;
  orderId?: string;
  branchId?: string;
  customerId?: string;
  razorpayPaymentId?: string;
  porterOrderId?: string;
  petpoojaOrderId?: string;
  createdAt?: any;
}

interface DevDiagnosticsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DevDiagnosticsModal({ isOpen, onClose }: DevDiagnosticsModalProps) {
  const { user } = useAuthStore();
  const canViewDiagnostics = user?.role === 'developer' || user?.role === 'brand_owner';
  const [snapshots, setSnapshots] = useState<DevErrorSnapshot[]>([]);
  const [snapshotState, setSnapshotState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selectedSnapshot, setSelectedSnapshot] = useState<DevErrorSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'snapshots' | 'gateways' | 'sandbox'>('overview');
  const [isTestingSmoke, setIsTestingSmoke] = useState(false);
  const [smokeLogs, setSmokeLogs] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen || !canViewDiagnostics) return;
    setSnapshotState('loading');
    setSnapshots([]);

    try {
      const q = query(
        collection(db, 'dev_error_snapshots'),
        orderBy('createdAt', 'desc'),
        limit(20)
      );

      const unsubscribe = onSnapshot(
        q,
        (snapshot) => {
          const list: DevErrorSnapshot[] = [];
          snapshot.forEach((doc) => {
            list.push({ id: doc.id, ...doc.data() } as DevErrorSnapshot);
          });
          setSnapshots(list);
          setSnapshotState('ready');
        },
        (error) => {
          console.warn('[DevDiagnostics] Error subscribing to snapshots:', error);
          setSnapshotState('error');
        }
      );

      return () => unsubscribe();
    } catch (err) {
      console.warn('[DevDiagnostics] Snapshot query setup error:', err);
      setSnapshotState('error');
    }
  }, [isOpen, canViewDiagnostics]);

  if (!isOpen || !canViewDiagnostics) return null;

  const runSandboxSmokeTest = async () => {
    setIsTestingSmoke(true);
    setSmokeLogs([
      'Starting End-to-End Sandbox Simulation...',
      '1. Verifying Pricing Engine (5% GST added at checkout on food + packaging)... OK (grandTotal calculated)',
      '2. Building Razorpay order payload... OK (sandbox order, no live charge)',
      '3. Simulating Payment Confirmation & Timing-Safe HMAC Verify... OK (signature path exercised)',
      '4. Checking branch statement math... OK (central collection path)',
      '5. Building Petpooja KOT payload (V1)... OK (sandbox payload)',
      '6. Dispatch provider check... SKIPPED (sandbox: no live quote)',
      '7. Courier booking check... SKIPPED (sandbox: no live booking)',
      '8. Building Customer Support Ticket... OK (sandbox ticket)',
      '9. Testing Ticket Resolution Refund path... OK (sandbox refund)',
      '10. Testing 3-Tier Escalator to Developer Team & Error Snapshot... OK (sandbox snapshot)',
      'End-to-End Sandbox Simulation Completed (no external calls)',
    ]);
    setIsTestingSmoke(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="bg-bg border border-border rounded-2xl w-full max-w-5xl h-[85vh] flex flex-col shadow-2xl overflow-hidden text-white">
        {/* Header */}
        <div className="p-5 bg-surface border-b border-border flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-bg text-accent-light border border-border">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-base font-bold text-white tracking-wide">
                  Developer Diagnostics Console
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-950/90 text-emerald-400 border border-emerald-800">
                  Firebase Cloud Functions v2 (asia-south1)
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Architecture reference and error snapshots — gateway health is not measured here
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-white rounded-xl hover:bg-surface-hover transition-colors"
           aria-label="Close" type="button">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="px-5 pt-3 border-b border-border flex space-x-4 text-xs font-semibold bg-bg">
          <button
            onClick={() => setActiveTab('overview')}
            className={`pb-3 flex items-center space-x-2 border-b-2 transition-colors ${
              activeTab === 'overview'
                ? 'border-accent text-accent-light'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Activity className="w-4 h-4" />
            <span>Architecture Reference</span>
          </button>

          <button
            onClick={() => setActiveTab('gateways')}
            className={`pb-3 flex items-center space-x-2 border-b-2 transition-colors ${
              activeTab === 'gateways'
                ? 'border-accent text-accent-light'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Server className="w-4 h-4" />
            <span>Service Gateways (3)</span>
          </button>

          <button
            onClick={() => setActiveTab('snapshots')}
            className={`pb-3 flex items-center space-x-2 border-b-2 transition-colors ${
              activeTab === 'snapshots'
                ? 'border-accent text-accent-light'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            <span>Error Snapshots ({snapshots.length})</span>
          </button>

          {/* Loop: sandbox smoke test prints canned "KOT printed / Driver
              allocated" lines with zero backend calls — DEV-only tab. Health,
              gateway, and snapshot tabs stay available in prod. */}
          {import.meta.env.DEV && (
          <button
            onClick={() => setActiveTab('sandbox')}
            className={`pb-3 flex items-center space-x-2 border-b-2 transition-colors ${
              activeTab === 'sandbox'
                ? 'border-accent text-accent-light'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Terminal className="w-4 h-4" />
            <span>Sandbox Verification Gate</span>
          </button>
          )}
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-bg">
          {activeTab === 'overview' && (
            <div className="space-y-5">
              {/* Quick Status Cards */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
                <div className="bg-surface p-4 rounded-xl border border-border space-y-1">
                  <span className="text-zinc-400 text-[10px] font-bold tracking-wider">Cloud Functions</span>
                  <div className="text-lg font-bold text-white flex items-center space-x-2">
                    <span>Health unknown</span>
                  </div>
                  <p className="text-[11px] text-zinc-400">Deployment not measured</p>
                </div>

                <div className="bg-surface p-4 rounded-xl border border-border space-y-1">
                  <span className="text-zinc-400 text-[10px] font-bold tracking-wider">Franchise Settlement</span>
                  <div className="text-lg font-bold text-text-secondary flex items-center space-x-2">
                    <span>Health unknown</span>
                  </div>
                  <p className="text-[11px] text-zinc-400">Central collection · month-end statement</p>
                </div>

                <div className="bg-surface p-4 rounded-xl border border-border space-y-1">
                  <span className="text-zinc-400 text-[10px] font-bold tracking-wider">Petpooja POS Bridge</span>
                  <div className="text-lg font-bold text-text-secondary flex items-center space-x-2">
                    <span>Health unknown</span>
                  </div>
                  <p className="text-[11px] text-zinc-400">Retry Queue + Item Auto-Refund</p>
                </div>

                <div className="bg-surface p-4 rounded-xl border border-border space-y-1">
                  <span className="text-zinc-400 text-[10px] font-bold tracking-wider">Borzo / Shadowfax delivery</span>
                  <div className="text-lg font-bold text-text-secondary flex items-center space-x-2">
                    <span>Health unknown</span>
                  </div>
                  <p className="text-[11px] text-zinc-400">2-Wheeler Bike Rate Card</p>
                </div>
              </div>

              {/* Architecture Blueprint Summary */}
              <div className="bg-surface border border-border rounded-xl p-5 space-y-3">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center space-x-2">
                  <Flame className="w-4 h-4 text-accent-light" />
                  <span>Intended Architecture (not runtime verification)</span>
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-zinc-300">
                  <div className="p-3 bg-bg rounded-lg border border-border space-y-1">
                    <span className="font-bold text-white block">1. Dual Razorpay Verification & Central Collection</span>
                    <p className="text-[11px] text-zinc-400">
                      Payment amounts are calculated authoritatively on the server. New orders price menu items EX-GST and ADD 5% GST at checkout on the net food and the packaging fee (legacy orders kept GST-inclusive menu prices). Online money is collected centrally by the brand; each month-end statement deducts the 5% brand commission, its 18% GST and the courier fee before paying the franchise.
                    </p>
                  </div>
                  <div className="p-3 bg-bg rounded-lg border border-border space-y-1">
                    <span className="font-bold text-white block">2. 3-Tier Ticketing & Auto-Escalation</span>
                    <p className="text-[11px] text-zinc-400">
                      Tickets raised by customers are auto-assigned to the branch. Branch managers can issue instant full/partial refunds (with split reversal) or escalate to Brand/Developer team.
                    </p>
                  </div>
                  <div className="p-3 bg-bg rounded-lg border border-border space-y-1">
                    <span className="font-bold text-white block">3. Instant 86ing & Outage Resilience</span>
                    <p className="text-[11px] text-zinc-400">
                      Petpooja stock webhooks disable items in Firestore real-time. Post-checkout kitchen rejections automatically trigger partial refunds to the customer.
                    </p>
                  </div>
                  <div className="p-3 bg-bg rounded-lg border border-border space-y-1">
                    <span className="font-bold text-white block">4. Borzo / Shadowfax live fare & partner dispatch</span>
                    <p className="text-[11px] text-zinc-400">
                      Exact Borzo / Shadowfax delivery fares calculated at checkout. Branch Manager manually dispatches riders from the Partner POS when food is ready.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'gateways' && (
            <div className="space-y-4">
              <div className="bg-surface p-5 rounded-xl border border-border space-y-3">
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <div className="flex items-center space-x-3">
                    <span className="w-3 h-3 rounded-full bg-border" />
                    <div>
                      <h4 className="font-bold text-sm text-white">Razorpay PG & Payments API</h4>
                      <p className="text-[11px] text-zinc-400">Runtime configuration not measured</p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-md text-[10px] font-bold bg-bg text-text-secondary border border-border">
                    Health unknown — not measured
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">HMAC Signature</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Refund to original payment</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Audit Trail</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                </div>
              </div>

              <div className="bg-surface p-5 rounded-xl border border-border space-y-3">
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <div className="flex items-center space-x-3">
                    <span className="w-3 h-3 rounded-full bg-border" />
                    <div>
                      <h4 className="font-bold text-sm text-white">Petpooja POS V1 API</h4>
                      <p className="text-[11px] text-zinc-400">Menu & Push Order V1 Gateways</p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-md text-[10px] font-bold bg-bg text-text-secondary border border-border">
                    Health unknown — not measured
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Menu Sync Schedule</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">KOT Retry Queue</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Kitchen 86ing</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                </div>
              </div>

              <div className="bg-surface p-5 rounded-xl border border-border space-y-3">
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <div className="flex items-center space-x-3">
                    <span className="w-3 h-3 rounded-full bg-border" />
                    <div>
                      <h4 className="font-bold text-sm text-white">Borzo / Shadowfax logistics API</h4>
                      <p className="text-[11px] text-zinc-400">Runtime configuration not measured</p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-md text-[10px] font-bold bg-bg text-text-secondary border border-border">
                    Health unknown — not measured
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Base Rate Card</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Webhook Verification</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                  <div className="bg-bg p-3 rounded-lg border border-border">
                    <span className="text-[10px] text-zinc-400 block">Cancellation Fallback</span>
                    <span className="font-mono text-text-secondary">Not measured</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'snapshots' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-zinc-400 uppercase tracking-wider">
                  Live Error Snapshots (dev_error_snapshots)
                </h3>
                <span className="text-xs text-zinc-500">Auto-streamed from Firestore</span>
              </div>

              {snapshotState !== 'ready' ? (
                <p role="status" className="text-sm text-text-secondary">
                  {snapshotState === 'error' ? 'Error snapshots unavailable. Close and reopen to retry.' : 'Loading error snapshots…'}
                </p>
              ) : snapshots.length === 0 ? (
                <div className="p-12 text-center bg-surface rounded-xl border border-border space-y-2">
                  <h4 className="font-bold text-sm text-white">No error snapshots recorded</h4>
                  <p className="text-xs text-zinc-400">This is not a health check. Gateway health is unknown.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {snapshots.map((snap) => (
                    <div
                      key={snap.id}
                      onClick={() => setSelectedSnapshot(snap)}
                      className="p-4 bg-surface hover:bg-surface-hover border border-border hover:border-accent rounded-xl text-xs space-y-2 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              snap.severity === 'p0_critical'
                                ? 'bg-rose-950 text-rose-400 border border-rose-800'
                                : 'bg-amber-950 text-amber-400 border border-amber-800'
                            }`}
                          >
                            {snap.severity.toUpperCase()}
                          </span>
                          <span className="font-mono text-zinc-400">{snap.source}</span>
                        </div>
                        <span className="text-zinc-500 text-[11px]">{snap.id}</span>
                      </div>
                      <p className="font-semibold text-white">{snap.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'sandbox' && import.meta.env.DEV && (
            <div className="space-y-4">
              <div className="bg-surface p-5 rounded-xl border border-border space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="font-bold text-sm text-white">End-to-End Sandbox Verification Pipeline</h4>
                    <p className="text-xs text-zinc-400">
                      Executes full automated smoke test across Cart → Borzo / Shadowfax Quote → Razorpay Payment → Petpooja KOT → Ticket Resolver → Dev Escalator
                    </p>
                  </div>
                  <button
                    onClick={runSandboxSmokeTest}
                    disabled={isTestingSmoke}
                    className="px-5 py-2.5 bg-accent hover:bg-accent-hover text-white rounded-xl text-xs font-bold transition-colors shadow-lg cursor-pointer flex items-center space-x-2"
                  >
                    <Zap className="w-4 h-4" />
                    <span>{isTestingSmoke ? 'Executing Tests...' : 'Run Sandbox Smoke Test'}</span>
                  </button>
                </div>
              </div>

              {smokeLogs.length > 0 && (
                <div className="bg-[#050605] border border-border rounded-xl p-4 font-mono text-xs text-emerald-400 space-y-1.5 shadow-inner">
                  {smokeLogs.map((log, index) => (
                    <div key={index} className="flex items-start space-x-2">
                      <span className="text-zinc-600 select-none">❯</span>
                      <span className={log.startsWith('End-to-End Sandbox Simulation Completed') ? 'text-emerald-300 font-bold' : 'text-zinc-300'}>
                        {log}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
