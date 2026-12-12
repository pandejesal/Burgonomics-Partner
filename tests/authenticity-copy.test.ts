import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Partner authenticity contract (owner spec): role and category surfaces speak
 * in plain staff language. Emoji are not used as role icons, and the marketing
 * middot subtitle pattern ("A · B") is not used for interface copy.
 *
 * These are source guards rather than render assertions on purpose: the screens
 * need auth stores, Firestore and router context, while the contract is about
 * the copy that ships. A plain-text scan fails loudly on any reintroduction.
 */

const read = (path: string) => readFileSync(path, "utf8");

/** Emoji that previously shipped as role/category interface glyphs. */
const RETIRED_INTERFACE_EMOJI = [
  "👑",
  "💻",
  "🎧",
  "🏢",
  "🏪",
  "👨‍🍳",
  "🎁",
  "🔄",
  "⏱",
  "🍔",
  "💳",
  "🐛",
  "💬",
  "📦",
  "🎫",
  "✅",
];

/** Files whose role, badge, filter or category labels carried those glyphs. */
const ROLE_LABEL_SURFACES = [
  "src/pages/SettingsPage.tsx",
  "src/pages/ChatPage.tsx",
  "src/pages/UsersPage.tsx",
  "src/pages/TicketDetailPage.tsx",
  "src/features/users/components/CreateStaffModal.tsx",
  "src/features/users/components/RolePermissionBadge.tsx",
  "src/features/tickets/components/TicketQueueTable.tsx",
  "src/features/tickets/components/TicketResolutionModal.tsx",
];

/**
 * Files whose subtitle was rewritten off the "A · B" pattern. None of them
 * carry a legitimate data separator, so a middot anywhere in the file is a
 * regression.
 */
const PLAIN_SUBTITLE_SURFACES = [
  "src/pages/ChatPage.tsx",
  "src/pages/LoginPage.tsx",
  "src/admin/pages/AdminAnalyticsPage.tsx",
  "src/admin/pages/AdminReconciliationPage.tsx",
  "src/admin/pages/system/SystemDashboardTab.tsx",
  "src/components/dashboard/RecentOrders.tsx",
];

describe("partner authenticity copy", () => {
  it("keeps emoji out of role, badge, filter and category labels", () => {
    for (const file of ROLE_LABEL_SURFACES) {
      const source = read(file);
      for (const glyph of RETIRED_INTERFACE_EMOJI) {
        expect(source, `${file} still renders ${glyph}`).not.toContain(glyph);
      }
    }
  });

  it("keeps role words intact after the glyph removal", () => {
    const settings = read("src/pages/SettingsPage.tsx");
    expect(settings).toContain("brand_owner: 'Brand Owner / Global Admin'");
    expect(settings).toContain("branch_staff: 'Kitchen Staff (KDS Operator)'");

    const badges = read(
      "src/features/users/components/RolePermissionBadge.tsx",
    );
    expect(badges).toContain("Brand Executive");
    expect(badges).toContain("Regional Manager");
    expect(badges).toContain("Branch Owner / GM");
    expect(badges).toContain("Kitchen Staff");
    expect(badges).toContain("Support Specialist");
    expect(badges).toContain("Lead Engineer");

    const tickets = read("src/pages/TicketDetailPage.tsx");
    expect(tickets).toContain("label: 'Escalate to Brand (Tier 2)'");
    expect(tickets).toContain("label: 'Escalate to Dev (Tier 3)'");
  });

  it("renders category and action glyphs as aria-hidden Lucide components", () => {
    const queue = read("src/features/tickets/components/TicketQueueTable.tsx");
    expect(queue).toContain("const CATEGORY_ICONS: Record<string, LucideIcon>");
    expect(queue).toMatch(/<CatIcon[^>]*aria-hidden/);

    const modal = read(
      "src/features/tickets/components/TicketResolutionModal.tsx",
    );
    expect(modal).toContain("icon: LucideIcon");
    expect(modal).toMatch(/<opt\.icon[^>]*aria-hidden/);
  });

  it("does not use the middot slogan pattern in interface subtitles", () => {
    for (const file of PLAIN_SUBTITLE_SURFACES) {
      expect(
        read(file),
        `${file} reintroduced a middle-dot slogan`,
      ).not.toContain("·");
    }
  });

  it("keeps the rewritten subtitles in plain sentences", () => {
    const analytics = read("src/admin/pages/AdminAnalyticsPage.tsx");
    expect(analytics).toContain("Last ${rangeDays} days, net of refunds");
    expect(analytics).toContain("Units sold, last ${rangeDays} days");

    const chat = read("src/pages/ChatPage.tsx");
    expect(chat).toContain(
      "Direct messages and branch rooms. Messages are stored in Firestore.",
    );

    const system = read("src/admin/pages/system/SystemDashboardTab.tsx");
    expect(system).toContain(
      "Probes run every 30 seconds. Per-service probes are pending.",
    );

    const recent = read("src/components/dashboard/RecentOrders.tsx");
    expect(recent).toContain("View all live orders");
    expect(recent).not.toContain("View All Live Orders");
  });

  it("keeps the login screen in plain staff language", () => {
    const login = read("src/pages/LoginPage.tsx");
    expect(login).toContain("Orders, kitchen and delivery for your outlet.");
    expect(login).toContain("Staff sign in");
    expect(login).toContain("Staff access");
    expect(login).toContain(">Email<");
    expect(login).not.toContain("Enterprise Operations");
    expect(login).not.toContain("Operator Authentication");
    expect(login).not.toContain("Operator Email");
    expect(login).not.toContain("RBAC v2.4");
  });
});

/**
 * Second pass: the same rule applied app-wide. Every surface below rendered an
 * emoji as interface — role, status, priority, channel, header or placeholder —
 * and now must not.
 */

const EXTENDED_EMOJI = [
  "🍔",
  "💳",
  "🖨",
  "🛵",
  "🛍",
  "🍽",
  "🔴",
  "🟠",
  "🟡",
  "🟢",
  "📞",
  "🏢",
  "★",
  "🔥",
  "⚠",
  "😔",
  "🚀",
  "✅",
  "⏳",
  "⚖",
  "📁",
  "⚡",
  "🎉",
  "🔔",
  "🎂",
  "🌧",
  "🍟",
];

const EXTENDED_SURFACES = [
  "src/components/tickets/RaiseTicketModal.tsx",
  "src/components/stores/FranchiseLeadsPipeline.tsx",
  "src/components/stores/LaunchBroadcastModal.tsx",
  "src/components/stores/BranchSettingsModal.tsx",
  "src/components/analytics/BranchComparison.tsx",
  "src/hooks/useAnalytics.ts",
  "src/hooks/useBranches.ts",
  "src/hooks/useNavigation.ts",
  "src/components/admin/DevDiagnosticsModal.tsx",
  "src/admin/pages/AdminAutomationPage.tsx",
  "src/admin/pages/AdminCustomersPage.tsx",
  "src/admin/pages/AdminNotificationsPage.tsx",
  "src/admin/pages/AdminCreateCampaignPage.tsx",
  "src/admin/pages/AdminTemplatesPage.tsx",
  "src/admin/pages/AdminCustomerProfilePage.tsx",
  "src/features/dashboard/components/ActiveOrdersPulse.tsx",
  "src/features/branches/components/BranchConfigModal.tsx",
  "src/features/settings/components/AudioNotificationTester.tsx",
  "src/pages/KDSPage.tsx",
  "src/core/errors/AppErrorBoundary.tsx",
  "src/shared/platform/pushNotifications.ts",
  "src/pages/ChatPage.tsx",
  "src/pages/TicketDetailPage.tsx",
];

describe("partner authenticity copy — app-wide pass", () => {
  it("keeps emoji out of status, priority, channel, header and placeholder copy", () => {
    for (const file of EXTENDED_SURFACES) {
      const source = read(file);
      for (const glyph of [...RETIRED_INTERFACE_EMOJI, ...EXTENDED_EMOJI]) {
        expect(source, `${file} still renders ${glyph}`).not.toContain(glyph);
      }
    }
  });

  it("replaced enterprise headings with plain ones", () => {
    const chat = read("src/pages/ChatPage.tsx");
    expect(chat).toContain("              Messages");
    expect(chat).not.toContain("Partner Real-Time Communications Hub");

    const ticket = read("src/pages/TicketDetailPage.tsx");
    expect(ticket).toContain("<span>Ticket resolution</span>");
    expect(ticket).not.toContain("Operator Resolution & Escalation Controls");
    expect(ticket).not.toContain("➔");
  });

  it("keeps the rewritten status and priority words", () => {
    const raise = read("src/components/tickets/RaiseTicketModal.tsx");
    expect(raise).toContain("label: 'Missing Item in Delivery Bag'");
    expect(raise).toContain(
      '<option value="urgent">Urgent (Operations Blocked)</option>',
    );
    expect(raise).toContain('<option value="low">Low (Minor Inquiry)</option>');

    const leads = read("src/components/stores/FranchiseLeadsPipeline.tsx");
    expect(leads).toContain("label: 'Contacted'");
    expect(leads).toContain("label: 'Site Visit'");
    expect(leads).toContain("label: 'Approved'");
    expect(leads).not.toContain("✓ Approved");

    const diagnostics = read("src/components/admin/DevDiagnosticsModal.tsx");
    expect(diagnostics).toContain(
      "End-to-End Sandbox Simulation Completed (no external calls)",
    );
    expect(diagnostics).not.toContain("100% Success");
    expect(diagnostics).not.toContain("Driver Ramesh Patel");
    expect(diagnostics).not.toContain("Live Porter");

    const analytics = read("src/hooks/useAnalytics.ts");
    expect(analytics).toContain("label: 'Delivery'");
    expect(analytics).toContain("label: 'Takeaway'");
    expect(analytics).toContain("label: 'Dine-In'");

    const automation = read("src/admin/pages/AdminAutomationPage.tsx");
    expect(automation).toContain('"ENTRY TRIGGER"');
    expect(automation).toContain('"ROUTING DECISION"');

    const kds = read("src/pages/KDSPage.tsx");
    expect(kds).toContain(
      "KITCHEN OFFLINE - CHECK INTERNET & RECONNECTING WEBSOCKET...",
    );

    const errorBoundary = read("src/core/errors/AppErrorBoundary.tsx");
    expect(errorBoundary).toContain("AlertTriangle");
    expect(errorBoundary).toMatch(/<AlertTriangle[^>]*aria-hidden/);
  });

  it("keeps campaign and notification placeholders free of emoji", () => {
    expect(read("src/admin/pages/AdminCreateCampaignPage.tsx")).toContain(
      'placeholder="e.g. Rainy Day Burger Combo BOGO"',
    );
    expect(read("src/admin/pages/AdminTemplatesPage.tsx")).toContain(
      'placeholder="Welcome to BURGONOMICS, {{customer_name}}"',
    );
    expect(read("src/admin/pages/AdminNotificationsPage.tsx")).toContain(
      'title: "Buy 1 Get 1 Free is Back"',
    );
    expect(read("src/shared/platform/pushNotifications.ts")).toContain(
      "notification?.title || 'New alert'",
    );
  });

  it("keeps the chat nav label in plain language", () => {
    const nav = read("src/hooks/useNavigation.ts");
    expect(nav).toContain("label: 'Messages'");
    expect(nav).not.toContain("Chat Hub");
  });
});

/**
 * Third pass: the last checkmarks, the trailing arrows and the
 * "Enterprise / Control Room" naming came off the partner surfaces. Same
 * source-guard reasoning as above — the contract is about the copy that ships.
 */

/** Surfaces whose status, session, payment or dispatch labels carried a tick. */
const NO_CHECKMARK_SURFACES = [
  "src/components/stores/LaunchBroadcastModal.tsx",
  "src/features/kds/components/KDSOrderCard.tsx",
  "src/pages/SettingsPage.tsx",
  "src/pages/DeliveryQueuePage.tsx",
  "src/features/orders/components/OrderTableList.tsx",
  "src/components/stores/BranchSettingsModal.tsx",
  "src/hooks/useBranches.ts",
  "src/pages/LoginPage.tsx",
  "src/components/analytics/FranchisePayoutSummary.tsx",
  "src/features/orders/components/OrderStatusStepper.tsx",
  "src/components/stores/FranchiseLeadsPipeline.tsx",
  "src/admin/pages/AdminCreateCampaignPage.tsx",
  "src/admin/pages/AdminReconciliationPage.tsx",
  "src/features/settings/components/AudioNotificationTester.tsx",
  "src/features/delivery/components/PorterDispatchCard.tsx",
];

/** Buttons and links that ended in a decorative ArrowRight. */
const NO_TRAILING_ARROW_SURFACES = [
  "src/pages/LoginPage.tsx",
  "src/components/analytics/FranchisePayoutSummary.tsx",
  "src/features/orders/components/OrderStatusStepper.tsx",
  "src/components/stores/FranchiseLeadsPipeline.tsx",
  "src/admin/pages/AdminCreateCampaignPage.tsx",
];

/** Surfaces that called the admin portal "Control Room" or "Enterprise". */
const NO_ADMIN_JARGON_SURFACES = [
  "src/admin/layouts/AdminLayout.tsx",
  "src/hooks/useNavigation.ts",
  "src/utils/routeTitle.ts",
  "src/components/ui/AdminPortalBootScreen.tsx",
  "src/pages/admin/AdminRoutes.tsx",
  "src/admin/components/BrandMoneyAccess.tsx",
  "src/admin/pages/AdminRefundsPage.tsx",
  "src/pages/CustomersPage.tsx",
  "src/pages/TicketsPage.tsx",
  "src/admin/pages/AdminStoresPage.tsx",
  "src/features/dashboard/components/BranchSwitcher.tsx",
  "src/admin/pages/petpooja/PetpoojaStoresPage.tsx",
  "src/admin/pages/AdminReconciliationPage.tsx",
  "src/admin/pages/AdminCustomerProfilePage.tsx",
  "src/admin/pages/AdminLoyaltyConfigPage.tsx",
  "src/admin/pages/AdminCreateCampaignPage.tsx",
  "src/admin/pages/AdminNotificationsPage.tsx",
  "src/admin/pages/system/SystemApiTab.tsx",
  "src/components/admin/DevDiagnosticsModal.tsx",
];

describe("partner authenticity copy — third pass", () => {
  it("ships no checkmark glyph on status, session, payment or dispatch labels", () => {
    for (const file of NO_CHECKMARK_SURFACES) {
      expect(read(file), `${file} still renders a checkmark`).not.toContain(
        "✓",
      );
    }
  });

  it("keeps no trailing arrow glyph or icon on the named buttons and links", () => {
    for (const file of NO_TRAILING_ARROW_SURFACES) {
      const source = read(file);
      expect(
        source,
        `${file} still imports or renders ArrowRight`,
      ).not.toContain("ArrowRight");
      expect(source, `${file} still renders a right arrow`).not.toContain("→");
    }
  });

  it("drops the Enterprise and Control Room naming from the shipped copy", () => {
    for (const file of NO_ADMIN_JARGON_SURFACES) {
      const source = read(file);
      expect(source, `${file} still says Control Room`).not.toContain(
        "Control Room",
      );
      expect(source, `${file} still says Enterprise`).not.toContain(
        "Enterprise",
      );
    }
  });

  it("keeps the rewritten status, session and payment words", () => {
    expect(read("src/components/stores/LaunchBroadcastModal.tsx")).toContain(
      "`We're now taking orders at ${branch.name} for 100% Pure Veg burgers.`",
    );
    const kdsCard = read("src/features/kds/components/KDSOrderCard.tsx");
    expect(kdsCard).toContain("Mark out for delivery");
    expect(kdsCard).toContain("Assign a rider in Delivery Queue");
    expect(read("src/pages/SettingsPage.tsx")).toContain("Signed in as");
    expect(read("src/pages/SettingsPage.tsx")).toContain(
      "'Session unavailable'",
    );
    expect(read("src/pages/DeliveryQueuePage.tsx")).toContain(
      "'Reachable (this session)'",
    );
    expect(read("src/features/orders/components/OrderTableList.tsx")).toContain(
      "? 'Paid'",
    );
    expect(read("src/admin/pages/AdminReconciliationPage.tsx")).toContain(
      "Action applied: {dup.status}",
    );
    expect(
      read("src/features/settings/components/AudioNotificationTester.tsx"),
    ).toContain("{isAudioUnlocked ? 'Unlocked' : 'Locked'}");
    expect(
      read("src/features/delivery/components/PorterDispatchCard.tsx"),
    ).toContain("{isWinner ? ' Selected' : ''}");
  });

  it("keeps the announcement and offer copy in plain language", () => {
    expect(read("src/components/stores/BranchSettingsModal.tsx")).toContain(
      'placeholder="e.g. Weekend special: 20% off all burgers"',
    );
    expect(read("src/hooks/useBranches.ts")).toContain(
      "announcementBanner: 'Weekend special: 20% off burgers',",
    );
    expect(read("src/admin/pages/AdminCustomerProfilePage.tsx")).toContain(
      "More points raise your cashback tier and kitchen priority.",
    );
    expect(read("src/admin/pages/AdminLoyaltyConfigPage.tsx")).toContain(
      'name: "Free Cheeseburger",',
    );
    expect(read("src/admin/pages/AdminCreateCampaignPage.tsx")).toContain(
      "hungry? Order your burger",
    );

    const notifications = read("src/admin/pages/AdminNotificationsPage.tsx");
    expect(notifications).toContain(
      'body: "Double Veg Supreme is available today at all outlets.",',
    );
    expect(notifications).toContain(
      'placeholder="e.g., Double-cheese burgers are back. Use code BOGO at checkout."',
    );
  });

  it("keeps the admin page subtitles and placeholders in plain sentences", () => {
    const refunds = read("src/admin/pages/AdminRefundsPage.tsx");
    expect(refunds).toContain(
      '"Refund requests. Release or reject payouts and record the reason."',
    );
    expect(refunds).toContain(
      '"Refund requests. Your role has read-only access to payout release and rejection."',
    );
    expect(refunds).not.toContain("Refund Control Console");
    expect(read("src/pages/CustomersPage.tsx")).toContain(
      "'Customer profiles and spend history across all outlets'",
    );
    expect(read("src/pages/TicketsPage.tsx")).toContain(
      '"Support tickets with 3-tier SLA escalation — branch 60m, brand +120m, developer +240m"',
    );

    const stores = read("src/admin/pages/AdminStoresPage.tsx");
    expect(stores).toContain('title="Outlets"');
    expect(stores).toContain(
      'description="Store operations, Petpooja mapping, operating shifts, API status, and queue logs."',
    );

    const branchSwitcher = read(
      "src/features/dashboard/components/BranchSwitcher.tsx",
    );
    // "All Outlets" must never be dressed up as a real outlet for the master
    // switch; the user is told to select one.
    expect(branchSwitcher).toContain("Select an outlet");
    expect(branchSwitcher).not.toContain("name: 'All outlets'");
    expect(read("src/admin/pages/petpooja/PetpoojaStoresPage.tsx")).toContain(
      "Petpooja store controls",
    );
    expect(read("src/admin/pages/system/SystemApiTab.tsx")).toContain(
      "List REST controllers, inspect schemas, and monitor rate limits",
    );
  });

  it("names the admin portal in plain words", () => {
    const layout = read("src/admin/layouts/AdminLayout.tsx");
    expect(layout).toMatch(/>\s*Operations\s*</);
    expect(layout).toContain("Burgonomics admin");
    expect(layout).toContain(
      '<span className="hidden xs:inline">Signed in</span>',
    );
    expect(layout).not.toContain("Operations Core");
    expect(layout).not.toContain("SECURE AUTH");
    // The decorative labels are no longer forced into capitals.
    expect(layout).not.toContain("font-sans uppercase");
    expect(layout).not.toContain(
      "text-[10px] font-bold text-gray-400 uppercase tracking-wider",
    );

    expect(read("src/hooks/useNavigation.ts")).toContain("label: 'Admin',");
    expect(read("src/utils/routeTitle.ts")).toContain(
      "[/^\\/admin(\\/|$)/, 'Admin'],",
    );
    expect(read("src/components/ui/AdminPortalBootScreen.tsx")).toContain(
      "Loading admin...",
    );
    expect(read("src/pages/admin/AdminRoutes.tsx")).toContain(
      "operations in the admin portal.",
    );
    expect(read("src/admin/components/BrandMoneyAccess.tsx")).toContain(
      "operations in the admin portal.",
    );
  });

  it("keeps the diagnostics cards named for the services that actually run", () => {
    const diagnostics = read("src/components/admin/DevDiagnosticsModal.tsx");
    expect(diagnostics).toContain(">Cloud Functions</span>");
    expect(diagnostics).toContain(">Franchise Settlement</span>");
    expect(diagnostics).toContain(">Petpooja POS Bridge</span>");
    expect(diagnostics).toContain(">Borzo / Shadowfax delivery</span>");
    expect(diagnostics).toContain(
      "4. Borzo / Shadowfax live fare & partner dispatch",
    );
    expect(diagnostics).toContain("Exact Borzo / Shadowfax delivery fares");
    expect(diagnostics).toContain(">Borzo / Shadowfax logistics API</h4>");
    // Porter is retired: no card, heading or pipeline step names it any more.
    expect(diagnostics).not.toContain("Porter");
    expect(diagnostics).not.toContain(
      "text-[10px] uppercase font-bold tracking-wider",
    );
  });
});

/**
 * Review-5 honesty pass: surfaces that claimed a verified backend state on
 * the strength of a probe or hand-entered local rows now say what they
 * actually know.
 */
describe("partner honesty copy — review 5", () => {
  it("labels campaign values as admin-entered, never real voucher revenue", () => {
    const analytics = read("src/admin/pages/AdminAnalyticsPage.tsx");
    expect(analytics).not.toContain("Real voucher revenue");
    expect(analytics).not.toMatch(/Real [a-z]* ?revenue/i);
    expect(analytics).toContain("Campaign values entered by admins");
    expect(analytics).toContain("not measured voucher revenue");
    expect(analytics).toContain("Admin-Entered Campaign Values by Launch Date");
  });

  it("admits the POS bridge probe never confirmed catalog state", () => {
    const menu = read("src/pages/MenuPage.tsx");
    expect(menu).not.toContain("synced with POS");
    expect(menu).toContain("POS bridge connected — catalog state unconfirmed");
    expect(menu).toContain("POS link not verified");
  });
});
