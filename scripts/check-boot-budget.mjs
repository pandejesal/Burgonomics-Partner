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
// Exit codes: 0 within budget, 1 over budget (total or any per-chunk ceiling),
// 2 the build output, manifest, or baseline is unusable (missing, inconsistent,
// or a chunk it names is not on disk). --write-baseline always exits 0: it is an
// explicit refresh, not a pass.
//
// Usage:
//   node scripts/check-boot-budget.mjs
//   node scripts/check-boot-budget.mjs --budget=120000     # prove it fails
//   node scripts/check-boot-budget.mjs --dist=dist
//   node scripts/check-boot-budget.mjs --write-baseline     # refresh the per-chunk baseline (explicit only)
//   node scripts/check-boot-budget.mjs --baseline=/tmp/b.json  # compare against another baseline (tests)
//
// CI runs it with no flags, and never with --write-baseline.
//
// MEASUREMENT: gzip per chunk, summed, matching the gzip column Vite prints —
// each chunk is compressed on its own, as it travels over the wire.
//
// Budget: BOOT_GZIP_BUDGET_BYTES = 494,000 B gzip against a committed baseline
// that sums to 445,255 B gzip. The headroom is therefore 48,745 B: +10.9% over
// the measured total, or 90.1% of the budget used. The per-chunk ceilings --
// the numbers that actually catch a step-wise regression -- live in
// scripts/boot-budget-baseline.json and are the single source for them. This
// comment deliberately does NOT repeat per-chunk figures: the previous copy
// claimed 449,081 B total, 20 chunks and four chunk weights, and every one of
// those had gone stale while looking authoritative.
//
// That headroom absorbs dependency patch churn and gzip/zlib differences
// between the dev box (Node 24) and the ubuntu-latest runner (Node 22) — both
// move the total by hundreds of bytes, and a gate that goes red for that
// teaches people to bump the constant. scripts/check-boot-budget.test.mjs pins
// these four numbers against the baseline file, so this prose cannot drift
// away from the data it describes.
//
// What that buys, and what it costs: a chart library back on the entry path
// (+121 kB gz) or a whole vendor chunk re-entering fails immediately; a single
// small addition such as app-check returning (+14.2 kB gz, the regression
// vite.config.ts documents) fits inside the headroom and only pushes usage up
// ~3 points. That is the trade a percentage budget makes — it caps cumulative
// drift and catches the large jumps, not every 15 kB step.
//
// The small steps are caught one layer down: scripts/boot-budget-baseline.json
// pins a per-chunk gzip ceiling (baseline + an effective tolerance: 10% of the
// baseline, floored at 1,024 B and capped at 8,192 B — policy lives in the
// guard constants, the file only stores the baselines) for every chunk in the
// boot closure, and an undeclared chunk fails unless it is tiny
// (<= 10,240 B gzip). A ~15 kB regression in any single chunk fails the guard
// even when the total is still under budget. Raising a ceiling or adding a
// chunk needs a PR justification; see the `_note` in the baseline file.
export const BOOT_GZIP_BUDGET_BYTES = 494_000;

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
 * Same walk as collectBootClosure, but keeps the manifest key alongside each
 * file so a stable per-chunk name can be derived later. Discovery order and
 * membership are identical — collectBootClosure is defined in terms of this.
 */
export function collectBootClosureEntries(manifest, entryFiles) {
  if (!Array.isArray(entryFiles) || entryFiles.length === 0) {
    throw new BootBudgetError('collectBootClosure needs at least one entry file');
  }

  const entries = [];
  const seenFiles = new Set();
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

    if (isBootJavaScript(record.file) && !seenFiles.has(record.file)) {
      seenFiles.add(record.file);
      entries.push({ key, file: record.file });
    }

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

  return entries;
}

export function collectBootClosure(manifest, entryFiles) {
  return collectBootClosureEntries(manifest, entryFiles).map((entry) => entry.file);
}

// ---------------------------------------------------------------------------
// Per-chunk ceilings
// ---------------------------------------------------------------------------
//
// The total budget leaves +10.9% headroom over the committed baseline sum, so
// a single ~15 kB gzip regression in one chunk passes the total while still
// costing real pre-paint weight. The
// baseline file (scripts/boot-budget-baseline.json) pins each boot chunk, and
// the guard fails a chunk that grows past baseline + its effective tolerance
// (10% of baseline, floor 1,024 B, cap 8,192 B) even when the
// total is under budget.
//
// STABLE-NAME RULE: a manifest key that is a real module path (src/...,
// node_modules/..., index.html) is used as-is — it survives chunk renames.
// Synthetic chunk keys (_name-HASH.js) embed a content hash that changes every
// build, so for those the output filename is used with the trailing hash
// stripped (assets/vendor-react-ABC12345.js -> vendor-react.js). Manifest keys
// are normalized first: backslashes become slashes, leading ../ segments are
// dropped, and anything above node_modules/ is dropped (checkout-dir names
// leak into some keys and must not be part of the identity).

/** A chunk may grow this far past its baseline before the guard fails it. */
export const CHUNK_GROWTH_TOLERANCE_BYTES = 8_192;

/**
 * Floor for a chunk's effective growth tolerance. The absolute cap above is
 * 42x a 198 B chunk, so the effective tolerance scales with the baseline:
 * 10% of the baseline, never below this floor, never above the absolute cap.
 */
export const MIN_CHUNK_GROWTH_TOLERANCE_BYTES = 1_024;

/** Fraction of a chunk's baseline that sets its proportional growth tolerance. */
export const CHUNK_GROWTH_FRACTION = 0.1;

/**
 * The growth a single declared chunk may absorb past its baseline. Small
 * chunks get the floor (1,024 B, not 8,192 B); large chunks are capped at the
 * absolute tolerance so the proportional rule only ever tightens the gate.
 */
export function effectiveToleranceFor(baselineBytes) {
  return Math.min(
    CHUNK_GROWTH_TOLERANCE_BYTES,
    Math.max(MIN_CHUNK_GROWTH_TOLERANCE_BYTES, Math.ceil(baselineBytes * CHUNK_GROWTH_FRACTION))
  );
}

/** An undeclared chunk passes only when it fits inside this gzip size. */
export const UNDECLARED_CHUNK_ALLOWANCE_BYTES = 10_240;

/** The baseline the guard reads unless --baseline=<path> says otherwise. */
export const DEFAULT_BASELINE_PATH = join(SCRIPT_DIR, 'boot-budget-baseline.json');

export const BASELINE_NOTE =
  'Per-chunk gzip ceilings for the boot closure (see scripts/check-boot-budget.mjs). ' +
  'Stable-name rule: a manifest key that is a real module path (src/..., node_modules/..., index.html ' +
  '— leading ../ segments stripped, anchored at node_modules/ when present) is used as-is; ' +
  'synthetic chunk keys (_name-HASH.js, whose hash changes every build) use the output filename ' +
  'with the trailing content hash stripped (assets/vendor-react-ABC12345.js -> vendor-react.js). ' +
  'Governance: do not raise a value or add a chunk without a PR that justifies the added pre-paint weight ' +
  '— prefer shrinking the chunk or moving it off the boot path. ' +
  'Refresh only with `node scripts/check-boot-budget.mjs --write-baseline` and review the diff; ' +
  'CI never uses --write-baseline.';

const SYNTHETIC_MANIFEST_KEY_RE = /^_[^/]*-[A-Za-z0-9_-]+\.[cm]?js$/;
// Vite/Rolldown append one content hash to the output filename: a dash followed
// by exactly 8 [A-Za-z0-9_-] characters (hashes may themselves contain - and _,
// e.g. index-CeYf-kM0.js, so only the trailing 8-char segment is stripped — a
// longer match would eat real name segments such as the "-motion" in
// vendor-motion-DQAI4f2J.js). A filename with no such suffix is kept as-is.
const FILENAME_HASH_SUFFIX_RE = /-[A-Za-z0-9_-]{8}(\.[cm]?js)$/;

/**
 * Derives the baseline identity for one boot chunk. Real module paths pass
 * through (normalized); synthetic hashed keys fall back to the hash-stripped
 * output filename.
 */
export function stableChunkName(manifestKey, file) {
  const normalized = String(manifestKey).replace(/\\/g, '/').replace(/^(?:\.\.\/)+/, '');
  const anchored = normalized.includes('node_modules/')
    ? normalized.slice(normalized.indexOf('node_modules/'))
    : normalized;
  if (!SYNTHETIC_MANIFEST_KEY_RE.test(anchored)) return anchored;
  return posix.basename(file).replace(FILENAME_HASH_SUFFIX_RE, '$1');
}

/**
 * Pairs every boot file with its stable name. Two files mapping to one name
 * is an error: a collision must fail closed, never silently share a ceiling.
 */
export function mapFilesToStableNames(manifest, files) {
  const rows = files.map((file) => {
    const hit = Object.entries(manifest).find(([, record]) => record && record.file === file);
    if (!hit) {
      throw new BootBudgetError(`manifest has no record for boot chunk ${file} — re-run \`npm run build\``);
    }
    return { name: stableChunkName(hit[0], file), file, key: hit[0] };
  });
  const seen = new Map();
  for (const row of rows) {
    if (seen.has(row.name)) {
      throw new BootBudgetError(
        `stable chunk name "${row.name}" maps to both ${seen.get(row.name)} and ${row.file} — ` +
          'the per-chunk baseline cannot tell them apart'
      );
    }
    seen.set(row.name, row.file);
  }
  return rows;
}

/**
 * Validates a parsed baseline file. Allowances must be non-negative integers;
 * every chunk ceiling must be a non-negative integer gzip byte count.
 */
export function parseBaseline(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BootBudgetError('baseline is not an object — refusing to compare against an unknown format');
  }
  const { chunks, defaultAllowanceBytes, growthToleranceBytes } = parsed;
  if (!chunks || typeof chunks !== 'object' || Array.isArray(chunks)) {
    throw new BootBudgetError('baseline has no "chunks" object — regenerate with --write-baseline');
  }
  for (const [name, bytes] of Object.entries(chunks)) {
    if (!Number.isInteger(bytes) || bytes < 0) {
      throw new BootBudgetError(`baseline chunk "${name}" must be a non-negative integer byte count`);
    }
  }
  for (const [label, value] of [
    ['defaultAllowanceBytes', defaultAllowanceBytes],
    ['growthToleranceBytes', growthToleranceBytes],
  ]) {
    if (!Number.isInteger(value) || value < 0) {
      throw new BootBudgetError(`baseline "${label}" must be a non-negative integer byte count`);
    }
  }
  // Policy lives in code, not in data: a baseline that loosens either number
  // must fail closed instead of silently widening the gate while the report
  // still prints the code constants.
  if (defaultAllowanceBytes !== UNDECLARED_CHUNK_ALLOWANCE_BYTES) {
    throw new BootBudgetError(
      `baseline "defaultAllowanceBytes" is ${defaultAllowanceBytes} but the guard enforces ` +
        `${UNDECLARED_CHUNK_ALLOWANCE_BYTES} — policy lives in code ` +
        '(UNDECLARED_CHUNK_ALLOWANCE_BYTES), not in data'
    );
  }
  if (growthToleranceBytes !== CHUNK_GROWTH_TOLERANCE_BYTES) {
    throw new BootBudgetError(
      `baseline "growthToleranceBytes" is ${growthToleranceBytes} but the guard enforces ` +
        `${CHUNK_GROWTH_TOLERANCE_BYTES} — policy lives in code ` +
        '(CHUNK_GROWTH_TOLERANCE_BYTES), not in data'
    );
  }
  return { chunks, defaultAllowanceBytes, growthToleranceBytes };
}

/** Reads and validates the baseline file. A missing baseline fails closed. */
export function loadBaseline(baselinePath) {
  try {
    return parseBaseline(JSON.parse(readFileSync(baselinePath, 'utf8')));
  } catch (error) {
    if (error instanceof BootBudgetError) throw error;
    throw new BootBudgetError(
      `${baselinePath} is missing or unreadable — regenerate with ` +
        '`node scripts/check-boot-budget.mjs --write-baseline`'
    );
  }
}

/**
 * Compares each current boot chunk against its baseline entry. A declared
 * chunk fails only past baseline + its effective tolerance (exact tolerance
 * passes); a chunk with no entry passes only when it fits inside the
 * undeclared allowance, otherwise it fails as undeclared. The allowances
 * come from the guard constants above — the baseline file's policy keys are
 * validated on load (parseBaseline) and never consulted here, so editing the
 * file cannot loosen the gate.
 */
export function evaluateChunkCeilings(currentChunks, baseline) {
  const rows = currentChunks.map(({ name, gzipBytes }) => {
    const baselineBytes = baseline.chunks[name];
    if (baselineBytes === undefined) {
      const ok = gzipBytes <= UNDECLARED_CHUNK_ALLOWANCE_BYTES;
      return {
        name,
        baselineBytes: null,
        currentBytes: gzipBytes,
        deltaBytes: gzipBytes,
        effectiveToleranceBytes: UNDECLARED_CHUNK_ALLOWANCE_BYTES,
        status: ok ? 'new' : 'undeclared',
        ok,
      };
    }
    const effectiveToleranceBytes = effectiveToleranceFor(baselineBytes);
    const deltaBytes = gzipBytes - baselineBytes;
    const ok = gzipBytes <= baselineBytes + effectiveToleranceBytes;
    return { name, baselineBytes, currentBytes: gzipBytes, deltaBytes, effectiveToleranceBytes, status: ok ? 'ok' : 'over', ok };
  });
  const failures = rows.filter((row) => !row.ok);
  return { ok: failures.length === 0, rows, failures };
}

/**
 * Builds the baseline object to write: chunk names sorted for stable diffs,
 * allowances pinned to the guard constants.
 */
export function buildBaseline(namedChunks) {
  const chunks = {};
  for (const { name, gzipBytes } of [...namedChunks].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0
  )) {
    chunks[name] = gzipBytes;
  }
  return {
    _note: BASELINE_NOTE,
    defaultAllowanceBytes: UNDECLARED_CHUNK_ALLOWANCE_BYTES,
    growthToleranceBytes: CHUNK_GROWTH_TOLERANCE_BYTES,
    chunks,
  };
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
  const options = {
    distDir: DEFAULT_DIST_DIR,
    budgetBytes: BOOT_GZIP_BUDGET_BYTES,
    baselinePath: DEFAULT_BASELINE_PATH,
    writeBaseline: false,
  };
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
    } else if (argument.startsWith('--baseline=')) {
      options.baselinePath = resolve(argument.slice('--baseline='.length));
    } else if (argument === '--write-baseline') {
      options.writeBaseline = true;
    } else if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else {
      throw new BootBudgetError(
        `unknown argument "${argument}" (use --dist=<dir>, --budget=<bytes>, --baseline=<path> or --write-baseline)`
      );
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

/**
 * Prints the per-chunk table. `policy` carries the EFFECTIVE allowances (the
 * guard constants from this file), never the baseline file's numbers, so the
 * header cannot claim a tolerance the gate did not enforce. Each row also
 * shows its own effective tolerance, which varies per chunk under the
 * proportional rule.
 */
function printChunkCeilings(ceilings, baselinePath, policy) {
  console.log(
    `chunk ceilings from ${baselinePath} ` +
      `(+${formatBytes(policy.growthToleranceBytes)} growth tolerance cap; ` +
      `undeclared allowance ${formatBytes(policy.defaultAllowanceBytes)}):`
  );
  console.log('   baseline     current       delta   tolerance  status      chunk');
  for (const row of ceilings.rows) {
    const baselineText = row.baselineBytes === null ? '—' : formatBytes(row.baselineBytes);
    const sign = row.deltaBytes >= 0 ? '+' : '-';
    const deltaText = `${sign}${formatBytes(Math.abs(row.deltaBytes))}`;
    console.log(
      `  ${baselineText.padStart(10)}  ${formatBytes(row.currentBytes).padStart(10)}  ` +
        `${deltaText.padStart(10)}  ${formatBytes(row.effectiveToleranceBytes).padStart(9)}  ${row.status.padEnd(10)}  ${row.name}`
    );
  }
}

export function run(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log(
      'usage: node scripts/check-boot-budget.mjs [--dist=<dir>] [--budget=<bytes>] [--baseline=<path>] [--write-baseline]'
    );
    return 0;
  }

  // Refusing here — before any measurement, evaluation, or write — guarantees
  // CI can never refresh the baseline it is supposed to enforce.
  if (options.writeBaseline && process.env.CI === 'true') {
    throw new BootBudgetError(
      '--write-baseline is disabled under CI (CI=true): refresh the baseline locally and land it as a reviewed diff'
    );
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

  // Stable per-chunk identities in largest-first order, matching the report.
  const nameByFile = new Map(mapFilesToStableNames(manifest, files).map((row) => [row.file, row.name]));
  const current = summary.chunks.map((chunk) => {
    const name = nameByFile.get(chunk.path);
    if (name === undefined) {
      throw new BootBudgetError(`no stable name for boot chunk ${chunk.path} — the manifest walk disagrees with itself`);
    }
    return { name, file: chunk.path, gzipBytes: chunk.gzipBytes };
  });

  if (options.writeBaseline) {
    // The allowances the gate actually enforces — the code constants, never
    // the file's numbers.
    const policy = {
      growthToleranceBytes: CHUNK_GROWTH_TOLERANCE_BYTES,
      defaultAllowanceBytes: UNDECLARED_CHUNK_ALLOWANCE_BYTES,
    };
    // Diff against the committed baseline first, so the preview shows what
    // this refresh changes instead of comparing the fresh file to itself
    // (which would print all +0). An existing but unparsable baseline fails
    // closed rather than being silently clobbered.
    const previous = existsSync(options.baselinePath) ? loadBaseline(options.baselinePath) : null;
    const fresh = buildBaseline(current);
    writeFileSync(options.baselinePath, `${JSON.stringify(fresh, null, 2)}\n`);
    const preview = evaluateChunkCeilings(current, fresh);
    printReport(summary, options.budgetBytes, evaluateBudget(summary, options.budgetBytes));
    printChunkCeilings(preview, options.baselinePath, policy);
    if (previous !== null) {
      const raised = current
        .filter(({ name, gzipBytes }) => previous.chunks[name] !== undefined && gzipBytes > previous.chunks[name])
        .map(({ name, gzipBytes }) => ({ name, oldBytes: previous.chunks[name], newBytes: gzipBytes }))
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
      for (const entry of raised) {
        console.log(
          `${entry.name}: ${formatBytes(entry.oldBytes)} -> ${formatBytes(entry.newBytes)} ` +
            `(+${formatBytes(entry.newBytes - entry.oldBytes)})`
        );
      }
      console.log(`raised ceilings: ${raised.length} chunk(s)`);
      const removed = Object.keys(previous.chunks)
        .filter((name) => !(name in fresh.chunks))
        .sort();
      for (const name of removed) {
        console.log(`removed from baseline: ${name} (was ${formatBytes(previous.chunks[name])})`);
      }
      if (removed.length > 0) console.log(`removed chunks: ${removed.length} chunk(s)`);
    } else {
      console.log(`no previous baseline at ${options.baselinePath} — wrote a fresh one`);
    }
    console.log(`wrote baseline: ${current.length} chunks -> ${options.baselinePath} (explicit refresh, not a pass)`);
    return 0;
  }

  const baseline = loadBaseline(options.baselinePath);
  const ceilings = evaluateChunkCeilings(current, baseline);
  const verdict = evaluateBudget(summary, options.budgetBytes);
  // Effective allowances, from code — the printer must show what the gate
  // enforced, not what the file claimed.
  const policy = {
    growthToleranceBytes: CHUNK_GROWTH_TOLERANCE_BYTES,
    defaultAllowanceBytes: UNDECLARED_CHUNK_ALLOWANCE_BYTES,
  };
  printReport(summary, options.budgetBytes, verdict);
  printChunkCeilings(ceilings, options.baselinePath, policy);

  if (!verdict.ok) {
    console.error(
      `FAIL: boot closure is ${formatBytes(verdict.overBy)} over budget. ` +
        'Something heavy re-entered the pre-paint graph — check the entry module\'s awaited imports ' +
        '(src/main.tsx), the firebase vendor chunk, or a lazy page that became a static import.'
    );
    return 1;
  }

  if (!ceilings.ok) {
    const details = ceilings.failures
      .map((failure) =>
        failure.status === 'undeclared'
          ? `"${failure.name}" is new to the boot path at ${formatBytes(failure.currentBytes)} gzip ` +
            `(undeclared allowance ${formatBytes(UNDECLARED_CHUNK_ALLOWANCE_BYTES)})`
          : `"${failure.name}" is ${formatBytes(failure.currentBytes - failure.baselineBytes)} over its ` +
            `baseline ceiling (${formatBytes(failure.baselineBytes)} + ${formatBytes(failure.effectiveToleranceBytes)} tolerance)`
      )
      .join('; ');
    console.error(
      `FAIL: per-chunk ceiling exceeded for ${ceilings.failures.length} chunk(s): ${details}. ` +
        'Shrink the chunk or move it off the pre-paint path — raising a ceiling needs a PR justification.'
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
