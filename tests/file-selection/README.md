# 案卷列表选择离线复演

仅合成 DOM 与虚构扫描桥；三份同名材料以不同虚构文本的 SHA-256 模拟版本，测试不解析 PDF、不访问真实材料。桥记录 `library.annotate`、`file.plan`、`file.relocate` 请求并模拟返回，不写文件。覆盖不同路径与版本、按最近修改排序后操作对象、待核禁选及全选数量、筛选和切案清除、同路径换版扫描、旧扫描迟到、跨案和重新扫描后的旧确认，以及排序前 500 个的实际对象。浏览器、Tauri、真正内核、键盘与辅助技术未验。

`races.mjs` 额外冻结预览和执行回执：重扫、切案或隐藏时旧预览不能弹出；确认后新选择或新目录不被迟到结果覆盖；单次调用最多 500 项，撤销一项后可以更换。桥模拟 `applying` 的外部状态 setter，不模拟真实父组件忙碌状态；结果提示和请求次数是合成 DOM 证据，不是实际文件操作证据。

`stateful-busy.mjs` 基于独立复验的虚构父层夹具，使用按案保留的 React 状态与刷新引用，覆盖定位和写入的迟到顺序、跨案独立、正常和失败释放、重扫与切案、重复确认事件。此为等效父层，不是实际 Tauri 或原生交互。

检索回执测试从甲案切到乙案再返回甲案，延迟甲案重新扫描。旧检索成功或失败时均须保留扫描忙碌状态，批量标注和移动不可用。扫描完成后核对新检索的案卷、路径和版本，随后通过列表标注和移动新扫描的材料，并核对重复提交的请求次数。

刷新失败保留旧目录和已有选择并明确标为旧快照，禁止新增选择及批量标注或移动。成功重扫后正常清除旧选择、恢复操作；迟到旧成功不解锁失败目录，迟到旧失败不影响新成功目录或其他案卷。

在同锁的项目副本中准备 README 所列的 Node.js 24、项目锁定的 React 依赖及离线 LinkeDOM。以下命令使用已有依赖，无需安装或联网。LinkeDOM 是额外 DOM 替身，不在项目锁文件内：通过 `FILE_SELECTION_LINKEDOM` 显式指定已有 LinkeDOM 的 ESM 入口，或在运行测试的项目本地依赖中提供它；缺少时测试直接失败并提示。`FILE_SELECTION_MODULES` 指向直接含 `react`、`react-dom` 和其依赖的目录，可为项目 `node_modules` 或等价的平铺目录；显式路径错误时直接失败，不回退其他位置。未设置时按 Node 规则从脚本位置解析。下例使用项目 `node_modules`，令组件包旁的 `node_modules` 指向同一目录，确保 runner 和组件共用 React。执行前由经办人在隔离目录设置绝对路径 `TMP` 和已有离线 ESM 文件 `DOM_ENTRY`，然后从项目根目录执行：

```sh
mkdir -p "$TMP/home"
DEPS="$PWD/node_modules"
run() { env -i PATH="$PATH" HOME="$TMP/home" TMPDIR="$TMP/home" "$@"; }
ln -s "$DEPS" "$TMP/node_modules"
run node "$DEPS/rolldown/bin/cli.mjs" desktop/src/features/reader/library.tsx -f esm -p node --external react --external react-dom --external react/jsx-runtime --tsconfig desktop/tsconfig.json -o "$TMP/library.mjs" --log-level silent
run env NODE_ENV=test FILE_SELECTION_LINKEDOM="$DOM_ENTRY" FILE_SELECTION_MODULES="$DEPS" FILE_SELECTION_BUNDLE="file://$TMP/library.mjs" node tests/file-selection/list-selection.mjs
run env NODE_ENV=test FILE_SELECTION_LINKEDOM="$DOM_ENTRY" FILE_SELECTION_MODULES="$DEPS" FILE_SELECTION_BUNDLE="file://$TMP/library.mjs" node tests/file-selection/races.mjs
run env NODE_ENV=test FILE_SELECTION_LINKEDOM="$DOM_ENTRY" FILE_SELECTION_MODULES="$DEPS" FILE_SELECTION_BUNDLE="file://$TMP/library.mjs" node tests/file-selection/stateful-busy.mjs
```

LinkeDOM 的 input、dialog、FormData 行为由夹具模拟。
