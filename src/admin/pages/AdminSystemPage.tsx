import React, { Suspense, lazy } from "react";
// Each /admin/system tab is a separate route (see AdminRoutes). Load only the
// tab being opened instead of bundling all diagnostics panels into one chunk.
const SystemDashboardTab = lazy(() =>
  import("./system/SystemDashboardTab").then((m) => ({
    default: m.SystemDashboardTab,
  }))
);
// Metrics tab is the only heavy diagnostics view, so it stays code-split
// instead of landing in every admin bundle load. (It no longer pulls charting
// libraries: the panels measure API liveness and the KOT outbox.)
const SystemMetricsTab = lazy(() =>
  import("./system/SystemMetricsTab").then((m) => ({
    default: m.SystemMetricsTab,
  }))
);
const SystemQueueTab = lazy(() =>
  import("./system/SystemQueueTab").then((m) => ({
    default: m.SystemQueueTab,
  }))
);
const SystemCronJobsTab = lazy(() =>
  import("./system/SystemCronJobsTab").then((m) => ({
    default: m.SystemCronJobsTab,
  }))
);
const SystemCacheTab = lazy(() =>
  import("./system/SystemCacheTab").then((m) => ({
    default: m.SystemCacheTab,
  }))
);
const SystemDatabaseTab = lazy(() =>
  import("./system/SystemDatabaseTab").then((m) => ({
    default: m.SystemDatabaseTab,
  }))
);
const SystemApiTab = lazy(() =>
  import("./system/SystemApiTab").then((m) => ({
    default: m.SystemApiTab,
  }))
);
const SystemLogsTab = lazy(() =>
  import("./system/SystemLogsTab").then((m) => ({
    default: m.SystemLogsTab,
  }))
);
// W9-R3-F2: Audits & Events is its own surface reading the real
// admin_audit_logs ledger, not the console log buffer.
const SystemAuditTab = lazy(() =>
  import("./system/SystemAuditTab").then((m) => ({
    default: m.SystemAuditTab,
  }))
);
const SystemFeatureFlagsTab = lazy(() =>
  import("./system/SystemFeatureFlagsTab").then((m) => ({
    default: m.SystemFeatureFlagsTab,
  }))
);
const SystemSecurityTab = lazy(() =>
  import("./system/SystemSecurityTab").then((m) => ({
    default: m.SystemSecurityTab,
  }))
);
const SystemSettingsTab = lazy(() =>
  import("./system/SystemSettingsTab").then((m) => ({
    default: m.SystemSettingsTab,
  }))
);

interface SystemTabErrorBoundaryProps {
  resetKey: string;
  children: React.ReactNode;
}

interface SystemTabErrorBoundaryState {
  hasError: boolean;
  prevResetKey: string;
  retryCount: number;
}

/**
 * A failed lazy tab import (stale chunk after deploy, offline) or a tab that
 * throws during render must not blank the whole admin shell. Show a local,
 * recoverable alert instead. The raw error message/stack is never rendered —
 * it can contain deployment paths — only its name is logged.
 */
class SystemTabErrorBoundary extends React.Component<
  SystemTabErrorBoundaryProps,
  SystemTabErrorBoundaryState
> {
  constructor(props: SystemTabErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, prevResetKey: props.resetKey, retryCount: 0 };
  }

  static getDerivedStateFromError(error: Error): Partial<SystemTabErrorBoundaryState> {
    void error;
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: SystemTabErrorBoundaryProps,
    state: SystemTabErrorBoundaryState
  ): Partial<SystemTabErrorBoundaryState> | null {
    if (props.resetKey !== state.prevResetKey) {
      return { hasError: false, prevResetKey: props.resetKey };
    }
    return null;
  }

  componentDidCatch(error: Error) {
    console.error("System tab failed to load", { name: error?.name ?? "Error" });
  }

  private handleRetry = () => {
    this.setState((prev) => ({ hasError: false, retryCount: prev.retryCount + 1 }));
  };

  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" className="space-y-4 p-6">
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
            Couldn’t load this system view
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            This view failed to load. You can try again, or open another system
            section from the sidebar.
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="min-h-11 rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white dark:bg-gray-100 dark:text-gray-900"
          >
            Try again
          </button>
        </div>
      );
    }
    return (
      <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>
    );
  }
}

interface AdminSystemPageProps {
  activeView:
    | "overview"
    | "metrics"
    | "queues"
    | "cache"
    | "database"
    | "apis"
    | "logs"
    | "audit"
    | "feature-flags"
    | "jobs"
    | "security"
    | "settings";
}

export const AdminSystemPage: React.FC<AdminSystemPageProps> = ({ activeView }) => {
  const renderTabContent = () => {
    switch (activeView) {
      case "overview":
        return <SystemDashboardTab />;
      case "metrics":
        return (
          <Suspense
            fallback={
              <div role="status" aria-label="Loading system metrics">
                <span className="text-xs font-bold uppercase tracking-widest text-gray-400 animate-pulse">
                  Loading system metrics...
                </span>
              </div>
            }
          >
            <SystemMetricsTab />
          </Suspense>
        );
      case "queues":
        return <SystemQueueTab />;
      case "jobs":
        return <SystemCronJobsTab />;
      case "cache":
        return <SystemCacheTab />;
      case "database":
        return <SystemDatabaseTab />;
      case "apis":
        return <SystemApiTab />;
      case "logs":
        return <SystemLogsTab />;
      case "audit":
        return <SystemAuditTab />;
      case "feature-flags":
        return <SystemFeatureFlagsTab />;
      case "security":
        return <SystemSecurityTab />;
      case "settings":
        return <SystemSettingsTab />;
      default:
        // An unrecognised view (bad deep link, stale route param) must not
        // masquerade as the dashboard — say so plainly instead.
        return (
          <div role="alert" className="space-y-2 p-6">
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              Unknown system view
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              The requested view “{String(activeView)}” is not available. Open a
              system section from the sidebar instead.
            </p>
          </div>
        );
    }
  };

  // The /admin/system route owns the single SystemOperationsLayout shell
  // (header, sidebar, permission filter, mobile tab bar). Wrapping again here
  // mounted a second shell inside the first and collapsed every tab panel to
  // the ~58px screenshot defect. One Suspense boundary serves every lazy tab.
  return (
    <SystemTabErrorBoundary resetKey={activeView}>
      <Suspense
        fallback={
          <div role="status" aria-label="Loading system view">
            <span className="text-xs font-bold uppercase tracking-widest text-gray-400 animate-pulse">
              Loading system view...
            </span>
          </div>
        }
      >
        {renderTabContent()}
      </Suspense>
    </SystemTabErrorBoundary>
  );
};
export default AdminSystemPage;
