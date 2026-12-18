# BURGONOMICS — Partner App Layer 0 Entrypoint

This application follows the **Interpretable Context Methodology (ICM)** (arXiv:2603.16021v2) anchored at the repository root.

- **Global Agent Identity & Rules**: See [GEMINI.md](../GEMINI.md)
- **Task Router & Stage Index (Layer 1)**: See [CONTEXT.md](../CONTEXT.md)
- **Global Factory Configuration (Layer 3)**: See [_config/](../_config)
- **Domain Reference Specs (Layer 3)**: See [references/](../references)
- **Stages & Working Artifacts (Layer 2 & 4)**: See [stages/](../stages)

---

## 🚦 Mandatory Verification Gate

The `web` job of [.github/workflows/ci.yml](.github/workflows/ci.yml) is the
authority. A change is verified only when the same commands pass locally:

```bash
npm run typecheck && \
npm run typecheck:config && \
npm run typecheck:test-harness && \
npm run typecheck:new-tests && \
npm run lint && \
npm run test && \
npm run build
```

`npm run typecheck && npm run build` alone is **not** the gate: it skips the
config, test-harness and new-tests programs, lint and the unit suite — the exact
programs the `web` job runs. Release-tooling changes also need
`node --test "scripts/*.test.cjs" "scripts/*.test.mjs" "tests/rules-mirror.workflow.test.mjs"`,
and CI's compile check is `npm run build -- --mode staging` (a production build
enforces the release guard and needs real configuration).
