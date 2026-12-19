// 内嵌更新模块 Client 侧（离线）：
//   · 精确 Proxy 注入守卫模拟 Cordis：未声明 locale 时访问 ctx.locale 必须抛错；
//   · 空来源负例不 mount 官方客户端：无 overlay、无入口、无自动检查、无网络；
//   · 真实生产配置在修复 inject 后挂载成功：有 overlay、设置页有可打开的更新按钮、运行 locale 服务；
//   · 合成非默认配置（有来源）走官方 assemble+schema → 官方 mount；入口按钮只在用户点击时进入；
//   · 检查只打到离线 fetch stub，永不调用真实安装 API（pluginManager.installBundle 仅计数桩）。
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleUpdaterClient } from "../src/updater/embed-build.mjs";
import { normalizeUpdaterConfig } from "../src/updater/config.mjs";
import { wrapClient } from "../scripts/build.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const identity = { name: pkg.name, version: pkg.version };
const productionConfig = normalizeUpdaterConfig(JSON.parse(readFileSync(join(ROOT, "update.config.json"), "utf8")), identity);
const updaterSource = readFileSync(join(ROOT, "src/updater/client.ts"), "utf8");
const consumerSource = readFileSync(join(ROOT, "src/client/index.js"), "utf8");

let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

// ── 极简 React：浅渲染足够（useEffect 不执行；函数组件由测试显式调用）──
function makeReact() {
  return {
    Fragment: Symbol("Fragment"),
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) };
    },
    useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
    useEffect() {},
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useRef(value) { return { current: value }; },
  };
}

// 精确的 Cordis 注入守卫 + locale 服务桩：未把 locale 写进 inject 时，读 ctx.locale 抛受守卫运行时同文的消息。
function makeLocaleStub() {
  const calls = { register: 0, bind: 0, translate: 0 };
  return {
    calls,
    register() { calls.register += 1; },
    bind() {
      calls.bind += 1;
      return (key) => { calls.translate += 1; return key; };
    },
  };
}
function guardedCtx(baseCtx, declaredInject) {
  const allowed = Array.isArray(declaredInject) && declaredInject.includes("locale");
  return new Proxy(baseCtx, {
    get(target, prop, receiver) {
      if (prop === "locale" && !allowed) {
        throw new Error('cannot get property "locale" without inject');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function installBrowserGlobals() {
  const appended = [];
  const documentStub = {
    querySelector() { return null; },
    getElementById() { return null; },
    createElement(tag) { return { tag, dataset: {}, style: {}, setAttribute() {}, remove() {} }; },
    head: { appendChild(el) { appended.push(el); } },
    documentElement: { appendChild(el) { appended.push(el); } },
  };
  const windowStub = { __ModuleLoader__: { load(mod) { this.loaded = mod; } } };
  globalThis.window = windowStub;
  globalThis.document = documentStub;
  return { windowStub, documentStub, appended };
}

function loadBundle(source, react = makeReact()) {
  const { windowStub, documentStub, appended } = installBrowserGlobals();
  new Function("window", "document", source)(windowStub, documentStub);
  const captured = windowStub.__ModuleLoader__.loaded;
  if (!captured) throw new Error("bundle did not call window.__ModuleLoader__.load");
  const mod = captured.factory((name) => {
    if (name === "react") return react;
    throw new Error("unexpected require: " + name);
  });
  return { mod, react, appended };
}

function makeCtx() {
  const registrations = [];
  const effects = [];
  let installCalls = 0;
  const remote = {
    $mount: async () => async () => {},
    pluginManager: {
      installBundle: async () => { installCalls += 1; return { ok: true, value: {} }; },
    },
  };
  const rpc = {
    reportClient: async () => ({ ok: true, value: { build: "stub", matches: true } }),
    getConfig: async () => ({ ok: true, value: {} }),
    listTags: async () => ({ ok: true, value: { tags: [], unregistered: [] } }),
    saveConfig: async () => ({ ok: true, value: {} }),
  };
  const locale = makeLocaleStub();
  const ctx = {
    remote,
    slots: {
      inject(key, cb) { cb(); },
      register(opts, component) {
        registrations.push({ slot: opts.name, id: opts.id, key: opts.key || opts.id, opts, component });
        return () => {};
      },
    },
    locale,
    sidebarRightTabs: { register: () => () => {} },
    effect(fn, label) { const cleanup = fn(); effects.push({ label, cleanup }); return () => {}; },
    get(name) {
      if (name === "remote.stickyNotes") return rpc;
      if (name === "remote") return remote;
      if (name === "remote.pluginManager") return remote.pluginManager;
      return undefined;
    },
    inject(deps, cb) { cb({ get: (name) => ctx.get(name) }); return () => {}; },
  };
  return { ctx, registrations, effects, remote, rpc, locale, installCalls: () => installCalls };
}

function collectText(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const item of node) collectText(item, out); return out; }
  if (typeof node === "object" && Array.isArray(node.children)) {
    for (const child of node.children) collectText(child, out);
  }
  return out;
}
function collectElements(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const item of node) collectElements(item, predicate, out); return out; }
  if (predicate(node)) out.push(node);
  if (Array.isArray(node.children)) for (const child of node.children) collectElements(child, predicate, out);
  return out;
}
function settingsView(registrations) {
  const reg = registrations.find((item) => item.slot === "settings.section");
  if (!reg) throw new Error("settings.section was not registered");
  const element = reg.component();
  const props = element && element.props ? element.props : {};
  const tree = element && typeof element.type === "function" ? element.type(props) : element;
  return { reg, props, tree, texts: collectText(tree).join(" ") };
}

// ── 交互式迷你 React：真实展开函数组件，hooks 状态跨轮保留（用于 overlay/设置页渲染回归）──
function makeInteractiveReact() {
  const hooks = [];
  let cursor = 0;
  const changed = (prev, deps) => !prev || !deps || !prev.deps || deps.some((dep, index) => dep !== prev.deps[index]);
  const React = {
    Fragment: Symbol("Fragment"),
    createElement(type, props, ...children) {
      const element = { type, props: props || {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) };
      if (typeof type === "function") return type(element.props);
      return element;
    },
    useState(initial) {
      const index = cursor++;
      if (hooks.length <= index) hooks[index] = { value: typeof initial === "function" ? initial() : initial };
      const slot = hooks[index];
      return [slot.value, (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (changed(hooks[index], deps)) hooks[index] = { deps, fn };
    },
    useCallback(fn, deps) {
      const index = cursor++;
      if (changed(hooks[index], deps)) hooks[index] = { deps, value: fn };
      return hooks[index].value;
    },
    useMemo(fn, deps) {
      const index = cursor++;
      if (changed(hooks[index], deps)) hooks[index] = { deps, value: fn() };
      return hooks[index].value;
    },
    useRef(value) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { current: value };
      return hooks[index];
    },
  };
  return {
    React,
    hooks,
    reset() { hooks.length = 0; cursor = 0; },
    render(Component, props) { cursor = 0; return Component(props); },
    runEffects() {
      for (const slot of hooks) {
        if (slot && typeof slot.fn === "function") {
          const fn = slot.fn;
          slot.fn = null;
          try { fn(); } catch (error) { /* DOM-less 交互测试里个别 effect 自行防御 */ }
        }
      }
    },
  };
}
function deepText(node, out = []) {
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const child of node) deepText(child, out); return out; }
  for (const child of node.children || []) deepText(child, out);
  return out;
}
function findDeep(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const child of node) { const hit = findDeep(child, predicate); if (hit) return hit; } return null; }
  if (predicate(node)) return node;
  for (const child of node.children || []) { const hit = findDeep(child, predicate); if (hit) return hit; }
  return null;
}
function hasClass(node, cls) {
  return String((node.props && node.props.className) || "").split(/\s+/).includes(cls);
}
function clickButtonText(tree, label) {
  const hit = findDeep(tree, (node) => node.type === "button" && typeof node.props.onClick === "function" && deepText(node).join("").trim() === label);
  if (!hit) return false;
  hit.props.onClick({ stopPropagation() {}, preventDefault() {} });
  return true;
}
function findInputById(tree, id) {
  return findDeep(tree, (node) => node.props && node.props.id === id);
}
async function driveInteractive(runtime, Component, props, steps = [], rounds = 8) {
  const misses = [];
  let tree = null;
  runtime.reset();
  for (let round = 0; round < rounds; round++) {
    tree = runtime.render(Component, props);
    runtime.runEffects();
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (const step of steps) {
      if (step.at === round) {
        const result = step.run(tree, misses);
        if (result && typeof result.then === "function") await result;
      }
    }
  }
  return { tree, misses };
}

const PROD_BUNDLE = readFileSync(join(ROOT, "lib/client.js"), "utf8");

// ── 1. 空来源负例（sources=[]）：不 mount、不注册 overlay、不显示入口、不联网 ──
const emptyConfig = normalizeUpdaterConfig({
  schemaVersion: 1,
  packageName: pkg.name,
  local: { enabled: false, allowedRoots: [], includeWorkspaceArtifacts: false },
  remote: { enabled: false, allowedRepositories: [], allowedDownloadHosts: [], pins: {} },
  sources: [],
  check: { onOpen: false },
  limits: { archiveBytes: 16 * 1024 * 1024, timeoutMs: 15000 },
  display: { showSourceManager: false },
}, identity);
ok("空来源负例配置仍归一化成功", emptyConfig.sources.length === 0 && emptyConfig.local.enabled === false);
const emptyBundle = wrapClient(stripTypeScriptTypes(assembleUpdaterClient({ updaterSource, consumerSource, config: emptyConfig }), { mode: "strip" }).trimEnd());
{
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("network must not be touched"); };
  const { mod } = loadBundle(emptyBundle);
  ok("消费方 inject 声明 locale（空来源负例包）", Array.isArray(mod.inject) && mod.inject.includes("locale"));
  const { ctx: baseCtx, registrations, installCalls } = makeCtx();
  const ctx = guardedCtx(baseCtx, mod.inject);
  await mod.apply(ctx);
  const settings = settingsView(registrations);
  ok("空来源时不注册官方 shell.overlay", registrations.every((item) => item.slot !== "shell.overlay"), JSON.stringify(registrations.map((item) => item.slot)));
  ok("空来源时设置页收到未配置状态与版本", !settings.props.updater && settings.props.updaterConfigured === false && settings.props.updaterVersion === pkg.version);
  ok("空来源时主界面短文案只有「未配置更新来源」与版本", settings.texts.includes("未配置更新来源") && settings.texts.includes("v" + pkg.version));
  const buttons = collectElements(settings.tree, (node) => node.type === "button");
  ok("空来源时没有任何更新入口按钮", !buttons.some((button) => collectText(button).join("").includes("更新")), JSON.stringify(buttons.map((b) => collectText(b).join(""))));
  ok("空来源时挂载/渲染全程零网络、零安装调用", fetchCalls === 0 && installCalls() === 0);
  globalThis.fetch = previousFetch;
}

// ── 2. 真实生产配置（GitHub Releases 来源）：官方 mount、稳定入口、打开不检查、不安装 ──
{
  let fetchCalls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    fetchCalls.push({ url: href, init });
    if (href.includes("/local-update/sources")) {
      // 来源清单是显式检查的第一跳：离线应答官方「已存在」信封，直接放行来源逐条检查
      // （exists:false 会触发客户端迁移建档通道，被本 stub 拒后 check 被闸，是另一条路径）。
      return { ok: true, status: 200, text: async () => JSON.stringify({ package: pkg.name, exists: true, revision: "0".repeat(64), items: ["kliog/dsh-sticky-notes"] }) };
    }
    throw new Error("stub fetch: no real network");
  };
  const { mod } = loadBundle(PROD_BUNDLE);
  ok("生产包消费方 inject 声明 locale", Array.isArray(mod.inject) && mod.inject.includes("locale"));
  const { ctx: baseCtx, registrations, installCalls, locale } = makeCtx();
  const ctx = guardedCtx(baseCtx, mod.inject);
  await mod.apply(ctx);
  const settings = settingsView(registrations);
  const overlay = registrations.find((item) => item.slot === "shell.overlay");
  const overlayController = overlay && typeof overlay.opts.inject === "function" ? overlay.opts.inject().localUpdate : null;
  ok("生产配置（GitHub 来源）注册官方 shell.overlay（id 由 config.overlayId 派生）",
    Boolean(overlay) && overlay.id === productionConfig.overlayId, JSON.stringify(registrations.map((item) => [item.slot, item.id])));
  ok("生产配置设置页拿到官方 public 面（open/check/getSnapshot/subscribe/dispose）",
    Boolean(settings.props.updater) && ["open", "check", "getSnapshot", "subscribe", "dispose"].every((key) => typeof settings.props.updater[key] === "function"));
  ok("修复后挂载实际经过 locale 注入（register/bind 被调用）", locale.calls.register > 0 && locale.calls.bind > 0, JSON.stringify(locale.calls));
  ok("生产配置设置页显示「更新」与官方入口按钮，不再是未配置文案",
    settings.texts.includes("更新") && collectElements(settings.tree, (node) => node.type === "button").some((button) => collectText(button).join("").includes("更新…"))
    && !settings.texts.includes("未配置更新来源"));
  const updaterHelp = collectElements(settings.tree, (node) => node.props && node.props.label === "更新说明").pop();
  const updaterHelpText = updaterHelp && typeof updaterHelp.props.text === "string" ? updaterHelp.props.text : "";
  ok("设置入口带简短使用说明（HelpTip）", Boolean(updaterHelp)
    && updaterHelpText.includes("从 GitHub Releases 手动检查更新")
    && updaterHelpText.includes("检查和预览不会安装")
    && updaterHelpText.includes("安装需确认")
    && updaterHelpText.includes("同版本不提示更新"), updaterHelpText);
  ok("mount 后不自动检查（零网络）", fetchCalls.length === 0, JSON.stringify(fetchCalls.map((c) => c.url)));
  const beforeOpen = fetchCalls.length;
  settings.props.updater.open();
  await new Promise((resolve) => setTimeout(resolve, 0));
  ok("打开只进入官方弹窗层，check.onOpen=false 时不发请求",
    fetchCalls.length === beforeOpen && Boolean(overlayController) && overlayController.getState().open === true);
  ok("打开不调用安装 API", installCalls() === 0);
  await settings.props.updater.check();
  ok("显式检查只访问离线 fetch stub 的本包端点（来源清单 + 远端 Releases）",
    fetchCalls.length >= 1 && fetchCalls.every((c) => c.url.startsWith(productionConfig.apiBase + "/"))
    && fetchCalls.some((c) => c.url.includes("/local-update/sources"))
    && fetchCalls.some((c) => c.url.includes("/remote-update/releases")), JSON.stringify(fetchCalls.map((c) => c.url)));
  {
    const releaseCalls = fetchCalls.filter((c) => c.url.includes("/remote-update/releases"));
    const bodies = releaseCalls.map((c) => {
      const raw = c.init?.body;
      return typeof raw === "string" ? JSON.parse(raw) : (raw && typeof raw === "object" ? raw : {});
    });
    ok("远端列表请求只打配置白名单内的仓库",
      releaseCalls.length >= 1 && bodies.every((body) => body.repo === "kliog/dsh-sticky-notes"), JSON.stringify(bodies));
  }
  ok("显式检查也不调用真实安装 API", installCalls() === 0);
  settings.props.updater.dispose();
  globalThis.fetch = previousFetch;
}

// ── 2b. 未声明 locale 负例：精确复现 Cordis 注入错误，官方 mount 失败且不崩溃 ──
{
  const negativeSource = consumerSource.replace(/const inject = \[([^\]]*)\];/, (line, body) => {
    const items = body.split(",").map((item) => item.trim()).filter(Boolean).filter((item) => item !== '"locale"');
    return "const inject = [" + items.join(", ") + "];";
  });
  ok("负例源码确实移除了 locale 声明", !/const inject = \[[^\]]*"locale"/.test(negativeSource));
  const negativeBundle = wrapClient(stripTypeScriptTypes(
    assembleUpdaterClient({ updaterSource, consumerSource: negativeSource, config: productionConfig }),
    { mode: "strip" },
  ).trimEnd());
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("network must not be touched"); };
  const { mod } = loadBundle(negativeBundle);
  ok("负例 bundle 的 inject 不含 locale", Array.isArray(mod.inject) && !mod.inject.includes("locale"), JSON.stringify(mod.inject));
  const { ctx: baseCtx, registrations, installCalls } = makeCtx();
  const ctx = guardedCtx(baseCtx, mod.inject);
  let guardError = null;
  try { void ctx.locale; } catch (error) { guardError = String((error && error.message) || error); }
  ok("Proxy 注入守卫精确复现 Cordis 错误消息", guardError === 'cannot get property "locale" without inject', String(guardError));
  await mod.apply(ctx);
  const settings = settingsView(registrations);
  ok("未声明 locale 时官方 mount 失败但不崩溃：无 overlay、设置页显示更新不可用",
    registrations.every((item) => item.slot !== "shell.overlay")
    && !settings.props.updater && settings.props.updaterConfigured === true && settings.texts.includes("更新不可用"),
    JSON.stringify(registrations.map((item) => item.slot)) + " / " + settings.texts.slice(0, 200));
  ok("未声明 locale 负例零网络、零安装调用", fetchCalls === 0 && installCalls() === 0);
  globalThis.fetch = previousFetch;
}

// ── 3. 合成非默认配置：官方装配 → 官方 mount → 设置页出现入口 ─────────────
const synthetic = normalizeUpdaterConfig({
  schemaVersion: 1,
  packageName: pkg.name,
  local: { enabled: true, allowedRoots: ["/tmp/synthetic-allowed-root"], includeWorkspaceArtifacts: false },
  remote: { enabled: true, allowedRepositories: ["example/repo"], allowedDownloadHosts: ["github.com"], pins: {} },
  sources: ["/tmp/synthetic-allowed-root"],
  check: { onOpen: false },
  limits: { archiveBytes: 2 * 1024 * 1024, timeoutMs: 30000 },
  display: { showSourceManager: false },
}, identity);
ok("合成配置为非默认值（有来源/allowlist/限额，check.onOpen 仍关闭）",
  synthetic.sources.length === 1 && synthetic.local.enabled === true && synthetic.remote.enabled === true
  && synthetic.remote.allowedRepositories[0] === "example/repo" && synthetic.remote.allowedDownloadHosts[0] === "github.com"
  && synthetic.limits.archiveBytes === 2 * 1024 * 1024 && synthetic.limits.timeoutMs === 30000
  && synthetic.check.onOpen === false && synthetic.display.showSourceManager === false);
const assembled = assembleUpdaterClient({ updaterSource, consumerSource, config: synthetic });
const stripped = stripTypeScriptTypes(assembled, { mode: "strip" }).trimEnd();
const syntheticBundle = wrapClient(stripped);
{
  let fetchCalls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    throw new Error("stub fetch: no real network");
  };
  const { mod } = loadBundle(syntheticBundle);
  const { ctx: baseCtx, registrations, installCalls, locale } = makeCtx();
  const ctx = guardedCtx(baseCtx, mod.inject);
  await mod.apply(ctx);
  const settings = settingsView(registrations);
  const overlay = registrations.find((item) => item.slot === "shell.overlay");
  const overlayController = overlay && typeof overlay.opts.inject === "function" ? overlay.opts.inject().localUpdate : null;
  ok("合成有来源时官方 mount 注册 shell.overlay（id 由 config.overlayId 派生）", Boolean(overlay) && overlay.id === synthetic.overlayId, JSON.stringify(registrations.map((item) => [item.slot, item.id])));
  ok("合成有来源时设置页拿到官方 public 面（open/check/getSnapshot/subscribe/dispose）",
    Boolean(settings.props.updater) && ["open", "check", "getSnapshot", "subscribe", "dispose"].every((key) => typeof settings.props.updater[key] === "function"));
  ok("合成配置挂载也经过 locale 注入（register/bind 被调用）", locale.calls.register > 0 && locale.calls.bind > 0, JSON.stringify(locale.calls));
  ok("合成有来源时设置页显示「更新」与官方入口按钮，不再是未配置文案",
    settings.texts.includes("更新") && collectElements(settings.tree, (node) => node.type === "button").some((button) => collectText(button).join("").includes("更新…"))
    && !settings.texts.includes("未配置更新来源"));
  ok("合成 mount 后不自动检查（零网络）", fetchCalls.length === 0, JSON.stringify(fetchCalls.map((c) => c.url)));
  await settings.props.updater.check();
  ok("合成显式 check 只访问离线 fetch stub 的本包来源端点", fetchCalls.length >= 1 && fetchCalls.every((c) => c.url.includes(synthetic.apiBase + "/local-update/")), JSON.stringify(fetchCalls.map((c) => c.url)));
  ok("合成 check 绝不调用真实安装 API（pluginManager.installBundle 计数 0）", installCalls() === 0);
  const beforeOpen = fetchCalls.length;
  settings.props.updater.open();
  await new Promise((resolve) => setTimeout(resolve, 0));
  ok("合成显式 open 进入官方弹窗层（controller.state.open=true）且 check.onOpen=false 时不发请求", fetchCalls.length === beforeOpen && Boolean(overlayController) && overlayController.getState().open === true);
  ok("合成 open/check 之后仍未调用 installBundle", installCalls() === 0);
  settings.props.updater.dispose();
  globalThis.fetch = previousFetch;
}

// ── 4. 真实函数组件渲染 + 设置关闭/草稿保护回归 ─────────────────────────
const bindingLine = consumerSource.match(/const \{([^}]*)\} = React;/);
const bindingNames = bindingLine ? bindingLine[1].split(",").map((name) => name.trim()) : [];
ok("消费方从同一 React 绑定五个上游裸 API", ["createElement", "useState", "useRef", "useEffect", "useCallback"].every((name) => bindingNames.includes(name)), JSON.stringify(bindingNames));
ok("构建产物保留五个 React 裸 API 绑定", /const \{ createElement, useState, useRef, useEffect, useCallback \} = React;/.test(PROD_BUNDLE));

const interactiveConfigResponse = {
  scopes: {
    global: { maxNoteBytes: 4096, maxTotalBytes: 16384, maxNotes: 50, maxHeadingDepth: 6 },
    local: { maxNoteBytes: 8192, maxTotalBytes: 32768, maxNotes: 100, maxHeadingDepth: 6 },
    private: { maxNoteBytes: 8192, maxTotalBytes: 65536, maxNotes: 200, maxHeadingDepth: 6 },
  },
  inject: { fixed: 1024, automatic: 2048, title: 1024 },
  titleMaxBytes: 64,
};
const interactiveTagsResponse = { tags: [{ tag: "示例", note: "原备注", count: 2 }], unregistered: [] };
async function setupInteractive({ configResponse = interactiveConfigResponse, tagsResponse = interactiveTagsResponse, saveConfigImpl } = {}) {
  const runtime = makeInteractiveReact();
  const { mod } = loadBundle(PROD_BUNDLE, runtime.React);
  const env = makeCtx();
  env.rpc.getConfig = async () => ({ ok: true, value: configResponse });
  env.rpc.listTags = async () => ({ ok: true, value: tagsResponse });
  if (saveConfigImpl) env.rpc.saveConfig = saveConfigImpl;
  const ctx = guardedCtx(env.ctx, mod.inject);
  await mod.apply(ctx);
  const settingsReg = env.registrations.find((item) => item.slot === "settings.section");
  const overlayReg = env.registrations.find((item) => item.slot === "shell.overlay");
  const controller = overlayReg && typeof overlayReg.opts.inject === "function" ? overlayReg.opts.inject().localUpdate : null;
  return { ...env, runtime, settingsReg, overlayReg, controller };
}

{
  const previousFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("stub fetch: no real network"); };
  try {
    // 4.1 overlay 初始渲染（关闭态）→ 设置按钮 close 后 open → 官方 dialog 真实渲染
    {
      const app = await setupInteractive();
      const injected = app.overlayReg.opts.inject();
      let closedError = null;
      let closedTree = null;
      try { app.runtime.reset(); closedTree = app.runtime.render(app.overlayReg.component, injected); } catch (error) { closedError = error; }
      ok("overlay 关闭态真实渲染不抛 ReferenceError（五个裸 hook 已绑定）", closedError === null && closedTree === null,
        closedError ? String(closedError.message) : "tree=" + JSON.stringify(closedTree));
      const closeCalls = [];
      let openAtClose = null;
      const closeSettings = () => { closeCalls.push("close"); openAtClose = app.controller.getState().open; };
      await driveInteractive(app.runtime, app.settingsReg.component, { close: closeSettings }, [
        { at: 2, run: (tree) => { ok("设置页更新按钮可点击", clickButtonText(tree, "更新…")); } },
      ], 4);
      ok("无未保存改动时先调用官方 close 再打开 overlay",
        closeCalls.length === 1 && openAtClose === false && app.controller.getState().open === true,
        JSON.stringify({ closeCalls, openAtClose, open: app.controller.getState().open }));
      let openError = null;
      let openTree = null;
      try { app.runtime.reset(); openTree = app.runtime.render(app.overlayReg.component, injected); } catch (error) { openError = error; }
      const dialog = openTree ? findDeep(openTree, (node) => node.props && (node.props.role === "dialog" || hasClass(node, "dshmu-dialog-layer"))) : null;
      ok("overlay 打开态真实渲染出 dialog 树（不只检查 open=true）", openError === null && Boolean(dialog),
        openError ? String(openError.message) : "tree=" + JSON.stringify(openTree).slice(0, 200));
      ok("overlay 真实渲染不调用安装 API", app.installCalls() === 0);
    }

    // 4.2 宿主未提供 close：明确提示，不打开 overlay
    {
      const app = await setupInteractive();
      await driveInteractive(app.runtime, app.settingsReg.component, {}, [
        { at: 2, run: (tree) => { ok("缺 close 时仍能点击更新按钮", clickButtonText(tree, "更新…")); } },
        { at: 4, run: (tree) => { ok("缺 close 时给出明确提示",
          deepText(tree).join("").includes("当前宿主未提供关闭设置入口，无法打开更新。"), deepText(tree).join("").slice(-200)); } },
      ], 5);
      ok("缺 close 时不打开 overlay、不安装", app.controller.getState().open === false && app.installCalls() === 0);
    }

    // 4.3 配置数字未保存 → 阻止；保存中 → 阻止；保存成功后基线更新才允许切换
    {
      let resolveSave = null;
      let saveCalls = 0;
      const savePromise = new Promise((resolve) => { resolveSave = resolve; });
      const app = await setupInteractive({ saveConfigImpl: async () => { saveCalls += 1; return savePromise; } });
      const closeCalls = [];
      const closeSettings = () => closeCalls.push("close");
      let dirtyNotice = "";
      let savingNotice = "";
      let dirtyCloseCount = -1;
      let savingCloseCount = -1;
      await driveInteractive(app.runtime, app.settingsReg.component, { close: closeSettings }, [
        { at: 2, run: (tree) => { const input = findInputById(tree, "ksn-set-global.maxNoteBytes"); ok("配置数字输入框存在", Boolean(input)); input.props.onChange({ target: { value: "123" } }); } },
        { at: 3, run: (tree) => { ok("改配置后更新按钮仍可点击", clickButtonText(tree, "更新…")); } },
        { at: 4, run: (tree) => { dirtyNotice = deepText(tree).join(""); dirtyCloseCount = closeCalls.length; } },
        { at: 5, run: (tree) => { ok("点击保存开始写入", clickButtonText(tree, "保存")); } },
        { at: 6, run: (tree) => { ok("保存进行中更新按钮仍可点击", clickButtonText(tree, "更新…")); } },
        { at: 7, run: (tree) => { savingNotice = deepText(tree).join(""); savingCloseCount = closeCalls.length; resolveSave({ ok: true, value: {} }); } },
        { at: 9, run: (tree) => { ok("保存完成后再次点击更新", clickButtonText(tree, "更新…")); } },
      ], 11);
      ok("未保存配置阻止切换（不 close、不 open）",
        dirtyNotice.includes("有未保存的配置，请先保存。") && dirtyCloseCount === 0 && closeCalls.length === 1,
        JSON.stringify({ dirtyNotice, dirtyCloseCount, closeCalls }));
      ok("保存进行中阻止切换（不 close、不 open）",
        savingNotice.includes("正在保存，请稍候。") && savingCloseCount === 0,
        JSON.stringify({ savingNotice, savingCloseCount }));
      ok("保存成功后基线更新，允许 close 后打开", closeCalls.length === 1 && app.controller.getState().open === true,
        JSON.stringify({ closeCalls, open: app.controller.getState().open }));
      ok("阻止与保存过程不自动重复保存、不安装", saveCalls === 1 && app.installCalls() === 0, String(saveCalls));
    }

    // 4.4 标签注册草稿未保存 → 阻止切换
    {
      const app = await setupInteractive();
      const closeCalls = [];
      let draftNotice = "";
      await driveInteractive(app.runtime, app.settingsReg.component, { close: () => closeCalls.push("close") }, [
        { at: 2, run: (tree) => { ok("进入标签管理（注册草稿）", clickButtonText(tree, "标签管理")); } },
        { at: 4, run: (tree) => { const input = findInputById(tree, "ksn-tag-name"); ok("标签草稿输入框存在", Boolean(input)); input.props.onChange({ target: { value: "新标签" } }); } },
        { at: 5, run: (tree) => { ok("从标签页返回配置页（注册草稿）", clickButtonText(tree, "返回")); } },
        { at: 6, run: (tree) => { ok("草稿存在时点击更新", clickButtonText(tree, "更新…")); } },
        { at: 7, run: (tree) => { draftNotice = deepText(tree).join(""); } },
      ], 9);
      ok("标签注册草稿阻止切换（不 close、不 open）",
        draftNotice.includes("有未保存的标签草稿或备注，请先保存或取消。") && closeCalls.length === 0 && app.controller.getState().open === false,
        JSON.stringify({ draftNotice: draftNotice.slice(-200), closeCalls, open: app.controller.getState().open }));
    }

    // 4.5 标签备注编辑草稿未保存 → 阻止切换
    {
      const app = await setupInteractive();
      const closeCalls = [];
      let editNotice = "";
      await driveInteractive(app.runtime, app.settingsReg.component, { close: () => closeCalls.push("close") }, [
        { at: 2, run: (tree) => { ok("进入标签管理（备注编辑）", clickButtonText(tree, "标签管理")); } },
        { at: 4, run: (tree) => { const chip = findDeep(tree, (node) => hasClass(node, "ksn-tag-chip") && deepText(node).join("").includes("示例") && typeof node.props.onClick === "function"); ok("标签项可点开", Boolean(chip)); if (chip) chip.props.onClick({ stopPropagation() {} }); } },
        { at: 5, run: (tree) => { const input = findInputById(tree, "ksn-tag-edit-note"); ok("标签备注输入框存在", Boolean(input)); input.props.onChange({ target: { value: "改过的备注" } }); } },
        { at: 6, run: (tree) => { ok("备注草稿后返回配置页", clickButtonText(tree, "返回")); } },
        { at: 7, run: (tree) => { ok("备注草稿存在时点击更新", clickButtonText(tree, "更新…")); } },
        { at: 8, run: (tree) => { editNotice = deepText(tree).join(""); } },
      ], 10);
      ok("标签备注编辑草稿阻止切换（不 close、不 open）",
        editNotice.includes("有未保存的标签草稿或备注，请先保存或取消。") && closeCalls.length === 0 && app.controller.getState().open === false,
        JSON.stringify({ editNotice: editNotice.slice(-200), closeCalls, open: app.controller.getState().open }));
    }

    ok("交互式渲染回归全程零网络", fetchCalls === 0, String(fetchCalls));
  } finally {
    globalThis.fetch = previousFetch;
  }
}

console.log(failed ? "UPDATER CLIENT FAIL: " + failed : "UPDATER CLIENT PASS");
process.exit(failed ? 1 : 0);
