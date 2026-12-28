# 第三方声明

SuitAgent 0.8.1 P2 的自有部分适用 [个人使用许可证](../LICENSE) 1.1。第三方软件、字体和图标保留各自许可。本页区分仓库内随附的材料和构建时解析的依赖。具体包名、版本、来源与完整性信息请查 [Cargo.lock](../Cargo.lock) 和 [package-lock.json](../package-lock.json)。

The [Personal Use License](../LICENSE) (version 1.1) covers the project's own materials in 0.8.1 P2. Third-party software, fonts and icons remain under their respective licenses. See [Cargo.lock](../Cargo.lock) and [package-lock.json](../package-lock.json) for dependency versions and sources.

## 随附材料

- **图标**　桌面版在 15 格网格上绘制[工具栏与导航图形](../desktop/src/icons.tsx)。为保留图标替换前后的归属信息，随附 [Lucide 1.35.0 与 Feather 的完整通告](licenses/Lucide-Feather.txt)，包括 Lucide Icons and Contributors 的 ISC 许可和 Cole Bemis 的 MIT 许可。通告取自 [lucide-react 1.35.0](https://www.npmjs.com/package/lucide-react/v/1.35.0) 的 `LICENSE`。当前版本无需安装该包。
- **虚构材料的字体**　[三个示例 PDF](examples/README.md) 嵌入 [Noto Sans SC](https://github.com/google/fonts/tree/a85815a42757630ce188fdad368c2dfc444d4773/ofl/notosanssc) 的字形子集。Copyright 2014–2021 Adobe，保留字体名称 Source。[SIL Open Font License 1.1 原文](licenses/NotoSansSC-OFL.txt)随仓库提供。脚本用 fontTools 和 ReportLab 生成 PDF。仓库不包含独立的字体安装文件。

## 构建依赖

下列是按用途列出的主要依赖。它们从包管理器获取。锁文件也可能包含只在特定平台或开发阶段使用的软件包。

| 用途 | 组件及固定版本 | 许可 |
| --- | --- | --- |
| 桌面框架及文件对话框 | Tauri 2.11.5、tauri-plugin-dialog 2.7.3、Wry 0.55.1、@tauri-apps/api 2.11.1、@tauri-apps/plugin-dialog 2.7.1 | Apache-2.0 或 MIT |
| 桌面界面 | React、React DOM 19.2.7 | MIT |
| Word 阅读与编辑 | @docx-editor.dev/core、i18n、react 2.46.0 | Apache-2.0，另有上游第三方通告 |
| 文书生成和压缩 | docx 9.7.1、fflate 0.8.2 | MIT |
| PDF 渲染与检索 | pdfjs-dist 6.5.438、pdf-extract 0.7.12、lopdf 0.34.0 | PDF.js 为 Apache-2.0，两项 Rust 库为 MIT |
| 演示目录验签与版本比较 | minisign-verify 0.2.5、semver 1.0.28 | minisign-verify 为 MIT，semver 为 MIT 或 Apache-2.0 |
| 本机数据库 | rusqlite 0.32.1、libsqlite3-sys 0.30.1 | Rust 接口为 MIT，内置 SQLite 另见 [SQLite 的说明](https://sqlite.org/copyright.html) |

## 取得分发授权后需核对的事项 / Redistribution

个人许可和机构内部使用许可不自动包含再分发权。取得明确覆盖分发的书面许可后，仍须按目标平台核对实际包含的代码、资源和运行库，提供相应的源码、版权声明、许可证及适用的 NOTICE。请同时核对以下内容。

- Word 编辑器及其依赖的 `THIRD_PARTY_NOTICES`、`licenses` 与内嵌组件，包含排版引擎、图标、格式表及解码器各自的声明。
- PDF.js 的 worker 及实际使用的字体、字符映射、色彩配置和 WebAssembly 模块。各子目录可能有独立许可。
- 系统接口、原生加载器、编译器运行库、修改过的 MPL 文件及所选双许可分支。根据实际交付物保留许可并履行适用的源码提供义务。

本页只说明这个源码版本，不能替代针对具体安装包的分发清单。

Neither personal nor internal organizational permission automatically covers redistribution. After obtaining written permission to distribute, check the components actually shipped, including editor and PDF resources, system libraries and applicable source and notice obligations. These source-release notes do not replace a package-specific inventory.
