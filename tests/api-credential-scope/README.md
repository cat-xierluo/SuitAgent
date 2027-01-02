# Equivalent local connection configuration

The isolated tests verify that editing an existing API connection with the same
kernel-normalized address, protocol, preset and storage mode does not require
re-entering a credential. A fresh local inspection and independent stored-profile
revision check are required; the kernel still enforces the actual scope and
save. The tests use fictional public profile metadata only, not credentials or
a provider account.

```sh
npm ci
node --test tests/api-credential-scope.test.mjs
npm run build
# Serve desktop/dist on a disposable loopback-only address, then:
API_SCOPE_TEST_URL=http://127.0.0.1:14327/ \\
API_SCOPE_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \\
API_SCOPE_CHROMIUM=/absolute/path/to/chromium \\
node tests/api-credential-scope/browser.mjs
```

The production browser replay confirms the equivalent address through the
synthetic local bridge, distinct or stale scope remaining unissued, and a
delayed local inspection discarded when the workspace changes. It rejects
key-bearing requests and any external network access. Run with `--baseline`
against the previous build to reproduce the original unnecessary key prompt.
It does not verify an installed desktop application, a real credential store,
provider account or external connection.
