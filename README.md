# Burgonomics Partner — POS & Operations Console

> **Production Partner & Franchise Management Application**  
> Built with React 19, TypeScript, React Router v7, Tailwind CSS, Lucide Icons, and Capacitor for Android & iOS.

---

## 1. 🏢 Application Overview

The **Burgonomics Partner App** is the central operational command centre for Burgonomics franchise outlets and brand headquarters. It manages the full restaurant operations lifecycle:

- **Live Orders & KOT Stream**: Real-time kitchen order ticketing with preparation stage progression and looping audible alert chimes.
- **Delivery Queue & Dispatch**: Live delivery address verification, multi-provider courier quotes (Borzo proven on its test host only; Shadowfax contract-gated until `SHADOWFAX_CONTRACT_VERIFIED=true` with a production webhook secret; Porter retired and opt-in behind `PORTER_ENABLED`), 1-tap rider booking, rebook and cancel, and in-house rider assignment fallback.
- **3-Tier Support Ticket Escalator**: Direct resolution for customer order complaints with Razorpay full/partial refunds, goodwill coupons, or escalation to Brand Support and Developer diagnostics.
- **Branch Combo & Offer Creator**: Branch Managers create outlet-specific bundles; Brand Owners and Developers deploy brand-wide promotions.
- **Role-Based Scoping (RBAC)**: Branch Managers and Kitchen Staff operate strictly within their assigned branch scope, while Brand Owners have global multi-branch oversight and brand-commission / month-end settlement visibility.
- **Developer Diagnostics**: Inspect Firestore snapshots, failed API payloads (Petpooja, Porter, Razorpay), client stack traces, and real-time system logs.

---

## 2. 📁 Folder Structure

```
burgonomics-partner/
├── android/                    # Capacitor Android native project
│   └── app/src/main/java/com/burgonomics/partner/
├── ios/                        # Capacitor iOS native project (SPM, App.xcodeproj)
├── src/
│   ├── admin/                  # 44 Admin Portal views & dashboards
│   │   ├── branches/           # Dynamic branch provisioning & lead pipeline
│   │   ├── menu/               # Menu catalog & combo creator
│   │   ├── orders/             # Order management & courier dispatch
│   │   ├── tickets/            # 3-tier support ticket resolution queue
│   │   ├── analytics/          # Sales trends & franchise payouts
│   │   ├── users/              # Staff & role assignments
│   │   └── system/             # Dev diagnostics, logs & system monitors
│   ├── config/                 # Firebase Auth & Firestore client configuration
│   ├── services/               # Authoritative Cloud Functions v2 API bridge (partnerFunctionsApi.ts)
│   ├── features/               # Feature domain stores, hooks & models
│   ├── pages/ + App.tsx        # Route components (App.tsx) + /admin/* (pages/admin/AdminRoutes.tsx)
│   └── shared/                 # Reusable UI components & 60-30-10 tokens
├── capacitor.config.ts         # Capacitor native mobile configuration
├── vite.config.ts              # Vite bundle builder & chunk splitters (sourcemap: false)
└── package.json
```

---

## ⚡ Cloud Functions Integration (`partnerFunctionsApi.ts`)

All POS mutations communicate directly with Firebase Cloud Functions v2 in `asia-south1` with automatic Bearer ID token attachment:
- **`pushOrderToPetpooja`**: Sends KOT order payloads to Petpooja POS API (`/petpooja/pushOrder`).
- **`bookPorterRider` / `rebookPorterRider`** *(dormant)*: Porter 3PL lane (`/porter/book`, `/porter/rebook`). Porter is retired: the adapter refuses (409) unless an operator explicitly re-arms it with `PORTER_ENABLED="true"`.
- **`verifyDeliveryOtp`**: Verifies customer 4-digit handover code (`/orders/verifyDeliveryOtp`, staff + branch scope).
- **`manualBranchDispatch`**: In-store rider terminal assignment fallback (`/orders/manualDispatch`, staff + branch scope).
- **`syncPetpoojaMenu`**: Ingests branch catalog and ingredients (`/petpooja/syncMenu`).
- **`syncItemStock`**: Single-item 86-ing push, best-effort (`/petpooja/pushStock` — Firestore is updated first, POS failure only warns).
- **`adjustCustomerCoins`**: Grill-Coins compensation with server ledger row (`/customers/adjustCoins` — branch scope enforced server-side; never fake client-side).
- **`subscribeToTopics`**: Device → branch FCM topic subscription (`/notifications/subscribe`, ownership-checked).

---

## 3. 👥 Role-Based Access Control (RBAC) Matrix

| Role | Scope | Key Permissions |
|---|---|---|
| `brand_owner` | Global (All Outlets) | Full access, brand commission & month-end settlement statements, add branches, brand-wide combos, invite users, set custom claims |
| `developer` | Global (All Outlets) | System diagnostics, error snapshot inspection, developer alert channels, claims administration |
| `regional_manager` | Regional (City/Multi-Branch) | Regional sales analytics, franchise lead reviews, multi-outlet operational monitoring |
| `branch_owner` | Assigned Branches | Live KOT stream, courier dispatch (Porter retired/opt-in), branch combos, ticket resolution & refund |
| `branch_staff` | Assigned Branches | Fullscreen KOT prep stream, mark items ready / 86ing stock toggles |
| `support` | Global Tickets | Tier 2 customer issue mediation & goodwill compensation |

---

## 4. 🛠️ Development & Build Commands

### Prerequisites
- Node.js 22.18+ (CI uses Node 22; `npm run probe:firestore` relies on Node's
  built-in TypeScript type stripping)
- npm (the only supported package manager — see `DEPENDENCIES.md`)
- Android Studio (for native Android builds)

### Scripts
```bash
# 1. Install dependencies from the committed lockfile (never run lifecycle
#    hooks; see DEPENDENCIES.md)
npm ci --ignore-scripts

# 2. Start local development server
npm run dev

# 3. Static type check (Mandatory Gate)
npm run typecheck

# 4. Production web bundle build
npm run build

# 5. Sync Capacitor Android project (rebuilds mobile bundle FIRST — never
#    `npx cap sync` on a stale dist)
npm run cap:sync:android

# 6. Open Android Studio
npm run cap:open:android
```

---

## 5. 🎨 Design System

Styled according to the **Burgonomics Strict 60-30-10 Design System**:
- **Canvas (60%)**: `#0A0A0A` Dark Canvas / `#1A1A1A` Card Surfaces
- **Brand (30%)**: `#0E4825` Forest Green Headers & Action Anchors
- **Accent (10%)**: `#C2410C` Deep Orange CTAs & Deal Badges
- **Text**: `#4ADE80` High-Contrast WCAG AAA Emerald Text on dark surfaces

---

## 6. 🧪 Mandatory Verification & Test Suite

`npm test` is the authority on how many tests exist and whether they pass; no
count is hardcoded here because it would go stale between runs. The suites are
grouped by domain; the files below are representatives, and `npm test` runs
every suite:
- **KDS & Orders Stream**: `src/pages/KDSPage.test.tsx`, `src/pages/OrdersPage.test.tsx`, `src/pages/OrderDetailPage.test.tsx`
- **Delivery Queue & Rider Dispatch**: `src/pages/DeliveryQueuePage.test.tsx`, `tests/porter-card-customer-phone.test.tsx`, `tests/porter-dispatch-pending-cancel.test.tsx`
- **Menu & 86ing Inventory**: `src/pages/MenuPage.defects.test.tsx`, `src/features/kds/components/KDSQuick86Drawer.test.tsx`, `tests/partner-menu-pos-divergence.test.ts`
- **Support Tickets SLA Escalator**: `src/pages/TicketsPage.test.tsx`, `tests/ticket-actor-role.test.ts`
- **Staff PIN & RBAC**: `tests/auth-rbac.test.ts`, `tests/staff-pin-lockout.test.ts`, `tests/users-page.test.tsx`
- **Analytics & Franchise Payouts**: `src/pages/AnalyticsPage.test.tsx`, `tests/analytics-financial-truth.test.ts`

```bash
# Run unit & component test suite
npm test

# Static type checks: app, configs/scripts, harness, named new tests
npm run typecheck
npm run typecheck:config
npm run typecheck:test-harness
npm run typecheck:new-tests

# Compile the production web bundle (needs real release configuration)
npm run build
```

One command per line: this repository is developed on Windows PowerShell 5.1,
which cannot chain commands with `&&`. The full gate — the native/release node
tests, the Python archive/privacy guards, the staging compile check and
`npm run check:budget` — is listed in [AGENTS.md](AGENTS.md); `check:budget`
must run after a build because it measures the boot closure of `dist/`.

**Typecheck scope (W10-R4-F6).** `npm run typecheck` compiles `src/**`
(colocated `*.test.ts(x)` included, `src/test` fixtures excluded). Among the
suites under `tests/`, only the explicit file lists in
`tsconfig.test-harness.json` and `tsconfig.new-tests.json` are compiled; every
other `tests/*.test.ts(x)` is executed by Vitest without `tsc` compiling it.
That gap is deliberate, documented here and in `tsconfig.json`, and pinned by
`scripts/partner-repo-guards.test.mjs`, which fails when the tests inventory
changes so the scope stays visible instead of silently growing.

```bash
# Manual live probe against the STAGING Firebase project (network + public web
# config; not part of CI). Reads .env.staging, and always releases its
# onSnapshot listener and deletes its temporary order. Node 22.18+ runs the
# TypeScript directly via type stripping.
npm run probe:firestore
```

---

## 7. 📱 Native Mobile & App Store Release

See the workspace-level `RELEASE_AND_INTEGRATION_GUIDE.md` and `STORE_SUBMISSION_GUIDE.md` (plain paths, not links: they live in the parent Burgonomics workspace, outside this clone) for full publication instructions:
- **Package / Bundle ID**: `com.burgonomics.partner`
- **Android Release AAB**: run `npm run cap:sync:android` (it rebuilds the mobile bundle and runs the Android preflight before syncing), then `cd android`, then `./gradlew bundleRelease` (one command per line; PowerShell 5.1 cannot chain them with `&&`).
- **iOS Xcode Archive**: Run `./mac-build.sh` on macOS and distribute via TestFlight / App Store Connect.

