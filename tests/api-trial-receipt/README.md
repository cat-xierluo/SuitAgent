# API test receipt confirmation

Run the receipt and adjacent pure checks:

```sh
node --test tests/api-trial-receipt.test.mjs tests/model-catalog-receipt.test.mjs tests/model-capabilities-receipt.test.mjs tests/model-shutdown-receipt.test.mjs tests/locales.test.mjs
```

Build and serve a disposable checkout on loopback:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14552 --strictPort
```

With a local Playwright ESM entry and Chromium executable:

```sh
API_TRIAL_TEST_URL=http://127.0.0.1:14552/ \
API_TRIAL_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
API_TRIAL_CHROMIUM=/absolute/path/to/chromium \
node tests/api-trial-receipt/browser.mjs
```

The production App replay uses fictional profiles and synthetic IPC only. It checks stale, malformed or inconsistent trial results, catalog preservation, readback failures, mismatched preflight and successful exact receipt/readback across Chinese, English and Japanese. `--baseline` against the previous production build demonstrates false success for stale and failed readback. No actual provider, credential, runtime, user data, configuration mutation or external network operation occurs. The API settings confirmation does not change the kernel/CLI contract or local-assistant test path. A confirmed test is not proof of future availability. Only the locally verified result is published; an uncertain result requires explicit local reload and is not automatically retried.
