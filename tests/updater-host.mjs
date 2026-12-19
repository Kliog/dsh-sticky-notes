// 内嵌更新模块 Host 侧：生产接线、空 allowlist 零写零网、合成非默认配置的合法/不合法路径。
// 全部离线：不启动宿主、不装插件、不联网、不碰真实 profile；只读写临时沙箱。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { normalizeUpdaterConfig } from "../src/updater/config.mjs";
import { createUpdaterHost } from "../src/updater/host.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

// 只登记本测试自己创建的沙箱；真实目录/外部传入路径绝不进入清理清单。
const tempDirs = [];
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function cleanupTempDirs() {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
}

function fakeCtx() {
  const routes = [];
  const logs = [];
  return {
    routes,
    logs,
    ctx: {
      effect(fn) { return fn(); },
      webServer: { register(spec) { routes.push(spec); return () => {}; } },
      logger: { warn(message) { logs.push(String(message)); } },
    },
  };
}
function fakeReq(method, body, headers = {}) {
  return {
    method,
    headers: { "content-type": "application/json", ...headers },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    },
  };
}
function fakeRes() {
  const headers = {};
  return {
    statusCode: 0,
    payload: "",
    setHeader(key, value) { headers[key.toLowerCase()] = value; },
    end(chunk = "") { this.payload = String(chunk); },
    json() { return this.payload === "" ? null : JSON.parse(this.payload); },
    headers,
  };
}
const OWNER = { principal: { kind: "owner" } };
const routeSuffix = (route) => route.path.replace(/^\/api\/ns-[0-9a-f]+\//, "");
const findRoute = (routes, suffix) => {
  const hit = routes.find((route) => routeSuffix(route) === suffix);
  if (!hit) throw new Error("missing route " + suffix + " in " + routes.map(routeSuffix).join(","));
  return hit;
};
async function invoke(routes, suffix, { method = "POST", body, peer = OWNER } = {}) {
  const route = findRoute(routes, suffix);
  const res = fakeRes();
  await route.handler(fakeReq(method, body), res, peer);
  return { status: res.statusCode, body: res.json() };
}

async function main() {
  const HOME = makeTempDir("sn-updater-host-");
  process.env.HOME = HOME;
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const identity = { name: pkg.name, version: pkg.version };
  const PRODUCTION = normalizeUpdaterConfig(JSON.parse(readFileSync(join(ROOT, "update.config.json"), "utf8")), identity);

  // ── 1. 生产配置：本地发布根 → 官方 9 路由；空来源负例仍不注册 ────────────
  const mod = await import(pathToFileURL(join(ROOT, "lib/index.js")).href);
  const production = mod.readUpdaterDeploymentConfig();
  ok("生产读取器读到的就是 update.config.json 归一化结果", JSON.stringify(production) === JSON.stringify(PRODUCTION));
  {
    const { ctx, routes } = fakeCtx();
    ok("生产配置调用官方 register（返回 true）", mod.registerUpdaterHost(ctx, production) === true && routes.length === 9);
  }
  {
    const { ctx, routes } = fakeCtx();
    mod.applyUpdater(ctx);
    ok("applyUpdater 用本包配置注册 9 条官方路由", routes.length === 9, String(routes.length));
  }
  {
    const closed = normalizeUpdaterConfig({
      schemaVersion: 1,
      packageName: pkg.name,
      local: { enabled: false, allowedRoots: [], includeWorkspaceArtifacts: false },
      remote: { enabled: false, allowedRepositories: [], allowedDownloadHosts: [], pins: {} },
      sources: [],
      check: { onOpen: false },
      display: { showSourceManager: false },
    }, identity);
    const { ctx, routes } = fakeCtx();
    ok("空来源负例仍不注册（registerUpdaterHost=false）", mod.registerUpdaterHost(ctx, closed) === false && routes.length === 0);
  }
  ok("生产模块未把更新路由写死进便利贴主体（apiBase 由配置派生）",
    !readFileSync(join(ROOT, "lib/index.js"), "utf8").includes("local-update/preview"));

  // ── 2. 合成非默认配置：注册官方 9 条 exact+auth:required 路由，不发任何请求 ──
  const synthRoot = makeTempDir("sn-updater-root-");
  const synthetic = normalizeUpdaterConfig({
    schemaVersion: 1,
    packageName: pkg.name,
    local: { enabled: true, allowedRoots: [synthRoot], includeWorkspaceArtifacts: false },
    remote: {
      enabled: true,
      allowedRepositories: ["example/repo"],
      allowedDownloadHosts: ["github.com"],
      pins: {},
    },
    sources: [synthRoot, "https://github.com/example/repo"],
    check: { onOpen: false },
    limits: { archiveBytes: 2 * 1024 * 1024, timeoutMs: 30000 },
    display: { showSourceManager: false },
  }, identity);
  ok("合成配置为非默认值（来源、allowlist、限额）",
    synthetic.sources.length === 2 && synthetic.local.enabled === true
    && synthetic.local.allowedRoots[0] === synthRoot && synthetic.remote.allowedRepositories[0] === "example/repo"
    && synthetic.remote.allowedDownloadHosts[0] === "github.com"
    && synthetic.limits.archiveBytes === 2 * 1024 * 1024 && synthetic.limits.timeoutMs === 30000);
  {
    const { ctx, routes } = fakeCtx();
    ok("有来源时调用官方 register（返回 true）", mod.registerUpdaterHost(ctx, synthetic) === true);
    const suffixes = routes.map(routeSuffix).sort();
    const expectedRoutes = [
      "local-update/preview",
      "local-update/latest",
      "local-update/metadata",
      "local-update/versions",
      "local-update/sources",
      "remote-update/preview",
      "remote-update/status",
      "remote-update/releases",
      "remote-update/release-preview",
    ].sort();
    ok("注册恰好 9 条官方路由（路径由 apiBase 派生）", routes.length === 9 && JSON.stringify(suffixes) === JSON.stringify(expectedRoutes), JSON.stringify(suffixes));
    ok("全部 exact + auth:required，且每条都挂 handler", routes.every((route) => route.kind === "exact" && route.auth === "required" && typeof route.handler === "function"));
    ok("全部路径位于本包 namespace 的 /api/ 下", routes.every((route) => route.path.startsWith("/api/" + synthetic.namespace + "/")));
  }

  // ── 3. 空 allowlist：已注册的官方路由也零写、零网络 ─────────────────────
  {
    const DSH_HOME = makeTempDir("sn-updater-home-");
    let transportCalls = 0;
    const closed = normalizeUpdaterConfig({
      schemaVersion: 1,
      packageName: pkg.name,
      local: { enabled: false, allowedRoots: [], includeWorkspaceArtifacts: false },
      remote: { enabled: false, allowedRepositories: [], allowedDownloadHosts: [], pins: {} },
      sources: [],
      check: { onOpen: false },
      display: { showSourceManager: false },
    }, identity);
    const host = createUpdaterHost(closed, {
      env: { DSH_HOME },
      transport() { transportCalls += 1; throw new Error("network must not be touched"); },
      resolveRecords() { transportCalls += 1; throw new Error("dns must not be touched"); },
      now: () => 1700000000000,
    });
    const { ctx, routes } = fakeCtx();
    host.register(ctx);
    ok("空 allowlist 时官方路由仍可按配置注册（由本插件外层 source 门禁关闭）", routes.length === 9);
    const metadata = await invoke(routes, "local-update/metadata", { method: "GET" });
    ok("metadata 200 且允许目录为空", metadata.status === 200 && Array.isArray(metadata.body.allowedRoots) && metadata.body.allowedRoots.length === 0, JSON.stringify(metadata));
    const sources = await invoke(routes, "local-update/sources", { method: "GET" });
    ok("sources GET 200、默认空清单、无写入", sources.status === 200 && Array.isArray(sources.body.items) && sources.body.items.length === 0, JSON.stringify(sources));
    const remote = await invoke(routes, "remote-update/preview", { body: { url: "https://github.com/example/repo/releases/download/v9.9.9/x.tgz" } });
    ok("remote preview 在 remote.enabled=false 时 503 remote-disabled", remote.status === 503 && remote.body.error === "remote-disabled", JSON.stringify(remote));
    const localBad = await invoke(routes, "local-update/preview", { body: { path: "/etc/evil.tgz" } });
    ok("空 allowedRoots 拒绝对 /etc/evil.tgz 的本地预览", localBad.status === 403 && localBad.body.error === "path-not-allowed", JSON.stringify(localBad));
    ok("三次调用均未触发网络/DNS stub", transportCalls === 0);
    const written = [];
    const walk = (dir) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, entry.name); if (entry.isDirectory()) walk(p); else written.push(p); } };
    walk(DSH_HOME);
    ok("DSH_HOME 未被写入任何文件（空 allowlist 零写）", written.length === 0, JSON.stringify(written));
  }

  // ── 4. 合成非默认配置：合法/不合法本地路径（只验证路径授权与摘要链，不安装）──
  {
    const DSH_HOME = makeTempDir("sn-updater-home2-");
    const allowedRoot = makeTempDir("sn-updater-allowed-");
    const outsideDir = makeTempDir("sn-updater-outside-");
    const version = "9.9.9";
    const archivePrefix = "vagrant-dsh-sticky-notes";
    const archiveName = archivePrefix + "-" + version + ".tgz";
    const versionDir = join(allowedRoot, "v" + version);
    mkdirSync(versionDir);
    const bytes = Buffer.from("synthetic-not-a-real-archive");
    const archive = join(versionDir, archiveName);
    writeFileSync(archive, bytes);
    writeFileSync(join(versionDir, "SHA256SUMS.txt"), createHash("sha256").update(bytes).digest("hex") + "  " + archiveName + "\n");
    const outside = join(outsideDir, archiveName);
    writeFileSync(outside, bytes);
    let syntheticTransportCalls = 0;
    const host = createUpdaterHost(normalizeUpdaterConfig({
      schemaVersion: 1,
      packageName: pkg.name,
      local: { enabled: true, allowedRoots: [allowedRoot], includeWorkspaceArtifacts: false },
      remote: { enabled: true, allowedRepositories: ["example/repo"], allowedDownloadHosts: ["github.com"], pins: {} },
      sources: [allowedRoot],
      check: { onOpen: false },
      limits: { archiveBytes: 2 * 1024 * 1024, timeoutMs: 30000 },
      display: { showSourceManager: false },
    }, identity), {
      env: { DSH_HOME },
      transport() { syntheticTransportCalls += 1; throw new Error("stub transport: no real network"); },
      resolveRecords() { syntheticTransportCalls += 1; throw new Error("stub dns: no real network"); },
    });
    const { ctx, routes } = fakeCtx();
    host.register(ctx);
    const legal = await invoke(routes, "local-update/preview", { body: { path: archive } });
    ok("允许根内布局合法的归档通过路径授权（到归档解析才失败，不是 path-not-allowed）",
      legal.status !== 403 && legal.body && legal.body.error !== "path-not-allowed" && legal.body.error !== "dir-not-allowed", JSON.stringify(legal));
    const illegal = await invoke(routes, "local-update/preview", { body: { path: outside } });
    ok("允许根外的同布局归档被拒（403 path-not-allowed）", illegal.status === 403 && illegal.body.error === "path-not-allowed", JSON.stringify(illegal));
    const repoBad = await invoke(routes, "remote-update/releases", { body: { repo: "other/repo" } });
    ok("非 allowlist 仓库被拒（403 repo-not-allowed，无网络）", repoBad.status === 403 && repoBad.body.error === "repo-not-allowed", JSON.stringify(repoBad));
    const hostBad = await invoke(routes, "remote-update/release-preview", { body: { repo: "example/repo", tag: "v9.9.9" } });
    ok("allowlist 仓库的合法 tag 请求进入校验（不是 repo-not-allowed）", hostBad.status !== 403 || hostBad.body.error !== "repo-not-allowed", JSON.stringify(hostBad));
    ok("合法远程请求只打到离线 transport stub，未走真实网络", syntheticTransportCalls >= 1, String(syntheticTransportCalls));
  }

  // ── 5. Guarded Cordis 回归：未声明 inject 时 webServer 直读抛错 → ctx.inject 回退 ──
  // 受守卫的 Cordis 运行时：插件 apply.inject 未声明某服务时，该服务属性直读会抛错。
  // 直读 ctx.webServer 抛 cannot get property "webServer" without inject；旧行为里这个异常
  // 从 registerUpdaterHost 直接上抛、被 applyUpdater 的 catch 吃掉并标记 updater disabled，
  // 0 条路由 → 客户端 9 条更新路由全部 404。修复后：直读 try/catch，落回官方
  // ctx.inject(["webServer"], cb) 声明回退，回调拿到已声明注入的 scope 再注册 9 条路由。
  {
    function guardedHostCtx({ webServerAvailable = true } = {}) {
      const routes = [];
      const logs = [];
      const injectedDeps = [];
      const guardError = () => new Error('cannot get property "webServer" without inject');
      // 官方 ctx.inject 语义（cordis registry.inject = plugin({ inject, apply })）：
      // 声明依赖后回调收到的 scope 上该服务可读；服务未就绪则回调暂不执行、不抛错。
      const injectedScope = {
        effect(fn) { return fn(); },
        webServer: { register(spec) { routes.push(spec); return () => {}; } },
      };
      const raw = {
        effect(fn) { return fn(); },
        logger: { warn(message) { logs.push(String(message)); } },
        inject(deps, cb) {
          injectedDeps.push([...deps]);
          if (webServerAvailable) cb(injectedScope);
          return () => {};
        },
      };
      // 守卫桩：对齐 cordis reflect get 陷阱——未声明 inject 的服务属性直读抛错，其余属性放行。
      const ctx = new Proxy(raw, {
        get(target, prop, receiver) {
          if (prop === "webServer") throw guardError();
          return Reflect.get(target, prop, receiver);
        },
      });
      return { ctx, routes, logs, injectedDeps };
    }
    {
      const { ctx, routes, injectedDeps } = guardedHostCtx();
      let threw = null;
      try { void ctx.webServer; } catch (error) { threw = error; }
      ok("守卫桩忠实：未声明 inject 直读 webServer 抛受守卫运行时同文错误",
        threw !== null && threw.message === 'cannot get property "webServer" without inject', threw && threw.message);
      const registered = mod.registerUpdaterHost(ctx, production);
      ok("Guarded ctx：直读被守卫拒绝后仍返回 true（异常不上抛）", registered === true);
      ok("Guarded ctx：走官方 ctx.inject([\"webServer\"]) 声明回退", JSON.stringify(injectedDeps) === JSON.stringify([["webServer"]]), JSON.stringify(injectedDeps));
      ok("Guarded ctx：注入回调里官方 register 挂上 9 条路由", routes.length === 9, String(routes.length));
      ok("Guarded ctx：未走直读路径（直读分支只会在 fakeCtx 上成功）", injectedDeps.length === 1);
    }
    {
      const { ctx, routes, logs } = guardedHostCtx();
      mod.applyUpdater(ctx);
      ok("applyUpdater + Guarded ctx：9 条官方路由挂载、不再触发 updater disabled",
        routes.length === 9 && !logs.some((line) => line.includes("updater disabled")), JSON.stringify(logs));
    }
    {
      // webServer 尚未就绪：官方语义 = 已声明依赖、回调挂起；不抛错也不假装注册成功。
      const { ctx, routes, logs } = guardedHostCtx({ webServerAvailable: false });
      const registered = mod.registerUpdaterHost(ctx, production);
      ok("webServer 未就绪：声明成功（true）、回调挂起、0 路由、无告警",
        registered === true && routes.length === 0 && !logs.some((line) => line.includes("updater disabled")));
    }
    {
      // fakeCtx（旧测试桩）路径不变：直读成功 → 走 activate(ctx)，从不进入 inject 分支。
      const plain = fakeCtx();
      ok("fakeCtx 对照：直读 webServer 不抛错", (() => { try { void plain.ctx.webServer; return true; } catch { return false; } })());
      const registered = mod.registerUpdaterHost(plain.ctx, production);
      ok("fakeCtx：仍走直读路径注册 9 条路由（旧行为逐字不变）", registered === true && plain.routes.length === 9);
    }
  }
}

try {
  await main();
} finally {
  cleanupTempDirs();
}
console.log(failed ? "UPDATER HOST FAIL: " + failed : "UPDATER HOST PASS");
process.exit(failed ? 1 : 0);
