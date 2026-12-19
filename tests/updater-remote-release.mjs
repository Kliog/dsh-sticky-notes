// 合成 GitHub Releases：官方 Host 远端链路的离线校验（transport stub，零真实网络）。
//   · 仓库 / 主机白名单：非 allowlist 仓库 403 repo-not-allowed，下载只落在合成好的 GitHub 地址；
//   · 资产名 / 地址白名单：tgz 必须正好是 <archivePrefix>-<SemVer>.tgz，浏览器下载地址必须正好是
//     合成的 github.com/<repo>/releases/download/<tag>/<文件名>；
//   · 校验和链：SHA256SUMS.txt ⇄ 实际字节 ⇄ 上游 digest 全部核对，篡改任意一层即 422 digest-mismatch；
//   · 仅手动：挂载零请求、配置 check.onOpen=false、路由表无任何安装入口；
//   · [LOCAL PATCH] 混合大小写的 owner/repo 合法；错 owner/repo/tag/文件名与大小写敏感的后缀段拒绝。
// 全程离线：不安装、不写 profile；staging 落在本测试的临时 DSH_HOME。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { normalizeUpdaterConfig } from "../src/updater/config.mjs";
import { createUpdaterHost } from "../src/updater/host.mjs";
import { makeSyntheticTarGz } from "./fixtures/synthetic-tarball.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

// 只登记本测试自己创建的沙箱。
const tempDirs = [];
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function cleanupTempDirs() {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
}

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const identity = { name: pkg.name, version: pkg.version };
const REPO = "kliog/dsh-sticky-notes";
const CANON = "Kliog/dsh-sticky-notes"; // GitHub 公开 API 的 browser_download_url 保留的规范大小写
const ARCHIVE_PREFIX = pkg.name.startsWith("@") ? pkg.name.slice(1).replace("/", "-") : pkg.name;
const apiHref = (suffix) => `https://api.github.com/repos/${REPO}/releases${suffix}`;
const composedDownload = (tag, fileName) => `https://github.com/${REPO}/releases/download/${tag}/${fileName}`;
const archiveNameOf = (version) => `${ARCHIVE_PREFIX}-${version}.tgz`;
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

const PRODUCTION = normalizeUpdaterConfig(JSON.parse(readFileSync(new URL("../update.config.json", import.meta.url), "utf8")), identity);
ok("生产配置即 GitHub-only 白名单（pins 空、仅本仓库、三个下载主机、仅手动）",
  JSON.stringify(PRODUCTION.remote.allowedRepositories) === JSON.stringify([REPO])
  && JSON.stringify(PRODUCTION.remote.allowedDownloadHosts) === JSON.stringify(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"])
  && Object.keys(PRODUCTION.remote.pins).length === 0
  && PRODUCTION.check.onOpen === false && PRODUCTION.display.showSourceManager === false
  && PRODUCTION.local.enabled === false);

function fakeCtx() {
  const routes = [];
  return {
    routes,
    ctx: {
      effect(fn) { return fn(); },
      webServer: { register(spec) { routes.push(spec); return () => {}; } },
      logger: { warn() {} },
    },
  };
}
function fakeReq(method, body) {
  return {
    method,
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    },
  };
}
function fakeRes() {
  return {
    statusCode: 0,
    payload: "",
    setHeader() {},
    end(chunk = "") { this.payload = String(chunk); },
    json() { return this.payload === "" ? null : JSON.parse(this.payload); },
  };
}
const OWNER = { principal: { kind: "owner" } };
const routeSuffix = (route) => route.path.replace(/^\/api\/ns-[0-9a-f]+\//, "");
async function invoke(routes, suffix, { method = "POST", body } = {}) {
  const route = routes.find((entry) => routeSuffix(entry) === suffix);
  if (!route) throw new Error("missing route " + suffix);
  const res = fakeRes();
  await route.handler(fakeReq(method, body), res, OWNER);
  return { status: res.statusCode, body: res.json() };
}

/** 一段合成 release 的 API 载荷；browser_download_url 默认用 GitHub 规范大小写（CANON）。 */
function releasePayload({
  tag, version, archiveBytes, sumsText,
  assetName, sumsPresent = true, state = "uploaded",
  assetUrl, sumsUrl, digest, id,
} = {}) {
  const assets = [];
  if (assetName !== null) {
    assets.push({
      name: assetName ?? archiveNameOf(version),
      state,
      size: archiveBytes ? archiveBytes.length : 1024,
      browser_download_url: assetUrl ?? `https://github.com/${CANON}/releases/download/${tag}/${archiveNameOf(version)}`,
      ...(digest === undefined ? {} : { digest }),
    });
  }
  if (sumsPresent) {
    assets.push({
      name: "SHA256SUMS.txt",
      state,
      size: sumsText ? sumsText.length : 128,
      browser_download_url: sumsUrl ?? `https://github.com/${CANON}/releases/download/${tag}/SHA256SUMS.txt`,
    });
  }
  return { id, tag_name: tag, name: "release " + tag, draft: false, prerelease: false, assets };
}

/**
 * 组装一个测试专用的 Host 实例：transport 逐字命中给定地址表，DNS stub 恒零；
 * 返回路由 invoke 句柄与传输日志（用于断言「只打合成地址、下载用合成小写 URL」）。
 */
function makeHarness(addressBook) {
  const hrefLog = [];
  let dnsCalls = 0;
  const home = makeTempDir("sn-remote-release-home-");
  const transport = async (request) => {
    hrefLog.push(String(request.href));
    const hit = addressBook.get(String(request.href));
    if (hit === undefined) {
      throw Object.assign(new Error("stub transport: unexpected href " + request.href), { remoteCode: "address-blocked" });
    }
    return {
      status: hit.status ?? 200,
      headers: hit.headers ?? {},
      body: Buffer.isBuffer(hit.body) ? hit.body : Buffer.from(hit.body ?? ""),
    };
  };
  const host = createUpdaterHost(PRODUCTION, {
    env: { DSH_HOME: home },
    transport,
    resolveRecords() { dnsCalls += 1; throw new Error("stub dns: no real network"); },
    now: () => 1700000000000,
  });
  const { ctx, routes } = fakeCtx();
  host.register(ctx);
  return {
    invoke: (suffix, options) => invoke(routes, suffix, options),
    hrefLog,
    dnsCalls: () => dnsCalls,
    routes,
  };
}

async function main() {
  const archive = makeSyntheticTarGz({ name: pkg.name, version: "9.9.9" });
  const archiveDigest = sha256Hex(archive);
  const archiveName = archiveNameOf("9.9.9");
  const sumsText = archiveDigest + "  " + archiveName + "\n";
  const TAG = "v9.9.9";

  // ── 1. 挂载面：9 条官方只读路由，无任何安装入口；挂载后零传输、零 DNS ──
  let harness = makeHarness(new Map());
  ok("注册恰好 9 条官方路由", harness.routes.length === 9, String(harness.routes.length));
  ok("路由表没有 install/卸载类入口（安装只留给官方流程）",
    harness.routes.every((route) => route.kind === "exact" && route.auth === "required"
      && !/install|uninstall|remove/i.test(routeSuffix(route))));
  ok("挂载即零请求（check.onOpen=false：仅手动检查）", harness.hrefLog.length === 0);
  ok("挂载即零 DNS", harness.dnsCalls() === 0);
  {
    const status = await harness.invoke("remote-update/status", { method: "GET" });
    ok("status 200 且回显白名单（enabled、repos、hosts）",
      status.status === 200 && status.body.enabled === true
      && JSON.stringify(status.body.repos) === JSON.stringify([REPO])
      && status.body.hosts.length === 3, JSON.stringify(status.body));
  }
  ok("status 读取零传输、零 DNS", harness.hrefLog.length === 0 && harness.dnsCalls() === 0);

  // ── 2. releases 列表：白名单 + 合成数据；同版不算更新 ──
  {
    const currentArchive = makeSyntheticTarGz({ name: pkg.name, version: pkg.version });
    const currentDigest = sha256Hex(currentArchive);
    const good = releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, digest: "sha256:" + archiveDigest, id: 2 });
    const same = releasePayload({ tag: "v" + pkg.version, version: pkg.version, archiveBytes: currentArchive, sumsText: currentDigest + "  " + archiveNameOf(pkg.version) + "\n", digest: "sha256:" + currentDigest, id: 1 });
    const map = new Map([[apiHref("?per_page=100&page=1"), { body: Buffer.from(JSON.stringify([same, good])) }]]);
    harness = makeHarness(map);
    const outside = await harness.invoke("remote-update/releases", { body: { repo: "other/repo" } });
    ok("非 allowlist 仓库被拒（403 repo-not-allowed，零传输）",
      outside.status === 403 && outside.body.error === "repo-not-allowed" && harness.hrefLog.length === 0, JSON.stringify(outside));
    const badPage = await harness.invoke("remote-update/releases", { body: { repo: REPO, page: 99 } });
    ok("page 越界被拒（400 page-invalid，零传输）",
      badPage.status === 400 && badPage.body.error === "page-invalid" && harness.hrefLog.length === 0, JSON.stringify(badPage));
    const listing = await harness.invoke("remote-update/releases", { body: { repo: REPO.toUpperCase() } });
    ok("同仓库大小写变体归一到 allowlist 后放行（200）", listing.status === 200, JSON.stringify(listing).slice(0, 200));
    ok("列表按版本新到旧排序，且只打合成好的 api.github.com 地址",
      listing.body.releases[0].version === "9.9.9" && listing.body.releases[1].version === pkg.version
      && harness.hrefLog.every((href) => href === apiHref("?per_page=100&page=1")), JSON.stringify(listing.body.releases));
    const newer = listing.body.releases[0];
    ok("新版行可安装且无阻塞原因、latest 指向它",
      newer.installable === true && newer.newer === true && JSON.stringify(newer.reasons) === "[]"
      && listing.body.latest && listing.body.latest.version === "9.9.9", JSON.stringify(newer));
    const sameRow = listing.body.releases[1];
    ok("同版行 newer=false、reasons 含 version-not-newer、不可安装（同版本不算更新）",
      sameRow.newer === false && sameRow.installable === false && sameRow.reasons.includes("version-not-newer"), JSON.stringify(sameRow));
    ok("列表阶段只读：不下载任何资产", harness.hrefLog.length === 1);
  }

  // ── 3. release-preview 正路径：规范大小写的 browser_download_url 合法；下载仍用合成小写地址 ──
  {
    const currentArchive = makeSyntheticTarGz({ name: pkg.name, version: pkg.version });
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, digest: "sha256:" + archiveDigest }))) }],
      [apiHref("/tags/v" + pkg.version), { body: Buffer.from(JSON.stringify(releasePayload({ tag: "v" + pkg.version, version: pkg.version, archiveBytes: currentArchive, sumsText: sha256Hex(currentArchive) + "  " + archiveNameOf(pkg.version) + "\n" }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: sumsText }],
      [composedDownload(TAG, archiveName), { body: archive }],
    ]);
    harness = makeHarness(map);
    const preview = await harness.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("混合大小写（API 规范 Kliog vs 配置 kliog）预览 200",
      preview.status === 200, JSON.stringify(preview).slice(0, 300));
    ok("预览身份与摘要正确（name/version/digest 三方一致，basis sums+api）",
      preview.status === 200 && preview.body.name === pkg.name && preview.body.version === "9.9.9"
      && preview.body.digest.computed === archiveDigest && preview.body.digest.sums === archiveDigest
      && preview.body.digest.api === archiveDigest && preview.body.digest.basis === "sums+api"
      && preview.body.archive.bytes === archive.length, JSON.stringify(preview.body));
    ok("实际下载地址逐字等于合成的小写地址（不采信 API 指针、无扩大网络面）",
      harness.hrefLog.includes(composedDownload(TAG, "SHA256SUMS.txt"))
      && harness.hrefLog.includes(composedDownload(TAG, archiveName))
      && !harness.hrefLog.some((href) => href.includes(CANON))
      && harness.hrefLog.every((href) => href.startsWith("https://api.github.com/") || href.startsWith("https://github.com/" + REPO + "/")),
      JSON.stringify(harness.hrefLog));
    ok("DNS stub 全程零调用", harness.dnsCalls() === 0);
    const hrefsAfterPreview = harness.hrefLog.length;
    {
      const samePreview = await harness.invoke("remote-update/release-preview", { body: { repo: REPO, tag: "v" + pkg.version } });
      ok("同版 release 预览 422 not-newer（不下载任何资产）",
        samePreview.status === 422 && samePreview.body.error === "not-newer"
        && harness.hrefLog.length === hrefsAfterPreview + 1, JSON.stringify(samePreview));
    }
    const hrefsBeforeNegatives = harness.hrefLog.length;
    {
      const badTag = await harness.invoke("remote-update/release-preview", { body: { repo: REPO, tag: "release-9-9-9" } });
      ok("非 SemVer tag 被拒（400 tag-name-not-semver，零传输）",
        badTag.status === 400 && badTag.body.error === "tag-name-not-semver"
        && harness.hrefLog.length === hrefsBeforeNegatives, JSON.stringify(badTag));
      const otherRepo = await harness.invoke("remote-update/release-preview", { body: { repo: "other/repo", tag: TAG } });
      ok("release-preview 的非 allowlist 仓库被拒（403，零传输）",
        otherRepo.status === 403 && otherRepo.body.error === "repo-not-allowed", JSON.stringify(otherRepo));
    }
  }

  // ── 4. 资产地址 / 名称白名单（补丁只折 owner/repo 的大小写；其余一切逐字）──
  const mismatch = async (name, tweak, expectCode = "asset-url-mismatch") => {
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, ...tweak }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: sumsText }],
      [composedDownload(TAG, archiveName), { body: archive }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok(name, answer.status === 422 && answer.body.error === expectCode, JSON.stringify(answer).slice(0, 200));
    if (expectCode === "asset-url-mismatch") {
      ok(name + "（未发生任何下载）", h.hrefLog.every((href) => href.startsWith("https://api.github.com/")), JSON.stringify(h.hrefLog));
    }
  };
  await mismatch("错 owner 段被拒（Kliog→Evil）", { assetUrl: `https://github.com/Evil/dsh-sticky-notes/releases/download/${TAG}/${archiveName}` });
  await mismatch("错 repo 段被拒", { assetUrl: `https://github.com/${CANON}/other-repo/releases/download/${TAG}/${archiveName}` });
  await mismatch("近形 owner 被拒（Kliogg ≠ Kliog）", { assetUrl: `https://github.com/Kliogg/dsh-sticky-notes/releases/download/${TAG}/${archiveName}` });
  await mismatch("tag 段大小写变体被拒（v→V，逐字）", { assetUrl: `https://github.com/${CANON}/releases/download/V9.9.9/${archiveName}` });
  await mismatch("tag 段不同被拒", { assetUrl: `https://github.com/${CANON}/releases/download/v9.9.8/${archiveName}` });
  await mismatch("资产名大小写变体被拒（文件名逐字）", { assetUrl: `https://github.com/${CANON}/releases/download/${TAG}/${archiveName.toUpperCase()}` });
  await mismatch("资产名不同被拒", { assetUrl: `https://github.com/${CANON}/releases/download/${TAG}/other-bundle-9.9.9.tgz` });
  await mismatch("多出的路径段被拒", { assetUrl: `https://github.com/${CANON}/releases/download/${TAG}/extra/${archiveName}` });
  await mismatch("http 协议被拒", { assetUrl: `http://github.com/${CANON}/releases/download/${TAG}/${archiveName}` });
  await mismatch("显式端口被拒", { assetUrl: `https://github.com:8443/${CANON}/releases/download/${TAG}/${archiveName}` });
  await mismatch("非 github.com 的资产主机被拒", { assetUrl: `https://objects.githubusercontent.com/${CANON}/releases/download/${TAG}/${archiveName}` });
  await mismatch("SHA256SUMS 地址主机不符被拒", { sumsUrl: `https://objects.githubusercontent.com/${CANON}/releases/download/${TAG}/SHA256SUMS.txt` });
  {
    const map = new Map([[apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, assetName: "other-bundle-9.9.9.tgz" }))) }]]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("tgz 资产名不符 → 422 asset-name-mismatch", answer.status === 422 && answer.body.error === "asset-name-mismatch", JSON.stringify(answer));
  }
  {
    const map = new Map([[apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, assetName: null }))) }]]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("无 tgz 资产 → 422 no-tgz-asset", answer.status === 422 && answer.body.error === "no-tgz-asset", JSON.stringify(answer));
  }
  {
    const map = new Map([[apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, sumsPresent: false }))) }]]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("无 SHA256SUMS 资产 → 422 sums-missing", answer.status === 422 && answer.body.error === "sums-missing", JSON.stringify(answer));
  }
  {
    // owner/repo 双段大小写变体仍然合法（这正是补丁的唯一放宽点）。
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, assetUrl: `https://github.com/kliog/DSH-STICKY-NOTES/releases/download/${TAG}/${archiveName}`, sumsUrl: `https://github.com/kliog/DSH-STICKY-NOTES/releases/download/${TAG}/SHA256SUMS.txt` }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: sumsText }],
      [composedDownload(TAG, archiveName), { body: archive }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("owner/repo 两段仅大小写不同 → 合法（200），且下载仍是合成小写地址",
      answer.status === 200 && h.hrefLog.includes(composedDownload(TAG, archiveName)), JSON.stringify(answer).slice(0, 200));
  }

  // ── 5. 校验和链：sums / 实际字节 / 上游 digest 三方核对 ──
  {
    const tampered = Buffer.concat([archive.subarray(0, archive.length - 8), Buffer.from("tampered")]);
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: sumsText }],
      [composedDownload(TAG, archiveName), { body: tampered }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("归档字节与 SHA256SUMS 不符 → 422 digest-mismatch", answer.status === 422 && answer.body.error === "digest-mismatch", JSON.stringify(answer));
  }
  {
    const wrongSums = "0".repeat(64) + "  " + archiveName + "\n";
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText: wrongSums }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: wrongSums }],
      [composedDownload(TAG, archiveName), { body: archive }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("SHA256SUMS 记录被篡改 → 422 digest-mismatch", answer.status === 422 && answer.body.error === "digest-mismatch", JSON.stringify(answer));
  }
  {
    const other = sha256Hex(makeSyntheticTarGz({ name: pkg.name, version: "9.9.8" }));
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText, digest: "sha256:" + other }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: sumsText }],
      [composedDownload(TAG, archiveName), { body: archive }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("上游 asset.digest 与实际字节不符 → 422 digest-mismatch", answer.status === 422 && answer.body.error === "digest-mismatch", JSON.stringify(answer));
  }
  {
    const otherEntry = archiveDigest + "  other-bundle-9.9.9.tgz\n";
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: archive, sumsText: otherEntry }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: otherEntry }],
      [composedDownload(TAG, archiveName), { body: archive }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("SHA256SUMS 无本资产条目 → 422 sums-entry-missing", answer.status === 422 && answer.body.error === "sums-entry-missing", JSON.stringify(answer));
  }
  {
    // 归档身份：tag 说 v9.9.9，包内 package.json 却是别的版本 → 拒。
    const lyingArchive = makeSyntheticTarGz({ name: pkg.name, version: "1.0.0" });
    const lyingDigest = sha256Hex(lyingArchive);
    const lyingSums = lyingDigest + "  " + archiveName + "\n";
    const map = new Map([
      [apiHref("/tags/" + TAG), { body: Buffer.from(JSON.stringify(releasePayload({ tag: TAG, version: "9.9.9", archiveBytes: lyingArchive, sumsText: lyingSums, digest: "sha256:" + lyingDigest }))) }],
      [composedDownload(TAG, "SHA256SUMS.txt"), { body: lyingSums }],
      [composedDownload(TAG, archiveName), { body: lyingArchive }],
    ]);
    const h = makeHarness(map);
    const answer = await h.invoke("remote-update/release-preview", { body: { repo: REPO, tag: TAG } });
    ok("包内版本与 tag 不符 → 422 version-mismatch", answer.status === 422 && answer.body.error === "version-mismatch", JSON.stringify(answer));
  }
}

try {
  await main();
} finally {
  cleanupTempDirs();
}
console.log(failed ? "UPDATER REMOTE RELEASE FAIL: " + failed : "UPDATER REMOTE RELEASE PASS");
process.exit(failed ? 1 : 0);
