/**
 * 离线自检：「本轮记录（会话日志）」拆分为独立窗口（合成夹具，不联网、不读真实数据、不打 build）。
 *
 * 与 create-tags-ui 同一模式：迷你 React 运行时直接加载 src/client/index.js 源码（CommonJS 包装），
 * 不经过 build、不加载 lib/（Host 正在改 lib/index.js，避免冲突）。
 *
 * 覆盖的主要路径（要求：用量窗保留、本轮记录移出；只读授权会话，不加新 RPC）：
 *   ① 旁栏新日志按钮在用量柱状按钮左侧，可访问名/说明与用量不混淆；
 *   ② 打开本轮记录才读 session.events（不读 getInjectionStats）；固定高宽骨架、正文进树；
 *   ③ 合成事件逐步内容进树、正文 marker 不外泄（解析未改，仅搬运视图）；
 *   ④ 关窗不触发新读取；重开独立重读；
 *   ⑤ 关窗后迟到的旧响应被丢弃（load-gate/abort 保护延迟返回），重开拿到新数据；
 *   ⑥ 失败独立：session.events 失败就地显示、骨架不变、可关闭；
 *   ⑦ 无会话/无 session.remote 时如实给「本轮记录不可用」口径；
 *   ⑧ 用量窗仍只读 stats：打开用量不碰 session.events，且用量窗内不再含「本轮记录（会话日志）」段；
 *   ⑨ 两个窗口互斥（data-active 只有一个 true），不使用新浏览器窗口。
 *
 * 运行：node tests/trace-window-ui.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, "src", "client", "index.js");

let failed = 0;
let passed = 0;
function ok(name, cond, detail) {
	if (cond) { passed += 1; console.log("  ✓ " + name); }
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

// ── 迷你 React 运行时（与 render-smoke 同款）────────────────────────────
const hooks = [];
let cursor = 0;
let dirty = false;

const React = {
	createElement(type, props, ...children) {
		const el = { type, props: props || {}, children: children.flat().filter((c) => c != null) };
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
		if (!prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k])) hooks[i] = { deps, fn };
	},
	useCallback(fn, deps) {
		const i = cursor++;
		const prev = hooks[i];
		if (!prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k])) hooks[i] = { deps, value: fn };
		return hooks[i].value;
	},
	useMemo(fn, deps) {
		const i = cursor++;
		const prev = hooks[i];
		if (!prev || !deps || !prev.deps || deps.some((d, k) => d !== prev.deps[k])) hooks[i] = { deps, value: fn() };
		return hooks[i].value;
	},
	useRef(v) {
		const i = cursor++;
		if (!hooks[i]) hooks[i] = { current: v };
		return hooks[i];
	}
};

// ── 浏览器环境桩 ───────────────────────────────────────────────────────
globalThis.window = { __ModuleLoader__: { load() {} } };
globalThis.document = {
	querySelector: () => ({}),
	createElement: () => ({ dataset: {} }),
	head: { appendChild() {} }
};

// ── 合成数据与 RPC 桩 ──────────────────────────────────────────────────
const notesStub = [
	{ id: "demo", title: "演示条目", loadMode: "fixed", tags: ["示例"], priority: 10, pinned: false, readOnly: false, bytes: 120, body: "正文" },
	{ id: "legacy", title: "旧便签", loadMode: "manual", tags: [], priority: null, pinned: false, readOnly: false, bytes: 40, body: "旧正文" }
];

const TRACE_BODY_MARKER = "TRACE-BODY-MARKER-DO-NOT-RENDER";
const traceRecords = [
	{ type: "event", event: { type: "turn/start", seq: 1, time: 1, data: { turn: 3 } } },
	{ type: "event", event: { type: "step/start", seq: 2, time: 2, data: { turn: 3, step: 1 } } },
	{ type: "event", event: { type: "request/header", seq: 3, time: 3, data: {
		reason: "change", startsSeries: true,
		header: { config: { provider: "stub-provider", model: "stub-model" }, tools: [{ name: "sticky_notes_read" }] }
	} } },
	{ type: "event", event: { type: "assistant/message", seq: 4, time: 4, data: { role: "assistant", content: [], stream: [] } } },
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
// 第二份内容（locator 不同），用于「迟到旧响应被丢弃、重开拿新数据」的判别。
const traceRecordsB = traceRecords.map((record) => JSON.parse(JSON.stringify(record)));
traceRecordsB[4].event.data.arguments = "{\"scope\":\"private\",\"id\":\"note-b\"}";
traceRecordsB[6].event.data.source.sections[1].text = "以下是便利贴的标题索引\n- (scope=private, id=note-b) 「可见标题」｜标签";

const state = { noSessionRemote: false };
const sessionCalls = [];
let sessionEventsImpl = async () => ({ ok: true, value: { cursor: 9, hasMore: false, records: traceRecords } });
const remoteSessionStub = {
	events: (args, signal) => { sessionCalls.push(args); return sessionEventsImpl(args, signal); }
};

const statsCalls = [];
const rpcStub = {
	listNotes: async () => ({ ok: true, value: {
		notes: notesStub,
		dir: "/tmp/x", label: "全局",
		allowedLoadModes: ["fixed", "manual", "title", "automatic", "disabled"], allowNoteOverrides: true,
		contentPolicy: "editable", limits: {}
	} }),
	createNote: async () => ({ ok: true, value: { id: "a", title: "t", loadMode: "fixed", body: "", tags: [] } }),
	saveNote: async () => ({ ok: true, value: { id: "a" } }),
	deleteNote: async () => ({ ok: true, value: { id: "a" } }),
	listTags: async () => ({ ok: true, value: { tags: [{ tag: "示例", note: "", count: 1 }], unregistered: [] } }),
	reportClient: async () => ({ ok: true, value: { build: "stub", diskClientBuild: "stub", hostVersion: "stub", matches: true } }),
	getInjectionStats: async () => {
		statsCalls.push(true);
		return { ok: true, value: {
			fixed: { cap: 8192, bytes: 640, notes: 2, skipped: 0, scopes: [{ label: "全局便利贴", notes: 2, bytes: 640 }] },
			automatic: { cap: 4096, bytes: 0, notes: 0, skipped: 0, scopes: [] },
			title: { cap: 4096, bytes: 0, notes: 0, skipped: 0, scopes: [] },
			titleMaxBytes: 32, ruleTags: ["规矩"], preset: "cordis"
		} };
	},
	getConfig: async () => ({ ok: true, value: { presenceRuleTags: ["规矩"] } })
};

const registrations = [];
const ctx = {
	remote: { $mount: async () => async () => {} },
	slots: {
		inject(key, cb) { cb(); },
		register(opts, component) { registrations.push({ slot: opts.name, component }); return () => {}; }
	},
	sidebarRightTabs: { register: () => () => {} },
	effect: () => {},
	get: (name) => {
		if (name === "remote.stickyNotes") return rpcStub;
		if (name === "remote.session") return state.noSessionRemote ? undefined : remoteSessionStub;
		return undefined;
	}
};

// ── 加载源码（CommonJS 包装，不经过 build）并 apply ────────────────────
const source = readFileSync(SRC, "utf8");
const mod = { exports: {} };
const req = (name) => { if (name === "react") return React; throw new Error("未预期的 require: " + name); };
new Function("require", "exports", "module", source)(req, mod.exports, mod);
await mod.exports.apply(ctx);

const tabReg = registrations.find((r) => r.slot === "sidebar.right.pane.tab");
if (!tabReg) {
	console.log("✗ 没有注册标签页主体，后续场景全部跳过");
	process.exit(1);
}

// ── 渲染与查找助手 ─────────────────────────────────────────────────────
async function renderTab() {
	let tree = null;
	// 至少渲染一轮：无脏状态时也要拿当前树（零轮会返回 null 树，误报「窗口消失」）。
	for (let round = 0; round < 10 && (dirty || round === 0); round++) {
		dirty = false;
		cursor = 0;
		tree = tabReg.component({ sessionId: "s" });
		for (const slot of hooks) {
			if (slot && typeof slot.fn === "function") { slot.fn(); slot.fn = null; }
		}
		await new Promise((r) => setTimeout(r, 5));
	}
	return tree;
}

function collectText(node, out = []) {
	if (typeof node === "string") { out.push(node); return out; }
	if (!node || typeof node !== "object") return out;
	for (const child of node.children || []) collectText(child, out);
	return out;
}
function findWithPath(node, test, path = []) {
	if (!node || typeof node !== "object") return null;
	const next = path.concat(node);
	if (node.props && test(node)) return next;
	for (const child of node.children || []) {
		const hit = findWithPath(child, test, next);
		if (hit) return hit;
	}
	return null;
}
const cls = (node) => String((node.props && node.props.className) || "");
const text = (node) => collectText(node).join("");
const findBy = (tree, test) => { const p = findWithPath(tree, test); return p ? p[p.length - 1] : null; };
const byAria = (tree, label) => findBy(tree, (n) => n.props && n.props["aria-label"] === label);
const byClass = (tree, name) => findBy(tree, (n) => cls(n).includes(name));
/** 收集所有满足条件的节点子树文本（取整棵子树，用于「用量窗内不再含本轮记录段」这类断言）。 */
function subtreeTexts(tree, test) {
	const out = [];
	const walk = (node) => {
		if (!node || typeof node !== "object") return;
		if (node.props && test(node)) out.push(text(node));
		for (const child of node.children || []) walk(child);
	};
	walk(tree);
	return out;
}

async function scenario(label, reset, run) {
	state.noSessionRemote = false;
	sessionCalls.length = 0;
	statsCalls.length = 0;
	sessionEventsImpl = async () => ({ ok: true, value: { cursor: 9, hasMore: false, records: traceRecords } });
	if (reset) reset();
	hooks.length = 0; // 场景间重置组件状态：上一场景留下的开窗/数据不带入下一场景
	cursor = 0;
	dirty = true;
	try {
		await run();
	} catch (error) {
		ok(label, false, "抛错 " + String((error && error.message) || error));
		return;
	}
}

console.log("── 旁栏按钮与独立窗口 ──");

await scenario("① 日志按钮紧挨用量按钮左侧，可访问名互不混淆", null, async () => {
	const tree = await renderTab();
	const toolbar = byClass(tree, "ksn-scope-toolbar");
	const buttons = (toolbar.children || []).filter((child) => child && child.props && child.props["aria-label"]);
	const labels = buttons.map((b) => b.props["aria-label"]);
	const traceIndex = labels.indexOf("查看本轮记录（会话日志，只读）");
	const gaugeIndex = labels.indexOf("查看本会话注入用量（只读）");
	ok("两个按钮都在工具栏且相邻（日志在用量左侧）", traceIndex >= 0 && gaugeIndex === traceIndex + 1, JSON.stringify(labels));
	ok("日志按钮有可访问名与说明（title）", Boolean(byAria(tree, "查看本轮记录（会话日志，只读）").props.title));
	const traceSvg = byAria(tree, "查看本轮记录（会话日志，只读）").children[0];
	const gaugeSvg = byAria(tree, "查看本会话注入用量（只读）").children[0];
	ok("图标字形不同（不与用量柱状混淆）", JSON.stringify(traceSvg.children) !== JSON.stringify(gaugeSvg.children));
});

await scenario("② 开本轮记录才读 Session.events，不碰 stats；固定骨架、正文进树", null, async () => {
	let tree = await renderTab();
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	ok("打开就读取已授权会话事件", sessionCalls.length === 1);
	ok("用量 RPC 保持沉默", statsCalls.length === 0);
	ok("复用固定模态骨架（ksn-modal-fixed）", Boolean(byClass(tree, "ksn-modal-fixed")));
	ok("标题为「本轮记录（会话日志）」", text(tree).includes("本轮记录（会话日志）"));
	ok("逐步内容进树（组装快照 seq 3）", text(tree).includes("组装快照 seq 3"));
	ok("读取 locator 进树（private/note-a · 成功）", text(tree).includes("private/note-a") && text(tree).includes("成功"));
	ok("正文 marker 不外泄（只记事实不载正文）", !text(tree).includes(TRACE_BODY_MARKER) && !text(tree).includes("伪装"));
});

await scenario("③ 关窗不触发新读取；重开独立重读", null, async () => {
	let tree = await renderTab();
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	const afterOpen = sessionCalls.length;
	ok("打开读取一次", afterOpen === 1);
	buttonClose(tree);
	tree = await renderTab();
	ok("关闭后窗口消失", !byClass(tree, "ksn-modal-fixed"));
	ok("关窗不触发新读取", sessionCalls.length === afterOpen);
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	ok("重开重新独立读取", sessionCalls.length === afterOpen + 1);
	ok("内容照常进树", text(tree).includes("组装快照 seq 3"));
	function buttonClose(t) { const p = findWithPath(t, (n) => n.type === "button" && text(n) === "关闭"); p[p.length - 1].props.onClick(); }
});

await scenario("④ 迟到的旧响应被丢弃，重开拿到新数据", null, async () => {
	let tree = await renderTab();
	let resolveFirst = null;
	const gate = new Promise((resolve) => { resolveFirst = resolve; });
	sessionEventsImpl = () => gate.then(() => ({ ok: true, value: { cursor: 9, hasMore: false, records: traceRecords } }));
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	ok("第一份读取已发出且未返回", sessionCalls.length === 1);
	findWithPath(tree, (n) => n.type === "button" && text(n) === "关闭").pop().props.onClick();
	tree = await renderTab();
	sessionEventsImpl = async () => ({ ok: true, value: { cursor: 9, hasMore: false, records: traceRecordsB } });
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	await new Promise((r) => setTimeout(r, 10));
	tree = await renderTab();
	resolveFirst();
	await new Promise((r) => setTimeout(r, 10));
	tree = await renderTab();
	ok("重开发出第二份读取", sessionCalls.length === 2);
	ok("窗口显示新数据（note-b），旧响应未串窗", text(tree).includes("private/note-b") && !text(tree).includes("private/note-a"));
});

console.log("── 失败与不可用口径 ──");

await scenario("⑤ session.events 失败就地显示，骨架不变、可关闭", null, async () => {
	let tree = await renderTab();
	sessionEventsImpl = async () => { throw new Error("session.events failed"); };
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	ok("失败文案就地显示", text(tree).includes("本轮记录读取失败"));
	ok("骨架仍是固定高宽弹窗", Boolean(byClass(tree, "ksn-modal-fixed")));
	const closeBtn = findBy(tree, (n) => n.type === "button" && text(n) === "关闭");
	ok("关闭可用", Boolean(closeBtn) && closeBtn.props.disabled !== true);
});

await scenario("⑥ 无 session.remote：如实给不可用口径", () => {
	state.noSessionRemote = true;
}, async () => {
	let tree = await renderTab();
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	ok("「本轮记录不可用：当前宿主没有可用的 session.events」", text(tree).includes("本轮记录不可用：当前宿主没有可用的 session.events"));
	ok("不发任何读取", sessionCalls.length === 0);
});

console.log("── 用量窗保持独立 ──");

await scenario("⑦ 用量窗只读 stats；不再含本轮记录段", null, async () => {
	let tree = await renderTab();
	byAria(tree, "查看本会话注入用量（只读）").props.onClick();
	tree = await renderTab();
	ok("打开用量只读 getInjectionStats", statsCalls.length === 1 && sessionCalls.length === 0);
	ok("用量窗标题在", text(tree).includes("本会话注入用量（只读）"));
	ok("预估段在", text(tree).includes("按当前设置预估"));
	const modalTexts = subtreeTexts(tree, (n) => cls(n).includes("ksn-modal-fixed"));
	ok("用量窗内不再有「本轮记录（会话日志）」段", modalTexts.length === 1 && !modalTexts[0].includes("本轮记录（会话日志）"),
		modalTexts.map((t) => t.slice(0, 60)).join(" | "));
});

await scenario("⑧ 两窗互斥：data-active 只有一个 true", null, async () => {
	let tree = await renderTab();
	byAria(tree, "查看本轮记录（会话日志，只读）").props.onClick();
	tree = await renderTab();
	ok("打开日志窗：日志按钮激活、用量未激活", byAria(tree, "查看本轮记录（会话日志，只读）").props["data-active"] === true
		&& byAria(tree, "查看本会话注入用量（只读）").props["data-active"] !== true);
	const fixedCount = subtreeTexts(tree, (n) => cls(n).includes("ksn-modal-fixed")).length;
	ok("同时只有一个固定弹窗", fixedCount === 1);
});

console.log("");
console.log("通过 " + passed + " 项" + (failed ? "，失败 " + failed + " 项" : "，全部绿色"));
process.exit(failed ? 1 : 0);
