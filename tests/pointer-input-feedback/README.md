# Pointer decoration around input controls

In a disposable checkout, install locked dependencies and build the production App:

```sh
npm ci
npm run build
./node_modules/.bin/vite preview --config desktop/vite.config.ts --host 127.0.0.1 --port 14537 --strictPort
```

In a separate shell with an existing Playwright module and Chromium executable:

```sh
POINTER_INPUT_TEST_URL=http://127.0.0.1:14537/ \
POINTER_INPUT_PLAYWRIGHT_ENTRY=/absolute/path/to/playwright/index.mjs \
POINTER_INPUT_CHROMIUM=/absolute/path/to/chromium \
node tests/pointer-input-feedback/browser.mjs
```

The replay verifies that pointer decoration is cleared on entering actual App textarea/input/select controls and does not appear while typing. It confirms existing movement/click decoration on ordinary controls, existing saved pointer modes, the pixel skin and system reduced-motion behavior. Temporary synthetic contenteditable variants complement the real form controls. All inputs are fictional; the native select popup is not exercised. The simulated bridge rejects unexpected calls and no case, task or provider is accessed. Use `--baseline` against the previous build to reproduce the textarea decoration. Native WebView appearance is not claimed.
