# Quick tools browser acceptance

Run this only in an isolated checkout. Provide an existing Playwright ESM entry and optional Chromium executable. Start the Vite fixture on a loopback port using `desktop/vite.config.ts`; set `QUICK_TOOLS_FIXTURE_URL` to `/tests/quick-tools/` on that server. Set `QUICK_TOOLS_PLAYWRIGHT_ENTRY` and optionally `QUICK_TOOLS_CHROMIUM` and `QUICK_TOOLS_SCREENSHOTS`, then run `node --test tests/quick-tools/browser.test.mjs`.

The fixture mounts the same production full toolbox and quick controls, with a synthetic editor. It checks pinning, ordering, independent entry calculation, local mode preferences, keyboard focus, three languages, narrow geometry, calendar modal stacking and focus, LPR single-date and period reference boundaries in both entries, clearing stale results and inputs, and no external or business requests. No real case data, account or original workspace is used; native WebView is a separate gate.
