#!/bin/bash
set -eu
umask 077
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
deps=${MENU_DEPS:-"$repo/node_modules"}
linkedom=${MENU_LINKEDOM:?Set MENU_LINKEDOM to an existing LinkeDOM esm/index.js file}
deps=$(cd "$deps" && pwd -P)
linkedom=$(cd "$(dirname "$linkedom")" && pwd -P)/$(basename "$linkedom")
nodebin=$(command -v node) || { echo 'Node is required' >&2; exit 1; }
for required in "$deps/react/package.json" "$deps/react-dom/package.json" "$deps/rolldown/bin/cli.mjs" "$linkedom"; do
  test -f "$required" || { echo "Missing offline dependency: $required" >&2; exit 1; }
done
"$nodebin" -e 'for (const [name,expected] of [["react","19.2.7"],["react-dom","19.2.7"],["rolldown","1.0.1"]]) {const v=require(process.argv[1]+"/"+name+"/package.json").version;if(v!==expected)throw Error(name+" expected "+expected+", got "+v)}' "$deps"
work=$(mktemp -d "${TMPDIR:-/tmp}/suitagent-menu.XXXXXXXX")
mkdir "$work/home"
ln -s "$deps" "$work/node_modules"
cp "$repo/tests/menu/menu.mjs" "$work/menu-test.mjs"
cd "$repo"
env -i PATH="$(dirname "$nodebin"):/usr/bin:/bin" HOME="$work/home" TMPDIR="$work/home" NODE_ENV=test \
  "$nodebin" "$deps/rolldown/bin/cli.mjs" desktop/src/features/appearance/MenuLayer.tsx -f esm -p node \
  --tsconfig desktop/tsconfig.json --external react --external react-dom --external react/jsx-runtime \
  -o "$work/menu.mjs" --log-level warn
cd "$work"
env -i PATH="$(dirname "$nodebin"):/usr/bin:/bin" HOME="$work/home" TMPDIR="$work/home" NODE_ENV=test \
  MENU_LINKEDOM="$linkedom" MENU_BUNDLE="$work/menu.mjs" "$nodebin" "$work/menu-test.mjs"
printf 'Temporary evidence: %s\n' "$work"
