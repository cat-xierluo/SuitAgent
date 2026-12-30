# 变更记录

## 未发布

- 更新 README、「关于」和 SDK 入口的产品介绍：明确本地优先的法律 Agent 工作台定位、经办人确认与复核交付，区分当前源码能力、接入开发方向及历史发行。本条只调整文案，不新增运行能力或发布安装包。

- macOS 上，本机 APFS 案卷在设备号变化后可由本人核对原位置并恢复。旧案缺历史卷证据时须另核案名。保留普通移位入口，恢复不重写案卷材料和台账。

- 设置新增「扩展中心」。在演示工作区可以预览、安装、启停、更新、回退和卸载文档技能。首页的「技能指引」可将选中的正文带入草稿，发送前由你核对。内置目录离线使用，示例连接器与套件仅供查看。

## 0.8.1 · 许可修订版 P2 / License revision P2 · 2026-12-28

[个人使用许可证](../LICENSE) 1.1 提供中英文完整条款。律师本人收费办案继续免费。律所统一部署、团队共享、多租户须事先取得机构书面许可。公司集成、换皮销售、商业 SaaS 须事先取得商业书面许可。两类用途可由同一份书面授权明确覆盖。README 和「关于」同步显示许可名称与适用范围。

The [Personal Use License](../LICENSE) (version 1.1) includes full Chinese and English terms. Individual lawyers may still use SuitAgent for paid matters free of charge. Firm-wide deployment, team sharing and multi-tenancy require prior written organizational permission. Product integration, white-label sales and commercial SaaS require prior written commercial permission. One written agreement may expressly cover both. The README and About page show the license name and scope.

## 0.8.1 · 许可修订版 P1 / License revision P1 · 2026-12-28

P1 随附[个人使用与律师执业许可证 1.0](https://github.com/cat-xierluo/SuitAgent/blob/6b0177125dc6b57dff88e5f407e40202a41d168e/LICENSE)。P2 未追溯改变先前已合法取得的授权。第三方内容仍适用各自条款。

P1 shipped under the [Individual Use and Legal Practice License 1.0](https://github.com/cat-xierluo/SuitAgent/blob/6b0177125dc6b57dff88e5f407e40202a41d168e/LICENSE). P2 does not change rights lawfully granted under earlier licenses. Third-party materials retain their own terms.

### 桌面版功能

主分支从 Claude Code 工作流切换到独立桌面版。桌面、CLI 和本机助理共用办案能力。原工作流及文档仍可从[上一版源码](https://github.com/cat-xierluo/SuitAgent/tree/e7af7164dd4ed65cfd41251582c390f39e2e6933)与[历史变更记录](https://github.com/cat-xierluo/SuitAgent/blob/e7af7164dd4ed65cfd41251582c390f39e2e6933/CHANGELOG.md)查看。请在新目录使用桌面版，保留原有资料和本地修改。

- 增加案件总表、单案工作台、专项清册、案卷检索、PDF 原页核对、Word 编辑和工作日历。
- 设置改为左侧分类导航和独立的右侧内容。用上下键或 Home、End 切换，保留未保存的岗位输入和 CLI 搜索。
- 新增「关于」页，显示当前版本、作者介绍及 GitHub 主页。手动检查只核对本机试用版清单，未启用在线更新。
- 在设置里切换简体中文、英语、日语或跟随系统。界面语言留在本机，原案、已写的内容和历史交办保留原文。
- 在演示区「消息与 Claw」接收短时授权的请求。只有本人核对并另写指令后，才排入指定程序和岗位。附 Claw 与飞书单聊的离线 MCP 演练，未连接真实账号。
- 岗位可共用一个服务并分别推荐不同型号。任务可按次改选，服务变化后重新核对，发送仍逐次确认。
- Word 工作稿从任务定位后遇到排版重置时，可在同一版本重新核对实际选区。移动光标或改稿后不沿用旧选段。
- CLI v1 新增五项消息管理和两项岗位推荐操作，共 125 项。旧命令和默认服务继续可用。
- 重制三份虚构 PDF 并附生成脚本。设置里的「关于」可离线查看许可和署名。

此次更新提供源码与演示材料，未附桌面安装包。
