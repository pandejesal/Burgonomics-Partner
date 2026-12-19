# tests/playwright — partner public-route a11y checks

Playwright is **not** declared by this app. The runner resolves from the
workspace root: `../node_modules` relative to this app's directory
(`../../../node_modules` from this `tests/playwright/` folder), so run the
command **from this app's directory**. Do not add a Playwright dependency here
without the repo owner's decision.

```powershell
$env:UI_BASE_URL = "http://localhost:4321"
npx --no-install playwright test -c tests/playwright/ui-a11y-gestures.config.ts
Remove-Item Env:\UI_BASE_URL
```

The suite needs an already-served build. It creates no session and submits no
credentials: it checks labels, focus rings, tab order and the `/admin/login`
redirect. Without `UI_BASE_URL` every test skips (a skip is not a pass), and the
spec throws in CI if the variable is unset.

Covered routes: `/login`, `/admin/login` (redirect only). The authenticated
drawer/KDS/orders surfaces need a real session and are out of scope here.

The committed config uses Playwright's `list` reporter, so the command above
writes run output to `test-results/` only, which this repo's `.gitignore`
already ignores. A `playwright-report/` directory appears only if you override
the reporter (`--reporter=html`), and it is **not** ignored: if you do that,
stage `tests/playwright` explicitly and never commit the report.
