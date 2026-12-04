// check-boot-budget.test.mjs — fixtures and end-to-end proof for the boot guard.
//
// Charter: no build, no network, no repository mutation. The unit tests use
// in-memory chunk maps shaped like Vite's output; the CLI tests write a tiny
// synthetic dist into the OS temp directory. The one test that reads the real
// `dist/` skips when it has not been built (CI runs this suite before build).
//
// Run:  node --test scripts/check-boot-budget.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BOOT_GZIP_BUDGET_BYTES,
  BootBudgetError,
  collectBootClosure,
  collectStaticImports,
  evaluateBudget,
  normalizeReference,
  parseBootReferences,
  readAttribute,
  resolveChunkReference,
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
    <link rel="modulepreload" crossorigin href="/assets/vendor-motion-CCC.js" />
    <link rel="stylesheet" crossorigin href="/assets/index-DDD.css" />
  </head>
  <body>
    <div id="root"></div>
    <script>window.__INLINE__ = true;</script>
  </body>
</html>`;

const FIXTURE_CHUNKS = new Map([
  [
    'assets/index-AAA.js',
    'import{r as e}from"./vendor-react-BBB.js";import"./vendor-motion-CCC.js";' +
      'const lazy=()=>import("./App-EEE.js");export const boot=1;',
  ],
  ['assets/vendor-react-BBB.js', 'import{r}from"./rolldown-runtime-FFF.js";export{r as e};'],
  ['assets/vendor-motion-CCC.js', 'export const motion="m";'],
  ['assets/rolldown-runtime-FFF.js', 'export const r=0;'],
  // Dynamic-only chunk: reachable through import(), never part of boot.
  ['assets/App-EEE.js', 'export const app="lazy";'],
]);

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
  assert.deepEqual(preloads, ['assets/vendor-react-BBB.js', 'assets/vendor-motion-CCC.js']);
  assert.ok(!preloads.includes('assets/index-DDD.css'), 'stylesheets are not boot JS');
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
// Static import scanning
// ---------------------------------------------------------------------------

test('collectStaticImports: every static spelling, deduplicated', () => {
  const source =
    'import{a}from"./a.js";import b from\'./b.js\';export*from"./c.js";' +
    'export{d}from"./a.js";import"./side-effect.js";';
  assert.deepEqual(collectStaticImports(source), [
    './a.js',
    './b.js',
    './c.js',
    './side-effect.js',
  ]);
});

test('collectStaticImports: dynamic imports, import.meta and bare specifiers are not boot edges', () => {
  const source =
    'const a=()=>import("./lazy.js");const b=import("./lazy2.js");' +
    'const c=import.meta.url;import React from"react";import{zip}from"lodash-es";';
  assert.deepEqual(collectStaticImports(source), []);
});

test('collectStaticImports: minified preload helper strings do not create edges', () => {
  // Rolldown/Vite emit an `__vite__mapDeps` array of chunk names with no import
  // syntax around them. Those names must not enter the boot closure.
  const source =
    'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/App-EEE.js"])))=>i.map(i=>d[i]);' +
    'import{r}from"./rolldown-runtime-FFF.js";';
  assert.deepEqual(collectStaticImports(source), ['./rolldown-runtime-FFF.js']);
});

test('resolveChunkReference: resolves beside and above the importing chunk', () => {
  assert.equal(resolveChunkReference('assets/index-AAA.js', './b.js'), 'assets/b.js');
  assert.equal(resolveChunkReference('assets/deep/index-AAA.js', '../b.js'), 'assets/b.js');
  assert.equal(resolveChunkReference('index-AAA.js', './assets/b.js'), 'assets/b.js');
});

// ---------------------------------------------------------------------------
// Closure walking
// ---------------------------------------------------------------------------

const readFixture = (path) => {
  const source = FIXTURE_CHUNKS.get(path);
  if (source === undefined) throw new BootBudgetError(`missing fixture chunk ${path}`);
  return source;
};

test('collectBootClosure: transitive, seed-ordered, dynamic chunk excluded', () => {
  const { entry, preloads } = parseBootReferences(FIXTURE_HTML);
  const closure = collectBootClosure([...entry, ...preloads], readFixture);
  assert.deepEqual([...closure.keys()], [
    'assets/index-AAA.js',
    'assets/vendor-react-BBB.js',
    'assets/vendor-motion-CCC.js',
    'assets/rolldown-runtime-FFF.js',
  ]);
  assert.ok(!closure.has('assets/App-EEE.js'), 'import() chunks must not count as boot');
});

test('collectBootClosure: preload seeds that the entry never imports still count', () => {
  const closure = collectBootClosure(['assets/vendor-motion-CCC.js'], readFixture);
  assert.deepEqual([...closure.keys()], ['assets/vendor-motion-CCC.js']);
});

test('collectBootClosure: cycles terminate and each chunk is measured once', () => {
  const cyclic = new Map([
    ['a.js', 'import"./b.js";export const a=1;'],
    ['b.js', 'import"./a.js";export const b=1;'],
  ]);
  const closure = collectBootClosure(['a.js'], (path) => cyclic.get(path));
  assert.deepEqual([...closure.keys()], ['a.js', 'b.js']);
});

test('collectBootClosure: a missing chunk propagates instead of shrinking the total', () => {
  const broken = new Map([['a.js', 'import"./gone.js";']]);
  const readBroken = (path) => {
    if (!broken.has(path)) throw new BootBudgetError(`missing ${path}`);
    return broken.get(path);
  };
  // A dangling static edge must fail the walk, not silently drop the chunk.
  assert.throws(() => collectBootClosure(['a.js'], readBroken), /missing gone\.js/);
  // A seed that does not exist is equally fatal.
  assert.throws(() => collectBootClosure(['absent.js'], readBroken), /missing absent\.js/);
});

// ---------------------------------------------------------------------------
// Summary and budget verdict
// ---------------------------------------------------------------------------

test('summarizeBootClosure: raw and gzip totals over every chunk, largest first', () => {
  const { entry, preloads } = parseBootReferences(FIXTURE_HTML);
  const summary = summarizeBootClosure(collectBootClosure([...entry, ...preloads], readFixture));
  assert.equal(summary.chunkCount, 4);
  assert.equal(summary.chunks.length, 4);
  assert.ok(summary.gzipBytes > 0, 'every chunk must be measured');
  assert.ok(
    summary.gzipBytes <= summary.rawBytes + 18 * summary.chunkCount,
    'gzip must not inflate beyond its per-stream frame overhead'
  );
  assert.equal(
    summary.rawBytes,
    [...FIXTURE_CHUNKS].filter(([path]) => path !== 'assets/App-EEE.js')
      .reduce((total, [, source]) => total + Buffer.byteLength(source), 0)
  );
  const gzips = summary.chunks.map((chunk) => chunk.gzipBytes);
  assert.deepEqual(gzips, [...gzips].sort((left, right) => right - left));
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

/** Writes the synthetic dist into a temp directory; returns its path. */
function writeFixtureDist() {
  const distDir = mkdtempSync(join(tmpdir(), 'boot-budget-'));
  writeFileSync(join(distDir, 'index.html'), FIXTURE_HTML);
  mkdirSync(join(distDir, 'assets'));
  for (const [path, source] of FIXTURE_CHUNKS) writeFileSync(join(distDir, path), source);
  return distDir;
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

test('CLI: passes with headroom and reports the measured closure', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));

  const result = runCli([`--dist=${distDir}`, '--budget=10000']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /boot closure: 4 chunks/);
  assert.match(result.stdout, /PASS/);
  assert.match(result.stdout, /assets\/vendor-react-BBB\.js/);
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

  // The fixture is far smaller than the real budget; the point is that the
  // default path works with no overrides at all.
  const result = runCli([`--dist=${distDir}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`budget: ${BOOT_GZIP_BUDGET_BYTES.toLocaleString('en-US')} B gzip`));
});

test('CLI: a missing chunk or missing dist is an error exit, never a pass', (t) => {
  const distDir = writeFixtureDist();
  t.after(() => rmSync(distDir, { recursive: true, force: true }));
  rmSync(join(distDir, 'assets/vendor-react-BBB.js'));

  const missingChunk = runCli([`--dist=${distDir}`]);
  assert.equal(missingChunk.status, 2);
  assert.match(missingChunk.stderr, /referenced by the build but missing/);

  const missingDist = runCli([`--dist=${join(distDir, 'nope')}`]);
  assert.equal(missingDist.status, 2);
  assert.match(missingDist.stderr, /run `npm run build` first/);
});

test('CLI: rejects unknown flags and non-numeric budgets', () => {
  assert.throws(() => run(['--nope']), BootBudgetError);
  assert.throws(() => run(['--budget=abc']), BootBudgetError);
  assert.throws(() => run(['--budget=0']), BootBudgetError);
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
  const doc = yaml.default.load((await import('node:fs')).readFileSync(workflowPath, 'utf8'));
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
