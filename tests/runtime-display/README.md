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

The same offline bundle also supports `preview-expiry.mjs`: run it with `RUNTIME_LABEL_BUNDLE`, `LINKEDOM_ENTRY` and a language argument (zh-CN/en-US/ja-JP). It uses the real RunConnection and WorkspaceScope with a synthetic bridge and two clocks, testing ordinary confirmation, cancellation, changed revisions, delayed previews, expired confirmation, pre-issuance expiry, issued success/unknown results and invalid deadline. No real provider request is made.

The same bundle also supports `output-protocol.mjs`. Set `OUTPUT_CAPABILITY_CLI` to a CLI built from the kernel that advertises `outputProtocols` (including both structured adapters), and `OUTPUT_LEGACY_CLI` to a matching older kernel without this field. The fixture builds independent synthetic workspaces and real fictional local executables. It checks default text, both explicit formats, exact preview echo, legacy-host mismatch, capability/profile/workspace/identity drift, no scope and no automatic reissue. It does not call a real model. Run with:

```sh
node tests/runtime-display/output-protocol.mjs
```
