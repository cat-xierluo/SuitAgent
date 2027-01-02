# 让 Agent 帮我管理 SuitAgent

**新 Skill 从 CLI v1 开始。** 自 0.6.0 起，命令行、[Python 和 Node SDK](../sdk/README.md) 共用[命令清单](../sdk/commands.v1.json)。操作跟随业务命名。首页、工作台和弹窗可以重排，脚本继续用原来的案卷 ID、程序 ID、版本和操作名。

**直接从桌面查用法。** 点侧栏底部「设置 → 高级 · CLI」，再点「查找命令」。搜 `sourceStamp` 或「案卷」，按分组核对必填、可选字段和返回结果。复制帮助可在终端里离线查参数。复制演示命令后自行运行，首次查询会初始化演示区。路径包含本机目录，转发给别人前先检查。授权入口在「设置 → 工作区与提醒」。

## CLI v1

在可执行文件所在目录，macOS 将下文的 `suitagent` 改为 `./suitagent`，Windows PowerShell 改为 `.\suitagent.exe`。加入 PATH 后可原样运行。

```sh
suitagent --version --json
suitagent --help
suitagent matter event --help
suitagent connection generate --help
suitagent schema work.record
suitagent --protocol 1 --demo capabilities
suitagent --protocol 1 --demo matter list
```

前五行不打开工作区，也不启动模型或要求凭证。最后两行在演示区核对当前身份与实际可用操作，再查案。本人和受托助理拿到的操作不同。即使列出某项操作，执行时仍核对工作区、案卷、修订和权限。指定工作区用 `--workspace 绝对路径`，与 `--demo` 互斥。受托身份不能指定路径。

| 调用方要做的事 | 稳定入口 |
| --- | --- |
| 看懂一项能力 | 人看分组或单条 `--help`。程序读 `schema`、`schema matter`、`schema matter.get` 或 `--help --json`。返回 `result.commands`。静态目录包含未获授权的操作 |
| 管案与记录 | `matter`、`client`、`work`、`receipt`、`grant` 等。单案、程序、工作记录及授权分别定位 |
| 找原件和成果 | `file`、`library`、`doc` 等。原件以案卷、相对路径和文件版本定位 |
| 交办和接入 | `agent` 管岗位与任务，`connection` 管服务、预览、确认和移除。已有本机 Ollama 入口继续可用 |
| 管侧栏 | 本人用 `settings.sidebar.get` 查当前版本，`settings.sidebar.update` 调整显示。受托凭据无法更改布局 |
| 管清册与排期 | `project`、`calendar`、`reminders` 等。正式日期回到原案办理 |

**兼容承诺。** 新脚本明确传 `--protocol 1`。保留 0.5 的 `matter.get`、`matter get`、`call matter.get` 及 JSON 参数，标准输入用 `-` 或 `--stdin`。产品小版本可增加操作、可选输入和返回字段。v1 既有操作的含义、权限边界、字段语义和错误处理须兼容。涉及安全收紧时优先拒绝并说明迁移办法。其他破坏性变更须另起协议、提供迁移期和回归样例。脚本忽略未知返回字段，不解析帮助文案、中文错误或清单次序。

**自动验证。** 0.6 的[历史调用样本](../tests/cli-v1.compat.json)固定每个操作的影响、必填与可选字段。它只用于回归，不能在修改当前命令清单时一起重生成。0.6.1 增加的两项侧栏操作独立列在[兼容测试](../tests/protocol.test.mjs)中。运行 `npm test` 同时验旧脚本、静态目录、授权、真实读写和两套 SDK。字段类型、嵌套约束与行为还要用具体业务样例检验。

| 结果 | 如何处理 |
| --- | --- |
| 退出 0 | 业务命令在标准输出写单个 JSON 对象，含 `ok: true`、`protocol`、产品 `version`、点号形式的 `op` 和 `result` |
| 退出 2 | 标准错误有 `ok: false`、`protocol`、`version`、`code` 和供人看的 `error`。标准输出为空 |
| `unsupported_protocol`、`unknown_operation`、`catalog_error` | 停止，检查 CLI 与 SDK 版本。不得静默降级。协议不支持时在打开工作区前拒绝 |
| `usage`、`invalid_json`、`invalid_payload`、`credential_input` | 核对格式和凭据传递方式。密钥只能从标准输入读取 |
| `access_denied`、`workspace_unavailable`、`operation_failed` | 核对身份、目标、版本和当前记录。不可改用本人身份自动重跑 |
| `check_delivery` | 对生成类操作保守处理。先查任务历史、服务回执与本次预览。这个代码本身不能证明请求已经送达或尚未发出 |

## 当前可用的命令

运行 `suitagent --demo capabilities` 查看可用操作，`suitagent --demo matter list` 获取四个虚构事项。去掉 `--demo` 即为个人工作区。命令接受单个 JSON 对象，或用 `-` 从标准输入读取。返回成功 JSON，失败写到标准错误并退出 2。新环境先将可执行文件所在目录加入当前会话的 PATH，或写完整路径。

```sh
suitagent --demo matter.get '{"id":"从列表取得的案卷ID"}'
suitagent --demo work.record '{"id":"案卷ID","branchId":"程序ID","revision":6,"requestId":"R8","note":"已回电，担保材料尚未齐备。","minutes":15,"reviewAt":"2026-12-25"}'
suitagent --demo receipt.get '{"requestId":"R8"}'
suitagent --demo client.summary '{"client":"青禾科技"}'
```

读取后替换实际 ID 与当前修订号。一次登记生成一个新的请求号，断线后原意图可复用同一号。`grant.create` 输入 `id`、`label`、`scope`（`read` 或 `record`）、`hours`（1 到 720）。仅首次返回 token，交给隔离的受托进程设置 `SUITAGENT_GRANT`，并加 `--delegated` 防止凭证缺失时回退本人。`grant.list` 与 `grant.revoke` 由本人操作，撤回输入 `grantId`。无文件隔离的同账户程序仍可直接读原卷。

## 从上次工作接续

0.7 在 v1 增加 20 个操作。以下四组仅供本人使用，调用前按 `capabilities` 和工作区判断。演练收案只在 `--demo` 开放。每次写入都要核对返回值，不能把界面焦点当作目标。

| 事项 | 怎样接手 |
| --- | --- |
| 总表与阅读位置 | `settings.portfolio.get/update` 维护命名视图和默认项。`settings.session.get/update` 维护标签与阅读定位。先读相应修订，更新各自的整组数据，冲突后对照再合并。清空位置不删除文稿和复核意见 |
| 复核草稿 | `review.draft.list` 按案读，`review.draft.put` 保存同一来源的意见，初次修订为 0，`review.draft.delete` 只清理指定版本。对照 `branchId`、`recordId` 和带版本的 `reference`。提交意见仍走原案复核 |
| 历次报送 | `project.report.preview` 用已保存的专项修订、行列 ID、收件方和截止日生成预演。本人核准后 `project.report.confirm` 传 `previewId`，再由 `project.report.list/get/export` 按历史版本查阅、导出。同一次确认重试只保留一版 |
| 演示区收案 | `filing.list` 核现状，`filing.prepare` 绑定当时版本。本人按 `filingId`、`stamp` 确认 `filing.confirm` 或放弃 `filing.discard`。响应丢失用 `filing.reconcile` 查原单，另行确认 `filing.record` 才在原案登记。不得预填确认代替本人核对 |

文书的两项操作见[留版](#word-稿件暂存与提醒)。可运行 `suitagent schema doc.snapshot`，核对本机版本可用的参数。

## 0.8 的交接与回传

v1 目录在 0.7 的基础上增加 18 项，共 118 项。运行 `suitagent schema agent.correction.record` 可离线查参数，实际可用范围仍取决于身份和工作区。MCP 的 stdio 启动命令独立于这 118 项业务操作。

| 从哪个页面接手 | 命令与验证 |
| --- | --- |
| 单案 → 个人关注 | `attention.list` 读本人设置。`attention.put` 传 `id`、`branchId`、关注记录的 `revision`、`days` 与 `decision`。首次用 0，天数可设 1 到 3650 或 null。空决定表示已处理。案卷的修订不变 |
| 专项 → 批量操作 | `project.batch.preview` 传 `id`、`revision`、`changes` 与 `additions`。旧行为 `{rowId,values}`，新增为 `{id,code,name,values}`，值按可见字段 ID 给出。核对汇总、每格前后值和内核返回的 `addedRows`（实际待新增的完整行，保持顺序，`matterId` 为空、`closed` 为 false；无新增时为空数组）。`additions` 仍为计数；旧 CLI 若不返回 `addedRows`，不要把缺失字段当作空数组或已核对明细。再用 `project.batch.apply` 传原 `previewId` 与独立 `requestId`。复读 `project.get`，不要复用别的提交号 |
| 工作日历 → 文件交换 | `calendar.exchange.export` 取 `items:[{id,revision}]`、明确的 `includeTitle` 及新 `.ics` 路径。建议不带标题。回传用 `calendar.exchange.import` 传 `path`，以 `calendar.exchange.list` 查待核。本人决定后才用 `calendar.exchange.decide` 传建议的 `id`、`action:keep/accept` 和 `confirm:true`。断开文件交换用 `calendar.exchange.disconnect`，需本人确认，旧文件不再可用 |
| 设置 → 外部办理 | 演示区本人用 `connector.get` 查目标，`connector.probe` 测 `demo` 或 `partner`，`connector.bind` 明确指定 `profile` 和绑定的 `revision`。回到原库用 `native`，仍按绑定版本重核 |
| 委托管理 → 交给外部助理 | 演示区本人先核案卷及程序，`handoff.create` 传 `id,branchId,revision,attachments,label,hours,service,bindingRevision`。专用凭证只返回一次，按案用 `handoff.list` 查看，`handoff.revoke` 传 `id` 和 `grantId`。具体启动方式见[受限演练](EXTERNAL.md#从一张核对单演练) |
| 工作稿 → 交助理核对选段 | `agent.assign` 扩充可选 `correction`，配合 `agent.correction.rebind`、`agent.correction.inspect` 和 `agent.correction.record` 使用，见下文 |

### 验证一段改稿

1. 用 `file.read` 核对已保存 DOCX 及其版本。交办给 `research`，把单段内可唯一定位的原文放入 `correction:{path,version,quote}`，把所据 PDF 的相对路径、版本和从 1 开始的物理页放进 `reference:{path,version,page}`。不用接力任务。交办之后的命令都传同案的 `id,taskId,revision`，每次取最新任务修订。
2. `agent.run` 后会进入待复核。若原件已更换，核过新版原页才对待复核或已退回的任务调用 `agent.correction.rebind`，传新 `reference` 和 `confirm:true`。重新执行，`agent.history` 可查此前的结果。认可用 `agent.review` 的 `accept`。这一步保留建议，工作稿原件不变。
3. 本人在原稿只改这一处并保存。用 `agent.correction.inspect` 比较 `before`、`after`、`sources` 和原建议记录。文件标识变化须核案名及稿件身份。页眉、页脚、其他受保护部件或选段外正文有变化就回稿复核。仅核对可提取正文，不代表格式、批注、修订已检查。
4. 本人逐字核准后，用 `agent.correction.record` 原样回传预览的 `stamp` 和 `confirm:true`。若 `needsSourceConfirmation` 为真，先比较 `observedSourceVersion` 与认可时的旧版本。只有本人明确选择仅按原决定登记，才可加 `acknowledgePriorSource:true`。新依据未获认可。任一版本改变都重新预览。
5. 断线重试先查原任务。若核对结果已有 `recordId`，原案已登记，用原确认补齐任务状态即可，不得另记一条工作。即使程序办结或归档也只允许恢复原登记，不新增登记。归档后不在任务列表显示，按先前保存的任务标识核查。

## 消息与岗位推荐

0.8.1 在 v1 目录新增 7 项，共 125 项。静态目录描述能调用的名字，实际入口先查 `capabilities`。以下命令必须由本人在相应工作区调用。外部收件进程只拿到下面列出的两个 MCP 工具。

| 目的 | 操作与核对 |
| --- | --- |
| 给研究岗推荐服务 | `connection.routes` 读表修订。用 `connection.route` 传该 `revision`、`roleId`、`profileId`、服务的 `profileRevision`、支持的 `model` 和 `confirm: true`。取消时将 `profileId` 设为 `null`，省略版本和型号。服务已变、已移除或不可用时重新选 |
| 只为一项任务改选 | API 服务的 `connection.preview` 可传 `modelOverride`，限已保存型号。向 `connection.generate` 原样传回同一个型号、预览凭据和原参数。已有程序按程序配置运行 |
| 演示短时授权 | `channel.bind` 绑定 `id`、`branchId`、`roleId`、案卷 `revision`、`label`、`hours`（1 至 24）、`kind` 和 `confirm: true`。飞书另传 `peer`。返回的凭证仅此一次，建议用桌面签发。丢失时先查列表，按授权编号撤销 |
| 模拟投递与核对 | `channel.simulate` 传 `bindingId`、`requestId`、`text`。`channel.list` 查询原话、回执与当前状态。仅演示区可用 |
| 本人决定 | `channel.decide` 传 `receiptId`、来件 `revision`、`decision`、`confirm: true`。忽略用 `dismiss`。转交办用 `queue`，另传案卷 `matterRevision` 和本人指令 `instruction`。结果不明时先查原回执，不更换意图重复提交 |
| 撤销 | `channel.revoke` 传 `bindingId` 与 `confirm: true`。禁止再投递和查询，不抹去已发生的交办 |

### 给外部进程的两个工具

用配套独立 CLI 作为可执行文件，传入参数数组 `["--demo","--delegated","--protocol=1","mcp","serve"]`。把桌面显示的 `SUITAGENT_HOME` 和一次性显示的 `SUITAGENT_GRANT` 只交给相应的可信本机子进程。不要放进命令行、日志、仓库、模型提示或聊天。仅持有消息授权的进程无权调用本人 CLI。单独的程序若拥有同一操作系统账号的完整磁盘和进程权限，仍需在系统层隔离，不能靠这份凭证限制它。

- 外部助理使用 `kind: "claw"`。工具 `suitagent_request_submit` 只收 `requestId` 和原话 `text`。同号同文可查回，同号改文不能复用。
- 飞书接收程序使用 `kind: "feishu"`。工具 `suitagent_feishu_receive` 只收绑定的私聊文本事件投影，用 `message_id` 去重。授权中的 `peer` 要明确 `appId, tenantKey, chatId, openId`。平台登录、验签、时效与解密交给另行部署的可信接收端。
- 两者都只用 `suitagent_request_status` 和原 `requestId` 查询。成功时只返 `receiptId` 和 `state`。`pending` 待本人核对，`queued` 已排队，`dismissed` 已忽略。没有办结、客户送达或对外提交的含义。见 [SDK 离线演练](../sdk/README.md#离线演练外部请求)。

## 从终端管理侧栏

下例在全新演示区将专项管理台和助理任务收进「更多」，保留最近更新。在已有工作区先读当前值，按需合并 `hidden`，把示例中的版本换成实际 `revision`，最后再读一次。重新激活桌面窗口或点刷新即可核对。

```sh
suitagent --protocol 1 --demo settings.sidebar.get
suitagent --protocol 1 --demo settings.sidebar.update '{"revision":0,"hidden":["projects","agents"]}'
suitagent --protocol 1 --demo settings sidebar get
```

- `available` 列出所有可收起的入口。传入 `hidden` 会整体替换收起列表，传 `[]` 可全部显示。只写 `showRecent` 则保留现有入口。两个字段至少传一个。
- 恢复默认时使用最新版本和 `"hidden": [], "showRecent": true`。版本冲突先重读，合并自己的调整再保存。没有变化时版本不增加。
- 「更多」和「设置」永久保留。演示区和个人区分别保存，调整布局不改变权限、提醒和办案记录。受托进程可查静态说明，无权调用这两项操作。

## 连接自己的服务

[设置 → 模型与 Agent](CONNECTIONS.md)说明了预设、密钥和本机助理的限制。下列操作只做本机检测和查询。命令中的示例地址不会被访问。

```sh
suitagent --demo connection list
suitagent --demo connection discover
suitagent --demo connection inspect '{"baseUrl":"http://127.0.0.1:3425/v1/chat/completions"}'
suitagent schema connection.save
```

1. 本人用桌面保存，或把一个 JSON 对象经标准输入交给 `connection.save -`。CLI 密钥模式限 `system` 与本机回环的 `none`。会话密钥限保存它的桌面进程。注册本机程序时，把检测结果的 `items[].id` 传给 `harnessId`，同时传入对应 `path`，启用前明确确认。
2. 确需请求目录或试答时，向 `connection.models` 或 `connection.test` 传接入的 `id, revision, confirm: true`。用返回的新版本接着操作。目录、试答和含案情请求各自确认。
3. 向 `connection.preview` 传 `id, taskId, revision, connectionId, connectionRevision`，其中 `id` 属于案卷，`revision` 属于任务。检查 `destination`、`sources`、`body` 或 `stdin`。取消传 `approvalId` 给 `connection.dismiss`。
4. 确认后把原参数、`approvalId, sourceStamp, confirm: true` 交给 `connection.generate`。网络错误不自动重试。新预览若标记 `uncertain`，先检查上次发送结果。本人明确决定再次发送才加 `acknowledgeUncertain: true`。成功的答复仍需复核。

已启用的 Codex 或 Claude 可单独查询程序版本（不必试答）：

```sh
suitagent --demo connection.version '{"id":"接入ID","revision":1,"confirm":true}'
```

此操作只接受当前接入及其修订号，使用已启用程序的固定 `--version` 参数，不传案情、不请求模型、不更新软件。必须本人明确确认，因为外部程序仍有自己的权限。结果 `read` 表示读到可识别版本，不证明登录、模型能力或参数兼容；`missing` 表示未发现，`changed` 表示程序身份已变，`unavailable` 表示不能运行，`unknown` 表示无法确认（包括超时、执行失败或无法识别输出）。非 read 的 `version` 为 null。每次重新读取，不更改接入修订或试答状态。

## 本机助理的发行版本参考

```sh
suitagent --demo connection.update.inspect '{"id":"接入ID","revision":1,"confirm":true}'
suitagent --demo connection.update.inspect '{"id":"接入ID","revision":1,"confirm":true,"checkLatest":true}'
```

第一条仅按已确认程序身份读取当前版本；第二条另明确请求厂商公开的 latest 参考：Codex 使用 [OpenAI 发布频道](https://releases.openai.com/codex/channels/latest)，Claude 使用 [Anthropic 官方文档中的 latest 指针](https://code.claude.com/docs/en/self-hosted-agent-proxy-setup)。不会因发现或设置刷新自动查询，没有自定义地址，不转发本机路径、版本、接入内容或凭据，不跟随重定向、不自动重试。实际安装可能来自 npm、系统包管理器、自管安装或其他渠道，并不必然对应厂商 latest 参考。

结果中的 `current` 是本次本地读取；`referenceChannel` 为 latest 或 null，`referenceSource` 为查询的固定厂商地址或 null，`officialReferenceVersion` 为实际读到的上游版本或 null。`referenceHigher/Equal/Lower` 仅比较版本优先级，绝不表示已安装渠道存在可用更新、可以降级或已处于最新版；默认 `notRequested`，不明或查询失败为 `unknown`。如果期间程序身份或本地版本改变，拒绝旧观察；接入修订变化也拒绝。路径外观只提供 `sourceHint`（无匹配为 null），`sourceVerified=false`、`managedUpdate=false`。本操作不包含安装/更新、用户配置读取、登录或模型试答，也不改变接入修订或试答状态。外部程序仍拥有独立权限。

## 岗位助理和复核

以下操作只接受工作区本人身份。外部助理凭证只向受托进程开放已批准的台账字段，不能调用内置岗位、连接模型或替本人复核。桌面「Agent 首页」「助理任务」和 CLI 是同一个任务库。

```sh
suitagent --demo agent.list
suitagent --demo agent.assign '{"id":"案卷ID","branchId":"一审程序ID","roleId":"research","prompt":"核实送货回单的签收范围","requestId":"研究交办01","reference":{"path":"案内相对路径","version":"原件摘要","page":2}}'
suitagent --demo agent.run '{"id":"案卷ID","taskId":"交办返回的任务ID","revision":1}'
suitagent --demo agent.history '{"id":"案卷ID","taskId":"任务ID"}'
suitagent --demo agent.review '{"id":"案卷ID","taskId":"任务ID","revision":2,"action":"return","feedback":"补充技术验收的原文位置"}'
```

命令中的中文是待替换值。下次操作用该任务返回的 `revision`，和案卷修订分开。敏感参数通过标准输入传入。任务只保留在工作区，点击「确认写入」或本人执行 `agent.review` 的 `accept` 才写一条原卷记录。相同交办重试用原请求号和参数。

| 操作 | 作用和约束 |
| --- | --- |
| `agent.list`、`agent.role` | 可用 `id` 限定案件。改岗位用 `roleId, name, instruction, revision`。已有任务保留交办时的岗位偏好 |
| `agent.assign` | 案管 `manager`、研究 `research`、文书 `writer` 各发一单。建议带 `expectedMatterRevision` 核对交办时的案卷修订。可附一份 `reference`，单案相对路径与摘要来自 `library.scan`，PDF 指定物理页，省略默认第一页。可给 `parentId` 接续同案同程序已有结果 |
| `agent.run` | 待执行或已退回任务可运行内置规则。复读来源后生成待本人核对的材料摘录、行动清单或文书提纲。受限于可提取正文，未调用法律数据库 |
| `agent.review` | `accept` 采用，`return` 带 `feedback` 退回，`cancel` 取消。变更过的案情或版本须重跑，变更过的上游成果须重新交接 |
| `agent.export` | 使用已采用任务的 `id, taskId, revision, path`，在原卷内新建 DOCX。路径为卷内相对路径，核对采用回执、原件和新文件名，拒绝覆盖旧稿 |
| `agent.history` | 以 `id, taskId` 读事件与最近 50 次产出。退回不覆盖旧结果 |
| `agent.evidence` | 以 `id, taskId` 查询采用、实际改稿、导出及运行元数据。仅本人；采用、改稿核对原案及持久回执，历史登记与当前文件状态分开显示；原任务无证时不猜测文件归属。旧导出尚无持久任务回执，明确标记 `unrecorded`（不等于从未导出）；连接元数据不证明外部交付。运行元数据每页最多50条，用返回的 `runs.nextBeforeRevision` 作为下一次 `beforeRevision`，直到 null。 |
| `agent.models`、`agent.preview` | 主动读取本机 Ollama 模型名和版本。用 `id, taskId, revision` 本地预览 `system`、`prompt`、来源及 `sourceStamp`。预览不会把文字发给模型 |
| `agent.generate` | 同一任务及修订，另传已核对的 `model, modelDigest, sourceStamp, confirm: true`。模型版本来自 `digests[model]`。等待期间可继续改案，回写前重核原任务与输入。错误时保留原任务 |

原有 `agent.models` 和 `agent.generate` 使用固定的本机地址 `127.0.0.1:11434`。SuitAgent 不代装模型，不主动连接，拒绝已知远端标记。本机服务也必须可信，建议按 [Ollama 的本地模式说明](https://docs.ollama.com/cloud)关闭其云端能力，核实服务的配置和运行位置。名称、模型清单或本机地址都不能单独证明数据不会离开设备。模型返回按纯文本展示，不执行指令。命令受当前系统账户权限约束。

## 专项清册

以下操作只向本人开放。第一次在独立演示工作区运行时，会留下一个虚构专项，重复相同请求返回原回执。

```sh
suitagent --demo project.create '{"requestId":"demo-bank-create-01","name":"虚构银行第二批","client":"虚构银行","kind":"诉讼","category":"催收","fields":[{"id":"filed","name":"立案","type":"node","required":true}],"rows":[{"id":"r19","code":"0019","name":"待关联第十九案","matterId":"","values":{},"closed":false}]}'
suitagent --demo project.list
suitagent --demo project.get '{"id":"替换成专项ID"}'
suitagent --demo project.patch '{"id":"替换成专项ID","revision":1,"rowId":"r19","requestId":"demo-bank-19-01","values":{"filed":"done"}}'
```

最后两行先替换 ID，修订使用最新读取的专项值。字段类型为 `text, number, money, date, select, node`。值用字符串，空值用空串，金额保留至两位小数，节点完成写 `done`。办结传 `closed:true`。编号和标题必填，编号按文本保存。清册更新不改原案台账。

| 其他操作 | 输入与回读 |
| --- | --- |
| `project.save` | 在 `project.get` 的完整结果顶层加新的 `requestId`。保留原 `revision, updatedAt`、已有行列 ID 和已保存字段类型。失败后查最新版，禁止盲目覆盖 |
| `project.preview` | 将简单 XLSX 编码为 `base64`，走标准输入。先取 `sheets`，再加 `sheet` 取表头、行值与行号。仅表头和数据均为空字符串的末端列不纳入预览；保留内部空列、实际值与行号，有实际值超过原表头仍报错。预览不写清册，字段映射与确认后再保存 |
| `project.export` | 提供已保存专项的 `id, revision, rowIds, path`，目标为尚不存在的本机绝对 XLSX 路径。按行 ID 选取，仅写编号、标题和可见字段。回读行数并核对内容 |

## 文件整理

下列命令仅本人可用，示例中的 `id` 与版本来自当前工作区。移动原件先运行计划，再由本人确认同一批路径。GUI 与 CLI 都会在执行时重验。

| 操作 | 参数及用途 |
| --- | --- |
| `file.intake` | `sources` 为绝对路径数组。仅预览，返回 `items` 中的路径、名称、大小、版本与独立的 `rejected` 列表 |
| `file.import` | `id, revision, sources`，从预览继续时传原 `items` 作为 `expected`，`sources` 只含对应路径且顺序一致。逐项核对 `saved` 与 `rejected`。可用已存的相对路径和版本明确交办 |
| `library.scan` | `id`，可选 `deep:true`。返回路径、摘要、状态、标注、每项修订、跳过数与筛选列表 |
| `library.annotate` | `id, items`。每行携带 `path, version, revision, favorite, tags, groups, note`，全量替换该行标注，批量冲突时拒绝整批 |
| `library.relink` | `id, path, target, version, revision`。确认原件移位或同路径新版，保留旧工作记录 |
| `library.view.save`、`library.view.delete` | `id, name, revision`。新建为 0。保存另需 `filter` 中的 `query, tag, group, extension, scope` 字符串和 `favorite` 布尔值 |
| `file.excerpt`、`file.locate` | `id, path`。前者提取可读文字，PDF 可指定从 1 开始的 `page`，可带 `version` 防换版。后者仅返回系统路径 |
| `file.mkdir` | `id, path`，在已存在的父目录下新建一层 |
| `file.plan`、`file.relocate` | `id, items`。每行 `path, target, version`。仅当计划的 `canApply` 为真才继续。逐项检查 `moved` 与 `problem`，原件移动与标注接续可能部分成功 |
| `matter.rebind.preview`、`matter.rebind` | 仅本人在个人区可用。先提供 `id, revision, path`，目标为绝对目录。确认时原样带回预览的路径、摘要和 `targetIdentity`，另给新 `requestId`。同一次确认重试沿用原号 |

### 原卷移动与原位置恢复

目录确实移走时，原位置须已空出。若只是 Mac 重启或重新挂载后设备号变化，请交给本人在原位置核对，不能把另一目录当成原件。本机支持持久标识的 APFS 还会比对目录编号、卷标识和创建时间。已保存的证据不符、台账冲突或存在未确认写入时，先保留现场并核实来源。

| 预览返回的 `identityStatus` | 本人确认的条件 |
| --- | --- |
| `matched` | 核对移动后的路径和案卷。按预览确认 |
| `unknown` | 可能是已保存卷证据匹配但设备号变化，也可能是移动时缺少旧身份。本人核实唯一原件后才可传 `acceptUnverified: true` |
| `legacy` | 设备号变化且没有历史卷标识。软件无法证明原件。本人核实原目录、确认今后唯一工作目录后，除上述标记外还需亲自确认 `confirmOriginalId` 为本案 `id` |

不要在脚本里自动补齐确认项。预览过期后重新核对。原位置恢复只更新本机绑定和回执，案卷文件与台账修订保持原样。

## 阅卷、复核与日历

- `file.list`、`file.read`、`file.search` 输入案卷 `id`，分别追加可选目录 `path`、文件相对路径 `path`、关键词 `query`。命中携带物理页码及内容版本。批量添加材料使用 `file.import`，附 `revision` 和文件绝对路径数组 `sources`。结果分列已复制、重复和失败原因。
- 复核由 `work.record` 原子登记。传 `reference` 的相对路径、页码及读取版本，再传 `review` 的 `action`、`subject` 和接续时的 `parentId`。退回还需 `owner` 和 `reviewAt`。只给登记权限的助理不能借此代替律师复核。
- `calendar.list` 合看日程。个人安排用 `calendar.save` 或 `calendar.delete`。原案正式日期用 `matter.event.save` 与 `matter.event.delete`，同时携带案卷修订和日程修订。见[可运行示例](../tests/workspace.test.mjs)。
- 庭期待核提议：`calendar.proposal.preview` 传案卷 `id`、程序 `branchId`、`title`、`source` 及本人读到的完整 `start`、`end`（未知留空），可带原正式庭期 `eventId`。`source` 为 `{kind:"file",path,version,quote,page?}`（版本原文须可核）或 `{kind:"manual",note}`。预览返回缺项、原正式值与 `stamp`，不计算日期。`calendar.proposal.stage` 原样传这组参数、`stamp`、`requestId`、`confirm:true` 仅暂存候选。`calendar.proposal.list/get` 读历史及核验状态；修订先以同一 `proposalId`、当前 `revision`、新内容重新预览再 `calendar.proposal.revise`；`calendar.proposal.withdraw` 传 `id`、`proposalId`、`revision`、`requestId`、`confirm:true`，保留历史。相同写入意图重试复用请求号，回执为当时结果，当前状态以查询为准。本人可用；提议不修改案卷、正式日历或系统提醒，不会自动采用。若原文或原案发生变更，重新预览核对。

## Word 稿件、暂存与提醒

所有文书操作只对本机本人开放。先用 `suitagent --demo matter list` 找到青禾案的 `id`。批量数据和二进制的 Base64 通过标准输入传入。传入相对路径时，目录由已登记案卷确定。

| 操作 | 如何核对 |
| --- | --- |
| `doc.list`、`doc.stat`、`doc.read`、`doc.versions` | 列表传 `id`，其余附 `path`。读取结果含 `fileId` 和十六进制 `sha256`。送审引用采用 `file.read` 给出的带前缀版本 |
| `doc.create`、`doc.save` | 传 `id`、`path`、`base64`。保存还要传上次读到的 `expectedSha256` 和 `expectedFileId`。冲突时重读、对照或明确 `saveCopy`。旧脚本的 `final` 原样复制已存版本，不做新流程的内部内容检查 |
| `doc.inspect`、`doc.snapshot` | 都传 `id`、`path`、`expectedSha256` 和 `expectedFileId`。先检查风险与属性，再按相同版本传 `mode` 留版。`internal` 保留全部内部内容，`final` 要求检查通过。均不移除内容或外发 |
| `draft.list`、`draft.read` | 本案的本机恢复副本。读取须携带 `draftId` 与 `revision`。若 `externalChanged` 为真先核对原件 |
| `draft.put`、`draft.drop` | 给编辑器暂存及清理。以草稿版本作条件更新，首次写入用 0。清理只针对指定版本，不影响案卷原稿。断线先核对现状再重试 |
| `reminders.status` | 只读最近一次核对情况。启停与核对请求由个人区桌面发起，成功排入系统不保证已送达 |

参数细节见[文书接口](../crates/editor/README.md)和[跨进程测试](../tests/documents.test.mjs)。台账的一次性请求号不适用于文书、草稿或通知。
