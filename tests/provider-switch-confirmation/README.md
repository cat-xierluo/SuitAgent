# Provider switch confirmation browser replay

Use a disposable checkout with its locked dependencies and an existing Playwright ESM entry and Chromium executable. Build the production App and start a loopback preview:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14520 --strictPort
```

In a separate shell run:

```sh
PROVIDER_SWITCH_TEST_URL=http://127.0.0.1:14520/ \
PROVIDER_SWITCH_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
PROVIDER_SWITCH_CHROMIUM=/absolute/path/to/chromium \
node tests/provider-switch-confirmation/browser.mjs
```

The replay uses the actual production App, a synthetic native bridge, fictional provider presets, a fictional saved profile, and an explicitly noncredential password sentinel. It never logs or transmits keys, blocks non-loopback requests and fetch/XHR, and rejects all business writes or provider requests. It covers initial prefill, same-selection no-op, dirty-field retention on cancel/Escape, explicit prefill, existing saved-profile editing, stale old callbacks, language variants, same-mode workspace identity replacement and a mode change. The existing local address-inspection operation is simulated without network activity.

Run with `--baseline` against a known baseline that overwrites unsaved fields immediately to reproduce the old behavior. Native WebView and general workspace binding are separate acceptance scopes.
