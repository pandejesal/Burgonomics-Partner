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
// that names a bare scheme (`https:`) or allows eval is not a policy, so this
// guard parses the meta tag and pins both the required origins and the
// forbidden sources.
// ---------------------------------------------------------------------------

/** The CSP directives of index.html as a name -> sources map. */
function readPartnerCsp() {
  const html = read('index.html');
  const match = html.match(/http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/);
  assert.ok(match, 'index.html must ship a Content-Security-Policy meta tag');
  const directives = new Map();
  for (const part of match[1].split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 0) directives.set(tokens[0], tokens.slice(1));
  }
  return directives;
}

test('index.html ships an explicit CSP for the Capacitor WebView', () => {
  const directives = readPartnerCsp();
  for (const required of ['default-src', 'script-src', 'connect-src', 'frame-src', 'object-src', 'base-uri']) {
    assert.ok(directives.has(required), `the CSP must name ${required}`);
  }
  assert.deepEqual(directives.get('object-src'), ["'none'"]);
  assert.deepEqual(directives.get('base-uri'), ["'self'"]);
  // The packaged shell must stay loadable on iOS (capacitor://) and Android
  // (https://localhost is the page origin, i.e. 'self').
  assert.ok(directives.get('default-src').includes("'self'"));
  assert.ok(directives.get('default-src').includes('capacitor://localhost'));

  // A bare scheme source sponsors every origin of that scheme.
  for (const name of ['default-src', 'script-src', 'connect-src', 'frame-src']) {
    for (const source of directives.get(name)) {
      assert.doesNotMatch(source, /^(https?|wss?):$/, `${name} must not sponsor every ${source} origin`);
      assert.notEqual(source, '*', `${name} must not sponsor every origin`);
    }
  }
  for (const forbidden of ["'unsafe-eval'", "'unsafe-inline'"]) {
    assert.ok(!directives.get('script-src').includes(forbidden), `script-src must not allow ${forbidden}`);
  }

  // The destinations the app actually calls.
  const connect = directives.get('connect-src').join(' ');
  for (const origin of [
    'https://*.googleapis.com',
    'https://*.firebaseio.com',
    'wss://*.firebaseio.com',
    'https://asia-south1-burgonomics-prod.cloudfunctions.net',
    'https://asia-south1-burgonomics-7faa8.cloudfunctions.net',
    'https://api.razorpay.com',
    'https://lumberjack.razorpay.com',
  ]) {
    assert.ok(connect.includes(origin), `connect-src must name ${origin}`);
  }
  const script = directives.get('script-src').join(' ');
  for (const origin of ['https://checkout.razorpay.com', 'https://apis.google.com', 'https://www.gstatic.com']) {
    assert.ok(script.includes(origin), `script-src must name ${origin}`);
  }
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
