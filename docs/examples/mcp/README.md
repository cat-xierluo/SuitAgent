# 虚构 OA MCP 示例

在仓库根目录用 Node 24 运行。无需联网、模型、密钥或安装依赖。程序只处理内置的 17、18、19 三条虚构记录，不读取案卷，不提供上传、修改或提交动作。请勿输入真实材料。

```sh
node docs/examples/mcp/inspect.mjs
node --test tests/mcp-connector.test.mjs
```

第一条命令依次启动同一个样例程序的两种配置，每次完成协商、发现、检查缺项和查询状态。两行结果的 `profile` 不同，`rows` 应相同。17 和 18 都待核对，19 缺案卷。

| 固定样例 | 检查缺项 | 查状态 | 输入 |
| --- | --- | --- | --- |
| demo | `oa_check` | `oa_status` | `{"number":"19"}` |
| partner | `intake_review` | `intake_track` | `{"ticket":"19"}` |

[示例消费端](inspect.mjs)只运行随仓库提供的[示例服务](oa-demo.mjs)。绑定由本地配置决定，发现结果用来核对工具、字段和类型。当前做严格比对，字段描述改动也会要求重新核对。错号、返回多余字段或状态矛盾时停止。名称和自报版本只能用于这一对样例的匹配，不能用于鉴定第三方身份。桌面版另有[受限的模拟办理流程](../../EXTERNAL.md)。

单独调试服务可运行 `node docs/examples/mcp/oa-demo.mjs demo`，或将末尾的 `demo` 换成 `partner`。标准输入输出按行交换 JSON-RPC 2.0 消息。客户端发送 `initialize`，核对协议版本 `2025-11-25` 后发送 `notifications/initialized`，再发 `tools/list` 和 `tools/call`。服务还支持 `ping`。结束时关闭标准输入。此处仅演示上述协议子集，未接入桌面或真实第三方服务。
