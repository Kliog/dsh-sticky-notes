# 便利贴插件 · Detail（Sticky notes）

本文件是 DSH **Plugins 页「详情」**展示的长描述（locale 的 `meta.detail` 指向本文）。

## 功能概览

- **三种作用域的文件型便签**：全局 `~/.dsh/sticky-notes/global/`、局部预设
  `~/.dsh/sticky-notes/local/presets/<preset>/`、私有会话 `~/.dsh/sticky-notes/private/sessions/<session>/`。
  数据只存放在本机这个目录；插件不读取、不上传任何工作区内容。
- **官方右侧栏界面**：便签列表（增删改查 / 搜索 / 置顶 / 排序）、便签设置、标签管理、只读标签台账窗口、
  只读用量窗口与独立「本轮记录」窗口（工具栏「用量」「日志」两个按钮各自打开，独立读取 / 失败 / 刷新，
  弹窗固定头脚、就地「!」浮窗收长说明）。
- **七个模型工具**：`list` / `read` / `tags` / `add_tag` / `create` / `edit` / `delete`。
  模型写入只限 `scope=private`（当前会话），global / local 由用户维护、模型只可 `list` / `read`；
  模型只能**新增普通标签**（同名复用、近似需一次性确认令牌），改备注 / 删标签 / 替换 / 合并不是模型工具。
- **注入通道**：`fixed` → System Prompt（用户维护，模型不能创建、也不能改删**生效**的 fixed）、
  `automatic` → Runtime Context；标题索引进 `sticky-notes:title`、运行时进 `sticky-notes:runtime`。
  唯一内建系统标签「规矩」要求在场（fixed / automatic / disabled）。
- **限额与边界**：字节 / 条数 / 主题长度限额强制（0 = 不限），超限整条跳过并在末尾标注；
  注入副本对未注册 `{{变量}}` 做中性化，磁盘原文不变；带规则标签的便签拦在模型工具删除闸门内。
- **便签标签门禁**：新建 / 保存要求结果标签至少 1 个已登记（系统「规矩」内建合法），
  拒绝发生在写盘前、零落盘；旧的无标签便签照常列出与读取、**不自动改**，修改前补标签即可；
  界面新建 / 编辑 / 设置同步拦截并就地提示，草稿不丢。

## 内嵌更新（GitHub Releases 来源）

随包接入 dsh-embedded-updater v0.2.22（MIT；来源、许可与校验值见 `THIRD-PARTY-NOTICES.md`）：

- **唯一来源**：GitHub 仓库 `kliog/dsh-sticky-notes` 的 Releases（写在 `update.config.json` 的
  `sources` / `remote.allowedRepositories`）；`local.enabled=false`、`local.allowedRoots=[]`——
  本公开版不扫描任何本机目录。
- **下载白名单**：只允许 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`
  三个主机的资产地址，且资产必须正好位于上述仓库的
  `releases/download/<tag>/` 路径下；`remote.pins={}`（未设操作员摘要钉）。
- **仅手动检查**：`check.onOpen=false`——打开页面不联网、不自动检查；只有你在官方更新弹窗里
  显式点「检查」才会按来源逐条发起只读请求（串行、一次一笔、不重试、无定时器）。
- **只预览、不安装**：检查与预览都不安装。预览下载归档后先核对 `SHA256SUMS.txt` 与实际字节的
  SHA-256（tarball 资产名必须正好是 `vagrant-dsh-sticky-notes-<版本>.tgz`），再暂存到插件私有目录。
  本插件的配置里没有任何安装路由，在你于官方插件流程里明确确认之前，`installBundle` 调用数为 0，
  安装只能由该显式确认触发。
- **上游补丁边界**：vendored `host.mjs` 的唯一补丁只对下载地址 pathname 的 owner / repo 两段做
  ASCII 大小写等价比较；`releases`、`download`、tag、资产文件名及其余路径段仍逐字一致，其他安全边界不变。
- **同版本不算更新**：与运行版本相同或更旧的 Release 不会标记为可安装。

### 从旧本地包迁移

- 旧版（0.1.27 及之前的本地包）**不会自动换源**：它内置的是本机目录来源，远端全关，也不会自己连网。
- 已有**保存来源**时，持久化的来源清单优先于本包内置默认来源；本公开版关闭来源管理
  （`showSourceManager=false`），**不能在 UI 里添加或删除来源**——装上新包后请先在官方弹窗里核对
  「来源」，再决定是否迁移到 GitHub 来源，不要直接照搬旧清单。
- 旧包检查不到新版本不是故障：它的来源里没有 GitHub。无法发现新版时，可直接从
  `Kliog/dsh-sticky-notes` 的 GitHub Releases 取包并按官方方式手动安装；本机版仍用原配置
  （不是已经改成双源），要不要换源由你显式操作，本插件不做静默切换。

## 0.1.28 相对 0.1.27 的变化

1. **来源切换为 GitHub Releases**：`sources` 由本机发布目录改为 `kliog/dsh-sticky-notes`；
   `remote.enabled=true` 并收紧到三个 GitHub 下载主机；`local` 全关。检查 / 预览 / 校验和 /
   「仅手动、只预览、不安装」的语义与 0.1.27 完全一致。
2. **公开源码包**：随包 `LICENSE`（MIT，Copyright (c) 2026 Kliog）、仓库地址与测试、构建入口；
   功能代码相对 0.1.27 不变。

## English summary

Sticky notes is a DSH bundle providing file-backed notes in three scopes — global, per-preset local,
and per-session private — stored under `~/.dsh/sticky-notes/`. The client injects a right-sidebar tab
(list, note settings, tag management, read-only tag ledger and usage dialogs); the host registers
seven model tools whose writes are limited to the current session, plus `fixed` (System Prompt) and
`automatic` (Runtime Context) injection with enforced caps, literal rendering and `{{variable}}`
neutralization. The embedded updater (dsh-embedded-updater v0.2.22) lists releases only from the
pinned GitHub repository `kliog/dsh-sticky-notes`, downloads only from three allow-listed GitHub
hosts, checks on demand only, verifies the published `SHA256SUMS.txt` against the archive bytes,
previews without installing, and never installs on its own. Previous local-only builds do not switch
sources automatically; a persisted source list takes priority over the built-in default, so review
the source list after installing this package before migrating. 0.1.28 changes the update source to
GitHub Releases and ships the public source tree; behavior is otherwise unchanged from 0.1.27.
