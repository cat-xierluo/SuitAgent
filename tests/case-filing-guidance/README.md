# New case guidance browser replay

Use a disposable checkout, its locked npm dependencies, and a local Playwright ESM entry and Chromium executable. Build and serve the production App on loopback:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14528 --strictPort
```

In another shell run:

```sh
CASE_FILING_TEST_URL=http://127.0.0.1:14528/ \
CASE_FILING_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
CASE_FILING_CHROMIUM=/absolute/path/to/chromium \
node tests/case-filing-guidance/browser.mjs
```

The replay covers the new-case composer, visible and accessible submit wording, and mode-specific pre-dispatch guidance in Chinese, English and Japanese. At the minimum supported window size (1000×675), it uses a simulated local picker with two accepted fictional intake records and one rejected record. It checks that the real folder label, conditional manager and mode wording, and computed Chromium accessible description agree; PDF page controls survive cancellation along with the unsubmitted draft, and the creation description is removed. It rejects business writes, actual provider requests and unexpected requests. No real files or native dialogs are accessed. To reproduce the missing description against the previous build, pass `--baseline`. Native WebView and actual intake/execution remain separate acceptance scopes.
