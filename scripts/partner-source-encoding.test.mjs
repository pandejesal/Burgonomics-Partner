// partner-source-encoding.test.mjs — mojibake guard for the partner app source.
//
// W10-R3-F9 was a real defect: a page rendered "STREAM FAILED â€¢ ..." because
// UTF-8 punctuation had been double-encoded (UTF-8 bytes read as Windows-1252,
// then saved as UTF-8). Em dashes, bullets and emoji survive review because the
// code still compiles and the test suite still passes; only a human reading the
// screen notices. This guard fails on the byte patterns that double-encoding
// produces, so a fix cannot silently regress.
//
// It is deliberately narrow: legitimate UTF-8 (₹, —, ’, •, é, ×, °) is expected
// and passes. Only the classic mojibake sequences fail.
//
// W11-F6: the defect survived outside src/ too (a tests/ suite carried
// double-encoded arrows and dashes). The scan now covers tests/ and scripts/
// as well; this guard's own file is the one exception, because it must contain
// the broken sequences as detector fixtures.
//
// Run:  node --test scripts/partner-source-encoding.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_ROOT = path.join(APP_ROOT, 'src');
const TESTS_ROOT = path.join(APP_ROOT, 'tests');
const SCRIPTS_ROOT = path.join(APP_ROOT, 'scripts');
/** This guard's fixtures are mojibake on purpose; it is the only excluded file. */
const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const TEXT_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.scss', '.json', '.html', '.md', '.txt'];

/**
 * Double-encoded UTF-8 leaves one of these shapes behind:
 *  - U+FFFD: the decoder already gave up (irreversible, always a defect)
 *  - "Ã" / "Â" / "ï" followed by a Latin-1 byte: UTF-8 read as Windows-1252
 *  - "â€...": the em dash / quote / bullet family, by far the most common
 *  - "ðŸ...": emoji encoded as UTF-8, decoded as Windows-1252
 * A single Latin-1 letter alone (é, ã) is legitimate text and does not match.
 */
const MOJIBAKE_PATTERNS = [
  { name: 'U+FFFD replacement character', pattern: /\uFFFD/ },
  { name: 'Ã + Latin-1 byte', pattern: /Ã[\u0080-\u00BF]/ },
  { name: 'Â + Latin-1 byte', pattern: /Â[\u0080-\u00BF\u00A0]/ },
  {
    name: 'â + Windows-1252 punctuation (â€¢, â€”, â‚¹, â€œ)',
    pattern: /â[\u0080-\u00BF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u2122]/,
  },
  { name: 'ðŸ sequence', pattern: /ðŸ/ },
  { name: 'ï¿½ sequence', pattern: /ï¿½/ },
  { name: 'â„¢ sequence', pattern: /â„¢/ },
  { name: 'Ã¢â‚¬ sequence', pattern: /Ã¢â‚¬/ },
];

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return TEXT_EXTENSIONS.includes(path.extname(entry).toLowerCase()) ? [full] : [];
  });
}

/** Every mojibake hit under `dir`, as `relative:line: pattern — snippet`. */
function findMojibake(dir, { exclude = new Set() } = {}) {
  const hits = [];
  for (const file of walk(dir)) {
    if (exclude.has(path.resolve(file))) continue;
    const relative = path.relative(APP_ROOT, file);
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const { name, pattern } of MOJIBAKE_PATTERNS) {
        if (pattern.test(line)) {
          hits.push(`${relative}:${index + 1}: ${name} — ${line.trim().slice(0, 160)}`);
        }
      }
    });
  }
  return hits;
}

test('the detector flags double-encoded text but not legitimate UTF-8', () => {
  const clean = '₹1,299 — 20% off • “quoted” customer’s note; café × 2; 25°C';
  for (const { pattern } of MOJIBAKE_PATTERNS) {
    assert.doesNotMatch(clean, pattern, 'legitimate UTF-8 must not be reported as mojibake');
  }
  const broken = [
    'STREAM FAILED â€¢ Webhook error', // bullet
    'earnings â€” before refunds', // em dash
    'price â‚¹1299', // rupee
    'note \uFFFD corrupted', // replacement character
    'emoji ðŸ”¥ alert', // fire emoji
    'quote â€™tis', // right single quote
  ];
  for (const line of broken) {
    assert.ok(
      MOJIBAKE_PATTERNS.some(({ pattern }) => pattern.test(line)),
      `the detector must flag: ${line}`,
    );
  }
});

test('partner src/ carries no mojibake sequences', () => {
  assert.ok(existsSync(SOURCE_ROOT), 'src/ is missing — refusing to pass a scan that read nothing');
  const files = walk(SOURCE_ROOT);
  assert.ok(files.length > 100, `the scan found only ${files.length} source files; refusing a vacuous pass`);
  const hits = findMojibake(SOURCE_ROOT);
  assert.deepEqual(
    hits,
    [],
    'mojibake in src/: re-save the file as UTF-8 (fix the text, do not just hide the sequence):\n  ' +
      hits.join('\n  '),
  );
});

test('partner tests/ carries no mojibake sequences', () => {
  assert.ok(existsSync(TESTS_ROOT), 'tests/ is missing — refusing to pass a scan that read nothing');
  const files = walk(TESTS_ROOT);
  assert.ok(files.length > 200, `the scan found only ${files.length} test files; refusing a vacuous pass`);
  const hits = findMojibake(TESTS_ROOT);
  assert.deepEqual(
    hits,
    [],
    'mojibake in tests/: re-save the file as UTF-8 (fix the text, do not just hide the sequence):\n  ' +
      hits.join('\n  '),
  );
});

test('partner scripts/ carries no mojibake sequences (this guard excepted)', () => {
  assert.ok(existsSync(SCRIPTS_ROOT), 'scripts/ is missing — refusing to pass a scan that read nothing');
  const files = walk(SCRIPTS_ROOT);
  assert.ok(files.length >= 20, `the scan found only ${files.length} script files; refusing a vacuous pass`);
  const hits = findMojibake(SCRIPTS_ROOT, { exclude: new Set([SELF_PATH]) });
  assert.deepEqual(
    hits,
    [],
    'mojibake in scripts/: re-save the file as UTF-8 (fix the text, do not just hide the sequence):\n  ' +
      hits.join('\n  '),
  );
});
