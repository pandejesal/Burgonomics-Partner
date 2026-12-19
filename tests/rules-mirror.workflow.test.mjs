// rules-mirror.workflow.test.mjs — proves the partner CI mirror guard is wired and works.
//
// Charter: no network, no build, no credentials. The workflow assertions parse
// ci.yml statically; the script tests spawn the comparator against temp files;
// the repo-sanity test compares the tracked mirror with a local monorepo
// checkout when one is present and skips otherwise.
//
// Run: node --test tests/rules-mirror.workflow.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
const PACKAGE_JSON = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const SCRIPT = join(REPO_ROOT, 'scripts', 'check-rules-mirror.mjs');
const MIRROR = join(REPO_ROOT, 'firestore.rules');

const EXACT_RUN = 'node scripts/check-rules-mirror.mjs .backend/firestore.rules firestore.rules';

function loadWorkflow() {
  const doc = yaml.load(readFileSync(WORKFLOW, 'utf8'));
  assert.ok(doc && doc.jobs, 'ci.yml must parse with a jobs block');
  return doc;
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function hash8Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rules-mirror-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------
// (a) CI contract — the guard must run on every push/PR and must fail hard.
// ---------------------------------------------------------------------------

test('ci.yml: rules-mirror job has least privilege and a hard-failing runner', () => {
  const job = loadWorkflow().jobs['rules-mirror'];
  assert.ok(job, 'the rules-mirror job must exist in ci.yml');
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.deepEqual(job.permissions, { contents: 'read' });
  assert.equal(job['continue-on-error'], undefined, 'a stale mirror must fail CI, not warn');
});

test('ci.yml: rules-mirror checks out this repo and backend main read-only', () => {
  const job = loadWorkflow().jobs['rules-mirror'];
  assert.ok(job, 'the rules-mirror job must exist in ci.yml');
  const steps = Array.isArray(job.steps) ? job.steps : [];

  const checkouts = steps.filter((step) =>
    String(step.uses || '').startsWith('actions/checkout@')
  );
  assert.equal(checkouts.length, 2, 'expected exactly two checkouts: this repo and the backend');

  const self = checkouts.find((step) => !step.with || !step.with.repository);
  const backend = checkouts.find((step) => step.with?.repository === 'pandejesal/Burgonomics');
  assert.ok(self, 'the first checkout must be this repository');
  assert.ok(backend, 'a checkout of pandejesal/Burgonomics must exist');
  assert.equal(backend.with.ref, 'main', 'the canonical rules come from backend main, not a pin');
  assert.equal(backend.with.path, '.backend', 'the backend must land in its own workspace path');
  assert.equal(
    backend.with['persist-credentials'], false,
    'the read-only backend checkout must not persist credentials'
  );
  assert.equal(
    self.with?.['persist-credentials'], false,
    'the own-repo checkout must not persist credentials either'
  );
  assert.ok(steps.indexOf(self) < steps.indexOf(backend), 'backend must be checked out after this repo');
});

test('ci.yml: rules-mirror runs the exact comparator command with Node 22 and no soft failure', () => {
  const job = loadWorkflow().jobs['rules-mirror'];
  assert.ok(job, 'the rules-mirror job must exist in ci.yml');
  const steps = Array.isArray(job.steps) ? job.steps : [];

  const setupNode = steps.find((step) => String(step.uses || '').startsWith('actions/setup-node@'));
  assert.ok(setupNode, 'Node 22 must be set up explicitly');
  assert.equal(String(setupNode.with?.['node-version']), '22');
  assert.equal(setupNode.with?.cache, undefined, 'the comparator needs no npm cache');

  const compare = steps.find((step) => String(step.run || '').includes('check-rules-mirror.mjs'));
  assert.ok(compare, 'the comparator step must exist');
  assert.equal(compare.run, EXACT_RUN, 'the run command must be byte-exact');
  assert.equal(compare['continue-on-error'], undefined, 'the comparison must fail the job');

  const backend = steps.find((step) => step.with?.repository === 'pandejesal/Burgonomics');
  assert.ok(backend, 'backend checkout must exist');
  assert.ok(steps.indexOf(backend) < steps.indexOf(compare), 'compare must run after the backend checkout');
});

test('ci.yml: the workflow test is wired into CI and exposed as an npm script', () => {
  const web = loadWorkflow().jobs.web;
  assert.ok(web, 'the web job must exist');
  const staticGuards = (web.steps || []).find((step) => /node --test/.test(String(step.run || '')));
  assert.ok(staticGuards, 'the existing node --test step must still exist');
  assert.match(
    staticGuards.run,
    /tests\/rules-mirror\.workflow\.test\.mjs/,
    'the mirror workflow test must run in CI'
  );
  assert.equal(
    PACKAGE_JSON.scripts?.['test:rules-mirror'],
    'node --test tests/rules-mirror.workflow.test.mjs',
    'npm run test:rules-mirror must run this exact suite'
  );
});

// ---------------------------------------------------------------------------
// (b) Comparator unit tests — real child processes, real exit codes.
// ---------------------------------------------------------------------------

test('script: identical files exit 0 and print MATCH with the shared hash8', (t) => {
  const dir = tempDir(t);
  const candidate = join(dir, 'canonical.rules');
  const mirror = join(dir, 'mirror.rules');
  const body = "rules_version = '2';\nmatch /order_ratings { allow read: if true; }\n";
  writeFileSync(candidate, body);
  writeFileSync(mirror, body);

  const result = runCli([candidate, mirror]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.stdout.trim(), `rules mirror: MATCH ${hash8Of(body)}`);
  assert.equal(result.stderr, '');
});

test('script: differing files exit 1 and print both paths and both hash8s', (t) => {
  const dir = tempDir(t);
  const candidate = join(dir, 'canonical.rules');
  const mirror = join(dir, 'mirror.rules');
  const candidateBody = "rules_version = '2';\nmatch /order_ratings { allow read: if true; }\n";
  const mirrorBody = "rules_version = '2';\nmatch /orders { allow read: if true; }\n";
  writeFileSync(candidate, candidateBody);
  writeFileSync(mirror, mirrorBody);

  const candidateHash = hash8Of(candidateBody);
  const mirrorHash = hash8Of(mirrorBody);
  assert.notEqual(candidateHash, mirrorHash, 'fixture must actually differ');

  const result = runCli([candidate, mirror]);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  const output = `${result.stdout}${result.stderr}`;
  assert.ok(output.includes(candidate), `candidate path missing from: ${output}`);
  assert.ok(output.includes(mirror), `mirror path missing from: ${output}`);
  assert.ok(output.includes(candidateHash), `candidate hash8 missing from: ${output}`);
  assert.ok(output.includes(mirrorHash), `mirror hash8 missing from: ${output}`);
  assert.match(output, /pandejesal\/Burgonomics/, 'must name the canonical repository');
  assert.match(output, /re-sync/i, 'must tell the reader to re-sync the mirror');
});

test('script: a one-byte corruption of the tracked mirror exits 1', (t) => {
  const dir = tempDir(t);
  const corrupted = join(dir, 'corrupted.rules');
  const original = readFileSync(MIRROR);
  writeFileSync(corrupted, Buffer.concat([original, Buffer.from('\n// drift\n')]));

  const result = runCli([MIRROR, corrupted]);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.ok(result.stdout.includes(hash8Of(original)), 'must report the unmodified hash8');
  assert.ok(result.stdout.includes(hash8Of(readFileSync(corrupted))), 'must report the corrupted hash8');
});

test('script: missing or unreadable files exit 2, never a match', (t) => {
  const dir = tempDir(t);
  const present = join(dir, 'present.rules');
  const missing = join(dir, 'no-such.rules');
  writeFileSync(present, 'rules_version = \'2\';\n');

  for (const args of [[present, missing], [missing, present], []]) {
    const result = runCli(args);
    assert.equal(result.status, 2, `args ${args.join(', ')} must be an input error`);
    assert.doesNotMatch(result.stdout, /MATCH/, 'an unusable comparison must never print MATCH');
    assert.match(`${result.stdout}${result.stderr}`, /missing or unreadable|usage:/);
  }
});

// ---------------------------------------------------------------------------
// (c) Repo sanity — local parity whenever a sibling monorepo is available.
// ---------------------------------------------------------------------------

test('repo sanity: tracked mirror equals the monorepo canonical when a sibling checkout exists', (t) => {
  // A normal partner checkout sits beside the monorepo root; this worktree sits
  // under .swarm-worktrees/, one level deeper. A checkout named Burgonomics is
  // the layout used when the worktree is created next to a separate clone.
  const candidates = [
    resolve(REPO_ROOT, '..', 'firestore.rules'),
    resolve(REPO_ROOT, '..', '..', 'firestore.rules'),
    resolve(REPO_ROOT, '..', 'Burgonomics', 'firestore.rules'),
  ];
  const canonical = candidates.find((path) => existsSync(path));
  if (!canonical) {
    t.skip('no sibling monorepo firestore.rules found — local parity not verified');
    return;
  }
  assert.ok(
    readFileSync(canonical).equals(readFileSync(MIRROR)),
    `${MIRROR} drifted from ${canonical} — re-sync the mirror from the canonical file`
  );
});

// ---------------------------------------------------------------------------
// (d) Workflow contract — every action is its reviewed full SHA for the
// commented major, never a mutable tag. Shape alone is not enough: a plausible
// 40-hex string from an unreviewed action or major must fail.
// ---------------------------------------------------------------------------

// Resolved against the live tags. Two majors coexist for checkout/setup-node/
// upload-artifact: the CI lanes use v4, the iOS lanes use newer majors.
const APPROVED_PINNED_ACTIONS = {
  'actions/checkout': {
    v4: '11d5960a326750d5838078e36cf38b85af677262',
    v7: '3d3c42e5aac5ba805825da76410c181273ba90b1',
  },
  'actions/setup-node': {
    v4: '49933ea5288caeca8642d1e84afbd3f7d6820020',
    v7: '949feb2413d6458794dcd2491c4babbbce0c15c1',
  },
  'actions/setup-java': {
    v4: 'cf277c60eb25467037889841efdb72551f06f6c3',
  },
  'actions/upload-artifact': {
    v4: 'ea165f8d65b6e75b540449e92b4886f43607fa02',
    v7: 'cf430e030ddbb5b0abf93d22962f4752f3646cd9',
  },
  'actions/download-artifact': {
    v8: '9000827ccba6bdab643e8b6fd33ac0654aef8333',
  },
  'gitleaks/gitleaks-action': {
    // W17-R4-03: v3.0.0 tag commit, the node24 release (v2.3.9 declared
    // node20, which GitHub removed from its runners). Verified:
    // `git ls-remote --tags https://github.com/gitleaks/gitleaks-action`
    // -> e0c47f4f... for refs/tags/v3 and refs/tags/v3.0.0, and the GitHub API
    // ref endpoint reports object type commit; action.yml at that commit
    // declares `runs: using: node24`.
    v3: 'e0c47f4f8be36e29cdc102c57e68cb5cbf0e8d1e',
  },
};

const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows');
const KNOWN_WORKFLOWS = [
  'ci.yml', 'ios-build.yml', 'ios-distribution.yml', 'ios-unsigned-ipa.yml',
];

/** Parsed `uses:` lines from one workflow, with file/line for actionable failures. */
function workflowUses(file) {
  const lines = readFileSync(join(WORKFLOWS_DIR, file), 'utf8').split(/\r?\n/);
  return lines.flatMap((text, index) => {
    const match = text.match(/^\s*(?:-\s+)?uses:\s*(\S+)/);
    return match ? [{ file, line: index + 1, ref: match[1], text }] : [];
  });
}

test('workflows: every uses: is the reviewed SHA for its commented major, no mutable tag', () => {
  const files = readdirSync(WORKFLOWS_DIR).filter((name) => /\.ya?ml$/.test(name)).sort();
  for (const name of KNOWN_WORKFLOWS) {
    assert.ok(files.includes(name), `${name} missing — the contract must cover every workflow`);
  }

  const entries = files.flatMap(workflowUses);
  assert.ok(entries.length > 0, 'no uses: entries found — the contract must not pass vacuously');
  // Each known workflow must contribute an entry; an unread file must not slip through.
  for (const name of KNOWN_WORKFLOWS) {
    assert.ok(
      entries.some((entry) => entry.file === name),
      `${name} contributed no uses: entry — the scan is not covering it`
    );
  }

  for (const { file, line, ref, text } of entries) {
    const where = `${file}:${line}`;
    assert.doesNotMatch(ref, /@v\d/i, `${where}: mutable version tag remains (${ref})`);
    const parsed = ref.match(/^([^\s@]+)@([0-9a-f]{40})$/);
    assert.ok(parsed, `${where}: uses must be owner/repo@<40-hex SHA>, got ${ref}`);
    const [, action, sha] = parsed;

    assert.ok(
      Object.hasOwn(APPROVED_PINNED_ACTIONS, action),
      `${where}: ${action} is not an approved action`
    );
    const comment = text.match(/#\s*(v\d+)\s*$/);
    assert.ok(comment, `${where}: a pinned use needs a trailing "# vN" comment: ${text.trim()}`);
    const major = comment[1];
    const versions = APPROVED_PINNED_ACTIONS[action];
    assert.ok(
      Object.hasOwn(versions, major),
      `${where}: ${major} is not an approved major for ${action}`
    );
    assert.equal(
      versions[major], sha,
      `${where}: ${action} must be pinned to ${versions[major]} for ${major}, got ${sha}`
    );
  }
});
