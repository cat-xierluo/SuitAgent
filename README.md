# SuitAgent

**面向律师与法律团队的本地优先法律 Agent 工作台。**

SuitAgent 围绕案件与法律事项组织材料、任务、证据来源和交付记录，让助理参与办理，由经办人决定发送、复核和采用。从受理到阅卷、研究、文书、期限和后续办理，既可以掌握单案进度，也能在跨案工作中知道下一步该做什么、依据何在。

对一项法律工作，SuitAgent 把案卷、程序、岗位和材料版本与任务关联起来。外部模型参与前，先由经办人核对目标、模型与本次发送内容；结果交回后，回到来源核对、退回或交给下一岗位，确认采用再登记工作记录。经办人始终对专业判断和最终交付负责。

_SuitAgent is a local-first legal Agent workspace for lawyers and legal teams. Organize matters, documents, tasks, evidence sources and reviewable work in one place, with the practitioner deciding what to send, review and adopt._

[![Personal Use License](docs/licenses/personal-use.svg)](LICENSE)　[个人使用许可证 / Personal Use License](LICENSE) · v1.1

**个人免费**　个人非商业自用和律师本人收费办案均可免费使用。律所统一接案、收费或配发电脑不影响律师个人使用。

**另行许可**　律所统一部署、团队共享、多租户须事先取得机构书面许可。公司集成、换皮销售、商业 SaaS 须事先取得商业书面许可。[申请授权](https://github.com/cat-xierluo)

**Free individual use**　Personal noncommercial use and paid legal work by individual lawyers are free. A firm may handle engagements and billing or provide a computer without affecting that permission.

**Separate licenses**　Firm-wide deployment, team sharing and multi-tenancy require prior written organizational permission. Product integration, white-label sales and commercial SaaS require prior written commercial permission. [Request a license](https://github.com/cat-xierluo)

**版本与试用范围：0.8.1 · 当前桌面版源码 · 许可修订版 P2。** 本页介绍主分支已有的源码能力。GitHub [历史发行](https://github.com/cat-xierluo/SuitAgent/releases)中的 0.2.0 属于旧版工作流，不是当前桌面版安装包。当前公开内容是源码与演示材料；新桌面安装包和全平台、真实模型账号的验收尚未确认。

> **从旧版过来？** 主分支现已切换为独立桌面应用。原有工作流和说明保留在[旧版快照](https://github.com/cat-xierluo/SuitAgent/tree/e7af7164dd4ed65cfd41251582c390f39e2e6933)。请先单独备份旧案卷、配置和本地修改，在新目录克隆桌面版。两个版本的目录结构不同，旧版资料不会自动迁移。

## 围绕一宗案件推进工作

| 工作环节   | 当前源码可以做什么                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 掌握进展   | 在案件总表看各案进度、卡点、下一步；一审、保全和执行分别推进；在专项管理台按客户或批次维护自定义字段和节点，用[虚构清册](docs/examples/README.md)试做交办与缺卷核对 |
| 整理材料   | 在案卷内查找文件、检索可提取的正文、查重、分组、标注原页；移动或改名前核对预览、版本及已有引用                                                                      |
| 交办与接续 | 选择案卷、办理程序、岗位及材料，登记任务；使用本机规则或明确选用已配置的外部服务，逐次预览确认                                                                      |
| 复核与交付 | 查看助理待复核结果和关联材料，退回、接力或采用后登记工作记录；编辑 DOCX、逐段复核、检查定稿并留版，复杂排版和修订仍在 Word 或 WPS 复查                              |
| 期限与后续 | 管理庭期、期限及独立日程；正式日期回原案核对，已排入系统的提醒可在退出后继续生效                                                                                    |
| 法律工具箱 | 本机查询和估算费用、期限、利息、LPR、国家赔偿及误工费；提供法源和计算口径，可将常用工具固定在右侧，无需切换正在办理的页面 |

案管、阅卷和本机规则可离线使用。设置支持简体中文、英语和日语，并提供助理、模型、侧栏配置及 CLI 用法；「关于」只手动核对本机发布清单。外部平台办理仍是本机演示，不代表已接通真实律所或提交法律手续。

### 法律工具箱与快捷工具

左侧「法律工具箱」包含全部十项工具（隐藏入口后可在「更多」中访问），右上角「快捷工具」可以打开右侧面板。在「管理固定」中选择、取消固定或调整顺序；收起面板后可继续工作。个人与演示工作区的固定偏好分别保存，仅保存工具标识和顺序，不保存计算输入或结果。

| 工具 | 支持的参考口径 |
| --- | --- |
| 法院费用 | 中国大陆财产案件全额受理费、保全费及有金额的执行申请费 |
| 期间日期 | 普通公历期间估算；2026–2027 年全国放假调休日历提供末日核对候选，不认定正式法律届满日 |
| 普通单利 | 固定本金、本人输入的固定年利率和自然日；不推断合同计息规则或法定利率上限 |
| 迟延履行加倍部分 | 执行阶段固定人民币计息基数的单段估算，依法计息日数由本人核实，不等于全部迟延履行利息 |
| LPR 历史查询 | 2019-08-20 至 2026-12-31 的 1 年期与 5 年期以上历史公布值和分段查询，不外推或自动确定适用利率 |
| 国家赔偿人身自由 | 检察院自身为赔偿义务机关的历史决定标准，2025-05-19 至 2026-12-31，不推断其他机关、赔偿资格或日数 |
| 民事人身损害误工费 | 限于 2022-05-01 起发生的中国大陆普通民事侵权人身损害；有固定收入按实际减少额；无固定收入按可举证的最近三年平均收入，不能举证该平均收入时，才可参考受诉法院所在地相同或相近行业上一统计年度职工平均工资；数据和换算口径由本人核实 |
| 经济补偿与违法解除赔偿金 | 仅限中国大陆普通劳动关系，2008-01-01 起开始且 2008-09-18 起解除或终止，履行地与用人单位注册地一致；本人核实适用 N 或 2N（二者择一）、工作年限、应得平均月工资及当地最低工资和上年度公布的职工月平均工资；不推算日期或判断请求权 |
| 民事人身损害伤残与死亡赔偿基础估算 | 中国大陆2022-05-01 起发生的普通民事侵权人身损害；本人核实周岁、上一统计年度、地区及公开城镇居民人均可支配收入，残疾时手动核实赔偿系数；可选经举证确认适用且高于受诉法院标准的住所地或经常居住地。仅基础部分，不含依法计入的被扶养人生活费、其他赔偿项目或特殊调整，不判断请求权或最终金额 |
| 标准工时加班工资估算 | 中国大陆2025-01-01 起普通劳动关系标准工时、月薪制、同一计薪基数期间；本人核实月基数、三类时长和不能补休部分，按21.75天×8小时及150%/200%/300%最低倍率计算额外加班工资参考，不判断加班事实、日历、当地基数或实发工资 |

以上均为本机参考工具，不联网、不读案卷、不登记正式期限或自动确定案件应付金额。超出已核对法源或数据范围，请另行核实。

## 先用一宗虚构案件试办

1. 在「Agent 首页」选择「用虚构案卷体验」，问“青禾案进度怎么样了？”。查看一审和保全各自的进度，也可以用 ⌘ K 或 Ctrl K 快看另一宗案子。
2. 从「今日工作」打开核对答复稿的任务。原稿第 3 段写着买方已完成技术验收，但[回单第 2 页](docs/examples/J1/青禾送货回单-v1-虚构样例.pdf#page=2)只确认收货数量。试着把这处表述交给研究助理复核。
3. 从助理任务回到原件，核对来源和建议。你可以退回、交给文书助理续办，或确认后登记工作记录。案内工作稿可以从 Word 或 WPS 接着修改。两边都有改动时先核对版本。

Agent 首页还提供可跳过、继续和重看的五步本地引导，使用虚构交办练习理解发送与复核，不执行真实任务。点击左上角 SuitAgent 标记可进入「休息一下」，选择点阵空当接龙、五子棋（本机双人自由规则）或小猫摘星；小游戏不读取案卷、不联网，关闭即可回到原工作页面。

调用模型前，请先在[设置](docs/CONNECTIONS.md)核对服务地址、型号和本次允许发送的材料。外部服务可能留存内容并产生费用；本机网关和外部 CLI 也可能联网。不要将“本地优先”理解为所有模型都在本机运行，或外部程序天然具备案卷隔离。

## 法律 Agent 怎样接入

当前源码已具备本机规则、岗位与任务、外部模型接入的基础流程。在「Agent 首页」或「助理任务」选用外部服务，可核对发送预览并由本人确认，结果进入待复核，不自动成为最终工作成果。配置、执行与专业业务分别管理：

- **API 接入**：可配置协议、基础地址、认证方式及模型，支持 Responses、Chat Completions、Messages 和 Gemini 对应协议；模型目录需由本人明确请求，也可手填型号。保存配置不代表已完成真实试答。
- **本机助理**：探测已安装程序路径，不读取登录信息。当前源码提供 Codex CLI、Claude Code 的固定启动入口，需本人启用可信路径并逐次确认；其他检测到的程序不等于已经能够执行。程序的登录、实际网络活动和权限仍需另行核对。
- **法律业务**：岗位、任务、案卷、来源版本及发送预览由 SuitAgent 管理，结果留在任务待复核并在确认采用后登记；文书和专业判断由经办人负责。

已有功能通过虚构案卷、本机模拟服务和替身程序验证的范围，与实际供应商、账号、收费、保密设置和原生桌面的真实验收不同。[模型与 Agent 使用说明](docs/CONNECTIONS.md)列明当前接入条件和限制。

### 正在推进的六层能力

接入与业务能力按以下方向分层建设，先完善可运行的 Agent 路径，再逐步扩展。以下是开发方向，不代表所有能力已进入当前源码或公开发行版。

| 层次          | 开发方向                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| Runtime 发现  | 读取本机 CLI 路径、身份、版本、能力和可用状态                                                                   |
| CLI 更新管理  | 核实安装来源及官方发行版本，经本人明确确认才更新，更新后重新核对                                                |
| Runtime 适配  | 逐步扩展 CLI、SDK 执行及结构化消息、流式状态、取消、错误处理                                                    |
| Provider 配置 | 分别处理协议、Base URL、端点、认证范围及厂商文档明确的 Token Plan / Coding Plan；不混同实际授权、数据使用和计费 |
| 模型目录      | 完善有界读取、分页、刷新状态、缓存和手填模型；未知或失败不冒称最新目录                                          |
| Agent 业务    | 深化岗位任务、案卷边界、发送确认、结果复核和历史记录                                                            |

## 文件夹还在原处，打开却提示只读

在个人工作区打开该案。若 Mac 重新挂载后设备号发生变化，点「核对原位置并恢复」，重新选择已登记的原文件夹。应用会核对案卷、台账、目录和已保存的卷标识。仅支持能提供持久标识的本地 APFS 卷。

旧版案卷可能缺少历史卷标识，软件无法排除副本。请先核实原件，再勾选确认并输入案名。不确定时点「取消」保留只读。确认只更新本机绑定，台账、材料和历史记录不变。目录确实移走时仍用「重新定位案卷」。[CLI 的预览与确认规则](docs/CLI.md#原卷移动与原位置恢复)

## 在演示区试用文档技能

1. 进入虚构工作区，打开「设置 → 扩展中心」，搜索「材料清点练习」。选择 0.1.0，预览来源、权限和正文摘要。确认安装后再点「启用」。
2. 在首页写一段任务，点「技能指引」查看文档。确认带入后，原有草稿和技能正文会一同留在输入框。检查内容后自行决定是否发送。
3. 回到扩展中心，点「刷新本机目录」。在「可更新」中查看 0.1.1 的「草稿另列」变化。更新和回退都需要重新启用。「已安装」里可停用或卸载。

本版随附两份仅供演示的签名目录。刷新只读本机内容，无需账号。个人工作区不能安装演示技能。来件接口和组合示例只展示说明，没有安装或执行入口。已放进草稿的内容由你自行编辑，卸载不会改动草稿和案卷。

## 从源码启动

桌面负责交互，本机业务内核统一处理案卷、任务、版本和授权；CLI v1 及 Python、Node.js SDK 提供稳定的业务调用入口。模型/API 接入与本机外部程序运行，和法律任务本身分层管理，具体以当前命令与授权范围为准。

[桌面应用](desktop/) · [业务内核](crates/) · [SDK](sdk/README.md) · [测试](tests/) · [使用文档](docs/) · [变更记录](docs/CHANGELOG.md)

准备 Node.js 24、Rust 和 Cargo、Tauri CLI 2 以及[对应系统的 Tauri 构建环境](https://v2.tauri.app/start/prerequisites/)。本版在 macOS 上使用 Rust 1.98 和 Tauri CLI 2.6.2 验证。SDK 测试另需 Python 3。

克隆仓库后，在根目录安装依赖并启动桌面应用。

```sh
git clone https://github.com/cat-xierluo/SuitAgent.git
cd SuitAgent
npm ci --ignore-scripts --package-lock=true
cargo build --locked -p suitagent-kernel
npm run desktop
```

首次使用建议选择演示工作区。个人区默认空白，两区分别保存。在应用左下角切换工作区。只启动前端开发服务器无法提供本机业务能力。

## CLI 与 SDK

桌面和 CLI 共用业务逻辑。以下示例在仓库根目录运行，Windows 可执行文件后缀是 `.exe`。第一条只读命令说明，第二条首次运行会创建独立的演示工作区。

```sh
./target/debug/suitagent schema work.record
./target/debug/suitagent --protocol 1 --demo matter list
```

- [CLI v1 操作手册](docs/CLI.md)与[命令清单](sdk/commands.v1.json)说明参数。运行 `suitagent capabilities` 核对当前身份实际可用的操作。
- [Python、Node.js SDK 与消息演练](sdk/README.md)包含本地调用示例。外部助理只能按授予的范围操作。Claw 与飞书示例用于离线演练。
- [外部办理](docs/EXTERNAL.md)使用本机模拟服务。演示回执不能证明真实平台已经收件、立案或办理。

## 验证

```sh
npm run format:check
npm run icons
npm run build
cargo test --locked --workspace
cargo build --locked -p suitagent-kernel
npm test
npm run test:native
```

原生测试会打开隔离的测试窗口，使用虚构数据和本机回环服务。日常构建请使用 `npm run desktop`，不要给分发版启用 `fixture-qa`。

## 数据与授权

案卷目录保留原件、文稿和单案台账。工作区还保存跨案项目、助理任务、分组和筛选。**备份时同时保护工作区和案卷目录。** 案情可包含明文，同一操作系统账户下有文件访问权的程序仍能直接读文件。受托权限只限制通过相应入口发起的调用。

请把真实案卷、工作区、凭证和日志放在代码仓库之外。模型输出和关键期限应由经办人独立复核。应用关闭后改动的日程需要重新打开核对。

## 贡献 / Contributing

请阅读[贡献指南](CONTRIBUTING.md)和[贡献者许可协议（CLA）](CLA.md)。 / See the [contribution guide](CONTRIBUTING.md) and [Contributor License Agreement (CLA)](CLA.md).

## 授权与版本 / Licensing and versions

Copyright © 2026 cat-xierluo · [个人使用许可证 / Personal Use License](LICENSE) · v1.1 · [中英文全文 / Full terms in Chinese and English](LICENSE)

| 使用场景 / Use case | 所需许可 / Permission |
| --- | --- |
| 律师个人在独立工作区办理收费案件、向客户交付文书<br>Individual lawyer handling paid matters and delivering documents from a separate workspace | 个人免费<br>Free individual use |
| 同所律师各自独立使用，通过已有文件系统交换具体材料<br>Colleagues working independently and exchanging case files | 个人免费<br>Free individual use |
| 律所统一部署、团队共用实例或工作区、多租户部署<br>Firm-wide installation, shared instances or workspaces, multi-tenant deployment | 事先取得机构书面许可<br>Prior written organizational permission |
| 将模块集成到公司产品、换皮或贴牌销售、提供商业 SaaS、对外 API、MCP 或机器人<br>Product integration, rebranding or white-label sales, commercial SaaS, APIs, MCP services or bots for others | 事先取得商业书面许可<br>Prior written commercial permission |

律所获准内部使用后，无须仅因办理收费案件再申请商业许可。一份书面授权可以明确覆盖两类用途。只持有机构内部使用许可，不自动取得产品集成、销售、分发或托管权。许可范围以书面授权为准。

A firm licensed for internal use needs no additional commercial license merely because it handles paid matters. One written agreement may expressly cover both categories. Internal organizational permission alone does not grant integration, sales, distribution or hosting rights. The written grant determines the scope.

请以所获副本随附的许可修订为准。[P1 原许可](https://github.com/cat-xierluo/SuitAgent/blob/6b0177125dc6b57dff88e5f407e40202a41d168e/LICENSE)及其他既有合法授权不受影响。[第三方材料](docs/THIRD_PARTY_NOTICES.md)适用各自的条款。请通过[维护者主页](https://github.com/cat-xierluo)联系，勿在公开渠道提交案卷、个人身份信息或凭证。

Check the license supplied with your copy. Rights lawfully obtained under the [P1 license](https://github.com/cat-xierluo/SuitAgent/blob/6b0177125dc6b57dff88e5f407e40202a41d168e/LICENSE) or other earlier licenses are unaffected. [Third-party materials](docs/THIRD_PARTY_NOTICES.md) retain their own terms. [Contact the maintainer](https://github.com/cat-xierluo) without posting case files, identity information or credentials in public.
