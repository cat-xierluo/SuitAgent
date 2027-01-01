# 手动原生演练

该工作流仅提供手动、独立的合成原生验证，不是发布流程，也不是所有桌面功能的验收证明。工作流须先经维护者审核并采用到默认分支，且由维护者明确授权后才能实际手动启动；提交草稿 PR 不会触发它。

## 使用范围

- 仅选择本仓库内已经由维护者审核的完整提交 SHA；首次以已知主线作为基线。对候选 PR 应审核其实际待采用的完整源码树和测试脚本后再运行。
- 两个平台分别为 `macos-15` (ARM64) 和 `windows-2022` (x64)，每项有独立超时。它们并不覆盖 Intel macOS、最低支持版本或所有 Windows 桌面版本。
- 使用现有合成 fixture、锁定的应用依赖和指定工具链；桌面测试通过专用 `fixture-qa` 功能构建，并启动真实原生 WebView，读取虚构案卷和 CLI 回执。不开包、不签名、不发行安装包，也不上传构建二进制。
- 只在临时托管运行器上运行；不提供仓库写权限、凭据、真实账号或用户资料。不要将真实案件、日志、密钥等纳入候选测试。
- 在 GitHub Actions 日志及摘要中核对实际 commit、tree、系统/架构、各阶段退出结果。编译、原生运行以及 APFS 重连是不同证据。Windows 不适用 APFS；macOS 若缺少 APFS 稳定证据，则明确显示覆盖不完整，不能算两个重连场景通过。

## 解释结果

运行器标签及构建工具不能保证原生桌面会话或 WebView 可用。Windows 非 SYSTEM 和非 session-zero 的检查只是前置条件；实际原生启动、断言及 CLI 读回通过才算原生演练通过。若缺运行组件、无法启动窗口、超时或断言失败，应保留真实失败，不以构建成功替代原生证据。已知 POSIX CLI 替身和实际特定功能的断言仍须另行完善。

相应候选涉及历史目录、接入提示或首次引导时，应补充该功能专属的原生合成断言；现有通用演练通过并不自动验收这些新功能，更不能证明外部链接真实打开、实际服务商授权或真实计费。

官方资料：[托管运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)、[手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)、[Tauri 构建环境](https://v2.tauri.app/start/prerequisites/)。
