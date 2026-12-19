# BURGONOMICS — Partner App Layer 0 Entrypoint

This application follows the **Interpretable Context Methodology (ICM)** (arXiv:2603.16021v2) anchored at the repository root.

## In this repository

These documents ship with this clone and resolve from its root:

- [README.md](README.md) — partner app architecture, verification commands and scope notes
- [AGENTS.md](AGENTS.md) — this entrypoint

## Workspace-level only (not in this clone)

The parent Burgonomics workspace — the checkout that contains
`burgonomics-partner/` — holds the factory-level documentation. It is **not**
part of this repository, so a standalone `git clone` of the partner app cannot
resolve those targets. They are listed as plain paths, not links, on purpose:

- `../GEMINI.md` — global agent identity and rules
- `../CONTEXT.md` — task router and stage index (Layer 1)
- `../_config/` — global factory configuration (Layer 3)
- `../references/` — domain reference specs (Layer 3)
- `../stages/` — stages and working artifacts (Layer 2 & 4)

---

## 🚦 Mandatory Verification Gate

The `web` job of [.github/workflows/ci.yml](.github/workflows/ci.yml) is the
authority. A change is verified only when the same lanes pass locally. Run one
command per line — this repository is developed on Windows PowerShell 5.1,
which cannot chain commands with `&&` — and stop on the first non-zero exit:

```bash
# Native/release guards: workflow validators, AASA, native config, dependency guards, rules mirror
node --test "scripts/*.test.cjs" "scripts/*.test.mjs" "tests/rules-mirror.workflow.test.mjs"

# Python archive/privacy guards (hermetic stdlib unittest, no Xcode needed)
python3 -m unittest discover -s scripts -p "test_*.py"

# Staging compile check, then the boot-weight guard over the dist/ it just wrote
npm run build -- --mode staging
npm run check:budget

# TypeScript programs: app, configs/scripts, harness, named new tests
npm run typecheck
npm run typecheck:config
npm run typecheck:test-harness
npm run typecheck:new-tests

# Lint and the unit/component suite
npm run lint
npm run test
```

`npm run typecheck` plus a build alone is **not** the gate: it skips the config,
test-harness and new-tests programs, lint, the unit suite, the native/release
node tests, the Python guards and the boot-weight guard — every lane the `web`
job runs. On a Windows dev box where `python3` is not on `PATH`, run the same
module with `python`; CI's ubuntu runner uses `python3`. CI's compile check is
`npm run build -- --mode staging` (a production build enforces the release
guard and needs real configuration), and `npm run check:budget` must run against
the `dist/` that build just wrote — it fails on boot-closure growth even when
typecheck and tests pass.

Typecheck scope (W10-R4-F6): `typecheck` compiles `src/**` (colocated
`*.test.ts(x)` included, `src/test` fixtures excluded). `typecheck:config`,
`typecheck:test-harness` and `typecheck:new-tests` cover only their explicit
file lists; every other file under `tests/` runs under Vitest **without** being
compiled by `tsc`. That gap is deliberate and documented in README §6, and
pinned by `scripts/partner-repo-guards.test.mjs`, which fails when the tests
inventory changes so the scope stays visible instead of silently growing.
