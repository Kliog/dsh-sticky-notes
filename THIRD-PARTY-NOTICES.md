# 第三方来源与许可

本包内嵌更新模块 `dsh-embedded-updater` v0.2.22（MIT License，Copyright (c) 2026 Kliog）。

- 上游仓库：https://github.com/Kliog/dsh-embedded-updater
- 接入说明：https://github.com/Kliog/dsh-embedded-updater/blob/main/docs/EMBEDDED-UPDATER.md
- 上游 release v0.2.22 commit：`4595cf886aec173b4443d71f2c806590eb973f88`
- 采用的 release 源 zip SHA-256：`99405ba2b348cdb84e7d957d5bc55e57a5e6691152c917cf1401390b1652d238`
- 随包运行文件：`lib/updater/config.mjs`、`lib/updater/host.mjs`（由 `src/updater/` 原样复制），完整 MIT 许可见 `lib/updater/LICENSE`。
- 客户端源码 `src/updater/client.ts` 经官方 `assembleUpdaterClient` 装配后内嵌进 `lib/client.js`，不单独发布为 npm 包；`src/updater/embed-build.mjs` 只在构建期使用。
- 该模块以开发期源码方式随本插件打包，不是独立安装的 DSH 插件；本包不改变其许可与来源。

## 相对上游 v0.2.22 的最小本地补丁（仅 `src/updater/host.mjs`）

上游 v0.2.22 的 `assertAssetUrl` 把资产的 `browser_download_url` 与本插件合成的下载地址做**整段
pathname 逐字**比较；而 GitHub 公开 API 返回的 `browser_download_url` 保留 owner/repo 的
**规范大小写**（如 `/Kliog/...`），即使请求用的是小写 slug（本模块 `normalizeRepoSlug` 会把
slug 归一为小写）。结果是：面向正常公开仓库的 release 预览必然 422 `asset-url-mismatch`。

本公开包对该唯一兼容点打了一个**最小补丁**（标记 `[LOCAL PATCH · dsh-embedded-updater
v0.2.22 · public 0.1.28]`）：

- 只对 pathname 的 **owner / repo 两段**（split 后 index 1、2）做 **ASCII（[A-Z]）大小写等价**比较；
- 其余路径段——`releases`、`download`、**tag 与资产文件名**——仍逐字一致（tag / 文件名的大小写
  变体照样拒绝）；
- 协议 https、精确域名、禁端口、仓库白名单（`remote.allowedRepositories`）、下载主机白名单、
  `SHA256SUMS.txt` / 上游 digest / 操作员 pin 的校验和链、包身份验证（tarball 内
  `package/package.json` 的 name/version）与「由已验证的 repo/tag/文件名合成下载地址」这一行为
  全部不变；不整体 lowerCase、不信任 API 返回的 URL、不新增任何网络能力。

`tests/updater-remote-release.mjs` 钉住该补丁：混合大小写的合法地址通过；错 owner / 错 repo /
错 tag / 错文件名 / 大小写敏感的后缀段 / 多余或缺失路径段一律 422 `asset-url-mismatch`；
实际下载地址仍逐字等于合成的小写地址。

上游五个源文件中，`client.ts` / `config.mjs` / `embed-build.mjs` / `LICENSE` 保持逐字节上游副本
（`tests/updater-config.mjs` 记录并核对它们的上游 SHA-256）；`host.mjs` 是「上游 + 上述唯一已审
补丁」，其哈希与上游原文件哈希分别记录、分开核对（补丁文件不得与上游一致，也不得偏离本补丁）。
