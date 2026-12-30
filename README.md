# SuitAgent

[![Personal Use License](docs/licenses/personal-use.svg)](LICENSE)　[个人使用许可证 / Personal Use License](LICENSE) · v1.1

**个人免费**　个人非商业自用和律师本人收费办案均可免费使用。律所统一接案、收费或配发电脑不影响律师个人使用。

**另行许可**　律所统一部署、团队共享、多租户须事先取得机构书面许可。公司集成、换皮销售、商业 SaaS 须事先取得商业书面许可。[申请授权](https://github.com/cat-xierluo)

**Free individual use**　Personal noncommercial use and paid legal work by individual lawyers are free. A firm may handle engagements and billing or provide a computer without affecting that permission.

**Separate licenses**　Firm-wide deployment, team sharing and multi-tenancy require prior written organizational permission. Product integration, white-label sales and commercial SaaS require prior written commercial permission. [Request a license](https://github.com/cat-xierluo)

**0.8.1 · 桌面版源码 · 许可修订版 P2**　用一个本机工作区管理诉讼案件和非诉事项。打开案件总表看进展、卡点和下一步。进入单案后，一审、保全和执行可以分别推进，工作记录可以回到材料原页。

> **从旧版过来？** 主分支现已切换为独立桌面应用。原有 Claude Code 工作流和说明保留在[旧版快照](https://github.com/cat-xierluo/SuitAgent/tree/e7af7164dd4ed65cfd41251582c390f39e2e6933)。请先单独备份旧案卷、配置和本地修改，在新目录克隆桌面版。两个版本的目录结构不同，旧版资料不会自动迁移。

## 先用一宗虚构案件试办

1. 在「Agent 首页」选择「用虚构案卷体验」，问“青禾案进度怎么样了？”。查看一审和保全各自的进度，也可以用 ⌘ K 或 Ctrl K 快看另一宗案子。
2. 从「今日工作」打开核对答复稿的任务。原稿第 3 段写着买方已完成技术验收，但[回单第 2 页](docs/examples/J1/青禾送货回单-v1-虚构样例.pdf#page=2)只确认收货数量。试着把这处表述交给研究助理复核。
3. 从助理任务回到原件，核对来源和建议。你可以退回、交给文书助理续办，或确认后登记工作记录。案内工作稿可以从 Word 或 WPS 接着修改。两边都有改动时先核对版本。

案管、阅卷和本机规则可离线使用。调用模型前，请先在[设置](docs/CONNECTIONS.md)核对服务地址、型号和本次允许发送的材料。外部服务可能留存内容并产生费用。

| 入口 | 可以做什么 |
| --- | --- |
| 案件总表、专项管理台 | 按客户或批次查看进度，自定义字段和节点，用[虚构清册](docs/examples/README.md)试做交办与缺卷核对 |
| 案卷文件、阅卷与办理 | 搜索、查重、分组、标记原页。移动或改名前检查预览和已有引用 |
| 文书写作 | 编辑 DOCX、逐段复核、检查定稿并保留版本。复杂文档请再用 Word 或 WPS 检查格式和修订 |
| 工作日历 | 管理庭期、期限和独立日程。正式期限回原案核对，已排入系统的提醒可在退出后继续生效 |
| 法律工具箱 | 本机试算财产案件受理费、保全及有金额执行申请费、普通期间日期、普通单利及执行阶段固定人民币单段的迟延履行加倍部分（依法计息日数由本人核实），展示法源与计算口径；不读取案卷、不登记期限；2026–2027 年全国放假调休日历仅提供末日核对候选，不判断法律届满日 |
| 设置 | 切换中文、英语或日语，配置助理、模型及侧栏，查命令行用法。「关于」只手动核对本机更新清单 |

## 文件夹还在原处，打开却提示只读

在个人工作区打开该案。若 Mac 重新挂载后设备号发生变化，点「核对原位置并恢复」，重新选择已登记的原文件夹。应用会核对案卷、台账、目录和已保存的卷标识。仅支持能提供持久标识的本地 APFS 卷。

旧版案卷可能缺少历史卷标识，软件无法排除副本。请先核实原件，再勾选确认并输入案名。不确定时点「取消」保留只读。确认只更新本机绑定，台账、材料和历史记录不变。目录确实移走时仍用「重新定位案卷」。[CLI 的预览与确认规则](docs/CLI.md#原卷移动与原位置恢复)

## 在演示区试用文档技能

1. 进入虚构工作区，打开「设置 → 扩展中心」，搜索「材料清点练习」。选择 0.1.0，预览来源、权限和正文摘要。确认安装后再点「启用」。
2. 在首页写一段任务，点「技能指引」查看文档。确认带入后，原有草稿和技能正文会一同留在输入框。检查内容后自行决定是否发送。
3. 回到扩展中心，点「刷新本机目录」。在「可更新」中查看 0.1.1 的「草稿另列」变化。更新和回退都需要重新启用。「已安装」里可停用或卸载。

本版随附两份仅供演示的签名目录。刷新只读本机内容，无需账号。个人工作区不能安装演示技能。来件接口和组合示例只展示说明，没有安装或执行入口。已放进草稿的内容由你自行编辑，卸载不会改动草稿和案卷。

## 从源码启动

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
