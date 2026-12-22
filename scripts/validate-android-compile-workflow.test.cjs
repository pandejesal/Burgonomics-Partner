// validate-android-compile-workflow.test.cjs — partner CI guard for the Android lanes.
//
// Charter: no build, no Gradle, no npm install, no network, no CI trigger, no
// credential read. This test READS .github/workflows/ci.yml and the two
// preparation helpers as text/objects, and builds synthetic fixtures so the
// guards cannot rot into "permits everything".
//
// Background: the signed `release-aab` job and the ordinary `android` compile
// job both used to call prepare-native-config.mjs, which fails closed without
// MOBILE_PRODUCTION_ENV. This repository stores no such secret itself (the
// signed lane in the root repository's android-release-aab.yml supplies it via
// the android-release-partner environment), so the compile job could never
// pass. The two lanes are now separate concerns:
//
//   1. `android` — compile only. Synthetic, non-live configuration from
//      scripts/prepare-android-compile-config.mjs. Must never mention a
//      production secret or the production helper: if it does, the job is once
//      again unreachable for a contributor.
//   2. `release-aab` — signed artifact. Still manual-only, still feeds the
//      production configuration from the real secret, still fails closed on
//      empty signing material. Byte-critical: this slice must not relax it.
//
// A green compile check is not a signed release; the two are asserted apart so
// neither can be used to vouch for the other.
//
// Run:  node --test scripts/validate-android-compile-workflow.test.cjs
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { requirePythonInterpreter } = require('./python-runner.cjs');

const ROOT = path.resolve(__dirname, '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'ci.yml');
const COMPILE_JOB = 'android';
const RELEASE_JOB = 'release-aab';

const COMPILE_HELPER = 'prepare-android-compile-config.mjs';
const PRODUCTION_HELPER = 'prepare-native-config.mjs';
const COMPILE_FLAG = 'CI_ANDROID_COMPILE_ONLY';

let yaml;
try {
  yaml = require('js-yaml');
} catch {
  yaml = null;
}

function loadYaml(file) {
  assert.ok(yaml, 'js-yaml not resolvable — cannot parse workflows statically');
  return yaml.load(fs.readFileSync(file, 'utf8'));
}

function job(doc, name) {
  const found = doc && doc.jobs ? doc.jobs[name] : undefined;
  assert.ok(found, `job ${name} missing`);
  return found;
}

function steps(jobObject) {
  return Array.isArray(jobObject.steps) ? jobObject.steps : [];
}

function stepRun(step) {
  return step && typeof step.run === 'string' ? step.run : '';
}

/** Whole job serialized, so an env mapping or step name is found wherever it sits. */
function jobText(jobObject) {
  return JSON.stringify(jobObject);
}

// ---------------------------------------------------------------------------
// 1. Compile lane: synthetic configuration, staging build, no production input.
// ---------------------------------------------------------------------------

/** Problems with the compile job. Empty means clean. */
function inspectCompileJob(jobObject) {
  const problems = [];
  if (!jobObject) return ['android compile job missing — native coverage would disappear'];

  const text = jobText(jobObject);
  if (jobObject.if !== undefined) {
    problems.push(`android compile job must not be conditional (if: ${JSON.stringify(jobObject.if)})`);
  }
  if (jobObject['continue-on-error'] !== undefined && jobObject['continue-on-error'] !== false) {
    problems.push('android compile job must not set continue-on-error');
  }

  for (const forbidden of ['MOBILE_PRODUCTION_ENV', 'MOBILE_STAGING_ENV', 'GOOGLE_SERVICES_JSON_BASE64', PRODUCTION_HELPER]) {
    if (text.includes(forbidden)) {
      problems.push(`android compile job references ${forbidden} — the compile check must not depend on a production preparation path`);
    }
  }
  for (const secret of ['RELEASE_KEYSTORE_BASE64', 'RELEASE_STORE_PASSWORD', 'RELEASE_KEY_PASSWORD', 'RELEASE_KEY_ALIAS']) {
    if (text.includes(secret)) problems.push(`android compile job references signing secret ${secret}`);
  }
  // A compile check that reads any repository secret stops working for forks and
  // for repositories (like this one) that never configured the production pair.
  if (/\$\{\{\s*secrets\./.test(text)) {
    problems.push('android compile job must not read any repository secret');
  }

  const runs = steps(jobObject).map(stepRun);
  const prepared = steps(jobObject).find((step) => stepRun(step).includes(COMPILE_HELPER));
  if (!prepared) {
    problems.push(`android compile job must run the synthetic fixture ${COMPILE_HELPER}`);
  } else if (String((prepared.env || {})[COMPILE_FLAG]) !== 'true') {
    problems.push(`the fixture step must set ${COMPILE_FLAG}: 'true' so the helper's own guard can pass`);
  }

  const build = runs.find((run) => /npm\s+run\s+build:mobile(?::staging)?\b/.test(run));
  if (!build) {
    problems.push('android compile job must still build the mobile bundle');
  } else if (
    !/npm\s+run\s+build:mobile:staging\b/.test(build) &&
    !/--mode\s+staging\b/.test(build)
  ) {
    problems.push('the android compile job must build the staging mobile bundle (build:mobile:staging or --mode staging), not the production default');
  }
  if (!runs.some((run) => /\bcap\s+sync\s+android\b/.test(run))) {
    problems.push('android compile job must sync Capacitor Android');
  }
  if (!runs.some((run) => /\bgradlew\s+assembleDebug\b/.test(run))) {
    problems.push('android compile job must run assembleDebug');
  }
  // Fresh checkouts may lack the exec bit on gradlew; chmod is part of the lane.
  if (!runs.some((run) => /chmod \+x gradlew/.test(run))) {
    problems.push('android compile job must chmod +x gradlew before invoking it');
  }
  // assembleDebug compiles but never runs JVM unit tests under
  // android/app/src/test -- without this step a Java regression ships green.
  if (!runs.some((run) => /\bgradlew\s+testDebugUnitTest\b/.test(run))) {
    problems.push('android compile job must run testDebugUnitTest (JVM unit tests)');
  }

  // Prep must precede the build: a fixture written after Vite ran is dead weight.
  const prepareIndex = steps(jobObject).findIndex((step) => stepRun(step).includes(COMPILE_HELPER));
  const buildIndex = steps(jobObject).findIndex((step) =>
    /npm\s+run\s+build:mobile(?::staging)?\b/.test(stepRun(step)),
  );
  if (prepareIndex !== -1 && buildIndex !== -1 && prepareIndex > buildIndex) {
    problems.push('the compile fixture must be written before the mobile build');
  }

  // Nothing may escalate the compile lane into an artifact lane.
  for (const step of steps(jobObject)) {
    const uses = String(step.uses || '');
    if (uses.startsWith('actions/upload-artifact')) {
      problems.push('the compile job must not upload the non-distributable debug APK');
    }
    if (/\bgradlew\b[^\n]*(assemble|bundle)Release/.test(stepRun(step))) {
      problems.push('the compile job must not run a release build');
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 2. Release lane: unchanged production preparation, manual only.
// ---------------------------------------------------------------------------

/** Problems with the signed release job. Empty means the slice left it intact. */
function inspectReleaseJob(jobObject) {
  const problems = [];
  if (!jobObject) return ['release-aab job missing'];

  const text = jobText(jobObject);
  for (const required of ['MOBILE_PRODUCTION_ENV', 'GOOGLE_SERVICES_JSON_BASE64', PRODUCTION_HELPER, 'RELEASE_CERT_SHA256', 'bump-release-version.mjs', 'verify-release-cert.sh']) {
    if (!text.includes(required)) {
      problems.push(`release-aab must keep ${required} — production preparation cannot be replaced by the compile fixture`);
    }
  }
  if (text.includes(COMPILE_HELPER) || text.includes(COMPILE_FLAG)) {
    problems.push('release-aab must never use the synthetic compile fixture');
  }
  // Gate truth table (R4-F1), mirroring ios-distribution.yml: manual event AND
  // the explicit boolean AND a default-off repository variable AND the default
  // branch AND a named environment. The boolean alone let anyone who could
  // dispatch the workflow reach production signing.
  const gate = String(jobObject.if || '');
  const conjuncts = [
    [/workflow_dispatch/, 'event is workflow_dispatch'],
    [/inputs\.release_android\s*==\s*true/, 'inputs.release_android == true'],
    [/vars\.ANDROID_RELEASE_ENABLED\s*==\s*'true'/, "vars.ANDROID_RELEASE_ENABLED == 'true'"],
    [
      /github\.ref\s*==\s*format\(\s*'refs\/heads\/\{0\}'\s*,\s*github\.event\.repository\.default_branch\s*\)/,
      'github.ref == the repository default branch',
    ],
  ];
  for (const [pattern, label] of conjuncts) {
    if (!pattern.test(gate)) problems.push(`release-aab gate must require ${label} (see ios-distribution.yml)`);
  }
  if (jobObject.environment !== 'android-release') {
    problems.push("release-aab must target the named environment `android-release` (got " + JSON.stringify(jobObject.environment) + ')');
  }
  const concurrency = jobObject.concurrency;
  if (!concurrency || concurrency.group !== 'android-release') {
    problems.push("release-aab must declare concurrency group 'android-release' so two signed runs cannot race");
  } else {
    if (concurrency['cancel-in-progress'] !== false) {
      problems.push('release-aab concurrency must set cancel-in-progress: false (never kill a signing run)');
    }
    if (concurrency.queue !== 'max') {
      problems.push('release-aab concurrency must set queue: max so a second dispatch queues instead of dropping');
    }
  }
  if (jobObject['timeout-minutes'] !== 45) {
    problems.push('release-aab must keep a 45m timeout');
  }
  const runs = steps(jobObject).map(stepRun);
  if (!runs.some((run) => /bundleRelease/.test(run))) problems.push('release-aab must still build the release bundle');
  // The strict preflight (exact-value Python check) must precede any production
  // preparation: the YAML `if:` alone is case-insensitive and accepts vars 'TRUE'.
  const strictIndex = steps(jobObject).findIndex((step) => /approval, ref and enablement/i.test(String(step.name || '')));
  const prepareIndex = steps(jobObject).findIndex((step) => stepRun(step).includes(PRODUCTION_HELPER));
  if (strictIndex === -1) {
    problems.push('release-aab must run the strict approval/ref/enablement preflight step');
  } else {
    const preflight = steps(jobObject)[strictIndex];
    const env = preflight.env || {};
    if (!/\$\{\{\s*toJSON\(inputs\.release_android\)\s*\}\}/.test(String(env.APPROVE_INPUT_JSON || ''))) {
      problems.push('the strict preflight must read toJSON(inputs.release_android)');
    }
    if (!String(env.ENABLED_VAR || '').includes('vars.ANDROID_RELEASE_ENABLED')) {
      problems.push('the strict preflight must read vars.ANDROID_RELEASE_ENABLED');
    }
    if (prepareIndex !== -1 && strictIndex > prepareIndex) {
      problems.push('the strict approval preflight must run before prepare-native-config');
    }
  }
  const failClosed = steps(jobObject).find((step) => /fail closed/i.test(String(step.name || '')));
  if (!failClosed) {
    problems.push('release-aab lost its fail-closed signing preflight');
  } else {
    const body = stepRun(failClosed);
    // RELEASE_CERT_SHA256 belongs here because the post-build
    // verify-release-cert.sh step refuses to upload without it: an empty pin
    // must fail before the signed build, not after it.
    for (const name of ['RELEASE_STORE_PASSWORD', 'RELEASE_KEY_PASSWORD', 'RELEASE_KEY_ALIAS', 'RELEASE_CERT_SHA256']) {
      if (!body.includes(name)) problems.push(`fail-closed preflight no longer checks ${name}`);
    }
  }
  // Artifact upload must name the exact verified release AAB (no *.aab glob),
  // keep if-no-files-found: error and bounded retention matching the other lanes.
  const expectedAab = 'android/app/build/outputs/bundle/release/app-release.aab';
  const uploadIndex = steps(jobObject).findIndex((step) =>
    String(step.uses || '').startsWith('actions/upload-artifact')
  );
  const uploadSteps = steps(jobObject).filter((step) =>
    String(step.uses || '').startsWith('actions/upload-artifact')
  );
  if (uploadSteps.length !== 1) {
    problems.push(`release-aab must declare exactly one upload-artifact step, found ${uploadSteps.length}`);
  } else {
    const withBlock = uploadSteps[0].with && typeof uploadSteps[0].with === 'object' ? uploadSteps[0].with : {};
    if (withBlock.path !== expectedAab) {
      problems.push(`release-aab upload-artifact must use the exact verified release AAB path ${expectedAab}, got ${JSON.stringify(withBlock.path)}`);
    }
    if (withBlock['if-no-files-found'] !== 'error') {
      problems.push('release-aab upload-artifact must keep if-no-files-found: error');
    }
    if (withBlock['retention-days'] !== 14) {
      problems.push('release-aab upload-artifact must set retention-days: 14 (match the other lanes)');
    }
  }
  const verifyIndex = steps(jobObject).findIndex((step) =>
    /\bbash\s+scripts\/verify-release-cert\.sh\s+/.test(stepRun(step))
  );
  if (verifyIndex === -1) {
    problems.push('release-aab must verify the release certificate before upload');
  } else {
    if (!stepRun(steps(jobObject)[verifyIndex]).includes(expectedAab)) {
      problems.push('release-aab certificate verification must target the exact release AAB path');
    }
    if (uploadIndex !== -1 && verifyIndex > uploadIndex) {
      problems.push('release-aab certificate verification must precede the artifact upload');
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// 3. Helper guard: the fixture refuses outside its lane, by construction.
// ---------------------------------------------------------------------------

test('the compile fixture script refuses unless GitHub + Linux + compile-only flags are all set', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts', COMPILE_HELPER), 'utf8');
  assert.ok(source.includes("env.GITHUB_ACTIONS !== 'true'"), 'GITHUB_ACTIONS guard missing');
  assert.ok(source.includes("env.RUNNER_OS !== 'Linux'"), 'Linux runner guard missing');
  assert.ok(source.includes(`env[COMPILE_ONLY_FLAG] !== 'true'`), 'compile-only flag guard missing');
  // The prose above the code explains which secrets must NOT be consulted; the
  // executable lines are what may not touch them.
  const code = source
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');
  assert.ok(
    !code.includes('MOBILE_PRODUCTION_ENV') && !code.includes('MOBILE_STAGING_ENV'),
    'the fixture must not consult any environment secret'
  );
  for (const marker of ['.invalid', 'com.burgonomics.partner']) {
    assert.ok(source.includes(marker), `synthetic output must use ${marker}`);
  }
});

// ---------------------------------------------------------------------------
// Assertions against the real workflow.
// ---------------------------------------------------------------------------

test('ci.yml: the android compile job uses the synthetic fixture and no production path', () => {
  const problems = inspectCompileJob(job(loadYaml(WORKFLOW), COMPILE_JOB));
  assert.deepStrictEqual(problems, [], `compile job problems:\n  ${problems.join('\n  ')}`);
});

test('ci.yml: release-aab keeps the real production preparation and stays manual-only', () => {
  const problems = inspectReleaseJob(job(loadYaml(WORKFLOW), RELEASE_JOB));
  assert.deepStrictEqual(problems, [], `release job problems:\n  ${problems.join('\n  ')}`);
});

test('ci.yml: the two Android lanes never share a trigger or a preparation step', () => {
  const doc = loadYaml(WORKFLOW);
  const compile = jobText(job(doc, COMPILE_JOB));
  const release = jobText(job(doc, RELEASE_JOB));
  assert.ok(!compile.includes(PRODUCTION_HELPER), 'compile lane must not call the production helper');
  assert.ok(!release.includes(COMPILE_HELPER), 'release lane must not call the compile fixture');
  assert.ok(
    !String(job(doc, COMPILE_JOB).if || '').includes('workflow_dispatch'),
    'the compile lane must run on ordinary pushes and pull requests, not only on dispatch'
  );
});

// ---------------------------------------------------------------------------
// 2b. The strict approval preflight in ci.yml is EXECUTED, not just matched.
//     YAML `==` is case-insensitive, so the job-level `if:` cannot distinguish
//     'true' from 'TRUE'. The Python block is what actually decides; this runs
//     the real block from the real workflow with synthetic contexts.
// ---------------------------------------------------------------------------

/** The Python body of a `python3 - <<'PY'` run block, dedented. */
function extractPython(step) {
  const run = String(step.run || '');
  const at = run.indexOf("<<'PY'");
  assert.notStrictEqual(at, -1, `${step.name}: Python heredoc missing`);
  const body = run.slice(at + "<<'PY'".length);
  const end = body.search(/\n\s*PY\s*$/);
  assert.notStrictEqual(end, -1, `${step.name}: heredoc terminator missing`);
  const lines = body.slice(0, end).split('\n');
  const indents = lines.filter((line) => line.trim()).map((line) => line.match(/^ */)[0].length);
  const indent = Math.min(...indents);
  return lines.map((line) => line.slice(indent)).join('\n');
}

test('ci.yml: the approval preflight refuses loose values and accepts the exact gate', () => {
  const step = steps(job(loadYaml(WORKFLOW), RELEASE_JOB)).find((s) =>
    /approval, ref and enablement/i.test(String(s.name || '')),
  );
  assert.ok(step, 'approval preflight step missing');
  const code = extractPython(step);
  // No interpolation in the script body: everything arrives through env.
  assert.ok(!/\$\{\{/.test(code), 'preflight body must not interpolate ${{ }} directly');

  // The workflows run `python3`; this host may only answer to `python`. Resolve
  // that order, and fail the guard outright when neither exists — a skipped
  // preflight test proves nothing about the block that gates a signed release
  // (W9-R4-F5).
  const python = requirePythonInterpreter();
  const runPython = (env) =>
    spawnSync(python, ['-'], {
      input: code,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, ...env },
    });

  const REF = 'refs/heads/main';
  const valid = {
    APPROVE_INPUT_JSON: 'true',
    ENABLED_VAR: 'true',
    ACTUAL_REF: REF,
    EXPECTED_REF: REF,
  };
  const ok = runPython(valid);
  assert.strictEqual(ok.status, 0, `a valid context must pass:\n${ok.stdout}${ok.stderr}`);

  const refusals = {
    'boolean false': { APPROVE_INPUT_JSON: 'false' },
    'quoted "true"': { APPROVE_INPUT_JSON: '"true"' },
    'number 1': { APPROVE_INPUT_JSON: '1' },
    'null': { APPROVE_INPUT_JSON: 'null' },
    'variable TRUE': { ENABLED_VAR: 'TRUE' },
    'variable True': { ENABLED_VAR: 'True' },
    'variable false': { ENABLED_VAR: 'false' },
    'variable empty': { ENABLED_VAR: '' },
    'branch case variant': { ACTUAL_REF: 'refs/heads/Main' },
    'other branch': { ACTUAL_REF: 'refs/heads/feature/x' },
    'tag ref': { ACTUAL_REF: 'refs/tags/v1.0.0' },
    'ref missing': { ACTUAL_REF: '' },
    'expected ref missing': { EXPECTED_REF: '' },
  };
  for (const [label, override] of Object.entries(refusals)) {
    const result = runPython({ ...valid, ...override });
    assert.notStrictEqual(result.status, 0, `preflight must refuse: ${label}`);
  }
});

// ---------------------------------------------------------------------------
// Negative fixtures: the guards must still reject real regressions.
// ---------------------------------------------------------------------------

const cleanCompileFixture = () => ({
  'runs-on': 'ubuntu-latest',
  steps: [
    { run: 'npm ci --ignore-scripts' },
    { name: 'Prepare synthetic Android compile configuration', run: `node scripts/${COMPILE_HELPER}`, env: { [COMPILE_FLAG]: 'true' } },
    { run: 'npm run build:mobile -- --mode staging' },
    { run: 'npx cap sync android' },
    { run: 'chmod +x gradlew', 'working-directory': 'android' },
    { run: './gradlew assembleDebug', 'working-directory': 'android' },
    { run: './gradlew testDebugUnitTest --stacktrace', 'working-directory': 'android' },
  ],
});

test('compile guard: permits the intended lane', () => {
  assert.deepStrictEqual(inspectCompileJob(cleanCompileFixture()), []);
});

test('compile guard: rejects a missing job, a production secret, and the production helper', () => {
  assert.match(inspectCompileJob(undefined).join('\n'), /native coverage would disappear/);

  const withSecret = cleanCompileFixture();
  withSecret.steps[1].env.MOBILE_PRODUCTION_ENV = '${{ secrets.MOBILE_PRODUCTION_ENV }}';
  assert.match(inspectCompileJob(withSecret).join('\n'), /references MOBILE_PRODUCTION_ENV/);

  const withHelper = cleanCompileFixture();
  withHelper.steps[1].run = `node scripts/${PRODUCTION_HELPER} android`;
  assert.match(inspectCompileJob(withHelper).join('\n'), /prepare-native-config\.mjs/);

  const withSigning = cleanCompileFixture();
  withSigning.steps.push({ run: 'echo "$RELEASE_KEYSTORE_BASE64" | base64 -d > android/release.keystore' });
  assert.match(inspectCompileJob(withSigning).join('\n'), /signing secret RELEASE_KEYSTORE_BASE64/);

  const withStagingSecret = cleanCompileFixture();
  withStagingSecret.steps[1].env.MOBILE_STAGING_ENV = '${{ secrets.MOBILE_STAGING_ENV }}';
  assert.match(inspectCompileJob(withStagingSecret).join('\n'), /references MOBILE_STAGING_ENV/);
});

test('compile guard: rejects a production build, a missing fixture, or a missing native step', () => {
  const production = cleanCompileFixture();
  production.steps[2].run = 'npm run build:mobile';
  assert.match(inspectCompileJob(production).join('\n'), /--mode staging/);

  const noFixture = cleanCompileFixture();
  noFixture.steps = noFixture.steps.filter((step) => !step.run.includes(COMPILE_HELPER));
  assert.match(inspectCompileJob(noFixture).join('\n'), /must run the synthetic fixture/);

  const noFlag = cleanCompileFixture();
  delete noFlag.steps[1].env;
  assert.match(inspectCompileJob(noFlag).join('\n'), new RegExp(COMPILE_FLAG));

  for (const [command, expected] of [
    ['npx cap sync android', /Capacitor Android/],
    ['./gradlew assembleDebug', /assembleDebug/],
    ['npm run build:mobile -- --mode staging', /build the mobile bundle/],
  ]) {
    const dropped = cleanCompileFixture();
    dropped.steps = dropped.steps.filter((step) => step.run !== command);
    assert.match(inspectCompileJob(dropped).join('\n'), expected, command);
  }
});

test('compile guard: rejects a gated, artifact-uploading or release-building compile job', () => {
  const conditional = cleanCompileFixture();
  conditional.if = 'false';
  assert.match(inspectCompileJob(conditional).join('\n'), /must not be conditional/);

  const skipping = cleanCompileFixture();
  skipping['continue-on-error'] = 'true';
  assert.match(inspectCompileJob(skipping).join('\n'), /must not set continue-on-error/);

  const anySecret = cleanCompileFixture();
  anySecret.steps.push({ run: 'echo "building"', env: { ANY_SECRET: '${{ secrets.SOMETHING_ELSE }}' } });
  assert.match(inspectCompileJob(anySecret).join('\n'), /must not read any repository secret/);

  const uploading = cleanCompileFixture();
  uploading.steps.push({ uses: 'actions/upload-artifact@v4', with: { name: 'debug-apk', path: 'android/app/build/outputs/apk/debug/*.apk' } });
  assert.match(inspectCompileJob(uploading).join('\n'), /must not upload/);

  const releasing = cleanCompileFixture();
  releasing.steps.push({ run: './gradlew assembleRelease', 'working-directory': 'android' });
  assert.match(inspectCompileJob(releasing).join('\n'), /must not run a release build/);

  const late = cleanCompileFixture();
  late.steps.push(late.steps.splice(1, 1)[0]);
  assert.match(inspectCompileJob(late).join('\n'), /before the mobile build/);
});

// Gate string shape mirrors the real workflow (and ios-distribution.yml).
const RELEASE_GATE = [
  "github.event_name == 'workflow_dispatch' &&",
  'inputs.release_android == true &&',
  "vars.ANDROID_RELEASE_ENABLED == 'true' &&",
  "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
].join('\n');

const cleanReleaseFixture = () => ({
  if: RELEASE_GATE,
  environment: 'android-release',
  concurrency: { group: 'android-release', 'cancel-in-progress': false, queue: 'max' },
  'timeout-minutes': 45,
  steps: [
    {
      name: 'Verify approval, ref and enablement',
      run: "python3 - <<'PY'\nprint('ok')\nPY",
      env: {
        APPROVE_INPUT_JSON: '${{ toJSON(inputs.release_android) }}',
        ENABLED_VAR: '${{ vars.ANDROID_RELEASE_ENABLED }}',
        ACTUAL_REF: '${{ github.ref }}',
        EXPECTED_REF: "${{ format('refs/heads/{0}', github.event.repository.default_branch) }}",
      },
    },
    { run: 'npm ci --ignore-scripts' },
    { name: 'Bump release version', run: 'node scripts/bump-release-version.mjs android', env: { RELEASE_VERSION_CODE: '${{ inputs.version_code }}' } },
    { name: 'Prepare native production configuration', run: `node scripts/${PRODUCTION_HELPER} android`, env: { MOBILE_PRODUCTION_ENV: '${{ secrets.MOBILE_PRODUCTION_ENV }}', GOOGLE_SERVICES_JSON_BASE64: '${{ secrets.GOOGLE_SERVICES_JSON_BASE64 }}' } },
    { name: 'Fail closed if release secrets missing', run: 'test -n "$RELEASE_STORE_PASSWORD"\ntest -n "$RELEASE_KEY_PASSWORD"\ntest -n "$RELEASE_KEY_ALIAS"\ntest -n "$RELEASE_CERT_SHA256"' },
    { run: './gradlew bundleRelease --stacktrace', env: { RELEASE_CERT_SHA256: '${{ secrets.RELEASE_CERT_SHA256 }}' } },
    { run: 'bash scripts/verify-release-cert.sh android/app/build/outputs/bundle/release/app-release.aab' },
    { uses: 'actions/upload-artifact@v4', with: { name: 'partner-release-aab', path: 'android/app/build/outputs/bundle/release/app-release.aab', 'if-no-files-found': 'error', 'retention-days': 14 } },
  ],
});

test('release guard: permits the intended signed lane', () => {
  assert.deepStrictEqual(inspectReleaseJob(cleanReleaseFixture()), []);
});

test('release guard: every missing gate conjunct closes, like the iOS truth table', () => {
  const mutations = {
    'variable dropped': { if: RELEASE_GATE.replace("vars.ANDROID_RELEASE_ENABLED == 'true' &&\n", '') },
    'variable false': { if: RELEASE_GATE.replace("vars.ANDROID_RELEASE_ENABLED == 'true'", "vars.ANDROID_RELEASE_ENABLED == 'false'") },
    'default-branch check dropped': {
      if: RELEASE_GATE.replace(" &&\ngithub.ref == format('refs/heads/{0}', github.event.repository.default_branch)", ''),
    },
    'no named environment': { environment: undefined },
    'wrong environment': { environment: 'production' },
    'no concurrency': { concurrency: undefined },
    'cancel-in-progress true': { concurrency: { group: 'android-release', 'cancel-in-progress': true, queue: 'max' } },
    'queue dropped': { concurrency: { group: 'android-release', 'cancel-in-progress': false } },
    'wrong concurrency group': { concurrency: { group: 'ci', 'cancel-in-progress': false, queue: 'max' } },
  };
  for (const [label, override] of Object.entries(mutations)) {
    const problems = inspectReleaseJob({ ...cleanReleaseFixture(), ...override }).join('\n');
    assert.ok(problems.length > 0, `release guard must reject: ${label}`);
  }
  const queueProblems = inspectReleaseJob({
    ...cleanReleaseFixture(),
    concurrency: { group: 'android-release', 'cancel-in-progress': false },
  }).join('\n');
  assert.match(queueProblems, /queue: max/);
});

test('release guard: upload uses the exact verified AAB path with 14-day retention', () => {
  assert.deepStrictEqual(inspectReleaseJob(cleanReleaseFixture()), []);

  const glob = cleanReleaseFixture();
  const globUpload = glob.steps.find((step) => String(step.uses || '').startsWith('actions/upload-artifact'));
  globUpload.with.path = 'android/app/build/outputs/bundle/release/*.aab';
  assert.match(inspectReleaseJob(glob).join('\n'), /exact verified release AAB path/);

  const noRetention = cleanReleaseFixture();
  delete noRetention.steps.find((step) =>
    String(step.uses || '').startsWith('actions/upload-artifact')
  ).with['retention-days'];
  assert.match(inspectReleaseJob(noRetention).join('\n'), /retention-days: 14/);

  const verifyGlob = cleanReleaseFixture();
  verifyGlob.steps.find((step) => /\bbash\s+scripts\/verify-release-cert\.sh\s+/.test(stepRun(step))).run =
    'bash scripts/verify-release-cert.sh android/app/build/outputs/bundle/release/*.aab';
  assert.match(inspectReleaseJob(verifyGlob).join('\n'), /certificate verification must target the exact release AAB path/);

  const uploadFirst = cleanReleaseFixture();
  const uploadStep = uploadFirst.steps.pop();
  uploadFirst.steps.splice(
    uploadFirst.steps.findIndex((step) => /\bbash\s+scripts\/verify-release-cert\.sh\s+/.test(stepRun(step))),
    0,
    uploadStep
  );
  assert.match(inspectReleaseJob(uploadFirst).join('\n'), /certificate verification must precede the artifact upload/);
});

test('release guard: the strict approval preflight is required and ordered first', () => {
  const missing = cleanReleaseFixture();
  missing.steps = missing.steps.filter((step) => !/approval, ref and enablement/i.test(String(step.name || '')));
  assert.match(inspectReleaseJob(missing).join('\n'), /strict approval\/ref\/enablement preflight/);

  const late = cleanReleaseFixture();
  const preflight = late.steps.shift();
  late.steps.splice(3, 0, preflight); // after prepare-native-config
  assert.match(inspectReleaseJob(late).join('\n'), /before prepare-native-config/);

  const weak = cleanReleaseFixture();
  weak.steps[0].env = {};
  const weakProblems = inspectReleaseJob(weak).join('\n');
  assert.match(weakProblems, /toJSON\(inputs\.release_android\)/);
  assert.match(weakProblems, /vars\.ANDROID_RELEASE_ENABLED/);
});

test('release guard: rejects a fixture swap, a lost secret, or an automatic trigger', () => {
  const swapped = cleanReleaseFixture();
  swapped.steps[1].run = `node scripts/${COMPILE_HELPER}`;
  assert.match(inspectReleaseJob(swapped).join('\n'), /MOBILE_PRODUCTION_ENV|never use the synthetic/);

  const noSecret = cleanReleaseFixture();
  const prepareStep = noSecret.steps.find((step) => step.run.includes(PRODUCTION_HELPER));
  delete prepareStep.env.MOBILE_PRODUCTION_ENV;
  // The helper name is still present, but the secret mapping is gone.
  assert.match(inspectReleaseJob(noSecret).join('\n'), /MOBILE_PRODUCTION_ENV/);

  const automatic = cleanReleaseFixture();
  delete automatic.if;
  assert.match(inspectReleaseJob(automatic).join('\n'), /release_android/);

  // A plain dispatch (no explicit opt-in) must never reach signing either.
  const plainDispatch = cleanReleaseFixture();
  plainDispatch.if = "github.event_name == 'workflow_dispatch'";
  assert.match(inspectReleaseJob(plainDispatch).join('\n'), /release_android/);

  const noPreflight = cleanReleaseFixture();
  noPreflight.steps = noPreflight.steps.filter((step) => !/fail closed/i.test(String(step.name || '')));
  assert.match(inspectReleaseJob(noPreflight).join('\n'), /fail-closed signing preflight/);

  const weakPreflight = cleanReleaseFixture();
  weakPreflight.steps.find((s) => /fail closed/i.test(String(s.name || ''))).run = 'test -n "$RELEASE_STORE_PASSWORD"';
  const weakProblems = inspectReleaseJob(weakPreflight).join('\n');
  assert.match(weakProblems, /no longer checks RELEASE_KEY_PASSWORD/);
  assert.match(weakProblems, /no longer checks RELEASE_CERT_SHA256/);

  const noBundle = cleanReleaseFixture();
  noBundle.steps = noBundle.steps.filter((step) => !/bundleRelease/.test(step.run));
  assert.match(inspectReleaseJob(noBundle).join('\n'), /release bundle/);
});

// ---------------------------------------------------------------------------
// W5-R4-F4 (2026-12-18): `testDebugUnitTest` used to be NO-SOURCE. The only
// file under android/app/src/test was CocoaPods/Capacitor template cruft
// (`assertEquals(4, 2 + 2)`), and the instrumented template asserted the wrong
// package (`com.getcapacitor.app` for an app built as com.burgonomics.partner).
// A green unit-test task therefore proved nothing about the app. The lane must
// now carry at least one real test that calls app code, and no template package
// leftovers anywhere under android/app/src.
// ---------------------------------------------------------------------------

/** Every regular file below `relative`, as forward-slash repo-relative paths. */
function filesUnder(relative) {
  const absolute = path.join(ROOT, relative);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const child = path.posix.join(relative, entry.name);
    return entry.isDirectory() ? filesUnder(child) : [child];
  });
}

test('android unit-test lane is real: app-code test present, no template package leftovers', () => {
  const unitTests = filesUnder('android/app/src/test').filter((file) => file.endsWith('.java'));
  assert.ok(unitTests.length > 0, 'android/app/src/test has no JVM test — testDebugUnitTest would be NO-SOURCE again');
  const appCodeTests = unitTests.filter((file) => file.includes('/com/burgonomics/partner/'));
  assert.ok(
    appCodeTests.length > 0,
    `at least one unit test must live in the app package (com/burgonomics/partner); found ${unitTests.join(', ')}`,
  );

  const joined = appCodeTests.map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
  const codeOnly = joined
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');
  assert.match(
    joined,
    /MainActivity\.isDebuggableFromFlags\(/,
    'the unit lane must exercise real app code (MainActivity.isDebuggableFromFlags), not only a template assertion',
  );
  assert.ok(
    !/assertEquals\(\s*4\s*,\s*2\s*\+\s*2\s*\)/.test(codeOnly),
    'the Capacitor `2 + 2` template test must not be the unit lane',
  );
  // The test must distinguish debug from non-debug; a constant-returning helper
  // would otherwise satisfy the call-site assertion above.
  assert.match(joined, /assertFalse\(/);
  assert.match(joined, /assertTrue\(/);

  // No template package may survive under any source set (main/test/androidTest).
  // `com.getcapacitor.BridgeActivity` is the real Capacitor base class and is
  // fine; the template's own package and the wrong asserted app id are not.
  const leftovers = filesUnder('android/app/src').filter((file) => {
    if (!/\.(java|kt)$/.test(file)) return false;
    return (
      /com\/getcapacitor\/(?:myapp|app)\b/.test(file) ||
      /com\.getcapacitor\.(?:myapp|app)\b/.test(fs.readFileSync(path.join(ROOT, file), 'utf8'))
    );
  });
  assert.deepStrictEqual(
    leftovers,
    [],
    `the app is com.burgonomics.partner; template com.getcapacitor sources/assertions must be gone:\n  ${leftovers.join('\n  ')}`,
  );
  assert.ok(
    !/com\.getcapacitor\.app/.test(
      fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8'),
    ),
    'the manifest must not reference the template application id',
  );
});
