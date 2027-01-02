# Text register delimiter selection

Run the pure parser and locale checks:

```sh
node --test tests/sheet-delimiter.test.mjs tests/locales.test.mjs
```

Build the disposable checkout and serve the production App on loopback:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14540 --strictPort
```

With an existing Playwright module and Chromium executable, run:

```sh
SHEET_DELIMITER_TEST_URL=http://127.0.0.1:14540/ \
SHEET_DELIMITER_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
SHEET_DELIMITER_CHROMIUM=/absolute/path/to/chromium \
node tests/sheet-delimiter/browser.mjs
```

The replay uses a fictional project and synthetic in-memory CSV, TSV and TXT contents. It opens both current App dialogs in Chinese, English and Japanese. It verifies that automatic ambiguous input does not create a mapping, explicit selection preserves exact cell values and leading zeros, edits retain the selection while invalidating the previous mapping/confirmation, and file extensions supply a separately labeled default rather than a deliberate selection. Misnamed CSV/TSV inputs that would silently become one column are refused until the user explicitly chooses a format, including the extension’s own format if intentional. The existing one-column batch register remains supported; the import dialog still requires ID and title. Synthetic delayed reads verify the existing lock and stale-result behavior. A mocked workbook listing verifies that the delimiter control is hidden on the workbook route and resets when returning to text. It never performs actual workbook parsing, creates a batch-preview ticket, confirms an import or writes a project. Native picker and kernel workbook acceptance are separate scopes. Use `--baseline` to reproduce the old silently misparsed identifier in both dialogs.
