// Deterministic release-version bump for the signed lanes.
//
// Why deterministic (and why NOT github.run_number as the base): run_number
// is per-workflow, so the Android and iOS lanes would mint different build
// numbers for the same release.
//
// Each platform's own committed number is that lane's base, and ONLY its own:
//   android -> VERSION_CODE in android/version.properties
//   ios     -> CURRENT_PROJECT_VERSION in ios/App/App.xcodeproj/project.pbxproj
// The candidate is that base + 1 + offset, so a re-run from the same commit
// mints the same build, and the number only moves forward within the lane.
// The two numbers are deliberately independent counters kept monotonic by
// different stores (Play uses VERSION_CODE, App Store Connect uses
// CURRENT_PROJECT_VERSION); they are not required to match each other, and a
// bump of one never touches the other. VERSION_CODE must never go down and a
// released build number must never be reused.
//
// An explicit dispatch input (RELEASE_VERSION_CODE) may raise the candidate
// further, but it MUST exceed the committed value of every lane being bumped
// (`all` covers both) -- an equal value is a duplicate upload Play/App Store
// Connect would reject, and a lower one would go backwards. Both fail closed
// here, before any signing step runs.
//
// Usage: node scripts/bump-release-version.mjs android|ios|all
// Env:   RELEASE_VERSION_CODE  explicit candidate (optional)
//        RELEASE_VERSION_NAME  X.Y.Z marketing version (optional)
//        RELEASE_VERSION_OFFSET non-negative int added after the +1 (default 0)
// A committed VERSION_NAME that is missing or malformed is an error naming
// android/version.properties, never a 1.0.0 default: the marketing version comes
// from that file or from an explicit RELEASE_VERSION_NAME, which rewrites it.
// Outputs (when GITHUB_OUTPUT is set): VERSION_CODE/VERSION_NAME for
// android, CURRENT_PROJECT_VERSION/MARKETING_VERSION for ios.
//
// package.json's top-level `version` is kept equal to the marketing version:
// an android bump always rewrites it, and an ios bump rewrites it when
// RELEASE_VERSION_NAME supplies a new X.Y.Z. It must never drift from
// android/version.properties VERSION_NAME.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const VERSION_PROPERTIES = "android/version.properties";
export const PBXPROJ = "ios/App/App.xcodeproj/project.pbxproj";
export const PACKAGE_JSON = "package.json";

function parseNonNegativeInt(raw, name) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  if (!/^\d+$/.test(String(raw).trim())) throw new Error(`${name} must be a non-negative integer, got ${JSON.stringify(raw)}`);
  return Number(String(raw).trim());
}

export function resolveCandidate(committed, { explicit, offset } = {}) {
  if (!Number.isInteger(committed) || committed < 1) throw new Error(`committed version must be a positive integer, got ${committed}`);
  const off = offset ?? 0;
  if (!Number.isInteger(off) || off < 0) throw new Error(`RELEASE_VERSION_OFFSET must be a non-negative integer, got ${off}`);
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    const candidate = typeof explicit === "number" ? explicit : parseNonNegativeInt(explicit, "RELEASE_VERSION_CODE");
    if (candidate === null || !Number.isInteger(candidate) || candidate < 1) throw new Error("RELEASE_VERSION_CODE must be a positive integer");
    if (candidate <= committed) {
      throw new Error(
        `RELEASE_VERSION_CODE ${candidate} does not increase committed version ${committed} (duplicate or backwards) -- refusing to sign a duplicate build`,
      );
    }
    return candidate;
  }
  return committed + 1 + off;
}

export function parseVersionProperties(text) {
  const props = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) props[m[1]] = m[2].trim();
  }
  return props;
}

export function bumpVersionProperties(text, { code, name }) {
  let sawCode = false;
  let sawName = false;
  const out = String(text)
    .split(/\r?\n/)
    .map((line) => {
      if (/^VERSION_CODE=/.test(line)) { sawCode = true; return `VERSION_CODE=${code}`; }
      if (/^VERSION_NAME=/.test(line)) { sawName = true; return `VERSION_NAME=${name}`; }
      return line;
    });
  if (!sawCode) out.push(`VERSION_CODE=${code}`);
  if (!sawName) out.push(`VERSION_NAME=${name}`);
  return out.filter((line, i, arr) => !(i === arr.length - 1 && line === "")).join("\n") + "\n";
}

export function validateVersionName(name) {
  if (!/^\d+\.\d+\.\d+$/.test(name)) throw new Error(`version name must be X.Y.Z, got ${JSON.stringify(name)}`);
  return name;
}

/**
 * W8-R4-F1: a missing VERSION_NAME used to be filled in as 1.0.0 right here.
 * That minted a marketing version out of a file that had lost the key, and it
 * re-added the key, so android/app/build.gradle's fail-closed check saw a
 * complete file and the release shipped a version nobody chose. The committed
 * file is the only source of truth, so a missing or malformed key is an error
 * that names the file -- exactly what the Gradle guard reports. An explicit
 * RELEASE_VERSION_NAME is the only way to supply it, and it rewrites the file.
 */
export function committedVersionName(props, fileName = VERSION_PROPERTIES) {
  const raw = props?.VERSION_NAME;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    throw new Error(
      `${fileName} is missing VERSION_NAME; it must define VERSION_CODE and VERSION_NAME (there is no default marketing version). ` +
        "Restore the key or dispatch with RELEASE_VERSION_NAME=X.Y.Z.",
    );
  }
  if (!/^\d+\.\d+\.\d+$/.test(String(raw).trim())) {
    throw new Error(`${fileName} has VERSION_NAME=${JSON.stringify(raw)}; it must be X.Y.Z`);
  }
  return String(raw).trim();
}

/**
 * Keep package.json's top-level `version` equal to the marketing version, so a
 * release bump never leaves the npm manifest claiming an older release. Only
 * the first `"version"` field is rewritten; the rest of the file is untouched.
 */
export function bumpPackageVersion(text, name) {
  validateVersionName(name);
  const pattern = /("version"\s*:\s*")[^"]*(")/;
  if (!pattern.test(String(text))) throw new Error(`${PACKAGE_JSON} has no top-level version field`);
  return String(text).replace(pattern, `$1${name}$2`);
}

/** Distinct values of a pbxproj setting; a release bump requires exactly one. */
export function pbxprojSettingValues(text, setting) {
  const values = [...String(text).matchAll(new RegExp(`${setting}\\s*=\\s*([^;]+);`, "g"))].map((m) => m[1].trim().replace(/^"|"$/g, ""));
  return [...new Set(values)];
}

export function bumpPbxproj(text, { build, name }) {
  const builds = pbxprojSettingValues(text, "CURRENT_PROJECT_VERSION");
  if (builds.length !== 1) throw new Error(`expected exactly one distinct CURRENT_PROJECT_VERSION in project.pbxproj, found ${JSON.stringify(builds)}`);
  const names = pbxprojSettingValues(text, "MARKETING_VERSION");
  if (names.length !== 1) throw new Error(`expected exactly one distinct MARKETING_VERSION in project.pbxproj, found ${JSON.stringify(names)}`);
  let result = String(text).replace(/CURRENT_PROJECT_VERSION\s*=\s*[^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`);
  if (name) result = result.replace(/MARKETING_VERSION\s*=\s*[^;]+;/g, `MARKETING_VERSION = ${name};`);
  return result;
}

function envOptions(env) {
  return {
    explicit: env.RELEASE_VERSION_CODE?.trim() ? env.RELEASE_VERSION_CODE.trim() : undefined,
    offset: parseNonNegativeInt(env.RELEASE_VERSION_OFFSET, "RELEASE_VERSION_OFFSET") ?? 0,
    name: env.RELEASE_VERSION_NAME?.trim() ? validateVersionName(env.RELEASE_VERSION_NAME.trim()) : undefined,
  };
}

function writeOutputs(pairs) {
  if (!process.env.GITHUB_OUTPUT) return;
  appendFileSync(process.env.GITHUB_OUTPUT, pairs.map(([k, v]) => `${k}=${v}\n`).join(""));
}

export function bumpAndroid(env = process.env, io = {}) {
  const read = io.read ?? ((p) => readFileSync(p, "utf8"));
  const write = io.write ?? ((p, s) => writeFileSync(p, s));
  const text = read(VERSION_PROPERTIES);
  const props = parseVersionProperties(text);
  const committed = parseNonNegativeInt(props.VERSION_CODE, "committed VERSION_CODE");
  if (committed === null) throw new Error("android/version.properties has no VERSION_CODE");
  const opts = envOptions(env);
  const code = resolveCandidate(committed, opts);
  const name = opts.name ?? committedVersionName(props);
  const manifest = read(PACKAGE_JSON);
  if (typeof manifest !== "string") throw new Error(`${PACKAGE_JSON} is missing; its version must stay in sync with VERSION_NAME`);
  write(VERSION_PROPERTIES, bumpVersionProperties(text, { code, name }));
  write(PACKAGE_JSON, bumpPackageVersion(manifest, name));
  return { VERSION_CODE: code, VERSION_NAME: name };
}

export function bumpIos(env = process.env, io = {}) {
  const read = io.read ?? ((p) => readFileSync(p, "utf8"));
  const write = io.write ?? ((p, s) => writeFileSync(p, s));
  const text = read(PBXPROJ);
  const builds = pbxprojSettingValues(text, "CURRENT_PROJECT_VERSION");
  if (builds.length !== 1) throw new Error(`expected exactly one distinct CURRENT_PROJECT_VERSION in project.pbxproj, found ${JSON.stringify(builds)}`);
  const committed = parseNonNegativeInt(builds[0], "committed CURRENT_PROJECT_VERSION");
  if (committed === null) throw new Error("CURRENT_PROJECT_VERSION is not an integer");
  const opts = envOptions(env);
  const build = resolveCandidate(committed, opts);
  const names = pbxprojSettingValues(text, "MARKETING_VERSION");
  const name = opts.name ?? (names.length === 1 ? names[0] : undefined);
  if (name) validateVersionName(name);
  let manifest;
  // An explicit marketing-version bump must also move package.json; keeping the
  // committed iOS version alone does not touch the npm manifest.
  if (opts.name) {
    manifest = read(PACKAGE_JSON);
    if (typeof manifest !== "string") throw new Error(`${PACKAGE_JSON} is missing; its version must stay in sync with MARKETING_VERSION`);
  }
  write(PBXPROJ, bumpPbxproj(text, { build, name }));
  if (opts.name) write(PACKAGE_JSON, bumpPackageVersion(manifest, opts.name));
  return { CURRENT_PROJECT_VERSION: build, MARKETING_VERSION: name };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const platform = process.argv[2];
    if (!["android", "ios", "all"].includes(platform)) throw new Error("usage: bump-release-version.mjs android|ios|all");
    const android = ["android", "all"].includes(platform) ? bumpAndroid() : null;
    if (android) writeOutputs(Object.entries(android));
    const ios = ["ios", "all"].includes(platform) ? bumpIos() : null;
    if (ios) writeOutputs(Object.entries(ios).filter(([, v]) => v !== undefined));
    console.log(`release version bumped${android ? ` VERSION_CODE=${android.VERSION_CODE} VERSION_NAME=${android.VERSION_NAME}` : ""}${ios ? ` CURRENT_PROJECT_VERSION=${ios.CURRENT_PROJECT_VERSION} MARKETING_VERSION=${ios.MARKETING_VERSION ?? "(unchanged)"}` : ""}`);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
