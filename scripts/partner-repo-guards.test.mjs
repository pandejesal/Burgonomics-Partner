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

/** Top-level tests/*.test.ts(x) suites on disk when the pin was written. */
const TESTS_DIR_SUITE_COUNT = 289;

/** Suites under tests/ that Vitest runs without tsc compiling them. */
const UNTYPED_SUITE_COUNT = 280;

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
  const suites = readdirSync(path.join(APP_ROOT, 'tests'))
    .filter((entry) => /\.test\.tsx?$/.test(entry))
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
    assert.ok(suites.includes(path.basename(relative)), `${relative} disappeared from tests/`);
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
    'https://www.gstatic.com',
  ],
  'frame-src': [
    "'self'",
    'https://checkout.razorpay.com',
    'https://*.razorpay.com',
    'https://*.firebaseapp.com',
    'https://accounts.google.com',
    'https://www.google.com',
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
  ],
  'worker-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
});

const sortedTokens = (tokens) => [...tokens].sort();

/** The CSP directives of `html` as a name -> sources map. */
function parsePartnerCsp(html) {
  const match = html.match(/http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/);
  assert.ok(match, 'index.html must ship a Content-Security-Policy meta tag');
  const directives = new Map();
  for (const part of match[1].split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 0) directives.set(tokens[0], tokens.slice(1));
  }
  return directives;
}

/**
 * A host wildcard is reviewed only when it names a real subdomain of a real
 * domain (`https://*.googleapis.com`). `*`, `https://*` and `https://*.com`
 * sponsor an arbitrary host, which no review can approve.
 */
function isWildcardHostSource(source) {
  if (source === '*') return true;
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/]*)/i.exec(source);
  if (!match) return false;
  const host = match[1];
  if (host === '*') return true;
  if (!host.startsWith('*.')) return false;
  const domain = host.slice(2);
  return !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.');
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

test('host-wildcard detection separates reviewed subdomain wildcards from arbitrary hosts', () => {
  for (const bad of ['*', 'https://*', 'https://*.com', 'wss://*', 'https://*.*']) {
    assert.equal(isWildcardHostSource(bad), true, `${bad} sponsors an arbitrary host`);
  }
  for (const reviewed of [
    "'self'",
    'capacitor://localhost',
    'https://*.googleapis.com',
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
