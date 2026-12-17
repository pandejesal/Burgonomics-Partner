# Dependencies

Authoritative dependency source is **npm** with the committed
`package-lock.json` (`lockfileVersion 3`). Commands were validated with
**npm 11.17.0**, declared in `package.json` as `packageManager: npm@11.17.0`.
That field records intent for developers and tooling that chooses to read it —
it does not enforce a version by itself, and CI does not verify it.

`README.md` previously said "npm or pnpm"; that predated this policy and has
been corrected. npm is the only supported manager — do not add a second
lockfile, and the documented install is `npm ci --ignore-scripts`.

## Install

Preparation and frozen installs use lifecycle scripts disabled:
```bash
npm install --package-lock-only --ignore-scripts   # resolve/prepare
npm ci --ignore-scripts                            # frozen install
```

No `.npmrc` is required. An npm configuration file is a legitimate way to
express npm policy, not a second package manager; `--ignore-scripts` stays
written into each command so the policy is visible. Enabling any install hook
needs a named, reviewed exception first.

## Rules

- No blanket rebuilds and no `npm audit fix --force`. `npm audit fix`
  without `--force` is allowed for non-breaking patches only; a major bump or
  a downgrade suggested by npm is never applied automatically.
- Classification must match actual use. A package used only at build time —
  the Capacitor CLI and platform packages — belongs in `devDependencies` and
  must not sit in the runtime graph. Moving it there is correct
  classification, not "hiding" an advisory; relabelling a package that is
  actually shipped is not a fix.
- `overrides` remain forbidden without an owner decision plus a live
  integration test. `@grpc/grpc-js` is the standing example: there is no
  upstream fix inside Firestore's `~1.9.0` parent range, and the browser
  bundle is unaffected, so the finding is recorded rather than forced.
- No downgrades. npm's `firebase 9.14.0` and
  `@capacitor-firebase/app-check 5.4.1` suggestions are explicitly rejected;
  both move backwards from the reviewed 12.x / 8.x lines.

### Amendment — 2026-12-03

The dependency lane upgraded `react-router-dom` 7.18.4 -> 7.18.7, ran
`npm audit fix` (no `--force`), and moved build-only Capacitor tooling from
`dependencies` to `devDependencies`. With the committed lockfile and npm
11.17.0, `npm audit --json` now reports **6 vulnerabilities: 0 critical,
6 high, 0 moderate** — down from 12 (2 critical, 1 moderate).

Five high nodes are the single `@grpc/grpc-js` cascade: `@grpc/grpc-js`,
`@firebase/firestore`, `@firebase/firestore-compat`, `firebase`, and
`@capacitor-firebase/app-check`. The sixth is `tar` 7.5.24, a dev-only node
reached through `@capacitor/cli -> tar`; it is absent from
`npm audit --omit=dev`, which reports 5. `tar`'s advisory list includes a
moderate entry, but npm scores the node at its highest severity (high), so
the reported moderate count is zero.

This is **recorded residual risk, not a waiver**: no supported Firebase
release moves Firestore off `~1.9.0`, and the dev-only `tar` finding does not
enter the shipped bundle.

## Not yet verified

The Capacitor 8.6.0 native set needs a generated `cap sync` and review. Xcode
and new-source hardware acceptance remain open; nothing here asserts native
behaviour.

Local phase39 evidence (audits, lock delta) lives in
`staging-review-20261030/39-dependency-ios-hardening-20261110-r1/` — a local
report path, not a portable guarantee.
