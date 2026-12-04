#!/usr/bin/env node
// check-boot-budget.mjs — partner web boot-weight guard.
//
// Charter: no network, no build, no secrets. Read `dist/`, measure, compare.
//
// WHAT COUNTS AS BOOT HERE
// `src/main.tsx` does NOT statically import the app. It awaits
//
//     const [{ default: App }, { initAppCheck }] = await Promise.all([
//       import('./App'),
//       import('./config/firebase'),
//     ]);
//
// inside `startBoot` *before* the first render. Those dynamic imports are
// boot-blocking: the browser must have App, the firebase vendor chunk and the
// whole static graph beneath them before a single pixel appears. A guard that
// measured only `index.html` + `modulepreload` + static imports would report
// ~130 kB gzip and miss 319 kB of real boot weight — including every regression
// this guard exists to catch (App chunk growth, firebase vendor growth).
//
// App's *own* dynamic imports are a different thing: those are the React.lazy
// route/page chunks, reached only when a route renders. Following them would
// add ~298 kB gzip of lazy chart and admin pages to a number that is supposed
// to describe first paint.
//
// SOURCE OF TRUTH: `dist/.vite/manifest.json` (enabled in vite.config.ts).
// The built entry JS cannot describe this graph by itself — the preload helper
// flattens static deps into an index array, so there is no way to tell an
// awaited import from a lazy route split by reading the chunk. The manifest
// carries `imports` (static) and `dynamicImports` separately per module, which
// is exactly the distinction needed.
//
// POLICY (stated, so a future reader can judge it):
//   * static edges  — always boot, followed to fixpoint;
//   * dynamic edges — followed for the HTML entry module only, then static-only
//     beneath them. Rationale: every `import()` in the entry module is either
//     awaited before render or fired from a user gesture; every `import()` below
//     it is a route/page split. The manifest cannot label "awaited", so this is
//     the closest faithful reading.
// This is an UPPER BOUND at the entry: it also admits `void import('sonner')`
// (back-button toast) and the three Capacitor plugin shims pulled in by the
// native shell, which are strictly post-paint. They cost 735 B gzip combined
// and `sonner` is statically imported by App anyway, so the upper bound is
// cheap; under-counting would not be.
//
// Exit codes: 0 within budget, 1 over budget, 2 the build output or manifest is
// unusable (missing, inconsistent, or a chunk it names is not on disk).
//
// Usage:
//   node scripts/check-boot-budget.mjs
//   node scripts/check-boot-budget.mjs --budget=120000     # prove it fails
//   node scripts/check-boot-budget.mjs --dist=dist
//
// CI runs it with no flags.
//
// MEASUREMENT: gzip per chunk, summed, matching the gzip column Vite prints —
// each chunk is compressed on its own, as it travels over the wire.
//
// Budget: 449,081 B gzip measured on 2026-12-04 at 08f03d9 — 20 chunks,
// 1,505,043 B raw. Largest: vendor-firebase 194,462 B gz, App 83,609 B gz,
// vendor-react 78,447 B gz, vendor-motion 42,354 B gz.
//
// Headroom is +10.0% (44,919 B) for dependency patch churn and for gzip/zlib
// differences between the dev box (Node 24) and the ubuntu-latest runner
// (Node 22) — both move the total by hundreds of bytes, and a gate that goes
// red for that teaches people to bump the constant.
//
// What that buys, and what it costs: a chart library back on the entry path
// (+121 kB gz) or a whole vendor chunk re-entering fails immediately; a single
// small addition such as app-check returning (+14.2 kB gz, the regression
// vite.config.ts documents) fits inside the headroom and only pushes usage up
// ~3 points. That is the trade a percentage budget makes — it caps cumulative
// drift and catches the large jumps, not every 15 kB step, and it is the trade
// this lane asked for. A per-chunk ceiling would catch the small steps; that is
// deliberately not added here.
export const BOOT_GZIP_BUDGET_BYTES = 494_000;

import { readFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = resolve(SCRIPT_DIR, '..', 'dist');
const MANIFEST_PATH = '.vite/manifest.json';

/** Raised for anything that makes the measurement impossible or meaningless. */
export class BootBudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BootBudgetError';
  }
}

// ---------------------------------------------------------------------------
// HTML: which chunk is the document's entry module?
// ---------------------------------------------------------------------------

/**
 * Reads one attribute from a single HTML tag.
 * Quoted values only — that is all Vite emits, and refusing to guess keeps a
 * malformed document from quietly resolving to some other chunk.
 */
export function readAttribute(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  if (!match) return null;
  const value = match[2] !== undefined ? match[2] : match[3];
  return value.trim();
}

/** `true` when the reference points at something this guard can read off disk. */
function isLocalReference(reference) {
  return !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(reference);
}

/**
 * Normalizes an HTML reference into a dist-relative posix path.
 * `/assets/index-abc.js?v=1#x` -> `assets/index-abc.js`.
 * Returns null for remote or data references, which are not ours to measure.
 */
export function normalizeReference(reference) {
  if (!reference || !isLocalReference(reference)) return null;
  const withoutQuery = reference.split(/[?#]/, 1)[0];
  if (!withoutQuery) return null;
  return posix.normalize(withoutQuery.replace(/^\/+/, ''));
}

/**
 * Extracts the boot anchors from `dist/index.html`: the `type="module"`
 * script(s) and every `<link rel="modulepreload">`.
 * The script is the manifest lookup key; the preloads are used as a
 * consistency check, because a preloaded chunk is by construction boot.
 * Throws when there is no module entry — measuring nothing must never pass.
 */
export function parseBootReferences(html) {
  const entry = [];
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const tag = match[0];
    const type = readAttribute(tag, 'type');
    if (!type || type.toLowerCase() !== 'module') continue;
    const source = normalizeReference(readAttribute(tag, 'src'));
    if (source) entry.push(source);
  }
  if (entry.length === 0) {
    throw new BootBudgetError(
      'dist/index.html has no <script type="module" src="..."> entry — nothing to measure'
    );
  }

  const preloads = [];
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const relations = (readAttribute(tag, 'rel') || '').toLowerCase().split(/\s+/);
    if (!relations.includes('modulepreload')) continue;
    const href = normalizeReference(readAttribute(tag, 'href'));
    if (href) preloads.push(href);
  }

  return { entry, preloads };
}

// ---------------------------------------------------------------------------
// Manifest: the boot graph the bundler actually produced
// ---------------------------------------------------------------------------

const JAVASCRIPT_FILE_RE = /\.[cm]?js$/i;

/** A chunk record is boot JS only if it is a JavaScript file. */
function isBootJavaScript(file) {
  return typeof file === 'string' && JAVASCRIPT_FILE_RE.test(file);
}

/**
 * Validates the parsed manifest and returns it.
 * A manifest without any entry record is a build we cannot measure.
 */
export function parseManifest(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BootBudgetError('manifest is not an object — refusing to measure an unknown format');
  }
  const entries = Object.entries(parsed);
  if (!entries.some(([, record]) => record && record.isEntry === true)) {
    throw new BootBudgetError('manifest has no isEntry record — refusing to measure');
  }
  return parsed;
}

/** Finds the manifest record for a dist-relative entry file. */
export function resolveEntryRecord(manifest, entryFile) {
  const match = Object.entries(manifest).find(
    ([, record]) => record && record.isEntry === true && record.file === entryFile
  );
  if (!match) {
    throw new BootBudgetError(
      `manifest has no entry record for ${entryFile} — index.html and the manifest disagree, re-run \`npm run build\``
    );
  }
  return { key: match[0], record: match[1] };
}

/**
 * Walks the manifest from the HTML entry module(s) and returns the dist-relative
 * files a browser must load before first paint, in discovery order.
 *
 * Static edges are followed everywhere. Dynamic edges are followed only for the
 * entry module — see the POLICY note at the top of this file. Anything the
 * manifest names but cannot resolve, or names as a file on disk that does not
 * exist later, is an error: a broken build must not read as a smaller boot.
 */
export function collectBootClosure(manifest, entryFiles) {
  if (!Array.isArray(entryFiles) || entryFiles.length === 0) {
    throw new BootBudgetError('collectBootClosure needs at least one entry file');
  }

  const files = [];
  const visited = new Set();
  const pending = entryFiles.map((entryFile) => ({
    key: resolveEntryRecord(manifest, entryFile).key,
    followDynamicImports: true,
  }));

  while (pending.length > 0) {
    const { key, followDynamicImports } = pending.shift();
    if (visited.has(key)) continue;
    const record = manifest[key];
    if (!record) {
      throw new BootBudgetError(`manifest references "${key}", which it does not define`);
    }
    visited.add(key);

    if (isBootJavaScript(record.file) && !files.includes(record.file)) files.push(record.file);

    // Static deps are boot for every chunk; a chunk's own dynamic imports are not.
    for (const imported of record.imports || []) {
      pending.push({ key: imported, followDynamicImports: false });
    }
    if (followDynamicImports) {
      for (const dynamic of record.dynamicImports || []) {
        pending.push({ key: dynamic, followDynamicImports: false });
      }
    }
  }

  return files;
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** Sizes every chunk in the closure; largest gzip first, since that is where cost lives. */
export function summarizeBootClosure(files, readSource) {
  const chunks = files.map((path) => {
    const source = readSource(path);
    return {
      path,
      rawBytes: Buffer.byteLength(source, 'utf8'),
      gzipBytes: gzipSync(source).length,
    };
  });
  chunks.sort((left, right) => right.gzipBytes - left.gzipBytes);
  return {
    chunks,
    chunkCount: chunks.length,
    rawBytes: chunks.reduce((total, chunk) => total + chunk.rawBytes, 0),
    gzipBytes: chunks.reduce((total, chunk) => total + chunk.gzipBytes, 0),
  };
}

/** Compares a summary against a gzip budget. `overBy` is 0 when within budget. */
export function evaluateBudget(summary, budgetBytes) {
  const overBy = summary.gzipBytes - budgetBytes;
  return {
    ok: overBy <= 0,
    overBy: Math.max(overBy, 0),
    headroomBytes: Math.max(-overBy, 0),
  };
}

export function formatBytes(bytes) {
  return `${bytes.toLocaleString('en-US')} B`;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArguments(argv) {
  const options = { distDir: DEFAULT_DIST_DIR, budgetBytes: BOOT_GZIP_BUDGET_BYTES };
  for (const argument of argv) {
    if (argument.startsWith('--dist=')) {
      options.distDir = resolve(argument.slice('--dist='.length));
    } else if (argument.startsWith('--budget=')) {
      const raw = argument.slice('--budget='.length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new BootBudgetError(`--budget expects a positive integer byte count, got "${raw}"`);
      }
      options.budgetBytes = parsed;
    } else if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else {
      throw new BootBudgetError(`unknown argument "${argument}" (use --dist=<dir> or --budget=<bytes>)`);
    }
  }
  return options;
}

function printReport(summary, budgetBytes, verdict) {
  const usedPercent = ((summary.gzipBytes / budgetBytes) * 100).toFixed(1);
  const budgetNote = verdict.ok
    ? `used ${usedPercent}%, headroom ${formatBytes(verdict.headroomBytes)}`
    : `over by ${formatBytes(verdict.overBy)}`;
  console.log(
    `boot closure: ${summary.chunkCount} chunks, ${formatBytes(summary.rawBytes)} raw, ` +
      `${formatBytes(summary.gzipBytes)} gzip`
  );
  console.log(`budget: ${formatBytes(budgetBytes)} gzip (${budgetNote})`);
  for (const chunk of summary.chunks) {
    console.log(
      `  ${formatBytes(chunk.gzipBytes).padStart(11)} gz  ${formatBytes(chunk.rawBytes).padStart(11)}  ${chunk.path}`
    );
  }
}

export function run(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log(
      'usage: node scripts/check-boot-budget.mjs [--dist=<dir>] [--budget=<bytes>]'
    );
    return 0;
  }

  let html;
  try {
    html = readFileSync(join(options.distDir, 'index.html'), 'utf8');
  } catch {
    throw new BootBudgetError(`${join(options.distDir, 'index.html')} is missing — run \`npm run build\` first`);
  }

  const { entry, preloads } = parseBootReferences(html);

  const manifestPath = join(options.distDir, MANIFEST_PATH);
  let manifest;
  try {
    manifest = parseManifest(JSON.parse(readFileSync(manifestPath, 'utf8')));
  } catch (error) {
    if (error instanceof BootBudgetError) throw error;
    throw new BootBudgetError(
      `${manifestPath} is missing or unreadable — the boot graph needs Vite's manifest ` +
        '(build.manifest: true in vite.config.ts); re-run `npm run build`'
    );
  }

  const files = collectBootClosure(manifest, entry);

  // A preloaded chunk is boot by construction. If the manifest walk does not
  // reach one, the graph this guard walks is not the graph the browser loads.
  const missingPreloads = preloads.filter((preload) => !files.includes(preload));
  if (missingPreloads.length > 0) {
    throw new BootBudgetError(
      `manifest walk misses preloaded chunk(s): ${missingPreloads.join(', ')} — ` +
        'index.html and the manifest disagree about the boot graph'
    );
  }

  const readSource = (path) => {
    try {
      return readFileSync(join(options.distDir, path), 'utf8');
    } catch {
      throw new BootBudgetError(`boot chunk ${path} is referenced by the manifest but missing on disk`);
    }
  };

  const summary = summarizeBootClosure(files, readSource);
  const verdict = evaluateBudget(summary, options.budgetBytes);
  printReport(summary, options.budgetBytes, verdict);

  if (!verdict.ok) {
    console.error(
      `FAIL: boot closure is ${formatBytes(verdict.overBy)} over budget. ` +
        'Something heavy re-entered the pre-paint graph — check the entry module\'s awaited imports ' +
        '(src/main.tsx), the firebase vendor chunk, or a lazy page that became a static import.'
    );
    return 1;
  }

  console.log('PASS: boot closure within budget');
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    process.exitCode = run();
  } catch (error) {
    if (!(error instanceof BootBudgetError)) throw error;
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
