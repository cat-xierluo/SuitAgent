# Role recommendation display tests

Run in an isolated checkout with the locked Node dependencies, an existing LinkeDOM ESM entry, an empty `HOME`, and network access disabled.

```sh
mkdir -p .role-display
export ROLE_DISPLAY_BUNDLE="$PWD/.role-display/fixture.mjs"
export LINKEDOM_ENTRY='/absolute/path/to/linkedom/esm/index.js'
node tests/role-display/role-label-build.mjs
node --test --test-concurrency=1 tests/role-display/role-label.test.mjs
node tests/role-display/role-collision-build.mjs
node --test --test-concurrency=1 tests/role-display/role-collision.test.mjs
```

Both suites render the real React recommendation component in a synthetic DOM. The second build supplies a fixed display-marker collision. The connection operations use a test double, which records the actual parameters passed by the UI. These tests cover the option text used as accessible names. Native keyboard, screen readers, layout, IPC and actual services require separate verification.
