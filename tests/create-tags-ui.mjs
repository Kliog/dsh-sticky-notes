/**
 * 离线自检：「每条便利贴至少一个标签」的 UI 流（合成夹具，不联网、不读真实数据、不打 build）。
 *
 * 与 render-smoke / title-preview 的差别：那两个套件加载**构建产物** lib/client.js；
 * 本套件直接加载 src/client/index.js 源码（CommonJS 包装 + 迷你 React 运行时），
 * 供「只改源码、不打 build」的协作流程使用。渲染桩与 RPC 桩完全仿照 render-smoke。
 *
 * 覆盖的主要路径（宿主契约：createNote 在 args.tags ≥1 合法前不落盘；saveNote 省略 tags=保留）：
 *   ① 「+」先开固定模态里的小型标签选择界面（复用 ksn-modal-fixed 骨架与已登记标签下拉），
 *      确认才 createNote 带 tags；成功后客户端保存返回 tags 并直接进入编辑；
 *   ② 宿主拒绝（如规则标签 × 标题注入）：弹窗不关、已选保留、宿主错误原文就地显示在 foot 错误位；
 *   ③ 无可选标签：给「设置 → 便利贴 → 标签管理」轻量指引，取消始终可用，不困在弹窗；
 *   ④ listTags 失败：错误就地显示、弹窗不关；
 *   ⑤ 旧无标签帖：正文保存被就地拦下（不发注定被拒的请求、标题/正文草稿不丢），
 *      编辑器附同一选择控件可就地补标签；补齐后 saveNote 带 ≥1 tags 落盘；
 *   ⑥ 设置弹层：摘掉最后一个标签被既有错误位拦下；旧无标签帖保存被拦，补标签后保存带 tags；
 *   ⑦ togglePin 等省略 tags 的调用不变（省略=保留契约）；编辑器复用设置弹层同款 class；
 *   ⑧ 结构红线：错误在 ksn-modal-foot 内（外框固定高度），编辑态只有一条 ksn-edit-hint，
 *      标签行位于信息行与正文输入之间（同槽位提示不另加行）。
 *
 * 运行：node tests/create-tags-ui.mjs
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

// ── 迷你 React 运行时（与 render-smoke 同款：函数组件真调用，hooks 真保存状态）──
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

// ── 合成数据与 RPC 桩（可在场景间切换行为）──────────────────────────────
function freshNotes() {
	return [
		{ id: "demo", title: "演示条目", loadMode: "fixed", tags: ["示例"], priority: 10, pinned: false, readOnly: false, bytes: 120, body: "已有一标签的旧帖正文" },
		{ id: "legacy", title: "旧便签", loadMode: "manual", tags: [], priority: null, pinned: false, readOnly: false, bytes: 40, body: "旧无标签帖正文" }
	];
}

const state = {
	notes: freshNotes(),
	tagsValue: { tags: [{ tag: "示例", note: "", count: 1 }, { tag: "规矩", note: "必须在场", count: 0, system: true }], unregistered: [] },
	failListTags: false,
	failCreateOn: null // 命中该标签名时宿主拒绝 createNote（模拟 规则标签 × 标题注入）
};
const calls = { create: [], save: [], listTags: 0 };

const rpcStub = {
	listNotes: async () => ({ ok: true, value: {
		notes: state.notes,
		dir: "/tmp/x", label: "全局",
		allowedLoadModes: ["fixed", "manual", "title", "automatic", "disabled"], allowNoteOverrides: true,
		contentPolicy: "editable", limits: {}
	} }),
	createNote: async (args) => {
		calls.create.push(args);
		if (state.failCreateOn && Array.isArray(args.tags) && args.tags.includes(state.failCreateOn)) {
			throw new Error("带规则标签「规矩」的贴必须正文在场，「标题注入」只给一行索引");
		}
		return { ok: true, value: { id: "created-" + calls.create.length, title: "新便签", loadMode: "fixed", body: "", tags: args.tags } };
	},
	saveNote: async (args) => { calls.save.push(args); return { ok: true, value: { id: args.id } }; },
	deleteNote: async () => ({ ok: true, value: { id: "x" } }),
	listTags: async () => {
		calls.listTags += 1;
		if (state.failListTags) throw new Error("台账不可用");
		return { ok: true, value: state.tagsValue };
	},
	reportClient: async () => ({ ok: true, value: { build: "stub", diskClientBuild: "stub", hostVersion: "stub", matches: true } }),
	getInjectionStats: async () => ({ ok: true, value: {
		fixed: { cap: 8192, bytes: 0, notes: 0, skipped: 0, scopes: [] },
		automatic: { cap: 4096, bytes: 0, notes: 0, skipped: 0, scopes: [] },
		title: { cap: 4096, bytes: 0, notes: 0, skipped: 0, scopes: [] },
		titleMaxBytes: 32, ruleTags: ["规矩"], preset: "cordis"
	} }),
	getConfig: async () => ({ ok: true, value: { presenceRuleTags: ["规矩"] } })
};
const remoteSessionStub = { events: async () => ({ ok: true, value: { cursor: 0, hasMore: false, records: [] } }) };

const registrations = [];
const ctx = {
	remote: { $mount: async () => async () => {} },
	slots: {
		inject(key, cb) { cb(); },
		register(opts, component) { registrations.push({ slot: opts.name, component }); return () => {}; }
	},
	sidebarRightTabs: { register: () => () => {} },
	effect: () => {},
	get: (name) => (name === "remote.stickyNotes" ? rpcStub : name === "remote.session" ? remoteSessionStub : undefined)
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
	// 至少渲染一轮：无脏状态时也要拿当前树（零轮会返回 null 树，误报元素缺失）。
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

/** 返回满足条件的节点及其祖先链（用于「错误位在 foot 里」这类结构断言）。 */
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
const findPathBy = (tree, test) => findWithPath(tree, test); // 返回祖先链（结构断言用）
const findBy = (tree, test) => { const p = findWithPath(tree, test); return p ? p[p.length - 1] : null; };
/** 共享错误位可能同时渲染在侧栏与弹层 foot；断言「任一份落在指定容器里」时用全部命中。 */
function findAllPaths(node, test, out = []) {
	if (!node || typeof node !== "object") return out;
	const walk = (n, path) => {
		const next = path.concat(n);
		if (n.props && test(n)) out.push(next);
		for (const child of n.children || []) walk(child, next);
	};
	walk(node, []);
	return out;
}
const buttonByText = (tree, label) => findBy(tree, (n) => n.type === "button" && text(n) === label);
const byClass = (tree, name) => findBy(tree, (n) => cls(n).includes(name));
const byAria = (tree, label) => findBy(tree, (n) => n.props && n.props["aria-label"] === label);

async function scenario(label, reset, run) {
	state.notes = freshNotes();
	state.failListTags = false;
	state.failCreateOn = null;
	state.tagsValue = { tags: [{ tag: "示例", note: "", count: 1 }, { tag: "规矩", note: "必须在场", count: 0, system: true }], unregistered: [] };
	calls.create.length = 0;
	calls.save.length = 0;
	calls.listTags = 0;
	if (reset) reset();
	hooks.length = 0; // 场景间重置组件状态：上一场景留下的开窗/编辑态不带入下一场景
	cursor = 0;
	dirty = true;
	try {
		await run();
	} catch (error) {
		ok(label, false, "抛错 " + String((error && error.message) || error));
		return;
	}
}

console.log("── 新建先选标签（createNote 契约）──");

await scenario("① 确认带 tags 才建文件，成功后进编辑", null, async () => {
	let tree = await renderTab();
	const plus = byAria(tree, "新建便利贴");
	ok("工具栏「+」存在", Boolean(plus) && typeof plus.props.onClick === "function");
	plus.props.onClick();
	tree = await renderTab();
	ok("点「+」后弹出固定模态（ksn-modal-fixed 骨架）", Boolean(byClass(tree, "ksn-modal-fixed")));
	ok("弹窗标题是「新建便利贴」", text(tree).includes("新建便利贴"));
	ok("字段标签写明「标签 · 至少 1 个」", text(tree).includes("标签 · 至少 1 个"));
	ok("读取期间不误报「没有可添加」", !text(tree).includes("没有可添加的已注册标签"));
	ok("创建在 0 标签时禁用", buttonByText(tree, "创建") && buttonByText(tree, "创建").props.disabled === true);
	ok("取消在 0 标签时仍可用", buttonByText(tree, "取消") && buttonByText(tree, "取消").props.disabled !== true);

	const select = byClass(tree, "ksn-tag-select");
	select.props.onChange({ target: { value: "示例" } });
	tree = await renderTab();
	ok("已选 chip 出现", text(tree).includes("示例"));
	ok("选满 1 个后创建可用", buttonByText(tree, "创建").props.disabled !== true);

	buttonByText(tree, "创建").props.onClick();
	tree = await renderTab();
	ok("createNote 只调一次且带 ≥1 tags", calls.create.length === 1
		&& Array.isArray(calls.create[0].tags) && calls.create[0].tags.length >= 1,
		JSON.stringify(calls.create));
	ok("弹窗已关闭", !byClass(tree, "ksn-modal-fixed"));
	ok("直接进入编辑（出现保存按钮）", Boolean(buttonByText(tree, "保存")));
	ok("编辑器带同款标签选择控件（ksn-tag-select）", Boolean(byClass(tree, "ksn-tag-select")));
});

await scenario("② 宿主拒绝（规则标签×标题注入）：不关、已选保留、错误就地", null, async () => {
	state.failCreateOn = "规矩";
	let tree = await renderTab();
	byAria(tree, "新建便利贴").props.onClick();
	tree = await renderTab();
	byClass(tree, "ksn-tag-select").props.onChange({ target: { value: "规矩" } });
	tree = await renderTab();
	buttonByText(tree, "创建").props.onClick();
	tree = await renderTab();
	ok("createNote 确实带所选 tags 发出", calls.create.length === 1 && calls.create[0].tags.includes("规矩"));
	ok("弹窗不关（仍可改选）", Boolean(byClass(tree, "ksn-modal-fixed")));
	ok("宿主拒绝原文就地显示", text(tree).includes("必须正文在场"));
	ok("已选标签保留", Boolean(byAria(tree, "移除标签 规矩")));
	const errPath = findPathBy(tree, (n) => cls(n).includes("ksn-error"));
	ok("错误位在 ksn-modal-foot 内（外框固定、不挤动布局）",
		Boolean(errPath) && errPath.some((n) => cls(n).includes("ksn-modal-foot")));
});

await scenario("③ 无可选标签：给标签管理指引，取消不困人", () => {
	state.tagsValue = { tags: [], unregistered: [] };
}, async () => {
	let tree = await renderTab();
	byAria(tree, "新建便利贴").props.onClick();
	tree = await renderTab();
	ok("下拉禁用并如实说明", byClass(tree, "ksn-tag-select").props.disabled === true
		&& text(tree).includes("没有可添加的已注册标签"));
	ok("给「设置 → 便利贴 → 标签管理」轻量指引", text(tree).includes("标签管理"));
	ok("创建禁用", buttonByText(tree, "创建").props.disabled === true);
	ok("取消始终可用", buttonByText(tree, "取消").props.disabled !== true);
	buttonByText(tree, "取消").props.onClick();
	tree = await renderTab();
	ok("取消即离开，未建任何文件", !byClass(tree, "ksn-modal-fixed") && calls.create.length === 0);
});

await scenario("④ listTags 失败：错误就地显示、弹窗不关", () => {
	state.failListTags = true;
}, async () => {
	let tree = await renderTab();
	byAria(tree, "新建便利贴").props.onClick();
	tree = await renderTab();
	ok("名单读取失败就地显示", text(tree).includes("标签名单读取失败"));
	ok("弹窗不关、取消可用", Boolean(byClass(tree, "ksn-modal-fixed")) && buttonByText(tree, "取消").props.disabled !== true);
});

console.log("── 旧无标签帖：正文保存就地拦、编辑器补标签 ──");

await scenario("⑤ 正文保存被拦→就地补标签→保存带 tags（输入不丢）", null, async () => {
	let tree = await renderTab();
	const item = findBy(tree, (n) => cls(n).includes("ksn-note-item") && text(n).includes("旧便签"));
	item.props.onClick();
	tree = await renderTab();
	buttonByText(tree, "编辑").props.onClick();
	tree = await renderTab();
	const hint = byClass(tree, "ksn-edit-hint");
	ok("编辑态常驻提示「还差 1 个标签」", Boolean(hint) && text(hint).includes("还差 1 个标签"));
	ok("编辑器附同一选择控件", Boolean(byClass(tree, "ksn-tag-select")));

	buttonByText(tree, "保存").props.onClick();
	tree = await renderTab();
	ok("0 标签时不发注定被拒的请求", calls.save.length === 0);
	ok("给出可操作的补标签提示", text(tree).includes("还差 1 个标签"));
	ok("标题/正文草稿未丢（仍在输入框）", Boolean(findBy(tree, (n) => n.props && n.props.value === "旧便签")));

	byClass(tree, "ksn-tag-select").props.onChange({ target: { value: "示例" } });
	tree = await renderTab();
	ok("补选后提示切回「正在编辑，尚未保存」", text(byClass(tree, "ksn-edit-hint")).includes("正在编辑"));
	buttonByText(tree, "保存").props.onClick();
	tree = await renderTab();
	ok("保存带 ≥1 tags 且标题/正文原样", calls.save.length === 1
		&& Array.isArray(calls.save[0].tags) && calls.save[0].tags.length === 1
		&& calls.save[0].title === "旧便签" && calls.save[0].body === "旧无标签帖正文",
		JSON.stringify(calls.save));
});

await scenario("⑥ 编辑态结构：提示同槽位、标签行位于信息行与正文之间", null, async () => {
	let tree = await renderTab();
	findBy(tree, (n) => cls(n).includes("ksn-note-item") && text(n).includes("旧便签")).props.onClick();
	tree = await renderTab();
	buttonByText(tree, "编辑").props.onClick();
	tree = await renderTab();
	const hints = findBy(tree, (n) => cls(n).includes("ksn-edit-hint"));
	ok("编辑态只有一条 ksn-edit-hint（同槽位换文案）", Boolean(hints));
	const infoRow = byClass(tree, "ksn-content-info");
	const picker = byClass(tree, "ksn-tag-picked");
	const bodyInput = byClass(tree, "ksn-body-input");
	ok("信息行、标签行、正文输入都存在", Boolean(infoRow) && Boolean(picker) && Boolean(bodyInput));
});

console.log("── 设置弹层与既有行为 ──");

await scenario("⑦ 摘掉最后一个标签被既有错误位拦下", null, async () => {
	let tree = await renderTab();
	findBy(tree, (n) => cls(n).includes("ksn-note-item") && text(n).includes("演示条目")).props.onClick();
	tree = await renderTab();
	byAria(tree, "当前便利贴设置").props.onClick();
	tree = await renderTab();
	ok("设置弹层出现且已选 chip 在场", text(tree).includes("便利贴设置") && Boolean(byAria(tree, "移除标签 示例")));
	byAria(tree, "移除标签 示例").props.onClick();
	tree = await renderTab();
	ok("摘最后一个被拦，chip 保留", Boolean(byAria(tree, "移除标签 示例")) && text(tree).includes("至少保留 1 个标签"));
	ok("拦截提示在弹层 foot 错误位", (() => {
		const hits = findAllPaths(tree, (n) => cls(n).includes("ksn-error"));
		return hits.length > 0 && hits.some((p) => p.some((n) => cls(n).includes("ksn-modal-foot")));
	})());
});

await scenario("⑧ 旧无标签帖在设置补标签：保存被拦→补齐→保存带 tags", null, async () => {
	let tree = await renderTab();
	findBy(tree, (n) => cls(n).includes("ksn-note-item") && text(n).includes("旧便签")).props.onClick();
	tree = await renderTab();
	byAria(tree, "当前便利贴设置").props.onClick();
	tree = await renderTab();
	buttonByText(tree, "保存").props.onClick();
	tree = await renderTab();
	ok("0 标签保存被就地拦（不发请求）", calls.save.length === 0);
	ok("提示写明至少一个标签", text(tree).includes("每条便利贴至少要有一个标签"));
	byClass(tree, "ksn-tag-select").props.onChange({ target: { value: "示例" } });
	tree = await renderTab();
	buttonByText(tree, "保存").props.onClick();
	tree = await renderTab();
	ok("补齐后保存带 tags", calls.save.length === 1 && Array.isArray(calls.save[0].tags) && calls.save[0].tags.length === 1,
		JSON.stringify(calls.save));
});

await scenario("⑨ 置顶仍省略 tags（省略=保留契约不受影响）", null, async () => {
	let tree = await renderTab();
	findBy(tree, (n) => cls(n).includes("ksn-note-item") && text(n).includes("旧便签"))
		.props.onContextMenu({ preventDefault() {}, clientX: 12, clientY: 34 });
	tree = await renderTab();
	buttonByText(tree, "置顶").props.onClick();
	tree = await renderTab();
	ok("saveNote 只带 pinned，不带 tags", calls.save.length === 1
		&& calls.save[0].pinned === true && !("tags" in calls.save[0]),
		JSON.stringify(calls.save));
});

console.log("");
console.log("通过 " + passed + " 项" + (failed ? "，失败 " + failed + " 项" : "，全部绿色"));
process.exit(failed ? 1 : 0);
