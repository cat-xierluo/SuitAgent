# Workspace mode preference failure replay (#139)

In an isolated checkout, install the locked dependencies with lifecycle scripts disabled and build using the existing prebuilt tools, then serve the actual production frontend:

```sh
npm ci --ignore-scripts
./node_modules/.bin/tsc -p desktop/tsconfig.json --noEmit
./node_modules/.bin/vite build --config desktop/vite.config.ts
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14539 --strictPort
```

In another shell, use an existing pinned Playwright ESM entry and Chromium executable:

```sh
WORKSPACE_MODE_TEST_URL=http://127.0.0.1:14539/ \
WORKSPACE_MODE_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
WORKSPACE_MODE_CHROMIUM=/absolute/path/to/chromium \
node tests/workspace-mode-storage/browser.mjs
```

Each scenario has a new isolated profile with entirely fictional data and a substitute native host. The replay checks real production startup and settings workspace-switch controls, including ordinary personal/demo persistence, forced native demo priority, mode read/write failures, session removal failures, blocked storage object getters, and actual launch-service failure. It inspects the unchanged preference keys, independent session cleanup attempts, unrelated sentinels, and the mode requested by the UI from the synthetic host after every switch and reload; failed persistence is never treated as successful. It rejects all unexpected bridge operations and non-local or business network requests. No actual account, provider, real workspace, case, or file is used. Native desktop/WebView and real workspace persistence remain separate, unverified scopes.
