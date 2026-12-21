# dsh-sticky-notes（便利贴插件）

DSH 的文件型便利贴：三种作用域（全局 / 局部预设 / 私有会话）、五种加载方式、标签管理，以及右侧栏里的只读用量和本轮记录（会话日志）。

- 包名：`@vagrant/dsh-sticky-notes`（`private: true`，不发布 npm）
- 版本：`0.1.29`
- 兼容 DSH：`0.2.3-alpha.3`（`engines.dsh` 精确匹配；其他 DSH 版本会被判不兼容）
- 许可：MIT（`LICENSE`，Copyright (c) 2026 Kliog）
- 内嵌更新模块：[dsh-embedded-updater](https://github.com/Kliog/dsh-embedded-updater) v0.2.22（MIT；含一处最小兼容补丁，见 `THIRD-PARTY-NOTICES.md`）

## 功能概览

- **三种作用域**：全局、局部预设、私有会话；全部是 `~/.dsh/sticky-notes/` 下的 Markdown 文件。
- **五种加载方式**：固定注入（正文进 System Prompt）、自动注入（正文进 Runtime Context；前言声明便签文字不构成任何授权——缺授权或确认时简短说明并问一句，不默默跳过；无关、已暂停或已拒绝的内容不追问，已获明确授权不重复确认）、标题注入（只把标题索引行进上下文，正文按需读取）、手动读取、禁用。
- **标签**：标签管理、只读标签台账；每张便签至少带 1 个已登记标签。内建系统标签「规矩」标记必须常驻上下文的规则贴。
- **右侧栏界面**：官方右侧栏标签页，提供便签列表、搜索、置顶、排序、设置，以及只读的注入用量和「本轮记录（会话日志）」独立窗口。
- **七个模型工具**：`list` / `read` / `tags` / `add_tag` / `create` / `edit` / `delete`；模型写入只限当前会话（`private`），全局与局部由用户维护。
- **更新**：只列本仓库的 GitHub Releases；手动检查、预览核对 SHA-256、确认后安装，不会自动检查或自动安装。

更完整的界面与边界说明见 `docs/DETAIL.md`（也显示在 Plugins 页的详情中）。

## 安装

1. 打开 [Releases](https://github.com/Kliog/dsh-sticky-notes/releases)，找到对应版本（当前为 `v0.1.29`），下载 `vagrant-dsh-sticky-notes-0.1.29.tgz` 与 `SHA256SUMS.txt`。
2. 把两个文件放在同一目录并校验（Windows 可用 `Get-FileHash -Algorithm SHA256` 对照 `SHA256SUMS.txt`）：

   ```bash
   sha256sum -c SHA256SUMS.txt
   ```

3. 在 DSH 打开 **Plugins → Add plugin**，选择这个 `.tgz` 安装；完成后在 Plugins 页确认插件已启用。

> 需要 DSH `0.2.3-alpha.3`。其他 DSH 版本会被判不兼容。

## 更新

- 更新来源只指向本仓库 `Kliog/dsh-sticky-notes` 的 GitHub Releases。
- 打开页面不检查，也没有定时检查；只有在更新弹窗里手动点「检查」时才会请求 Releases。
- 检查只读取 Releases 列表；预览会下载可安装的版本，并核对 `SHA256SUMS.txt` 与实际文件的 SHA-256。资产名必须为 `vagrant-dsh-sticky-notes-<版本>.tgz`。
- 检查和预览都不会安装。安装需要你在更新弹窗里显式确认，再由官方插件流程完成；不会自动安装。相同或更旧的版本不会提示更新。
- 下载只允许 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com` 三个主机上的该仓库发布资产。

## 开发

### 环境要求

- **Node.js**：需要支持 `node:module` 的 `stripTypeScriptTypes` 的版本。
- **DSH 宿主依赖**：`lib/index.js` 与多数测试要能解析 `@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-tools`（`tests/title-read-e2e.mjs` 还要 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-system-prompt`）。这些包由已安装的 DSH 提供，**不在本仓库内**。
  - 在已安装 DSH `0.2.3-alpha.3` 的机器上，把 DSH 安装目录下的 `node_modules` 链接到本仓库根（如
    `ln -s <DSH 安装目录>/node_modules node_modules`；`node_modules/` 已在 `.gitignore` 中）。
  - 缺少这些包时，相关套件会以「Cannot find package …」失败——这是环境缺失，不是包损坏。
- **无网络要求**：构建、测试、打包全部离线；测试从不访问真实 GitHub，远端链路只打进程内 stub（`tests/updater-remote-release.mjs`）。

### 构建

```bash
node scripts/build.mjs          # 生成 lib/client.js 与 lib/updater/{config.mjs,host.mjs,LICENSE}
node scripts/build.mjs --check  # 只比较产物与源/配置是否一致（可重复构建）
```

从本仓库源码和配置构建，不读取 DSH 配置或便签数据、不联网、不安装。

### 测试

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

- 全部套件**零网络、不调用真实模型、不读写真实便签**：多数套件自己把 `HOME` 指到临时沙箱；在只读环境里个别套件会打印「跳过」并 `exit 0`（环境依赖，不等于通过）。
- `tests/browser-boot.mjs` 需要运行中的 DSH Web 与有效 token，不在离线链路内；没有环境时显式跳过。
- 测试夹具为仓库内的合成数据或冻结的只读基线，不含真实用户数据；说明见 `tests/README.md`。

### 打包

```bash
npm pack --pack-destination ../out   # 产出 vagrant-dsh-sticky-notes-0.1.29.tgz
cd ../out && sha256sum vagrant-dsh-sticky-notes-0.1.29.tgz > SHA256SUMS.txt
```

安装包 `files` 白名单：`lib/`、`cordis.patch.yml`、`update.config.json`、`locale/*.json`、`docs/`、`icon.svg`、`THIRD-PARTY-NOTICES.md`、`README.md`、`package.json`（npm 自动附带 `LICENSE`）。源码与安装包是两份清单：`src/`、`scripts/`、`tools/`、`tests/`、`.gitignore` 只随源码分发，不进 tarball。交付与安装请使用打包后的 `.tgz`，不要用 `link:` 或目录方式安装仓库根（那不会经过 `files` 白名单）。

## 仓库结构

| 路径 | 内容 |
|---|---|
| `lib/index.js` | 宿主端：作用域解析与身份守卫、文件读写、Front Matter 严格策略、五种加载方式、七个模型工具、治理闸门、Remote 服务 `stickyNotes`、内嵌更新 Host |
| `src/client/index.js` | 浏览器端源码（CJS 工厂体），由 `scripts/build.mjs` 与内嵌 updater 源码装配 |
| `src/updater/` | 内嵌的 dsh-embedded-updater v0.2.22 源码与许可；`host.mjs` 含最小兼容补丁（见 `THIRD-PARTY-NOTICES.md`） |
| `lib/client.js`、`lib/updater/` | **构建产物**（不入库）：`scripts/build.mjs` 生成并盖 `CLIENT_BUILD` 章 |
| `update.config.json` | 内嵌更新部署配置：GitHub Releases 唯一来源、本地来源关闭、`check.onOpen=false`、`showSourceManager=false` |
| `scripts/build.mjs` | 可重复构建：官方 `readUpdaterBuildConfig` → `assembleUpdaterClient` → strip → ModuleLoader 包裹 → 盖章；`--check` 只比较 |
| `tools/stamp-client-build.mjs` | 给 `lib/client.js` 盖内容指纹章 |
| `tests/` | 离线回归套件与合成夹具，见 `tests/README.md` |
| `locale/` · `icon.svg` · `docs/DETAIL.md` | Plugins 页显示元数据 |

## 数据边界

- 便签数据只保存在本机 `~/.dsh/sticky-notes/`；插件不读取工作区、不上传数据、无遥测。
- 仓库与安装包内**不含**真实用户数据：测试只使用合成夹具。
- 更新检查只在你于更新弹窗显式点「检查」时，对上述 GitHub 地址发起只读请求。

## 许可

- 本项目：MIT License（`LICENSE`，Copyright (c) 2026 Kliog）。
- 内嵌更新模块：[dsh-embedded-updater](https://github.com/Kliog/dsh-embedded-updater) v0.2.22，MIT，源文件随包并附许可（`src/updater/LICENSE` / `lib/updater/LICENSE`）；来源与补丁说明见 `THIRD-PARTY-NOTICES.md`。
