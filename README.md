# SuitAgent

> **律师个人收费办案可免费使用 · [许可全文](LICENSE)**
>
> **个人免费**　个人非商业自用和律师本人执业均可。律所统一接案、收费、开票不影响律师个人使用，律师可以交付文书和报告。同所律师各自独立安装、使用个人工作区也可以。
>
> **机构另行授权**　律所或团队统一部署、共用工作区、集中管理或多租户使用前，须另获[书面许可](https://github.com/cat-xierluo)。
>
> **禁止产品集成**　科技公司等不得把代码或模块集成到商业产品中，也不得贴牌、转售、再分发或封装为对外软件服务。机构内部使用许可也不授予这些权利。
>
> **Free for individual lawyers, including paid legal work.** Personal noncommercial use is also free. Organizational, shared or multi-tenant use requires a separate written license. Commercial product integration, redistribution and offering the software as a service are prohibited.

**0.8.1 · 桌面版源码 · 个人许可修订版 P1**　用一个本机工作区管理诉讼案件和非诉事项。打开案件总表看进展、卡点和下一步。进入单案后，一审、保全和执行可以分别推进，工作记录可以回到材料原页。

> **从旧版过来？** 主分支现已切换为独立桌面应用。原有 Claude Code 工作流和说明保留在[旧版快照](https://github.com/cat-xierluo/SuitAgent/tree/e7af7164dd4ed65cfd41251582c390f39e2e6933)。请先单独备份旧案卷、配置和本地修改，在新目录克隆桌面版。两个版本的目录结构不同，旧版资料不会自动迁移。

## 先用一宗虚构案件试办

1. 在「Agent 首页」选择「用虚构案卷体验」，问“青禾案进度怎么样了？”。查看一审和保全各自的进度，也可以用 ⌘ K 或 Ctrl K 快看另一宗案子。
2. 从「今日工作」打开核对答复稿的任务。原稿第 3 段写着买方已完成技术验收，但[回单第 2 页](examples/J1/青禾送货回单-v1-虚构样例.pdf#page=2)只确认收货数量。试着把这处表述交给研究助理复核。
3. 从助理任务回到原件，核对来源和建议。你可以退回、交给文书助理续办，或确认后登记工作记录。案内工作稿可以从 Word 或 WPS 接着修改。两边都有改动时先核对版本。

案管、阅卷和本机规则可离线使用。调用模型前，请先在[设置](docs/CONNECTIONS.md)核对服务地址、型号和本次允许发送的材料。外部服务可能留存内容并产生费用。

| 入口 | 可以做什么 |
| --- | --- |
| 案件总表、专项管理台 | 按客户或批次查看进度，自定义字段和节点，用[虚构清册](examples/README.md)试做交办与缺卷核对 |
| 案卷文件、阅卷与办理 | 搜索、查重、分组、标记原页。移动或改名前检查预览和已有引用 |
| 文书写作 | 编辑 DOCX、逐段复核、检查定稿并保留版本。复杂文档请再用 Word 或 WPS 检查格式和修订 |
| 工作日历 | 管理庭期、期限和独立日程。正式期限回原案核对，已排入系统的提醒可在退出后继续生效 |
| 设置 | 切换中文、英语或日语，配置助理、模型及侧栏，查命令行用法。「关于」只手动核对本机更新清单 |

## 从源码启动

准备 Node.js 24、Rust 和 Cargo、Tauri CLI 2 以及[对应系统的 Tauri 构建环境](https://v2.tauri.app/start/prerequisites/)。本版在 macOS 上使用 Rust 1.98 和 Tauri CLI 2.6.2 验证。SDK 测试另需 Python 3。

```sh
git clone https://github.com/cat-xierluo/SuitAgent.git SuitAgent-desktop
cd SuitAgent-desktop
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

## 授权与版本

Copyright © 2026 cat-xierluo。此修订版自有部分采用 [SuitAgent 个人使用与律师执业许可证 1.0](LICENSE)。代码公开可读。请按取得副本时随附的许可判断可用范围，先前已合法取得的权利继续有效。第三方材料按[各自的许可](THIRD_PARTY_NOTICES.md)使用。详见[变更记录](CHANGELOG.md)。

| 使用场景 | 本版授权 |
| --- | --- |
| 律师用个人电脑或律所配发的电脑，在独立工作区办理收费案件，向客户交付法律意见 | 个人免费 |
| 同所律师各用自己的工作区，通过现有文件系统交换具体文书、案卷材料 | 个人免费 |
| 律所集中部署或管理 SuitAgent、共用工作区或开通多租户，即使只在内网使用 | 须事先另获机构书面许可 |
| 提取阅卷、文书、案管或智能助理模块，嵌入商业产品或封装成对外 API、MCP 或机器人 | 禁止，机构内部使用许可也不包含这些权利 |

请通过[维护者主页](https://github.com/cat-xierluo)联系机构授权事宜。请勿在公开讨论中提供案件材料或登录信息。
