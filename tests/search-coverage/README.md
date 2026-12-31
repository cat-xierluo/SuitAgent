# 搜索范围提示定向验证

离线合成 DOM 夹具使用虚构扫描和搜索响应，不执行真实 PDF 解析或 OCR；验证中英日空结果、命中、跳过数、切案迟到、搜索命中旧版本透传和重扫新材料，以及重扫失效、旧成功或失败迟到、清空后新检索的结果与忙碌归属。旧版本透传不等于 Reader 换版定位防护。真实混合图文的无命中反例来自既有隔离 CLI 独验，不由本夹具模拟为真实内核结果。

同一夹具回放 coverage-responses.json 中虚构 CLI 返回的完整空结果、截断空结果、截断命中和截断加跳过四种响应，并单独核对未截断但有跳过项的空结果。

在同锁项目副本中使用既有依赖与私有临时目录，设置绝对路径 `TMP` 及已有 LinkeDOM 的 ESM 入口 `DOM_ENTRY`，从项目根目录执行；不安装、不联网。组件 bundle 与测试共用项目 React，依赖缺失应报错退出。

```sh
mkdir -p "$TMP/home"
DEPS="$PWD/node_modules"
ln -s "$DEPS" "$TMP/node_modules"
HOME="$TMP/home" TMPDIR="$TMP/home" node "$DEPS/rolldown/bin/cli.mjs" tests/search-coverage/entry.ts -f esm -p node --external react --external react-dom --external react/jsx-runtime --tsconfig desktop/tsconfig.json -o "$TMP/bundle.mjs" --log-level silent
HOME="$TMP/home" TMPDIR="$TMP/home" NODE_ENV=test SEARCH_COVERAGE_LINKEDOM="$DOM_ENTRY" SEARCH_COVERAGE_MODULES="$DEPS" SEARCH_COVERAGE_BUNDLE="file://$TMP/bundle.mjs" node tests/search-coverage/search.mjs
```

真实 PDF.js、真实键鼠、辅助技术、Tauri/WKWebView 和安装版未验；不得以合成桥结论代替真实文件或内核测试。
