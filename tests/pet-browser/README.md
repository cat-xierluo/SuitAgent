# In-window Pet entry and intake presentation

Run an isolated production build and the synthetic local application bridge:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14903 --strictPort
```

```sh
PET_TEST_URL=http://127.0.0.1:14903/ \
PET_TEST_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
PET_TEST_CHROMIUM=/absolute/path/to/chromium \
node tests/pet-browser/browser.mjs
```

The replay verifies an optional in-window entry, explicitly opened plan details,
one material picker at a time, existing Home intake and retained text draft.
Filename suggestions are from successfully previewed objects in the current
workspace generation only; a duplicate cannot relabel a retained draft item.
`--baseline` demonstrates the stale hint after switching workspaces against the
previous integrated Pet build. No native overlay, operating-system drag event,
actual file, provider, case creation or task dispatch is tested.

The separate protected-navigation replay uses the same environment:

```sh
node tests/pet-browser/protected-navigation.mjs
```

It holds a fictional material preview, returns the application to an unsaved
configuration through its existing keep-draft event, and checks cancellation
both while away and after returning Home. Both the settings and composer
drafts are retained. `--baseline` demonstrates the earlier stale receipts.
The event and picker are simulated; no native event, file, or service is used.
