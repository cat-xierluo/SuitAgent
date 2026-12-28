# 案内 DOCX 接入

宿主按 `p.id` 从可信注册表取得单案 Matter，调用 `suitagent_editor::execute(workspace, matter, op, p)`。`workspace` 是宿主管理的本机数据目录，案卷根来自已核验的事项。禁止信任前端传入的目录或写入权限。文件路径为案件内 `/` 分隔相对路径，父目录须存在，最大 32 MiB。

| 操作 | 参数（均需 `id`） | 返回 |
| --- | --- | --- |
| `doc.list` | — | `{files: {path}[]}` |
| `doc.read` | `path` | `{path, sha256, fileId, size, base64}` |
| `doc.stat` | `path` | `{path, sha256, fileId, size}` |
| `doc.versions` | `path` | `{versions: {path, sha256, size, final, internal?}[]}` |
| `doc.create` | `path, base64` | `{path, sha256, size}` |
| `doc.save` | `path, expectedSha256, expectedFileId, base64, final?, saveCopy?` | 保存：`{path, sha256, fileId, size, externalChanged, kind:"saved", historyPath, recoveryPath, editedRecoveryPath}`；另存：`{path, sha256, fileId, size, externalChanged, kind:"copy"}`；定稿：`{path, sha256, size, externalChanged, kind:"final"}` |
| `doc.inspect` | `path, expectedSha256, expectedFileId` | 核对已保存版本。检查包内的批注、修订、隐藏文字、文档变量和外部关系等。属性提示不回显作者名，隐藏样式提示不代表已有隐藏正文 |
| `doc.snapshot` | `path, expectedSha256, expectedFileId, mode` | 再验原件。`internal` 只保留内部快照，`final` 还要求检查结果为 `ready`。两者均先在同目录写好再生成新文件，不覆盖已有快照，不清除内容 |
| `draft.list` | — | `{drafts: Draft[]}` |
| `draft.put` | `draftId, revision, path, baseSha256, baseFileId, base64` | `Draft` |
| `draft.read` | `draftId, revision` | `Draft` 加 `base64, externalChanged` |
| `draft.drop` | `draftId, revision` | `{removed: true}` |

`Draft` 包含 `draftId, path, revision, savedAt, baseSha256, baseFileId`。首次暂存使用新标识和修订号 0。更新、读取和放弃均须提供该案该份草稿的当前修订号。更新时原路径、基准摘要和文件身份须保持一致。暂存到工作区的 `drafts.sqlite`，不改案卷原件。

`size` 和 `revision` 是数字，`externalChanged`、`final`、`saveCopy`、`removed` 为布尔值。错误通过 `Result::Err(String)` 返回，宿主应拒绝 Promise。`expectedFileId` 取自最近的 `doc.read` 或 `doc.stat`；常规保存缺失身份时拒绝覆盖。

普通保存保留精确旧字节快照、同步同目录候选，Mac 使用 `RENAME_SWAP`，Windows 使用 `ReplaceFileW` 与备份；操作后核对实际替换下来的文件及当前文件。若替换瞬间出现冲突，错误列明保全路径，原路径的内容需要人工核对。`saveCopy` 是明确另存，`final` 只复制已保存的工作稿，不改变当前路径；旧 `final` 写法不执行新交付检查。历史和快照禁止直接覆盖。

保守检查拒绝已有修订、批注、宏、签名、部分复杂结构或被移除/改动的未知部件；`UNSUPPORTED` 后用户可明确选择可能丢失内容的副本，或在 Word/WPS 接手。检查不能证明所有 OOXML 内容完整，重要文书需外部复核和独立备份。隐藏恢复文件及同目录历史不是不可变备份。

Windows 用目录句柄阻止目录重命名，拒绝重解析点、硬链接和非法文件名，并核对文件物理路径及身份；其实际运行和 Word/WPS 文件共享行为尚未验证。最后核对后外部程序仍持有旧文件句柄继续写入的竞态不能由此消除，恢复文件必须保留；目录被并发整体移出案卷的对抗性场景亦未证明安全。不得将本候选视为实案安全验收通过。

`onDirty` 需宿主在切换及关闭前阻止强制卸载。`onPath` 返回当前工作稿相对路径；`onReview` 仅传已保存、刚核验的 `{path, version: 'sha256:' + sha256, quote?}`，与定稿独立。文本对照只比较正文。

前端依赖 `@docx-editor.dev/core`、`react`、`i18n` 2.46.0、`docx` 9.7.1、`fflate` 0.8.2 和 React 19；Rust 依赖见 `Cargo.toml`。无 Pro、远程字体或云服务。
