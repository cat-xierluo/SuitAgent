# Private case contacts: browser regression

Build the locked frontend with `npm ci` and `npm run build`, serve it only on an isolated loopback preview (`vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14529 --strictPort`), then run:

```sh
CASE_CONTACTS_TEST_URL=http://127.0.0.1:14529/ \
CASE_CONTACTS_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
CASE_CONTACTS_CHROMIUM=/absolute/path/to/chrome-headless-shell \
node tests/case-contacts/browser.mjs
```

The fixture exercises the actual production frontend with fictional cases and mocked dedicated desktop IPC; it rejects outside network access, unexpected operations, and generic IPC/storage contact disclosure. It is not a native WebView, filesystem, or OS permission test. Separate kernel tests use synthetic filesystem/ledger fixtures.
