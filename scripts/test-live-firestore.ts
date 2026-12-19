import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { initializeApp } from "firebase/app";
import { getAuth, signInAnonymously } from "firebase/auth";
import {
  getFirestore,
  collection,
  getDocs,
  doc,
  setDoc,
  updateDoc,
  onSnapshot,
  deleteDoc,
  Timestamp,
  query,
  limit,
} from "firebase/firestore";

// Live probe against the STAGING Firebase project. The web config is read at
// runtime instead of being copied into this file: an `AIza...` literal in source
// trips gitleaks' `gcp-api-key` / `generic-api-key` rules on a full-history scan
// (the scheduled full-history job and the push/PR secret scan). These values are
// public browser-bundle config, not credentials, and they already live in the
// tracked `.env.staging` file that the allowlist exempts — so the single copy
// stays there.
export const REQUIRED_ENV_KEYS = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_APP_ID",
] as const;

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

interface ConfigOptions {
  env?: NodeJS.ProcessEnv;
  envFile?: string;
  fileExists?: (file: string) => boolean;
  loadFile?: (file: string) => void;
}

/**
 * Ambient VITE_* values win; .env.staging fills whatever is missing. Injected
 * options exist so the pure lookup can be unit-tested without touching the
 * developer's environment or reading a real env file.
 */
export function readFirebaseConfig({
  env = process.env,
  envFile = ".env.staging",
  fileExists = existsSync,
  loadFile = (file) => process.loadEnvFile(file),
}: ConfigOptions = {}): FirebaseWebConfig {
  if (fileExists(envFile)) loadFile(envFile);
  const missing = REQUIRED_ENV_KEYS.filter((key) => !env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing Firebase web config: ${missing.join(", ")}. ` +
        "Fill .env.staging or export the VITE_* keys before running this probe.",
    );
  }
  return {
    apiKey: env.VITE_FIREBASE_API_KEY as string,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string,
    projectId: env.VITE_FIREBASE_PROJECT_ID as string,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET as string,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID as string,
    appId: env.VITE_FIREBASE_APP_ID as string,
  };
}

/**
 * The one Firebase project this probe may touch. It WRITES and DELETES
 * documents (a smoke order), so an ambient VITE_FIREBASE_PROJECT_ID pointing at
 * production must never silently win over .env.staging.
 */
export const STAGING_PROJECT_ID = "burgonomics-7faa8";

/**
 * W15-R4-06: readFirebaseConfig merges ambient VITE_* values over
 * .env.staging, so nothing stopped `npm run probe:firestore` from creating and
 * deleting documents in another project. Called after the merge and BEFORE
 * initializeApp, so a hostile value exits non-zero with zero Firebase calls.
 */
export function assertStagingProject(config: FirebaseWebConfig): void {
  if (config.projectId !== STAGING_PROJECT_ID) {
    throw new Error(
      `Refusing to probe project "${config.projectId}": this smoke test writes and deletes documents ` +
        `and may only run against the staging project "${STAGING_PROJECT_ID}". ` +
        `Unset VITE_FIREBASE_PROJECT_ID or set it to ${STAGING_PROJECT_ID}.`,
    );
  }
}

/**
 * W5-R4-F7: the smoke order and its onSnapshot listener used to be released
 * only on the happy path, so a failed write or a timed-out lifecycle left a
 * writeable collection stream and a staging document behind. Cleanup now runs
 * from a `finally` block; both steps are best-effort and never mask the
 * original failure.
 */
export interface SmokeCleanupHandles {
  unsubscribe?: () => void;
  deleteOrder?: () => Promise<void>;
}

export async function cleanupSmokeOrder({ unsubscribe, deleteOrder }: SmokeCleanupHandles): Promise<void> {
  if (unsubscribe) {
    try {
      unsubscribe();
    } catch (err: any) {
      console.log(`  Unsubscribe note: ${err?.message ?? err}`);
    }
  }
  if (deleteOrder) {
    try {
      console.log("  -> Cleaning up temporary smoke order...");
      await deleteOrder();
    } catch (err: any) {
      console.log(`  Smoke order cleanup note: ${err?.message ?? err}`);
    }
  }
}

/**
 * True when a source file actually imports/export web FCM, ignoring the comment
 * that explains why it was removed (a naive substring search matched that
 * comment and reported a false regression). Exported for a unit test.
 */
export function sourceHasWebFcmExport(source: string): boolean {
  const code = source
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join("\n");
  return (
    /["']firebase\/messaging["']/.test(code) ||
    /export\s+(?:const|let|var|function|class)\s+messaging\b/.test(code)
  );
}

export type ProbeOutcome = "pass" | "fail" | "skip";

export interface ProbeStep {
  name: string;
  outcome: ProbeOutcome;
  detail?: string;
}

export interface ProbeSummary {
  ok: boolean;
  passed: number;
  skipped: string[];
  failed: string[];
}

/**
 * Aggregates probe steps into the final verdict. `ok` is true only when no
 * step failed: the PASS banner used to print even after a denied write was
 * logged as a note, so the banner is now derived from recorded outcomes
 * (W14-R4-06). A skipped step is reported, never counted as a pass.
 */
export function summarizeProbeSteps(steps: ProbeStep[]): ProbeSummary {
  const failed = steps
    .filter((step) => step.outcome === "fail")
    .map((step) => (step.detail ? `${step.name}: ${step.detail}` : step.name));
  return {
    ok: failed.length === 0,
    passed: steps.filter((step) => step.outcome === "pass").length,
    skipped: steps.filter((step) => step.outcome === "skip").map((step) => step.name),
    failed,
  };
}

/** Rejects when `promise` does not settle in time, so a probe step can never hang. */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not settle within ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** How long a stale-rules order lifecycle may take before the probe fails. */
const LIFECYCLE_TIMEOUT_MS = 10_000;

function recordStep(steps: ProbeStep[], step: ProbeStep): void {
  steps.push(step);
  const mark = step.outcome === "pass" ? "✓" : step.outcome === "skip" ? "•" : "✗";
  console.log(`${mark} ${step.name}${step.detail ? `: ${step.detail}` : ""}`);
}

export async function runLiveSmokeTest(): Promise<void> {
  const firebaseConfig = readFirebaseConfig();
  // Refuse a non-staging project before initializeApp: the probe writes.
  assertStagingProject(firebaseConfig);
  const projectId = firebaseConfig.projectId;
  console.log(`=== LIVE FIRESTORE SMOKE TEST (${projectId}) ===`);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const steps: ProbeStep[] = [];

  console.log("\n[1/5] Authenticating anonymously with Firebase Auth...");
  try {
    const userCredential = await signInAnonymously(auth);
    recordStep(steps, {
      name: "anonymous authentication",
      outcome: "pass",
      detail: `uid ${userCredential.user.uid} (isAnonymous: ${userCredential.user.isAnonymous})`,
    });
  } catch (err: any) {
    // Not a rules check: the denial probes below also hold for an
    // unauthenticated caller, but the skip is reported instead of buried.
    recordStep(steps, { name: "anonymous authentication", outcome: "skip", detail: err.message });
  }

  // 2. Read public collections (branches / stores / admin_stores). A
  // permission-denied read is a skip (the rules may tighten a collection);
  // anything else is a failure, not a note.
  console.log("\n[2/5] Querying branches / stores / admin_stores collection...");
  for (const name of ["stores", "admin_stores", "branches"]) {
    try {
      const snap = await getDocs(query(collection(db, name), limit(10)));
      recordStep(steps, { name: `read ${name}`, outcome: "pass", detail: `${snap.docs.length} docs` });
      if (name === "stores") {
        snap.docs.slice(0, 3).forEach((d) => {
          console.log(`  - Store [${d.id}] => "${d.data().name || d.data().storeName || 'N/A'}" (City: ${d.data().city || 'N/A'})`);
        });
      }
    } catch (err: any) {
      recordStep(steps, {
        name: `read ${name}`,
        outcome: err?.code === "permission-denied" ? "skip" : "fail",
        detail: err.message,
      });
    }
  }

  // 3. app_settings is staff-only under the canonical rules: reading config now
  // requires a staff credential, which this anonymous probe deliberately lacks.
  // A collection-list read needs EVERY doc to pass the per-doc allowlist, so it
  // proves the denial; a successful anonymous read means deployed rules are stale.
  console.log("\n[3/5] Probing app_settings denial (staff-only config)...");
  try {
    const settingsSnap = await getDocs(collection(db, "app_settings"));
    recordStep(steps, {
      name: "app_settings is staff-only",
      outcome: "fail",
      detail: `UNEXPECTED: anonymous read returned ${settingsSnap.docs.length} docs; deployed rules are stale`,
    });
  } catch (err: any) {
    if (err?.code === "permission-denied") {
      recordStep(steps, {
        name: "app_settings is staff-only",
        outcome: "pass",
        detail: "permission-denied as the canonical rules require",
      });
    } else {
      recordStep(steps, { name: "app_settings is staff-only", outcome: "fail", detail: err.message });
    }
  }

  // 4. Order writes under the canonical rules. `orders` is server-created
  // (`allow create: if false`) and status moves only through the Cloud
  // Function, so the correct anonymous-client outcome is a DENIAL. A stale
  // deployment that accepts the write is a failure, and every wait on that
  // path is bounded so the probe cannot hang.
  console.log("\n[4/5] Probing order writes (canonical rules: create denied, status server-only)...");
  const uid = auth.currentUser?.uid || "smoke_test_uid";
  const testOrderId = `smoke_order_${Date.now()}`;
  const orderRef = doc(db, "orders", testOrderId);

  const statusTransitions: string[] = [];
  let resolveLifecycle: (value: void) => void = () => {};
  const lifecycleDone = new Promise<void>((resolve) => {
    resolveLifecycle = resolve;
  });
  let snapshotError: string | undefined;

  let unsubscribe: (() => void) | undefined;
  let orderCreated = false;
  try {
    unsubscribe = onSnapshot(
      orderRef,
      (snap) => {
        if (!snap.exists()) return;
        const currentStatus = snap.data().status;
        console.log(`  [onSnapshot Event] Order ${testOrderId} status: "${currentStatus}"`);
        statusTransitions.push(currentStatus);
        if (currentStatus === "out_for_delivery") resolveLifecycle();
      },
      (err) => {
        snapshotError = err.message;
        console.log(`  [onSnapshot Error] ${err.message}`);
      },
    );

    console.log(`  -> Anonymous client tries to create delivery order ${testOrderId}...`);
    const createAttempt = setDoc(orderRef, {
      id: testOrderId,
      customerId: uid,
      userId: uid,
      orderType: "delivery",
      status: "pending",
      branchId: "branch-ahmedabad-prahladnagar",
      totalAmount: 499,
      items: [
        { id: "burger-classic-crispy", name: "Classic Crispy Burger", quantity: 1, price: 199 },
      ],
      deliveryAddress: {
        street: "100ft Road, Satellite",
        city: "Ahmedabad",
        pincode: "380015",
      },
      customer: {
        name: "Smoke Test Customer",
        phone: "+91 98765 43210",
      },
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    try {
      await createAttempt;
      // The document exists from here on: cleanup must delete it even if the
      // later update or the lifecycle wait fails.
      orderCreated = true;
      recordStep(steps, {
        name: "orders create is denied to a client",
        outcome: "fail",
        detail: "the anonymous client created an order; deployed rules are stale (canonical rules allow create: false)",
      });
    } catch (err: any) {
      recordStep(steps, {
        name: "orders create is denied to a client",
        outcome: err?.code === "permission-denied" ? "pass" : "fail",
        detail:
          err?.code === "permission-denied"
            ? "permission-denied as the canonical rules require"
            : err.message,
      });
    }

    if (orderCreated) {
      // Stale rules: exercise the lifecycle anyway, but bounded end to end.
      try {
        await withTimeout(
          (async () => {
            console.log(`  -> Partner OrderDetailPage accepts order (status: preparing)...`);
            await updateDoc(orderRef, { status: "preparing", updatedAt: Timestamp.now() });
            await new Promise((r) => setTimeout(r, 600));
            console.log(`  -> Partner OrderDetailPage dispatches rider (status: out_for_delivery)...`);
            await updateDoc(orderRef, {
              status: "out_for_delivery",
              riderName: "Ramesh Patel",
              riderPhone: "+91 98250 11223",
              deliveryStatus: "dispatched",
              updatedAt: Timestamp.now(),
            });
          })(),
          LIFECYCLE_TIMEOUT_MS,
          "order status updates",
        );
        await withTimeout(lifecycleDone, LIFECYCLE_TIMEOUT_MS, "onSnapshot lifecycle");
        recordStep(steps, {
          name: "onSnapshot order lifecycle",
          outcome: "pass",
          detail: statusTransitions.join(" -> "),
        });
      } catch (err: any) {
        recordStep(steps, {
          name: "onSnapshot order lifecycle",
          outcome: "fail",
          detail: snapshotError ? `${err.message} (listener: ${snapshotError})` : err.message,
        });
      }
    }
  } finally {
    // Always release the listener and delete the staged document, on success
    // and on failure. A leaked onSnapshot keeps a writeable stream open; a
    // leaked order becomes staging garbage the next probe reads.
    await cleanupSmokeOrder({
      unsubscribe,
      deleteOrder: orderCreated ? () => deleteDoc(orderRef) : undefined,
    });
  }

  console.log("\n[5/5] Checking Web FCM Guard...");
  // Web FCM was removed from src/config/firebase.ts: partner push is native-only
  // (@capacitor/push-notifications). A `messaging` export coming back means the
  // static `firebase/messaging` import is back on the boot path of every route.
  // Read the source instead of importing it: this probe runs under plain Node,
  // where the app module's `import.meta.env`/Capacitor imports do not resolve.
  try {
    const firebaseSource = readFileSync(new URL("../src/config/firebase.ts", import.meta.url), "utf8");
    if (sourceHasWebFcmExport(firebaseSource)) {
      throw new Error("FCM web messaging export returned to src/config/firebase.ts");
    }
    recordStep(steps, {
      name: "no web FCM messaging export",
      outcome: "pass",
      detail: "native push via @capacitor/push-notifications",
    });
  } catch (err: any) {
    recordStep(steps, { name: "no web FCM messaging export", outcome: "fail", detail: err.message });
  }

  const summary = summarizeProbeSteps(steps);
  console.log(
    `\nProbe summary: ${summary.passed} passed, ${summary.skipped.length} skipped, ${summary.failed.length} failed`,
  );
  for (const name of summary.skipped) console.log(`  skipped: ${name}`);
  if (!summary.ok) {
    // A note is not a result: an unexpected outcome fails the run (exit 1).
    throw new Error(`Live Firestore verification FAILED:\n  ${summary.failed.join("\n  ")}`);
  }
  if (summary.skipped.length > 0) {
    // A skipped check did not run: do not print the PASS banner for it.
    console.log(`\n=== LIVE FIRESTORE VERIFICATION INCOMPLETE (${summary.skipped.length} skipped) ===`);
    return;
  }
  console.log("\n=== LIVE FIRESTORE VERIFICATION PASS ===");
}

// Entrypoint guard so the module can be imported by the unit test (and by any
// future harness) without firing live Firebase traffic.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runLiveSmokeTest().catch((err) => {
    console.error("Test error:", err);
    process.exitCode = 1;
  });
}
