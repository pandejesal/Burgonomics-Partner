// W5-R4-F7 (2026-12-18): the staging Firestore probe used to release its
// onSnapshot listener and delete its smoke order only on the happy path, and it
// was reachable from no package script. These tests pin the cleanup contract
// (finally block, best-effort teardown), the value-blind config lookup, and the
// web-FCM guard; they import the real module, so a syntax/type-stripping
// regression in the probe fails here rather than on a developer's machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  REQUIRED_ENV_KEYS,
  STAGING_PROJECT_ID,
  assertStagingProject,
  readFirebaseConfig,
  cleanupSmokeOrder,
  sourceHasWebFcmExport,
  summarizeProbeSteps,
  withTimeout,
} from "./test-live-firestore.ts";

const SCRIPT = readFileSync(fileURLToPath(new URL("./test-live-firestore.ts", import.meta.url)), "utf8");

const fullEnv = Object.fromEntries(REQUIRED_ENV_KEYS.map((key, index) => [key, `value-${index}`]));

test("readFirebaseConfig reads every required key from the injected env", () => {
  const config = readFirebaseConfig({ env: { ...fullEnv }, fileExists: () => false });
  for (const key of REQUIRED_ENV_KEYS) {
    assert.ok(config[toConfigKey(key)], `${key} did not reach the Firebase config`);
  }
  assert.equal(config.projectId, fullEnv.VITE_FIREBASE_PROJECT_ID);
});

test("readFirebaseConfig fails closed naming keys, never values", () => {
  const env = { ...fullEnv };
  delete env.VITE_FIREBASE_APP_ID;
  env.VITE_FIREBASE_API_KEY = "super-secret-value";
  assert.throws(
    () => readFirebaseConfig({ env, fileExists: () => false }),
    (error) => {
      assert.match(error.message, /VITE_FIREBASE_APP_ID/);
      assert.ok(!error.message.includes("super-secret-value"), "the error must not print a config value");
      return true;
    },
  );
});

// W15-R4-06: ambient VITE_* values win over .env.staging, so the probe could be
// pointed at another project while it creates and deletes documents. The
// refusal is a pure function on the merged config, checked before initializeApp.
test("assertStagingProject refuses a hostile ambient project override", () => {
  const hostile = readFirebaseConfig({
    env: { ...fullEnv, VITE_FIREBASE_PROJECT_ID: "burgonomics-prod" },
    fileExists: () => false,
  });
  assert.throws(
    () => assertStagingProject(hostile),
    (error) => {
      assert.match(error.message, /burgonomics-prod/);
      assert.match(error.message, new RegExp(`staging project "${STAGING_PROJECT_ID}"`));
      assert.ok(
        !error.message.includes(fullEnv.VITE_FIREBASE_API_KEY),
        "the refusal must not print other config values",
      );
      return true;
    },
  );
});

test("assertStagingProject accepts the staging project", () => {
  const staging = readFirebaseConfig({
    env: { ...fullEnv, VITE_FIREBASE_PROJECT_ID: STAGING_PROJECT_ID },
    fileExists: () => false,
  });
  assert.equal(assertStagingProject(staging), undefined);
});

test("the probe asserts the staging project after the merge and before initializeApp", () => {
  const readAt = SCRIPT.indexOf("const firebaseConfig = readFirebaseConfig();");
  const assertAt = SCRIPT.indexOf("assertStagingProject(firebaseConfig)");
  const initAt = SCRIPT.indexOf("initializeApp(firebaseConfig)");
  assert.notEqual(readAt, -1, "the probe must read the merged config");
  assert.notEqual(assertAt, -1, "the probe must assert the project id");
  assert.notEqual(initAt, -1, "the probe must still initialize Firebase");
  assert.ok(readAt < assertAt, "the assertion must run on the merged config");
  assert.ok(assertAt < initAt, "the assertion must run before any Firebase call");
});

test("cleanupSmokeOrder always unsubscribes and deletes, even after a failed update", async () => {
  const calls = [];
  await cleanupSmokeOrder({
    unsubscribe: () => calls.push("unsubscribe"),
    deleteOrder: async () => calls.push("delete"),
  });
  assert.deepEqual(calls, ["unsubscribe", "delete"], "the listener must be released before the staged doc is deleted");
});

test("cleanupSmokeOrder is best-effort: a failed unsubscribe still deletes; a failed delete does not throw", async () => {
  const calls = [];
  await cleanupSmokeOrder({
    unsubscribe: () => {
      calls.push("unsubscribe");
      throw new Error("listener already closed");
    },
    deleteOrder: async () => calls.push("delete"),
  });
  assert.deepEqual(calls, ["unsubscribe", "delete"]);

  await assert.doesNotReject(
    cleanupSmokeOrder({
      unsubscribe: undefined,
      deleteOrder: async () => {
        throw new Error("permission-denied on cleanup");
      },
    }),
    "cleanup must not mask the original probe failure",
  );
});

test("the probe cleans up from a finally block, not only the happy path", () => {
  assert.match(
    SCRIPT,
    /\}\s*finally\s*\{[\s\S]{0,800}?cleanupSmokeOrder\(/,
    "unsubscribe/deleteDoc must be released from a finally block so a failed write cannot leak the stream or the doc",
  );
  assert.match(SCRIPT, /orderCreated = true/, "cleanup must delete the doc whenever setDoc succeeded");
  assert.match(SCRIPT, /import\.meta\.url === pathToFileURL\(process\.argv\[1\]\)\.href/, "an entrypoint guard is required");
});

test("summarizeProbeSteps reports PASS only when no step failed", () => {
  const withSkip = summarizeProbeSteps([
    { name: "anonymous authentication", outcome: "pass" },
    { name: "onSnapshot order lifecycle", outcome: "skip", detail: "no order document" },
  ]);
  assert.equal(withSkip.ok, true, "a skip is expected non-applicability, not a failure");
  assert.equal(withSkip.passed, 1);
  assert.deepEqual(withSkip.skipped, ["onSnapshot order lifecycle"]);
  assert.deepEqual(withSkip.failed, []);

  const withFailure = summarizeProbeSteps([
    { name: "anonymous authentication", outcome: "pass" },
    { name: "orders create is denied to a client", outcome: "fail", detail: "the client created an order" },
  ]);
  assert.equal(withFailure.ok, false, "a failed step must never aggregate to PASS");
  assert.deepEqual(withFailure.failed, ["orders create is denied to a client: the client created an order"]);
});

test("withTimeout bounds a hung probe step instead of waiting forever", async () => {
  assert.equal(await withTimeout(Promise.resolve("done"), 1000, "quick step"), "done");
  await assert.rejects(
    withTimeout(new Promise(() => {}), 20, "hung step"),
    /hung step did not settle within 20ms/,
  );
});

test("the order probe expects the canonical denial and bounds every wait", () => {
  assert.match(SCRIPT, /allow create: if false|server-created/i, "the probe must state why a client create is denied");
  assert.match(SCRIPT, /err\?\.code === "permission-denied" \? "pass" : "fail"/, "a create must PASS only on permission-denied");
  assert.match(SCRIPT, /withTimeout\(/, "every stale-rules wait must be bounded");
  assert.match(SCRIPT, /LIFECYCLE_TIMEOUT_MS/);
  assert.match(SCRIPT, /if \(!summary\.ok\)/, "the final verdict must gate on the aggregated steps");
  assert.match(SCRIPT, /if \(summary\.skipped\.length > 0\)[\s\S]{0,300}INCOMPLETE/, "PASS must not print when a check was skipped");
});

test("the web-FCM guard ignores the comment explaining the removal", () => {
  assert.equal(
    sourceHasWebFcmExport(
      [
        "// Web FCM was removed: a static `firebase/messaging` import would pull the SDK",
        "import { initializeApp } from 'firebase/app';",
        "export const isFirebaseConfigured = true;",
      ].join("\n"),
    ),
    false,
    "a comment that names firebase/messaging is not a regression",
  );
  assert.equal(sourceHasWebFcmExport("import { getMessaging } from 'firebase/messaging';"), true);
  assert.equal(sourceHasWebFcmExport("const messaging = await import('firebase/messaging');"), true);
  assert.equal(sourceHasWebFcmExport("export const messaging = getMessaging(app);"), true);
});

function toConfigKey(envKey) {
  return envKey
    .replace(/^VITE_FIREBASE_/, "")
    .toLowerCase()
    .replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}
