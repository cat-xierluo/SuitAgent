# Approval preview expiry browser replay

Run from a disposable checkout using the locked frontend dependencies and an existing Playwright ESM entry and Chromium executable. Build the production App and start its preview server on loopback:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14519 --strictPort
```

Then run in another shell:

```sh
PREVIEW_EXPIRY_TEST_URL=http://127.0.0.1:14519/ \
PREVIEW_EXPIRY_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
PREVIEW_EXPIRY_CHROMIUM=/absolute/path/to/chromium \
node tests/preview-expiry/browser.mjs
```

The replay uses the actual production App with a synthetic native bridge, fictional queued task and model profile, and a controlled browser clock. All non-loopback requests and fetch/XHR are blocked. It checks expired and malformed deadlines, forward/backward clock changes, a clock correction cannot revive a previously expired ticket, explicit new preview after expiry, and the unchanged uncertain-outcome behavior once a single fictional request has been issued. The bridge does not run a model or contact a service. Native desktop, actual system clock/suspend, and provider execution are separate acceptance scopes.

For red reproduction on a known baseline without the expiry guard, run this script with `--baseline` against that checkout's production preview.
