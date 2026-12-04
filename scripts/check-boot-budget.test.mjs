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
  collectBootClosure,
  evaluateBudget,
  normalizeReference,
  parseBootReferences,
  parseManifest,
  readAttribute,
  resolveEntryRecord,
  run,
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

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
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
  const buildIndex = steps.findIndex((step) => /(?:^|\s)npm\s+run\s+build\s*$/.test(String(step.run || '')));
  assert.ok(buildIndex !== -1, 'the web job must still run `npm run build`');

  const guardIndex = steps.findIndex((step) => /check-boot-budget|check:budget/.test(String(step.run || '')));
  assert.ok(guardIndex !== -1, 'ci.yml lost the boot-budget step — the budget would never be enforced');
  assert.equal(guardIndex, buildIndex + 1, 'the guard must run immediately after the build it measures');
  assert.equal(steps[guardIndex]['continue-on-error'], undefined, 'the guard must fail the job, not warn');
});
