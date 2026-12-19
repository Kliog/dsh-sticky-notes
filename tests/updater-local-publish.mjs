// 本地发布链路的离线校验（**独立临时合成 fixture**，不再依赖任何真实发布根）：
//   · fixture：临时目录里的 v<版本>/tarball + SHA256SUMS.txt，tarball 为合成最小 npm 归档；
//   · 旧版合成运行身份（manifest 版本派生的上一版）：看到当前 manifest 版本、latest=它、预览合法；
//   · 当前版同版身份：列表里有它，但 latest=null、预览 422 not-newer；
//   · 允许根外拒绝；校验和异常拒绝（异常只发生在临时夹具）；
//   · 本轮只打只读 local-update 路由；远端/DNS stub 零调用。
// 全程离线、无网络、无安装、不写 profile/DSH_HOME 真实数据。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync, statSync, rmSync } from "node:fs";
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

// 只登记本测试自己创建的沙箱；正式目录绝不进入清理清单。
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
const archivePrefix = pkg.name.startsWith("@") ? pkg.name.slice(1).replace("/", "-") : pkg.name;
// 旧版合成身份：从 manifest 版本派生「上一版」（预发布段剥掉后 patch−1），不写死任何版本字面量。
const oldVersion = (() => {
  const parts = pkg.version.split("-")[0].split(".");
  const last = Number(parts[parts.length - 1]);
  if (parts.length !== 3 || !Number.isInteger(last) || last <= 0) return null;
  parts[parts.length - 1] = String(last - 1);
  return parts.join(".");
})();

// ── 独立临时 fixture：合成发布根（真实目录布局，内容纯合成）────────────────
const localRoot = makeTempDir("sn-local-publish-root-");
const tarball = join(localRoot, "v" + pkg.version, archivePrefix + "-" + pkg.version + ".tgz");
const sumsPath = join(localRoot, "v" + pkg.version, "SHA256SUMS.txt");
mkdirSync(join(localRoot, "v" + pkg.version), { recursive: true });
const tarballBytes = makeSyntheticTarGz({ name: pkg.name, version: pkg.version });
writeFileSync(tarball, tarballBytes);
writeFileSync(sumsPath, createHash("sha256").update(tarballBytes).digest("hex") + "  " + archivePrefix + "-" + pkg.version + ".tgz\n");
const productionRaw = {
  schemaVersion: 1,
  packageName: pkg.name,
  local: { enabled: true, allowedRoots: [localRoot], includeWorkspaceArtifacts: false },
  remote: { enabled: false, allowedRepositories: [], allowedDownloadHosts: [], pins: {} },
  sources: [localRoot],
  check: { onOpen: false },
  limits: { archiveBytes: 16777216, timeoutMs: 15000 },
  display: { showSourceManager: false },
};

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
function fakeReq(method, body, { url } = {}) {
  return {
    method,
    ...(url === undefined ? {} : { url }),
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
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
function findRoute(routes, suffix) {
  const hit = routes.find((route) => routeSuffix(route) === suffix);
  if (!hit) throw new Error("missing route " + suffix + " in " + routes.map(routeSuffix).join(","));
  return hit;
}
const invokedSuffixes = new Set();
async function invoke(routes, suffix, { method = "POST", body, url, peer = OWNER } = {}) {
  invokedSuffixes.add(suffix);
  const route = findRoute(routes, suffix);
  const res = fakeRes();
  await route.handler(fakeReq(method, body, { url }), res, peer);
  return { status: res.statusCode, body: res.json() };
}

let transportCalls = 0;
let dnsCalls = 0;
function hooks(home) {
  return {
    env: { DSH_HOME: home },
    transport() { transportCalls += 1; throw new Error("stub transport: no real network"); },
    resolveRecords() { dnsCalls += 1; throw new Error("stub dns: no real network"); },
    now: () => 1700000000000,
  };
}
function hostFor(raw, version, home) {
  return createUpdaterHost(normalizeUpdaterConfig(raw, { name: pkg.name, version }), hooks(home));
}

async function main() {
  const HOME = makeTempDir("sn-local-publish-home-");
  process.env.HOME = HOME;

  // ── fixture 本身：真实目录、tarball 与校验和一致（全部合成内容）─────────
  {
    const stat = lstatSync(localRoot);
    ok("合成发布根是真实目录而非 symlink", stat.isDirectory() && !stat.isSymbolicLink() && statSync(localRoot).isDirectory());
    ok("合成发布根位于测试临时目录（不依赖也不触碰真实发布根）", localRoot.startsWith(tmpdir()), localRoot);
    const tarStat = lstatSync(tarball);
    ok("合成发布包是真实文件而非 symlink", tarStat.isFile() && !tarStat.isSymbolicLink());
    const digest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
    const sums = readFileSync(sumsPath, "utf8");
    const expected = new RegExp("^" + digest + "  " + archivePrefix + "-" + pkg.version + "\\.tgz$", "m");
    ok("SHA256SUMS.txt 记录的就是这个 tarball", expected.test(sums), sums);
  }

  ok("manifest 版本可派生旧版合成身份（上一版）", typeof oldVersion === "string", String(oldVersion));
  const homeOld = makeTempDir("sn-local-publish-old-");
  const homeCur = makeTempDir("sn-local-publish-cur-");
  const hostOld = hostFor(productionRaw, oldVersion, homeOld);
  const hostCur = hostFor(productionRaw, pkg.version, homeCur);
  const { ctx: ctxOld, routes: routesOld } = fakeCtx();
  const { ctx: ctxCur, routes: routesCur } = fakeCtx();
  hostOld.register(ctxOld);
  hostCur.register(ctxCur);

  // ── 1. 旧版合成身份（manifest 上一版）：列表 + 预览 ─────────────────
  {
    const listing = await invoke(routesOld, "local-update/versions", {
      method: "GET",
      url: "?dir=" + encodeURIComponent(localRoot),
    });
    ok(`旧版视角（${oldVersion}）：本地版本列表 200`, listing.status === 200, JSON.stringify(listing).slice(0, 500));
    ok("旧版视角：列表来自合成发布根", listing.body.currentVersion === oldVersion && listing.body.source.path === localRoot, JSON.stringify(listing.body));
    const row = (listing.body.versions || []).find((entry) => entry.version === pkg.version);
    ok(`旧版视角：看到 ${pkg.version} 本地包`, Boolean(row) && row.name === pkg.name && row.spec === "file:" + tarball, JSON.stringify(listing.body.versions));
    ok(`旧版视角：latest 就是 ${pkg.version}`, listing.body.latest && listing.body.latest.version === pkg.version, JSON.stringify(listing.body.latest));
    const preview = await invoke(routesOld, "local-update/preview", { body: { path: tarball } });
    ok(`旧版视角：${pkg.version} 预览合法（200 + file spec）`, preview.status === 200
      && preview.body.name === pkg.name && preview.body.version === pkg.version
      && preview.body.spec === "file:" + tarball, JSON.stringify(preview));
  }

  // ── 2. 当前版同版身份：列表有它，但 latest=null、预览 not-newer ───────
  {
    const listing = await invoke(routesCur, "local-update/versions", {
      method: "GET",
      url: "?dir=" + encodeURIComponent(localRoot),
    });
    ok(`当前版视角（${pkg.version}）：本地版本列表 200`, listing.status === 200, JSON.stringify(listing).slice(0, 500));
    ok(`当前版视角：列表包含 ${pkg.version} 但 latest=null（同版不是更新）`,
      listing.body.currentVersion === pkg.version
      && (listing.body.versions || []).some((entry) => entry.version === pkg.version)
      && listing.body.latest === null, JSON.stringify(listing.body));
    const preview = await invoke(routesCur, "local-update/preview", { body: { path: tarball } });
    ok("当前版视角：同版预览 422 not-newer", preview.status === 422 && preview.body.error === "not-newer", JSON.stringify(preview));
  }

  // ── 3. 根外拒绝（只造临时夹具）───────────────────────────────────────
  {
    const outsideDir = makeTempDir("sn-local-publish-outside-");
    const outsideVersionDir = join(outsideDir, "v" + pkg.version);
    mkdirSync(outsideVersionDir);
    const outsideTarball = join(outsideVersionDir, archivePrefix + "-" + pkg.version + ".tgz");
    writeFileSync(outsideTarball, tarballBytes);
    writeFileSync(join(outsideVersionDir, "SHA256SUMS.txt"), readFileSync(sumsPath));
    const preview = await invoke(routesOld, "local-update/preview", { body: { path: outsideTarball } });
    ok("允许根外的同布局包被拒（403 path-not-allowed）", preview.status === 403 && preview.body.error === "path-not-allowed", JSON.stringify(preview));
  }

  // ── 4. 校验和异常拒绝（异常只发生在临时夹具）─────────────────────────
  {
    const anomalyRoot = makeTempDir("sn-local-publish-anomaly-");
    const anomalyHome = makeTempDir("sn-local-publish-anomaly-home-");
    const anomalyVersionDir = join(anomalyRoot, "v" + pkg.version);
    mkdirSync(anomalyVersionDir);
    const anomalyTarball = join(anomalyVersionDir, archivePrefix + "-" + pkg.version + ".tgz");
    writeFileSync(anomalyTarball, tarballBytes);
    writeFileSync(join(anomalyVersionDir, "SHA256SUMS.txt"), "0".repeat(64) + "  " + archivePrefix + "-" + pkg.version + ".tgz\n");
    const anomalyRaw = JSON.parse(JSON.stringify(productionRaw));
    anomalyRaw.local.allowedRoots = [anomalyRoot];
    anomalyRaw.sources = [anomalyRoot];
    const anomalyHost = hostFor(anomalyRaw, oldVersion, anomalyHome);
    const { ctx, routes } = fakeCtx();
    anomalyHost.register(ctx);
    const preview = await invoke(routes, "local-update/preview", { body: { path: anomalyTarball } });
    ok("校验和异常被拒（422 digest-mismatch）", preview.status === 422 && preview.body.error === "digest-mismatch", JSON.stringify(preview));
  }

  // ── 5. 安全侧账：只读路由、零远端/DNS ───────────────────────────────
  ok("本轮只调用只读 local-update versions/preview 路由",
    invokedSuffixes.size === 2 && invokedSuffixes.has("local-update/versions") && invokedSuffixes.has("local-update/preview"),
    [...invokedSuffixes].sort().join(","));
  const registeredSuffixes = [...new Set([...routesOld, ...routesCur].map(routeSuffix))];
  ok("官方路由表没有 install/卸载类入口",
    registeredSuffixes.length === 9 && registeredSuffixes.every((suffix) => !/install|uninstall|remove/i.test(suffix)),
    registeredSuffixes.sort().join(","));
  ok("整轮本地发布根校验远端/DNS stub 零调用（零网络）", transportCalls === 0 && dnsCalls === 0, transportCalls + "/" + dnsCalls);
}

try {
  await main();
} finally {
  cleanupTempDirs();
}
console.log(failed ? "UPDATER LOCAL PUBLISH FAIL: " + failed : "UPDATER LOCAL PUBLISH PASS");
process.exit(failed ? 1 : 0);
