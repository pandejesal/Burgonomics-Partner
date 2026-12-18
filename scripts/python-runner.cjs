'use strict';
// One rule for every host-dependent Python probe in the guard suites
// (W9-R4-F5, 2026-12-18).
//
// The workflows invoke `python3` — ci.yml runs `python3 -m unittest` and every
// approval preflight is a `python3 - <<'PY'` block, which is what ubuntu-latest
// provides. The guard suites used bare `python`, so they either skipped on a
// host without that alias or exercised a different interpreter than CI. Resolve
// `python3` first, then `python` for developer machines that only ship the
// second name. When neither answers, callers must FAIL: a skipped guard is
// indistinguishable from a passing one in the CI log unless somebody reads it.
const { spawnSync } = require('node:child_process');

const PYTHON_CANDIDATES = Object.freeze(['python3', 'python']);

/** First interpreter on PATH that answers `--version`, or null when none does. */
function resolvePythonInterpreter() {
  for (const candidate of PYTHON_CANDIDATES) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

/** The resolved interpreter, or a throw that names what was tried and why. */
function requirePythonInterpreter() {
  const interpreter = resolvePythonInterpreter();
  if (!interpreter) {
    throw new Error(
      `no Python interpreter on PATH (tried ${PYTHON_CANDIDATES.join(', ')}); ` +
        'the CI lanes run python3, so install it instead of letting this guard skip',
    );
  }
  return interpreter;
}

module.exports = { PYTHON_CANDIDATES, requirePythonInterpreter, resolvePythonInterpreter };
