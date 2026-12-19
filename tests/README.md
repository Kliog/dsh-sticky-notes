# dsh-sticky-notes 测试

本目录的用例都是**离线**的：不启动宿主、不联网、不调用真实模型、不读写真实便签。
远端更新链路由进程内 stub 覆盖（`tests/updater-remote-release.mjs`）；对真实 GitHub Releases
的连通性检查属于发布后的验收，不属于本仓库的测试。

## 环境要求

1. 先构建：`node scripts/build.mjs`（`updater-*` 套件读 `lib/client.js`，`build --check` 也要求产物在位）。
2. **DSH 宿主依赖**：`lib/index.js` 依赖已安装 DSH 提供的 `@deepseek-ai/dsh-typert-protocol`、
   `@deepseek-ai/dsh-tools`；`title-read-e2e.mjs` 还要 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-system-prompt`。
   把 DSH 安装目录的 `node_modules` 链接到本仓库根即可（`node_modules/` 已 gitignore，不随仓库分发）。
   解析不到时相关套件以「Cannot find package …」失败——环境缺失，不是包损坏。
3. `governance.mjs` / `tags.mjs` 在子进程里 `import lib/index.js`，同样吃这条依赖；
   全部套件零网络。

## 离线套件

| 套件 | 覆盖 |
|---|---|
| `render-smoke.mjs` | 客户端渲染：组件能渲染、数据分支与两种右键菜单状态；用量与本轮记录双窗独立 |
| `tools-identity.mjs` | 模型工具身份解析：主源 / 兜底源 / 拒绝路径 / 写只限 private |
| `scope-guard.mjs` | 界面通道身份守卫：磁盘终态不得出现占位目录（给合成 HOME，查的是沙箱） |
| `title-mode.mjs` | 标题注入（title 通道 / 白名单 / 归一化 / 行首 locator 格式） |
| `create-loadmode.mjs` | create 的 loadMode（缺省 / 透传 / 拒绝零落盘） |
| `tags.mjs` | 标签台账（自举 / 严格模式 / 删除保护 / 替换改写 / 系统标签保留名） |
| `tag-add.mjs` | 模型普通标签新增（归一化复用 / 近似二次确认 / 一次性令牌 / strict-tags / 权限不变） |
| `limits.mjs` | 限额与配置（读默认 / 写配置 / 四类判定 / scope 必填） |
| `injection-neutralize.mjs` | 注入副本模板中性化（三通道 / 重叠花括号 / 磁盘原文不变） |
| `preset-resolution.mjs` | 局部作用域预设解析（agentPresets → 投影 → header） |
| `title-read-e2e.mjs` | 标题索引 → 读取链路端到端（真实 cordis/systemPrompt/defineTool） |
| `governance.mjs` | 治理边界：系统标签 / 模型写边界 / 旧冲突只标不改 |
| `require-tag.mjs` | 至少一个合法标签（新建 / 保存 / 模型 / 批量 / 预检 / 旧数据兼容） |
| `title-preview.mjs` | 索引行预览与宿主逐字比对 + 冲突提示 + 台账系统项 + 指纹自查 |
| `create-tags-ui.mjs` | 新建/编辑/设置层的标签门槛 UI：至少 1 个才发请求、就地拦、旧无标签可补、草稿不丢 |
| `trace-window-ui.mjs` | 独立本轮记录窗：按钮互斥、独立读取/失败、迟到结果不串窗、正文不外泄 |
| `turn-record.mjs` | 本轮记录纯逻辑（只读 Session.events，不碰真实会话） |
| `runtime-split.mjs` | runtime / title 通道拆分（对照 `fixtures/0.1.23` 冻结基线） |
| `assembly-split.mjs` | 装配面拆分（同上基线） |
| `remote-receiver.mjs` | typert proxy receiver 下 Remote 的 brand-check |
| `seed-fixture.mjs` | 合成种子样例自检（只读 `fixtures/synthetic-seed/`，纯合成数据） |
| `updater-config.mjs` | 上游字节/许可、GitHub-only 部署配置、构建可重复性与内嵌配置一致 |
| `updater-host.mjs` | 生产接线注册官方 9 条路由；空 allowlist 零写零网；合成配置的合法/非法本地路径 |
| `updater-client.mjs` | 空来源不 mount；生产配置（GitHub 来源）打开不检查、显式检查只打离线 stub；安装 API 零调用 |
| `updater-local-publish.mjs` | 临时合成发布根 + 官方 handler：旧版身份发现新版、同版 not-newer、根外/校验和拒绝 |
| `updater-remote-release.mjs` | 合成 GitHub Releases（transport stub）：仓库/主机白名单、资产名、SHA256SUMS、仅手动 |
| `browser-boot.mjs` | 真实浏览器 boot 契约（环境依赖型：无 DSH web + token 时显式跳过，不算离线链路） |

## 夹具

- `fixtures/0.1.23/`：从 0.1.23 冻结的宿主 `lib/index.js` 复制来的**只读基线输入**，仅供
  `runtime-split` / `assembly-split` 做旧/新对照；不参与运行时，不是产品代码。
  可用 `STICKY_NOTES_BASELINE=/abs/path/to/0.1.23/lib/index.js` 覆盖。
- `fixtures/synthetic-seed/`：**纯合成**的便签样例与标签台账（`seed-fixture.mjs` 只读校验它们的
  解析与引用一致性），与真实部署数据无关，也不是运行时输入。
- `fixtures/synthetic-tarball.mjs`：测试内生成最小合法 npm tarball（gzip + ustar，只含
  `package/package.json`）的小工具，供 `updater-local-publish` / `updater-remote-release` 显式导入。

## 约定

- 只读会话里 `limits.mjs` / `tags.mjs` / `tag-add.mjs` 等需要可写临时目录的套件会打印「跳过」并 `exit 0`（环境依赖，不是通过）。
- `HOME` 口径：多数套件自己把 `process.env.HOME` 换成临时沙箱；`scope-guard.mjs` 用 `os.homedir()`
  取根目录做终态检查——跑之前把 HOME 指到合成目录（`HOME=$(mktemp -d) node tests/scope-guard.mjs`）更稳。
- 套件失败一律非零退出；把「跳过」当作「未验证」，不当作「通过」。
