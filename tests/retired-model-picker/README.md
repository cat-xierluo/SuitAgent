# Historical model retirement label

Build and serve the production desktop frontend in an isolated checkout:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14577 --strictPort
```

With the absolute path of the local Playwright ESM entry and Chromium executable:

```sh
RETIRED_PICKER_TEST_URL=http://127.0.0.1:14577/ \
RETIRED_PICKER_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
RETIRED_PICKER_CHROMIUM=/absolute/path/to/chromium \
node tests/retired-model-picker/browser.mjs
```

The fictional production App replay checks task-specific model selection and role recommendation editing in Chinese, English and Japanese. A valid complete lifecycle identifies a historical retired default, including when filtered out of the visible directory; incomplete lifecycle evidence does not label the model retired. Active, deprecated, and unknown options remain selectable. The retained default remains selectable under the existing routing contract, so the label does not change selection or sending authority. `--baseline` against the previous production build demonstrates the missing label. No actual provider, user data, account, model call, route write or task dispatch is performed.
