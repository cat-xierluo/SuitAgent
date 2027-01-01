# API 配置页本地文档提示回归

以下测试用隔离演示工作区的真实内核 connection.inspect 和无网络的离线 DOM，
覆盖普通接口、指定工具套餐、中国站/国际站及美区地址、三语言文案、迟到回执、
错误协议、非匹配来源和未知状态。不会使用账户、读取密钥或发送供应商请求。

在单独的仓库副本准备锁定项目依赖、可运行的同版本内核及已有离线 LinkeDOM
ESM 入口（不修改项目锁文件）。将组件包放在测试副本内或令其使用同一套
React 依赖。下例的路径是隔离测试输入。

```sh
export SUITAGENT_GUIDANCE_CLI="$PWD/target/debug/suitagent"
export LINKEDOM_ENTRY=/absolute/path/to/linkedom/esm/index.js
export PROVIDER_GUIDANCE_BUNDLE="$PWD/.provider-guidance-fixture.mjs"
node tests/provider-guidance-ui/build.mjs
node --test tests/provider-guidance-ui/render.test.mjs
```

此测试不验证实际 Windows/macOS WebView、外部文档链接的原生打开行为或账号状态。
