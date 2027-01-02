# Local provider advisory freshness

Run against an isolated production frontend, with fictional local inspection
receipts and no provider requests or credential reads:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14855 --strictPort
```

```sh
ADVISORY_SCOPE_TEST_URL=http://127.0.0.1:14855/ \
ADVISORY_SCOPE_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
ADVISORY_SCOPE_CHROMIUM=/absolute/path/to/chromium \
node tests/advisory-workspace-scope/browser.mjs
```

A rendered advisory must disappear when the same-mode workspace changes. On
return to the original workspace the form can receive a fresh inspection;
its previous response must not reappear after a round trip. The form itself
is not cleared or saved by this test. `--baseline` demonstrates the two old
behaviors against the preceding build. No account, actual provider proxy,
credential store or native WebView is tested.
