import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveCandidate,
  parseVersionProperties,
  bumpVersionProperties,
  bumpPbxproj,
  bumpAndroid,
  bumpIos,
  bumpPackageVersion,
  committedVersionName,
} from "./bump-release-version.mjs";

test("deterministic candidate is committed + 1 + offset", () => {
  assert.equal(resolveCandidate(1), 2);
  assert.equal(resolveCandidate(1, { offset: 0 }), 2);
  assert.equal(resolveCandidate(41, { offset: 3 }), 45);
});

// W5-R4-F1: the reason the workflow documents an explicit offset. The bump is
// never committed, so two dispatches from the SAME commit (serialised by the
// job-level concurrency group, not made distinct by it) both read the same
// committed value and both derive the same candidate. Only version_offset > 0
// separates them; concurrency alone does not.
test("same committed value + offset 0 yields the same candidate on every run", () => {
  const committed = 41;
  assert.equal(resolveCandidate(committed), resolveCandidate(committed));
  assert.equal(resolveCandidate(committed), 42, "the first run mints committed + 1");
  assert.equal(
    resolveCandidate(committed, { offset: 0 }),
    resolveCandidate(committed, { offset: 0 }),
    "a serialised second dispatch from the same commit must still produce the same candidate",
  );
  // The documented escape hatch: an explicit positive offset.
  assert.equal(resolveCandidate(committed, { offset: 1 }), 43);
  assert.notEqual(
    resolveCandidate(committed, { offset: 0 }),
    resolveCandidate(committed, { offset: 1 }),
    "offset > 0 must be what makes a repeat release from the same commit distinct",
  );
});

test("explicit candidate must strictly increase the committed value", () => {
  assert.equal(resolveCandidate(7, { explicit: "9" }), 9);
  assert.throws(() => resolveCandidate(7, { explicit: "7" }), /duplicate or backwards/);
  assert.throws(() => resolveCandidate(7, { explicit: "3" }), /duplicate or backwards/);
  assert.throws(() => resolveCandidate(7, { explicit: "x" }), /RELEASE_VERSION_CODE/);
});

test("negative or fractional offsets are refused", () => {
  assert.throws(() => resolveCandidate(1, { offset: -1 }), /non-negative/);
  assert.throws(() => resolveCandidate(1, { offset: 1.5 }), /non-negative/);
});

test("android bump rewrites version.properties in place", () => {
  const text = "# comment\nVERSION_CODE=3\nVERSION_NAME=1.2.3\n";
  const props = parseVersionProperties(text);
  assert.equal(props.VERSION_CODE, "3");
  const out = bumpVersionProperties(text, { code: 4, name: "1.2.3" });
  assert.match(out, /VERSION_CODE=4/);
  assert.match(out, /VERSION_NAME=1\.2\.3/);
  assert.match(out, /# comment/);
});

test("bumpAndroid refuses a duplicate explicit code end-to-end (in-memory io)", () => {
  const manifest = '{\n  "name": "burgonomics-partner",\n  "version": "1.0.0"\n}\n';
  const files = new Map([
    ["android/version.properties", "VERSION_CODE=5\nVERSION_NAME=1.2.0\n"],
    ["package.json", manifest],
  ]);
  const io = { read: (p) => files.get(p), write: (p, s) => files.set(p, s) };
  assert.throws(() => bumpAndroid({ RELEASE_VERSION_CODE: "5" }, io), /duplicate or backwards/);
  const got = bumpAndroid({}, io);
  assert.deepEqual(got, { VERSION_CODE: 6, VERSION_NAME: "1.2.0" });
  assert.match(files.get("android/version.properties"), /VERSION_CODE=6/);
  // W6-R4-F4: a bump must not leave package.json claiming an older release.
  assert.equal(JSON.parse(files.get("package.json")).version, "1.2.0");
});

// W8-R4-F1: a missing VERSION_NAME was filled in as 1.0.0, so a version.properties
// that had lost the key produced a marketing version nobody chose -- and the write
// re-added the key, which left android/app/build.gradle's fail-closed check looking
// at a complete file. A missing or malformed key must throw and name the file.
test("bumpAndroid refuses a version.properties without VERSION_NAME instead of minting 1.0.0", () => {
  const manifest = '{\n  "name": "burgonomics-partner",\n  "version": "1.0.0"\n}\n';
  const files = new Map([
    ["android/version.properties", "VERSION_CODE=5\n"],
    ["package.json", manifest],
  ]);
  const io = { read: (p) => files.get(p), write: (p, s) => files.set(p, s) };
  assert.throws(
    () => bumpAndroid({}, io),
    /android\/version\.properties is missing VERSION_NAME/,
    "a missing key must throw, naming android/version.properties",
  );
  // Nothing may be written when the file cannot be resolved.
  assert.equal(files.get("android/version.properties"), "VERSION_CODE=5\n");
  assert.equal(files.get("package.json"), manifest);

  const malformed = new Map([
    ["android/version.properties", "VERSION_CODE=5\nVERSION_NAME=1.0\n"],
    ["package.json", manifest],
  ]);
  assert.throws(
    () => bumpAndroid({}, { read: (p) => malformed.get(p), write: (p, s) => malformed.set(p, s) }),
    /android\/version\.properties has VERSION_NAME="1\.0"; it must be X\.Y\.Z/,
    "a malformed key must also name the file",
  );

  // The documented repair path: an explicit marketing version rewrites the key.
  const repaired = new Map([
    ["android/version.properties", "VERSION_CODE=5\n"],
    ["package.json", manifest],
  ]);
  const got = bumpAndroid(
    { RELEASE_VERSION_NAME: "2.0.0" },
    { read: (p) => repaired.get(p), write: (p, s) => repaired.set(p, s) },
  );
  assert.deepEqual(got, { VERSION_CODE: 6, VERSION_NAME: "2.0.0" });
  assert.match(repaired.get("android/version.properties"), /VERSION_NAME=2\.0\.0/);
  assert.equal(JSON.parse(repaired.get("package.json")).version, "2.0.0");
});

test("committedVersionName accepts only a committed X.Y.Z", () => {
  assert.equal(committedVersionName({ VERSION_NAME: "1.4.2" }), "1.4.2");
  assert.equal(committedVersionName({ VERSION_NAME: " 1.4.2 " }), "1.4.2");
  assert.throws(() => committedVersionName({}), /is missing VERSION_NAME/);
  assert.throws(() => committedVersionName({ VERSION_NAME: "   " }), /is missing VERSION_NAME/);
  assert.throws(() => committedVersionName({ VERSION_NAME: "1.4" }), /must be X\.Y\.Z/);
  // Custom file name is threaded through both errors.
  assert.throws(() => committedVersionName({}, "some/version.properties"), /^.*some\/version\.properties is missing/);
});

test("bumpPackageVersion rewrites only the top-level version field", () => {
  const text = '{\n  "name": "burgonomics-partner",\n  "version": "1.0.0",\n  "description": "\\"version\\": \\"9.9.9\\""\n}\n';
  const out = bumpPackageVersion(text, "1.0.1");
  assert.equal(JSON.parse(out).version, "1.0.1");
  assert.match(out, /"name": "burgonomics-partner"/);
  assert.throws(() => bumpPackageVersion('{"name": "x"}', "1.0.1"), /no top-level version field/);
  assert.throws(() => bumpPackageVersion(text, "1.0"), /X\.Y\.Z/);
});

test("bumpIos syncs package.json only when an explicit marketing version is supplied", () => {
  const manifest = '{\n  "name": "burgonomics-partner",\n  "version": "1.0.0"\n}\n';
  const files = new Map([
    ["ios/App/App.xcodeproj/project.pbxproj", pbxFixture],
    ["package.json", manifest],
  ]);
  const io = { read: (p) => files.get(p), write: (p, s) => files.set(p, s) };
  bumpIos({}, io);
  assert.equal(JSON.parse(files.get("package.json")).version, "1.0.0");
  bumpIos({ RELEASE_VERSION_NAME: "1.1.0", RELEASE_VERSION_OFFSET: "1" }, io);
  assert.equal(JSON.parse(files.get("package.json")).version, "1.1.0");
});

const pbxFixture = [
  "CURRENT_PROJECT_VERSION = 2;",
  "MARKETING_VERSION = 1.0.0;",
  "CURRENT_PROJECT_VERSION = 2;",
  "MARKETING_VERSION = 1.0.0;",
].join("\n");

test("ios bump rewrites every build setting and optionally the marketing version", () => {
  const out = bumpPbxproj(pbxFixture, { build: 3, name: "2.0.0" });
  assert.equal((out.match(/CURRENT_PROJECT_VERSION = 3;/g) || []).length, 2);
  assert.equal((out.match(/MARKETING_VERSION = 2\.0\.0;/g) || []).length, 2);
  const keep = bumpPbxproj(pbxFixture, { build: 3 });
  assert.match(keep, /MARKETING_VERSION = 1\.0\.0;/);
});

test("ios bump refuses divergent committed build numbers", () => {
  const divergent = "CURRENT_PROJECT_VERSION = 2;\nCURRENT_PROJECT_VERSION = 9;\nMARKETING_VERSION = 1.0.0;\n";
  assert.throws(() => bumpPbxproj(divergent, { build: 3 }), /exactly one distinct/);
});

test("bumpIos derives the candidate from the committed pbxproj value", () => {
  const files = new Map([["ios/App/App.xcodeproj/project.pbxproj", pbxFixture]]);
  const io = { read: (p) => files.get(p), write: (p, s) => files.set(p, s) };
  const got = bumpIos({ RELEASE_VERSION_OFFSET: "2" }, io);
  assert.deepEqual(got, { CURRENT_PROJECT_VERSION: 5, MARKETING_VERSION: "1.0.0" });
  assert.throws(() => bumpIos({ RELEASE_VERSION_CODE: "2" }, io), /duplicate or backwards/);
});
