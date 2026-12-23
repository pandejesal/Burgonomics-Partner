import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { db } from '@/config/firebase';
import {
  collection,
  query,
  orderBy,
  getDocs,
  doc,
  updateDoc,
  Timestamp,
  limit,
  where,
  getAggregateFromServer,
  count,
} from 'firebase/firestore';
import { toast } from 'sonner';
import type { Notification, NotificationType } from '@/types';

// F15: every failure on this screen used to be swallowed (queryFn returned []
// after a console.warn, markAllAsRead caught and logged, and the caller's
// fire-and-forget .mutate() never saw a rejection) — so the badge dropped to
// zero and "Mark all as read" reported nothing while rules denied the writes.
// Errors now reject the mutation AND raise a toast; read failures surface as
// an inline role="alert" on NotificationsPage.
const readFailCopy = 'Notifications could not be read.';

/**
 * Collapses the server's open-ended notification vocabulary onto the four
 * client types the inbox tabs and row icons understand.
 *
 * Server writers use values like NEW_KOT, ORDER_STATUS_UPDATE,
 * TICKET_ESCALATION, support_reply, chat_message and operational. Filtering on
 * exact `type === 'order' | 'ticket'` put nearly every real row in no tab, so
 * the tabs read empty while the All tab was full. Matching is case-insensitive
 * and substring-based (a new *_KOT or TICKET_* type keeps working), with
 * ticket/support checked first so support_ticket stays a ticket. Unknown values
 * degrade to `system`; targetId is untouched.
 */
export function normalizeNotificationType(raw: unknown): NotificationType {
  const value = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (value.includes('ticket') || value.includes('support')) return 'ticket';
  if (value.includes('order') || value.includes('kot') || value.includes('refund')) return 'order';
  if (value.includes('chat') || value.includes('message')) return 'chat';
  return 'system';
}

// The inbox list is bounded: the page shows the newest rows only. The cap and
// the whole-inbox total travel together so no surface can present the window
// as the total (F7).
export const NOTIFICATION_INBOX_LIMIT = 50;

// Per-doc updateDoc calls are issued in chunks of this many concurrent
// writes, so a large unread inbox cannot fan out unbounded parallel writes.
const MARK_ALL_READ_CHUNK_SIZE = 400;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The inbox lives at `users/{uid}/notifications`: every server writer
 * (fcmClient.persistInboxDoc, fcm.service.markNotificationsRead) and
 * firestore.rules agree on that path. A top-level `notifications` collection
 * has rules that DENY client creates and no writer in any tree, so reading it
 * produced an always-empty list ("All caught up!") and unreadCount 0 — the
 * bell never lit and "Mark all as read" had nothing to update.
 */
function inboxCollection(userId: string) {
  return collection(db, 'users', userId, 'notifications');
}

export function useNotifications() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();

  const {
    data: notifications = [],
    isLoading,
    isError: isReadError,
    error: readError,
    refetch,
    isFetching: isRefetching,
  } = useQuery<Notification[]>({
    queryKey: ['notifications', userId],
    queryFn: async () => {
      if (!userId) return [];

      // Re-throw: returning [] here made a denied/failed read look identical
      // to "no notifications", so the unread badge silently read 0.
      const notifSnap = await getDocs(
        query(
          inboxCollection(userId),
          orderBy('createdAt', 'desc'),
          limit(NOTIFICATION_INBOX_LIMIT)
        )
      );

      // The path is the ownership fact; inbox docs carry no userId field.
      // Normalise `read`: legacy/partial docs may lack the field entirely.
      // `...d.data()` alone cast those to Notification.read === undefined,
      // violating the boolean type that the badge/page branch on. `type` is
      // normalised here too (see normalizeNotificationType) so every consumer
      // downstream sees the four client types, never a raw server value.
      return notifSnap.docs.map((d) => {
        const data = d.data();
        return {
          ...data,
          id: d.id,
          userId,
          // One malformed doc must not crash the whole inbox: title/message are
          // rendered directly, and `notificationTarget` calls `.trim()` on
          // targetId. Coerce them at the read boundary.
          title: typeof data.title === 'string' ? data.title : '',
          message: typeof data.message === 'string' ? data.message : '',
          targetId: typeof data.targetId === 'string' ? data.targetId : undefined,
          type: normalizeNotificationType(data.type),
          read: data.read === true,
        };
      }) as Notification[];
    },
    enabled: !!userId,
    retry: 1,
  });

  // The list above is capped for display, but markAllAsRead scans the whole
  // inbox and the page must not print the window as the total. Count on the
  // server instead: total minus read===true. The subtraction (not
  // where('read','!=',true)) keeps docs missing `read` counted unread,
  // matching markAllAsRead's client-side filter. The same aggregate returns
  // the whole-inbox total for the cap disclosure.
  const {
    data: inboxCounts,
    isError: isUnreadCountError,
  } = useQuery<{ total: number; unread: number }>({
    queryKey: ['notifications-unread-count', userId],
    queryFn: async () => {
      if (!userId) return { total: 0, unread: 0 };
      const inbox = inboxCollection(userId);
      const [totalSnap, readSnap] = await Promise.all([
        getAggregateFromServer(inbox, { total: count() }),
        getAggregateFromServer(query(inbox, where('read', '==', true)), {
          readTotal: count(),
        }),
      ]);
      const total = totalSnap.data().total;
      return { total, unread: Math.max(0, total - readSnap.data().readTotal) };
    },
    enabled: !!userId,
    retry: 1,
  });

  const invalidateInboxQueries = (targetUserId: string | null) => {
    if (!targetUserId) return;
    queryClient.invalidateQueries({ queryKey: ['notifications', targetUserId] });
    queryClient.invalidateQueries({
      queryKey: ['notifications-unread-count', targetUserId],
    });
  };

  // Account isolation: snapshot the initiating account in onMutate context.
  // Mutation options are re-set on every render, so an account switch while
  // a write is in flight would otherwise make onSuccess invalidate the NEW
  // account's query and leave the initiating account's cache stale.
  const markAsRead = useMutation({
    onMutate: async () => ({ userId }),
    mutationFn: async (notificationId: string) => {
      if (!userId) {
        throw new Error('You must be signed in to mark a notification as read.');
      }
      const notifRef = doc(db, 'users', userId, 'notifications', notificationId);
      await updateDoc(notifRef, {
        read: true,
        readAt: Timestamp.now(),
      });
    },
    onSuccess: (_data, _variables, context) => {
      invalidateInboxQueries(context?.userId ?? userId);
    },
    onError: (err) => {
      toast.error('Marked as read FAILED — the notification is still unread.', {
        description: errorText(err),
      });
    },
  });

  const markAllAsRead = useMutation({
    // Snapshot the initiating account (see markAsRead) so onSettled
    // invalidates that account even if auth changes mid-flight.
    onMutate: async () => ({ userId }),
    mutationFn: async () => {
      if (!userId) {
        throw new Error('You must be signed in to mark notifications as read.');
      }

      // Client-side read filter, NOT where('read','==',false): docs missing
      // the `read` field are counted unread by the badge (!read) and shown
      // unread by the page, but a server equality filter excludes missing
      // fields — "Mark all as read" left exactly those docs unread forever.
      const notifSnap = await getDocs(inboxCollection(userId));

      // Per-doc updateDoc, settled individually in bounded chunks.
      // `set(merge)` CANNOT tolerate a deleted doc: it recreates a zombie
      // holding only {read, readAt}, and a batch .update() fails the whole
      // chunk when one doc was deleted after the read. updateDoc on a
      // deleted doc rejects not-found for THAT doc alone (allSettled), so
      // the rest still mark read and the failure is counted honestly below.
      // Reject loudly: this used to be wrapped in a catch that only logged,
      // so onSuccess still invalidated the cache and the caller showed a
      // success path for writes Firestore had denied.
      const docs = notifSnap.docs.filter((d) => d.data().read !== true);
      let markedCount = 0;
      let failedCount = 0;
      let firstFailure: unknown;

      for (let offset = 0; offset < docs.length; offset += MARK_ALL_READ_CHUNK_SIZE) {
        const chunk = docs.slice(offset, offset + MARK_ALL_READ_CHUNK_SIZE);
        const readAt = Timestamp.now();
        const results = await Promise.allSettled(
          chunk.map((d) => updateDoc(d.ref, { read: true, readAt })),
        );
        for (const result of results) {
          if (result.status === 'fulfilled') {
            markedCount += 1;
          } else {
            failedCount += 1;
            firstFailure ??= result.reason;
          }
        }
      }

      if (failedCount > 0) {
        // A batch where NOTHING was marked read is a total failure, not a
        // partial one: the old single "Partial failure" sentence for 0 of N
        // made the page say "Some notifications may still be unread." when
        // every write had been denied.
        if (markedCount === 0) {
          throw new Error(
            `No notifications could be marked read: 0 of ${docs.length} were marked read; ` +
              `${failedCount} failed: ${errorText(firstFailure)}`
          );
        }
        throw new Error(
          `Partial failure: marked ${markedCount} of ${docs.length} notifications as read; ` +
            `${failedCount} could not be marked read: ${errorText(firstFailure)}`
        );
      }
    },
    onSettled: (_data, _error, _variables, context) => {
      invalidateInboxQueries(context?.userId ?? userId);
    },
    onError: (err) => {
      toast.error('Notifications were not all marked as read.', {
        description: errorText(err),
      });
    },
  });

  // Server count wins when present; the capped-list count is only the
  // pre-load/degraded fallback - and until the aggregate lands it is a LOWER
  // BOUND, not a proven count (the 50-row window can hide older unread rows),
  // so it must carry the same degraded marker while pending.
  const unreadCountDegraded = isUnreadCountError || !inboxCounts;
  const unreadCount =
    inboxCounts?.unread ?? notifications.filter((n) => !n.read).length;
  /**
   * Whole-inbox document total (undefined until the aggregate read lands) and
   * whether the displayed list is a capped window of it. Consumers must render
   * the total, never `notifications.length`, when this is known.
   */
  const inboxTotal = inboxCounts?.total;
  const inboxCapped =
    inboxTotal !== undefined && inboxTotal > notifications.length;

  return {
    notifications,
    isLoading,
    isReadError,
    readError,
    readFailCopy,
    unreadCount,
    /** True when the server aggregate failed: `unreadCount` is then a list
     *  fallback (a lower bound while the inbox is capped), never the total. */
    unreadCountDegraded,
    inboxTotal,
    inboxCapped,
    inboxLimit: NOTIFICATION_INBOX_LIMIT,
    /** Real retry for the inbox read (the page's error banner button). */
    refetchNotifications: refetch,
    isRefetching,
    markAsRead,
    markAllAsRead,
  };
}
