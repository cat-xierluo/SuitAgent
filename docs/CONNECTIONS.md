# 模型与 Agent

**不开通服务也能使用案管和本机规则。** 想让自己的模型参与某一项交办时，先在侧栏底部「设置 → 模型与 Agent」配好入口，再从「Agent 首页」或「助理任务」选用。演示区和个人区分别配置。即使使用虚构案卷，访问已配置的服务也可能联网和计费。

从首页的执行方式菜单也能直达此处。选「首页使用」可带着已保存的服务回到首页。要回原来的页面，点设置标题旁的返回箭头。岗位名称和偏好在「助理岗位」修改，只影响新交办。向外部 Agent 授予单案权限走「工作区与提醒 → 受托 Agent 授权」。命令参考见「高级 · CLI」。

## 先用一条无案情消息试通

1. 点「添加模型服务」。选预设，或粘贴基础地址、完整调用地址。核对实际主机、协议和模型名。地址识别只在本机进行。自建网关不一定能从地址推断协议，必要时手动指定。
2. 选择密钥保存方式。建议先用「当前会话暂存」。桌面进程退出后重新填写。也可明确选择 macOS 钥匙串或 Windows 凭据管理器。命令行只能用系统凭据或本机回环的无密钥模式。不要把密钥拼在地址里。
3. **保存不会联网。** 点「读取模型」才会访问目录。首次没有指定模型时核对自动选中的第一项。部分服务没有目录接口，可直接填模型 ID。点「试答」只发“仅回复 OK”。目录可用、试答成功、实际回答质量要分别判断。
4. 回首页选青禾案一审，交办“根据回单列出待核问题”。先在本机留一条任务，再点「预览发送」。逐项看清目的地、模型、原件出处和实际请求内容。选两个岗位就分两次确认。取消保留本机任务，已发出的请求无法撤回。
5. 核对答复与来源。可退回、接力，决定采用后再登记工作记录。服务报出的型号只作参考，网关后的供应方、路由和日志保留策略要向运营方核实。

## 岗位使用不同的模型

例如，同一服务已读取两个型号。到「岗位默认模型」给研究岗位选其中一个，给文书岗位选另一个。先核对岗位、服务、协议和型号，再确认保存。切回「助理任务」时可以接受推荐，或在「本次型号」改选。发送前核对实际目标和内容。撤销一次预览不会改掉岗位设置。

服务修改、移除或失效时须重新选择。要取消岗位推荐，请在该岗位明确选择清除并确认。研究岗位已选的型号不改变文书岗位或服务原默认值。推荐不会触发目录请求、登录或模型调用。

「消息与 Claw」接收受限请求，「模型与 Agent」决定为任务使用哪个服务。外部消息授权无法读案、代选模型或代你发起调用。不要在模型密钥栏填写机器人、工作区或网关的管理令牌。

## 选哪种入口

| 入口 | 可用方式 | 需要留意 |
| --- | --- | --- |
| Magpie、Ollama | 本机兼容接口，缺省分别是 `http://127.0.0.1:3425/v1` 和 `http://127.0.0.1:11434/v1` | 按实际端口及访问凭据修改。Magpie 的模型可填 `group/组名`。本机服务也可能转发到远端 |
| OpenAI、Anthropic、Google Gemini | 分别预设 Responses、Messages 和 generateContent | 可切换到与网关实际一致的协议 |
| DeepSeek、阿里云百炼、Kimi、智谱 GLM | 预设 Chat Completions 兼容地址 | 业务空间、地域、编码套餐可能有不同的服务地址 |
| 自定义 API | 可手选以上四种协议 | 远端仅 HTTPS。明文 HTTP 和免密仅接受受支持的本机回环地址。API 请求不随系统代理或重定向跳转，不自动尝试其他协议 |
| Codex CLI、Claude Code | 在「本机助理」核对检测出的可执行文件，明确启用后才可试答或交办 | 启动参数固定。只信任本人认可的路径和安装来源。版本不支持参数时停止。Windows 的 .cmd、.bat 不能直接启动 |
| Pi、Gemini CLI、OpenCode、DSH、Orca、Magpie 程序 | 仅检测路径和可用状态 | 发现时不启动、不读账号。Magpie 网关和 Google Gemini API 可单独配置 |

本机助理可以自行联网。SuitAgent 将本次输入送入独立进程，限制参数和环境，无法代替操作系统隔离。Codex 忽略用户配置，不继承自定义 CODEX_HOME 和环境凭据，可能使用默认认证及不同模型。Claude 使用默认登录来源，组织的受管策略和钩子仍可能生效。可执行文件变化需重新核对，程序的解释器和全部依赖并未逐一锁定。真实账号的行为须另验。

## 读取模型目录

OpenAI Chat Completions 和 Responses 兼容入口支持传统单页列表，以及用 `has_more: true` 和当前页最后一条记录的 `last_id` 续页的列表。续页只向原地址的模型目录发送带 `after` 的读取请求，最后一页须明确给出 `has_more: false`。如果返回 `has_more: null`、其他非布尔值，或只给出有效的 `last_id` 却省略 `has_more`，刷新会失败。Anthropic 使用 `after_id`，Gemini 使用 `pageToken`，各自沿用原协议。

兼容入口如果用已识别的字段声明还有数据，例如 `meta.next`、`meta.more`、`next_token`、`nextToken`、`links.next`、`nextLink` 或 `truncated: true`，刷新会失败。无法解释的 `pagination` 声明、类型错误或与当页原始记录数不符的已识别 `total` 也会停止刷新。识别范围限于目录外层和已知元数据位置。已识别的续页令牌可用空字符串或 `null` 表示结束，已识别的续页标志使用布尔值 `false` 表示结束。

刷新失败时保留上次目录和配置版本，可继续手填模型 ID。目录请求不会访问响应中给出的链接或自动重试。

## 换机器、撤销和断线

- 接入资料与预览状态在工作区。系统凭据仅登记引用，显示已设置不代表此刻一定能读取。临时密钥不随工作区迁移。更换机器后核实目标再重新授权。移除服务保留原任务的历史结果。
- 新预览取代同一任务版本的旧预览，10 分钟内可用一次。修改任务、来源或接入后重新预览。命令行可用 `connection.dismiss` 作废尚未发送的确认。
- 请求中断后不要连点重试。先查「助理任务」和服务使用记录。若上一次可能已经送达，只有本人确认确需重发后才能继续。外部答复仅作文本，不自动执行指令或更新原卷。

当前本机试用用虚构数据、模拟 API 和替身程序核验。真实推理、计费、服务方保密设置、系统凭据实存取和 Windows 实机行为仍需分别验证。

## 上次完整目录读取时间（CLI / SDK）

连接资料可返回可选 `modelsReadAt`：本机完整取得目录时的 UTC RFC3339 时间（毫秒，`Z`），与同一连接的目录、生命周期信息及修订一并保存；明确全退役目录也可完整取得。此时间仅反映本机读取时钟，不证明供应商当前模型清单、账号资格、价格或任何型号的可用性，不能与 `verifiedAt`（试答记录）混同。

普通保存、手填或选择型号、试答不会更新此时间；分页失败、普通空列表或连接修订冲突保留上次目录与时间。地址、协议、预设、凭据方式变动或新密钥使目录失效时一起清空；旧资料或尚未完整读取时省略字段（时间未知）。不因时间触发自动请求。

## Kimi 中国站普通 API 模型目录声明（CLI / SDK）

精确基础地址 `https://api.moonshot.cn/v1`、Chat Completions 协议的普通 API 连接，可返回可选 `modelCapabilities`。这是同一连接使用现有完整目录读取取得的厂商声明，按模型 ID 返回：
- `contextWindow`：声明的正整数上下文 token 上限。
- `supportsImageInput`、`supportsVideoInput`、`supportsReasoning`：明确提供的真/假值；缺失表示未知，不等于不支持。

仅识别[官方目录](https://platform.kimi.com/docs/api/list-models)的标准列表及模型对象；不由模型 ID、国际站普通 API、通用兼容网关、Kimi Code 或套餐推断。中国站与国际站的凭据不互通，不能因声明未知而切换地址或密钥。无已知声明时省略字段，非法或矛盾声明拒绝更新并保留旧目录。与 `modelsReadAt` 和目录同次保存、同次修订，换连接身份或新密钥时一并清空；普通编辑和试答不改变历史声明。旧连接仍可读取。

此信息是上次目录声明，并不证明当前联通、账号/套餐授权、价格、SuitAgent 自身支持对应输入，或任何实际推理能力。不增加新请求，不自动选模型、切换协议或访问其他平台。

## 普通 Gemini API 型号声明（CLI / SDK）

精确 `https://generativelanguage.googleapis.com/v1beta` 基础地址及 Gemini 协议，可在同一 `modelCapabilities` 中按官方[目录对象](https://aistudio.google.com/api-reference/models/list-models)返回：
- `inputTokenLimit`、`outputTokenLimit`：分别声明的输入、输出 token 上限；并非 Kimi 的上下文长度。
- `supportsThinking`：明确声明的思考能力真/假，缺失未知。
- `generationMethods`：官方目录提供的明确方法名称，去重、规范顺序；不代表本应用支持这些操作。

保持现有 `generateContent` 可选型号筛选及分页，不为仅 embedding 等被排除的型号展示声明。只识别合法 `models/{id}` 资源，不由通用网关、其他版本、模型名或套餐类推。非法或重复矛盾声明拒绝整次更新；字段与完整目录、读取时间及连接修订同次保存，换连接身份或新密钥一起清空。缺失为未知，旧资料兼容。不会迁移 API 版本或新增请求；不证明当前可调用、账号/套餐授权、价格或实际能力。

同一 Gemini 标准目录中，明确不含 generateContent 的型号不会因重复记录省略方法字段而重新进入可选列表；只有缺失声明的型号仍为未知。若最终没有可选型号，保留旧目录并提示检查权限或手填。

## 普通 Anthropic API 型号声明（CLI / SDK）

精确 `https://api.anthropic.com/v1`、Anthropic 协议的[官方 Models API](https://platform.claude.com/docs/en/api/models/list) 可在现有同次 `modelCapabilities` 中声明：
- `inputTokenLimit`：`max_input_tokens` 所示输入上下文上限。
- `maxOutputTokensParameter`：`max_tokens` 参数上限，不保证实际输出长度。
- `supportsImageInput`、`supportsPdfInput`、`supportsThinking`、`supportsStructuredOutputs`：仅对应厂商明确的 `capabilities.*.supported` 真/假；其他能力不推断。

字段缺失、null 或零值不提供正上限证据；显式无效或重复矛盾的可选型号声明拒绝整次更新。仅规范 `type=model` 的标准列表可选 ID 附声明。已明确退役型号依原生命周期规则处理，全退役仍是完整历史目录；不根据退役日期、型号名或套餐推断。声明、完整目录时间及修订一并保存，换身份或密钥一并清空，旧资料兼容。

标准目录翻页使用原始 data 最后一项的 last_id，包括退役型号；已有游标或后续页必须明确 has_more 状态。不一致或未明确结束则保留旧目录及读取时间；单页旧式目录和兼容网关既有行为不变。

不改现有 API 请求版本、追加调用或扩展套餐/实际执行权限，不证明当前联通、账号资格、价格或本应用支持对应输入/输出。

## 普通 OpenAI API 模型目录公告停用日期（CLI / SDK）

精确 `https://api.openai.com/v1` 基础地址及 Chat Completions 或 Responses 协议的[官方模型目录](https://developers.openai.com/api/reference/resources/models/methods/list)，可返回独立可选 `modelShutdownDates`。按标准目录模型 ID 映射 `shutdown_date`：明确公告为严格公历日期 `YYYY-MM-DD`，null 表示上次目录未公布，缺少字段表示未知，无声明时省略整张映射。

只读取同次完整目录，不请求单独型号详情，不解析通用兼容网关、套餐或其他协议的相似字段。冲突或非法日期拒绝整次更新；日期历史与目录、读取时间和修订一并保存，换连接身份或密钥一起清空。正常完整刷新可缺失原有公告字段。

公告日期不是实际退役状态、当前权限或当前可调用性；日期没有时区和具体时刻，不与本机时钟比较，不改变已有模型清单、默认值、选择、试答或执行路由。应另核[官方停用说明](https://developers.openai.com/api/docs/deprecations)，不自动禁选、替换或迁移型号。

## API 地址与套餐提示（CLI / SDK）

`connection.inspect` 仍仅在本地识别地址，不联网、不保存连接。已核对的精确规范化地址和协议可返回可选 `providerGuidance`：
- `catalogMode`：sameEndpoint（文档确认同一基础地址的目录）、separateDocumentedCatalog（官方另有目录，不假定当前地址支持）、manual（查官方文档手填）、unknown（目录未核实）。
- `billingScopeHint`：standardApiEndpoint、tokenPlanEndpoint、codingPlanEndpoint、sharedEndpointUnknown、operatorControlledGateway；表示官方文档所述的入口类型，不代表用户实际套餐。
- `allowedRuntimeGuidance`：standardApi（普通 API 文档）、approvedInteractiveToolsOnly（厂商限定指定工具交互）、verifyVendorScope（需核厂商范围）、verifyOperatorScope（需核网关运营方）；均不是执行许可。
- `entitlementStatus` 和 `billingStatus` 恒为 unknown，`authenticationStatus` 恒为 notChecked；`note`、`sourceUrl`、可选 `relatedSourceUrl` 和 `checkedAt` 说明具体边界、来源及日期。自定义地址或协议不匹配时无此字段，不能据此认定地址无效。

截至 2026-12-30 的资料包括：[OpenAI 模型目录](https://developers.openai.com/api/reference/resources/models/methods/list)、[Anthropic 模型目录](https://platform.claude.com/docs/en/api/models/list)、[Gemini 模型目录](https://aistudio.google.com/api-reference/models/list-models)、[Kimi 开放平台](https://platform.kimi.com/docs/api/list-models)与 [Kimi Code](https://www.kimi.com/code/docs/en/)、[DeepSeek 模型目录](https://api-docs.deepseek.com/api/list-models/)、[百炼地址](https://help.aliyun.com/zh/model-studio/base-url)、[百炼原生模型目录](https://help.aliyun.com/zh/model-studio/list-models)、[百炼 Token Plan](https://help.aliyun.com/zh/model-studio/token-plan-faq)及 [Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan-faq)、[GLM 普通 API](https://docs.bigmodel.cn/cn/guide/start/quick-start)及 [Coding Plan](https://docs.bigmodel.cn/cn/coding-plan/tool/others)、[Ollama 兼容目录](https://docs.ollama.com/api/openai-models)、[Magpie 网关目录说明](https://github.com/yetone/magpie/issues/1281)。

提示不会增加套餐可执行预设、改写地址、自动发送密钥、切换模型或发生费用。不同厂商的套餐规定不能类推；需在启用真实执行前另核资格、协议、认证、计费、数据使用及许可范围。本机 CLI 登录/更新另行处理，本机网关地址也不能证明模型运行在本机。UI 尚未采用此可选字段。

### MiniMax 中国站、国际站与可选美区入口（2027-01-01）

- 中国站官方基础地址 `https://api.minimax.cn/v1`（Chat Completions / Responses）与 `https://api.minimax.cn/anthropic/v1`（Messages），官方分别公布 [OpenAI 兼容目录](https://platform.minimax.cn/docs/api-reference/models/openai/list-models)和 [Anthropic 兼容目录](https://platform.minimax.cn/docs/api-reference/models/anthropic/list-models)。
- 国际站默认基础地址 `https://api.minimax.io/v1`（Chat Completions / Responses）与 `https://api.minimax.io/anthropic/v1`（Messages），官方分别公布 [OpenAI 兼容目录](https://platform.minimax.io/docs/api-reference/models/openai/list-models)和 [Anthropic 兼容目录](https://platform.minimax.io/docs/api-reference/models/anthropic/list-models)。
- 在上述四个精确地址与对应协议中，`sameEndpoint` 仅为文档目录提示；普通按量 API 与 M Plan 凭据不同、可能使用相同入口，故为 `sharedEndpointUnknown` 和 `verifyVendorScope`。M Plan 用于个人交互场景，生产环境建议普通按量付费；套餐额度耗尽后可能按设置扣减积分包，详见 [中国站 M Plan FAQ](https://platform.minimax.cn/docs/m-plan/faq) 和 [国际站 M Plan FAQ](https://platform.minimax.io/docs/m-plan/faq)。不推断已有 Token Plan 用户的权益，不把套餐当成免费使用。
- [国际站调用文档](https://platform.minimax.io/docs/guides/text-generation)还列出 `https://api-us.minimax.io/v1` 与 `https://api-us.minimax.io/anthropic/v1`：可选美区合作方托管入口，仅限指定模型及普通按量付费，提供 `standardApiEndpoint` 提示而目录为 `unknown`，不假定当前地址的目录可访问。并非 M Plan 入口。
- 在三个官方主机的默认 HTTPS 端口下，精确 `/anthropic/v1` 路径自动识别为 Anthropic Messages；SDK 基础地址 `/anthropic` 与完整 `/anthropic/v1/messages` 仍按现有规则规范化。不会迁移旧域名、扩展到其他主机或自定义端口，也不会替换用户明确选择的协议。上述信息均未经真实账号或服务调用验证。
