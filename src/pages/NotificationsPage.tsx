import React, { useState, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useNotifications } from '@/hooks/useNotifications';
import { notificationTarget } from '@/utils/notificationTarget';
import type { Notification } from '@/types';
import { Spinner } from '@/components/ui/Spinner';
import {
  Bell,
  CheckCheck,
  ShoppingBag,
  Ticket,
  Info,
  Settings,
  CheckCircle2,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';

type NotificationTab = 'all' | 'order' | 'ticket' | 'system';

/**
 * Trailing sentence for the mark-all failure banner.
 *
 * A partial batch DID mark some rows read (the hook rejects with
 * "Partial failure: marked N of M …"), so the old unconditional
 * "Nothing was marked read." contradicted the message right before it.
 */
export function markAllReadOutcomeCopy(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // "Partial failure: marked 0 of 3 …" is not partial in any useful sense:
  // nothing was marked. Older hook builds could emit that wording, so the
  // page treats a zero-marked batch as a total failure either way.
  const partiallyMarked =
    message.startsWith('Partial failure') && !/\bmarked 0 of\b/.test(message);
  return partiallyMarked ? 'Some notifications may still be unread.' : 'Nothing was marked read.';
}

/**
 * Row time for the inbox. A missing or unreadable timestamp is said plainly
 * ("Time not recorded") instead of the old "Just now", which invented a fresh
 * arrival for a doc that carries no time at all. "Recent" survives only for a
 * value that EXISTED but threw while being formatted.
 */
export function notificationTimeAgo(createdAt: unknown): string {
  if (createdAt === null || createdAt === undefined || createdAt === '') {
    return 'Time not recorded';
  }
  try {
    const candidate = createdAt as { toDate?: () => Date };
    const date =
      typeof candidate?.toDate === 'function'
        ? candidate.toDate()
        : createdAt instanceof Date
          ? createdAt
          : new Date(createdAt as string | number);
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'Time not recorded';
    return formatDistanceToNow(date, { addSuffix: true });
  } catch {
    return 'Recent';
  }
}

export function NotificationsPage() {
  const {
    notifications = [],
    // Server total (hook counts the whole inbox); the displayed list is
    // capped, so deriving the badge from it undercounts unread.
    unreadCount: serverUnreadCount,
    /** True when the server aggregate failed and the badge is a list count. */
    unreadCountDegraded,
    /** Whole-inbox total and cap flag: the list is only a window (F7). */
    inboxTotal,
    inboxCapped,
    inboxLimit,
    isLoading,
    isReadError,
    readFailCopy,
    refetchNotifications,
    isRefetching,
    markAsRead,
    markAllAsRead,
  } = useNotifications();
  const [activeTab, setActiveTab] = useState<NotificationTab>('all');
  const navigate = useNavigate();

  // Inbox reads clear-on-read, then land on the linked record: mark read (the
  // same single-doc write as the tick) and follow the resolved target. Rows
  // without a target are rendered non-interactive, never as dead buttons.
  const openNotification = (notif: Notification, target: string) => {
    if (!notif.read && markAsRead) markAsRead.mutate(notif.id);
    navigate(target);
  };

  const filteredNotifications = useMemo(() => {
    if (activeTab === 'all') return notifications;
    return notifications.filter((n) => {
      if (activeTab === 'system') return n.type !== 'order' && n.type !== 'ticket';
      return n.type === activeTab;
    });
  }, [notifications, activeTab]);

  const unreadCount =
    serverUnreadCount ?? notifications.filter((n) => !n.read).length;

  // A 50-row window with the count aggregate failed proves only a LOWER
  // BOUND: the total is unknown, so neither the All tab nor a cap notice may
  // present the window as the inbox. A short window still equals the total
  // (orderBy+limit returns fewer only when there are no more rows).
  const inboxWindowAtLimit =
    typeof inboxLimit === 'number' && notifications.length >= inboxLimit;
  const inboxTotalUnavailable = inboxTotal === undefined && inboxWindowAtLimit;
  const inboxCountLabel =
    inboxTotal ?? (inboxWindowAtLimit ? `${notifications.length}+` : notifications.length);
  // Degraded count with a zero fallback is "unknown", not "nothing unread":
  // the capped all-read window can hide unread rows outside it.
  const unreadCountUnavailable = unreadCountDegraded && unreadCount === 0;

  return (
    <div className="space-y-6 max-w-4xl mx-auto pb-16 select-none">
      {/* Header */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div>
          <h1 className="text-2xl font-black text-white tracking-wide flex items-center gap-2">
            <span>Notifications & Operational Alerts</span>
            {unreadCount > 0 && (
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-accent text-white font-bold">
                {unreadCount}
                {unreadCountDegraded ? '+' : ''} New
              </span>
            )}
            {unreadCountUnavailable && (
              <span
                role="status"
                aria-label="Unread count unavailable"
                className="text-xs px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold"
              >
                Unread count unavailable
              </span>
            )}
          </h1>
          <p className="text-xs text-neutral-400">
            Real-time incoming orders, ticket auto-escalations, and kitchen dispatch logs
          </p>
        </div>

        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => markAllAsRead && markAllAsRead.mutate()}
              disabled={markAllAsRead?.isPending}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-[#0E4825] hover:bg-[#135d30] text-emerald-300 rounded-xl font-bold text-xs transition-colors cursor-pointer border border-emerald-500/40"
            >
              <CheckCheck className="w-4 h-4" />
              <span>Mark all as read</span>
            </button>
          )}

          <Link
            to="/settings"
            className="p-2 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-400 hover:text-white transition-colors"
            title="Notification Settings"
          >
            <Settings className="w-4 h-4" />
          </Link>
        </div>
      </div>

      {/* F15: failures are announced inline (role=alert) as well as by toast —
          a denied read or denied batch must never look like "all caught up". */}
      {(isReadError || markAllAsRead?.isError) && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/40 bg-red-950/30 px-4 py-3 text-xs font-semibold text-red-300"
        >
          {isReadError && (
            <p>
              <span className="font-black uppercase tracking-wide">Read failed — </span>
              {readFailCopy} The list below may be incomplete, and the unread badge may be
              wrong.
            </p>
          )}
          {isReadError && (
            <button
              type="button"
              onClick={() => void refetchNotifications()}
              disabled={isRefetching}
              className="mt-2 min-h-11 px-4 py-2 rounded-xl bg-surface hover:bg-surface-hover border border-border text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
            >
              {isRefetching ? 'Retrying…' : 'Retry'}
            </button>
          )}
          {markAllAsRead?.isError && (
            <p className={isReadError ? 'mt-2 border-t border-red-500/20 pt-2' : ''}>
              <span className="font-black uppercase tracking-wide">Mark-all failed — </span>
              {markAllAsRead.error instanceof Error
                ? markAllAsRead.error.message
                : String(markAllAsRead.error)}{' '}
              {markAllReadOutcomeCopy(markAllAsRead.error)}
            </p>
          )}
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 p-1 rounded-2xl bg-neutral-900 border border-neutral-800 overflow-x-auto">
        <button
          type="button"
          aria-pressed={activeTab === 'all'}
          onClick={() => setActiveTab('all')}
          className={`min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
            activeTab === 'all'
              ? 'bg-[#0E4825] text-emerald-300 shadow-xs'
              : 'text-neutral-400 hover:text-white'
          }`}
        >
          All ({inboxCountLabel})
        </button>

        <button
          type="button"
          aria-pressed={activeTab === 'order'}
          onClick={() => setActiveTab('order')}
          className={`min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
            activeTab === 'order'
              ? 'bg-orange-600 text-white shadow-xs'
              : 'text-neutral-400 hover:text-white'
          }`}
        >
          <ShoppingBag className="w-3.5 h-3.5" />
          <span>Orders</span>
        </button>

        <button
          type="button"
          aria-pressed={activeTab === 'ticket'}
          onClick={() => setActiveTab('ticket')}
          className={`min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
            activeTab === 'ticket'
              ? 'bg-amber-600 text-white shadow-xs'
              : 'text-neutral-400 hover:text-white'
          }`}
        >
          <Ticket className="w-3.5 h-3.5" />
          <span>Tickets</span>
        </button>

        <button
          type="button"
          aria-pressed={activeTab === 'system'}
          onClick={() => setActiveTab('system')}
          className={`min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
            activeTab === 'system'
              ? 'bg-cyan-700 text-white shadow-xs'
              : 'text-neutral-400 hover:text-white'
          }`}
        >
          <Info className="w-3.5 h-3.5" />
          <span>System Alerts</span>
        </button>
      </div>

      {/* F7: the list is a bounded window. The tab shows the server total and
          this line says so; the window is never presented as the inbox. When
          the aggregate failed, a full window is only a lower bound and the
          notice says the total is unavailable instead of disappearing. */}
      {inboxCapped ? (
        <p className="text-[11px] text-neutral-500" role="note">
          Showing the newest {notifications.length} of {inboxTotal} notifications. Older
          notifications are not listed.
        </p>
      ) : inboxTotalUnavailable ? (
        <p className="text-[11px] text-neutral-500" role="note">
          Showing the newest {notifications.length} notifications. The inbox may hold more
          — total unavailable.
        </p>
      ) : null}

      {/* Notification Stream List */}
      {isLoading ? (
        <div className="flex justify-center py-20">
          <Spinner size="lg" />
        </div>
      ) : filteredNotifications.length === 0 ? (
        <div className="text-center py-16 bg-neutral-900/40 rounded-3xl border border-dashed border-neutral-800 p-8">
          <Bell className="w-12 h-12 mx-auto text-neutral-600 mb-3" aria-hidden="true" />
          {isReadError ? (
            <>
              <h3 className="font-bold text-white text-base">Could not load notifications</h3>
              <p className="text-xs text-neutral-500 mt-1">
                The inbox could not be read — showing an empty list here would be a lie.
              </p>
              <button
                type="button"
                onClick={() => void refetchNotifications()}
                disabled={isRefetching}
                className="mt-4 min-h-11 px-4 py-2 rounded-xl bg-[#0E4825] border border-emerald-500/40 text-emerald-300 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
              >
                {isRefetching ? 'Retrying…' : 'Retry'}
              </button>
            </>
          ) : notifications.length === 0 ? (
            <>
              <h3 className="font-bold text-white text-base">All Caught Up!</h3>
              <p className="text-xs text-neutral-500 mt-1">
                No active notifications in this category.
              </p>
            </>
          ) : (
            <>
              <h3 className="font-bold text-white text-base">
                No notifications in this category
              </h3>
              <p className="text-xs text-neutral-500 mt-1">
                Notifications exist in other categories.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('all')}
                className="mt-4 min-h-11 px-4 py-2 rounded-xl bg-[#0E4825] border border-emerald-500/40 text-emerald-300 text-xs font-bold transition-colors cursor-pointer"
              >
                Show all notifications
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="bg-neutral-900 rounded-3xl border border-neutral-800 divide-y divide-neutral-850 overflow-hidden shadow-xl">
          {filteredNotifications.map((notif) => {
            const timeAgo = notificationTimeAgo(notif.createdAt);

            const isOrder = notif.type === 'order';
            const isTicket = notif.type === 'ticket';
            const target = notificationTarget(notif.type, notif.targetId);

            return (
              <div
                key={notif.id}
                data-notification-id={notif.id}
                role={target ? 'button' : undefined}
                tabIndex={target ? 0 : undefined}
                aria-label={target ? `Open ${notif.title}` : undefined}
                onClick={target ? () => openNotification(notif, target) : undefined}
                onKeyDown={
                  target
                    ? (event) => {
                        // The tick button owns its own keyboard activation.
                        if (event.target !== event.currentTarget) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openNotification(notif, target);
                        }
                      }
                    : undefined
                }
                className={`flex items-start gap-4 p-4 sm:p-5 transition-colors ${
                  target ? 'cursor-pointer' : ''
                } ${!notif.read ? 'bg-emerald-950/20' : 'hover:bg-neutral-850/40'}`}
              >
                {!notif.read && <span className="sr-only">Unread</span>}
                <div
                  className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 border ${
                    isOrder
                      ? 'bg-orange-950/60 border-orange-800/60 text-orange-400'
                      : isTicket
                      ? 'bg-amber-950/60 border-amber-800/60 text-amber-400'
                      : 'bg-emerald-950/60 border-emerald-800/60 text-emerald-400'
                  }`}
                >
                  {isOrder ? (
                    <ShoppingBag className="w-5 h-5" />
                  ) : isTicket ? (
                    <Ticket className="w-5 h-5" />
                  ) : (
                    <Info className="w-5 h-5" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-black text-white text-sm">{notif.title}</p>
                    {!notif.read && (
                      <span className="w-2 h-2 rounded-full bg-[#FF6600] animate-pulse" />
                    )}
                  </div>
                  <p className="text-xs text-neutral-300 mt-1 leading-relaxed">
                    {notif.message}
                  </p>
                  <p className="text-[11px] text-neutral-500 font-medium mt-2">
                    {timeAgo}
                  </p>
                </div>

                {!notif.read && markAsRead && (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      markAsRead.mutate(notif.id);
                    }}
                    disabled={markAsRead.isPending}
                    className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 text-neutral-400 hover:text-emerald-400 rounded-xl hover:bg-neutral-800 transition-colors cursor-pointer"
                    title="Mark as read"
                    aria-label={`Mark “${notif.title}” as read`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default NotificationsPage;
