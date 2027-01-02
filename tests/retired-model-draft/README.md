# Manual model draft and historical retirement declarations

Run the pure model-directory, capability, shutdown and locale checks:

```sh
node --test tests/model-catalog-receipt.test.mjs tests/model-capabilities-receipt.test.mjs tests/model-shutdown-receipt.test.mjs tests/locales.test.mjs
```

In a disposable checkout, build and serve the production App:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14547 --strictPort
```

With a Playwright ESM entry and local Chromium executable, run:

```sh
RETIRED_MODEL_TEST_URL=http://127.0.0.1:14547/ \
RETIRED_MODEL_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
RETIRED_MODEL_CHROMIUM=/absolute/path/to/chromium \
node tests/retired-model-draft/browser.mjs
```

The replay mounts the actual API settings page in Chinese, English and Japanese with only fictional historical catalogs. It verifies the existing retirement restriction is reflected for a changed, exact trimmed manual ID and that the warning is accessible. Saved retired defaults, unknown IDs, other profiles and invalid catalog metadata are distinguished, and discarding edits restores the existing input. The replay never saves a model or issues a provider, runtime, credential or other business operation. Pass `--baseline` against the prior build to demonstrate the previously enabled, invalid Save Model action; native WebView and actual service availability are separate scopes.
