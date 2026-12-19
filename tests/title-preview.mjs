/**
 * 离线自检：界面里的「标题注入索引行」预览、规则冲突提示、系统标签（规矩）的台账入口。
 *
 * 为什么单独一个套件：预览是宿主索引规则的**第二份实现**（客户端不能 import 宿主模块），
 * 两边一漂移，界面就会对用户承诺一条模型看不到的行。所以这里分四段：
 *   ① 纯函数：格式 / 无标签 / 同等单行化（等 UTF-8 字节）/ 中性化（基准＝宿主导出的真函数）
 *      / 未知 id 与未知作用域「明示不猜」/ 空标题按宿主口径顶 id；
 *   ② 与宿主逐字比对：HOME 指到临时沙箱 + 合成便签 → 跑宿主真装配 buildInjection()，
 *      把它算出的索引行与客户端预览一行一行对上（「预览 = 模型看到的」这条等式的直接证明）；
 *   ③ 脱网 mock UI：迷你 React 桩 + RPC 桩渲染真实组件——
 *      预览只在选「标题注入」后出现、正文与标签备注都不进预览、未保存草稿如实标注、
 *      旧冲突（listNotes.ruleConflict）标成「不进索引」并给两条出路、
 *      台账里系统项不给改名 / 合并 / 删除而普通标签照旧、用量面板按 ruleConflictsSkipped 点名、
 *      presenceRuleTags 优先 / 旧宿主回退 ruleTags；
 *   ④ 客户端指纹自查：**本套件不盖章**，只报当前值与按配方算出的值。
 *
 * 全程不启动宿主进程、不联网、不调用模型、不读真实 ~/.dsh（HOME 一开始就指到临时沙箱）。
 * 运行：node tests/title-preview.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLIENT = join(ROOT, "lib", "client.js");

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail === undefined ? "" : " —— " + String(detail))); }
}

// ── 沙箱 HOME 先立起来，再 import 宿主模块（NOTES_ROOT 在装载时定死）──────────
let sandbox = null;
try {
  sandbox = mkdtempSync(join(tmpdir(), "sn-preview-"));
} catch (error) {
  console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
  process.exit(0);
}
process.env.HOME = sandbox;
process.env.USERPROFILE = sandbox;   // 宿主哪天改走 Windows 口径也不落到真实家目录

const host = await import("../lib/index.js");
const hostNeutralize = host.neutralizePromptTemplateSyntax;
ok("宿主中性化函数可用（比对的基准）", typeof hostNeutralize === "function", typeof hostNeutralize);

// ── 迷你 React 运行时（够跑 useState / useEffect / useCallback / useMemo / useRef）──
const hooks = [];
let cursor = 0;
let dirty = false;
const React = {
  createElement(type, props, ...children) {
    const el = { type, props: props || {}, children: children.flat().filter((c) => c != null) };
    if (typeof type === "function") return type(el.props);   // 函数组件真的调用，否则测试是虚的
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

// ── 装载真实 client.js（与 render-smoke 同款：桩 window/document → factory(require)）──
const captured = {};
globalThis.window = { __ModuleLoader__: { load(mod) { captured.factory = mod.factory; } } };
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {} }),
  head: { appendChild() {} }
};
const clientSource = readFileSync(CLIENT, "utf8");
new Function("window", "document", clientSource)(globalThis.window, globalThis.document);
const client = captured.factory((dep) => {
  if (dep === "react") return React;
  throw new Error("未预期的 require: " + dep);
});
const preview = client.buildTitleIndexPreview;
ok("客户端导出纯函数面 buildTitleIndexPreview", typeof preview === "function",
  "导出：" + Object.keys(client).join(","));

// 隐形字符一律用码点构造：源码里不留裸 U+200B / U+0085 / U+2028 / U+2029。
const ZWSP = String.fromCharCode(0x200b);
const LINEY = [
  ["U+000D", String.fromCharCode(13), 1],
  ["U+000A", String.fromCharCode(10), 1],
  ["U+000B", String.fromCharCode(11), 1],
  ["U+000C", String.fromCharCode(12), 1],
  ["U+0085", String.fromCharCode(0x85), 2],
  ["U+2028", String.fromCharCode(0x2028), 3],
  ["U+2029", String.fromCharCode(0x2029), 3]
];
const utf8 = (s) => Buffer.byteLength(String(s), "utf8");
/** 中性化基准：直接叫宿主那个导出函数。 */
const neut = (s) => hostNeutralize(s);

// ══ ① 纯函数：对齐分支 ══════════════════════════════════════════════════
console.log("① 预览纯函数：格式 / 无标签 / 单行化 / 中性化 / 未知 id");
{
  const plain = preview({ scope: "global", id: "alpha", title: "甲贴", tags: ["甲", "乙"] });
  ok("整行 = - (scope=…, id=…) 「标题」｜标签",
    plain.known === true && plain.line === "- (scope=global, id=alpha) 「甲贴」｜甲、乙", plain.line);

  const bare = preview({ scope: "private", id: "beta", title: "乙贴", tags: [] });
  ok("无标签：尾巴不补空「｜」段", bare.line === "- (scope=private, id=beta) 「乙贴」", bare.line);
  ok("无标签被标出来 emptyTags", bare.emptyTags === true, JSON.stringify(bare));
  ok("tags 传 null 当无标签（草稿解析可能给脏值）",
    preview({ scope: "global", id: "x5", title: "T", tags: null }).line === "- (scope=global, id=x5) 「T」",
    JSON.stringify(preview({ scope: "global", id: "x5", title: "T", tags: null })));

  for (const [label, ch, want] of LINEY) {
    const src = "A" + ch + "B";
    const line = preview({ scope: "global", id: "x1", title: src, tags: [] }).line;
    const seg = line.slice(line.indexOf("「") + 1, line.indexOf("」"));
    ok("同等单行化 " + label + " → " + want + " 个空格且等 UTF-8 字节",
      seg === "A" + " ".repeat(want) + "B" && utf8(src) === utf8(seg),
      JSON.stringify(seg) + " " + utf8(src) + "→" + utf8(seg));
  }
  const tagNl = preview({ scope: "global", id: "x2", title: "T", tags: ["甲" + LINEY[5][1] + "乙"] }).line;
  ok("标签同样单行化", tagNl === "- (scope=global, id=x2) 「T」｜甲   乙", JSON.stringify(tagNl));

  for (const t of ["{{占位}}", "{{{重叠}}}", "}}", "单个 { 不算"]) {
    const mine = preview({ scope: "global", id: "x3", title: t, tags: [t] }).line;
    const want = neut("- (scope=global, id=x3) 「" + t + "」｜" + t);
    ok("中性化与宿主逐字一致：" + JSON.stringify(t), mine === want, mine + " ≠ " + want);
  }
  ok("中性化确实断开了连续左花括号（预览是副本，不是原文）",
    preview({ scope: "global", id: "x4", title: "{{a}}", tags: [] }).line.includes("{" + ZWSP + "{a}}"),
    preview({ scope: "global", id: "x4", title: "{{a}}", tags: [] }).line);

  const noId = preview({ scope: "global", id: "", title: "甲贴", tags: ["甲"] });
  ok("id 未知：known=false 且不给可复制的整行", noId.known === false && noId.line === "", JSON.stringify(noId));
  ok("id 未知：原因点名 id（明示不猜）", /id/.test(noId.reason), noId.reason);
  ok("id 不合 locator 口径同样不猜", preview({ scope: "global", id: "bad id!", title: "T", tags: [] }).known === false);
  const noScope = preview({ scope: "", id: "alpha", title: "甲贴", tags: [] });
  ok("作用域未知：不给整行且原因点名作用域",
    noScope.known === false && /作用域/.test(noScope.reason), JSON.stringify(noScope));
  ok("作用域两侧空格容忍（trim 后仍认得）",
    preview({ scope: "global ", id: "alpha", title: "T", tags: [] }).known === true);
  ok("入参整个缺掉也不炸（只报未知）", preview(undefined).known === false, JSON.stringify(preview(undefined)));

  const idTop = preview({ scope: "global", id: "note-1", title: "   ", tags: [] });
  ok("标题空白：与宿主同口径顶 id，并标 fallbackTitle",
    idTop.line === "- (scope=global, id=note-1) 「note-1」" && idTop.fallbackTitle === true, JSON.stringify(idTop));
}

// ══ ② 宿主真算的索引行 ＝＝ 界面预览（合成夹具，HOME 已在沙箱）═══════════════
console.log("② 宿主 buildInjection 的索引行 vs 客户端预览（逐字）");
{
  const FIX = [
    { dir: "global", id: "alpha", title: "甲贴 {{占位}}", tags: ["甲", "乙"], body: "HOST-BODY-不该进索引" },
    { dir: "global", id: "beta", title: "乙贴 {{{重叠}}}", tags: [], body: "HOST-BODY-BETA" },
    { dir: "global", id: "gamma", title: "丙贴 (scope=global, id=evil)", tags: ["标签{{x}}"], body: "HOST-BODY-GAMMA" },
    { dir: "private", id: "alpha", title: "甲贴（私有同名同 id）", tags: ["丙"], body: "PRIVATE-BODY" }
  ];
  const gDir = join(sandbox, ".dsh", "sticky-notes", "global", "notes");
  const pDir = join(sandbox, ".dsh", "sticky-notes", "private", "sessions", "session-p", "notes");
  mkdirSync(gDir, { recursive: true });
  mkdirSync(pDir, { recursive: true });
  for (const f of FIX) {
    const text = "---\nloadMode: title" + (f.tags.length ? "\ntags: " + f.tags.join(", ") : "") +
      "\n---\n\n# " + f.title + "\n\n" + f.body + "\n";
    writeFileSync(join(f.dir === "global" ? gDir : pDir, f.id + ".md"), text, "utf8");
  }
  const built = host.buildInjection({ sessionId: "session-p", preset: undefined });
  const hostLines = String(built.title).split("\n").filter((l) => l.startsWith("- (scope="));
  const mineLines = FIX.map((f) => preview({ scope: f.dir, id: f.id, title: f.title, tags: f.tags }).line);
  ok("宿主真算出 4 条索引行", hostLines.length === FIX.length, hostLines.length + " 条：" + hostLines.join(" ; "));
  ok("每一条宿主索引行都等于界面预览（逐字，忽略注入排序）",
    hostLines.slice().sort().join("\n") === mineLines.slice().sort().join("\n"),
    "\n宿主:\n      " + hostLines.join("\n      ") + "\n预览:\n      " + mineLines.join("\n      "));
  ok("正文不进索引（宿主与预览两侧都没有）",
    !built.title.includes("HOST-BODY") && !built.title.includes("PRIVATE-BODY") && !mineLines.join("\n").includes("BODY"), "");
  // 标题里放一条真的 locator 字样：行首那一条仍然是**唯一可复制**的定位参数。
  const anchored = /^- \(scope=(global|local|private), id=([A-Za-z0-9][A-Za-z0-9._-]{0,63})\) /;
  ok("行首 locator 逐条可解析且就是该条的 scope/id",
    hostLines.every((l) => {
      const hit = anchored.exec(l);
      return hit && mineLines.some((m) => m.startsWith("- (scope=" + hit[1] + ", id=" + hit[2] + ") "));
    }), hostLines.join(" ; "));
  const evil = hostLines.find((l) => l.includes("id=gamma"));
  ok("标题里混进的 locator 字样只是数据（不改变行首定位）",
    Boolean(evil) && anchored.test(evil) && evil.indexOf("id=evil") > evil.indexOf("「"), evil);
}

// ══ ③ mock UI：设置弹窗 / 列表行 / 用量面板 / 台账 ═════════════════════════
console.log("③ mock UI：设置弹窗、冲突出路、系统标签台账（合成 RPC 桩）");
const BODY_MARK = "BODY-绝不能进预览";
const TAG_NOTE_MARK = "TAGNOTE-标签备注绝不能进预览";
const SYSTEM_TAG = "规矩";
const notesStub = [
  // 旧冲突数据：带规则标签却是标题注入（宿主 listNotes 标 ruleConflict，注入时跳过这条）。
  // 最后一个标签摘不掉（界面就地拦），留第二个已登记标签让「摘掉规则标签」场景仍可达。
  { id: "rule", title: "规则贴 {{占位}}", loadMode: "title", tags: [SYSTEM_TAG, "示例"], priority: null,
    pinned: false, readOnly: false, ruleConflict: true, bytes: 210, body: BODY_MARK },
  { id: "plain", title: "普通贴", loadMode: "manual", tags: [], priority: 3,
    pinned: false, readOnly: false, ruleConflict: false, bytes: 40, body: BODY_MARK }
];
const listTagsValue = {
  // 宿主形态：系统项永远第一条、带 system: true，备注就是宿主的定义文本。
  tags: [
    { tag: SYSTEM_TAG, note: "系统标签：带它的便利贴是用户维护的规则贴", count: 1, system: true },
    { tag: "示例", note: TAG_NOTE_MARK, count: 2 },
    { tag: "约定", note: "", count: 0 }        // 另一个普通标签：当合并目标用
  ],
  unregistered: [],
  notes: 2
};
const statsValue = {
  fixed: { cap: 0, bytes: 0, notes: 0, skipped: 0, scopes: [] },
  automatic: { cap: 0, bytes: 0, notes: 0, skipped: 0, scopes: [] },
  title: { cap: 4096, bytes: 120, notes: 0, skipped: 0, scopes: [] },
  titleMaxBytes: 32, ruleTags: [], presenceRuleTags: [SYSTEM_TAG],
  ruleConflictsSkipped: 2, preset: null
};
function makeRpc(over) {
  return Object.assign({
    listNotes: async () => ({ ok: true, value: {
      notes: notesStub, dir: join(sandbox, ".dsh", "sticky-notes", "global", "notes"), label: "全局便利贴",
      allowedLoadModes: ["fixed", "automatic", "title", "manual", "disabled"],
      allowNoteOverrides: true, contentPolicy: "editable", limits: {}
    } }),
    listTags: async () => ({ ok: true, value: listTagsValue }),
    getConfig: async () => ({ ok: true, value: {
      scopes: {}, inject: {}, titleMaxBytes: 32,
      ruleTags: [],                              // 配置追加：空
      presenceRuleTags: [SYSTEM_TAG],            // 生效集合：内建规矩恒在，配置只能追加
      systemRuleTag: { tag: SYSTEM_TAG, note: "内建定义", count: 0, system: true }
    } }),
    saveNote: async () => ({ ok: true, value: { id: "rule" } }),
    registerTag: async () => ({ ok: true, value: { tag: "新标签" } }),
    updateTag: async () => ({ ok: true, value: { tag: "示例" } }),
    deleteTag: async () => ({ ok: true, value: { tag: "示例" } }),
    replaceTag: async () => ({ ok: true, value: { from: "示例", to: "别的" } }),
    reportClient: async () => ({ ok: true, value: { build: "stub", diskClientBuild: "stub", hostVersion: "stub", matches: true } }),
    getInjectionStats: async () => ({ ok: true, value: statsValue })
  }, over || {});
}
const rpcStub = makeRpc();

function collectNodes(node, test, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.props && test(node)) out.push(node);
  for (const child of node.children || []) collectNodes(child, test, out);
  return out;
}
function findNode(node, test) {
  if (!node || typeof node !== "object") return null;
  if (node.props && test(node)) return node;
  for (const child of node.children || []) {
    const hit = findNode(child, test);
    if (hit) return hit;
  }
  return null;
}
function textNodes(node, out = []) {
  if (typeof node === "string") { out.push(node); return out; }
  if (!node || typeof node !== "object") return out;
  for (const child of node.children || []) textNodes(child, out);
  return out;
}
const textOf = (node) => textNodes(node).join(" | ");
/** className 精确匹配（别把 ksn-tag-chip-count 当成 chip）。 */
const hasClass = (n, cls) => String((n.props && n.props.className) || "").split(/\s+/).includes(cls);
const byClass = (tree, cls) => collectNodes(tree, (n) => hasClass(n, cls));
function clickWhere(tree, test, label, misses) {
  const hit = findNode(tree, test);
  if (hit && typeof hit.props.onClick === "function") {
    hit.props.onClick({ stopPropagation() {}, preventDefault() {} });
    return true;
  }
  if (misses) misses.push(label);
  return false;
}
const byText = (tree, label, misses, tag) =>
  clickWhere(tree, (n) => typeof n.props.onClick === "function" && textNodes(n).join("").trim() === label,
    tag || ("button:" + label), misses);

/**
 * 一次跑完「渲染 → effect → 等异步」的多轮，并在指定轮次点按钮。
 * 关键：**同一次调用内**状态才连续（renderLoop 之间 hooks 会清空，等于重开界面）。
 */
async function drive(Component, props, steps, rounds) {
  const misses = [];
  hooks.length = 0;
  dirty = true;
  let tree = null;
  for (let round = 0; round < (rounds || 10); round++) {
    dirty = false;
    cursor = 0;
    tree = Component(props);
    for (const slot of hooks) {
      if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
    }
    await new Promise((r) => setTimeout(r, 5));
    for (const step of steps) if (step.at === round) {
      const stepResult = step.run(tree, misses);
      if (stepResult && typeof stepResult.then === "function") await stepResult;
    }
  }
  return { tree, misses };
}
const openSettingsStep = { at: 2, run: (t, m) => clickWhere(t,
  (n) => n.props && n.props["aria-label"] === "当前便利贴设置", "gear", m) };
const selectRowStep = (title) => ({ at: 1, run: (t, m) => clickWhere(t,
  (n) => hasClass(n, "ksn-note-item") && textNodes(n).join("").includes(title), "row:" + title, m) });
const helpButton = (tree, label) => findNode(tree, (n) =>
  n.type === "button" && hasClass(n, "ksn-help-btn") && n.props["aria-label"] === label);
const helpWrapOf = (tree, label) => collectNodes(tree, (n) => hasClass(n, "ksn-help-wrap")).find((wrap) =>
  Boolean(findNode(wrap, (n) => n.type === "button" && hasClass(n, "ksn-help-btn") && n.props["aria-label"] === label))) || null;
const helpPanels = (tree) => collectNodes(tree, (n) => hasClass(n, "ksn-help-pop"));
const openHelpStep = (label, at) => ({ at, run: (t, m) => clickWhere(t,
  (n) => n.type === "button" && hasClass(n, "ksn-help-btn") && n.props["aria-label"] === label,
  "help:" + label, m) });

const registrations = [];
const ctxStub = {
  remote: { $mount: async () => async () => {} },
  slots: {
    inject(key, cb) { cb(); },
    register(opts, component) { registrations.push({ slot: opts.name, key: opts.key || opts.id, component }); return () => {}; }
  },
  sidebarRightTabs: { register: () => () => {} },
  effect: () => {},
  get: (n) => (n === "remote.stickyNotes" ? rpcStub : undefined)
};
await client.apply(ctxStub);
const tabOf = (regs) => regs.filter((r) => r.slot === "sidebar.right.pane.tab").pop().component;
const tabReg = registrations.find((r) => r.slot === "sidebar.right.pane.tab");
const setReg = registrations.find((r) => r.slot === "settings.section");
ok("注册齐了（标签页 + 设置页）", Boolean(tabReg && setReg), JSON.stringify(registrations.map((r) => r.slot)));

/** 打开设置后的弹窗子树（只在弹窗里断言，正文区当然显示正文）。 */
const modalOf = (tree) => findNode(tree, (n) => hasClass(n, "ksn-modal"));

// —— 普通贴：从「手动读取」切到「标题注入」→ 预览出现、草稿状态如实标注 ——
{
  // 先只看「没选标题注入」的样子：手动读取不该冒出行预览。
  const before = await drive(tabReg.component, { sessionId: "s-1" }, [
    selectRowStep("普通贴"), openSettingsStep
  ], 5);
  const beforeTexts = textOf(modalOf(before.tree) || before.tree);
  ok("没选标题注入前不给行预览（这条现在是手动读取）",
    !beforeTexts.includes("标题注入 · 模型看到的就是这一行") && !beforeTexts.includes("这一行现在不进索引"),
    beforeTexts.slice(-260));

  const closed = await drive(tabReg.component, { sessionId: "s-1b" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) }
  ], 7);
  const closedTexts = textOf(modalOf(closed.tree) || closed.tree);
  ok("长说明默认不铺在主界面（写法与边界只在二级浮窗里）",
    !closedTexts.includes("场景 + 适用边界") && !closedTexts.includes("正文和标签备注都不进"),
    closedTexts.slice(-320));

  const { tree, misses } = await drive(tabReg.component, { sessionId: "s-1" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    openHelpStep("索引行说明", 5)
  ], 8);
  ok("交互步骤全部点到了（普通贴流程）", misses.length === 0, "misses=" + misses.join(","));
  const modal = modalOf(tree);
  const texts = textOf(modal || tree);
  const want = preview({ scope: "global", id: "plain", title: "普通贴", tags: [] }).line;
  ok("选「标题注入」→ 预览出现在设置弹窗里",
    Boolean(modal) && texts.includes("标题注入 · 模型看到的就是这一行") && texts.includes(want),
    "期望 " + want + "／实际 " + texts.slice(-320));
  ok("界面那一条与纯函数同结果（弹窗没自己再拼格式）",
    want === "- (scope=global, id=plain) 「普通贴」" && want === neut(want), want);
  ok("无标签 → 预览没有空「｜」段", !want.includes("｜"), want);
  ok("草稿未保存被如实标注（方式已从手动读取改掉）",
    texts.includes("按未保存草稿"), texts.slice(-320));
  ok("二级浮窗打开后：写法提示在场（场景 + 适用边界 / 标签不强制 / 不建议「经验」）",
    texts.includes("场景 + 适用边界") && texts.includes("标签不强制") && texts.includes("不建议用「经验」"),
    texts.slice(-320));
  ok("预览只含定位参数 + 标题 + 标签（弹窗里没有正文）",
    !texts.includes(BODY_MARK), "弹窗里命中正文标记");
  ok("标签备注不进弹窗（台账备注不外泄）", !texts.includes(TAG_NOTE_MARK), "弹窗里命中标签备注");
  ok("二级浮窗里说明「正文和标签备注都不进」的边界",
    texts.includes("正文和标签备注都不进"), texts.slice(-320));
}

// —— 二级浮窗触发：hover / 键盘 focus / 点击（触屏同路径）/ Esc；内容只在展开时出现 ——
{
  const titleBase = (extra, at) => [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    { at: at, run: (t, m) => {
      const btn = helpButton(t, "索引行说明");
      if (!btn) { m.push("索引行说明按钮"); return; }
      extra(btn);
    } }
  ];
  const hover = await drive(tabReg.component, { sessionId: "s-hover" }, titleBase((btn) => btn.props.onMouseEnter({}), 5), 8);
  const hoverTexts = textOf(modalOf(hover.tree) || hover.tree);
  const hoverBtn = helpButton(modalOf(hover.tree) || hover.tree, "索引行说明");
  ok("hover 打开二级浮窗", hoverTexts.includes("场景 + 适用边界"), hover.misses.join(","));
  ok("帮助按钮暴露展开状态与可访问名称",
    Boolean(hoverBtn) && hoverBtn.props["aria-expanded"] === "true" && typeof hoverBtn.props["aria-label"] === "string",
    JSON.stringify(hoverBtn && { expanded: hoverBtn.props["aria-expanded"], label: hoverBtn.props["aria-label"] }));
  const hoverModal = modalOf(hover.tree) || hover.tree;
  const hoverPanel = helpPanels(hoverModal).find((p) => p.props.id === "ksn-help-title-preview");
  ok("帮助按钮用 aria-describedby 关联说明，浮窗为可聚焦 region",
    Boolean(hoverBtn) && hoverBtn.props["aria-describedby"] === "ksn-help-title-preview"
    && Boolean(hoverPanel) && hoverPanel.props.role === "region"
    && hoverPanel.props.tabIndex === 0 && hoverPanel.props["aria-label"] === "索引行说明内容",
    JSON.stringify(hoverPanel && { role: hoverPanel.props.role, tabIndex: hoverPanel.props.tabIndex, label: hoverPanel.props["aria-label"], describedBy: hoverBtn && hoverBtn.props["aria-describedby"] }));

  const focus = await drive(tabReg.component, { sessionId: "s-focus" }, titleBase((btn) => btn.props.onFocus({ relatedTarget: null }), 5), 8);
  ok("键盘 focus 打开二级浮窗", textOf(modalOf(focus.tree) || focus.tree).includes("场景 + 适用边界"), focus.misses.join(","));

  const click = await drive(tabReg.component, { sessionId: "s-click" }, titleBase((btn) => btn.props.onClick({ stopPropagation() {} }), 5), 8);
  ok("点击（触屏同路径）打开二级浮窗", textOf(modalOf(click.tree) || click.tree).includes("场景 + 适用边界"), click.misses.join(","));

  // 悬停离开有 180ms 可取消延迟；指针跨过按钮→浮窗的 6px 空隙进入浮窗后取消关闭。
  const hoverStay = await drive(tabReg.component, { sessionId: "s-hover-stay" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    { at: 5, run: (t, m) => {
      const btn = helpButton(t, "索引行说明");
      if (!btn) { m.push("索引行说明按钮-hover"); return; }
      btn.props.onMouseEnter({});
    } },
    { at: 6, run: async (t, m) => {
      const modal = modalOf(t) || t;
      const wrap = helpWrapOf(modal, "索引行说明");
      const panel = helpPanels(modal).find((p) => p.props.id === "ksn-help-title-preview");
      if (!wrap || !panel) { m.push("索引行说明-wrap/panel"); return; }
      wrap.props.onMouseLeave();
      panel.props.onMouseEnter();
      await new Promise((r) => setTimeout(r, 260));
    } }
  ], 8);
  ok("跨过按钮→浮窗空隙不会闪关（移入浮窗取消延迟关闭）",
    textOf(modalOf(hoverStay.tree) || hoverStay.tree).includes("场景 + 适用边界"),
    hoverStay.misses.join(","));

  const hoverClose = await drive(tabReg.component, { sessionId: "s-hover-close" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    { at: 5, run: (t, m) => {
      const btn = helpButton(t, "索引行说明");
      if (!btn) { m.push("索引行说明按钮-hover-close"); return; }
      btn.props.onMouseEnter({});
    } },
    { at: 6, run: async (t, m) => {
      const wrap = helpWrapOf(modalOf(t) || t, "索引行说明");
      if (!wrap) { m.push("索引行说明-wrap-close"); return; }
      wrap.props.onMouseLeave();
      await new Promise((r) => setTimeout(r, 260));
    } }
  ], 8);
  ok("hover-only 离开后延迟关闭（不会残留展开或 timer 生效后仍亮着）",
    !textOf(modalOf(hoverClose.tree) || hoverClose.tree).includes("场景 + 适用边界"),
    hoverClose.misses.join(","));

  const single = await drive(tabReg.component, { sessionId: "s-single" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    openHelpStep("索引行说明", 5),
    openHelpStep("标签说明", 6)
  ], 9);
  const singlePanels = helpPanels(modalOf(single.tree) || single.tree);
  ok("模块内单激活：打开新帮助浮窗时旧浮窗静默关闭",
    singlePanels.length === 1 && singlePanels[0].props.id === "ksn-help-tags",
    "panels=" + singlePanels.map((p) => p.props.id).join(",") + "／misses=" + single.misses.join(","));

  let escStopped = false;
  const esc = await drive(tabReg.component, { sessionId: "s-esc" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    openHelpStep("索引行说明", 5),
    { at: 7, run: (t, m) => {
      const btn = helpButton(t, "索引行说明");
      if (!btn) { m.push("索引行说明按钮-esc"); return; }
      btn.props.onKeyDown({ key: "Escape", stopPropagation() { escStopped = true; }, preventDefault() {} });
    } }
  ], 10);
  const escTexts = textOf(modalOf(esc.tree) || esc.tree);
  ok("Esc 只关当前浮窗且不冒泡给父层（内容收起）",
    escStopped && !escTexts.includes("场景 + 适用边界"),
    "stopped=" + escStopped + "／" + escTexts.slice(-200));

  let escActiveStopped = false;
  const escActive = await drive(tabReg.component, { sessionId: "s-esc-active" }, [
    selectRowStep("普通贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "标题注入", m) },
    openHelpStep("索引行说明", 5),
    openHelpStep("标签说明", 6),
    { at: 8, run: (t, m) => {
      const btn = helpButton(t, "标签说明");
      if (!btn) { m.push("标签说明按钮-esc"); return; }
      btn.props.onKeyDown({ key: "Escape", stopPropagation() { escActiveStopped = true; }, preventDefault() {} });
    } }
  ], 11);
  const escActivePanels = helpPanels(modalOf(escActive.tree) || escActive.tree);
  ok("Esc 只关活跃浮窗（旧浮窗保持关闭，不连关多个）",
    escActiveStopped && escActivePanels.length === 0,
    "stopped=" + escActiveStopped + "／panels=" + escActivePanels.map((p) => p.props.id).join(",") + "／misses=" + escActive.misses.join(","));

  ok("帮助浮窗用 fixed 定位，不随滚动容器裁切",
    /\.ksn-help-pop\{[^}]*position:fixed/.test(clientSource), "CSS 缺少 .ksn-help-pop position:fixed");
  ok("帮助浮窗可滚动且键盘可聚焦",
    /\.ksn-help-pop\{[^}]*overflow-y:auto/.test(clientSource)
    && /\.ksn-help-pop:focus-visible\{/.test(clientSource), "CSS 缺少浮窗滚动或 focus-visible 样式");
  ok("帮助按钮命中区 24×24，视觉圆点 16×16",
    /\.ksn-help-btn\{[^}]*width:24px;height:24px/.test(clientSource)
    && /\.ksn-help-btn::before\{[^}]*width:16px;height:16px/.test(clientSource),
    "CSS 命中区或视觉尺寸不符合 24/16 要求");
  ok("帮助按钮有可见键盘焦点样式",
    /\.ksn-help-btn:focus-visible\{[^}]*(outline|box-shadow)/.test(clientSource), "CSS 缺少 focus-visible 样式");
  ok("规则冲突不再只靠 title 属性承载说明",
    !clientSource.includes('title: "带规则标签却用了按需读取'), "仍把长说明放在 title 里");
}

// —— 旧冲突（ruleConflict）：标成「不进索引」，出路＝摘标签 / 改方式；摘掉后回到正常口径 ——
{
  const { tree, misses } = await drive(tabReg.component, { sessionId: "s-2" }, [
    selectRowStep("规则贴"), openSettingsStep,
    openHelpStep("规则冲突说明", 4)
  ], 8);
  ok("交互步骤全部点到了（旧冲突流程）", misses.length === 0, "misses=" + misses.join(","));
  const texts = textOf(modalOf(tree) || tree);
  ok("旧冲突：预览小标题改成「这一行现在不进索引」",
    texts.includes("标题注入 · 这一行现在不进索引"), texts.slice(-320));
  ok("旧冲突：点名被挡的原因与标签",
    texts.includes("带规则标签「" + SYSTEM_TAG + "」") && texts.includes("被挡在标题索引外"), texts.slice(-320));
  ok("旧冲突：仍给出「修好之后」的那一行（按宿主口径中性化）",
    texts.includes(neut("- (scope=global, id=rule) 「规则贴 {{占位}}」｜" + SYSTEM_TAG)), texts.slice(-320));
  ok("旧冲突：出路写明摘标签与容纳正文的方式",
    texts.includes("摘掉") && texts.includes("固定注入"), texts.slice(-320));
  ok("旧冲突弹窗里也没有正文", !texts.includes(BODY_MARK), "命中正文标记");

  // 列表行上的轻量标记
  const list = await drive(tabReg.component, { sessionId: "s-2b" }, [], 4);
  const warns = byClass(list.tree, "ksn-note-warn");
  ok("列表行显示「⚠ 规则冲突」（宿主只标不改）",
    warns.length === 1 && textNodes(warns[0]).join("") === "⚠ 规则冲突", warns.length + " 个");

  // 摘掉规则标签 → 不再说「挡在索引外」，预览回到正常口径。
  const after = await drive(tabReg.component, { sessionId: "s-2c" }, [
    selectRowStep("规则贴"), openSettingsStep,
    { at: 4, run: (t, m) => clickWhere(t, (n) => n.props && n.props.title === "移除标签", "移除标签", m) }
  ], 8);
  ok("交互步骤全部点到了（摘标签流程）", after.misses.length === 0, "misses=" + after.misses.join(","));
  const afterTexts = textOf(modalOf(after.tree) || after.tree);
  ok("摘掉标签后：不再说「带规则标签的贴必须正文在场」（草稿已兼容）",
    !afterTexts.includes("带规则标签「" + SYSTEM_TAG + "」") && !afterTexts.includes("保存会被拒"),
    afterTexts.slice(-320));
  ok("摘掉标签后：仍未保存 ⇒ 这一行照样标着不进索引，并说明保存之后才出现",
    afterTexts.includes("标题注入 · 这一行现在不进索引") && afterTexts.includes("旧冲突数据：宿主只标不改；保存后才会进索引。"),
    afterTexts.slice(-320));
  ok("摘掉标签后：预览里也没有了「｜规矩」段",
    afterTexts.includes(neut("- (scope=global, id=rule) 「规则贴 {{占位}}」")) &&
      !afterTexts.includes("」｜" + SYSTEM_TAG), afterTexts.slice(-320));
}

// —— 手动读取 × 规则标签：保存会被拒；出路只报该作用域白名单里的方式 ——
{
  const { tree, misses } = await drive(tabReg.component, { sessionId: "s-3" }, [
    selectRowStep("规则贴"), openSettingsStep,
    { at: 4, run: (t, m) => byText(t, "手动读取", m) }
  ], 8);
  ok("交互步骤全部点到了（手动读取流程）", misses.length === 0, "misses=" + misses.join(","));
  const texts = textOf(modalOf(tree) || tree);
  ok("切到「手动读取」也提示冲突（按需读取两种都算）",
    texts.includes("保存会被拒") && texts.includes("带规则标签「" + SYSTEM_TAG + "」"), texts.slice(-320));
  ok("出路只报该作用域白名单里的兼容方式",
    texts.includes("固定注入 / 自动注入 / 禁用"), texts.slice(-320));
  ok("手动读取时不出现标题注入预览（那条口径不适用）",
    !texts.includes("标题注入 · 模型看到的就是这一行"), texts.slice(-200));
}

// —— 未知 id：明说不给预览、不编造 ——
{
  const broken = makeRpc({
    listNotes: async () => ({ ok: true, value: Object.assign({}, (await rpcStub.listNotes({})).value, {
      notes: [{ id: "", title: "没 id 的草稿", loadMode: "title", tags: [], ruleConflict: false, bytes: 1, body: BODY_MARK }]
    }) })
  });
  const regs = [];
  await client.apply(Object.assign({}, ctxStub, {
    get: (n) => (n === "remote.stickyNotes" ? broken : undefined),
    slots: { inject(key, cb) { cb(); }, register(opts, component) { regs.push({ slot: opts.name, component }); return () => {}; } }
  }));
  const { tree, misses } = await drive(tabOf(regs), { sessionId: "s-4" }, [openSettingsStep], 6);
  ok("交互步骤全部点到了（未知 id 流程）", misses.length === 0, "misses=" + misses.join(","));
  const texts = textOf(modalOf(tree) || tree);
  ok("id 未知：明说不给预览", texts.includes("这一行不给预览"), texts.slice(-300));
  ok("id 未知：不编一个 id 上去（弹窗里没有任何可复制的 locator）",
    !/- \(scope=[a-z]+, id=/i.test(texts), texts.slice(-300));
}

// —— 用量面板：presenceRuleTags 优先 / 旧宿主回退 / ruleConflictsSkipped 点名 ——
{
  const gaugeStep = { at: 2, run: (t, m) => clickWhere(t,
    (n) => n.props && n.props["aria-label"] === "查看本会话注入用量（只读）", "gauge", m) };
  const traceStep = { at: 2, run: (t, m) => clickWhere(t,
    (n) => n.props && n.props["aria-label"] === "查看本轮记录（会话日志，只读）", "trace", m) };
  const a = await drive(tabReg.component, { sessionId: "s-5" }, [gaugeStep], 6);
  ok("交互步骤全部点到了（用量面板）", a.misses.length === 0, "misses=" + a.misses.join(","));
  const texts = textOf(a.tree);
  ok("用量主界面不铺长说明（口径/只读/诊断默认收起）",
    !texts.includes("本窗口只读，没有修改入口") && !texts.includes("按生效加载方式统计") && !texts.includes("宿主 "),
    texts.slice(-300));
  ok("用量面板：在场标签取 presenceRuleTags", texts.includes("规则标签 " + SYSTEM_TAG), texts.slice(-300));
  ok("用量面板：被挡在索引外的条数点名叫在常驻状态栏（不插正文行）",
    texts.includes("冲突 2 条·去设置")
    && !texts.includes("另有 2 条因规则标签与「标题注入」冲突被挡在索引外")
    && byClass(modalOf(a.tree) || a.tree, "ksn-conflict").length === 0,
    texts.slice(-420));
  ok("用量面板不再内嵌本轮记录段（标题与行都移到独立窗口）",
    (texts.match(/本轮记录（会话日志）/g) || []).length === 0
    && !texts.includes("组装快照 seq"), texts.slice(-320));
  ok("标题长度口径统一为「标题长度上限」",
    texts.includes("标题长度上限 32 字节") && !texts.includes("主题长度上限"), texts.slice(-320));

  const warnHelp = await drive(tabReg.component, { sessionId: "s-5w" }, [
    gaugeStep, openHelpStep("警告与修复", 5)
  ], 7);
  const warnHelpTexts = textOf(modalOf(warnHelp.tree) || warnHelp.tree);
  ok("冲突长说明与修法继续收在就近 HelpTip",
    warnHelp.misses.length === 0
    && warnHelpTexts.includes("另有 2 条因规则标签与「标题注入」冲突被挡在索引外")
    && warnHelpTexts.includes("摘掉规则标签") && warnHelpTexts.includes("固定注入"),
    warnHelp.misses.join(",") + "／" + warnHelpTexts.slice(-360));

  const helpA = await drive(tabReg.component, { sessionId: "s-5h" }, [
    gaugeStep, openHelpStep("用量说明", 3)
  ], 7);
  const helpTexts = textOf(helpA.tree);
  ok("用量二级浮窗含只读说明，并指明本轮记录在旁栏独立窗口",
    helpTexts.includes("本窗口只读，没有修改入口") && helpTexts.includes("不是历史请求记录")
    && helpTexts.includes("旁栏独立的「本轮记录」窗口"), helpA.misses.join(",") + "／" + helpTexts.slice(-420));
  const helpEstimate = await drive(tabReg.component, { sessionId: "s-5e" }, [
    gaugeStep, openHelpStep("预估口径", 4)
  ], 7);
  const estimateHelpTexts = textOf(helpEstimate.tree);
  ok("预估口径按需查看（生效加载方式与写入限制）",
    estimateHelpTexts.includes("按生效加载方式统计") && estimateHelpTexts.includes("用工具写入会被直接拒绝"),
    helpEstimate.misses.join(",") + "／" + estimateHelpTexts.slice(-320));
  const helpB = await drive(tabReg.component, { sessionId: "s-5t" }, [
    traceStep, openHelpStep("本轮记录口径", 4)
  ], 7);
  const traceHelpTexts = textOf(helpB.tree);
  ok("本轮记录独立窗口的口径按需查看（不推断模型为何读取 / 仅原生读取）",
    helpB.misses.length === 0 && traceHelpTexts.includes("本轮记录（会话日志）")
    && traceHelpTexts.includes("不代表供应商收到") && traceHelpTexts.includes("仅原生 sticky_notes_read")
    && traceHelpTexts.includes("run_code/PTC 内部子调用不在此列"), helpB.misses.join(",") + "／" + traceHelpTexts.slice(-320));
  const helpC = await drive(tabReg.component, { sessionId: "s-5d" }, [
    gaugeStep, openHelpStep("诊断信息", 5)
  ], 8);
  const diagHelpTexts = textOf(helpC.tree);
  ok("诊断指纹按需查看（含客户端与磁盘宿主值）",
    diagHelpTexts.includes("客户端 ") && diagHelpTexts.includes("磁盘 ") && diagHelpTexts.includes("宿主 "),
    helpC.misses.join(",") + "／" + diagHelpTexts.slice(-260));

  const legacyRpc = makeRpc({
    getInjectionStats: async () => ({ ok: true, value: Object.assign({}, statsValue, {
      presenceRuleTags: undefined, ruleTags: ["约定"] }) })
  });
  const regs = [];
  await client.apply(Object.assign({}, ctxStub, {
    get: (n) => (n === "remote.stickyNotes" ? legacyRpc : undefined),
    slots: { inject(key, cb) { cb(); }, register(opts, component) { regs.push({ slot: opts.name, component }); return () => {}; } }
  }));
  const b = await drive(tabOf(regs), { sessionId: "s-6" }, [gaugeStep], 6);
  ok("旧宿主回退：只有 ruleTags 时也显示名单", textOf(b.tree).includes("规则标签 约定"), textOf(b.tree).slice(-300));
}

// —— 用量面板布局稳定：临时状态只占常驻状态栏，不插入正文流 ——
{
  const gaugeStep = { at: 2, run: (t, m) => clickWhere(t,
    (n) => n.props && n.props["aria-label"] === "查看本会话注入用量（只读）", "gauge", m) };
  async function usageWith(statsRpc, sessionId, extraSteps, rounds) {
    const regs = [];
    await client.apply(Object.assign({}, ctxStub, {
      get: (n) => (n === "remote.stickyNotes" ? statsRpc : undefined),
      slots: { inject(key, cb) { cb(); }, register(opts, component) { regs.push({ slot: opts.name, component }); return () => {}; } }
    }));
    return drive(tabOf(regs), { sessionId }, [gaugeStep].concat(extraSteps || []), rounds || 7);
  }
  const usageRpc = (patch) => makeRpc({
    getInjectionStats: async () => ({ ok: true, value: Object.assign({}, statsValue, patch) })
  });
  const modalBody = (tree) => findNode(modalOf(tree) || tree, (n) => hasClass(n, "ksn-modal-body"));
  const bodyShape = (tree) => (modalBody(tree) && modalBody(tree).children || [])
    .map((c) => (typeof c === "string" ? "#text" : String((c.props && c.props.className) || c.type)));
  const statusText = (tree) => {
    const status = findNode(modalOf(tree) || tree, (n) => hasClass(n, "ksn-modal-status"));
    return status ? textNodes(status).join("") : "";
  };

  const noWarn = await usageWith(usageRpc({ ruleConflictsSkipped: 0, diskClientBuild: "" }), "s-7a");
  const conflict2 = await usageWith(usageRpc({ ruleConflictsSkipped: 2, diskClientBuild: "" }), "s-7b");
  const conflict15 = await usageWith(usageRpc({ ruleConflictsSkipped: 15, diskClientBuild: "" }), "s-7c");
  const stale = await usageWith(usageRpc({ ruleConflictsSkipped: 0, diskClientBuild: "old-build" }), "s-7d");
  const both = await usageWith(usageRpc({ ruleConflictsSkipped: 15, diskClientBuild: "old-build" }), "s-7e");
  const shape = bodyShape(noWarn.tree);
  ok("用量弹窗：警告 0↔有、条数 2↔15 时正文结构不变（不插新增行）",
    shape.length > 0
    && shape.join("|") === bodyShape(conflict2.tree).join("|")
    && shape.join("|") === bodyShape(conflict15.tree).join("|")
    && shape.join("|") === bodyShape(stale.tree).join("|")
    && shape.join("|") === bodyShape(both.tree).join("|"),
    JSON.stringify({ base: shape, conflict2: bodyShape(conflict2.tree), both: bodyShape(both.tree) }));
  ok("用量弹窗：冲突与旧版警告只出现常驻状态栏，不进入可滚动正文",
    !textOf(modalBody(conflict2.tree)).includes("规则冲突")
    && !textOf(modalBody(stale.tree)).includes("旧版·硬刷新")
    && !textOf(modalBody(both.tree)).includes("规则冲突"),
    textOf(modalBody(both.tree)).slice(-320));
  ok("用量弹窗：状态栏无警告时为空，有条数/旧版时点名且可读",
    !statusText(noWarn.tree).includes("⚠")
    && statusText(conflict2.tree).includes("冲突 2 条·去设置")
    && statusText(conflict15.tree).includes("冲突 15 条·去设置")
    && statusText(stale.tree).includes("旧版·硬刷新")
    && statusText(both.tree).includes("冲突 15 条·去设置") && statusText(both.tree).includes("旧版·硬刷新"),
    JSON.stringify({ none: statusText(noWarn.tree), c2: statusText(conflict2.tree), stale: statusText(stale.tree), both: statusText(both.tree) }));
  const staleHelp = await usageWith(usageRpc({ ruleConflictsSkipped: 0, diskClientBuild: "old-build" }),
    "s-7f", [openHelpStep("警告与修复", 5)]);
  const staleHelpTexts = textOf(modalOf(staleHelp.tree) || staleHelp.tree);
  ok("旧版 bundle 的行动口径仍在就近 HelpTip",
    staleHelp.misses.length === 0 && staleHelpTexts.includes("硬刷新（Ctrl+Shift+R）") && staleHelpTexts.includes("旧 bundle"),
    staleHelp.misses.join(",") + "／" + staleHelpTexts.slice(-320));
  const detailHelp = await usageWith(usageRpc({
    ruleConflictsSkipped: 0, diskClientBuild: "",
    fixed: { cap: 8192, bytes: 640, notes: 2, skipped: 1,
      scopes: [{ label: "全局便利贴", notes: 2, bytes: 640 }] },
    automatic: { cap: 4096, bytes: 371, notes: 1, skipped: 0,
      scopes: [{ label: "会话便利贴", notes: 1, bytes: 371 }] },
    preset: "cordis"
  }), "s-7n", [openHelpStep("通道明细", 5)]);
  const detailHelpTexts = textOf(modalOf(detailHelp.tree) || detailHelp.tree);
  ok("通道长计数/作用域与元信息在「通道明细」HelpTip 可查",
    detailHelp.misses.length === 0
    && detailHelpTexts.includes("全局便利贴 2 条/640 字节")
    && detailHelpTexts.includes("跳过 1 条")
    && detailHelpTexts.includes("标题长度上限 32 字节")
    && detailHelpTexts.includes("局部预设 cordis"),
    detailHelp.misses.join(",") + "／" + detailHelpTexts.slice(-360));
  const loading = await usageWith(makeRpc({ getInjectionStats: () => new Promise(() => {}) }), "s-7g");
  ok("用量弹窗：读取状态在常驻状态栏，不插正文行",
    statusText(loading.tree).includes("读取中…")
    && !textOf(modalBody(loading.tree)).includes("读取中"),
    statusText(loading.tree));
  const failed = await usageWith(makeRpc({
    getInjectionStats: async () => { throw new Error("stats failed"); }
  }), "s-7h");
  ok("用量弹窗：读取失败与重试入口留在固定脚部附近，不插正文行",
    statusText(failed.tree).includes("预估失败，告警未知")
    && !textOf(modalBody(failed.tree)).includes("预估失败")
    && collectNodes(modalOf(failed.tree) || failed.tree, (n) => n.type === "button"
      && textNodes(n).join("").trim() === "刷新").length === 1,
    statusText(failed.tree));
  ok("加载/失败与有数据时正文骨架一致（三张通道卡与记录锚点常驻）",
    bodyShape(loading.tree).join("|") === shape.join("|")
    && bodyShape(failed.tree).join("|") === shape.join("|")
    && byClass(modalOf(loading.tree) || loading.tree, "ksn-stats-card").length === 3
    && byClass(modalOf(failed.tree) || failed.tree, "ksn-stats-card").length === 3,
    JSON.stringify({ base: shape, loading: bodyShape(loading.tree), failed: bodyShape(failed.tree) }));
  ok("从未成功时用等高占位卡显示「—」，不写成假 0",
    textOf(modalOf(loading.tree) || loading.tree).includes("已用 — / 上限 — 字节 · — 条")
    && textOf(modalOf(failed.tree) || failed.tree).includes("标题长度上限 —")
    && !textOf(modalOf(loading.tree) || loading.tree).includes("已用 0 /"),
    textOf(modalOf(loading.tree) || loading.tree).slice(-300));

  const refreshStep = { at: 4, run: (t, m) => byText(t, "刷新", m) };
  const sequenceRpc = (second) => {
    let calls = 0;
    return makeRpc({
      getInjectionStats: () => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({ ok: true, value: Object.assign({}, statsValue, {
            ruleConflictsSkipped: 2, diskClientBuild: "old-build",
            fixed: { cap: 8192, bytes: 640, notes: 2, skipped: 0,
              scopes: [{ label: "全局便利贴", notes: 2, bytes: 640 }] } }) });
        }
        return second();
      }
    });
  };
  const refreshLoading = await usageWith(sequenceRpc(() => new Promise(() => {})), "s-7i", [refreshStep]);
  ok("刷新中保留上次已知告警（明标上次预估，不当成已解决）",
    statusText(refreshLoading.tree).includes("读取中…")
    && statusText(refreshLoading.tree).includes("上次预估")
    && statusText(refreshLoading.tree).includes("旧版·硬刷新")
    && statusText(refreshLoading.tree).includes("冲突 2 条·去设置")
    && textOf(modalOf(refreshLoading.tree) || refreshLoading.tree).includes("已用 640 / 上限 8192 字节 · 2 条")
    && byClass(modalOf(refreshLoading.tree) || refreshLoading.tree, "ksn-stats-prev").length === 1
    && Boolean(helpButton(modalOf(refreshLoading.tree) || refreshLoading.tree, "警告与修复")),
    statusText(refreshLoading.tree));
  const refreshLoadingHelp = await usageWith(sequenceRpc(() => new Promise(() => {})), "s-7j",
    [refreshStep, openHelpStep("警告与修复", 6)], 8);
  const refreshLoadingHelpTexts = textOf(modalOf(refreshLoadingHelp.tree) || refreshLoadingHelp.tree);
  ok("刷新中保留修复说明，并写明本次尚未更新",
    refreshLoadingHelp.misses.length === 0
    && refreshLoadingHelpTexts.includes("上次预估（本次仍在读取，尚未更新）")
    && refreshLoadingHelpTexts.includes("另有 2 条因规则标签与「标题注入」冲突被挡在索引外"),
    refreshLoadingHelp.misses.join(",") + "／" + refreshLoadingHelpTexts.slice(-420));
  const refreshFailed = await usageWith(sequenceRpc(() => Promise.reject(new Error("stats failed"))), "s-7k",
    [refreshStep, openHelpStep("警告与修复", 6)], 8);
  const refreshFailedTexts = textOf(modalOf(refreshFailed.tree) || refreshFailed.tree);
  ok("刷新失败仍保留上次告警与修复说明，但不冒充新结果",
    refreshFailed.misses.length === 0
    && statusText(refreshFailed.tree).includes("预估失败")
    && statusText(refreshFailed.tree).includes("上次预估")
    && statusText(refreshFailed.tree).includes("旧版·硬刷新")
    && !statusText(refreshFailed.tree).includes("告警未知")
    && textOf(modalOf(refreshFailed.tree) || refreshFailed.tree).includes("已用 640 / 上限 8192 字节 · 2 条")
    && byClass(modalOf(refreshFailed.tree) || refreshFailed.tree, "ksn-stats-prev").length === 1
    && refreshFailedTexts.includes("上次预估（本次读取失败，尚未更新）"),
    refreshFailed.misses.join(",") + "／" + statusText(refreshFailed.tree) + "／" + refreshFailedTexts.slice(-420));

  const reopen = await usageWith(sequenceRpc(() => new Promise(() => {})), "s-7l", [
    { at: 4, run: (t, m) => byText(t, "关闭", m) },
    { at: 5, run: (t, m) => clickWhere(t,
      (n) => n.props && n.props["aria-label"] === "查看本会话注入用量（只读）", "gauge-reopen", m) }
  ], 9);
  ok("关窗再开不复用旧告警（重新进入读取中且无上次告警）",
    statusText(reopen.tree).includes("读取中…")
    && !statusText(reopen.tree).includes("上次预估")
    && !statusText(reopen.tree).includes("旧版·硬刷新")
    && !textOf(modalOf(reopen.tree) || reopen.tree).includes("旧版·硬刷新"),
    statusText(reopen.tree));

  {
    const regs = [];
    const sessionRpc = sequenceRpc(() => new Promise(() => {}));
    await client.apply(Object.assign({}, ctxStub, {
      get: (n) => (n === "remote.stickyNotes" ? sessionRpc : undefined),
      slots: { inject(key, cb) { cb(); }, register(opts, component) { regs.push({ slot: opts.name, component }); return () => {}; } }
    }));
    const props = { sessionId: "s-7m1" };
    const switched = await drive(tabOf(regs), props, [
      gaugeStep,
      { at: 4, run: () => { props.sessionId = "s-7m2"; return true; } }
    ], 7);
    ok("同窗切会话不复用上一会话告警",
      statusText(switched.tree).includes("读取中…")
      && !statusText(switched.tree).includes("上次预估")
      && !statusText(switched.tree).includes("旧版·硬刷新"),
      statusText(switched.tree));
  }

  ok("固定弹窗外框按视口设固定高度（不只 max-height 由内容撑）",
    /\.ksn-modal\.ksn-modal-fixed\{[^}]*height:min\(84vh,640px\)/.test(clientSource),
    "缺少固定弹窗 height");
  ok("固定弹窗正文是可收缩的滚动盒，并为滚动条预留宽度",
    /\.ksn-modal-body\{[^}]*flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-gutter:stable/.test(clientSource),
    "缺少 min-height:0 / overflow-y:auto / scrollbar-gutter:stable");
  ok("临时状态栏不参与正文排版（flex:none 的常驻槽位）",
    /\.ksn-modal-statusbar\{[^}]*flex:none/.test(clientSource)
    && /\.ksn-modal-statusbar\{[^}]*min-height:24px/.test(clientSource),
    "状态栏未固定占位");
  ok("状态栏关键动作使用独立不截断的紧凑槽位与短文案",
    /\.ksn-modal-status-state\{[^}]*flex:none/.test(clientSource)
    && /\.ksn-modal-status-warn\{[^}]*flex:none/.test(clientSource)
    && /\.ksn-modal-status-part\{[^}]*flex:none/.test(clientSource)
    && !clientSource.includes("ksn-modal-status-text")
    && clientSource.includes('warningParts.push("旧版·硬刷新")')
    && clientSource.includes('warningParts.push("冲突 " + ruleConflictsSkipped + " 条·去设置")'),
    "状态栏仍可能整体被省略号截断");
  {
    const actionsAt = clientSource.indexOf('className: "ksn-modal-actions between"');
    const refreshAt = clientSource.indexOf("props.onRefresh", actionsAt);
    const diagAt = clientSource.indexOf('className: "ksn-modal-diagnostics"');
    const closeAt = clientSource.indexOf('"关闭"', diagAt);
    ok("诊断入口移到固定脚部，给告警槽让出整行宽度",
      actionsAt >= 0 && refreshAt > actionsAt && diagAt > refreshAt && closeAt > diagAt,
      "诊断入口仍在状态栏");
  }
  ok("轨迹长元信息可换行不撑宽：计数槽可收缩，不再强制 nowrap",
    /\.ksn-ledger-head\{[^}]*min-width:0/.test(clientSource)
    && /\.ksn-ledger-name\{[^}]*flex:none/.test(clientSource)
    && /\.ksn-ledger-count\{[^}]*flex:1 1 auto;min-width:0/.test(clientSource)
    && /\.ksn-ledger-count\{[^}]*white-space:normal;overflow-wrap:anywhere/.test(clientSource),
    "trace ledger 计数仍不可收缩");
  ok("通道卡固定两行高度、元信息行固定高度，长明细转 HelpTip",
    /\.ksn-stats-card\{[^}]*height:50px/.test(clientSource)
    && /\.ksn-stats-card \.ksn-ledger-count\{[^}]*text-overflow:ellipsis/.test(clientSource)
    && /\.ksn-stats-meta\{[^}]*height:16px/.test(clientSource)
    && clientSource.includes('label: "通道明细"'),
    "通道卡高度仍随内容变化");
  ok("320 状态栏使用可读短词与不截断槽位，不隐藏 HelpTip",
    clientSource.includes("@media (max-width:340px)")
    && clientSource.includes(".ksn-modal-status-wide{display:none}.ksn-modal-status-narrow{display:inline}")
    && clientSource.includes('statusCompactText = "读取中"')
    && clientSource.includes('statusCompactText = warningParts.length > 0 ? "失败" : "失败，告警未知"')
    && clientSource.includes('label: "警告与修复"'),
    "窄屏状态栏仍靠截断或隐藏提示");
  ok("通道卡占位与上次预估来源有独立标识",
    clientSource.includes('className: "ksn-stats-prev"')
    && clientSource.includes("已用 — / 上限 — 字节 · — 条")
    && clientSource.includes("尚无成功的预估结果；通道卡用「—」占位，不用 0 冒充已读取。"),
    "占位/上次预估标识缺失");
}

// —— 标签台账：系统项不给改名 / 合并 / 删除；普通标签照旧 ——
{
  const goTags = { at: 1, run: (t, m) => byText(t, "标签管理", m) };
  const list = await drive(setReg.component, {}, [goTags], 5);
  ok("交互步骤全部点到了（台账列表）", list.misses.length === 0, "misses=" + list.misses.join(","));
  const texts = textOf(list.tree);
  const chips = byClass(list.tree, "ksn-tag-chip");
  const systemChip = chips.find((n) => n.props["data-system"] === "true");
  const normalChip = chips.find((n) => n.props["data-system"] !== "true");
  ok("台账三条都在（1 个系统项 + 2 个普通项）", chips.length === 3, "chips=" + chips.length);
  ok("系统项按宿主字段标成「系统」", Boolean(systemChip) && textNodes(systemChip).join("").includes("系统"),
    textOf(systemChip || list.tree).slice(0, 120));
  ok("系统项没有删除按钮（✕）",
    Boolean(systemChip) && collectNodes(systemChip, (n) => hasClass(n, "ksn-tag-x")).length === 0, "");
  ok("普通标签仍有删除入口（台账照旧可管）",
    Boolean(normalChip) && collectNodes(normalChip, (n) => hasClass(n, "ksn-tag-x")).length === 1, "");
  ok("普通标签创建入口保留（注册标签 + 姓名 + 备注 + 注册按钮）",
    texts.includes("注册标签") && texts.includes("姓名") && texts.includes("备注")
    && collectNodes(list.tree, (n) => typeof n.props.onClick === "function"
      && textNodes(n).join("").trim() === "注册").length === 1, texts.slice(0, 200));

  // 系统项详情：备注只读（读的是宿主定义文本），无删除 / 无保存，并说明挂摘在便利贴上。
  const detail = await drive(setReg.component, {}, [
    goTags,
    { at: 3, run: (t, m) => clickWhere(t, (n) => hasClass(n, "ksn-tag-chip") && n.props["data-system"] === "true",
      "系统 chip", m) }
  ], 7);
  ok("交互步骤全部点到了（系统项详情）", detail.misses.length === 0, "misses=" + detail.misses.join(","));
  const dTexts = textOf(detail.tree);
  ok("系统项详情标为「系统标签 · 规矩」", dTexts.includes("系统标签 · " + SYSTEM_TAG), dTexts.slice(-320));
  const noteInput = findNode(detail.tree, (n) => n.props && n.props.id === "ksn-tag-edit-note");
  const saveBtns = collectNodes(detail.tree, (n) => typeof n.props.onClick === "function"
    && textNodes(n).join("").trim() === "保存");
  const delBtns = collectNodes(detail.tree, (n) => typeof n.props.onClick === "function"
    && textNodes(n).join("").trim() === "删除");
  ok("系统项备注只读（disabled 且不给保存）",
    Boolean(noteInput) && noteInput.props.disabled === true && saveBtns.length === 0,
    "disabled=" + (noteInput && noteInput.props.disabled) + " 保存按钮=" + saveBtns.length);
  ok("系统项详情不给删除入口", delBtns.length === 0, "删除按钮=" + delBtns.length);
  ok("系统项说明「在便利贴上挂 / 摘」这条路不受影响", dTexts.includes("挂 / 摘"), dTexts.slice(-320));
  ok("系统项的备注就是宿主给的定义文本（界面不自己编）",
    Boolean(noteInput) && noteInput.props.value.includes("用户维护的规则贴"),
    noteInput && noteInput.props.value);

  // 普通标签详情：备注可改、删除与保存都在（台账照旧）。
  const normal = await drive(setReg.component, {}, [
    goTags,
    { at: 3, run: (t, m) => clickWhere(t, (n) => hasClass(n, "ksn-tag-chip") && n.props["data-system"] !== "true",
      "普通 chip", m) }
  ], 7);
  const nInput = findNode(normal.tree, (n) => n.props && n.props.id === "ksn-tag-edit-note");
  ok("普通标签可改备注（输入框可用）",
    Boolean(nInput) && !nInput.props.disabled && textOf(normal.tree).includes("编辑标签 · 示例"),
    JSON.stringify(nInput && nInput.props.disabled));
  ok("普通标签详情仍有删除 + 保存",
    collectNodes(normal.tree, (n) => typeof n.props.onClick === "function"
      && textNodes(n).join("").trim() === "删除").length === 1
    && collectNodes(normal.tree, (n) => typeof n.props.onClick === "function"
      && textNodes(n).join("").trim() === "保存").length >= 1, "");

  // 合并（替换）目标不含系统项（普通项在列）。
  // 轮次：1 进台账 → 3 点普通标签的 ✕（引用不为 0 → 「无法删除」窗）→ 5 点窗里的「替换」开合并窗。
  // 注意别再点一次「替换」：合并窗里那个同名按钮是确认，点了窗就关了。
  const replace = await drive(setReg.component, {}, [
    goTags,
    { at: 3, run: (t, m) => clickWhere(t, (n) => hasClass(n, "ksn-tag-x")
      && String(n.props["aria-label"] || "").includes("示例"), "示例的 ✕", m) },
    { at: 5, run: (t, m) => byText(t, "替换", m) }
  ], 9);
  ok("交互步骤全部点到了（替换弹窗）", replace.misses.length === 0, "misses=" + replace.misses.join(","));
  const selects = collectNodes(replace.tree, (n) => n.type === "select");
  const target = selects.length ? selects[selects.length - 1] : null;
  const options = target ? textNodes(target).join(",") : "";
  ok("替换（合并）目标里有普通标签、没有系统项也不是源标签",
    Boolean(target) && options.includes("约定") && !options.includes(SYSTEM_TAG) && !options.includes("示例"),
    "selects=" + selects.length + " 选项=" + options);
  ok("替换弹窗保留风险提示、去掉过时的「本版暂不落盘」",
    textOf(replace.tree).includes("替换会改写引用该标签的便利贴")
    && !textOf(replace.tree).includes("暂不落盘"), textOf(replace.tree).slice(-260));
}

// ══ ④ 指纹自查（本套件不盖章，只报当前值）════════════════════════════════
console.log("④ 客户端指纹（不盖章，只报数）");
{
  const LINE_RE = /^[ \t]*const CLIENT_BUILD = "[^"]*";[ \t]*$/gm;
  const hits = clientSource.match(LINE_RE) || [];
  const inline = (/^[ \t]*const CLIENT_BUILD = "([^"]*)";[ \t]*$/m.exec(clientSource) || [])[1] || "(缺)";
  const normalized = clientSource.replace(LINE_RE, '    const CLIENT_BUILD = "__CLIENT_BUILD__";').replace(/\n+$/, "");
  const computed = createHash("md5").update(normalized, "utf8").digest("hex").slice(0, 8);
  // 与宿主导出函数复核一次：本文件算出的值必须等于宿主算法算出的值（配方抄错就在这里红）。
  const viaHost = host.clientBuildHash(clientSource);
  console.log("  · 行内 " + inline + "／本文件算出 " + computed + "／宿主 clientBuildHash " + viaHost + "（盖章由协调人执行）");
  ok("CLIENT_BUILD 行仍然只有一处（盖章锚点没被破坏）", hits.length === 1, hits.length + " 处");
  ok("本文件的指纹配方与宿主一致", computed === viaHost, computed + " ≠ " + viaHost);
}

rmSync(sandbox, { recursive: true, force: true });
console.log("");
console.log(failed === 0 ? "标题预览自检通过。" : "标题预览自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
