import { Link } from 'react-router-dom';
import { useNotifications } from '@/hooks/useNotifications';
import { useAuthStore } from '@/stores/authStore';
import { canAccessRoute } from '@/core/auth/routePolicy';
import { Bell } from 'lucide-react';

function AuthorizedNotificationBell() {
  const { unreadCount, unreadCountDegraded } = useNotifications();

  // A degraded count with a zero fallback is UNKNOWN, not "nothing unread":
  // the all-read 50-row window can hide unread rows outside it. Keep an
  // amber marker so the bell never reads as fully caught up. A non-degraded
  // zero is a proven zero and renders nothing.
  const showUnreadCount = unreadCount > 0;
  const unreadCountUnavailable = unreadCountDegraded && unreadCount === 0;

  return (
    <Link
      to="/notifications"
      className="relative grid h-11 w-11 place-items-center hover:bg-primary/5 rounded-xl transition-colors cursor-pointer"
      title="Notifications"
      aria-label={
        showUnreadCount
          ? `Notifications, ${unreadCount}${unreadCountDegraded ? '+' : ''} unread`
          : unreadCountUnavailable
            ? 'Notifications, unread count unavailable'
            : 'Notifications'
      }
    >
      <Bell className="w-5 h-5 text-text-secondary" aria-hidden="true" />
      {showUnreadCount && (
        <span
          aria-hidden="true"
          className="absolute -top-1 -right-1 min-w-4.5 h-4.5 px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center shadow-xs"
        >
          {unreadCount > 9 ? '9+' : `${unreadCount}${unreadCountDegraded ? '+' : ''}`}
        </span>
      )}
      {unreadCountUnavailable && (
        <span
          aria-hidden="true"
          data-testid="notification-unread-unavailable"
          className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-amber-400 border border-white dark:border-neutral-900 shadow-xs"
        />
      )}
    </Link>
  );
}

export function NotificationBell() {
  const { user } = useAuthStore();

  // /notifications is denied for roles outside the policy allowlist
  // (e.g. branch_staff) — hide the bell before mounting the query hook so
  // restricted roles trigger zero Firestore reads on layout mount.
  if (!canAccessRoute(user?.role, '/notifications')) {
    return null;
  }

  return <AuthorizedNotificationBell />;
}
