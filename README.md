# dsh-sticky-notes（便利贴插件 · 公开源码）

DSH 的文件型便利贴：三种作用域（全局 / 局部 / 私有），官方右侧栏界面 + 七个模型工具（**便签写只限当前会话**；模型可新增普通标签）+ `fixed` / `automatic` 双通道注入。

- 包名：`@vagrant/dsh-sticky-notes`（`private: true`，不发布 npm）
- 本仓库版本：`0.1.28`
- 许可：MIT（`LICENSE`，Copyright (c) 2026 Kliog）
- 内嵌更新模块：[dsh-embedded-updater](https://github.com/Kliog/dsh-embedded-updater) v0.2.22（MIT，原样随包，见 `THIRD-PARTY-NOTICES.md`）
- 目标宿主：`engines.dsh` 锁定为实测版本 `0.2.3-alpha.3`（不放宽；其他 DSH 版本安装会被判不兼容）

## 功能概览

- **三种作用域的文件型便签**：全局、局部预设、私有会话，全部落在 `~/.dsh/sticky-notes/` 下的 Markdown 文件。
- **右侧栏界面**：列表 / 设置 / 标签管理 / 只读台账 / 用量与「本轮记录」独立窗口。
- **七个模型工具**：`list` / `read` / `tags` / `add_tag` / `create` / `edit` / `delete`；模型写只限当前会话，便签必须至少带 1 个已登记标签。
- **注入**：`fixed` → System Prompt、`automatic` → Runtime Context；标题索引独立通道；内建系统标签「规矩」在场约束。
- **内嵌更新**：只列本仓库（`kliog/dsh-sticky-notes`）的 GitHub Releases；手动检查、只读预览、SHA-256 校验和核对；**绝不自动检查、绝不自动安装**。

详见 `docs/DETAIL.md`（Plugins 页详情）。

## 目录

| 路径 | 内容 |
|---|---|
| `lib/index.js` | 宿主端：作用域解析与身份守卫、文件读写、Front Matter 严格策略、注入通道、七个模型工具、治理闸门、Remote 服务 `stickyNotes`、内嵌更新 Host |
| `src/client/index.js` | 浏览器端源码（CJS 工厂体），由 `scripts/build.mjs` 与官方 updater 源码装配 |
| `src/updater/` | 上游 `dsh-embedded-updater` v0.2.22 五个源文件（client.ts / host.mjs / config.mjs / embed-build.mjs / LICENSE）：client.ts / config.mjs / embed-build.mjs / LICENSE 四件原样保留，host.mjs 含 `THIRD-PARTY-NOTICES.md` 已说明的大小写补丁 |
| `lib/client.js`、`lib/updater/` | **构建产物**（不入库）：`scripts/build.mjs` 生成并盖 `CLIENT_BUILD` 章 |
| `update.config.json` | 内嵌更新部署配置：GitHub Releases 唯一来源、本地来源全关、`check.onOpen=false`、`showSourceManager=false` |
| `scripts/build.mjs` | 可重复构建：官方 `readUpdaterBuildConfig` → `assembleUpdaterClient` → strip → ModuleLoader 包裹 → 盖章；`--check` 只比较 |
| `tools/stamp-client-build.mjs` | 给 `lib/client.js` 盖内容指纹章 |
| `tests/` | 离线回归套件与合成夹具，见 `tests/README.md` |
| `locale/` · `icon.svg` · `docs/DETAIL.md` | Plugins 页显示元数据 |

## 环境要求

- **Node.js**：需要支持 `node:module` 的 `stripTypeScriptTypes` 的版本（本包在 Node v24.22.3、npm 11.19.1 上构建与测试）。
- **DSH 宿主依赖**：`lib/index.js` 与多数测试要能解析 `@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-tools`（`tests/title-read-e2e.mjs` 还要 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-system-prompt`）。这些包由已安装的 DSH 提供，**不在本仓库内**。
  - 已安装 DSH 的机器：把 DSH 安装目录下的 `node_modules` 链接或配置到本仓库根（如
    `ln -s <DSH 安装目录>/node_modules node_modules`，路径按本机 DSH 安装位置自行调整，`node_modules/` 已在 `.gitignore` 中）。
  - 没有 DSH 环境：`scripts/build.mjs` 与 `tests/updater-*.mjs`、`tests/governance.mjs`、`tests/tags.mjs`、`tests/title-read-e2e.mjs` 等会以「Cannot find package …」失败——这是环境缺失，不是包损坏；其余纯客户端/纯函数套件仍可运行。
- **无网络要求**：构建、测试、打包全部离线；测试从不访问真实 GitHub，远端链路只打进程内 stub（`tests/updater-remote-release.mjs`）。

## 构建

```bash
node scripts/build.mjs          # 生成 lib/client.js 与 lib/updater/{config.mjs,host.mjs,LICENSE}
node scripts/build.mjs --check  # 只比较产物与源/配置是否一致（可重复构建）
```

构建只读本包 `package.json` 与 `update.config.json`，不读 profile、不联网、不安装任何东西。

## 测试

先构建，再跑（部分套件导入 `lib/index.js`，需要上面的宿主依赖可解析）：

```bash
node scripts/build.mjs
for t in render-smoke tools-identity scope-guard title-mode create-loadmode tags tag-add limits \
         injection-neutralize preset-resolution title-read-e2e governance require-tag title-preview \
         create-tags-ui trace-window-ui turn-record runtime-split assembly-split remote-receiver \
         seed-fixture updater-config updater-host updater-client updater-local-publish \
         updater-remote-release; do
  node tests/$t.mjs || exit 1
done
```

- 全部套件**零网络、不调用真实模型、不读写真实便签**：多数套件自己把 `HOME` 指到临时沙箱；在只读环境里个别套件会打印「跳过」并 `exit 0`（环境依赖，如实标注）。
- `tests/browser-boot.mjs` 需要运行中的 DSH web 与有效 token，不在离线链路内；没有环境时显式跳过。
- 夹具全部合成：`tests/fixtures/0.1.23/` 是冻结的历史宿主源码只读基线（可用 `STICKY_NOTES_BASELINE` 覆盖），`tests/fixtures/synthetic-seed/` 是纯合成便签样例，`tests/fixtures/synthetic-tarball.mjs` 是测试内合成 tarball 的小工具——不含任何真实用户数据。

## 打包

```bash
npm pack --pack-destination ../out   # 产出 vagrant-dsh-sticky-notes-0.1.28.tgz
cd ../out && sha256sum vagrant-dsh-sticky-notes-0.1.28.tgz > SHA256SUMS.txt
```

安装包 `files` 白名单：`lib/`、`cordis.patch.yml`、`update.config.json`、`locale/*.json`、`docs/`、`icon.svg`、`THIRD-PARTY-NOTICES.md`、`README.md`、`package.json`（npm 自动附带 `LICENSE`）。源码白名单（本仓库）与安装包白名单是两份清单：`src/`、`scripts/`、`tools/`、`tests/`、`.gitignore`、`LICENSE` 只随源码分发，不进 tarball。

## 安装（官方装法）

1. 先核对发布物 `SHA256SUMS.txt` 与 tarball 的 SHA-256；
2. 用官方路径安装该 tarball：GUI **Plugins → Add plugin**、`dsh plugin --profile <name> add <tgz 绝对路径>`、或 `plugin_manager` 的 `install_bundle`；
3. 本包自带组合补丁（`cordis.patch.yml` insert 自身），装完返回 `application: applied` 即已生效，无需重启；此后改 `lib/client.js` 只需刷新页面。

> `engines.dsh` 锁定 `0.2.3-alpha.3`。不要用 link:/目录方式安装本仓库根（那不走 `files` 白名单）。

## 更新来源与安全边界

`update.config.json` 是唯一部署配置，语义全部由官方 `normalizeUpdaterConfig` fail-closed 校验：

- **来源白名单**：`sources=["kliog/dsh-sticky-notes"]`、`remote.allowedRepositories` 同仓库——其余仓库一律 403 `repo-not-allowed`；
- **主机白名单**：下载只允许 `github.com` / `objects.githubusercontent.com` / `release-assets.githubusercontent.com`，且资产地址必须正好是 `github.com/<repo>/releases/download/<tag>/<文件名>`；
- **资产名白名单**：tarball 必须正好是 `vagrant-dsh-sticky-notes-<SemVer>.tgz`，并核对 `SHA256SUMS.txt` 与实际字节；
- **仅手动**：`check.onOpen=false`，无定时器、打开页面零请求；`showSourceManager=false`，不提供来源管理入口；
- **只预览、不安装**：检查与预览都不安装；预览下载归档后先核对 `SHA256SUMS.txt` 与实际字节的 SHA-256，再暂存到插件私有目录。配置里没有安装路由，在你于官方插件流程里明确确认之前，客户端对 `pluginManager.installBundle` 的调用数为 0（`tests/updater-client.mjs` 钉住）；安装只能由该显式确认触发；
- `remote.pins={}`：当前未设操作员摘要钉；设置钉后每次下载都会先比对。

### 从旧本地包迁移

- 旧版本地包（0.1.27 及之前）**不会自动换源、不会自动连网**：它的来源是本机目录且远端全关；
- 已有**保存来源**时，持久化清单优先于本包内置默认来源；本公开版关闭来源管理（`showSourceManager=false`），**不能在 UI 里添加或删除来源**——装上新包后先在官方更新弹窗核对来源，再决定是否迁移到 GitHub 来源，不要照搬旧清单；若无法发现新版，可直接从 `Kliog/dsh-sticky-notes` 的 GitHub Releases 取包，并按上面的「安装（官方装法）」手动安装；
- 本仓库的 `update.config.json` 是「公开版」配置；本机版仍用原配置（并不是已经改成双源），两者互不影响。

## 与此前本地开发包（0.1.27）的差异

1. 版本 0.1.28；`package.json` 增 `repository`（本仓库）、`author: Kliog`，`license: MIT` 并随包 `LICENSE`；
2. `update.config.json` 改为 GitHub Releases 唯一来源（`local` 全关、`remote` 开启并收紧到三个 GitHub 主机）；
3. 新增公开 README / 详情页 / 双语 locale 描述、`tests/README.md` 与纯合成夹具；`seed/`（真实种子数据）与内部说明书**不随公开源分发**，插件运行时本来也不读取它们；
4. 功能代码（`lib/index.js`、`src/`、`scripts/`、`tools/`）与 0.1.27 保持一致；唯一例外是 vendored `src/updater/host.mjs` 的上游补丁——仅对下载地址 pathname 的 owner / repo 两段做 ASCII 大小写等价比较，`releases` / `download` / tag / 资产文件名及其余路径段仍逐字一致（详见 `THIRD-PARTY-NOTICES.md`）。

## 数据边界

- 便签数据只在你本机 `~/.dsh/sticky-notes/`；插件不读取工作区、不上传数据、无遥测；
- 仓库与安装包内**不含**任何真实用户数据：测试只用合成夹具与冻结的历史源码基线；
- 更新检查只在你在官方弹窗显式点「检查」时，对上述 GitHub 地址发起只读请求。

## 许可

- 本项目：MIT License（`LICENSE`，Copyright (c) 2026 Kliog）。
- 内嵌更新模块：[dsh-embedded-updater](https://github.com/Kliog/dsh-embedded-updater) v0.2.22，MIT，源文件逐字节保留、许可随包（`src/updater/LICENSE` / `lib/updater/LICENSE`）；来源 commit 与 release zip 校验值见 `THIRD-PARTY-NOTICES.md`。
