# Agent onboarding acceptance

The regular unit suite includes `tests/agent-onboarding.test.mjs` (progress, rejected transitions, storage-mode isolation and fallback). The onboarding UI is mounted by the real `Desktop` component.

## Offline React DOM

Use a same-lock isolated checkout. Provide an existing LinkeDOM ES module entry for the test only; it is not a production dependency.

```sh
mkdir -p .onboarding-fixture
export ONBOARDING_DOM_BUNDLE="$PWD/.onboarding-fixture/guide.mjs"
# Set LINKEDOM_ENTRY to an available LinkeDOM ESM module.
node tests/onboarding/build-dom.mjs
node --test tests/onboarding/dom.test.mjs
```

The test exercises first entry, back, independent mode slots, skip/resume after remount, preview and simulated confirmation, review, completion/reopen, all three languages and no business callbacks. All data and outputs are synthetic.

## Browser / layout check

Start the Vite server on an isolated loopback port using `desktop/vite.config.ts`. Provide the local fixture URL (the `/tests/onboarding/` route), an existing Playwright ESM entry, and optionally the installed Chromium executable and an existing screenshot output directory.

```sh
# Set ONBOARDING_FIXTURE_URL and ONBOARDING_PLAYWRIGHT_ENTRY.
# Optionally set ONBOARDING_CHROMIUM and ONBOARDING_SCREENSHOTS.
node --test tests/onboarding/browser.test.mjs
```

The browser test additionally checks focus, narrow viewport geometry and no network requests other than loading the fixture. It is not a native WebView or real model invocation. The test intentionally uses no real case, external service, settings change or business write.
