// 内嵌更新模块：来源/许可/配置核对（离线，不联网、不安装、不读写 profile）。
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeUpdaterConfig } from "../src/updater/config.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// ── 1. 上游来源（v0.2.22 release 源 zip；host.mjs 为「上游 + 唯一已审最小补丁」）──
const UPSTREAM = {
  "src/updater/client.ts": "d7dae6fabaad047afbd797a67583cd72e81f0779c5db8a13559be13330d11c7b",
  "src/updater/config.mjs": "5b33d83f4d439c38183221c3df9abf09d3ea9c62c6029adbaeb5447b8891b467",
  "src/updater/embed-build.mjs": "caddf0e6bbc28b98d531f5f7aebe0a77d6cbb634da92bb1f9b2eda711240f072",
  "src/updater/LICENSE": "4b939297f12759287166f686548bb1a5c00e6098b1001bf653b505503958eca1",
};
for (const [file, expected] of Object.entries(UPSTREAM)) {
  const actual = sha256(join(ROOT, file));
  ok("上游字节未改 " + file, actual === expected, actual);
}
{
  // host.mjs 相对上游只允许「唯一已审最小补丁」：既不得与上游逐字一致（说明补丁被丢掉），
  // 也不得偏离已审补丁文件本身（说明补丁被改动）。补丁范围见 THIRD-PARTY-NOTICES.md 与
  // tests/updater-remote-release.mjs 的行为断言。
  const UPSTREAM_HOST_SHA = "a1b5904c61d6196fc05043c9785804252e93515d7c65ecd5b66b2f749955ba0e";
  const PATCHED_HOST_SHA = "81cdcec2b9df4bd19af318e763b9b3d295a0ad468a05aff916c59cfbb4429dc9";
  const hostSha = sha256(join(ROOT, "src/updater/host.mjs"));
  ok("src/updater/host.mjs 不与上游逐字一致（唯一已审兼容补丁在位）", hostSha !== UPSTREAM_HOST_SHA, hostSha);
  ok("src/updater/host.mjs 与已审补丁哈希一致", hostSha === PATCHED_HOST_SHA, hostSha);
  const hostText = readFileSync(join(ROOT, "src/updater/host.mjs"), "utf8");
  ok("补丁有 LOCAL PATCH 标记且旧整段逐字比较已移除",
    hostText.includes("[LOCAL PATCH · dsh-embedded-updater v0.2.22 · public 0.1.28]")
    && hostText.includes("assetPathnameMatches")
    && !hostText.includes("url.pathname !== expected.pathname"));
}
for (const file of ["config.mjs", "host.mjs", "LICENSE"]) {
  ok("运行副本与上游源一致 lib/updater/" + file,
    sha256(join(ROOT, "lib/updater", file)) === sha256(join(ROOT, "src/updater", file)));
}
const license = readFileSync(join(ROOT, "lib/updater/LICENSE"), "utf8");
ok("上游 MIT 许可随包（Copyright (c) 2026 Kliog）", /MIT License/.test(license) && /Copyright \(c\) 2026 Kliog/.test(license));
const notices = readFileSync(join(ROOT, "THIRD-PARTY-NOTICES.md"), "utf8");
ok("来源说明记录 commit 与 release zip SHA-256",
  notices.includes("4595cf886aec173b4443d71f2c806590eb973f88")
  && notices.includes("99405ba2b348cdb84e7d957d5bc55e57a5e6691152c917cf1401390b1652d238"));
const projectLicense = readFileSync(join(ROOT, "LICENSE"), "utf8");
ok("本项目 MIT 许可随源码分发（Copyright (c) 2026 Kliog）",
  /MIT License/.test(projectLicense) && /Copyright \(c\) 2026 Kliog/.test(projectLicense));

// ── 2. 部署配置：GitHub Releases 唯一来源 / 本地全关 / 不自动检查 / 不给来源管理入口 ──
const pkg = readJson(join(ROOT, "package.json"));
const rawConfig = readJson(join(ROOT, "update.config.json"));
const config = normalizeUpdaterConfig(rawConfig, { name: pkg.name, version: pkg.version });
const REPO = "kliog/dsh-sticky-notes";
const HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
ok("包名保持不变 @vagrant/dsh-sticky-notes", pkg.name === "@vagrant/dsh-sticky-notes" && config.packageName === pkg.name);
ok("manifest 身份一致：config 归一化用的就是 package.json 的 name/version（版本读 manifest、不写死）",
  config.manifest.name === pkg.name && config.manifest.version === pkg.version
  && typeof pkg.version === "string" && /^\d+\.\d+\.\d+/.test(pkg.version), pkg.version);
ok("仓库地址指向 github.com/Kliog/dsh-sticky-notes",
  typeof pkg.repository === "object" && /github\.com\/Kliog\/dsh-sticky-notes/.test(pkg.repository.url || ""));
ok("sources 只有一条 GitHub 仓库来源", config.sources.length === 1 && config.sources[0] === REPO);
ok("local 全关：enabled=false、allowedRoots 空、includeWorkspaceArtifacts=false",
  config.local.enabled === false && config.local.allowedRoots.length === 0
  && config.local.includeWorkspaceArtifacts === false);
ok("remote 开启且白名单精确：仅本仓库、三个 GitHub 下载主机、pins 空",
  config.remote.enabled === true && JSON.stringify(config.remote.allowedRepositories) === JSON.stringify([REPO])
  && JSON.stringify(config.remote.allowedDownloadHosts) === JSON.stringify(HOSTS)
  && Object.keys(config.remote.pins).length === 0);
ok("check.onOpen 关闭（无自动检查）", config.check.onOpen === false);
ok("display.showSourceManager 关闭", config.display.showSourceManager === false);
ok("限额为显式默认值（16 MiB / 15000 ms）", config.limits.archiveBytes === 16 * 1024 * 1024 && config.limits.timeoutMs === 15000);
ok("engines.dsh 锁定实测版本且未放宽", pkg.engines && pkg.engines.dsh === "0.2.3-alpha.3");
ok("files 白名单包含交付资源：update.config.json、来源说明、icon、locale、docs",
  pkg.files.includes("update.config.json") && pkg.files.includes("THIRD-PARTY-NOTICES.md")
  && pkg.files.includes("icon.svg") && pkg.files.includes("locale/*.json") && pkg.files.includes("docs"));
ok("package.json 仍 private 且未引入 updater 独立依赖",
  pkg.private === true && !Object.keys(pkg.dependencies || {}).some((name) => /embedded-updater/.test(name)));

// ── 3. 构建产物：唯一配置前言 == 已核配置；官方装配 + 盖章可复现 ──
const client = readFileSync(join(ROOT, "lib/client.js"), "utf8");
const declCount = (client.match(/^const EMBEDDED_UPDATER_CONFIG\s*=/gm) || []).length;
ok("客户端恰有一个 EMBEDDED_UPDATER_CONFIG 声明", declCount === 1, String(declCount));
ok("客户端包含官方 createEmbeddedUpdaterClient 工厂", /function createEmbeddedUpdaterClient\s*\(/.test(client));
ok("客户端由官方 ModuleLoader 包裹且只出现一次", (client.match(/window\.__ModuleLoader__\.load\(/g) || []).length === 1);
ok("内嵌客户端源码不是独立发布的上游文件（无源码泄漏声明）", !client.includes("sourceMappingURL") && !client.includes("import {"));
const marker = "const json = ";
const start = client.indexOf(marker);
const end = client.indexOf(";\n  const deepFreeze", start);
ok("能定位内嵌配置 JSON", start > 0 && end > start);
if (start > 0 && end > start) {
  const embedded = JSON.parse(client.slice(start + marker.length, end));
  ok("内嵌配置与 update.config.json 归一化结果逐字段一致", JSON.stringify(embedded) === JSON.stringify(config));
  ok("内嵌配置只指向 GitHub 仓库来源，本地/自动检查/来源管理全关",
    embedded.sources.length === 1 && embedded.sources[0] === REPO
    && embedded.local.enabled === false && embedded.local.allowedRoots.length === 0
    && embedded.local.includeWorkspaceArtifacts === false
    && embedded.remote.enabled === true
    && JSON.stringify(embedded.remote.allowedRepositories) === JSON.stringify([REPO])
    && JSON.stringify(embedded.remote.allowedDownloadHosts) === JSON.stringify(HOSTS)
    && embedded.check.onOpen === false && embedded.display.showSourceManager === false);
}
let buildOk = false;
let buildOut = "";
try {
  buildOut = execFileSync(process.execPath, ["scripts/build.mjs", "--check"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  buildOk = true;
} catch (error) {
  buildOut = String((error && (error.stderr || error.stdout)) || "");
}
ok("重跑 scripts/build.mjs --check 与磁盘产物一致（可重复构建）", buildOk, buildOut.slice(0, 500));
ok("构建命令不联网、不安装：脚本只读本包两文件并写 lib/", /readUpdaterBuildConfig/.test(readFileSync(join(ROOT, "scripts/build.mjs"), "utf8"))
  && !/fetch\(|https?:\/\//.test(readFileSync(join(ROOT, "scripts/build.mjs"), "utf8").replace(/\/\/.*$/gm, "")));
const consumerSource = readFileSync(join(ROOT, "src/client/index.js"), "utf8");
const hostSource = readFileSync(join(ROOT, "lib/index.js"), "utf8");
ok("我方 Host/消费方没有自建 installBundle/uninstall/removeBundle 回退（安装只留给官方流程）",
  !/\b(installBundle|uninstall|removeBundle)\b/.test(consumerSource) && !/\b(installBundle|uninstall|removeBundle)\b/.test(hostSource));

console.log(failed ? "UPDATER CONFIG FAIL: " + failed : "UPDATER CONFIG PASS");
process.exit(failed ? 1 : 0);
