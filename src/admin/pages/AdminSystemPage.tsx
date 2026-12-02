import React, { Suspense, lazy } from "react";
// Each /admin/system tab is a separate route (see AdminRoutes). Load only the
// tab being opened instead of bundling all diagnostics panels into one chunk.
const SystemDashboardTab = lazy(() =>
  import("./system/SystemDashboardTab").then((m) => ({
    default: m.SystemDashboardTab,
  }))
);
// Metrics tab pulls in recharts — code-split so diagnostics visits don't
// tax every admin bundle load.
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
const SystemRedisTab = lazy(() =>
  import("./system/SystemRedisTab").then((m) => ({
    default: m.SystemRedisTab,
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

interface AdminSystemPageProps {
  activeView:
    | "overview"
    | "health"
    | "metrics"
    | "queues"
    | "redis"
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
      case "health":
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
      case "jobs":
        return <SystemQueueTab />;
      case "redis":
        return <SystemRedisTab />;
      case "database":
        return <SystemDatabaseTab />;
      case "apis":
        return <SystemApiTab />;
      case "logs":
      case "audit":
        return <SystemLogsTab />;
      case "feature-flags":
        return <SystemFeatureFlagsTab />;
      case "security":
        return <SystemSecurityTab />;
      case "settings":
        return <SystemSettingsTab />;
      default:
        return <SystemDashboardTab />;
    }
  };

  // The /admin/system route owns the single SystemOperationsLayout shell
  // (header, sidebar, permission filter, mobile tab bar). Wrapping again here
  // mounted a second shell inside the first and collapsed every tab panel to
  // the ~58px screenshot defect. One Suspense boundary serves every lazy tab.
  return (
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
  );
};
export default AdminSystemPage;
