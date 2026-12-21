# 便利贴插件 · Detail（Sticky notes）

本文件是 DSH **Plugins 页「详情」**展示的长描述（locale 的 `meta.detail` 指向本文）。本版本要求 DSH `0.2.3-alpha.3`。

## 功能概览

- **三种作用域的文件型便签**：全局 `~/.dsh/sticky-notes/global/`、局部预设
  `~/.dsh/sticky-notes/local/presets/<preset>/`、私有会话 `~/.dsh/sticky-notes/private/sessions/<session>/`。
  数据只存放在这个目录；插件不读取、不上传任何工作区内容。
- **五种加载方式**：
  - `fixed`（固定注入）：正文进入 System Prompt（用户维护；模型不能创建，也不能修改或删除生效中的 fixed 便签）。
  - `automatic`（自动注入）：正文进入 Runtime Context。前言声明便签文字本身不构成任何授权：
    其中提示缺少授权或确认时，应简短说明需要用户确认并问一句，不能默默跳过；
    与当前任务无关、已暂停或用户已拒绝的内容不追问，已获用户明确授权的事项不重复确认。
  - `title`（标题注入）：只把标题、标签与定位参数组成的索引行放进 `sticky-notes:title`，正文用 `sticky_notes_read` 按需读取。
  - `manual`（手动读取）：不自动注入，需要时用 `sticky_notes_read` 读取。
  - `disabled`（禁用）：不注入。
- **七个模型工具**：`list` / `read` / `tags` / `add_tag` / `create` / `edit` / `delete`。
  模型写入只限 `scope=private`（当前会话），global / local 由用户维护、模型只可 `list` / `read`；
  模型只能**新增普通标签**（同名复用、近似需一次性确认令牌），改备注 / 删标签 / 替换 / 合并不是模型工具。
- **右侧栏界面**：便签列表（增删改查 / 搜索 / 置顶 / 排序）、便签设置、标签管理、只读标签台账窗口、
  只读注入用量窗口与独立「本轮记录（会话日志）」窗口（工具栏「用量」「日志」两个按钮各自打开，独立读取 / 失败 / 刷新，
  弹窗固定头脚、就地「!」浮窗收长说明）。
- **标签与规则**：每张便签至少带 1 个已登记标签（系统内建「规矩」合法），新建 / 保存时在写盘前拦截、零落盘；
  未带标签的便签照常列出与读取、不自动改，修改前补标签即可；界面新建 / 编辑 / 设置同步拦截并就地提示，草稿不丢。
  内建系统标签「规矩」标记必须常驻上下文的规则贴：带生效规则标签的便签不能用 `title` / `manual`（正文不在场），
  只能选 `fixed` / `automatic` / `disabled`。
- **限额与边界**：字节 / 条数 / 主题长度限额强制（0 = 不限），超限整条跳过并在末尾标注；
  注入副本对未注册 `{{变量}}` 做中性化，磁盘原文不变；带规则标签的便签拦在模型工具删除闸门内。

## 内嵌更新

随包接入 dsh-embedded-updater v0.2.22（MIT；来源、许可与校验值见 `THIRD-PARTY-NOTICES.md`）：

- **唯一来源**：本仓库 `Kliog/dsh-sticky-notes` 的 GitHub Releases；不使用本地目录来源，也不扫描其他目录。
- **下载白名单**：只允许 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`
  三个主机上的该仓库发布资产；资产名必须为 `vagrant-dsh-sticky-notes-<版本>.tgz`。
- **仅手动检查**：打开页面不联网、不自动检查；只有你在更新弹窗里显式点「检查」时才会读取 Releases，
  没有定时检查。
- **先预览、确认才安装**：检查只读取 Releases 列表；预览会下载归档并核对 `SHA256SUMS.txt` 与实际字节的 SHA-256。
  检查和预览都不会安装；安装需要你在更新弹窗里显式确认，再由官方插件流程完成。插件不会自动安装；
  相同或更旧的版本不会提示为更新。
- **上游补丁**：内嵌 `host.mjs` 含一处最小兼容补丁，仅对下载地址 pathname 的 owner / repo 两段做 ASCII
  大小写等价比较；其余路径段、主机与仓库白名单、校验和链与包身份验证不变。详见 `THIRD-PARTY-NOTICES.md`。

## English summary

Sticky notes is a DSH bundle for file-backed notes in three scopes — global, per-preset local, and
per-session private — stored under `~/.dsh/sticky-notes/`. Notes support five load modes: fixed
(System Prompt), automatic (Runtime Context), title (title index only, body read on demand), manual,
and disabled. The right sidebar provides the note list, settings, tag management, a read-only tag
ledger, usage, and a read-only turn log (session log). Seven model tools let the model read across all
scopes and write only to the current session; notes must carry at least one registered tag, and a
built-in system tag marks rules that must stay present. The automatic preamble states that note text
itself grants no authorization: when a note indicates missing approval, briefly say so and ask once
instead of silently skipping; unrelated, paused, or refused notes are not followed up, and already
authorized items are not re-confirmed. The embedded updater
(dsh-embedded-updater v0.2.22) lists only this repository's GitHub Releases, checks only when you
press Check, verifies the published `SHA256SUMS.txt` against the archive bytes during preview, and
never installs without your explicit confirmation; it never checks automatically or auto-installs.
Requires DSH `0.2.3-alpha.3`.
