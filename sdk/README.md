# 为 Skill 调用 SuitAgent CLI v1

这里有 Python 3 标准库客户端、Node.js ESM 客户端和 TypeScript 声明。它们共用同目录的 `commands.v1.json`。复制时保留整个 `sdk` 目录，优先配合同包 CLI。0.6.1 增加本人的 `settings.sidebar.get` 和 `settings.sidebar.update`，使用前先查 `capabilities`。0.7 的[接续、报送与演练](../docs/CLI.md#从上次工作接续)沿用两套 SDK 的通用调用。定稿请先查 `doc.inspect` 再用 `doc.snapshot`，旧 `doc.save` 的原样复制路径不检查内部内容。旧版 CLI 不支持新增操作。无需包管理器、API 密钥或启动桌面。当前供本地试用。

## 先查一宗演示案

在源码仓库根目录运行 `cargo build --locked -p suitagent-kernel`，再进入 `sdk` 目录。下面两段示例默认使用 `../target/debug/suitagent`，Windows 自动选择 `suitagent.exe`。若使用自定义 Cargo 输出目录、发布构建或已有独立 CLI，请先把 `SUITAGENT_CLI` 设为该可信程序的绝对路径。带有同级可执行文件的便携包可指定包根目录里的 `suitagent` 或 `suitagent.exe`。

两个示例都只用新建的临时演示目录。可在 `sdk` 目录中将它们分别保存为 `example.py`、`example.mjs`，用 `python3 example.py` 或 `node example.mjs` 运行。

```python
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from suitagent import SuitAgent

binary = "suitagent.exe" if os.name == "nt" else "suitagent"
cli = os.environ.get("SUITAGENT_CLI") or str((Path("../target/debug") / binary).resolve())
with TemporaryDirectory() as home:
    client = SuitAgent(executable=cli, home=home, demo=True)
    assert "matter.get" in client.capabilities()["operations"]
    first = client.matters()[0]
    print(client.matter(first["id"])["name"])
    print(client.schema("work.record")["required"])
```

```js
import { SuitAgent } from './suitagent.mjs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'

const binary = process.platform === 'win32' ? 'suitagent.exe' : 'suitagent'
const executable = process.env.SUITAGENT_CLI || resolve('../target/debug', binary)
const home = await mkdtemp(join(tmpdir(), 'suitagent-example-'))
try {
  const client = new SuitAgent({ executable, home, demo: true })
  if (!(await client.capabilities()).operations.includes('matter.get')) throw Error('缺少查案权限')
  const [first] = await client.matters()
  console.log((await client.matter(first.id)).name)
  console.log(client.schema('work.record').required)
} finally {
  await rm(home, { recursive: true })
}
```

## 离线演练外部请求

桌面「设置 → 消息与 Claw」的模拟来件不需要 Node.js。只有要调试外部进程的开发者才需要此示例。

将仓库内的 `sdk` 目录复制到单独的 Node.js 项目，使用已安装的 `@modelcontextprotocol/sdk` 1.x。示例使用 Node.js 24 和 MCP SDK 1.32.1 验过。在该项目运行下面的命令，末尾替换为已构建的命令行程序的绝对路径。Windows 使用 `suitagent.exe`。

```sh
node sdk/channel-demo.mjs "/absolute/path/to/suitagent"
```

会临时创建一个演示目录，分别以外部助理和飞书接收端身份启动本机 stdio。每路只给一次演练的短期授权，投递同一消息两遍，核对同一个回执。示例中的独立本人客户端忽略该消息，再撤销授权。会打印两行 `demo PASS`，退出时移除本次创建的临时目录。不会创建个人案件、发起外部模型调用、启动飞书或回信。授权环境中请勿运行这个扮演本人的示例。

接入时将本人和外部进程分开。外部进程只用自己的受限 MCP 客户端，不能交给它本人 SDK 权限。可信的飞书接收端负责验证来源、时效、防重放和解密，再把事件传给 `feishu.mjs` 的 `relayVerifiedFeishuEvent(client, envelope)`。映射函数只核对本版事件类型与字段，无法证明消息来自平台。没有可信接收端时不要暴露公网入口。凭证通过专用子进程环境注入，不写入配置示例、日志或聊天。

### 让 OpenClaw 只看到两个工具

在空白的演示环境中，由本人在「设置 → 消息与 Claw」选择外部助理，指定青禾案、一审、研究岗位和期限，核对后创建。下面是独立测试配置片段。将 `command` 换成已构建 CLI 的绝对路径，将 `SUITAGENT_HOME` 换成这次演示使用的工作区根目录。只有这个测试进程通过环境变量 `SUITAGENT_DEMO_GRANT` 收到一次性显示的凭证，文件里只保留变量引用。使用隔离测试配置，保留原来的个人配置。

```json
{
  "mcp": {
    "servers": {
      "suitagent": {
        "command": "/absolute/path/to/suitagent",
        "args": ["--demo", "--delegated", "--protocol=1", "mcp", "serve"],
        "env": {
          "SUITAGENT_HOME": "/absolute/path/to/demo-workspace-root",
          "SUITAGENT_GRANT": "${SUITAGENT_DEMO_GRANT}"
        }
      }
    }
  }
}
```

用该配置运行 `openclaw mcp probe suitagent --json`。OpenClaw 2026.6.6 下应只列 `suitagent__suitagent_request_submit` 和 `suitagent__suitagent_request_status`。检查本身不投递。提交参数为 `{"requestId":"trial-01","text":"核对演示回单"}`，同一请求查状态只传 `requestId`。返回受理号和状态。本人在桌面确认或忽略，结束后撤权并退出该隔离进程。若出现其他工具，停止演练并核对启动参数与授权。程序限制的是这条 MCP 通道，不会收回外部程序本来就有的本机文件权限。

## 给实际 Skill 的约定

- `schema(op)` 只读 SDK 随附的目录，省略参数可取全表。每个操作有用途、必填和可选顶层字段、影响类型及结果说明。按 `capabilities().operations` 与目录的交集决定可用操作。服务端仍会核对目标、版本和条件字段。
- `home` 需为绝对路径，默认沿用 `SUITAGENT_HOME` 或应用缺省目录。只有 `demo=true` 才使用演示区。受托调用在子进程环境设置 `SUITAGENT_GRANT` 并指定 `delegated=true`，授权缺失会失败。不要把授权放进提示词或命令行。
- `call(op, payload)` 调用 `--protocol 1`，请求体走标准输入，直接返回成功信封中的 `result`。失败的 `SuitAgentError.code` 是进程退出码，`reason` 是识别出的机器错误类别。无法确定时为 Python 的 `None` 或 JS 的 `null`。参数校验也可能直接抛出类型或值错误。不要解析中文提示或记录原始参数。
- 老 Skill 可继续使用 `matter.get` 或 `matter get`，SDK 一律用点号。读出本案 ID、目标程序和当期修订，写 `work.record` 时给这次意图独立的 `requestId`。若中断，先查 `receipt.get`，同意图重试保留原参数。SDK 不会自动重试。
- 本人收件查询：`receipt.get` 的 `intake-check` 分支返回 `{intakeProtocol: 1, state: "check", blocked, reason}`。当 `blocked` 为 true 时，`reason` 区分 `pending`（未知写入）、`rejected`（已有拒绝回执，可能留有未完成文件）和 `duplicate`（版本重复）。所有原因均阻止当前收件；多个重合记录中未知写入优先。已记录拒绝不证明未写入，需要人工核对历史与当前收件目录，不自动重发。旧客户端遇到不认识的原因应保守地停止收件。
- `connection.save` 的密钥字段只经标准输入交给 CLI。命令行仅支持系统凭据或限本机回环的无密钥接入。桌面的临时密钥不能跨进程复用。

## 需要发送案情时

1. 仅本人可操作。选择已有待执行或已退回的任务及服务，组装 `{id, taskId, revision, connectionId, connectionRevision}`。第一项为案卷 ID，`revision` 为任务版本。调用 Python 的 `preview_connection` 或 JS 的 `previewConnection`。
2. 将目标、模型、来源及 `body` 或 `stdin` 展示给本人。取消时调用 `connection.dismiss`，只传 `approvalId`。若 `uncertain` 为真，先向服务核对上次发送结果。
3. 确认后，用原参数加预览的 `approvalId`、`sourceStamp` 和 `confirm: true` 调用 `generate_connection` 或 `generateConnection`。上次结果不明时，须经再次决定才加 `acknowledgeUncertain: true`。凭据只用一次，有效期 10 分钟。成功结果留在待复核。
4. 收到 `check_delivery` 时暂停，查看任务和服务记录。所有标记为 `request` 的操作在 SDK 都要显式确认，包括目录读取和试答。演示区也会产生真实请求，可能计费。
