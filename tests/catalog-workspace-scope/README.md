# Catalog operation workspace scope

Build and serve the production frontend on loopback in an isolated checkout:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14578 --strictPort
```

With a local Playwright ESM entry and Chromium executable:

```sh
CATALOG_SCOPE_TEST_URL=http://127.0.0.1:14578/ \
CATALOG_SCOPE_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
CATALOG_SCOPE_CHROMIUM=/absolute/path/to/chromium \
node tests/catalog-workspace-scope/browser.mjs
```

The production App replay uses fictional local IPC only. It checks a same-mode workspace identity change before catalog confirmation, during the catalog request and during the local receipt readback, a workspace A→B→A transition, and a fresh click from the still-displayed old list. An old confirmation is closed; late results do not advance to an additional readback or publish a success/error from the old operation. A fresh read of the locally saved profile is required before a new explicitly confirmed catalog request succeeds. The already-visible list and other settings operations keep their existing lifecycle; this does not implement general workspace provenance isolation. No automatic catalog retry, actual provider, credential, account, case or external network access occurs.
