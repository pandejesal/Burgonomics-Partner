import { Navigate, Outlet, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useAuthContext } from './AuthContext';
import type { UserRole } from '@/types';
import { Spinner } from '@/components/ui/Spinner';
import { Lock } from 'lucide-react';
import { canAccessRoute } from './routePolicy';

export interface ProtectedRouteProps {
  allowedRoles?: UserRole[];
  children?: ReactNode;
}

export function ProtectedRoute({ allowedRoles, children }: ProtectedRouteProps) {
  const { user, loading, isAuthenticated, isSessionLocked, signOut } = useAuthContext();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0A0A0A] flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    // Carry the attempted location so LoginPage can return there after a
    // successful sign-in (a tray tap / app link while signed out used to land
    // on /dashboard, losing the target).
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  // Session lock screen: staff PIN sign-in is retired (P-70, fail-closed), so
  // the only recovery path is signing out and back in with email + password.
  if (isSessionLocked) {
    return (
      <div className="min-h-screen bg-[#0A0A0A] flex items-center justify-center p-4 text-white z-50">
        <div className="w-full max-w-sm bg-[#112415] border border-[#1E3A24] rounded-3xl p-6 shadow-2xl space-y-6 text-center">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#0E4825] border border-[#4ADE80]/30 flex items-center justify-center text-[#4ADE80]">
            <Lock className="w-7 h-7" />
          </div>

          <div>
            <h2 className="text-xl font-black text-white">Terminal Locked</h2>
            <p className="text-xs text-zinc-400 mt-1">
              Sign out and sign back in with email and password to continue your shift.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full py-2.5 text-zinc-400 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  // Role Gatekeeper — explicit allowlist wins; otherwise the enforced
  // route policy applies (default-deny, so unlisted routes are NOT open).
  const permitted = allowedRoles
    ? allowedRoles.includes(user.role)
    : canAccessRoute(user.role, location.pathname);
  if (!permitted) {
    // If Kitchen staff tries to access non-KDS routes, send directly to /kds
    if (user.role === 'branch_staff') {
      return <Navigate to="/kds" replace />;
    }
    return <Navigate to="/dashboard" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
}

export default ProtectedRoute;
