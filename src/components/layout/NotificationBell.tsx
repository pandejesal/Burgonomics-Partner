import { Link } from 'react-router-dom';
import { useNotifications } from '@/hooks/useNotifications';
import { useAuthStore } from '@/stores/authStore';
import { canAccessRoute } from '@/core/auth/routePolicy';
import { Bell } from 'lucide-react';

export function NotificationBell() {
  const { unreadCount, unreadCountDegraded } = useNotifications();
  const { user } = useAuthStore();

  // /notifications is denied for roles outside the policy allowlist
  // (e.g. branch_staff) — hide the bell instead of linking to a bounce.
  if (!canAccessRoute(user?.role, '/notifications')) {
    return null;
  }

  return (
    <Link
      to="/notifications"
      className="relative grid h-11 w-11 place-items-center hover:bg-primary/5 rounded-xl transition-colors cursor-pointer"
      title="Notifications"
      aria-label={
        unreadCount > 0
          ? `Notifications, ${unreadCount}${unreadCountDegraded ? '+' : ''} unread`
          : 'Notifications'
      }
    >
      <Bell className="w-5 h-5 text-text-secondary" aria-hidden="true" />
      {unreadCount > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-1 -right-1 min-w-4.5 h-4.5 px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center shadow-xs"
        >
          {unreadCount > 9 ? '9+' : `${unreadCount}${unreadCountDegraded ? '+' : ''}`}
        </span>
      )}
    </Link>
  );
}
