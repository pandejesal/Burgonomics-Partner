#!/usr/bin/env node
// check-boot-budget.mjs — partner web boot-weight guard.
//
// Charter: no network, no build, no secrets. Read `dist/`, measure, compare.
//
// What "boot weight" means here: the JavaScript a browser must download,
// decompress and execute before the app can render anything. That is the entry
// module from `dist/index.html` plus the `modulepreload` links Vite emits, plus
// everything those chunks import *statically*. Async chunks (route splits
// reached only through `import()`) are deliberately excluded — they do not
// block boot, and counting them would make the number meaningless.
//
// The closure is walked from the built output rather than from a hardcoded
// file list, so renaming a chunk, splitting a vendor bundle or adding a new
// preload cannot silently slip past the budget.
//
// Exit codes: 0 within budget, 1 over budget, 2 the build output is unusable.
//
// Usage:
//   node scripts/check-boot-budget.mjs
//   node scripts/check-boot-budget.mjs --dist=dist --budget=120000   # diagnostics only
//
// The flags exist to prove the guard actually fails. CI runs it with no flags.
//
// Measurement is per-chunk gzip summed, matching the gzip column Vite prints:
// each chunk is compressed on its own, exactly as it travels over the wire.
//
// Budget: 129,574 B gzip measured on 2026-12-04 at 08f03d9 — 5 chunks,
// 402,739 B raw (index entry 12,503 B, rolldown-runtime 726 B, vendor-motion
// 131,318 B, vendor-react 250,344 B, dist 7,848 B).
//
// Headroom is +9.6% (12,426 B) and it is there for two reasons: dependency
// patch bumps and gzip/Node-version differences between the dev box and the
// ubuntu-latest runner both move the number by a few hundred bytes, and a red
// gate for that churn trains people to bump the constant. It is NOT enough
// room to re-admit anything that actually caused the regression this week:
// the firebase vendor chunk alone is 196 kB gzip, FCM and app-check add tens
// of kB, and a chart library pulled into the entry adds ~100 kB. Any of those
// reappearing blows through the headroom immediately.
import { readFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const BOOT_GZIP_BUDGET_BYTES = 142_000;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = resolve(SCRIPT_DIR, '..', 'dist');

/** Raised for anything that makes the measurement impossible or meaningless. */
export class BootBudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BootBudgetError';
  }
}

// ---------------------------------------------------------------------------
// HTML: which chunks does the document ask for?
// ---------------------------------------------------------------------------

/**
 * Reads one attribute from a single HTML tag.
 * Quoted values only — that is all Vite emits, and refusing to guess keeps a
 * malformed document from quietly resolving to an empty boot closure.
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
 * Extracts the boot seeds from `dist/index.html`: the `type="module"` script(s)
 * and every `<link rel="modulepreload">`.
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
    // Href is looked up as one of the tokens above; Vite writes `href`.
    const href = normalizeReference(readAttribute(tag, 'href'));
    if (href) preloads.push(href);
  }

  return { entry, preloads };
}

// ---------------------------------------------------------------------------
// JS: what does a chunk import statically?
// ---------------------------------------------------------------------------

// Matches `import{a as b}from"./x.js"`, `export*from'./y.js'`, `import "./z.js"`.
// The interrupter excludes parentheses so a dynamic `import("./x.js")` — and
// `import.meta` — cannot be mistaken for a static edge. Bare specifiers
// (`from"react"`) are ignored: the bundler has already inlined or resolved them.
const STATIC_IMPORT_RE =
  /(?:^|[;{}\s])(?:import|export)\s*(?:[^;'"`()]*?\bfrom\s*)?["'`](\.{1,2}\/[^"'`]+)["'`]/g;

/** Relative static import specifiers, in source order, deduplicated. */
export function collectStaticImports(source) {
  const specifiers = new Set();
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    specifiers.add(match[1].split(/[?#]/, 1)[0]);
  }
  return [...specifiers];
}

/** Resolves a specifier against the importing chunk's dist-relative path. */
export function resolveChunkReference(fromPath, specifier) {
  return posix.normalize(posix.join(posix.dirname(fromPath), specifier));
}

/**
 * Follows static imports from `seedPaths` until fixpoint.
 * `readSource` receives a dist-relative path and may throw; a missing chunk is
 * a broken build, not a smaller boot, so the throw is allowed to propagate.
 * Returns an insertion-ordered Map<path, source> — seeds first.
 */
export function collectBootClosure(seedPaths, readSource) {
  const closure = new Map();
  const pending = [...seedPaths];
  while (pending.length > 0) {
    const path = pending.shift();
    if (closure.has(path)) continue;
    const source = readSource(path);
    closure.set(path, source);
    for (const specifier of collectStaticImports(source)) {
      pending.push(resolveChunkReference(path, specifier));
    }
  }
  return closure;
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** Sizes every chunk in the closure; largest gzip first, since that is where cost lives. */
export function summarizeBootClosure(closure) {
  const chunks = [...closure].map(([path, source]) => ({
    path,
    rawBytes: Buffer.byteLength(source, 'utf8'),
    gzipBytes: gzipSync(source).length,
  }));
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
    console.log(`  ${formatBytes(chunk.gzipBytes).padStart(11)} gz  ${formatBytes(chunk.rawBytes).padStart(11)}  ${chunk.path}`);
  }
}

export function run(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log('usage: node scripts/check-boot-budget.mjs [--dist=<dir>] [--budget=<bytes>]');
    return 0;
  }

  const htmlPath = join(options.distDir, 'index.html');
  let html;
  try {
    html = readFileSync(htmlPath, 'utf8');
  } catch {
    throw new BootBudgetError(`${htmlPath} is missing — run \`npm run build\` first`);
  }

  const { entry, preloads } = parseBootReferences(html);
  const readSource = (path) => {
    try {
      return readFileSync(join(options.distDir, path), 'utf8');
    } catch {
      throw new BootBudgetError(`boot chunk ${path} is referenced by the build but missing on disk`);
    }
  };

  const closure = collectBootClosure([...entry, ...preloads], readSource);
  const summary = summarizeBootClosure(closure);
  const verdict = evaluateBudget(summary, options.budgetBytes);
  printReport(summary, options.budgetBytes, verdict);

  if (!verdict.ok) {
    console.error(
      `FAIL: boot closure is ${formatBytes(verdict.overBy)} over budget. ` +
        'Something heavy re-entered the entry graph — check for a static import of firebase, ' +
        'a chart library, or a vendor chunk that used to be lazy.'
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
