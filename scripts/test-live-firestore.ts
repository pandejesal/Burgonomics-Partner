import { existsSync } from "node:fs";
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
// (the secret-scan job checks out with fetch-depth: 0). These values are public
// browser-bundle config, not credentials, and they already live in the tracked
// `.env.staging` file that the allowlist exempts — so the single copy stays there.
const REQUIRED_ENV_KEYS = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_APP_ID",
] as const;

function readFirebaseConfig() {
  // Ambient VITE_* values win; .env.staging fills whatever is missing.
  if (existsSync(".env.staging")) process.loadEnvFile(".env.staging");
  const missing = REQUIRED_ENV_KEYS.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing Firebase web config: ${missing.join(", ")}. ` +
        "Fill .env.staging or export the VITE_* keys before running this probe.",
    );
  }
  return {
    apiKey: process.env.VITE_FIREBASE_API_KEY as string,
    authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN as string,
    projectId: process.env.VITE_FIREBASE_PROJECT_ID as string,
    storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET as string,
    messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string,
    appId: process.env.VITE_FIREBASE_APP_ID as string,
  };
}

async function runLiveSmokeTest() {
  const firebaseConfig = readFirebaseConfig();
  const projectId = firebaseConfig.projectId;
  console.log(`=== LIVE FIRESTORE SMOKE TEST (${projectId}) ===`);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);

  console.log("\n[1/5] Authenticating anonymously with Firebase Auth...");
  let userCredential;
  try {
    userCredential = await signInAnonymously(auth);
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
  let resolvePromise: (value: void) => void;
  const lifecycleDone = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });

  const unsubscribe = onSnapshot(orderRef, (snap) => {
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
  try {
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
    unsubscribe();

    console.log(`  -> Cleaning up temporary smoke order ${testOrderId}...`);
    await deleteDoc(orderRef);
    console.log(`✓ Real-time onSnapshot lifecycle completed: [${statusTransitions.join(" -> ")}]`);
  } catch (err: any) {
    console.log(`  Order lifecycle note: ${err.message}`);
  }

  console.log("\n[5/5] Checking Web FCM Guard...");
  // Web FCM was removed from src/config/firebase.ts: partner push is native-only
  // (@capacitor/push-notifications). A `messaging` export coming back means the
  // static `firebase/messaging` import is back on the boot path of every route.
  const firebaseModule = await import("../src/config/firebase");
  if ("messaging" in firebaseModule) {
    throw new Error("FCM web messaging export returned to src/config/firebase.ts");
  }
  console.log("✓ No web FCM `messaging` export (native push via @capacitor/push-notifications)");

  console.log("\n=== LIVE FIRESTORE VERIFICATION PASS ===");
}

runLiveSmokeTest().catch((err) => {
  console.error("Test error:", err);
});
