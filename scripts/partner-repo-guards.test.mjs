// partner-repo-guards.test.mjs — repository-level guards for this app's
// configuration and operator documentation.
//
// These checks own what no other suite does: tsconfig path aliases, the
// typecheck coverage boundary, .gitignore hygiene and the documented commands
// that a human or agent follows. They read files only: no build, no network.
//
// Run:  node --test scripts/partner-repo-guards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(path.join(APP_ROOT, relative), 'utf8');
const TSCONFIGS = ['tsconfig.json', 'tsconfig.config.json', 'tsconfig.test-harness.json', 'tsconfig.new-tests.json'];

/** Every file under `dir` whose name ends in one of `extensions`, recursively. */
function walk(dir, extensions) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full, extensions);
    return extensions.some((extension) => entry.endsWith(extension)) ? [full] : [];
  });
}

// ---------------------------------------------------------------------------
// W10-R4-F4 (2026-12-18): tsconfig.json aliased `@burgonomics/shared/*` to
// `../../shared/src/*` — a path that escapes the app root, points at a
// directory that does not exist, has no Vite counterpart, and that no source
// imports. A dead alias is not harmless: it claims a cross-repo dependency the
// build does not have, and any future import would compile locally while
// failing the bundle. Aliases must resolve INSIDE this app.
// ---------------------------------------------------------------------------

test('every tsconfig path alias resolves inside the app root', () => {
  for (const name of TSCONFIGS) {
    const config = JSON.parse(read(name));
    const paths = config.compilerOptions?.paths ?? {};
    for (const [alias, targets] of Object.entries(paths)) {
      assert.ok(Array.isArray(targets) && targets.length > 0, `${name}: ${alias} has no target`);
      for (const target of targets) {
        const withoutGlob = String(target).replace(/\/?\*$/, '');
        const resolved = path.resolve(APP_ROOT, withoutGlob);
        const relative = path.relative(APP_ROOT, resolved);
        assert.ok(
          resolved === APP_ROOT || (!relative.startsWith('..') && !path.isAbsolute(relative)),
          `${name}: alias "${alias}" -> "${target}" escapes the app root (resolved ${resolved}); ` +
            'a relative path above the app is not a dependency — add the package properly or drop the alias',
        );
        assert.ok(
          existsSync(resolved),
          `${name}: alias "${alias}" -> "${target}" points at ${resolved}, which does not exist`,
        );
      }
    }
  }
});

test('the dead @burgonomics/shared alias stays removed and has no Vite counterpart', () => {
  const paths = JSON.parse(read('tsconfig.json')).compilerOptions?.paths ?? {};
  assert.deepEqual(
    Object.keys(paths).filter((alias) => alias.startsWith('@burgonomics/')),
    [],
    'the dead cross-repo alias must not return (a comment may name it as history; a live path may not)',
  );
  assert.doesNotMatch(read('vite.config.ts'), /@burgonomics\/shared/, 'Vite never aliased it; do not add a second claim');
  const importers = walk(path.join(APP_ROOT, 'src'), ['.ts', '.tsx', '.js', '.jsx'])
    .filter((file) => readFileSync(file, 'utf8').includes('@burgonomics/shared'))
    .map((file) => path.relative(APP_ROOT, file));
  assert.deepEqual(importers, [], 'src still imports @burgonomics/shared without a resolving alias');
});

test('the @ app alias agrees between tsconfig and Vite', () => {
  const config = JSON.parse(read('tsconfig.json'));
  assert.deepEqual(config.compilerOptions?.paths?.['@/*'], ['./src/*']);
  assert.match(
    read('vite.config.ts'),
    /'@':\s*path\.resolve\(import\.meta\.dirname,\s*'src'\)/,
    'the bundler alias must stay identical to the tsconfig path alias',
  );
});

// ---------------------------------------------------------------------------
// W10-R4-F6 (2026-12-18): most suites under tests/ are executed by Vitest but
// compiled by no tsc program. That is a deliberate, bounded limitation — but
// an invisible one. This pins the inventory so the scope can never silently
// grow: adding or removing a suite under tests/ fails here until the author
// updates the counts and the documented scope (README §6, AGENTS.md,
// tsconfig.json). Only TYPED_TEST_LIST is compiled.
// ---------------------------------------------------------------------------

/** The tests/ suites that a tsconfig program compiles. Keep in sync with the include lists. */
const TYPED_TEST_LIST = [
  'tests/hermetic-network-guard.test.ts',
  'tests/production-config-integrity.test.ts',
  'tests/prod-branch-honesty.test.ts',
  'tests/kds-channel-filter-empty.test.tsx',
  'tests/kds-freshness-stamp.test.tsx',
  'tests/kds-live-indicator.test.tsx',
  'tests/order-detail-cancel-gate.test.tsx',
  'tests/partner-admin-ux-fixes.test.tsx',
  'tests/safe-area-inset-single-apply.test.ts',
];

/** tests/**\/*.test.ts(x) suites on disk (recursive, matching the Vitest include) when the pin was written. */
const TESTS_DIR_SUITE_COUNT = 293;

/** Suites under tests/ that Vitest runs without tsc compiling them. */
const UNTYPED_SUITE_COUNT = 284;

const includeEntries = () =>
  TSCONFIGS.flatMap((name) => {
    const config = JSON.parse(read(name));
    if (name === 'tsconfig.json') return [];
    return (config.include ?? []).map((entry) => ({ name, entry: String(entry) }));
  });

test('every typecheck-pinned test file exists and is exactly the one the program includes', () => {
  const includes = includeEntries();
  for (const relative of TYPED_TEST_LIST) {
    assert.ok(existsSync(path.join(APP_ROOT, relative)), `${relative} is pinned as typechecked but does not exist`);
    const hit = includes.find(({ entry }) => entry === relative);
    assert.ok(hit, `${relative} is pinned here but appears in no tsconfig include list`);
  }
  // No dead include: every exact tests/ entry in a program is in the pin. A
  // glob entry (src/test/**/*) is checked by the harness program itself.
  const exactTestIncludes = includes.filter(
    ({ entry }) => entry.startsWith('tests/') && /\.test\.tsx?$/.test(entry),
  );
  assert.deepEqual(
    exactTestIncludes.map(({ entry }) => entry).sort(),
    [...TYPED_TEST_LIST].sort(),
    'the typecheck pin and the tsconfig test includes drifted apart',
  );
});

test('the tests/ inventory is pinned so the untypechecked scope stays visible', () => {
  // vitest.config.ts includes tests/**/*.test.{ts,tsx}: walk the tree, not the
  // top level only, so a future nested suite cannot silently escape this pin
  // (W13-R4-F4). Paths are app-relative with forward slashes.
  const suites = walk(path.join(APP_ROOT, 'tests'), ['.test.ts', '.test.tsx'])
    .map((file) => path.relative(APP_ROOT, file).split(path.sep).join('/'))
    .sort();
  const actual = suites.length;
  assert.equal(
    actual,
    TESTS_DIR_SUITE_COUNT,
    `tests/ now holds ${actual} *.test.ts(x) suites, but the pin records ${TESTS_DIR_SUITE_COUNT}. ` +
      'This is drift, not a failure of the suite: if the new/removed file should be compiled by tsc, add it to ' +
      'tsconfig.new-tests.json and TYPED_TEST_LIST; otherwise update TESTS_DIR_SUITE_COUNT/UNTYPED_SUITE_COUNT here ' +
      'and the typecheck-scope note in README §6, AGENTS.md and tsconfig.json — only TYPED_TEST_LIST is compiled.',
  );
  const untyped = actual - TYPED_TEST_LIST.length;
  assert.equal(untyped, UNTYPED_SUITE_COUNT, 'the untyped-suite count must match the pinned inventory');
  assert.ok(untyped > 0, 'the limitation is only meaningful while some suites really are outside every tsc program');
  // Non-vacuity: the pin names real files, not a stale list.
  for (const relative of TYPED_TEST_LIST) {
    assert.ok(suites.includes(relative), `${relative} disappeared from tests/`);
  }
});

test('the typecheck-scope limitation is documented where a reader will meet it', () => {
  const notes = [
    ['README.md §6', read('README.md').slice(read('README.md').indexOf('## 6.'), read('README.md').indexOf('## 7.'))],
    ['AGENTS.md', read('AGENTS.md')],
    ['tsconfig.json "//" note', read('tsconfig.json')],
  ];
  for (const [label, text] of notes) {
    assert.match(text, /partner-repo-guards\.test\.mjs/, `${label} must name the guard that pins this inventory`);
  }
  assert.match(notes[0][1], /without `tsc` compiling it|not in a tsc program/, 'README §6 must state the limitation');
  assert.match(notes[1][1], /without[\s*]+being\s+compiled/i, 'AGENTS.md must state the limitation');
  assert.match(notes[2][1], /NOT in this program|not in this program/, 'tsconfig.json must state the limitation');
});

// ---------------------------------------------------------------------------
// W10-R4-F7 (2026-12-18): .swarm/ and opencode-swarm.json are local agent
// swarm worktrees/state. They were only ignored through .git/info/exclude, a
// file that does not exist in a fresh clone or CI checkout, so a swarm run
// could commit worktrees and state into the app repository.
// ---------------------------------------------------------------------------

test('.gitignore ignores agent swarm worktrees and state', () => {
  const patterns = read('.gitignore')
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const required of ['.swarm/', 'opencode-swarm.json']) {
    assert.ok(patterns.includes(required), `.gitignore must ignore ${required} (local swarm state, never source)`);
    assert.ok(
      !patterns.some((pattern) => pattern === `!${required}`),
      `.gitignore must not re-include ${required}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 2026-12-21 security audit: common credential filenames had no ignore rules,
// so a downloaded .pem/.pfx key, an .npmrc registry token, or a Firebase admin
// SDK / service-account JSON appeared in `git status` as a commit candidate.
// ---------------------------------------------------------------------------

test('.gitignore ignores credential key material and service-account files', () => {
  const patterns = read('.gitignore')
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const required of [
    '*.pem',
    '*.pfx',
    '.npmrc',
    '*firebase-adminsdk*.json',
    '*service[-_]account*.json',
    '*[Ss]ervice[Aa]ccount*.json',
  ]) {
    assert.ok(patterns.includes(required), `.gitignore must ignore ${required} (credential material, never source)`);
    assert.ok(
      !patterns.some((pattern) => pattern === `!${required}`),
      `.gitignore must not re-include ${required}`,
    );
  }
  for (const exception of ['!.env.example', '!.env.staging']) {
    assert.ok(patterns.includes(exception), `.gitignore must keep ${exception} committable`);
  }
});

/**
 * Split a `git ls-files` listing into tracked paths. Pure so the guard's
 * interpretation can be pinned by a fixture without a repository.
 */
function trackedPaths(listing) {
  return String(listing ?? '')
    .split(/\r?\n/)
    .filter(Boolean);
}

/**
 * Tracked paths under `.opencode/` as git reports them. Fail closed: a missing
 * git binary, a non-repo checkout or a non-zero exit is an ERROR, never an
 * empty answer that would read as "clean".
 */
function trackedOpencodeFiles() {
  const result = spawnSync('git', ['ls-files', '--', '.opencode'], {
    cwd: APP_ROOT,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `git ls-files .opencode failed: ${result.stderr}`);
  return trackedPaths(result.stdout);
}

test('the tracked swarm-state listing is read strictly (fixture)', () => {
  assert.deepEqual(trackedPaths(''), []);
  assert.deepEqual(trackedPaths('\r\n'), []);
  assert.deepEqual(trackedPaths('.opencode/.gitignore\n.opencode/package.json\n'), [
    '.opencode/.gitignore',
    '.opencode/package.json',
  ]);
  // The exact legacy contradiction this guard now rejects.
  assert.deepEqual(trackedPaths('.opencode/opencode-swarm.json'), ['.opencode/opencode-swarm.json']);
});

test('.opencode holds no tracked agent swarm state', () => {
  // W25-R4-F06: .opencode/opencode-swarm.json was committed even though
  // .gitignore ignores it. Swarm state is local runtime data, never source, so
  // the chosen state is: nothing under .opencode/ is tracked. The orchestrator
  // untracks the committed copy while keeping the local file:
  //   git -C burgonomics-partner rm --cached -- .opencode/opencode-swarm.json
  assert.deepEqual(
    trackedOpencodeFiles(),
    [],
    'agent swarm state is tracked; untrack it (the local file stays): ' +
      'git rm --cached -- .opencode/opencode-swarm.json',
  );
});

// ---------------------------------------------------------------------------
// W11-F4 (2026-12-18): android/.kotlin/ is local Kotlin compiler/build state
// (like .gradle/ and build/). It was left unignored, so a local Android build
// could be committed as source. The Android gitignore owns that boundary.
// ---------------------------------------------------------------------------

test('android/.gitignore ignores local Gradle and Kotlin build state', () => {
  const patterns = read('android/.gitignore')
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const required of ['.gradle/', '.kotlin/', 'build/']) {
    assert.ok(patterns.includes(required), `android/.gitignore must ignore ${required} (local build state, never source)`);
    assert.ok(!patterns.includes(`!${required}`), `android/.gitignore must not re-include ${required}`);
  }
});

// ---------------------------------------------------------------------------
// W11-F7 (2026-12-18): the Capacitor WebView shipped without a CSP. A policy
// that names a bare scheme (`https:`) or allows eval is not a policy.
// W12-R4-F3 (2026-12-18): the first version was a required-list, not an
// allowlist: it proved the expected origins were named but accepted any extra
// source, so `https://*` (every HTTPS host) would have passed. The policy is now
// pinned as the exact reviewed token set per directive, plus an independent
// wildcard/scheme scan. Only index.html is read; no build, no network.
// ---------------------------------------------------------------------------

/**
 * The reviewed policy: every directive and every source. A new origin is a
 * security decision, so it fails here until a human adds it deliberately.
 * Order inside a directive is not significant (compared sorted).
 */
const EXPECTED_CSP = Object.freeze({
  'default-src': ["'self'", 'capacitor://localhost'],
  'script-src': [
    "'self'",
    'https://checkout.razorpay.com',
    'https://*.razorpay.com',
    'https://apis.google.com',
    'https://www.google.com',
    'https://recaptcha.google.com',
    'https://www.gstatic.com',
  ],
  'frame-src': [
    "'self'",
    'https://checkout.razorpay.com',
    'https://*.razorpay.com',
    'https://*.firebaseapp.com',
    'https://accounts.google.com',
    'https://www.google.com',
    'https://recaptcha.google.com',
  ],
  'style-src': ["'self'", "'unsafe-inline'"],
  'font-src': ["'self'"],
  // Arbitrary menu CDNs: https: is deliberate here, and nowhere else.
  'img-src': ["'self'", 'data:', 'blob:', 'https:'],
  'connect-src': [
    "'self'",
    'capacitor://localhost',
    'https://*.googleapis.com',
    'https://*.firebaseio.com',
    'wss://*.firebaseio.com',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net',
    'https://asia-south1-burgonomics-7faa8.cloudfunctions.net',
    'https://*.razorpay.com',
    'https://api.razorpay.com',
    'https://lumberjack.razorpay.com',
    // W17-R4-01: reCAPTCHA v3 (web App Check provider) XHR origins. The root
    // firebase.json partner hosting header allows the same two.
    'https://www.google.com',
    'https://*.gstatic.com',
  ],
  'worker-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
});

const sortedTokens = (tokens) => [...tokens].sort();

/**
 * HTML comments are not markup: a meta tag inside one is not a policy.
 *
 * An unterminated `<!--` runs to end of file in a browser, so it is stripped to
 * EOF as well (W14-R4-04). The old `[\s\S]*?-->` form left an unterminated
 * comment visible to the parser, so markup a browser never renders could
 * still validate as the shipped policy.
 */
function stripHtmlComments(html) {
  const stripped = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  assert.ok(!stripped.includes('<!--'), 'an HTML comment survived stripping');
  return stripped;
}

/**
 * The CSP directives of one policy string as a name -> sources map.
 *
 * Shared by the index.html meta parser and the cross-repo hosting-header check
 * (W18-R4-09). Rejects a repeated directive: a browser ignores every occurrence
 * after the first, so a last-wins Map would validate a policy the browser never
 * applies (W13-R4-F5).
 */
function parseCspDirectives(policy) {
  const directives = new Map();
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    assert.ok(
      !directives.has(tokens[0]),
      `the CSP repeats the ${tokens[0]} directive; a browser keeps only the first occurrence`,
    );
    directives.set(tokens[0], tokens.slice(1));
  }
  return directives;
}

/**
 * Attribute maps (lower-cased names) of every visible `<meta …>` start tag.
 *
 * W18-R4-10: the old regex matched the first `http-equiv="Content-Security-Policy"`
 * and then the next `content` attribute anywhere after it, so a second CSP meta
 * was invisible and a content-before-http-equiv tag was misread. This scans
 * every meta tag and each tag's attributes independently, in any order.
 */
function metaTags(html) {
  const tags = [];
  // Quoted attribute values may contain `>`, so the tag ends at the first
  // unquoted `>`.
  for (const tag of stripHtmlComments(html).matchAll(/<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attributes = new Map();
    for (const attribute of tag[1].matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const name = attribute[1].toLowerCase();
      if (!attributes.has(name)) attributes.set(name, attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
    }
    tags.push(attributes);
  }
  return tags;
}

/**
 * The CSP directives of `html` as a name -> sources map.
 *
 * Parses visible markup only (a commented-out meta tag is not a policy), and
 * requires exactly one CSP meta tag: a browser applies every CSP meta it finds,
 * so a second one silently narrows the policy this guard validated.
 */
function parsePartnerCsp(html) {
  const policies = metaTags(html).filter(
    (attributes) => attributes.get('http-equiv')?.trim().toLowerCase() === 'content-security-policy',
  );
  assert.equal(
    policies.length,
    1,
    'index.html must ship exactly one Content-Security-Policy meta tag',
  );
  const content = policies[0].get('content');
  assert.ok(content?.trim(), 'the Content-Security-Policy meta tag must carry a content attribute');
  return parseCspDirectives(content);
}

/**
 * Wildcard host sources the CSP review has approved, by host part. Deliberately
 * separate from EXPECTED_CSP: this scan is the independent check that a
 * wildcard sponsors only a reviewed subdomain, so editing the allowlist must
 * not silently widen it too.
 */
const REVIEWED_WILDCARD_HOSTS = new Set([
  '*.firebaseapp.com',
  '*.firebaseio.com',
  '*.googleapis.com',
  '*.gstatic.com',
  '*.razorpay.com',
]);

/**
 * A host wildcard is acceptable only when it is one leading `*.` label over a
 * dotted domain in REVIEWED_WILDCARD_HOSTS. `*`, `https://*`, `https://*.com`,
 * `*:443` and `https://*:443` sponsor an arbitrary host, which no review can
 * approve.
 *
 * The token is normalised first (optional scheme://, userinfo, :port, path), so
 * a wildcard cannot hide behind those spellings (W13-R4-F6).
 */
function isWildcardHostSource(source) {
  let rest = String(source).trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest);
  if (scheme) rest = rest.slice(scheme[0].length);
  // Bare scheme-source (`https:`, `data:`): there is no host to inspect.
  if (/^[a-z][a-z0-9+.-]*:$/i.test(rest)) return false;
  rest = rest.split('/')[0];
  const userinfo = rest.lastIndexOf('@');
  if (userinfo !== -1) rest = rest.slice(userinfo + 1);
  const host = rest.replace(/:[0-9]+$/, '');
  if (!host.includes('*')) return false;
  if (host === '*') return true;
  if (!host.startsWith('*.')) return true;
  const domain = host.slice(2);
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return true;
  return !REVIEWED_WILDCARD_HOSTS.has(host);
}

/** Validates one parsed policy against the reviewed allowlist. */
function assertPartnerCsp(directives) {
  for (const name of directives.keys()) {
    assert.ok(name in EXPECTED_CSP, `unreviewed CSP directive ${name}: review it and add it to EXPECTED_CSP`);
  }
  for (const [name, expected] of Object.entries(EXPECTED_CSP)) {
    assert.ok(directives.has(name), `the CSP must name ${name}`);
    const actual = directives.get(name);
    assert.equal(new Set(actual).size, actual.length, `${name} repeats a source`);
    assert.deepEqual(
      sortedTokens(actual),
      sortedTokens(expected),
      `${name} sources drifted from the reviewed allowlist`,
    );
  }

  // Independent of EXPECTED_CSP: even if someone edits the allowlist, a bare
  // scheme or host wildcard sponsors every origin of its kind.
  for (const [name, sources] of directives) {
    for (const source of sources) {
      assert.equal(isWildcardHostSource(source), false, `${name} must not sponsor an arbitrary host (${source})`);
      if (['default-src', 'script-src', 'connect-src', 'frame-src'].includes(name)) {
        assert.doesNotMatch(source, /^(https?|wss?):$/, `${name} must not sponsor every ${source} origin`);
      }
    }
  }
  for (const name of ['default-src', 'script-src']) {
    for (const forbidden of ["'unsafe-eval'", "'unsafe-inline'"]) {
      assert.ok(!directives.get(name).includes(forbidden), `${name} must not allow ${forbidden}`);
    }
  }
  // The packaged shell must stay loadable on iOS (capacitor://); Android serves
  // https://localhost, which is the page origin ('self').
  assert.ok(directives.get('default-src').includes("'self'"));
  assert.ok(directives.get('default-src').includes('capacitor://localhost'));
}

test('index.html ships exactly the reviewed CSP for the Capacitor WebView', () => {
  assertPartnerCsp(parsePartnerCsp(read('index.html')));
});

/**
 * W17-R4-01: App Check's web provider is reCAPTCHA v3 (src/config/firebase.ts
 * initAppCheck, only when VITE_RECAPTCHA_SITE_KEY is set). The api.js script
 * and the anchor frame come from https://www.google.com (Google may also serve
 * a frame from https://recaptcha.google.com); the token XHRs go to
 * https://www.google.com and https://*.gstatic.com. initAppCheck swallows a
 * failure, so a policy that names a script/frame origin but not the connect
 * origins loses attestation silently. The two sets therefore move together,
 * and the required connect origins are pinned here independently of
 * EXPECTED_CSP.
 */
const RECAPTCHA_SCRIPT_FRAME_ORIGINS = Object.freeze([
  'https://www.google.com',
  'https://recaptcha.google.com',
]);
const RECAPTCHA_REQUIRED_CONNECT_ORIGINS = Object.freeze([
  'https://www.google.com',
  'https://*.gstatic.com',
]);

/** Problems with the reCAPTCHA origins of a parsed policy (empty = clean). */
function recaptchaConnectProblems(directives) {
  const problems = [];
  const script = directives.get('script-src') ?? [];
  const frame = directives.get('frame-src') ?? [];
  const sponsored = RECAPTCHA_SCRIPT_FRAME_ORIGINS.filter(
    (origin) => script.includes(origin) || frame.includes(origin),
  );
  if (sponsored.length === 0) return problems; // reCAPTCHA is not sponsored: nothing to require.
  const connect = directives.get('connect-src') ?? [];
  for (const origin of RECAPTCHA_REQUIRED_CONNECT_ORIGINS) {
    if (!connect.includes(origin)) {
      problems.push(
        `reCAPTCHA is allowed from ${sponsored.join(', ')} as script/frame, ` +
          `but connect-src lacks ${origin}: App Check would fail silently`,
      );
    }
  }
  return problems;
}

test('the CSP names every reCAPTCHA connect origin the App Check provider needs', () => {
  const shipped = parsePartnerCsp(read('index.html'));
  assert.deepEqual(recaptchaConnectProblems(shipped), []);
  // Positive control: the shipped policy really does sponsor reCAPTCHA, so the
  // check above is not vacuous.
  assert.ok(shipped.get('script-src').includes('https://www.google.com'));
  // The pinned required set may not drift from the reviewed allowlist.
  for (const origin of RECAPTCHA_REQUIRED_CONNECT_ORIGINS) {
    assert.ok(EXPECTED_CSP['connect-src'].includes(origin), `EXPECTED_CSP connect-src must review ${origin}`);
  }

  // Negative fixture: removing one connect origin while the script/frame
  // origin stays must fail.
  for (const origin of RECAPTCHA_REQUIRED_CONNECT_ORIGINS) {
    const without = new Map(shipped).set(
      'connect-src',
      shipped.get('connect-src').filter((source) => source !== origin),
    );
    assert.notDeepEqual(without.get('connect-src'), shipped.get('connect-src'), `the fixture must remove ${origin}`);
    assert.ok(
      recaptchaConnectProblems(without).length > 0,
      `connect-src without ${origin} must fail while reCAPTCHA script/frame is allowed`,
    );
  }

  // The frame host alone also sponsors reCAPTCHA: a policy that swaps the
  // script origin for the recaptcha.google.com frame still needs the connect
  // origins.
  const frameOnly = new Map(shipped)
    .set('script-src', ["'self'"])
    .set('frame-src', ['https://recaptcha.google.com']);
  assert.ok(recaptchaConnectProblems(frameOnly).length === 0, 'frame-only fixture keeps the connect origins');
  const frameOnlyWithout = new Map(frameOnly).set('connect-src', shipped.get('connect-src').filter((source) => source !== 'https://*.gstatic.com'));
  assert.ok(
    recaptchaConnectProblems(frameOnlyWithout).length > 0,
    'the recaptcha.google.com frame alone must also require the gstatic connect origin',
  );

  // A policy that sponsors neither script nor frame has nothing to require.
  const unrelated = new Map(shipped).set('script-src', ["'self'"]).set('frame-src', ["'self'"]);
  assert.deepEqual(recaptchaConnectProblems(unrelated), []);
});


// ---------------------------------------------------------------------------
// W18-R4-09 (2026-12-19), narrowed by W19-R4-01: on the web deployment the
// effective policy is the INTERSECTION of the root firebase.json partner
// hosting header and this app's index.html meta CSP, so an origin the meta
// sponsors but the header omits is blocked. This guard asserts ONLY the
// reCAPTCHA-origin contract: every reCAPTCHA v3 origin the meta sponsors
// (RECAPTCHA_META_ORIGINS) must also appear in the header. initAppCheck
// swallows a reCAPTCHA failure, so that contract breaks silently, which is why
// it is pinned. It is NOT a header ⊇ meta requirement.
//
// Known reviewed divergences (meta sources the header does not name). The
// complete list is KNOWN_META_ONLY_CSP_SOURCES below and is asserted against
// both live policies, so it cannot drift unnoticed:
//   - default-src: capacitor://localhost (native shell origin);
//   - script-src: the Razorpay checkout hosts (apis.google.com is in BOTH
//     policies: Firebase Auth's iframe loader injects its api.js);
//   - frame-src: the Razorpay checkout hosts and accounts.google.com (no
//     Google Identity Services popup code exists). *.firebaseapp.com is in
//     BOTH policies because web getAuth() initialises through that iframe.
//   - img-src: blob: (object URLs currently feed download anchors only);
//   - connect-src: capacitor://localhost (native-only), the two explicit
//     Cloud Functions hosts (the header sponsors https://*.cloudfunctions.net
//     instead) and the Razorpay API hosts;
//   - worker-src: 'self' (the header's default-src 'self' still covers it).
// A full intersection requirement, or widening the root header, is an owner
// decision for the root repository, not something this partner-repo guard can
// require. The header check runs only in the monorepo checkout; a standalone
// partner clone has no ../firebase.json and skips explicitly.
// ---------------------------------------------------------------------------

/**
 * reCAPTCHA v3 origins the partner meta CSP sponsors, by directive. Both the
 * header and the meta must allow each one for the provider to work. This is the
 * cross-repo contract that breaks reCAPTCHA silently; the remaining header/meta
 * divergences are pinned separately in KNOWN_META_ONLY_CSP_SOURCES above.
 */
const RECAPTCHA_META_ORIGINS = Object.freeze({
  'script-src': ['https://www.google.com', 'https://www.gstatic.com', 'https://recaptcha.google.com'],
  'frame-src': ['https://www.google.com', 'https://recaptcha.google.com'],
  'connect-src': ['https://www.google.com', 'https://*.gstatic.com'],
});

/** Problems where a header policy lacks a reCAPTCHA origin the meta sponsors (empty = clean). */
function missingRecaptchaOrigins(header) {
  const problems = [];
  for (const [directive, origins] of Object.entries(RECAPTCHA_META_ORIGINS)) {
    const sources = header.get(directive) ?? [];
    for (const origin of origins) {
      if (!sources.includes(origin)) {
        problems.push(
          `hosting header ${directive} lacks ${origin}; the deployed policy is header ∩ meta, so reCAPTCHA would be blocked`,
        );
      }
    }
  }
  return problems;
}

/** The parsed CSP header of the root firebase.json partner hosting target. */
function rootPartnerHostingCsp() {
  const root = JSON.parse(readFileSync(path.join(APP_ROOT, '..', 'firebase.json'), 'utf8'));
  const hosting = (root.hosting ?? []).find((entry) => entry.target === 'burgonomics-partner');
  assert.ok(hosting, 'root firebase.json must keep the burgonomics-partner hosting target');
  const header = (hosting.headers ?? [])
    .flatMap((rule) => rule.headers ?? [])
    .find((entry) => entry.key === 'Content-Security-Policy');
  assert.ok(header, 'the burgonomics-partner hosting block must set a Content-Security-Policy header');
  return parseCspDirectives(header.value);
}

const ROOT_FIREBASE_JSON = path.join(APP_ROOT, '..', 'firebase.json');

/**
 * The complete meta − header source difference, per directive (sorted, with
 * directives that have no meta-only source omitted). Every entry is reviewed;
 * the comment block above explains each one. The test asserts this equals the
 * live difference so neither policy can change without a matching review.
 */
const KNOWN_META_ONLY_CSP_SOURCES = Object.freeze({
  'default-src': ['capacitor://localhost'],
  'script-src': ['https://*.razorpay.com', 'https://checkout.razorpay.com'],
  'frame-src': [
    'https://*.razorpay.com',
    'https://accounts.google.com',
    'https://checkout.razorpay.com',
  ],
  'img-src': ['blob:'],
  'connect-src': [
    'capacitor://localhost',
    'https://*.razorpay.com',
    'https://api.razorpay.com',
    'https://asia-south1-burgonomics-7faa8.cloudfunctions.net',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net',
    'https://lumberjack.razorpay.com',
  ],
  'worker-src': ["'self'"],
});

/** Sources `meta` names that `header` does not, per directive (sorted). */
function metaOnlyCspSources(meta, header) {
  const difference = {};
  for (const [directive, sources] of meta) {
    const missing = sources.filter((source) => !(header.get(directive) ?? []).includes(source)).sort();
    if (missing.length > 0) difference[directive] = missing;
  }
  return difference;
}

test(
  'the root partner hosting CSP header allows every reCAPTCHA origin the partner meta sponsors',
  {
    skip: existsSync(ROOT_FIREBASE_JSON)
      ? false
      : 'standalone partner clone: ../firebase.json is not present, so there is no deployed header to compare',
  },
  () => {
    const header = rootPartnerHostingCsp();
    assert.deepEqual(missingRecaptchaOrigins(header), []);

    // Non-vacuity: the shipped meta really sponsors these origins, so the
    // header check above cannot pass by comparing empty sets.
    const meta = parsePartnerCsp(read('index.html'));
    for (const [directive, origins] of Object.entries(RECAPTCHA_META_ORIGINS)) {
      for (const origin of origins) {
        assert.ok(
          (meta.get(directive) ?? []).includes(origin),
          `meta ${directive} must sponsor ${origin} for this guard to mean anything`,
        );
      }
    }

    // Negative fixture: dropping any one required origin from the header must fail.
    for (const [directive, origins] of Object.entries(RECAPTCHA_META_ORIGINS)) {
      for (const origin of origins) {
        const without = new Map(header).set(
          directive,
          (header.get(directive) ?? []).filter((source) => source !== origin),
        );
        assert.ok(
          missingRecaptchaOrigins(without).length > 0,
          `dropping ${origin} from the header ${directive} must be detected`,
        );
      }
    }
  },
);

test(
  'the reviewed meta-only CSP difference is exactly the pinned set',
  {
    skip: existsSync(ROOT_FIREBASE_JSON)
      ? false
      : 'standalone partner clone: ../firebase.json is not present, so there is no deployed header to compare',
  },
  () => {
    const meta = parsePartnerCsp(read('index.html'));
    const header = rootPartnerHostingCsp();
    assert.deepEqual(metaOnlyCspSources(meta, header), KNOWN_META_ONLY_CSP_SOURCES);

    // Non-vacuity: the pinned set is not empty, and both directions of a policy
    // change must break the equality instead of hiding in an unchecked gap.
    assert.ok(Object.keys(KNOWN_META_ONLY_CSP_SOURCES).length > 0);
    const widened = new Map(header).set('img-src', [...(header.get('img-src') ?? []), 'blob:']);
    assert.notDeepEqual(metaOnlyCspSources(meta, widened), KNOWN_META_ONLY_CSP_SOURCES);
    const narrowed = new Map(header).set(
      'connect-src',
      (header.get('connect-src') ?? []).filter((source) => source !== 'https://www.google.com'),
    );
    assert.notDeepEqual(metaOnlyCspSources(meta, narrowed), KNOWN_META_ONLY_CSP_SOURCES);
  },
);

test('a CSP that exists only inside an HTML comment is not a policy', () => {
  const html = [
    '<!doctype html><html><head>',
    '  <!-- <meta http-equiv="Content-Security-Policy" content="default-src *"> -->',
    '</head></html>',
  ].join('\n');
  assert.throws(() => parsePartnerCsp(html), 'a commented-out meta tag must not satisfy the guard');
});

test('an unterminated HTML comment hides everything after it, exactly like a browser', () => {
  // No `-->` anywhere: a browser treats the rest of the document as comment.
  // The old stripping regex left the meta visible and validated it.
  const html = [
    '<!doctype html><html><head>',
    '  <!-- this comment never closes',
    '  <meta http-equiv="Content-Security-Policy" content="default-src *">',
    '</head></html>',
  ].join('\n');
  assert.throws(
    () => parsePartnerCsp(html),
    'an unterminated comment must not expose the meta tag it swallows',
  );
  // Positive control: a trailing unterminated comment after the real policy
  // does not disturb the shipped CSP.
  assertPartnerCsp(parsePartnerCsp(`${read('index.html')}\n<!-- trailing comment`));
});

test('a repeated CSP directive is rejected instead of last-wins', () => {
  const shipped = read('index.html');
  const injected = shipped.replace(
    "script-src 'self'",
    "script-src 'self' https://evil.example; script-src 'self'",
  );
  assert.notStrictEqual(injected, shipped, 'the fixture must actually inject a duplicate script-src');
  // The weaker value comes FIRST: a last-wins parser would keep the strong one
  // and pass, while a browser applies the first and ignores the rest.
  assert.throws(() => parsePartnerCsp(injected), 'a duplicate script-src must fail');
});

test('a second CSP meta tag is rejected instead of silently intersecting policies', () => {
  // A browser applies EVERY CSP meta it finds, so a second (stricter) tag can
  // narrow the reviewed policy without changing the one this guard validates.
  const shipped = read('index.html');
  const injected = shipped.replace(
    '</head>',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'" />\n  </head>',
  );
  assert.notStrictEqual(injected, shipped, 'the fixture must actually inject a second CSP meta');
  assert.throws(() => parsePartnerCsp(injected), /exactly one/, 'two CSP meta tags must fail');
});

test('the CSP meta parser reads attributes in any order', () => {
  // content before http-equiv, single-quoted values: still the same policy.
  const parsed = parsePartnerCsp(`<meta content="default-src 'self'; object-src 'none'" http-equiv='Content-Security-Policy'>`);
  assert.deepEqual(
    [...parsed],
    [
      ['default-src', ["'self'"]],
      ['object-src', ["'none'"]],
    ],
  );
  // A non-CSP meta with a content attribute before the CSP tag must not be read as the policy.
  const withNeighbour = [
    '<meta name="description" content="not a policy">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
  ].join('\n');
  assert.deepEqual([...parsePartnerCsp(withNeighbour)], [['default-src', ["'self'"]]]);
});

test('host-wildcard detection separates reviewed subdomain wildcards from arbitrary hosts', () => {
  for (const bad of [
    '*', 'https://*', 'https://*.com', 'wss://*', 'https://*.*',
    '*:443', 'https://*:443', '*.com', 'https://*.com:443',
    'https://user@*:443', 'https://*.googleapis.com.evil.com', '*.',
  ]) {
    assert.equal(isWildcardHostSource(bad), true, `${bad} sponsors an arbitrary host`);
  }
  for (const reviewed of [
    "'self'",
    'capacitor://localhost',
    'https://*.googleapis.com',
    'https://*.googleapis.com:443',
    'https://user@*.razorpay.com',
    'wss://*.firebaseio.com',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net',
    'data:',
    'https:',
  ]) {
    assert.equal(isWildcardHostSource(reviewed), false, `${reviewed} is a reviewed source`);
  }
});

test('the CSP guard rejects wildcard hosts, bare schemes and unreviewed sources', () => {
  const shipped = parsePartnerCsp(read('index.html'));
  const withSources = (name, extra) => new Map(shipped).set(name, [...shipped.get(name), ...extra]);
  for (const [name, source] of [
    ['connect-src', 'https://*'],
    ['connect-src', 'https://*.com'],
    ['connect-src', 'https:'],
    ['script-src', '*'],
    ['default-src', 'wss://*'],
    ['frame-src', 'https://*.*'],
    ['connect-src', '*:443'],
    ['connect-src', 'https://*:443'],
    ['connect-src', '*.com'],
  ]) {
    assert.throws(() => assertPartnerCsp(withSources(name, [source])), `${name} accepted ${source}`);
  }
  assert.throws(
    () => assertPartnerCsp(withSources('connect-src', ['https://unreviewed.example'])),
    'an unreviewed extra connect-src token must fail',
  );
  assert.throws(() => assertPartnerCsp(withSources('script-src', ["'unsafe-eval'"])));
  const missingDirective = new Map(shipped);
  missingDirective.delete('object-src');
  assert.throws(() => assertPartnerCsp(missingDirective), 'a missing directive must fail');
  const unreviewedDirective = new Map(shipped).set('report-uri', ['https://collector.example']);
  assert.throws(() => assertPartnerCsp(unreviewedDirective), 'an unreviewed directive must fail');
  // The shipped policy is the positive control for every rejection above.
  assertPartnerCsp(shipped);
});

// ---------------------------------------------------------------------------
// W10-R4-F1 / W10-R4-F3 (2026-12-18): documented commands are not decoration —
// a Windows dev box follows them literally. PowerShell 5.1 cannot chain with
// &&, and macOS has no bare `python`. The AGENTS.md gate is asserted in
// scripts/validate-release-pipeline.test.cjs; this block covers README and
// MAC_INSTRUCTIONS.txt.
// ---------------------------------------------------------------------------

test('the README gate block is one command per line', () => {
  const readme = read('README.md');
  const section = readme.slice(readme.indexOf('## 6.'), readme.indexOf('## 7.'));
  const blocks = [...section.matchAll(/```bash\r?\n([\s\S]*?)```/g)].map((match) => match[1]);
  assert.ok(blocks.length >= 1, 'README §6 must show the runnable commands');
  for (const block of blocks) {
    assert.doesNotMatch(block, /&&/, 'README must not chain commands with && (PowerShell 5.1 cannot run it)');
    assert.doesNotMatch(block, /\\\r?\n/, 'README must not use shell line continuations');
  }
});

// ---------------------------------------------------------------------------
// W35-R4-P3-2 (2026-12-20): README §7's Android release procedure ran
// `npm run build:mobile`, then a bare `npx cap sync android`. That bypassed the
// Android preflight that `cap:sync:android` runs (`npm run build:mobile &&
// npm run preflight:android && npx cap sync android` in package.json). The
// release section must use the script and never instruct a bare cap sync.
// Only §7 is judged so README §4's prose warning ("never `npx cap sync` on a
// stale dist") is not misread as a release instruction.
// ---------------------------------------------------------------------------

/** Problems with README §7's Android release procedure (empty = clean). */
function readmeAndroidReleaseProblems(readme) {
  const problems = [];
  const start = readme.indexOf('## 7.');
  if (start === -1) return ['README §7 (native mobile release) section is missing'];
  const after = readme.slice(start);
  const nextHeading = after.slice(1).search(/\n##\s+\d+\./);
  const section = nextHeading === -1 ? after : after.slice(0, nextHeading + 1);
  if (!/npm run cap:sync:android\b/.test(section)) {
    problems.push('README §7 must run npm run cap:sync:android (rebuilds the mobile bundle and runs the Android preflight before syncing)');
  }
  if (/\bnpx\s+cap\s+sync\s+android\b/.test(section)) {
    problems.push('README §7 must not instruct a bare npx cap sync android; it bypasses the Android preflight');
  }
  if (/npm run build:mobile\b/.test(section)) {
    problems.push('README §7 must not list a separate npm run build:mobile step; cap:sync:android already rebuilds with the preflight');
  }
  return problems;
}

test('README §7 Android release procedure uses cap:sync:android, never a bare cap sync', () => {
  const readme = read('README.md');
  assert.deepEqual(readmeAndroidReleaseProblems(readme), []);
  // The §4 prose warning is a different section and stays legal.
  assert.match(readme, /never[\s\S]{0,40}`npx cap sync` on a stale dist/i);

  // Non-vacuity: the old build:mobile + npx cap sync android procedure fails.
  const stale = [
    '## 7. 📱 Native Mobile & App Store Release',
    '- **Android Release AAB**: run `npm run build:mobile`, then `npx cap sync android`, then `cd android` and `./gradlew bundleRelease`.',
    '## 8. Next',
  ].join('\n');
  const staleProblems = readmeAndroidReleaseProblems(stale);
  assert.ok(staleProblems.some((p) => /cap:sync:android/.test(p)), staleProblems.join('\n'));
  assert.ok(staleProblems.some((p) => /bare npx cap sync android/.test(p)), staleProblems.join('\n'));
  assert.ok(staleProblems.some((p) => /build:mobile/.test(p)), staleProblems.join('\n'));

  // A correct section passes, and the commands exist in package.json.
  const good = [
    '## 7. 📱 Native Mobile & App Store Release',
    '- **Android Release AAB**: run `npm run cap:sync:android`, then `cd android`, then `./gradlew bundleRelease`.',
  ].join('\n');
  assert.deepEqual(readmeAndroidReleaseProblems(good), []);
  assert.match(JSON.parse(read('package.json')).scripts['cap:sync:android'], /preflight:android/);
});

// ---------------------------------------------------------------------------
// W22-R4-F3 (2026-12-19): the README presented Borzo/Shadowfax as live dispatch
// partners. Borzo has only been proven on its TEST host, and Shadowfax refuses
// traffic until a human sets SHADOWFAX_CONTRACT_VERIFIED=true plus a production
// webhook secret (functions/src/config/env.ts contractVerified). The root repo
// guard W20-R7-F01 pins this for its docs; this is the partner-side copy.
// ---------------------------------------------------------------------------

const DISPATCH_LIVE_CLAIM =
  /\b(?:Borzo|Shadowfax)\b[^\n]{0,100}\blive\b|\blive\b[^\n]{0,100}\b(?:Borzo|Shadowfax)\b/i;

/** Per-provider qualification required when a line presents that courier as live. */
const DISPATCH_LIVE_QUALIFIERS = [
  ['Borzo', /\bBorzo\b[^\n]{0,120}\btest[-\s]?host\b|\btest[-\s]?host\b[^\n]{0,120}\bBorzo\b/i],
  [
    'Shadowfax',
    /\bShadowfax\b[^\n]{0,120}\bSHADOWFAX_CONTRACT_VERIFIED\b|\bSHADOWFAX_CONTRACT_VERIFIED\b[^\n]{0,120}\bShadowfax\b/i,
  ],
];

/** Live-partner claims in `text` that lack the named provider's own qualification. */
function dispatchLiveClaimProblems(name, text) {
  const problems = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!DISPATCH_LIVE_CLAIM.test(line)) return;
    for (const [provider, qualifier] of DISPATCH_LIVE_QUALIFIERS) {
      if (!new RegExp(`\\b${provider}\\b`, 'i').test(line)) continue;
      if (!qualifier.test(line)) {
        problems.push(
          `${name}:${index + 1} presents ${provider} as live without its gate qualification: ${line.trim().slice(0, 160)}`,
        );
      }
    }
  });
  return problems;
}

test('the README qualifies Borzo/Shadowfax instead of calling them live partners', () => {
  const readme = read('README.md');
  assert.deepEqual(dispatchLiveClaimProblems('README.md', readme), []);

  // The qualification must be stated, not silently dropped by deleting the
  // providers from the sentence.
  assert.match(readme, /\bBorzo\b[^\n]*\btest[-\s]?host\b/i, 'README must say Borzo is proven on its test host only');
  assert.match(
    readme,
    /\bShadowfax\b[^\n]*\bSHADOWFAX_CONTRACT_VERIFIED\b/i,
    'README must say Shadowfax is contract-gated',
  );

  // Negative fixture: the previous unqualified wording must fail for BOTH
  // providers, even though the same line also says Porter retired.
  assert.ok(
    dispatchLiveClaimProblems(
      'fixture.md',
      '- Dispatch: multi-provider courier quotes (Borzo/Shadowfax live; Porter retired and opt-in behind PORTER_ENABLED).',
    ).length >= 2,
    'the old "Borzo/Shadowfax live" wording must be rejected',
  );
  assert.deepEqual(
    dispatchLiveClaimProblems(
      'fixture.md',
      '- Dispatch: courier quotes (Borzo proven on its test host only; Shadowfax contract-gated until `SHADOWFAX_CONTRACT_VERIFIED=true`).',
    ),
    [],
  );
});

test('MAC_INSTRUCTIONS runs the Python privacy guard under python3, never bare python', () => {
  const doc = read('MAC_INSTRUCTIONS.txt');
  // macOS ships no `python`; `python3` is the interpreter the lanes use.
  assert.doesNotMatch(doc, /\bpython -m unittest\b/, 'macOS has no bare python; document python3');
  assert.match(doc, /python3 -m unittest test_ios_privacy/);
  assert.match(doc, /from scripts\//i, 'the instructions must say where to run it from');
});

test('MAC_INSTRUCTIONS names the pinned production region instead of a <region> placeholder', () => {
  const doc = read('MAC_INSTRUCTIONS.txt');
  assert.doesNotMatch(doc, /<region>-burgonomics-prod/, 'the production functions region is asia-south1, not a placeholder');
  assert.match(doc, /asia-south1-burgonomics-prod\.cloudfunctions\.net/);
});

// ---------------------------------------------------------------------------
// W12-R4-F2 (2026-12-18): MAC_INSTRUCTIONS still described the retired
// override-only release path ("empty project id plus a functions URL"). The
// guard has no such branch: VITE_FIREBASE_PROJECT_ID must be burgonomics-prod
// AND VITE_API_BASE must be the production host. Instructions are followed
// literally on a borrowed Mac, so the prose is pinned to the code.
// ---------------------------------------------------------------------------

test('MAC_INSTRUCTIONS requires the production project id and API base, not the retired override path', () => {
  const doc = read('MAC_INSTRUCTIONS.txt');
  const start = doc.indexOf('scripts/release-config.ts');
  assert.notStrictEqual(start, -1, 'the release-config guard must stay documented');
  const block = doc.slice(start, doc.indexOf('`cp .env.example .env`', start));
  assert.doesNotMatch(block, /empty project id/i, 'the override-only escape is retired; do not document it');
  assert.match(block, /VITE_FIREBASE_PROJECT_ID/);
  assert.match(block, /burgonomics-prod/);
  assert.match(block, /VITE_API_BASE/);
  assert.match(block, /cloudfunctions\.net/);

  // Prove the doc against the guard: the placeholder branch throws and the API
  // base is checked as a required destination.
  const source = read('scripts/release-config.ts');
  assert.match(source, /if \(isPlaceholderProjectId\(projectId\)\)/);
  assert.match(source, /requireProductionDestination\("VITE_API_BASE", apiBase\)/);
});

// ---------------------------------------------------------------------------
// W12-R4-F4 (2026-12-18): .env.example documented VITE_ADMIN_MAINTENANCE_PIN as
// a live safety PIN, but no code reads it. A documented-but-dead key is worse
// than none: an operator sets it and believes a lock engaged.
// ---------------------------------------------------------------------------

test('.env.example documents no maintenance PIN while no code reads one', () => {
  const self = fileURLToPath(import.meta.url);
  const code = ['src', 'scripts']
    .flatMap((dir) => walk(path.join(APP_ROOT, dir), ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']))
    .filter((file) => file !== self) // this pin names the key on purpose
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  for (const key of ['VITE_ADMIN_MAINTENANCE_PIN']) {
    assert.ok(!code.includes(key), `${key} is now read by code: document it as a live setting`);
    assert.ok(!read('.env.example').includes(key), `${key} is read by no code: do not document it as a live setting`);
  }
});

// ---------------------------------------------------------------------------
// W22-R4-F1/F2 (2026-12-19): the SERVER section of .env.example is this app's
// operator-facing inventory of the Cloud Functions runtime env. It named
// PETPOOJA_ORDERS_BASE / PETPOOJA_MENU_BASE (the backend reads PETPOOJA_ORDER_URL
// / PETPOOJA_MENU_URL: functions/src/config/env.ts) and PORTER_CITY (read by no
// code), and omitted PORTER_ENABLED / PORTER_BASE_URL which the backend does
// read. Every provider key documented there must have a reader in the functions
// source; the cross-repo half skips in a standalone partner clone.
// ---------------------------------------------------------------------------

const SERVER_SECTION_MARKER = /^#\s*---\s*SERVER ONLY/;
const ENV_TOKEN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;

/** Provider env names the SERVER part of .env.example documents (entries and prose). */
function documentedServerEnvKeys(example) {
  const lines = example.split(/\r?\n/);
  const start = lines.findIndex((line) => SERVER_SECTION_MARKER.test(line));
  assert.notStrictEqual(start, -1, '.env.example must keep its "SERVER ONLY" section marker');
  const section = lines.slice(start).join('\n');
  return [...new Set([...section.matchAll(ENV_TOKEN)].map((match) => match[0]))]
    .filter((key) => !key.startsWith('VITE_'))
    .sort();
}

test('partner .env.example SERVER keys name real backend settings', (t) => {
  const example = read('.env.example');
  const documented = documentedServerEnvKeys(example);

  // Concrete regressions: *_BASE is not a backend name, PORTER_CITY is read by
  // no code, and the URL overrides use the names env.ts actually reads.
  assert.ok(!documented.includes('PORTER_CITY'), 'PORTER_CITY is read by no code: remove it');
  assert.deepEqual(documented.filter((key) => key.endsWith('_BASE')), [], 'the backend reads *_URL, never *_BASE');
  assert.ok(documented.includes('PETPOOJA_ORDER_URL') && documented.includes('PETPOOJA_MENU_URL'));
  assert.ok(documented.includes('PORTER_ENABLED'), 'the PORTER_ENABLED opt-in must be documented');

  const functionsSrc = path.join(APP_ROOT, '..', 'functions', 'src');
  if (!existsSync(functionsSrc)) {
    t.skip('functions backend not checked out beside the partner app');
    return;
  }
  const source = walk(functionsSrc, ['.ts'])
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const readKeys = new Set([...source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map((match) => match[1]));
  assert.deepEqual(
    documented.filter((key) => !readKeys.has(key)),
    [],
    'these SERVER keys are documented in partner .env.example but read by no functions code',
  );
});

// ---------------------------------------------------------------------------
// W12-R4-F5 (2026-12-18): VITE_FCM_ENABLED / VITE_PUSH_ENABLED were documented
// as push switches, but no src file reads them. The demo/simulator fixtures
// still write them, so keep them there; the docs must stop implying they gate
// push, and NATIVE-RELEASE must say push is not tested.
// ---------------------------------------------------------------------------

test('push flags are documented as legacy/no-code, never as working switches', () => {
  const src = walk(path.join(APP_ROOT, 'src'), ['.ts', '.tsx', '.js', '.jsx'])
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  for (const key of ['VITE_FCM_ENABLED', 'VITE_PUSH_ENABLED']) {
    assert.ok(!src.includes(key), `${key} is now read by src: the legacy relabel is stale`);
  }
  assert.match(
    read('.env.example'),
    /LEGACY \/ NO CODE[\s\S]*VITE_FCM_ENABLED/,
    '.env.example must label the push flags as legacy/no-code',
  );
  const doc = read('NATIVE-RELEASE.md');
  const section = doc.slice(doc.indexOf('## Staging-demo lanes')).split(/\r?\n## /)[0];
  assert.doesNotMatch(section, /Push\/FCM are forced off/i, 'the flags gate nothing; do not claim they force push off');
  assert.match(section, /push[^\n]*not tested/i, 'the doc must say push is not tested');
  assert.match(section, /no source reads|read by no/i, 'the doc must say the flags have no consumer');
});

// ---------------------------------------------------------------------------
// W13-R4-F2 (2026-12-19): the demo workflows and their tests still claimed the
// legacy VITE_PUSH_ENABLED / VITE_FCM_ENABLED flags turn push off. No src file
// reads them (env.ts hardcodes push.enabled true), so the fixture writing them
// false gates nothing. The honest claim is "push not tested".
// ---------------------------------------------------------------------------

test('no workflow claims the legacy push flags disable push', () => {
  const banned = [
    /\bforces?\s+(?:the\s+)?push(?:\s*\/\s*FCM)?\s+off\b/i,
    /\bpush(?:\s*\/\s*FCM)?\s+(?:is\s+|are\s+)?(?:forced\s+off|disabled)\b/i,
    /\bpush-disabled\b/i,
  ];
  // Comment leaders are dropped and lines joined, so a claim split across
  // commented lines ("forces" / "# push/FCM off") is still one sentence.
  const normalize = (text) =>
    text
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.replace(/^\s*#\s?/, ''))
      .join(' ');

  // Non-vacuity: the guard fires on the old phrasings and not on the honest one.
  for (const old of [
    '# forces push/FCM off',
    '# push disabled',
    '# push/FCM forced off',
    '- name: Prepare staging-demo (push-disabled) configuration',
  ]) {
    assert.ok(banned.some((pattern) => pattern.test(normalize(old))), `the guard must reject "${old}"`);
  }
  assert.ok(
    !banned.some((pattern) => pattern.test(normalize('# push not tested; legacy push flags written false'))),
    'the honest push-not-tested wording must pass',
  );

  const workflowDir = path.join(APP_ROOT, '.github', 'workflows');
  const files = readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length > 0, 'no workflow files found');
  for (const name of files) {
    const text = normalize(readFileSync(path.join(workflowDir, name), 'utf8'));
    for (const pattern of banned) {
      assert.doesNotMatch(
        text,
        pattern,
        `${name} claims a legacy push flag disables push; no source reads it and push is not tested there`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// W13-R4-F1 (2026-12-19): NATIVE-RELEASE.md called incoming app links a dead
// end ("nothing in the app consumes an incoming URL"), but appLinkRouter.tsx
// registers App.addListener('appUrlOpen'), drains App.getLaunchUrl() from
// nativeBootstrap.ts, and <DeepLinkRouter /> navigates in App.tsx. The prose is
// pinned to the code so the residual cannot go stale again.
// ---------------------------------------------------------------------------

test('NATIVE-RELEASE documents verified app-link routing instead of a dead URL', () => {
  const doc = read('NATIVE-RELEASE.md');
  assert.doesNotMatch(
    doc,
    /nothing in the app consumes an incoming URL/i,
    'the app does consume incoming links (appLinkRouter.tsx); do not restore the stale residual',
  );
  const start = doc.indexOf('Incoming verified links are consumed');
  assert.notStrictEqual(start, -1, 'the app-link residual must state that incoming links are consumed');
  const end = doc.indexOf('\n\n', start);
  const block = doc.slice(start, end === -1 ? undefined : end);
  for (const fact of [
    /appLinkRouter\.tsx/,
    /getLaunchUrl/,
    /appUrlOpen/,
    /nativeBootstrap\.ts/,
    /App\.tsx/,
    /deepLinkRouter\.ts/,
    /\/orders\//,
    /\/tickets\//,
  ]) {
    assert.match(block, fact, `the app-link residual must document ${fact}`);
  }
  for (const host of ['burgonomics.com', 'partner.burgonomics.com', 'burgonomics.netlify.app']) {
    assert.ok(block.includes(host), `the app-link residual must name the claimed host ${host}`);
  }

  // Prove the prose against the code: cold launch, warm links, the mount and
  // the host set the doc describes.
  const router = read('src/shared/platform/appLinkRouter.tsx');
  assert.match(router, /addListener\('appUrlOpen'/);
  assert.match(router, /getLaunchUrl/);
  assert.match(router, /APP_LINK_SECTIONS = \['orders', 'tickets'\]/);
  for (const host of ['burgonomics.com', 'partner.burgonomics.com']) {
    assert.ok(router.includes(`'${host}'`), `${host} must stay a claimed host in appLinkRouter.tsx`);
  }
  // Netlify is retired (ledger P-85): appLinkRouter must never trust it again.
  assert.ok(!router.includes(`'burgonomics.netlify.app'`), 'retired Netlify must not be an app-link host');
  assert.match(read('src/shared/platform/nativeBootstrap.ts'), /initAppLinkRouting/);
  assert.match(read('src/App.tsx'), /<DeepLinkRouter \/>/);
});
