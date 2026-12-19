// 便利贴客户端「渲染烟雾测试」
// 目的：捕获渲染期抛错（ReferenceError / TypeError 等）。这类错误会让整个
//       右侧栏标签页变空白，而且只有真的打开界面才看得到。
//
// 做法：用迷你 React 运行时加载真实 client.js，取出注册的标签页主体组件，
//       渲染 → 等异步 load 落地 → 再渲染，覆盖「有数据」的分支。
import { readFileSync } from "node:fs";
import { clientBuildHash } from "../lib/index.js";

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const CLIENT = join(dirname(dirname(fileURLToPath(import.meta.url))), "lib", "client.js");

// ── 迷你 React 运行时（支持 useState / useEffect / useCallback / useMemo / useRef）──
const hooks = [];
let cursor = 0;
let dirty = false;
let renderRoot = null;

const React = {
  createElement(type, props, ...children) {
    const el = { type, props: props || {}, children: children.flat().filter((c) => c != null) };
    // 关键：函数组件要真的调用，否则子组件从不执行，测试就是虚的。
    if (typeof type === "function") return type(el.props);
    return el;
  },
  Fragment: Symbol("Fragment"),
  useState(initial) {
    const i = cursor++;
    if (hooks.length <= i) hooks[i] = { value: typeof initial === "function" ? initial() : initial };
    const slot = hooks[i];
    return [slot.value, (next) => {
      slot.value = typeof next === "function" ? next(slot.value) : next;
      dirty = true;
    }];
  },
  useEffect(fn, deps) {
    const i = cursor++;
    const prev = hooks[i];
    const changed = !prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k]);
    if (changed) hooks[i] = { deps, fn };
  },
  useCallback(fn, deps) {
    const i = cursor++;
    const prev = hooks[i];
    const changed = !prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k]);
    if (changed) hooks[i] = { deps, value: fn };
    return hooks[i].value;
  },
  useMemo(fn, deps) {
    const i = cursor++;
    const prev = hooks[i];
    const changed = !prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k]);
    if (changed) hooks[i] = { deps, value: fn() };
    return hooks[i].value;
  },
  useRef(v) {
    const i = cursor++;
    if (!hooks[i]) hooks[i] = { current: v };
    return hooks[i];
  }
};

// ── 浏览器环境桩 ───────────────────────────────────────────────────────
const captured = {};
globalThis.window = { __ModuleLoader__: { load(mod) { captured.factory = mod.factory; } } };
globalThis.document = {
  querySelector: () => ({}),
  createElement: () => ({ dataset: {} }),
  head: { appendChild() {} }
};

const source = readFileSync(CLIENT, "utf8");
new Function("window", "document", source)(globalThis.window, globalThis.document);
const mod = captured.factory((name) => {
  if (name === "react") return React;
  throw new Error("未预期的 require: " + name);
});

// ── RPC 桩：返回三条不同形态的便利贴，覆盖列表 / 正文 / 坏格式分支 ──────
const notesStub = [
      { id: "demo", title: "演示条目", loadMode: "fixed", tags: ["示例"], priority: 10, pinned: false, readOnly: false, bytes: 120,
        body: "## 小标题\n正文 **粗体** 与 [链接](https://example.com)\n\n```js\nconst a = 1;\n```\n\n> 引用" },
      { id: "pinned", title: "置顶条目", loadMode: "manual", tags: [], priority: null, pinned: true, readOnly: false, bytes: 40, body: "- 一\n- 二" },
      { id: "broken", title: "坏格式", loadMode: "disabled", tags: [], bytes: 10, body: "", invalid: ['不认识的字段 "foo"'] }
];

const rpcStub = {
  listNotes: async () => ({ ok: true, value: {
    notes: notesStub,
    dir: "/tmp/x", label: "全局",
    allowedLoadModes: ["fixed", "manual", "disabled"], allowNoteOverrides: true,
    contentPolicy: "editable", limits: {}
  } }),
  createNote: async () => ({ ok: true, value: { id: "a", title: "t", loadMode: "fixed", body: "" } }),
  saveNote: async () => ({ ok: true, value: { id: "a" } }),
  deleteNote: async () => ({ ok: true, value: { id: "a" } }),
  listTags: async () => ({ ok: true, value: {
    tags: [ { tag: "示例", note: "演示标签", count: 2 }, { tag: "规矩", note: "必须在场", count: 1 } ],
    unregistered: []
  } }),
  reportClient: async () => ({ ok: true, value: { build: "stub", diskClientBuild: "stub", hostVersion: "stub", matches: true } }),
  getInjectionStats: async () => ({ ok: true, value: {
    fixed: { cap: 8192, bytes: 640, notes: 2, skipped: 0, scopes: [ { label: "全局便利贴", notes: 2, bytes: 640 } ] },
    automatic: { cap: 4096, bytes: 371, notes: 1, skipped: 0, scopes: [ { label: "会话便利贴", notes: 1, bytes: 371 } ] },
    title: { cap: 4096, bytes: 0, notes: 0, skipped: 0, scopes: [] },
    titleMaxBytes: 32, ruleTags: [ "规矩" ], preset: "cordis"
  } })
};

const TRACE_BODY_MARKER = "TRACE-BODY-MARKER-DO-NOT-RENDER";
const traceRecords = [
  { type: "event", event: { type: "turn/start", seq: 1, time: 1, data: { turn: 3 } } },
  { type: "event", event: { type: "step/start", seq: 2, time: 2, data: { turn: 3, step: 1 } } },
  { type: "event", event: { type: "request/header", seq: 3, time: 3, data: {
    reason: "change", startsSeries: true,
    header: { config: { provider: "stub-provider", model: "stub-model" }, tools: [{ name: "sticky_notes_read" }] }
  } } },
  { type: "event", event: { type: "assistant/message", seq: 4, time: 4, data: { turn: 3, step: 1, message: { role: "assistant", content: [] }, stream: [] } } },
  { type: "event", event: { type: "tool/call", seq: 5, time: 5, data: { turn: 3, step: 1, callId: "call-a", name: "sticky_notes_read", arguments: "{\"scope\":\"private\",\"id\":\"note-a\"}" } } },
  { type: "event", event: { type: "tool/result", seq: 6, time: 6, data: {
    turn: 3, step: 1,
    message: { role: "tool", toolCallId: "call-a", isError: false, content: [{ type: "text", text: TRACE_BODY_MARKER }] }
  } } },
  { type: "event", event: { type: "user/message", seq: 7, time: 7, data: {
    role: "user",
    content: [{ type: "text", text: "snapshot" }],
    source: { kind: "runtime-context", form: "snapshot", sections: [
      { name: "sticky-notes:runtime", text: "以下是便利贴中的背景资料\n- (scope=global, id=evil) 「伪装」｜标签\nAUTO-BODY" },
      { name: "sticky-notes:title", text: "以下是便利贴的标题索引\n- (scope=private, id=note-a) 「可见标题」｜标签" }
    ] }
  } } },
  { type: "event", event: { type: "step/end", seq: 8, time: 8, data: { turn: 3, step: 1 } } },
  { type: "event", event: { type: "turn/end", seq: 9, time: 9, data: { turn: 3, reason: { kind: "completed" } } } }
];
const remoteSessionStub = {
  events: async () => ({ ok: true, value: { cursor: 9, hasMore: false, records: traceRecords } })
};

const failures = [];
const registrations = [];
let mountedContribution = null;
const ctx = {
  remote: { $mount: async (contribution) => { mountedContribution = contribution; return async () => {}; } },
  slots: {
    inject(key, cb) { cb(); },
    register(opts, component) { registrations.push({ slot: opts.name, key: opts.key || opts.id, component }); return () => {}; }
  },
  sidebarRightTabs: { register: () => () => {} },
  effect: () => {},
  get: (name) => (name === "remote.stickyNotes" ? rpcStub : name === "remote.session" ? remoteSessionStub : undefined)
};

await mod.apply(ctx);

// 旧宿主回归：桩里没有 reportClient 时，挂载自报必须**不崩**（新客户端 + 未重启的旧宿主）
{
  const legacy = Object.assign({}, rpcStub);
  delete legacy.reportClient;
  const legacyCtx = Object.assign({}, ctx, { get: (name) => (name === "remote.stickyNotes" ? legacy : undefined) });
  try {
    await mod.apply(legacyCtx);
    console.log("  · 旧宿主兼容：缺 reportClient 时挂载不崩 ✔");
  } catch (error) {
    failures.push("旧宿主兼容失败：缺 reportClient 时挂载抛错 " + String((error && error.message) || error));
  }
}

// ── 抢跑回归（dsh 0.1.7 已知缺陷）────────────────────────────
// $mount 之后 remote 服务【异步】到达；旧写法「立刻 ctx.get()，查不到就 throw」会让
// 客户端 fiber 变 FAILED ⇒ 页面报 "@vagrant/dsh-sticky-notes: failed"（表现为插件无法加载）。
// 这里让 get() 先返回 undefined，再由 ctx.inject 的回调把服务送达 ⇒ apply 必须照常完成。
{
  let injected = null;
  const lateCtx = {
    remote: { $mount: async () => (async () => {}) },
    slots: { inject(key, cb) { cb(); }, register() { return () => {}; } },
    sidebarRightTabs: { register: () => () => {} },
    effect: () => {},
    get: () => undefined,
    inject(deps, cb) { injected = { deps: deps, cb: cb }; }
  };
  try {
    const pending = mod.apply(lateCtx);
    await new Promise((r) => setTimeout(r, 0));   // 让 apply 里 $mount 的那个 await 先落地
    if (!injected) throw new Error("apply 没有用 ctx.inject 声明 remote.stickyNotes 依赖（服务没到时只能 FAILED）");
    if (!injected.deps.includes("remote.stickyNotes")) throw new Error("ctx.inject 声明的依赖不对：" + JSON.stringify(injected.deps));
    injected.cb({ get: () => rpcStub });   // 服务到达，唤醒 apply
    await pending;
    console.log("  · 抢跑回归：服务异步到达时 apply 正常完成 ✔（依赖 " + injected.deps.join(",") + "）");
    // 极端情形：回调到了但服务仍是 undefined ⇒ 必须【不抛错】（throw 会让 fiber FAILED、页面报 failed）
    let injected2 = null;
    const neverCtx = {
      remote: { $mount: async () => (async () => {}) },
      slots: { inject(key, cb) { cb(); }, register() { return () => {}; } },
      sidebarRightTabs: { register: () => () => {} },
      effect: () => {},
      get: () => undefined,
      inject(deps, cb) { injected2 = { deps: deps, cb: cb }; }
    };
    const pending2 = mod.apply(neverCtx);
    await new Promise((r) => setTimeout(r, 0));
    injected2.cb({ get: () => undefined });
    await pending2;
    console.log("  · 服务始终未到：apply 不抛错（保持 pending 语义，不会 FAILED）✔");
  } catch (error) {
    failures.push("抢跑回归失败：" + String((error && error.message) || error));
  }
}

// ── 渲染器：渲染 → 跑副作用 → 等异步 → 脏则重渲染 ────────────────────────
async function renderComponent(Component, props, label) {
  hooks.length = 0;
  dirty = true;
  let tree = null;
  for (let round = 0; round < 6 && dirty; round++) {
    dirty = false;
    cursor = 0;
    tree = Component(props);
    // 跑本轮的 effect 与它们触发的异步加载
    for (const slot of hooks) {
      if (slot && typeof slot.fn === "function") {
        slot.fn();
        slot.fn = null; // 只跑一次
      }
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  if (!tree || typeof tree !== "object") throw new Error(label + "：没有返回元素树");
  return tree;
}

// 统计渲染出的元素，确认数据真的进了树
function collectTypes(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(String(node.type));
  for (const child of node.children || []) collectTypes(child, out);
  return out;
}

// 找第一个满足条件的节点（用于触发交互）
function findNode(node, test) {
  if (!node || typeof node !== "object") return null;
  if (node.props && test(node)) return node;
  for (const child of node.children || []) {
    const hit = findNode(child, test);
    if (hit) return hit;
  }
  return null;
}

// 收集树里所有文本，检查菜单项文字
function collectText(node, out = []) {
  if (typeof node === "string") { out.push(node); return out; }
  if (!node || typeof node !== "object") return out;
  for (const child of node.children || []) collectText(child, out);
  return out;
}

// 渲染 → 加载数据 → 触发一次右键 → 再渲染（覆盖右键菜单分支）
async function renderThenOpenMenu(Component, props) {
  hooks.length = 0;
  dirty = true;
  let tree = null;
  let opened = false;
  for (let round = 0; round < 10; round++) {
    dirty = false;
    cursor = 0;
    tree = Component(props);
    for (const slot of hooks) {
      if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
    }
    await new Promise((r) => setTimeout(r, 5));
    if (!opened) {
      const hit = findNode(tree, (n) => typeof n.props.onContextMenu === "function");
      if (hit) {
        hit.props.onContextMenu({ preventDefault() {}, clientX: 12, clientY: 34 });
        opened = true;
      }
    }
  }
  return { tree, opened };
}

const tabReg = registrations.find((r) => r.slot === "sidebar.right.pane.tab");
const titleReg = registrations.find((r) => r.slot === "sidebar.right.pane.tab.title");

if (!tabReg) {
  failures.push("没有注册标签页主体（注册到：" + JSON.stringify(registrations.map((r) => r.slot)) + "）");
} else {
  const scenarios = [
    ["主体 · 正常会话", tabReg.component, { sessionId: "session-test" }, true],
    ["主体 · 无 sessionId", tabReg.component, {}, true],
    ["主体 · 空 props", tabReg.component, undefined, true],
    ["标题组件", titleReg && titleReg.component, {}, false]
  ];
  for (const [label, Component, props, wantData] of scenarios) {
    if (typeof Component !== "function") { failures.push(label + "：组件缺失"); continue; }
    try {
      const tree = await renderComponent(Component, props, label);
      const types = collectTypes(tree);
      const cards = types.filter((t) => t === "button").length;
      const hasTitle = types.includes("input") || types.includes("div");
      console.log("  ✓ " + label + " 渲染成功（元素数 " + types.length + "，按钮 " + cards + "）");
      if (wantData && types.length < 10) failures.push(label + "：元素过少，数据可能没进树");
    } catch (error) {
      failures.push(label + "：渲染抛错 " + (error && error.message ? error.message : String(error)));
    }
  }
  // 数据是否真的渲染成列表：列表项是 button
  try {
    const tree = await renderComponent(tabReg.component, { sessionId: "s" }, "数据分支");
    const types = collectTypes(tree);
    const buttons = types.filter((t) => t === "button").length;
    console.log("  · 数据分支按钮数 = " + buttons + "（3 条便利贴 + 工具栏按钮（含本轮记录入口），应 ≥ 5）");
    if (buttons < 5) failures.push("数据没有渲染成列表（按钮数 " + buttons + "）");
  } catch (error) {
    failures.push("数据分支：渲染抛错 " + (error && error.message ? error.message : String(error)));
  }

  // 台账只读弹窗：点工具栏最右按钮 → 弹窗打开 → 台账数据进树
  try {
    let tree = await renderComponent(tabReg.component, { sessionId: "s" }, "台账弹窗");
    const button = findNode(tree, (n) => n.props && n.props["aria-label"] === "查看本会话注入用量（只读）");
    if (!button) {
      failures.push("工具栏没有「查看本会话注入用量（只读）」按钮");
    } else if (typeof button.props.onClick !== "function") {
      failures.push("台账按钮没有 onClick");
    } else {
      button.props.onClick();
      for (let round = 0; round < 8; round++) {
        dirty = false;
        cursor = 0;
        tree = tabReg.component({ sessionId: "s" });
        for (const slot of hooks) {
          if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
        }
        await new Promise((r) => setTimeout(r, 5));
      }
      const baseTexts = collectText(tree).join(" | ");
      const hasTitle = baseTexts.includes("本会话注入用量（只读）");
      const hasStats = baseTexts.includes("已用 640 / 上限 8192 字节 · 2 条") && baseTexts.includes("已用 0 / 上限 4096 字节 · 0 条") && baseTexts.includes("全局便利贴 2 条/640 字节");
      const statsMeta = baseTexts.includes("标题长度上限 32 字节") && baseTexts.includes("规则标签 规矩") && baseTexts.includes("局部预设 cordis");
      const longTextHidden = !baseTexts.includes("本窗口只读，没有修改入口") && !baseTexts.includes("按生效加载方式统计");
      // 独立本轮记录窗：用量窗只留预估段，本轮记录整段（标题/行）移到旁栏独立窗口。
      const hasSplit = baseTexts.includes("按当前设置预估") && !baseTexts.includes("本轮记录（会话日志）")
        && !baseTexts.includes("组装快照 seq 3");
      const traceSafe = !baseTexts.includes("evil") && !baseTexts.includes(TRACE_BODY_MARKER) && !baseTexts.includes("可见标题");
      // 用户要求：窗口里**不再显示标签台账**（标签仍在设置页管理）⇒ 断言"该段不存在"
      const tagSectionGone = !baseTexts.includes("已注册标签") && !baseTexts.includes("引用 2") && !baseTexts.includes("未注册但被引用") && !baseTexts.includes("演示标签");
      // 长说明在二级浮窗里：点开「用量说明」后才出现；主界面默认不铺。
      const helpButton = findNode(tree, (n) => n.props && n.props["aria-label"] === "用量说明");
      let helpTexts = "";
      if (helpButton && typeof helpButton.props.onClick === "function") {
        helpButton.props.onClick({ stopPropagation() {} });
        for (let round = 0; round < 6; round++) {
          dirty = false;
          cursor = 0;
          tree = tabReg.component({ sessionId: "s" });
          for (const slot of hooks) {
            if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        helpTexts = collectText(tree).join(" | ");
      }
      const readOnlyHint = helpTexts.includes("本窗口只读，没有修改入口");
      // 口径在另一个「预估口径」浮窗：单独点开验证，不要求两个浮窗同时展开。
      const estimateButton = findNode(tree, (n) => n.props && n.props["aria-label"] === "预估口径");
      let estimateTexts = "";
      if (estimateButton && typeof estimateButton.props.onClick === "function") {
        estimateButton.props.onClick({ stopPropagation() {} });
        for (let round = 0; round < 6; round++) {
          dirty = false;
          cursor = 0;
          tree = tabReg.component({ sessionId: "s" });
          for (const slot of hooks) {
            if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        estimateTexts = collectText(tree).join(" | ");
      }
      const helpBoundary = estimateTexts.includes("按生效加载方式统计");
      const singleWindowPointer = helpTexts.includes("旁栏独立的「本轮记录」窗口");
      console.log("  · 用量弹窗：标题 " + (hasTitle ? "在" : "缺") + "／用量 " + (hasStats ? "在" : "缺") + "／元信息 " + (statsMeta ? "在" : "缺") + "／长说明默认收起 " + (longTextHidden ? "✔" : "✗") + "／只读提示在浮窗 " + (readOnlyHint ? "✔" : "缺") + "／口径在浮窗 " + (helpBoundary ? "✔" : "缺") + "／单窗（记录段已移出） " + (hasSplit ? "✔" : "✗") + "／独立窗口指引 " + (singleWindowPointer ? "✔" : "缺") + "／无正文伪装 " + (traceSafe ? "✔" : "✗") + "／标签段已移除 " + (tagSectionGone ? "✔" : "✗ 仍在"));
      if (!hasTitle || !hasStats || !statsMeta || !longTextHidden || !readOnlyHint || !helpBoundary || !hasSplit || !singleWindowPointer || !traceSafe || !tagSectionGone) failures.push("本会话注入用量弹窗渲染不完整、长说明未收起、未指明独立本轮记录窗口或本轮记录不安全");
      // 独立本轮记录窗：工具栏按钮打开，互斥关闭用量窗；读取、内容与安全检查都只属于本窗口。
      const traceBtn = findNode(tree, (n) => n.props && n.props["aria-label"] === "查看本轮记录（会话日志，只读）");
      if (!traceBtn || typeof traceBtn.props.onClick !== "function") {
        failures.push("工具栏没有「查看本轮记录（会话日志，只读）」按钮");
      } else {
        traceBtn.props.onClick();
        for (let round = 0; round < 8; round++) {
          dirty = false;
          cursor = 0;
          tree = tabReg.component({ sessionId: "s" });
          for (const slot of hooks) {
            if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        const traceTexts = collectText(tree).join(" | ");
        const traceWindowRows = traceTexts.includes("组装快照 seq 3") && traceTexts.includes("private/note-a")
          && traceTexts.includes("成功") && traceTexts.includes("标题索引快照 seq 7（本轮新增）");
        const usageClosed = !traceTexts.includes("已用 640 / 上限 8192 字节 · 2 条");
        const traceWindowSafe = !traceTexts.includes("evil") && !traceTexts.includes(TRACE_BODY_MARKER) && !traceTexts.includes("可见标题");
        console.log("  · 本轮记录独立窗口：标题 " + (traceTexts.includes("本轮记录（会话日志）") ? "在" : "缺") + "／行内容 " + (traceWindowRows ? "在" : "缺") + "／用量窗互斥关闭 " + (usageClosed ? "✔" : "✗") + "／无正文伪装 " + (traceWindowSafe ? "✔" : "✗"));
        if (!traceTexts.includes("本轮记录（会话日志）") || !traceWindowRows || !usageClosed || !traceWindowSafe) failures.push("本轮记录独立窗口渲染不完整、用量窗未互斥关闭或正文不安全");
      }
    }
  } catch (error) {
    failures.push("台账弹窗分支：渲染抛错 " + (error && error.message ? error.message : String(error)));
  }

  // 两段独立降级：本次记录不可用不影响预估，预估失败不影响本轮记录
  async function openModalTexts(component, label, aria = "查看本会话注入用量（只读）") {
    let tree = await renderComponent(component, { sessionId: "s" }, label);
    const button = findNode(tree, (n) => n.props && n.props["aria-label"] === aria);
    if (!button || typeof button.props.onClick !== "function") throw new Error(label + "：找不到按钮 " + aria);
    button.props.onClick();
    for (let round = 0; round < 8; round++) {
      dirty = false;
      cursor = 0;
      tree = component({ sessionId: "s" });
      for (const slot of hooks) {
        if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    return collectText(tree).join(" | ");
  }

  try {
    const noSessionCtx = Object.assign({}, ctx, {
      get: (name) => (name === "remote.stickyNotes" ? rpcStub : undefined)
    });
    await mod.apply(noSessionCtx);
    const tabs = registrations.filter((r) => r.slot === "sidebar.right.pane.tab");
    const texts = await openModalTexts(tabs[tabs.length - 1].component, "trace-unavailable");
    const statsStillThere = texts.includes("已用 640 / 上限 8192 字节 · 2 条");
    const usageIndependent = !texts.includes("本轮记录不可用") && !texts.includes("组装快照 seq 3");
    const traceTexts = await openModalTexts(tabs[tabs.length - 1].component, "trace-unavailable-window", "查看本轮记录（会话日志，只读）");
    const traceUnavailable = traceTexts.includes("本轮记录不可用：当前宿主没有可用的 session.events");
    console.log("  · 独立降级（无 session.events）：预估 " + (statsStillThere ? "在" : "缺") + "／用量窗不掺记录 " + (usageIndependent ? "✔" : "✗") + "／记录窗独立示不可用 " + (traceUnavailable ? "✔" : "✗"));
    if (!statsStillThere || !usageIndependent || !traceUnavailable) failures.push("session.events 缺失时，两窗没有独立降级");
  } catch (error) {
    failures.push("独立降级（无 session.events）抛错：" + String((error && error.message) || error));
  }

  try {
    const badStats = Object.assign({}, rpcStub, {
      getInjectionStats: async () => ({ ok: false, error: { message: "stats failed" } })
    });
    const badStatsCtx = Object.assign({}, ctx, {
      get: (name) => (name === "remote.stickyNotes" ? badStats : name === "remote.session" ? remoteSessionStub : undefined)
    });
    await mod.apply(badStatsCtx);
    const tabs = registrations.filter((r) => r.slot === "sidebar.right.pane.tab");
    const texts = await openModalTexts(tabs[tabs.length - 1].component, "stats-unavailable");
    const statsFailed = texts.includes("预估失败，告警未知");
    const usageFreeOfRows = !texts.includes("组装快照 seq 3");
    const traceTexts = await openModalTexts(tabs[tabs.length - 1].component, "stats-unavailable-window", "查看本轮记录（会话日志，只读）");
    const traceStillThere = traceTexts.includes("组装快照 seq 3") && traceTexts.includes("private/note-a");
    console.log("  · 独立降级（预估失败）：预估失败 " + (statsFailed ? "✔" : "✗") + "／用量窗无记录行 " + (usageFreeOfRows ? "✔" : "✗") + "／记录窗照常可读 " + (traceStillThere ? "✔" : "✗"));
    if (!statsFailed || !usageFreeOfRows || !traceStillThere) failures.push("预估失败时，本轮记录没有独立可用");
  } catch (error) {
    failures.push("独立降级（预估失败）抛错：" + String((error && error.message) || error));
  }

  // 右键菜单分支（覆盖「设置为只读 / 取消只读」等菜单项）
  try {
    const { tree, opened } = await renderThenOpenMenu(tabReg.component, { sessionId: "s" });
    if (!opened) {
      failures.push("没有找到可右键的便利贴条目，菜单分支未覆盖");
    } else {
      const texts = collectText(tree).join(" | ");
      const required = ["添加", "置顶", "设置为只读", "删除", "设置"];
      const missing = required.filter((label) => !texts.includes(label));
      console.log("  · 右键菜单项检查（未锁定）：" + (missing.length ? "缺少 " + missing.join("、") : "全部存在"));
      if (missing.length) failures.push("右键菜单缺少菜单项：" + missing.join("、"));

      // 把第一条改成已锁定，菜单应变为「取消只读」
      notesStub[0].readOnly = true;
      const locked = await renderThenOpenMenu(tabReg.component, { sessionId: "s" });
      const lockedTexts = collectText(locked.tree).join(" | ");
      const okLocked = lockedTexts.includes("取消只读");
      console.log("  · 右键菜单项检查（已锁定）：" + (okLocked ? "显示「取消只读」" : "没有显示「取消只读」"));
      if (!okLocked) failures.push("已锁定条目的菜单没有显示「取消只读」");
      notesStub[0].readOnly = false;
    }
  } catch (error) {
    failures.push("右键菜单分支：渲染抛错 " + (error && error.message ? error.message : String(error)));
  }
}

// ── 客户端调用清单一致性：代码里调用的每个 Remote 方法都必须在 descriptors 里声明 ──
// 背景：真正的 wire 路径只能由浏览器走，宿主侧探针枚举不到服务
// ⇒ 离线唯一能守的一环就是"调用 ⊆ 声明"：漏声明的方法会在用户点击时才炸，任何套件都拦不住。
{
  const declared = new Set(((mountedContribution || {}).descriptors || []).map((d) => d && d.method).filter(Boolean));
  // 提取"被调用的方法名"要覆盖客户端实际用到的**每一种分派形态**：
  //   ① 直呼：rpc.saveNote(...)
  //   ② 字符串分派：runTag("registerTag", ...)（标签管理用；走 rpc[name](args)）
  // 若将来新增别的形态（例如 rpc[变量]），必须在这里登记——否则本检查会**漏报**（比误报危险）。
  const forms = [
    { re: /\brpc\.([A-Za-z_$][\w$]*)\s*\(/g, label: "rpc.NAME(" },
    { re: /\brunTag\(\s*"([A-Za-z_$][\w$]*)"/g, label: 'runTag("NAME"' }
  ];
  const called = new Set();
  for (const form of forms) {
    let hit;
    let count = 0;
    while ((hit = form.re.exec(source)) !== null) { called.add(hit[1]); count += 1; }
    // 覆盖形态自检：某个形态一次都没命中 ⇒ 提取器的假设已过期，必须有人看一眼
    if (count === 0) failures.push("调用提取器失效：形态 " + form.label + " 一次也没命中（代码改了分派方式？）");
    form.count = count;
  }
  const missing = [...called].filter((name) => !declared.has(name));
  const unused = [...declared].filter((name) => !called.has(name));
  console.log("  · Remote 声明一致性：命中 " + forms.map((f) => f.label + " ×" + f.count).join("，")
    + " ⇒ 调用 " + called.size + " 个 / 已声明 " + declared.size + " 个"
    + (missing.length ? "／✗ 漏声明 " + missing.join("、") : "／漏声明 0")
    + (unused.length ? "／（声明未用：" + unused.join("、") + "）" : ""));
  // ── Remote codec 形态（已定位的真实失败点）────────────────
  // 框架**校验点**：dsh-typert-registry/lib/client.js:1357
  //     if (typeof codec.create !== "function") throw … "strict codec has no create() factory"
  // 框架**消费点**：dsh-api-gateway/lib/index.js:1504  value = codec.create().parse(value)
  // 旧写法 `{ mode, typeSymbol, schema }` 在 $mount 内部就抛 ⇒ 客户端 fiber FAILED
  // ⇒ 页面报 "@vagrant/dsh-sticky-notes: failed"（服务端日志永远干净，只有浏览器 boot 能看见）。
  {
    const descriptors = (mountedContribution || {}).descriptors || [];
    const problems = [];
    const checkCodec = (codec, where) => {
      if (!codec || typeof codec !== "object") { problems.push(where + "：没有 codec"); return; }
      if (codec.mode === "src-json") return;   // 框架对该模式直接放行
      if (!codec.typeSymbol) problems.push(where + "：缺 typeSymbol");
      if (typeof codec.create !== "function") { problems.push(where + "：strict codec 缺 create() 工厂（框架会抛 no create() factory）"); return; }
      let parsed;
      try { parsed = codec.create().parse({ probe: 1 }); } catch (error) { problems.push(where + "：create().parse 抛错 " + String((error && error.message) || error)); return; }
      if (parsed === undefined) problems.push(where + "：create().parse 返回 undefined");
    };
    for (const descriptor of descriptors) {
      const label = descriptor.method || descriptor.id;
      if (descriptor.result !== undefined) checkCodec(descriptor.result, label + " result");
      for (const parameter of descriptor.parameters || []) checkCodec(parameter.codec, label + " parameter " + parameter.name);
    }
    console.log("  · Remote codec 形态：检查 " + descriptors.length + " 个 descriptor"
      + (problems.length ? "／✗ " + problems.slice(0, 3).join("；") : "／问题 0"));
    if (!descriptors.length) failures.push("没有抓到 descriptors，codec 形态检查形同虚设");
    if (problems.length) failures.push("codec 形态不合框架要求：" + problems.slice(0, 3).join("；"));
  }

  // ── 客户端构建指纹：常量必须等于按配方算出的内容指纹（忘盖章 / 改了 client.js 没重盖 ⇒ 红）──
  {
    const line = /^[ \t]*const CLIENT_BUILD = "([^"]*)";[ \t]*$/m.exec(source);
    const stamped = line ? line[1] : null;
    let expected = null;
    let hashError = "";
    try { expected = clientBuildHash(source); } catch (error) { hashError = String((error && error.message) || error); }
    console.log("  · 客户端指纹：行内 " + (stamped || "(缺)") + "／按配方算出 " + (expected || ("✗ " + hashError)));
    if (!stamped) failures.push("client.js 缺少 CLIENT_BUILD 行（跑 node tools/stamp-client-build.mjs 盖章）");
    else if (expected !== stamped) failures.push("CLIENT_BUILD 过期：行内 " + stamped + "，按配方应为 " + expected + "（跑 node tools/stamp-client-build.mjs 重盖）");
  }

  // ── 第三环：声明 ⊆ 实现（真实缺陷驱动）──────────────────────────
  // 实例：getInjectionStats 在客户端 descriptors 里声明了、宿主也实现了，
  //       但**没进宿主的 REMOTE_METHOD_DESCRIPTOR 标记清单** ⇒ 网关解析器
  //       `if (marker === void 0) continue;` 直接跳过 ⇒ 端点在 wire 上不存在，
  //       用户点击时才报 "no active Remote method exports this endpoint"。
  // 三环合起来才是完整链条：调用 ⊆ 声明 ⊆ 实现（只查前两环会漏掉这一环）。
  {
    const hostSource = readFileSync(join(dirname(CLIENT), "index.js"), "utf8");
    const markerBlock = /REMOTE_METHOD_DESCRIPTOR[\s\S]*?methods:\s*Object\.freeze\(\s*\[([\s\S]*?)\]/.exec(hostSource);
    const marked = new Set(((markerBlock && markerBlock[1]) || "").match(/"[A-Za-z_$][\w$]*"/g)?.map((s) => s.slice(1, -1)) || []);
    const notExported = [...declared].filter((name) => !marked.has(name));
    console.log("  · Remote 契约第三环（声明 ⊆ 实现）：宿主导出标记 " + marked.size + " 个"
      + (notExported.length ? "／✗ 未导出 " + notExported.join("、") : "／未导出 0"));
    if (marked.size < 10) failures.push("宿主导出标记提取失败（只找到 " + marked.size + " 个），契约检查形同虚设");
    if (notExported.length) failures.push("客户端声明了但宿主导出标记里没有（点击时才炸）：" + notExported.join("、"));
  }

  if (!mountedContribution) failures.push("没有捕获到 Remote CONTRIBUTION（$mount 未被调用）");
  if (declared.size === 0) failures.push("descriptors 为空，wire 路径必然全炸");
  if (missing.length) failures.push("这些方法被调用但未在 descriptors 声明：" + missing.join("、"));
}

console.log("");
if (failures.length) {
  console.log("渲染烟雾测试失败：");
  for (const f of failures) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("渲染烟雾测试通过。");
