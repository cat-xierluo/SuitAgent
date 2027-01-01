# Skill picker empty-state replay

With the repository's locked dependencies already available in `node_modules`, point `SKILL_PICKER_DOM` at a local LinkeDOM 0.18.12 `worker.js` and run:

```sh
SKILL_PICKER_DOM="$DOM_ENTRY" node tests/skill-picker/replay.mjs
```

The runner bundles the checked-out picker and uses an isolated home for each language. To replay against another checkout, pass its root as the final argument. The older picker fails on the missing demo-only hint.

The synthetic catalog responses cover a restricted demo item, an empty catalog, a different restriction reason, a failed read and retry, and an enabled skill. The test checks switching language, closing a pending preview, reopening the picker, and the number of draft insertions. The enabled skill returns fixture text. The replay exercises React DOM with a synthetic document and bridge. Native rendering, focus, assistive technology, and actual skill execution require separate verification.

The draft-intent replay also delays the final skill recheck after a local draft insertion was requested. Submitting or resetting the draft, switching cases or workspaces must discard the old insertion intent, even before the next render; editing the same draft must preserve the new text and allow the confirmed insertion. No task is sent or skill executed by this fixture.

A workspace identity replacement within the same mode also invalidates held insertion and explicit copy intents without clearing the parent draft. Switching to a new identity requires reopening the skill picker and making a new explicit choice. The isolated fixture uses a workspace key and a fake clipboard, not the system clipboard.
