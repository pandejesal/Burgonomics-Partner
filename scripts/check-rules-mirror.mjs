#!/usr/bin/env node
// check-rules-mirror.mjs — proves this repo's firestore.rules mirror is byte-identical
// to the canonical file in pandejesal/Burgonomics (the only copy Firebase deploys).
//
// Charter: no network, no credentials, no build. Read two files, hash their bytes,
// compare. CI checks out backend `main` read-only into `.backend` and passes that
// checkout's file as <candidate>, with our tracked mirror as <mirror>.
//
// Exit codes:
//   0  identical — `rules mirror: MATCH <hash8>`
//   1  different — both paths + hash8s are printed and the mirror must be re-synced
//   2  a path is missing/unreadable, or the argument count is wrong
//
// Usage: node scripts/check-rules-mirror.mjs <candidate> <mirror>

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Raised when the comparison cannot be performed at all. */
export class RulesMirrorError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RulesMirrorError';
  }
}

/** SHA-256 of a file's raw bytes, lower-case hex. Bytes, not text: no encoding guess. */
export function hashFile(path) {
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    throw new RulesMirrorError(
      `${path} is missing or unreadable (${error.code || error.message})`
    );
  }
  return createHash('sha256').update(bytes).digest('hex');
}

/** Short, readable form used in the verdict and in CI logs. */
export function hash8(hash) {
  return hash.slice(0, 8);
}

export function run(argv = process.argv.slice(2)) {
  if (argv.length !== 2) {
    throw new RulesMirrorError(
      'usage: node scripts/check-rules-mirror.mjs <candidate> <mirror>'
    );
  }

  const [candidate, mirror] = argv;
  const candidateHash = hashFile(candidate);
  const mirrorHash = hashFile(mirror);

  if (candidateHash === mirrorHash) {
    console.log(`rules mirror: MATCH ${hash8(candidateHash)}`);
    return 0;
  }

  // A mismatch is the point of this guard: name both files and both hashes so a
  // failed CI run says exactly what drifted without re-running anything locally.
  console.log('rules mirror: MISMATCH');
  console.log(`  candidate: ${candidate}  ${hash8(candidateHash)}`);
  console.log(`  mirror:    ${mirror}  ${hash8(mirrorHash)}`);
  console.log(
    'The canonical firestore.rules lives in pandejesal/Burgonomics; ' +
      're-sync this mirror from that file and commit the result.'
  );
  return 1;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    process.exitCode = run();
  } catch (error) {
    if (!(error instanceof RulesMirrorError)) throw error;
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
