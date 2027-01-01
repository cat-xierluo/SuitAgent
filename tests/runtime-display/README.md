# Runtime configuration display tests

Run the fixture in an isolated checkout with the project's locked Node dependencies, an existing LinkeDOM ESM entry, and a `suitagent` CLI built from the matching kernel. The commands expect an empty `HOME` and a writable temporary directory. Use a network-disabled test environment.

```sh
export RUNTIME_LABEL_BUNDLE="$PWD/.runtime-display/fixture.mjs"
export LINKEDOM_ENTRY='/absolute/path/to/linkedom/esm/index.js'
export SUITAGENT_CLI='/absolute/path/to/suitagent'
node tests/runtime-display/build.mjs
node --test --test-concurrency=1 tests/runtime-display/*.test.mjs
```

The tests exercise the real React components with a synthetic DOM. The App fixture reads and mutates two fictional workspaces through the real CLI. A simulated desktop bridge supplies delayed and failed reads, display collisions, and a name containing a fictional private path. The fixture does not exercise native layout, accessibility technology, desktop IPC or a service endpoint.
