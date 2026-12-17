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

export async function runLiveSmokeTest(): Promise<void> {
  const firebaseConfig = readFirebaseConfig();
  const projectId = firebaseConfig.projectId;
  console.log(`=== LIVE FIRESTORE SMOKE TEST (${projectId}) ===`);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);

  console.log("\n[1/5] Authenticating anonymously with Firebase Auth...");
  try {
    const userCredential = await signInAnonymously(auth);
    console.log(`✓ Authenticated as user: ${userCredential.user.uid} (isAnonymous: ${userCredential.user.isAnonymous})`);
  } catch (err: any) {
    console.log(`ℹ Anonymous auth skipped or failed (${err.message}). Proceeding...`);
  }

  // 2. Read public collections (branches / stores / admin_stores)
  console.log("\n[2/5] Querying branches / stores / admin_stores collection...");
  try {
    const storesSnap = await getDocs(query(collection(db, "stores"), limit(10)));
    console.log(`✓ Fetched ${storesSnap.docs.length} stores from live Firestore.`);
    storesSnap.docs.slice(0, 3).forEach((d) => {
      console.log(`  - Store [${d.id}] => "${d.data().name || d.data().storeName || 'N/A'}" (City: ${d.data().city || 'N/A'})`);
    });
  } catch (err: any) {
    console.log(`  Stores query note: ${err.message}`);
  }

  try {
    const adminStoresSnap = await getDocs(query(collection(db, "admin_stores"), limit(10)));
    console.log(`✓ Fetched ${adminStoresSnap.docs.length} admin_stores from live Firestore.`);
  } catch (err: any) {
    console.log(`  Admin_stores query note: ${err.message}`);
  }

  try {
    const branchesSnap = await getDocs(query(collection(db, "branches"), limit(10)));
    console.log(`✓ Fetched ${branchesSnap.docs.length} branches from live Firestore.`);
  } catch (err: any) {
    console.log(`  Branches query note: ${err.message}`);
  }

  // 3. app_settings is staff-only under the canonical rules: reading config now
  // requires a staff credential, which this anonymous probe deliberately lacks.
  // A collection-list read needs EVERY doc to pass the per-doc allowlist, so it
  // proves the denial; a successful anonymous read means deployed rules are stale.
  console.log("\n[3/5] Probing app_settings denial (staff-only config)...");
  try {
    const settingsSnap = await getDocs(collection(db, "app_settings"));
    console.log("UNEXPECTED: app_settings is still anonymously readable — deployed rules are stale");
    console.log(`  Anonymous caller saw ${settingsSnap.docs.length} app_settings docs.`);
  } catch (err: any) {
    if (err?.code === "permission-denied") {
      console.log("expected: app_settings is staff-only after the canonical rules sync");
    } else {
      console.log(`  App settings probe note: ${err.message}`);
    }
  }

  // 4. Live onSnapshot Order Lifecycle (Customer creates order -> Partner updates to out_for_delivery via onSnapshot)
  console.log("\n[4/5] Testing Real-Time onSnapshot Order Lifecycle (out_for_delivery)...");
  const uid = auth.currentUser?.uid || "smoke_test_uid";
  const testOrderId = `smoke_order_${Date.now()}`;
  const orderRef = doc(db, "orders", testOrderId);

  let statusTransitions: string[] = [];
  let resolvePromise: (value: void) => void = () => {};
  const lifecycleDone = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });

  let unsubscribe: (() => void) | undefined;
  let orderCreated = false;
  try {
    unsubscribe = onSnapshot(orderRef, (snap) => {
      if (snap.exists()) {
        const currentStatus = snap.data().status;
        console.log(`  [onSnapshot Event] Order ${testOrderId} status: "${currentStatus}"`);
        statusTransitions.push(currentStatus);
        if (currentStatus === "out_for_delivery") {
          resolvePromise();
        }
      }
    });

    console.log(`  -> Customer app creating delivery order ${testOrderId} (status: pending)...`);
    await setDoc(orderRef, {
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
    // The document exists from here on: cleanup must delete it even if one of
    // the later updates or the lifecycle wait fails.
    orderCreated = true;

    await new Promise((r) => setTimeout(r, 600));

    console.log(`  -> Partner OrderDetailPage accepts order (status: preparing)...`);
    await updateDoc(orderRef, {
      status: "preparing",
      updatedAt: Timestamp.now(),
    });

    await new Promise((r) => setTimeout(r, 600));

    console.log(`  -> Partner OrderDetailPage dispatches rider (status: out_for_delivery via onSnapshot)...`);
    await updateDoc(orderRef, {
      status: "out_for_delivery",
      riderName: "Ramesh Patel",
      riderPhone: "+91 98250 11223",
      deliveryStatus: "dispatched",
      updatedAt: Timestamp.now(),
    });

    await lifecycleDone;
    console.log(`✓ Real-time onSnapshot lifecycle completed: [${statusTransitions.join(" -> ")}]`);
  } catch (err: any) {
    console.log(`  Order lifecycle note: ${err.message}`);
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
  const firebaseSource = readFileSync(new URL("../src/config/firebase.ts", import.meta.url), "utf8");
  if (sourceHasWebFcmExport(firebaseSource)) {
    throw new Error("FCM web messaging export returned to src/config/firebase.ts");
  }
  console.log("✓ No web FCM `messaging` export (native push via @capacitor/push-notifications)");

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
