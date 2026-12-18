const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// No YAML dependency in this guard: it checks executable step blocks as text,
// so a `#` comment can never be mistaken for a live gate. It deliberately does
// NOT parse YAML — structural parsing lives in
// scripts/validate-ios-workflow.test.cjs (js-yaml, a pinned devDependency). The
// Python suites under scripts/ do not parse workflow YAML at all.
const source = fs.readFileSync(path.join(__dirname, '../.github/workflows/ios-build.yml'), 'utf8');
const step = (name, text = source) => text.replace(/\r\n/g, '\n').split(`      - name: ${name}\n`)[1]?.split('\n      - ')[0] || '';
/** A step block with its `#` comment lines removed: gates are asserted on code, not prose. */
const codeOnly = (text) => text.replace(/\r\n/g, '\n').split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
test('partner staging-demo lane is explicit and excludes compile fixture', () => {
  assert.match(source, /staging_demo:[\s\S]*?type: boolean\s+default: false/);
  // R4-F15: the input used to claim REAL staging while this lane runs
  // prepare-demo-simulator.mjs (legacy push flags written false, push not
  // tested, Razorpay test key).
  assert.doesNotMatch(source, /inputs\.real_staging/);
  const fixture = step('Prepare simulator-only compile fixture');
  const staging = step('Prepare staging-demo configuration (push not tested)');
  assert.match(codeOnly(fixture), /inputs\.staging_demo != true/);
  // W9-R4-F3: this workflow is dispatch-only (see `on:`), so every
  // `github.event_name == 'workflow_dispatch'` conjunct was always true. The
  // compile-fixture step (W7-R4-F2) and, later, the staging step and the smoke
  // steps all lost it. Both remaining gates now read only the input, matching
  // ios-unsigned-ipa.yml. W7-R4-F2's comment below names the old condition as
  // history; the assertions read code only, so prose is never mistaken for a
  // live gate.
  assert.doesNotMatch(
    codeOnly(fixture),
    /github\.event_name/,
    'the compile-fixture step must gate on the input, not on the event that can only ever be a dispatch',
  );
  // Non-vacuity: codeOnly keeps real conditions, including a reintroduced one.
  assert.match(codeOnly('        # github.event_name in a comment\n        if: github.event_name != 0'), /github\.event_name/);
  assert.doesNotMatch(codeOnly('        # github.event_name in a comment'), /github\.event_name/);
  assert.doesNotMatch(
    codeOnly(staging),
    /github\.event_name/,
    'the staging-demo step must gate on the input alone — it is the one that reads secrets',
  );
  assert.match(codeOnly(staging), /if: \$\{\{ inputs\.staging_demo == true \}\}/);
  assert.match(staging, /MOBILE_STAGING_ENV:.*secrets.MOBILE_STAGING_ENV/);
  assert.match(staging, /STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64:.*secrets.STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64/);
  assert.match(staging, /run: node scripts\/prepare-demo-simulator.mjs/);
  assert.doesNotMatch(staging, /echo|printenv/);
  assert.ok(source.indexOf('prepare-demo-simulator.mjs') < source.indexOf('build:mobile'));
});
test('partner smoke cannot pass on compilation alone', () => {
  // The step is unconditional (W9-R4-F3): the lane itself is dispatch-only, so
  // its launch is the run. Asserted by name and by absence of an `if:` gate.
  const launch = step('Launch simulator app');
  assert.ok(launch, 'the launch step must keep its name stable for this pin');
  assert.doesNotMatch(launch, /^\s*if:/m, 'the launch step must not be gated on the event that dispatches the lane');
  assert.match(launch, /simctl install/);
  assert.match(launch, /simctl launch.*com\.burgonomics\.partner/);
  assert.match(launch, /after-45s\.png/);
  assert.match(launch, /launchctl list/);
  assert.match(launch, /scope\.txt/);
  assert.match(step('Upload launch evidence'), /if: always\(\)[\s\S]*actions\/upload-artifact/);
});

for (const [label, newline] of [['LF', '\n'], ['CRLF', '\r\n']]) {
  test(`named workflow steps are bounded correctly with ${label} line endings`, () => {
    const fixture = ['      - name: Guard fixture', '        run: enforce-guard',
      '      - name: Next fixture', '        run: other-command'].join(newline);
    const block = step('Guard fixture', fixture);
    assert.match(block, /run: enforce-guard/);
    assert.doesNotMatch(block, /Next fixture|other-command/);
  });
}

test('missing workflow steps stay empty so the real guard assertions fail', () => {
  assert.equal(step('Absent fixture', '      - name: Other fixture\r\n        run: other-command'), '');
  assert.throws(() => assert.match(step('Absent fixture', ''), /workflow_dispatch/));
});

// W10-R4-F5: the fixture printed "Real staging demo configuration validated"
// while the workflow input and step had been renamed precisely because this
// lane is staging-SHAPED (legacy push flags false, push not tested, test
// payment key). The copy and the behaviour are pinned together so the claim
// cannot come back alone.
test('the demo fixture does not claim to be a real staging build', () => {
  const script = fs.readFileSync(path.join(__dirname, 'prepare-demo-simulator.mjs'), 'utf8');
  assert.doesNotMatch(script, /Real staging/i, 'the demo lane is staging-shaped, not real staging');
  assert.match(script, /Staging-shaped demo configuration validated/);
  assert.match(script, /VITE_PUSH_ENABLED: 'false'/);
  assert.match(script, /VITE_FCM_ENABLED: 'false'/);
});
