// check-boot-budget.test.mjs — fixtures and end-to-end proof for the boot guard.
//
// Charter: no build, no network, no repository mutation. The unit tests use an
// in-memory manifest shaped like Vite's output plus in-memory chunk sources; the
// CLI tests write a tiny synthetic dist into the OS temp directory. The one test
// that reads the real `dist/` skips when it has not been built (CI runs this
// suite before build).
//
// Run:  node --test scripts/check-boot-budget.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BOOT_GZIP_BUDGET_BYTES,
  BootBudgetError,
  CHUNK_GROWTH_TOLERANCE_BYTES,
  MIN_CHUNK_GROWTH_TOLERANCE_BYTES,
  UNDECLARED_CHUNK_ALLOWANCE_BYTES,
  buildBaseline,
  collectBootClosure,
  effectiveToleranceFor,
  evaluateBudget,
  evaluateChunkCeilings,
  loadBaseline,
  mapFilesToStableNames,
  normalizeReference,
  parseBaseline,
  parseBootReferences,
  parseManifest,
  readAttribute,
  resolveEntryRecord,
  run,
  stableChunkName,
  summarizeBootClosure,
} from './check-boot-budget.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-boot-budget.mjs');
const REPO_ROOT = join(dirname(SCRIPT), '..');

// A miniature of the real dist/index.html: entry script + modulepreload links,
// plus decoys (stylesheet, icon, inline script) that must not be measured.
const FIXTURE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <script type="module" crossorigin src="/assets/index-AAA.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-react-BBB.js?v=1" />
    <link rel="modulepreload" crossorigin href="/assets/runtime-GGG.js" />
    <link rel="stylesheet" crossorigin href="/assets/index-ZZZ.css" />
  </head>
  <body>
    <div id="root"></div>
    <script>window.__INLINE__ = true;</script>
  </body>
</html>`;

// Mirrors the shape that matters: the entry module awaits App and firebase
// through dynamicImports, App's own dynamic imports are lazy routes, and one
// chunk (app-check) is dynamic from a module below the entry.
const FIXTURE_MANIFEST = {
  'index.html': {
    file: 'assets/index-AAA.js',
    src: 'index.html',
    isEntry: true,
    imports: ['_vendor-react-BBB.js', '_runtime-GGG.js'],
    dynamicImports: [
      'src/App.tsx',
      '_firebase-HHH.js',
      'node_modules/sonner/dist/index.mjs',
      'assets/index-ZZZ.css',
    ],
    css: ['assets/index-ZZZ.css'],
  },
  '_vendor-react-BBB.js': {
    file: 'assets/vendor-react-BBB.js',
    imports: ['_runtime-GGG.js', 'index.html'],
  },
  '_runtime-GGG.js': { file: 'assets/runtime-GGG.js', imports: [] },
  'src/App.tsx': {
    file: 'assets/App-CCC.js',
    imports: ['_runtime-GGG.js', 'node_modules/sonner/dist/index.mjs'],
    // The route/page splits: React.lazy, reached only when a route renders.
    dynamicImports: ['src/pages/AnalyticsPage.tsx'],
  },
  'src/pages/AnalyticsPage.tsx': {
    file: 'assets/AnalyticsPage-DDD.js',
    imports: ['_chart-EEE.js'],
  },
  '_chart-EEE.js': { file: 'assets/chart-EEE.js', imports: [] },
  '_firebase-HHH.js': {
    file: 'assets/firebase-HHH.js',
    imports: ['_vendor-firebase-III.js'],
    // App Check stays a nested dynamic import: post-render by design.
    dynamicImports: ['src/config/appCheck.ts'],
  },
  'src/config/appCheck.ts': { file: 'assets/appCheck-JJJ.js', imports: [] },
  '_vendor-firebase-III.js': { file: 'assets/vendor-firebase-III.js', imports: [] },
  'node_modules/sonner/dist/index.mjs': { file: 'assets/sonner-KKK.js', imports: [] },
  'assets/index-ZZZ.css': { file: 'assets/index-ZZZ.css' },
};

const FIXTURE_SOURCES = new Map(
  [
    'assets/index-AAA.js',
    'assets/vendor-react-BBB.js',
    'assets/runtime-GGG.js',
    'assets/App-CCC.js',
    'assets/firebase-HHH.js',
    'assets/vendor-firebase-III.js',
    'assets/sonner-KKK.js',
    // Present on disk but never boot-eligible:
    'assets/AnalyticsPage-DDD.js',
    'assets/chart-EEE.js',
    'assets/appCheck-JJJ.js',
    'assets/index-ZZZ.css',
  ].map((path) => [path, `// ${path}\nexport const x = 1;\n`])
);

const BOOT_FILES = [
  'assets/index-AAA.js',
  'assets/vendor-react-BBB.js',
  'assets/runtime-GGG.js',
  'assets/App-CCC.js',
  'assets/firebase-HHH.js',
  'assets/sonner-KKK.js',
  'assets/vendor-firebase-III.js',
];

const readFixture = (path) => {
  const source = FIXTURE_SOURCES.get(path);
  if (source === undefined) throw new BootBudgetError(`missing fixture chunk ${path}`);
  return source;
};

const cloneManifest = () => JSON.parse(JSON.stringify(FIXTURE_MANIFEST));

// ---------------------------------------------------------------------------
// HTML parsing
// ---------------------------------------------------------------------------

test('readAttribute: quoted values only, case-insensitive names', () => {
  assert.equal(readAttribute('<script SRC="/a.js">', 'src'), '/a.js');
  assert.equal(readAttribute("<link rel='modulepreload'>", 'rel'), 'modulepreload');
  assert.equal(readAttribute('<script src=/a.js>', 'src'), null, 'unquoted values must not be guessed');
  assert.equal(readAttribute('<script>', 'src'), null);
});

test('parseBootReferences: entry module + modulepreloads, decoys ignored', () => {
  const { entry, preloads } = parseBootReferences(FIXTURE_HTML);
  assert.deepEqual(entry, ['assets/index-AAA.js']);
  assert.deepEqual(preloads, ['assets/vendor-react-BBB.js', 'assets/runtime-GGG.js']);
  assert.ok(!preloads.includes('assets/index-ZZZ.css'), 'stylesheets are not boot JS');
  assert.ok(!entry.includes('favicon.svg'));
});

test('parseBootReferences: no module entry is an error, not an empty boot', () => {
  assert.throws(
    () => parseBootReferences('<html><body><script src="/legacy.js"></script></body></html>'),
    (error) => error instanceof BootBudgetError && /no <script type="module"/.test(error.message)
  );
});

test('normalizeReference: strips origin-less prefix, query and hash; rejects remote', () => {
  assert.equal(normalizeReference('/assets/index-abc.js?v=1#top'), 'assets/index-abc.js');
  assert.equal(normalizeReference('./assets/x.js'), 'assets/x.js');
  assert.equal(normalizeReference('https://cdn.example.com/x.js'), null);
  assert.equal(normalizeReference('//cdn.example.com/x.js'), null);
  assert.equal(normalizeReference('data:text/javascript,1'), null);
  assert.equal(normalizeReference(null), null);
});

// ---------------------------------------------------------------------------
// Manifest parsing
// ---------------------------------------------------------------------------

test('parseManifest: rejects non-objects and manifests with no entry record', () => {
  assert.throws(() => parseManifest(null), BootBudgetError);
  assert.throws(() => parseManifest([]), BootBudgetError);
  assert.throws(
    () => parseManifest({ 'src/a.ts': { file: 'assets/a.js' } }),
    /no isEntry record/
  );
  assert.equal(parseManifest(FIXTURE_MANIFEST), FIXTURE_MANIFEST);
});

test('resolveEntryRecord: matches on file, not on key spelling', () => {
  const { key, record } = resolveEntryRecord(FIXTURE_MANIFEST, 'assets/index-AAA.js');
  assert.equal(key, 'index.html');
  assert.equal(record.isEntry, true);
  assert.throws(
    () => resolveEntryRecord(FIXTURE_MANIFEST, 'assets/nope.js'),
    /manifest has no entry record/
  );
});

// ---------------------------------------------------------------------------
// The boot closure — this is the point of the guard
// ---------------------------------------------------------------------------

test('BOOT: an awaited dynamic import in the entry module IS in the closure', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.ok(closure.includes('assets/App-CCC.js'), 'App is awaited before render — it is boot');
  assert.ok(
    closure.includes('assets/firebase-HHH.js'),
    'config/firebase is awaited before render — it is boot'
  );
});

test('BOOT: the static graph beneath an awaited dynamic import is followed', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.ok(closure.includes('assets/vendor-firebase-III.js'), 'firebase pulls its vendor chunk');
  assert.ok(closure.includes('assets/runtime-GGG.js'), 'shared runtime is static for everyone');
});

test('LAZY: App\'s own dynamic route chunks are NOT boot', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.ok(!closure.includes('assets/AnalyticsPage-DDD.js'), 'React.lazy route is not pre-paint');
  assert.ok(!closure.includes('assets/chart-EEE.js'), 'a route-only chart chunk is not pre-paint');
});

test('LAZY: a dynamic import below the entry (app-check) is NOT boot', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.ok(!closure.includes('assets/appCheck-JJJ.js'), 'app-check runs after render');
});

test('closure: an entry dynamic import that is also statically imported counts once', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.equal(
    closure.filter((file) => file === 'assets/sonner-KKK.js').length,
    1,
    'sonner is both an entry dynamic import and a static import of App — one chunk'
  );
});

test('closure: exact set, discovery order, CSS never counted as boot JS', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.deepEqual(closure, BOOT_FILES);
  assert.ok(!closure.some((file) => file.endsWith('.css')), 'a manifest CSS record is not boot JS');
});

test('closure: cycles between chunks terminate', () => {
  // vendor-react imports runtime, and imports the entry itself — as Vite emits.
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  assert.equal(new Set(closure).size, closure.length);
});

test('closure: unresolved manifest edges and missing entry files fail closed', () => {
  const dangling = cloneManifest();
  dangling['_vendor-react-BBB.js'].imports.push('_does-not-exist.js');
  assert.throws(
    () => collectBootClosure(dangling, ['assets/index-AAA.js']),
    /manifest references "_does-not-exist\.js"/
  );

  assert.throws(
    () => collectBootClosure(FIXTURE_MANIFEST, ['assets/not-an-entry.js']),
    /manifest has no entry record/
  );
  assert.throws(() => collectBootClosure(FIXTURE_MANIFEST, []), BootBudgetError);
});

// ---------------------------------------------------------------------------
// Summary and budget verdict
// ---------------------------------------------------------------------------

test('summarizeBootClosure: raw and gzip totals over every boot chunk, largest first', () => {
  const closure = collectBootClosure(FIXTURE_MANIFEST, ['assets/index-AAA.js']);
  const summary = summarizeBootClosure(closure, readFixture);
  assert.equal(summary.chunkCount, BOOT_FILES.length);
  assert.ok(summary.gzipBytes > 0, 'every chunk must be measured');
  assert.equal(
    summary.rawBytes,
    BOOT_FILES.reduce((total, path) => total + Buffer.byteLength(readFixture(path)), 0)
  );
  const gzips = summary.chunks.map((chunk) => chunk.gzipBytes);
  assert.deepEqual(gzips, [...gzips].sort((left, right) => right - left));
});

test('summarizeBootClosure: a chunk the closure names but disk lacks is an error', () => {
  assert.throws(
    () => summarizeBootClosure(['assets/ghost.js'], readFixture),
    /missing fixture chunk assets\/ghost\.js/
  );
});

test('evaluateBudget: exact budget passes, one byte over fails, headroom is reported', () => {
  const summary = { gzipBytes: 100 };
  assert.deepEqual(evaluateBudget(summary, 100), { ok: true, overBy: 0, headroomBytes: 0 });
  assert.deepEqual(evaluateBudget(summary, 90), { ok: false, overBy: 10, headroomBytes: 0 });
  assert.deepEqual(evaluateBudget(summary, 120), { ok: true, overBy: 0, headroomBytes: 20 });
});

// ---------------------------------------------------------------------------
// CLI: the guard must actually fail a lowered budget
// ---------------------------------------------------------------------------

/** Writes the synthetic dist (html + manifest + chunks) into a temp directory. */
function writeFixtureDist() {
  const distDir = mkdtempSync(join(tmpdir(), 'boot-budget-'));
  writeFileSync(join(distDir, 'index.html'), FIXTURE_HTML);
  mkdirSync(join(distDir, 'assets'));
  mkdirSync(join(distDir, '.vite'));
  writeFileSync(join(distDir, '.vite', 'manifest.json'), JSON.stringify(FIXTURE_MANIFEST));
  for (const [path, source] of FIXTURE_SOURCES) writeFileSync(join(distDir, path), source);
  return distDir;
}

function runCli(args, env = process.env) {
  // `env` replaces the child's environment wholesale: callers that need a
  // scrubbed variable must spread process.env themselves and delete it.
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env,
  });
}

test('CLI: passes with headroom and reports the measured boot closure', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  const result = runCli([`--dist=${distDir}`, '--budget=100000']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`boot closure: ${BOOT_FILES.length} chunks`));
  assert.match(result.stdout, /PASS/);
  assert.match(result.stdout, /assets\/App-CCC\.js/);
  assert.match(result.stdout, /assets\/vendor-firebase-III\.js/);
  assert.ok(!result.stdout.includes('AnalyticsPage'), 'lazy route must not be measured');
});

test('CLI: a lowered budget fails non-zero and names the overshoot', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  const result = runCli([`--dist=${distDir}`, '--budget=1']);
  assert.equal(result.status, 1, 'an over-budget build must fail the process');
  assert.match(result.stderr, /FAIL: boot closure is .* over budget/);
});

test('CLI: the in-file budget is the constant, so no flag is needed in CI', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  const result = runCli([`--dist=${distDir}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(`budget: ${BOOT_GZIP_BUDGET_BYTES.toLocaleString('en-US')} B gzip`)
  );
});

test('CLI: missing manifest, chunk or dist is an error exit, never a pass', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  const noManifest = writeFixtureDist();
  t.after(() => rmSync(noManifest, { recursive: true, force: true }));
  rmSync(join(noManifest, '.vite', 'manifest.json'));

  const manifestResult = runCli([`--dist=${noManifest}`]);
  assert.equal(manifestResult.status, 2);
  assert.match(manifestResult.stderr, /is missing or unreadable/);

  rmSync(join(distDir, 'assets/vendor-react-BBB.js'));
  const chunkResult = runCli([`--dist=${distDir}`]);
  assert.equal(chunkResult.status, 2);
  assert.match(chunkResult.stderr, /referenced by the manifest but missing on disk/);

  const missingDist = runCli([`--dist=${join(distDir, 'nope')}`]);
  assert.equal(missingDist.status, 2);
  assert.match(missingDist.stderr, /run `npm run build` first/);
});

test('CLI: growth in an awaited chunk (App, then firebase vendor) turns the budget red', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  // The threat this guard exists for: a chunk already on the boot path gets
  // bigger. Take today's measurement as the budget, grow each of the two
  // chunks this lane was opened for, and prove the same build now fails.
  const baseline = runCli([`--dist=${distDir}`, '--budget=1']);
  const matched = /([\d,]+) B gzip/.exec(baseline.stdout);
  assert.ok(matched, `could not read the baseline measurement:\n${baseline.stdout}`);
  const baselineGzip = Number(matched[1].replaceAll(',', ''));

  // Incompressible padding, so the growth survives gzip the way real code does.
  const padding = randomBytes(120_000).toString('base64');
  for (const [chunk, label] of [
    ['assets/App-CCC.js', 'App'],
    ['assets/vendor-firebase-III.js', 'firebase vendor'],
  ]) {
    const path = join(distDir, chunk);
    writeFileSync(path, `${readFixture(chunk)}\n// ${padding}\n`);
    const result = runCli([`--dist=${distDir}`, `--budget=${baselineGzip}`]);
    assert.equal(result.status, 1, `${label} growth must fail the budget it passed a moment ago`);
    assert.match(result.stderr, /FAIL: boot closure is .* over budget/);
    // Restore, so each case measures its own growth rather than the previous one.
    writeFileSync(path, readFixture(chunk));
  }
});

test('CLI: rejects unknown flags and non-numeric budgets', () => {
  assert.throws(() => run(['--nope']), BootBudgetError);
  assert.throws(() => run(['--budget=abc']), BootBudgetError);
  assert.throws(() => run(['--budget=0']), BootBudgetError);
});

// ---------------------------------------------------------------------------
// Per-chunk ceilings
// ---------------------------------------------------------------------------

test('stableChunkName: real module paths pass through (normalized), synthetic keys use the hash-stripped filename', () => {
  assert.equal(stableChunkName('src/App.tsx', 'assets/App-CKBpZ7CK.js'), 'src/App.tsx');
  assert.equal(stableChunkName('index.html', 'assets/index-CeYf-kM0.js'), 'index.html');
  assert.equal(
    stableChunkName('node_modules/sonner/dist/index.mjs', 'assets/dist-CzWbmV1R.js'),
    'node_modules/sonner/dist/index.mjs'
  );
  // Checkout-dir prefixes leak into some manifest keys and must not be identity:
  assert.equal(
    stableChunkName(
      '../../burgonomics-partner/node_modules/@capacitor/app/dist/esm/index.js',
      'assets/esm-CZcl8AHc.js'
    ),
    'node_modules/@capacitor/app/dist/esm/index.js'
  );
  assert.equal(
    stableChunkName('_vendor-motion-DQAI4f2J.js', 'assets/vendor-motion-DQAI4f2J.js'),
    'vendor-motion.js'
  );
  assert.equal(
    stableChunkName('_vendor-react-CuAnhsFw.js', 'assets/vendor-react-CuAnhsFw.js'),
    'vendor-react.js'
  );
  assert.equal(stableChunkName('_firebase-1CuOrZEJ.js', 'assets/firebase-1CuOrZEJ.js'), 'firebase.js');
  // A dash inside the 8-char hash must not eat a real name segment:
  assert.equal(stableChunkName('_index-CeYf-kM0.js', 'assets/index-CeYf-kM0.js'), 'index.js');
});

test('mapFilesToStableNames: two files collapsing to one name fail closed', () => {
  const manifest = {
    '_x-AAAAAAAA.js': { file: 'assets/x-AAAAAAAA.js' },
    '_x-BBBBBBBB.js': { file: 'assets/x-BBBBBBBB.js' },
  };
  assert.throws(
    () => mapFilesToStableNames(manifest, ['assets/x-AAAAAAAA.js', 'assets/x-BBBBBBBB.js']),
    /cannot tell them apart/
  );
});

test('parseBaseline: rejects non-objects, missing sections, and negative ceilings', () => {
  assert.throws(() => parseBaseline(null), BootBudgetError);
  assert.throws(
    () => parseBaseline({ chunks: {}, defaultAllowanceBytes: 10240 }),
    /growthToleranceBytes/
  );
  assert.throws(
    () =>
      parseBaseline({ chunks: { 'a.js': -1 }, defaultAllowanceBytes: 10240, growthToleranceBytes: 8192 }),
    /non-negative/
  );
});

test('parseBaseline: policy keys that drift from the code constants fail closed', () => {
  // Editing one JSON number must never silently loosen the gate while the
  // report still prints the code constants.
  assert.throws(
    () => parseBaseline({ chunks: {}, defaultAllowanceBytes: 10240, growthToleranceBytes: 40960 }),
    (error) => error instanceof BootBudgetError && /policy lives in code/.test(error.message)
  );
  assert.throws(
    () => parseBaseline({ chunks: {}, defaultAllowanceBytes: 99999, growthToleranceBytes: 8192 }),
    (error) => error instanceof BootBudgetError && /policy lives in code/.test(error.message)
  );
  assert.deepEqual(
    parseBaseline({ chunks: { 'a.js': 1 }, defaultAllowanceBytes: 10240, growthToleranceBytes: 8192 }),
    { chunks: { 'a.js': 1 }, defaultAllowanceBytes: 10240, growthToleranceBytes: 8192 }
  );
  // The committed baseline satisfies its own guard.
  assert.doesNotThrow(() => loadBaseline(join(REPO_ROOT, 'scripts', 'boot-budget-baseline.json')));
  assert.equal(UNDECLARED_CHUNK_ALLOWANCE_BYTES, 10_240);
});

test('buildBaseline: sorts chunk names for stable diffs and pins the guard allowances', () => {
  const built = buildBaseline([
    { name: 'b.js', gzipBytes: 2 },
    { name: 'a.js', gzipBytes: 1 },
  ]);
  assert.deepEqual(Object.keys(built.chunks), ['a.js', 'b.js']);
  assert.equal(built.defaultAllowanceBytes, 10240);
  assert.equal(built.growthToleranceBytes, 8192);
  assert.equal(typeof built._note, 'string');
  assert.ok(built._note.includes('PR'), 'the governance rule must travel with the file');
});

test('effectiveToleranceFor: floor for tiny chunks, 10% in the middle, cap for giants', () => {
  // 198 B (the smallest real chunk) gets the 1,024 B floor, not 8,192 B.
  assert.equal(effectiveToleranceFor(198), MIN_CHUNK_GROWTH_TOLERANCE_BYTES);
  assert.equal(effectiveToleranceFor(0), MIN_CHUNK_GROWTH_TOLERANCE_BYTES);
  assert.equal(effectiveToleranceFor(10_240), 1024);
  // Middleweights scale: 10% of 42,354 B, rounded up.
  assert.equal(effectiveToleranceFor(42_354), 4236);
  // Giants are capped: 10% of 194,461 B would be 19,447 B, the gate holds 8,192 B.
  assert.equal(effectiveToleranceFor(194_461), CHUNK_GROWTH_TOLERANCE_BYTES);
  assert.equal(effectiveToleranceFor(1_000_000), CHUNK_GROWTH_TOLERANCE_BYTES);
});

test('evaluateChunkCeilings: exact tolerance passes, one byte more fails', () => {
  // A 100,000 B baseline has 10% headroom (10,000 B), so the 8,192 B absolute
  // cap binds here: the boundary below is the cap, not the percentage.
  const baseline = { chunks: { 'a.js': 100_000 }, defaultAllowanceBytes: 10240, growthToleranceBytes: 8192 };
  assert.equal(evaluateChunkCeilings([{ name: 'a.js', gzipBytes: 100_000 + 8192 }], baseline).ok, true);
  const over = evaluateChunkCeilings([{ name: 'a.js', gzipBytes: 100_000 + 8193 }], baseline);
  assert.equal(over.ok, false);
  assert.equal(over.rows[0].status, 'over');
  assert.equal(over.rows[0].deltaBytes, 8193);
  assert.equal(over.rows[0].effectiveToleranceBytes, 8192);
});

test('evaluateChunkCeilings: a 198 B chunk fails at +2000 (the 1,024 B floor binds)', () => {
  const baseline = { chunks: { 'tiny.js': 198 }, defaultAllowanceBytes: 10240, growthToleranceBytes: 8192 };
  const atFloor = evaluateChunkCeilings([{ name: 'tiny.js', gzipBytes: 198 + 1024 }], baseline);
  assert.equal(atFloor.ok, true);
  assert.equal(atFloor.rows[0].effectiveToleranceBytes, 1024);
  const over = evaluateChunkCeilings([{ name: 'tiny.js', gzipBytes: 198 + 2000 }], baseline);
  assert.equal(over.ok, false);
  assert.equal(over.rows[0].status, 'over');
});

test('evaluateChunkCeilings: a 194,461 B chunk is capped at the absolute tolerance', () => {
  const baseline = {
    chunks: { 'vendor-firebase.js': 194_461 },
    defaultAllowanceBytes: 10240,
    growthToleranceBytes: 8192,
  };
  assert.equal(
    evaluateChunkCeilings([{ name: 'vendor-firebase.js', gzipBytes: 194_461 + 8192 }], baseline).ok,
    true
  );
  const over = evaluateChunkCeilings([{ name: 'vendor-firebase.js', gzipBytes: 194_461 + 8193 }], baseline);
  assert.equal(over.ok, false);
  assert.equal(over.rows[0].effectiveToleranceBytes, 8192);
});

test('evaluateChunkCeilings: a tiny undeclared chunk passes, allowance + 1 fails as undeclared', () => {
  const baseline = { chunks: {}, defaultAllowanceBytes: 10240, growthToleranceBytes: 8192 };
  const small = evaluateChunkCeilings([{ name: 'new.js', gzipBytes: 10240 }], baseline);
  assert.equal(small.ok, true);
  assert.equal(small.rows[0].status, 'new');
  const big = evaluateChunkCeilings([{ name: 'new.js', gzipBytes: 10241 }], baseline);
  assert.equal(big.ok, false);
  assert.equal(big.rows[0].status, 'undeclared');
});

/** Environment for intentional --write-baseline spawns: CI scrubbed so the
 *  production refusal under CI=true cannot fail the harness that exercises
 *  the refresh flow itself. The dedicated refusal test pins the guard with
 *  an explicit CI: 'true' spawn instead. */
function writeBaselineEnv() {
  const scrubbed = { ...process.env };
  delete scrubbed.CI;
  return scrubbed;
}

/** Writes the current fixture closure as a baseline file and returns its parsed JSON. */
function writeBaselineForDist(distDir, baselinePath) {
  // A fixture setup refresh, never a CI refresh: strip CI (see writeBaselineEnv).
  const wrote = runCli(
    ['--dist=' + distDir, `--baseline=${baselinePath}`, '--write-baseline', '--budget=1'],
    writeBaselineEnv()
  );
  assert.equal(wrote.status, 0, `setup --write-baseline must exit 0:\n${wrote.stdout}\n${wrote.stderr}`);
  return JSON.parse(readFileSync(baselinePath, 'utf8'));
}

function freshBaselinePath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'boot-baseline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'baseline.json');
}

test('CLI: total under budget but one chunk over tolerance fails with the per-chunk message', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  // Inflate first so the baseline values stay positive when the ceiling is lowered.
  const chunkPath = join(distDir, 'assets', 'App-CCC.js');
  writeFileSync(chunkPath, `${readFixture('assets/App-CCC.js')}\n// ${randomBytes(12_000).toString('base64')}\n`);
  const baseline = writeBaselineForDist(distDir, baselinePath);
  baseline.chunks['src/App.tsx'] -= 8192 + 1;
  writeFileSync(baselinePath, JSON.stringify(baseline));

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(result.status, 1, `one over-tolerance chunk must fail:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /FAIL: per-chunk ceiling exceeded/);
  assert.match(result.stderr, /"src\/App\.tsx"/);
  assert.match(result.stdout, /chunk ceilings/);
  assert.match(result.stdout, /\bover\b/);
  assert.doesNotMatch(result.stderr, /over budget/, 'the total-budget message must not fire when the total passes');
});

test('CLI: a new small chunk passes as undeclared-but-tiny', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  const baseline = writeBaselineForDist(distDir, baselinePath);
  delete baseline.chunks['runtime-GGG.js'];
  writeFileSync(baselinePath, JSON.stringify(baseline));

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(result.status, 0, `a tiny new chunk must pass:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /\bnew\b/);
  assert.match(result.stdout, /runtime-GGG\.js/);
});

test('CLI: a new large chunk fails as undeclared even though the total passes', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  const baseline = writeBaselineForDist(distDir, baselinePath);
  delete baseline.chunks['runtime-GGG.js'];
  writeFileSync(baselinePath, JSON.stringify(baseline));

  // Incompressible padding, so the growth survives gzip the way real code does.
  const chunkPath = join(distDir, 'assets', 'runtime-GGG.js');
  writeFileSync(chunkPath, `${readFixture('assets/runtime-GGG.js')}\n// ${randomBytes(12_000).toString('base64')}\n`);

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(result.status, 1, `a large undeclared chunk must fail:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /FAIL: per-chunk ceiling exceeded/);
  assert.match(result.stderr, /undeclared/);
  assert.match(result.stdout, /\bundeclared\b/);
  assert.doesNotMatch(result.stderr, /over budget/, 'the total still fits — only the per-chunk gate may fire');
});

test('CLI: a chunk exactly at baseline + effective tolerance passes', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  // Inflate App to ~120 KB gzip so the 8,192 B absolute cap binds (10% alone
  // would allow ~11.2 KB). Lowering the ceiling by exactly the cap must pass.
  const chunkPath = join(distDir, 'assets', 'App-CCC.js');
  writeFileSync(chunkPath, `${readFixture('assets/App-CCC.js')}\n// ${randomBytes(120_000).toString('base64')}\n`);
  const baseline = writeBaselineForDist(distDir, baselinePath);
  assert.ok(
    baseline.chunks['src/App.tsx'] - 8192 >= 81_920,
    'the lowered baseline must stay where the cap (not the percentage) binds'
  );
  baseline.chunks['src/App.tsx'] -= 8192;
  writeFileSync(baselinePath, JSON.stringify(baseline));

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=1000000']);
  assert.equal(result.status, 0, `exact tolerance must pass:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /\bok\b/);
});

test('CLI: a small chunk growing past its proportional tolerance fails the per-chunk gate', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  writeBaselineForDist(distDir, baselinePath);
  // runtime-GGG is tens of bytes gz, so its effective tolerance is the
  // 1,024 B floor: +~3 KB fails it while the total stays far under budget.
  const chunkPath = join(distDir, 'assets', 'runtime-GGG.js');
  writeFileSync(chunkPath, `${readFixture('assets/runtime-GGG.js')}\n// ${randomBytes(3_000).toString('base64')}\n`);

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(result.status, 1, `a small over-tolerance chunk must fail:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /FAIL: per-chunk ceiling exceeded/);
  assert.match(result.stderr, /runtime-GGG\.js/);
  assert.doesNotMatch(result.stderr, /over budget/, 'the total still fits — only the per-chunk gate may fire');
});

test('CLI: a baseline with loosened growthToleranceBytes throws (exit 2), never a lying pass', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  writeBaselineForDist(distDir, baselinePath);
  const doctored = JSON.parse(readFileSync(baselinePath, 'utf8'));
  doctored.growthToleranceBytes = 40960;
  writeFileSync(baselinePath, JSON.stringify(doctored));

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(result.status, 2, `a loosened policy must be an error, not a pass:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /ERROR: baseline "growthToleranceBytes"/);
  assert.doesNotMatch(result.stdout, /growth tolerance/, 'a rejected baseline must not print a tolerance header');
});

test('CLI: the per-chunk header prints the enforced code constants', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  writeBaselineForDist(distDir, baselinePath);
  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\+8,192 B growth tolerance cap/);
  assert.match(result.stdout, /undeclared allowance 10,240 B/);
  assert.match(result.stdout, /tolerance/);
});

test('CLI: --write-baseline writes the baseline and exits 0 even over budget', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--write-baseline', '--budget=1'], writeBaselineEnv());
  assert.equal(result.status, 0, `--write-baseline must not fail:\n${result.stdout}\n${result.stderr}`);
  const written = JSON.parse(readFileSync(baselinePath, 'utf8'));
  assert.equal(written.defaultAllowanceBytes, 10240);
  assert.equal(written.growthToleranceBytes, 8192);
  assert.equal(typeof written._note, 'string');
  assert.equal(Object.keys(written.chunks).length, BOOT_FILES.length);

  const recheck = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--budget=100000']);
  assert.equal(recheck.status, 0, `a freshly written baseline must pass:\n${recheck.stdout}\n${recheck.stderr}`);
  assert.match(result.stdout, /no previous baseline/, 'a fresh path has nothing to diff against');
});

test('CLI: --write-baseline previews every raised ceiling as `name: old -> new (+delta)` with a count', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  writeBaselineForDist(distDir, baselinePath);
  // Grow two chunks behind real-path stable names.
  for (const chunk of ['assets/App-CCC.js', 'assets/index-AAA.js']) {
    const path = join(distDir, chunk);
    writeFileSync(path, `${readFixture(chunk)}\n// ${randomBytes(2_000).toString('base64')}\n`);
  }

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--write-baseline', '--budget=1'], writeBaselineEnv());
  assert.equal(result.status, 0, `--write-baseline must not fail:\n${result.stdout}\n${result.stderr}`);
  const raisedLines = result.stdout
    .split('\n')
    .filter((line) => line.includes(' -> ') && line.includes('(+'));
  assert.equal(raisedLines.length, 2, `both grown chunks must be named:\n${result.stdout}`);
  assert.ok(raisedLines.some((line) => line.startsWith('src/App.tsx:')), 'App growth must be named');
  assert.ok(raisedLines.some((line) => line.startsWith('index.html:')), 'entry growth must be named');
  assert.match(result.stdout, /raised ceilings: 2 chunk\(s\)/);
});

test('CLI: --write-baseline with a single raised chunk prints exactly one raised line', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  writeBaselineForDist(distDir, baselinePath);
  const chunkPath = join(distDir, 'assets', 'App-CCC.js');
  writeFileSync(chunkPath, `${readFixture('assets/App-CCC.js')}\n// ${randomBytes(2_000).toString('base64')}\n`);

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--write-baseline', '--budget=1'], writeBaselineEnv());
  assert.equal(result.status, 0, `--write-baseline must not fail:\n${result.stdout}\n${result.stderr}`);
  const raisedLines = result.stdout
    .split('\n')
    .filter((line) => line.includes(' -> ') && line.includes('(+'));
  assert.equal(raisedLines.length, 1, `one growth must print one line:\n${result.stdout}`);
  assert.ok(raisedLines[0].startsWith('src/App.tsx:'), 'the grown chunk must be named');
  assert.match(result.stdout, /raised ceilings: 1 chunk\(s\)/);
});

test('CLI: --write-baseline lists entries missing from the new closure', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const baselinePath = freshBaselinePath(t);

  writeBaselineForDist(distDir, baselinePath);
  const edited = JSON.parse(readFileSync(baselinePath, 'utf8'));
  edited.chunks['ghost/chunk.js'] = 1234;
  writeFileSync(baselinePath, JSON.stringify(edited));

  const result = runCli([`--dist=${distDir}`, `--baseline=${baselinePath}`, '--write-baseline', '--budget=1'], writeBaselineEnv());
  assert.equal(result.status, 0, `--write-baseline must not fail:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /removed from baseline: ghost\/chunk\.js \(was 1,234 B\)/);
  assert.match(result.stdout, /removed chunks: 1 chunk\(s\)/);
  // The rewrite stays deterministic: the ghost entry is gone, nothing else moved.
  const rewritten = JSON.parse(readFileSync(baselinePath, 'utf8'));
  assert.ok(!('ghost/chunk.js' in rewritten.chunks), 'a disappeared chunk must not survive the rewrite');
  assert.equal(rewritten.defaultAllowanceBytes, 10240);
  assert.equal(rewritten.growthToleranceBytes, 8192);
});

test('CLI: --write-baseline refuses under CI (exit 2) and writes no file', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  const dir = mkdtempSync(join(tmpdir(), 'boot-baseline-ci-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const baselinePath = join(dir, 'baseline.json');

  const result = runCli(
    [`--dist=${distDir}`, `--baseline=${baselinePath}`, '--write-baseline'],
    { ...process.env, CI: 'true' }
  );
  assert.equal(result.status, 2, `CI must refuse --write-baseline:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /disabled under CI/);
  assert.equal(result.stdout, '', 'a refused refresh must print no measurement');
  assert.equal(existsSync(baselinePath), false, 'a refused refresh must not write a baseline file');
});

// ---------------------------------------------------------------------------
// The premise: main.tsx really does await those two dynamic imports
// ---------------------------------------------------------------------------

test('premise: src/main.tsx awaits ./App and ./config/firebase before render', () => {
  const source = readFileSync(join(REPO_ROOT, 'src', 'main.tsx'), 'utf8');
  assert.ok(
    /await\s+Promise\.all\(\s*\[[\s\S]{0,200}?import\(['"]\.\/App['"]\)[\s\S]{0,200}?import\(['"]\.\/config\/firebase['"]\)/.test(
      source
    ),
    'main.tsx no longer awaits both dynamic imports — the boot-budget policy (entry dynamicImports are boot) needs re-reading'
  );
  assert.ok(
    !/^\s*import\s+App\s+from\s+['"]\.\/App/m.test(source),
    'App became a static import — the manifest walk still covers it, but the policy comment is now wrong'
  );
});

// ---------------------------------------------------------------------------
// The real build, when it exists
// ---------------------------------------------------------------------------

test('real dist: measured boot closure is within the in-file budget', (t) => {
  const distDir = join(REPO_ROOT, 'dist');
  if (!existsSync(join(distDir, 'index.html'))) {
    t.skip('dist/ not built — the CI build step runs this guard directly');
    return;
  }
  const result = runCli([`--dist=${distDir}`]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

// ---------------------------------------------------------------------------
// CI wiring: the guard cannot be dropped from the pipeline unnoticed
// ---------------------------------------------------------------------------

test('ci.yml runs the boot guard immediately after the web build, without continue-on-error', async (t) => {
  let yaml;
  try {
    yaml = await import('js-yaml');
  } catch {
    t.skip('js-yaml not resolvable — cannot parse ci.yml statically');
    return;
  }
  const workflowPath = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
  if (!existsSync(workflowPath)) {
    t.skip('ci.yml not present in this checkout');
    return;
  }
  const doc = yaml.default.load(readFileSync(workflowPath, 'utf8'));
  const web = doc?.jobs?.web;
  assert.ok(web, 'the web job must exist');
  assert.equal(web['continue-on-error'], undefined, 'the web job must not be allowed to fail softly');

  const steps = Array.isArray(web.steps) ? web.steps : [];
  // Staging is the CI compile check (production builds enforce the release
  // guard and cannot run without release env), so the web build step is
  // either the staging compile check or a plain production build.
  const buildIndex = steps.findIndex((step) =>
    /(?:^|\s)npm\s+run\s+build(\s+--\s+--mode\s+staging)?\s*$/.test(String(step.run || ''))
  );
  assert.ok(buildIndex !== -1, 'the web job must still run the build (staging compile check or production)');

  const guardIndex = steps.findIndex((step) => /check-boot-budget|check:budget/.test(String(step.run || '')));
  assert.ok(guardIndex !== -1, 'ci.yml lost the boot-budget step — the budget would never be enforced');
  assert.equal(guardIndex, buildIndex + 1, 'the guard must run immediately after the build it measures');
  assert.equal(steps[guardIndex]['continue-on-error'], undefined, 'the guard must fail the job, not warn');
});

// ---------------------------------------------------------------------------
// W9-R4-F1 (2026-12-18): ci.yml's boot-guard comment quoted "~449 kB gzip",
// roughly 12 kB above the baseline it describes (the committed ceilings sum to
// 436,819 B). Nothing read that number, so it silently became a claim about a
// build nobody measured. The comment now points at the baseline instead. This
// guard keeps it honest either way: any "<n> kB gzip" figure that reappears in
// ci.yml must match the baseline sum, so the alternative to "no figure" is a
// figure the test can falsify.
// ---------------------------------------------------------------------------

const BOOT_WEIGHT_LITERAL = /(\d[\d,]*(?:\.\d+)?)\s*(?:kB|KB)\s*gzip/g;

/** Every "<n> kB gzip" figure in a text, as bytes (SI kB: 1000 B). */
function bootWeightFigures(text) {
  return [...text.matchAll(BOOT_WEIGHT_LITERAL)].map((match) => ({
    literal: match[0],
    bytes: Number(match[1].replace(/,/g, '')) * 1000,
  }));
}

/** Fails when a quoted figure disagrees with the baseline sum by more than 0.1 kB. */
function assertBootWeightFigures(text, sumBytes) {
  for (const figure of bootWeightFigures(text)) {
    assert.ok(
      Math.abs(figure.bytes - sumBytes) <= 100,
      `quoted "${figure.literal}" disagrees with the committed ceilings (${sumBytes} B); ` +
        'drop the restated figure or refresh it together with scripts/boot-budget-baseline.json'
    );
  }
}

test('boot-weight figures: the detector reads real literals, not prose', () => {
  assert.deepEqual(
    bootWeightFigures('Real boot weight is ~449 kB gzip, not 130 kB gzip.').map((figure) => figure.bytes),
    [449_000, 130_000]
  );
  assert.deepEqual(bootWeightFigures('436.8 kB gzip').map((figure) => figure.bytes), [436_800]);
  assert.deepEqual(bootWeightFigures('no figure here'), []);
});

test('boot-weight figures: a stale or mismatched number fails, the baseline sum passes', () => {
  assert.throws(() => assertBootWeightFigures('~449 kB gzip', 436_819), /449 kB gzip/);
  assert.doesNotThrow(() => assertBootWeightFigures('436.8 kB gzip', 436_819));
  assert.doesNotThrow(() => assertBootWeightFigures('no absolute figure', 436_819));
});

test('ci.yml quotes no boot-weight figure the committed baseline contradicts', (t) => {
  const workflowPath = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
  if (!existsSync(workflowPath)) {
    t.skip('ci.yml not present in this checkout');
    return;
  }
  const baseline = loadBaseline(join(REPO_ROOT, 'scripts', 'boot-budget-baseline.json'));
  const sum = Object.values(baseline.chunks).reduce((total, bytes) => total + bytes, 0);
  assert.ok(sum > 0, 'the baseline must declare at least one chunk ceiling');
  assertBootWeightFigures(readFileSync(workflowPath, 'utf8'), sum);
});

// ---------------------------------------------------------------------------
// W10-R4-F2 (2026-12-18): the header narrative said "494,000 B ... about 10%
// headroom" and "+10.0% (roughly 49,400 B of the 494,000 B budget)". All three
// figures described the budget against ITSELF, not against the measured total:
// 49,400 is 10% of 494,000, while the committed ceilings sum to 436,819 B, so
// the real headroom is 57,181 B = +13.1% and the budget is 88.4% used. Nothing
// read that prose, so it drifted. This block recomputes the four numbers from
// the baseline file and the guard constant and fails if the comment disagrees.
// ---------------------------------------------------------------------------

/** The four documented figures, derived from the data the guard actually enforces. */
function budgetNarrative() {
  const baseline = loadBaseline(join(REPO_ROOT, 'scripts', 'boot-budget-baseline.json'));
  const measuredBytes = Object.values(baseline.chunks).reduce((total, bytes) => total + bytes, 0);
  const headroomBytes = BOOT_GZIP_BUDGET_BYTES - measuredBytes;
  return {
    measuredBytes,
    measuredText: measuredBytes.toLocaleString('en-US'),
    headroomBytes,
    headroomText: headroomBytes.toLocaleString('en-US'),
    headroomPercent: ((headroomBytes / measuredBytes) * 100).toFixed(1),
    usedPercent: ((measuredBytes / BOOT_GZIP_BUDGET_BYTES) * 100).toFixed(1),
  };
}

test('the budget narrative arithmetic matches the committed baseline', () => {
  const narrative = budgetNarrative();
  assert.ok(narrative.measuredBytes > 0, 'the baseline must declare at least one chunk ceiling');
  assert.ok(narrative.headroomBytes > 0, 'the budget must exceed the measured baseline sum');

  const source = readFileSync(SCRIPT, 'utf8');
  // Non-vacuity: the numbers are genuinely present in the prose, not implied.
  assert.match(
    source,
    new RegExp(`${narrative.measuredText} B gzip`),
    `the header must state the measured total as ${narrative.measuredText} B gzip`,
  );
  assert.match(
    source,
    new RegExp(`${narrative.headroomText} B`),
    `the header must state the real headroom as ${narrative.headroomText} B`,
  );
  assert.match(
    source,
    new RegExp(`\\+${narrative.headroomPercent}%`),
    `the header must state the real headroom as +${narrative.headroomPercent}%`,
  );
  assert.ok(
    source.includes(`${narrative.usedPercent}% of the budget used`) ||
      source.includes(`${narrative.usedPercent}% used`),
    `the header must state budget usage as ${narrative.usedPercent}%`,
  );
});

test('the stale budget arithmetic does not reappear', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  // The exact strings that contradicted the baseline in W10-R4-F2.
  assert.doesNotMatch(source, /about 10% headroom/, 'the header must not claim ~10% headroom');
  assert.doesNotMatch(source, /49,400/, '49,400 B is 10% of the budget, not the headroom over the baseline');
  assert.doesNotMatch(source, /\+10\.0%/, 'the headroom over the baseline is +13.1%, not +10.0%');
  assert.doesNotMatch(source, /leaves ~10% headroom/, 'the per-chunk section must not claim ~10% headroom');
});
