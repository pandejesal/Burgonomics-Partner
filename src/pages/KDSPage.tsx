import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import {
  AcousticChimePlayer,
  KDSAudioUnlockModal,
  KDSNewOrderAlert,
  KDSOrderCard,
  KDSQuick86Drawer,
  useKDSRealtimeStream,
} from '@/features/kds';
import { kds86BranchName, kdsOutletOptions, resolveKds86BranchId } from '@/features/kds/utils/kds86Outlet';
import { useBranches } from '@/hooks/useBranches';
import { useKeepAwake } from '@/features/kds/hooks/keepAwake';
import {
  isKDSAudioMuted,
  setKDSAudioMuted,
  unlockKDSAudio,
  isKDSAudioUnlocked,
  refreshKDSAudioUnlocked,
  acknowledgeKDSAlarm,
  syncKDSAlarmState,
  getKDSAlarmAcknowledgeState,
  subscribeKDSAlarmAcknowledge,
} from '@/utils/kdsAudio';
import { isGlobalRole, scopeTruncationNotice } from '@/utils/branchScope';
import { canWriteOrderStatusRole } from '@/features/orders/orderWriteRoles';
import { orderRef } from '@/features/orders/utils/orderRef';
import {
  deriveKdsColumnState,
  formatKdsDataAge,
  type KdsColumnState,
} from '@/features/kds';
import {
  Flame,
  ChefHat,
  CheckCircle2,
  Maximize2,
  Minimize2,
  ArrowLeft,
  Bike,
  ShoppingBag,
  UtensilsCrossed,
  RotateCcw,
  RefreshCw,
  AlertTriangle,
  WifiOff,
  Ban,
} from 'lucide-react';
import type { Order, OrderType, OrderStatus } from '@/types';

const useSafeLayoutEffect =
  typeof window !== 'undefined' && typeof window.document !== 'undefined'
    ? React.useLayoutEffect
    : useEffect;

export function KDSPage() {
  const { user } = useAuthStore();
  const { selectedBranchId, setSelectedBranchId } = useAppStore();

  // Same server role matrix as the bump route (POST /orders/bumpStatus):
  // support and regional_manager may READ this makeline, but their status
  // writes are refused. Reuse the OMS matrix instead of inventing a KDS list.
  const canWriteOrders = canWriteOrderStatusRole(user?.role);

  const headerRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [isHeaderSticky, setIsHeaderSticky] = useState(false);

  /**
   * UX audit 2026-11-26 #15: the new-order overlay is anchored under the
   * toolbar, so its real bottom edge is published as `--kds-chrome-bottom`.
   * Published from the SAME measurement that decides stickiness (a second
   * ResizeObserver on this header would split one measurement into two sources
   * of truth and double the layout work on a wall tablet). The measure function
   * is kept in a ref so a strip appearing/disappearing can re-measure it
   * without creating another observer.
   */
  const remeasureHeader = useRef<(() => void) | null>(null);

  useSafeLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      setIsHeaderSticky(false);
      return;
    }
    const el = headerRef.current;
    if (!el) return;

    // One read pass per frame: ResizeObserver + window resize can both fire
    // in the same tick, and each measure used to read layout three times
    // (interleaved with a style write) — forced reflows on a wall tablet.
    // Coalesce through rAF and read each rect exactly once into locals.
    let rafId: number | null = null;
    const measure = () => {
      const headerRect = el.getBoundingClientRect();
      const root = rootRef.current;
      const rootTop = root ? root.getBoundingClientRect().top : 0;
      if (root) {
        root.style.setProperty(
          '--kds-chrome-bottom',
          `${Math.max(0, Math.round(headerRect.bottom - rootTop))}px`,
        );
      }
      const height = headerRect.height || el.offsetHeight || 0;
      const vh = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
      const shouldPin = height > 0 && vh > 0 && height < vh / 2;
      setIsHeaderSticky((prev) => (prev !== shouldPin ? shouldPin : prev));
    };
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };

    remeasureHeader.current = scheduleMeasure;
    measure();

    const ro = new ResizeObserver(() => {
      scheduleMeasure();
    });
    try {
      ro.observe(el, { box: 'border-box' });
    } catch {
      ro.observe(el);
    }

    const onResize = () => scheduleMeasure();
    window.addEventListener('resize', onResize);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      remeasureHeader.current = null;
      ro.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const {
    isOnline,
    isLoading,
    streamError,
    streamStatus,
    dataVerified,
    activeOrders,
    pendingOrders,
    preparingOrders,
    readyOrders,
    bumpOrder,
    bumpingIds,
    recallLastOrder,
    canRecall,
    lastBumpedOrder,
    newOrderIds,
    newOrderTotal,
    dismissNewOrderAlert,
    refresh,
    lastRefreshAt,
    scopeBranchIds,
    readsCompleteScope,
    windowTruncationNotice,
    aliasStoreDegraded,
    deliveryAliasExcluded,
    audiblePendingCount,
  } = useKDSRealtimeStream();
  // Recall double-fire guard: `bumpOrder` has a ref guard in the hook, but
  // `recallLastOrder` does not — two taps before the stack pops would both
  // capture the same head entry, issue duplicate mutations with the same
  // precondition, and the loser's stale-precondition rejection would falsely
  // report "another terminal already moved this order". The ref flips
  // synchronously on the first tap, so a second tap in the same tick (before
  // React re-renders `isRecalling`) is also a no-op.
  const recallInFlightRef = useRef(false);
  const [isRecalling, setIsRecalling] = useState(false);
  const handleRecallLastOrder = async () => {
    if (recallInFlightRef.current) return;
    recallInFlightRef.current = true;
    setIsRecalling(true);
    try {
      await recallLastOrder();
    } finally {
      recallInFlightRef.current = false;
      setIsRecalling(false);
    }
  };
  // The recall control names the order it will bring back. Every id starts
  // `ord_17…`, so slicing the head identified nothing; use the same reference
  // helper as the rest of the app (shortCode, else the identifying id tail).
  const lastBumpedRef = lastBumpedOrder ? orderRef(lastBumpedOrder) : '';
  // D10 (session 20261129): a kitchen tablet must not sleep mid-service. The
  // wake lock is scoped to this screen and is a no-op where the API is absent.
  useKeepAwake();
  // F6: the Firestore `in` cap covers only the first 10 assigned outlets —
  // state that on the header instead of silently hiding the remaining ones.
  // A feed that queries every assigned chunk has nothing to disclose.
  const scopeNotice = readsCompleteScope ? null : scopeTruncationNotice(scopeBranchIds);
  // A7 #2 / r2: the makeline read is bounded; a full page means older still-open
  // tickets may sit outside it. Never let the board look complete — and the
  // regional read's bound comes from `useOrders`, so this notice must NOT be
  // gated on `readsCompleteScope` (that flag describes the branch `in` chunks).
  const windowNotice = windowTruncationNotice;

  // The latch lives in kdsAudio; the page mirrors it so the control can show
  // "acknowledged" instead of inviting another (no-op) Acknowledge tap. When
  // new orders push the count above the acknowledged level, kdsAudio clears
  // the latch and this re-renders the actionable button.
  const acknowledgeState = React.useSyncExternalStore(
    subscribeKDSAlarmAcknowledge,
    getKDSAlarmAcknowledgeState,
    getKDSAlarmAcknowledgeState,
  );
  const alarmAcknowledged =
    acknowledgeState.acknowledged &&
    acknowledgeState.pendingCount !== null &&
    audiblePendingCount <= acknowledgeState.pendingCount;

  const [nowTick, setNowTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      setNowTick(Date.now());
      // UX audit 2026-11-26 #3: the toolbar must not keep advertising sound
      // while the AudioContext is not running (a refused resume, a screen that
      // slept, a discarded context). This cheap periodic re-read — on the clock
      // the header already ticks — flips `audioUnlocked` back to false so the
      // "Click to Enable Audio Alarm" prompt returns. The chime module itself
      // never schedules a tone in that state; this keeps the ICON honest too.
      setAudioUnlocked((prev) => {
        const live = isKDSAudioUnlocked();
        return prev === live ? prev : live;
      });
    }, 15000);
    return () => window.clearInterval(t);
  }, []);
  void nowTick;
  // Feed honesty: a failed listener must never read as "Makeline Live", and
  // the data-age chip must say the numbers on screen are the LAST GOOD read
  // whenever the live stream is not delivering.
  // Offline the header must never say Live, even if the last stream status
  // was 'live' (a mocked/stale status, or the moment connectivity drops
  // before any listener error lands): the data on screen is a last-good read.
  // One honesty derivation drives the header badge, status dot, freshness
  // chip and degradation banner — and, via `dataVerified`, every column:
  // "Live" requires BOTH a live stream status AND verified data. A stream
  // claiming live over cache-only/unverified data, or a settled read that
  // never verified, is unavailable: columns show loading/error and the
  // banner says no order data could be read, never a false "Live".
  // A stream that is still CONNECTING has not failed: claiming "unavailable
  // and no order data could be read" during the first snapshot is a false
  // failure banner (and hides the honest "Connecting…" header). Only a
  // settled-but-unverified read counts here; a dead listener reports
  // 'live_unavailable' instead.
  const feedUnverified = streamStatus !== 'connecting' && !isLoading && !dataVerified;
  const streamLive = isOnline && streamStatus === 'live' && dataVerified;
  const liveUnavailable = !isOnline || streamStatus === 'live_unavailable' || feedUnverified;
  // A scope switch clears the stamp (see useKDSRealtimeStream). While it is
  // clear there is NO age to report: showing "0s old" or the prior scope's age
  // would claim freshness for a makeline that has not delivered yet.
  const freshnessLabel =
    lastRefreshAt > 0 ? formatKdsDataAge(Date.now(), lastRefreshAt, streamLive) : null;

  /**
   * UX audit 2026-11-26 #6: whether a top strip (offline / degraded) is up.
   * Whichever strip is topmost owns the safe-area inset; the toolbar then
   * drops its own copy so the two never stack.
   */
  const stripOwnsInset = !isOnline || liveUnavailable;

  /**
   * A strip appearing or disappearing moves where the toolbar starts, so the
   * published `--kds-chrome-bottom` must be re-measured. This reuses the
   * observer installed above (no second ResizeObserver on the header).
   */
  useEffect(() => {
    remeasureHeader.current?.();
  }, [stripOwnsInset]);

  // Channel filter: 'all' | 'delivery' | 'takeaway' | 'dinein'
  const [channelFilter, setChannelFilter] = useState<OrderType | 'all'>('all');

  // Phone layout: one makeline column at a time. Desktop keeps all three.
  const [mobileColumn, setMobileColumn] = useState<'pending' | 'preparing' | 'ready'>('pending');

  // MT-12: 1-tap 86 quick-toggle drawer visibility
  const [is86DrawerOpen, setIs86DrawerOpen] = useState(false);

  // Multi-outlet operators otherwise have NO outlet picker on this screen:
  // the board shows every assigned outlet and the 86 drawer refuses to write
  // (no single target). This explicit selector provides that target; it also
  // drives the app-wide branch selection so board and drawer agree.
  //
  // W4-R3-F1: `/kds` is routed OUTSIDE the app shell, so the header's
  // BranchSwitcher is not on this screen. A brand-wide account (`branchIds`
  // empty BY DESIGN) therefore had no selector at all while the drawer refused
  // every 86 toggle and told staff to "pick one outlet in the toolbar outlet
  // selector above". The option list comes from the assigned outlets, or — for
  // a global role — the branch directory, so a picker always exists whenever
  // there is more than one legitimate target.
  const assignedBranchIds = useMemo(
    () => Array.from(new Set((user?.branchIds ?? []).map((id) => String(id).trim()).filter(Boolean))),
    [user?.branchIds],
  );
  // W5-R3-F9: a FAILED outlet-directory read is not an empty directory. The
  // drawer used to receive no options and conclude "this account has no outlet
  // to mark — ask a brand admin to assign this account", which is wrong advice
  // for a global role looking at a rejected `/branches` read. The error and a
  // working retry are threaded into the drawer so it can say what actually
  // happened instead of dead-ending on assignment advice.
  const {
    branches: branchDirectory,
    isError: branchDirectoryFailed,
    refetch: refetchBranchDirectory,
  } = useBranches();
  const outletOptions = useMemo(
    () => kdsOutletOptions(assignedBranchIds, branchDirectory, user?.role, activeOrders),
    [assignedBranchIds, branchDirectory, user?.role, activeOrders],
  );
  // W3-R3-F1: the toolbar picker is a VIEW of the app-wide `selectedBranchId`,
  // never a second source of truth. A local copy used to diverge from the
  // header's BranchSwitcher: after the header changed the branch the board
  // (which filters on `selectedBranchId`) showed outlet B while the 86 drawer
  // still wrote outlet A's products/POS SKUs. One state, one target.
  const handleOutletChange = (branchId: string | null) => {
    setSelectedBranchId(branchId);
  };
  // The outlet the 86 drawer writes to, derived from that single state: the
  // app-wide selection, then the single-assignment fallback — never a guessed
  // first branch. The resolver treats 'all' as no selection and clamps a
  // forged id against this session's assigned outlets, so the drawer can only
  // ever receive a real authorised branch (or null = refuse).
  const drawerBranchId = resolveKds86BranchId(
    selectedBranchId,
    user?.branchIds,
    user?.role,
  );
  // Show the picker whenever the board can reach more than one outlet, and also
  // when a brand-wide account has exactly one directory outlet (otherwise the
  // single option would still be unusable: the resolver needs an explicit pick).
  const showOutletPicker =
    outletOptions.length > 1 || (drawerBranchId === null && outletOptions.length > 0);
  // Prefer the directory name (it knows an outlet with no live ticket), then a
  // board row. The drawer stamps this so staff see what they are writing.
  const drawerBranchName =
    outletOptions.find((option) => option.id === drawerBranchId)?.name ??
    kds86BranchName(drawerBranchId, activeOrders);

  // Item bump checklist state: key = `${orderId}_${itemIndex}`.
  // Persisted per order in this device's localStorage so a refresh or a
  // second device doesn't silently reset progress. Shape-validated on read;
  // corrupt entries are discarded, never trusted.
  const CHECKLIST_KEY = 'kds-checklist:v1';
  const readPersistedChecklist = (): Record<string, boolean> => {
    try {
      const raw = window.localStorage.getItem(CHECKLIST_KEY);
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        window.localStorage.removeItem(CHECKLIST_KEY);
        return {};
      }
      const clean: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'boolean') clean[k] = v;
      }
      return clean;
    } catch {
      try {
        window.localStorage.removeItem(CHECKLIST_KEY);
      } catch {
        /* storage unavailable — ephemeral state only */
      }
      return {};
    }
  };
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>(readPersistedChecklist);

  // Audio mute & unlock state
  const [isMuted, setIsMuted] = useState<boolean>(isKDSAudioMuted());
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(isKDSAudioUnlocked());

  // One-time unlock-audio onboarding. Dismissal is persisted so the modal
  // never nags on every visit; the amber toolbar button stays as the manual
  // path. Shape-validated read; corrupt values just re-show the modal.
  const AUDIO_INTRO_KEY = 'kds-audio-intro-seen:v1';
  const readAudioIntroDismissed = (): boolean => {
    try {
      return window.localStorage.getItem(AUDIO_INTRO_KEY) === 'true';
    } catch {
      return false;
    }
  };
  const [audioIntroDismissed, setAudioIntroDismissed] = useState<boolean>(readAudioIntroDismissed);
  const dismissAudioIntro = () => {
    setAudioIntroDismissed(true);
    try {
      window.localStorage.setItem(AUDIO_INTRO_KEY, 'true');
    } catch {
      /* storage unavailable — ephemeral dismissal only */
    }
  };

  // Fullscreen state
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Handle Fullscreen change listener
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch((err) => {
        console.warn('Error enabling fullscreen:', err);
      });
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    }
  };

  const handleUnlockAudio = async (): Promise<boolean> => {
    const unlocked = await unlockKDSAudio();
    if (unlocked) {
      setAudioUnlocked(true);
    }
    return unlocked;
  };

  const handleEnableAudioFromIntro = async (): Promise<boolean> => {
    const unlocked = await handleUnlockAudio();
    if (unlocked) dismissAudioIntro();
    // Return the REAL result: the intro modal shows its blocked-audio notice
    // only when this resolves false. Swallowing it (void) left the kitchen
    // with a silent alarm and no explanation after a refused resume.
    return unlocked;
  };

  // A7 #10: `audioUnlocked` used to be read ONCE at mount. A tablet whose screen
  // slept, a browser that discarded the AudioContext, or a throttled long-idle
  // tab could leave the context suspended while this screen still showed "audio
  // enabled" — the enable banner never reappeared and the alarm stayed silent.
  // Re-check the real context whenever the tab becomes visible or focused, and
  // flip the state back to false so the honest enable prompt returns.
  useEffect(() => {
    const recheck = () => setAudioUnlocked(refreshKDSAudioUnlocked());
    const onVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') recheck();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', recheck);
      window.addEventListener('pageshow', recheck);
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', recheck);
        window.removeEventListener('pageshow', recheck);
      }
    };
  }, []);

  const toggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    setKDSAudioMuted(nextMuted);
    if (!nextMuted) {
      handleUnlockAudio();
    }
  };

  /**
   * Review finding 2: unmute recovery must depend explicitly on the mute
   * state, not on render churn. The stream's audio effect no longer re-runs
   * every render (its order lists are memoised), so an unmute with no new
   * ticket would leave a silent kitchen. Re-syncing from the live pending
   * count here re-arms the loop deterministically; syncKDSAlarmState only
   * chimes when starting the loop from rest, so this never double-fires
   * with the arrival cue.
   */
  const pendingCountForAlarm = audiblePendingCount;
  // Only a mute -> unmute transition belongs to the page. Count-driven sync is
  // owned by useKDSRealtimeStream, which primes the seen-set silently on the
  // first owned snapshot after mount/scope switch; calling sync here on every
  // count change bypassed that priming and sounded the alarm for pre-existing
  // tickets in the new scope.
  const wasMutedRef = useRef(isMuted);
  useEffect(() => {
    const wasMuted = wasMutedRef.current;
    wasMutedRef.current = isMuted;
    if (wasMuted && !isMuted) syncKDSAlarmState(pendingCountForAlarm);
  }, [isMuted, pendingCountForAlarm]);

  /**
   * UX audit 2026-11-26 #4: "Not now — keep silent" only persisted the
   * intro-seen flag and left `isMuted` false, so the toolbar kept the green
   * unmuted `Volume2` icon over a kitchen that could not beep for the rest of
   * the demo. Dismissing the intro now goes through the SAME path as the mute
   * toggle, so the red `VolumeX` state is truthful and the alarm stops at the
   * source.
   */
  const handleKeepSilentFromIntro = () => {
    dismissAudioIntro();
    setIsMuted(true);
    setKDSAudioMuted(true);
    setAudioUnlocked(false);
  };

  const CHECKLIST_SEP = '::';
  const handleToggleItemCheck = (orderId: string, itemIdx: number) => {
    const key = `${orderId}${CHECKLIST_SEP}${itemIdx}`;
    setCheckedItems((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(CHECKLIST_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable — ephemeral state only */
      }
      return next;
    });
  };

  // Drop checklist entries for orders that left the makeline so the stored
  // map doesn't grow without bound. Runs on settled data only. Keyed on the
  // sorted live id-join (NOT length): a swap that keeps the same depth used
  // to skip pruning and leak stale keys forever. Separator '::' survives
  // order ids containing '_' (the old lastIndexOf('_') split mis-attributed
  // them).
  const liveOrderIdsKey = activeOrders.map((o: Order) => o.id).sort().join('|');
  // Statuses participate in the dependency: a RECALL does not change the id set,
  // so the id-join alone would never notice it.
  const statusSignature = activeOrders
    .map((o: Order) => {
      const rawStatus = o.status as unknown;
      const code =
        typeof rawStatus === 'string'
          ? rawStatus
          : String((rawStatus as { code?: unknown } | null)?.code ?? '');
      return `${o.id}:${code}`;
    })
    .sort()
    .join('|');
  /**
   * Codes that put a ticket back in the "pending" column. A recall moves an
   * order BACK to one of these; clearing its checklist is what stops a fully
   * ticked list from resurrecting (one tap away from "Mark Food Ready" without
   * re-verifying the items).
   */
  const KDS_PENDING_CODES = new Set(['PLACED', 'ORDER_PLACED', 'PENDING', 'CONFIRMED']);
  const previousStatusCodesRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (isLoading || streamError) return;
    // Unverified data must never prune: before the first verified snapshot
    // (cold start, scope switch) `activeOrders` is the fenced EMPTY list, so
    // pruning here would wipe the persisted checklist and queued SLA
    // announcements for orders that have not been proven gone - they would
    // still be on the makeline when the data lands.
    if (!dataVerified) return;
    const live = new Set(activeOrders.map((o: Order) => o.id));
    const previousCodes = previousStatusCodesRef.current;
    const recalled = new Set<string>();
    const nextCodes = new Map<string, string>();
    for (const order of activeOrders) {
      const rawStatus = order.status as unknown;
      const code = (
        typeof rawStatus === 'string'
          ? rawStatus
          : String((rawStatus as { code?: unknown } | null)?.code ?? '')
      )
        .trim()
        .toUpperCase();
      nextCodes.set(order.id, code);
      const previousCode = previousCodes.get(order.id);
      if (previousCode && previousCode !== code && KDS_PENDING_CODES.has(code)) {
        recalled.add(order.id);
      }
    }
    previousStatusCodesRef.current = nextCodes;
    // Breach announcements are per order, not per render: drop ids that left the
    // makeline so the set (and a re-fired breach) stays truthful.
    for (const id of announcedSlaBreachesRef.current) {
      if (!live.has(id)) announcedSlaBreachesRef.current.delete(id);
    }
    // Prune the queued announcements with them, so a ticket that returns and
    // re-breaches queues a fresh announcement instead of a stale duplicate.
    setSlaBreachQueue((prev) => {
      const next = prev.filter((entry) => live.has(entry.orderId));
      return next.length === prev.length ? prev : next;
    });
    setCheckedItems((prev) => {
      const keys = Object.keys(prev).filter((k) => {
        const orderId = k.split(CHECKLIST_SEP).slice(0, -1).join(CHECKLIST_SEP);
        // Gone from the board OR recalled to pending: in both cases the ticked
        // list must not survive into a state that needs re-verification.
        return live.has(orderId) && !recalled.has(orderId);
      });
      if (keys.length === Object.keys(prev).length) return prev;
      const next: Record<string, boolean> = {};
      for (const k of keys) next[k] = prev[k];
      try {
        window.localStorage.setItem(CHECKLIST_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable - ephemeral state only */
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, streamError, dataVerified, liveOrderIdsKey, statusSignature]);

  // SLA-breach announcer: each card reports its breach once (KOTTimerBadge
  // guards per mount); the page announces each breached order exactly once
  // through this single polite live region.
  const announcedSlaBreachesRef = useRef<Set<string>>(new Set());
  // Queue, not a single string: when several cards breach in the same tick
  // the old single-state announcement was overwritten by each call, so every
  // order latched as "announced" but only the LAST was ever heard. Every
  // breached order is queued here (functional updates preserve all of them)
  // and the live region renders the whole queue, so each addition changes
  // the region's text and is announced in turn.
  const [slaBreachQueue, setSlaBreachQueue] = useState<Array<{ orderId: string; text: string }>>([]);
  const handleSlaBreach = (orderId: string) => {
    if (announcedSlaBreachesRef.current.has(orderId)) return;
    announcedSlaBreachesRef.current.add(orderId);
    const breached = activeOrders.find((o: Order) => o.id === orderId);
    const ref = breached ? orderRef(breached) : orderId.slice(0, 6);
    const text = `Order #${ref} is overdue, over 10 minutes`;
    setSlaBreachQueue((prev) =>
      prev.some((entry) => entry.orderId === orderId) ? prev : [...prev, { orderId, text }]
    );
  };

  // Filter column orders by selected channel
  const filteredPending = useMemo(() => {
    if (channelFilter === 'all') return pendingOrders;
    return pendingOrders.filter((o) => o.orderType === channelFilter);
  }, [pendingOrders, channelFilter]);

  const filteredPreparing = useMemo(() => {
    if (channelFilter === 'all') return preparingOrders;
    return preparingOrders.filter((o) => o.orderType === channelFilter);
  }, [preparingOrders, channelFilter]);

  const filteredReady = useMemo(() => {
    if (channelFilter === 'all') return readyOrders;
    return readyOrders.filter((o) => o.orderType === channelFilter);
  }, [readyOrders, channelFilter]);

  // One decision function per column. `error` only renders when NO verified
  // data exists at all (dead listener AND unusable one-shot fallback) — a
  // listener that died after data was verified keeps its last good orders on
  // screen under the degraded banner, instead of blanking the makeline.
  const columnState = (items: Order[]): KdsColumnState =>
    deriveKdsColumnState({ isLoading, dataVerified, itemCount: items.length });
  const pendingColumn = columnState(filteredPending);
  const preparingColumn = columnState(filteredPreparing);
  const readyColumn = columnState(filteredReady);

  // Shared column bodies: loading / degraded error (with Retry) / honest
  // empty / live cards. Keeping one implementation per state is what makes
  // every column behave identically under the same failure.
  const renderColumnBody = (
    state: KdsColumnState,
    orders: Order[],
    emptyState: React.ReactNode,
    loadingLabel: string
  ) => {
    if (state === 'loading') {
      return (
        <div className="h-48 rounded-xl border border-neutral-800 flex flex-col items-center justify-center text-center p-4 text-neutral-400" aria-busy="true">
          {/* aria-label is prohibited on an unlabelled generic div; announce the
              column's load state through a real live region instead. No aria-busy
              here: a busy status region can suppress its own announcement. */}
          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{loadingLabel}</p>
          <RefreshCw className="w-8 h-8 stroke-1 text-neutral-500 mb-1 animate-spin" aria-hidden="true" />
          <p className="text-xs font-bold">Loading…</p>
        </div>
      );
    }
    if (state === 'error') {
      return (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/20 flex flex-col items-center justify-center text-center p-4 text-rose-200">
          <AlertTriangle className="w-8 h-8 stroke-1 mb-1" aria-hidden="true" />
          <p className="text-xs font-bold">Order stream failed</p>
          <p className="text-xs opacity-80">{(streamError as Error)?.message || 'Check connection and retry.'}</p>
          <button
            type="button"
            onClick={refresh}
            className="mt-2 min-h-11 inline-flex items-center px-3 py-1.5 rounded-lg bg-rose-900 text-white text-xs font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      );
    }
    if (state === 'empty') {
      return emptyState;
    }
    return orders.map((order) => (
      <KDSOrderCard
        key={order.id}
        order={order}
        checkedItems={checkedItems}
        onToggleItemCheck={handleToggleItemCheck}
        onBumpOrder={bumpOrder} isBumping={!!bumpingIds[order.id]}
        canWrite={canWriteOrders}
        onSlaBreach={handleSlaBreach}
      />
    ));
  };

  // Honest filtered-empty copy: a column whose selected channel is empty must
  // not claim the kitchen is clear while other channels hold tickets. Each
  // column reports its OWN hidden count (pending/preparing/ready differ) and
  // offers a one-tap way back to every ticket.
  const channelFilterLabel: string | null =
    channelFilter === 'delivery'
      ? 'Delivery'
      : channelFilter === 'takeaway'
        ? 'Takeaway'
        : channelFilter === 'dinein'
          ? 'Dine-In'
          : null;
  const hiddenPending = pendingOrders.length - filteredPending.length;
  const hiddenPreparing = preparingOrders.length - filteredPreparing.length;
  const hiddenReady = readyOrders.length - filteredReady.length;

  // `columnLabel` completes the accessible name only: three columns render a
  // "Show all" button on the same screen, so a screen-reader user must hear
  // which column each one restores. The visible text stays short (WCAG 2.5.3:
  // the accessible name still starts with the visible label).
  // `min-h-48`, not `h-48`: a fixed height clips this three-line block plus
  // its button once the reader's text size reaches 200%.
  const renderFilteredEmpty = (
    icon: React.ReactNode,
    hidden: number,
    title: string,
    columnLabel: string
  ) => (
    <div className="min-h-48 rounded-xl border border-dashed border-amber-500/40 bg-amber-950/20 flex flex-col items-center justify-center text-center p-4 text-amber-200">
      {icon}
      <p className="text-xs font-bold">{title}</p>
      <p className="text-[11px] text-amber-300">
        {hidden} hidden by {channelFilterLabel} filter
      </p>
      <button
        type="button"
        onClick={() => setChannelFilter('all')}
        aria-label={`Show all ${columnLabel}`}
        className="mt-2 px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-white text-xs font-bold hover:bg-neutral-800 transition-colors cursor-pointer"
      >
        Show all
      </button>
    </div>
  );

  return (
    <div
      ref={rootRef}
      className="relative h-dvh md:h-auto md:min-h-screen bg-[#050505] text-white flex flex-col font-sans select-none"
    >
      {/* UX audit 2026-11-26 #6: the top safe-area inset had THREE owners on
          this screen — the root's `pt-safe`, the toolbar's
          `calc(var(--safe-area-inset-top) + 0.75rem)` and each strip's
          `calc(env(safe-area-inset-top) + 0.625rem)` — so on a punch-hole
          Android phone the toolbar started ~40-48px low and the red
          "KITCHEN OFFLINE" strip floated away from the status bar.
          Exactly one owner now, decided by what is actually topmost:
            - a strip is up -> the FIRST strip owns the inset, toolbar does not;
            - no strip      -> the toolbar owns it (see the toolbar comment).
          The root is only the positioning context for the arrival overlay. */}
      {/* Offline Loss Alert Banner */}
      {!isOnline && (
        <div
          role="alert"
          className="bg-red-600 text-white px-4 pb-2.5 pt-[calc(env(safe-area-inset-top,0px)_+_0.625rem)] flex items-center justify-center gap-2 font-black text-sm uppercase tracking-wider animate-pulse shadow-md z-50"
        >
          <WifiOff className="w-5 h-5 stroke-[2.5]" aria-hidden="true" />
          <span>KITCHEN OFFLINE - CHECK INTERNET & RECONNECTING WEBSOCKET...</span>
        </div>
      )}

      {/* Live-stream degradation banner. Announced politely (role=status),
          never claimed live while the listener is dead. The data-age chip in
          the header carries the staleness number so this banner's text stays
          static and does not re-announce on every tick.
          The inset is only its own when it is the TOPMOST strip. */}
      {liveUnavailable && (
        <div
          role="status"
          className={`bg-amber-950/60 border-b border-amber-500/40 text-amber-200 px-4 pb-2.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-xs font-bold ${
            isOnline ? 'pt-[calc(env(safe-area-inset-top,0px)_+_0.625rem)]' : 'pt-2.5'
          }`}
        >
          <AlertTriangle className="w-4 h-4 stroke-[2.5] text-amber-400 shrink-0" aria-hidden="true" />
          <span>
            {dataVerified
              ? 'Live makeline stream unavailable — showing last good data. New tickets will not appear until the stream recovers.'
              : 'Live makeline stream unavailable and no order data could be read.'}
          </span>
          <button
            type="button"
            onClick={refresh}
            className="min-h-11 inline-flex items-center px-3 py-1.5 rounded-lg bg-amber-900/80 border border-amber-500/50 text-amber-100 font-bold cursor-pointer hover:bg-amber-900 transition-colors"
          >
            Retry live stream
          </button>
        </div>
      )}

      {/* SLA-breach announcer: a single polite live region. Sighted staff see
          the red pulsing timer; screen-reader staff hear each breached order
          announced once here. */}
      <div role="status" aria-live="polite" data-testid="kds-sla-breach-live-region" className="sr-only">
        {slaBreachQueue.map((entry) => entry.text).join(' ')}
      </div>

      {/* Non-audio new-order signal (A11Y-14): visible OVERLAY + persistent
          polite live region. Sound is best-effort; this is not. UX #15: it used
          to be a flow row above the makeline, so every arrival shoved the whole
          grid down. It is now out of flow (see KDSNewOrderAlert). */}
      {/* Arrival announcements live ONLY in KDSNewOrderAlert (its own
          role=status region): a second page-level live region announced
          every arrival twice to screen readers. */}
      <KDSNewOrderAlert
        orderIds={newOrderIds}
        totalCount={newOrderTotal}
        onDismiss={dismissNewOrderAlert}
      />

      {/* One-time audio-unlock onboarding (dismissible, persisted). UX #4:
          "keep silent" goes through the mute path, never a silent-but-green
          toolbar. */}
      {!isMuted && !audioUnlocked && !audioIntroDismissed && (
        <KDSAudioUnlockModal
          open
          onEnable={() => handleEnableAudioFromIntro()}
          onDismiss={handleKeepSilentFromIntro}
        />
      )}

      {/* Top Operations Toolbar. On a notched/punch-hole phone the WebView
          starts at y=0, so the toolbar keeps the OS inset ABOVE the existing
          12px rhythm instead of sitting under the status bar (verified at
          360 CSS px: header top0/paddingTop12 in DEVICE_CHECKS.md). When a
          strip is already clearing the status bar, the toolbar drops the inset
          so the two never stack. */}
      <header
        ref={headerRef}
        className={`px-4 py-3 bg-[#0A0A0A] border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3 ${
          isHeaderSticky ? 'sticky top-0 z-40' : 'relative z-40'
        }`}
        style={{
          paddingTop: stripOwnsInset
            ? '0.75rem'
            : 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.75rem)',
        }}
      >
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0">
          <Link
            to="/dashboard"
            aria-label="Exit KDS to Dashboard"
            className="min-h-11 min-w-11 flex items-center justify-center p-2.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors"
            title="Exit KDS to Dashboard"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </Link>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            {/* Status dot mirrors the badge (never colour alone — the badge
                text carries the same state). */}
            <span
              aria-hidden="true"
              className={`w-3 h-3 rounded-full shrink-0 ${
                !isOnline
                  ? 'bg-red-500'
                  : liveUnavailable
                    ? 'bg-amber-500'
                    : streamLive
                      ? 'bg-emerald-500 animate-ping'
                      : 'bg-neutral-600'
              }`}
            />
            <h1 className="text-base sm:text-xl font-black tracking-tight text-white flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
              <span className="whitespace-nowrap">Burgonomics KDS</span>
              {!isOnline ? (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-red-950 border border-red-500/40 text-red-300 font-bold whitespace-nowrap"
                  title="Offline. Data on screen is the last good read and is not updating."
                >
                  <WifiOff className="w-3 h-3 stroke-[2.5]" aria-hidden="true" />
                  Offline
                </span>
              ) : liveUnavailable ? (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-amber-950 border border-amber-500/40 text-amber-300 font-bold whitespace-nowrap"
                  title="The live order stream is not delivering. Data on screen is the last good read."
                >
                  <AlertTriangle className="w-3 h-3 stroke-[2.5]" aria-hidden="true" />
                  Live Unavailable
                </span>
              ) : !streamLive ? (
                <span
                  role="status"
                  className="text-xs px-2 py-0.5 rounded-full bg-neutral-800 border border-neutral-700 text-neutral-400 font-bold whitespace-nowrap"
                >
                  Connecting…
                </span>
              ) : (
                <span
                  role="status"
                  className="text-xs px-2 py-0.5 rounded-full bg-[#0E4825] border border-emerald-500/40 text-emerald-300 font-bold whitespace-nowrap"
                >
                  Makeline Live
                </span>
              )}
            </h1>
            {/* Data-age chip. 11px/neutral-400 (was 10px/neutral-500 ≈ 4.2:1
                on the #0A0A0A toolbar, under the 4.5:1 text floor). */}
            {freshnessLabel && (
              <span
                className="text-[11px] font-mono text-neutral-400 whitespace-nowrap"
                title={
                  streamLive
                    ? 'Age of the last data received from the live order stream'
                    : 'Age of the last good data — the live stream is unavailable, so this read may be stale'
                }
              >
                {freshnessLabel}
              </span>
            )}
            <button
              type="button"
              onClick={refresh}
              aria-label="Refresh order stream now"
              className="min-h-11 min-w-11 flex items-center justify-center p-2.5 rounded-lg bg-neutral-900 border border-neutral-800 text-neutral-400 hover:text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Center: Fulfillment Channel Filters. Device-measured 28px tall at
            360 CSS px (below the 44px touch aim) — same visual weight, taller
            hit area, single scrolling row so the toolbar keeps its height. */}
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-neutral-900 border border-neutral-800 overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setChannelFilter('all')}
            aria-pressed={channelFilter === 'all'}
            className={`min-h-11 shrink-0 inline-flex items-center justify-center whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              channelFilter === 'all'
                ? 'bg-[#0E4825] text-emerald-300 shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            All ({activeOrders.length})
          </button>

          <button
            type="button"
            onClick={() => setChannelFilter('delivery')}
            aria-pressed={channelFilter === 'delivery'}
            className={`min-h-11 shrink-0 inline-flex items-center gap-1 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              channelFilter === 'delivery'
                ? 'bg-orange-600 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Bike className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Delivery</span>
          </button>

          <button
            type="button"
            onClick={() => setChannelFilter('takeaway')}
            aria-pressed={channelFilter === 'takeaway'}
            className={`min-h-11 shrink-0 inline-flex items-center gap-1 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              channelFilter === 'takeaway'
                ? 'bg-emerald-700 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <ShoppingBag className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Takeaway</span>
          </button>

          <button
            type="button"
            onClick={() => setChannelFilter('dinein')}
            aria-pressed={channelFilter === 'dinein'}
            className={`min-h-11 shrink-0 inline-flex items-center gap-1 whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              channelFilter === 'dinein'
                ? 'bg-cyan-700 text-white shadow-xs'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <UtensilsCrossed className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Dine-In</span>
          </button>
        </div>

        {/* Right Actions: Recall Last KOT, Audio Chime Player, Fullscreen */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Recall Last Bumped Order Button — hidden while loading or on
              stream error so a dead backend never offers a fake undo. */}
          {canWriteOrders && canRecall && !isLoading && !streamError && (
            <button
              type="button"
              onClick={() => void handleRecallLastOrder()}
              disabled={isRecalling}
              aria-busy={isRecalling}
              aria-label={`Recall order #${lastBumpedRef} back to Makeline`}
              className="min-h-11 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs shadow-md transition-all active:scale-95 cursor-pointer animate-bounce whitespace-nowrap disabled:opacity-60 disabled:pointer-events-none disabled:animate-none"
              title={`Recall #${lastBumpedRef} back to Makeline`}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Recall Last KOT</span>
            </button>
          )}

          {/* Acoustic Audio Chime Controller */}
          <AcousticChimePlayer
            isMuted={isMuted}
            audioUnlocked={audioUnlocked}
            onToggleMute={toggleMute}
            onUnlockAudio={handleUnlockAudio}
            pendingCount={audiblePendingCount}
            alarmAcknowledged={alarmAcknowledged}
            onAcknowledge={acknowledgeKDSAlarm}
          />

          {/* Multi-outlet only: one explicit target for the 86 drawer (and
              the board filter). Single-outlet users have nothing to pick.
              The value is the SAME derived target the drawer writes to, so a
              change made in the header's BranchSwitcher is reflected here and
              vice versa — the picker never shows an outlet the drawer is not
              writing. W4-R3-F1: brand-wide accounts get their options from the
              branch directory, so this control exists for them too. */}
          {showOutletPicker && (
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="kds-outlet-select"
                className="text-xs font-bold text-neutral-400 whitespace-nowrap"
              >
                Outlet
              </label>
              <select
                id="kds-outlet-select"
                aria-label="Outlet"
                data-testid="kds-outlet-select"
                value={drawerBranchId ?? ''}
                onChange={(e) => handleOutletChange(e.target.value || null)}
                className="min-h-11 px-2 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-200 text-xs font-bold cursor-pointer"
              >
                <option value="">Select outlet</option>
                {outletOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name ?? option.id}
                  </option>
                ))}
              </select>
            </div>
          )}

          {canWriteOrders && (
            <button
              type="button"
              onClick={() => setIs86DrawerOpen(true)}
              aria-label="Open 86 and stock quick toggle"
              className="min-h-11 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-300 hover:bg-rose-900/50 font-bold text-xs transition-colors cursor-pointer whitespace-nowrap"
              title="1-Tap 86 Quick Toggle"
            >
              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
              <span>86 / Stock</span>
            </button>
          )}

          {/* Fullscreen Toggle */}
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit Kitchen Fullscreen' : 'Enter Kitchen Fullscreen'}
            className="min-h-11 min-w-11 flex items-center justify-center p-2.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-300 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
            title={isFullscreen ? 'Exit Fullscreen' : 'Enter Kitchen Fullscreen'}
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Maximize2 className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>

        {/* This role can open the makeline but the server refuses its status
            writes: each card replaces its bump bar with a truthful read-only
            note (no separate page banner needed). */}

        {/* F6: scoped reads stop at the Firestore `in` cap — never silent. */}
        {scopeNotice && (
          <div
            role="note"
            className="w-full rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] font-bold text-amber-200"
          >
            {scopeNotice}
          </div>
        )}

        {/* A7 #2: the makeline window is bounded — a capped page is stated. */}
        {windowNotice && (
          <div
            role="note"
            aria-label="Order window truncated"
            className="w-full rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] font-bold text-amber-200"
          >
            {windowNotice}
          </div>
        )}

        {/* The Delivery alias merge failed: Delivery tickets for linked
            outlets may be missing while the direct rows stay visible. */}
        {aliasStoreDegraded && (
          <div
            role="note"
            aria-label="Delivery orders unavailable"
            className="w-full rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] font-bold text-amber-200 flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              Delivery orders for linked outlets could not be loaded — Delivery
              tickets may be missing from this makeline.
            </span>
            <button
              type="button"
              onClick={refresh}
              className="px-3 py-1 rounded-lg bg-[#0E4825] text-amber-200 font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* This role cannot issue the Delivery alias read: a linked outlet's
            Delivery tickets never reach this makeline, so say it instead of
            presenting the direct rows as the complete kitchen queue. */}
        {deliveryAliasExcluded && (
          <div
            role="note"
            aria-label="Delivery-linked orders excluded"
            className="w-full rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] font-bold text-amber-200"
          >
            Delivery-linked orders are not counted for this role.
          </div>
        )}
      </header>

      {/* Phone: one makeline column at a time. CSS-only hiding keeps all three
          columns mounted, so timers, checklist state and SLA announcements for
          off-tab tickets keep running. Desktop shows all three as before. */}
      <nav className="lg:hidden flex gap-2 px-3 pt-3" role="group" aria-label="Makeline columns">
        {(
          [
            { id: 'pending', label: 'New', count: filteredPending.length },
            { id: 'preparing', label: 'Preparing', count: filteredPreparing.length },
            { id: 'ready', label: 'Ready', count: filteredReady.length },
          ] as const
        ).map((column) => {
          const active = mobileColumn === column.id;
          return (
            <button
              key={column.id}
              type="button"
              aria-pressed={active}
              onClick={() => setMobileColumn(column.id)}
              className={`flex-1 min-h-11 rounded-xl px-2 text-xs font-black uppercase tracking-wider border transition-colors ${
                active
                  ? 'bg-neutral-900 text-white border-neutral-700'
                  : 'text-neutral-400 border-transparent'
              }`}
            >
              {column.label} ({column.count})
            </button>
          );
        })}
      </nav>

      {/* Main 3-Column Makeline Kanban Grid. UX #14: scrolling belongs to the
          COLUMN, not to `main` — three nested vertical scrollers meant a drag
          over a ticket scrolled the ticket's item list instead of the
          makeline. `main` keeps the grid and hands vertical scroll down. */}
      <main className="flex-1 min-h-0 p-3 sm:p-4 grid grid-cols-1 grid-rows-[minmax(0,1fr)] lg:grid-rows-none lg:grid-cols-3 gap-4 lg:overflow-hidden">
        {/* Column 1: New KOTs (Pending) */}
        <section
          aria-label="New KOTs"
          className={`${
            mobileColumn === 'pending' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 rounded-2xl bg-[#090909] border border-neutral-800/80 overflow-hidden`}
        >
          <div className="p-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
              <h2 className="text-sm font-black uppercase tracking-wider text-white">
                New KOTs (To Start)
              </h2>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/40 text-emerald-400 font-mono text-xs font-black">
              {filteredPending.length}
            </span>
          </div>

          <div className="flex-1 min-h-0 p-3 space-y-3.5 overflow-y-auto overscroll-contain">
            {renderColumnBody(
              pendingColumn,
              filteredPending,
              filteredPending.length === 0 && hiddenPending > 0 ? (
                renderFilteredEmpty(
                  <ChefHat className="w-8 h-8 stroke-1 text-amber-500/80 mb-1" />,
                  hiddenPending,
                  `No ${channelFilterLabel} orders waiting.`,
                  'New KOTs orders'
                )
              ) : (
                <div className="h-48 rounded-xl border border-dashed border-neutral-800 flex flex-col items-center justify-center text-center p-4 text-neutral-300">
                  <ChefHat className="w-8 h-8 stroke-1 text-neutral-500 mb-1" aria-hidden="true" />
                  <p className="text-xs font-bold">No new orders waiting.</p>
                  <p className="text-xs text-neutral-400">Kitchen grill is clear.</p>
                </div>
              ),
              'Loading new KOTs'
            )}
          </div>
        </section>

        {/* Column 2: On The Grill (Preparing) */}
        <section
          aria-label="On The Grill"
          className={`${
            mobileColumn === 'preparing' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 rounded-2xl bg-[#090909] border border-neutral-800/80 overflow-hidden`}
        >
          <div className="p-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#FF6600]" aria-hidden="true" />
              <h2 className="text-sm font-black uppercase tracking-wider text-white">
                On The Grill (Cooking)
              </h2>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-orange-950 border border-orange-500/40 text-orange-400 font-mono text-xs font-black">
              {filteredPreparing.length}
            </span>
          </div>

          <div className="flex-1 min-h-0 p-3 space-y-3.5 overflow-y-auto overscroll-contain">
            {renderColumnBody(
              preparingColumn,
              filteredPreparing,
              filteredPreparing.length === 0 && hiddenPreparing > 0 ? (
                renderFilteredEmpty(
                  <Flame className="w-8 h-8 stroke-1 text-amber-500/80 mb-1" />,
                  hiddenPreparing,
                  `No ${channelFilterLabel} orders on the grill.`,
                  'orders on the grill'
                )
              ) : (
                <div className="h-48 rounded-xl border border-dashed border-neutral-800 flex flex-col items-center justify-center text-center p-4 text-neutral-300">
                  <Flame className="w-8 h-8 stroke-1 text-neutral-500 mb-1" aria-hidden="true" />
                  <p className="text-xs font-bold">No burgers on the grill.</p>
                  <p className="text-xs text-neutral-400">Accept orders to start cooking.</p>
                </div>
              ),
              'Loading grill orders'
            )}
          </div>
        </section>

        {/* Column 3: Ready / Packing */}
        <section
          aria-label="Ready at Counter"
          className={`${
            mobileColumn === 'ready' ? 'flex' : 'hidden lg:flex'
          } flex-col min-h-0 rounded-2xl bg-[#090909] border border-neutral-800/80 overflow-hidden`}
        >
          <div className="p-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-500" aria-hidden="true" />
              <h2 className="text-sm font-black uppercase tracking-wider text-white">
                Ready at Counter (Packing)
              </h2>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-blue-950 border border-blue-500/40 text-blue-400 font-mono text-xs font-black">
              {filteredReady.length}
            </span>
          </div>

          <div className="flex-1 min-h-0 p-3 space-y-3.5 overflow-y-auto overscroll-contain">
            {renderColumnBody(
              readyColumn,
              filteredReady,
              filteredReady.length === 0 && hiddenReady > 0 ? (
                renderFilteredEmpty(
                  <CheckCircle2 className="w-8 h-8 stroke-1 text-amber-500/80 mb-1" />,
                  hiddenReady,
                  `No ${channelFilterLabel} orders ready for handover.`,
                  'ready orders'
                )
              ) : (
                <div className="h-48 rounded-xl border border-dashed border-neutral-800 flex flex-col items-center justify-center text-center p-4 text-neutral-300">
                  <CheckCircle2 className="w-8 h-8 stroke-1 text-neutral-500 mb-1" aria-hidden="true" />
                  <p className="text-xs font-bold">No orders waiting for handover.</p>
                  <p className="text-xs text-neutral-400">All prepared orders dispatched.</p>
                </div>
              ),
              'Loading ready orders'
            )}
          </div>
        </section>
      </main>

      <KDSQuick86Drawer
        isOpen={is86DrawerOpen && canWriteOrders}
        onClose={() => setIs86DrawerOpen(false)}
        branchId={drawerBranchId}
        branchName={drawerBranchName}
        branchDirectoryState={branchDirectoryFailed ? 'error' : 'ok'}
        onRetryBranchDirectory={() => {
          void refetchBranchDirectory();
        }}
        isGlobalRole={isGlobalRole(user?.role)}
        canEdit={canWriteOrders}
        branchOptions={
          showOutletPicker
            ? outletOptions.map((option) => ({
                id: option.id,
                name: option.name,
              }))
            : undefined
        }
        onBranchChange={handleOutletChange}
      />
    </div>
  );
}

export default KDSPage;


