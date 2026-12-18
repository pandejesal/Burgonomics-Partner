import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_PATH = fileURLToPath(new URL('./prepare-simulator-config.mjs', import.meta.url));
const SIMULATOR_ENV = { GITHUB_ACTIONS: 'true', RUNNER_OS: 'macOS', CI_SIMULATOR_ONLY: 'true' };

/** A throwaway directory shaped like a checkout (the plist path must exist). */
function fixtureDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'partner-ios-fixture-'));
  mkdirSync(path.join(dir, 'ios/App/App'), { recursive: true });
  return dir;
}

function runFixture(dir, env) {
  return spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('compile fixture uses a nonfunctional but native-SDK-valid API key shape', () => {
  const dir = fixtureDir();
  try {
    const result = runFixture(dir, SIMULATOR_ENV);
    assert.equal(result.status, 0, result.stderr);
    const plist = readFileSync(path.join(dir, 'ios/App/App/GoogleService-Info.plist'), 'utf8');
    const key = plist.match(/<key>API_KEY<\/key><string>([^<]+)<\/string>/)?.[1];
    assert.match(key, /^A[\w-]{38}$/);
    assert.match(plist, /<string>ci-simulator<\/string>/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W10-R4-F9: the fixture used to be written at import time, so merely importing
// this module for a guard test clobbered `.env` in the current directory.
test('importing the fixture module writes nothing (no import-time side effects)', () => {
  const dir = fixtureDir();
  try {
    const importer = path.join(dir, 'import-only.mjs');
    writeFileSync(importer, `import ${JSON.stringify(pathToFileURL(SCRIPT_PATH).href)};\n`);
    const result = spawnSync(process.execPath, [importer], {
      cwd: dir,
      encoding: 'utf8',
      // Deliberately NOT the CI lane env: importing is not running the lane, so
      // an import must neither write nor require GITHUB_ACTIONS/RUNNER_OS.
      env: { ...process.env, GITHUB_ACTIONS: '', RUNNER_OS: '', CI_SIMULATOR_ONLY: '' },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    for (const relative of ['.env', '.env.staging', 'ios/App/App/GoogleService-Info.plist']) {
      assert.equal(existsSync(path.join(dir, relative)), false, `importing wrote ${relative}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the CLI still refuses to run outside the explicit macOS CI lane and writes nothing', () => {
  const dir = fixtureDir();
  try {
    for (const env of [
      { GITHUB_ACTIONS: '', RUNNER_OS: 'macOS', CI_SIMULATOR_ONLY: 'true' },
      { GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', CI_SIMULATOR_ONLY: 'true' },
      { GITHUB_ACTIONS: 'true', RUNNER_OS: 'macOS', CI_SIMULATOR_ONLY: '' },
    ]) {
      const result = runFixture(dir, env);
      assert.equal(result.status, 1, JSON.stringify(env));
      assert.match(result.stderr, /restricted to the explicit GitHub macOS simulator lane/);
      for (const relative of ['.env', '.env.staging', 'ios/App/App/GoogleService-Info.plist']) {
        assert.equal(existsSync(path.join(dir, relative)), false, `${relative} written despite refusal`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('generated fixture files are owner-only where the platform honours POSIX modes', () => {
  const dir = fixtureDir();
  try {
    // Pre-create the committed-shape file with permissive bits: writeFileSync's
    // `mode` only applies on creation, so an overwrite must still end at 0600.
    writeFileSync(path.join(dir, '.env.staging'), 'STALE=1\n', { mode: 0o644 });
    const result = runFixture(dir, SIMULATOR_ENV);
    assert.equal(result.status, 0, result.stderr);
    const written = ['.env', '.env.staging', 'ios/App/App/GoogleService-Info.plist'];
    for (const relative of written) {
      const file = path.join(dir, relative);
      assert.ok(existsSync(file), `${relative} was not written`);
      if (process.platform === 'win32') {
        // NTFS has no POSIX permission bits; Node only maps the read-only
        // attribute. The intent is pinned by the source assertion below.
        continue;
      }
      assert.equal(statSync(file).mode & 0o777, 0o600, `${relative} is not 0600`);
    }
    const source = readFileSync(SCRIPT_PATH, 'utf8');
    assert.match(source, /const FIXTURE_FILE_MODE = 0o600;/);
    assert.match(source, /mode: FIXTURE_FILE_MODE/);
    assert.match(source, /chmodSync\(target, FIXTURE_FILE_MODE\)/, 'mode-only creation is not enough for an existing file');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
