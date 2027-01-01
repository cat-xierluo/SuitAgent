# Adoption source snapshot browser replay

In a disposable checkout, install locked frontend dependencies and build the production App:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14533 --strictPort
```

Run in another shell with an existing Playwright ESM entry and Chromium executable:

```sh
ADOPTION_SOURCE_TEST_URL=http://127.0.0.1:14533/ \
ADOPTION_SOURCE_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
ADOPTION_SOURCE_CHROMIUM=/absolute/path/to/chromium \
node tests/adoption-source-snapshot/browser.mjs
```

The replay opens a fictional review task in the actual App and checks the non-correction adoption confirmation in Chinese, English and Japanese: recorded path, physical page, full version, literal excerpt, absent metadata and empty-source state. It checks the historical-snapshot warning, unchanged confirmation eligibility, return and Escape, and reachability at a smaller window size. No actual file, case, approval or provider operations are performed; the mocked bridge rejects unexpected operations. The replay does not click confirmation or claim native WebView or kernel adoption acceptance. Pass `--baseline` to reproduce missing recorded details on the previous build.
