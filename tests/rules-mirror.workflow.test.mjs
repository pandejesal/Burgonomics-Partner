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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
