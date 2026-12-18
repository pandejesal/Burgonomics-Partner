const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// No YAML dependency in this app: check executable step blocks, not comments.
// YAML syntax itself is also checked by Actions and the local Python validation.
const source = fs.readFileSync(path.join(__dirname, '../.github/workflows/ios-build.yml'), 'utf8');
const step = (name, text = source) => text.replace(/\r\n/g, '\n').split(`      - name: ${name}\n`)[1]?.split('\n      - ')[0] || '';
/** A step block with its `#` comment lines removed: gates are asserted on code, not prose. */
const codeOnly = (text) => text.replace(/\r\n/g, '\n').split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
test('partner staging-demo lane is explicit and excludes compile fixture', () => {
  assert.match(source, /staging_demo:[\s\S]*?type: boolean\s+default: false/);
  // R4-F15: the input used to claim REAL staging while this lane runs
  // prepare-demo-simulator.mjs (push/FCM forced off, Razorpay test key).
  assert.doesNotMatch(source, /inputs\.real_staging/);
  const fixture = step('Prepare simulator-only compile fixture');
  const staging = step('Prepare staging-demo (push-disabled) configuration');
  assert.match(codeOnly(fixture), /inputs\.staging_demo != true/);
  // W7-R4-F2: ios-build.yml is dispatch-only (see `on:`), so the old
  // `github.event_name != 'workflow_dispatch' || ...` disjunct was always true
  // and could never be falsified. The compile-fixture step now keys on the
  // input alone, like ios-unsigned-ipa.yml. The staging step keeps its explicit
  // event_name conjunction on purpose (this test pins it): it is the mirror of
  // that same gate and is the one that reads staging secrets.
  //
  // Asserted on code only: the step's explanatory comment names the old
  // condition, and prose must not be mistaken for a live gate.
  assert.doesNotMatch(
    codeOnly(fixture),
    /github\.event_name/,
    'the compile-fixture step must gate on the input, not on the event that can only ever be a dispatch',
  );
  // Non-vacuity: codeOnly keeps real conditions, including a reintroduced one.
  assert.match(codeOnly('        # github.event_name in a comment\n        if: github.event_name != 0'), /github\.event_name/);
  assert.doesNotMatch(codeOnly('        # github.event_name in a comment'), /github\.event_name/);
  assert.match(staging, /github.event_name == 'workflow_dispatch' && inputs.staging_demo == true/);
  assert.match(staging, /MOBILE_STAGING_ENV:.*secrets.MOBILE_STAGING_ENV/);
  assert.match(staging, /STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64:.*secrets.STAGING_GOOGLE_SERVICE_INFO_PLIST_BASE64/);
  assert.match(staging, /run: node scripts\/prepare-demo-simulator.mjs/);
  assert.doesNotMatch(staging, /echo|printenv/);
  assert.ok(source.indexOf('prepare-demo-simulator.mjs') < source.indexOf('build:mobile'));
});
test('partner smoke cannot pass on compilation alone', () => {
  const launch = step('Launch simulator app (manual runs only)');
  assert.match(launch, /if:.*workflow_dispatch/);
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
