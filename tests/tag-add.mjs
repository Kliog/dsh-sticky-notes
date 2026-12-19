/**
 * 离线自检：模型普通标签新增（0.1.24 开发版追加）。
 *
 * 全部在**沙箱 HOME** 里跑真代码路径（真 StickyNotesService / 真工具定义 / 真 tags.json 写盘）：
 *   ① 归一化同名直接复用（零写，响应给真实字面值）；
 *   ② 系统「规矩」的规范等价写法、配置追加的规则标签都不能当普通标签新增；
 *   ③ 无近似直接新增；有近似首次零写、最多 3 个候选、必须显式二次提交并给区分理由；
 *   ④ 确认令牌会话绑定、一次性、有界、过期作废；复查最新候选（候选变化要重新确认）；
 *   ⑤ 只开放新增：模型仍不能改 / 删 / 合并 / 替换；Remote 仍 15 个；旧用户 CRUD 语义不变；
 *   ⑥ 便签 strict-tags 语义不变：未注册仍拒，新增后可用；响应给出可原样引用的标签字面值。
 *
 * 不读真实便签、不调用模型、不启停任何服务、不联网。
 * 运行：node tests/tag-add.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const PLUGIN = new URL("../lib/index.js", import.meta.url).pathname;

let failed = 0;
let passed = 0;
function ok(name, cond, detail) {
	if (cond) { passed += 1; console.log("  ✓ " + name); }
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

let sandbox;
try {
	sandbox = mkdtempSync(join(tmpdir(), "sn-tag-add-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
	process.exit(0);
}
const root = join(sandbox, ".dsh", "sticky-notes");
mkdirSync(root, { recursive: true });
const initialTags = [
	{ name: "甲", note: "旧甲" },
	{ name: "乙", note: "" },
	{ name: "丙", note: "" },
	{ name: "项目复盘", note: "项目复盘备注" },
	{ name: "测试环境", note: "" },
	{ name: "待办", note: "" },
	{ name: "孤立项", note: "" },
	{ name: "API", note: "大写的" }
];
writeFileSync(join(root, "tags.json"), JSON.stringify({ version: 1, tags: initialTags }, null, "\t") + "\n");

const child = `
import { readFileSync } from "node:fs";
import { join } from "node:path";
const VALUES = {};
const seg = async (label, fn) => {
	try { const value = await fn(); VALUES[label] = value; console.log(JSON.stringify({ label, ok: true, value })); }
	catch (error) { console.log(JSON.stringify({ label, ok: false, error: String((error && error.message) || error) })); }
};
const err = async (fn) => { try { await fn(); return "未拒绝"; } catch (e) { return String((e && e.message) || e); } };
const mod = await import(${JSON.stringify(PLUGIN)});
const {
	StickyNotesService, defineStickyNotesTools, readTagRegistry, TAGS_FILE,
	normalizeTagName, tagNameKey, isSystemRuleTagKey, findSimilarTagNames,
	TAG_ADD_CONFIRM_TTL_MS, TAG_ADD_CONFIRM_MAX, TAG_ADD_CONFIRM_MAX_PER_SESSION
} = mod;
const d = () => {};
const ctx = { get: () => undefined, provide: () => d, on: () => d, effect: () => d, set: () => {}, reflect: { provide: () => d, get: () => undefined, set: () => {} }, scope: { get: () => undefined, reflect: { provide: () => d } } };
const svc = new StickyNotesService(ctx);
const tools = () => { const m = new Map(); for (const t of defineStickyNotesTools(svc)) m.set(t.name, t); return m; };
const text = (blocks) => (blocks || []).map((b) => (b && b.text) || "").join("\\n");
const A = { agent: { id: "session-a" } };
const B = { agent: { id: "session-b" } };
const C = { agent: { id: "session-c" } };
const D = { agent: { id: "session-d" } };
const E = { agent: { id: "session-e" } };
const F = { agent: { id: "session-f" } };
const G = { agent: { id: "session-g" } };
const ledgerBytes = () => { try { return readFileSync(TAGS_FILE, "utf8"); } catch { return "(缺失)"; } };
const ledgerNames = () => readTagRegistry().tags.map((t) => t.name);
const tokenOf = (out) => { const m = /confirmToken="([^"]+)"/.exec(String(out)); return m ? m[1] : ""; };
const add = async (args, exec) => text(await tools().get("sticky_notes_add_tag").execute(args, exec || A));

// ── ① 纯函数：归一化 / 系统等价 / 离线近似 ─────────────────────────────
await seg("norm-nfkc", () => normalizeTagName("　ＡＰＩ\\u200b　"));
await seg("norm-key", () => tagNameKey(" API "));
await seg("norm-system", () => ["规矩", " 规矩 ", "规\\u200b矩", "　规矩　", "规 矩"].map((x) => isSystemRuleTagKey(x)));
await seg("near-synonym", () => findSimilarTagNames("工作规划", ["工作安排", "甲"]));
await seg("near-limit", () => findSimilarTagNames("项目复盘表", ["项目复盘", "项目复盘A", "项目复盘B", "项目复盘C", "项目复盘D"], 3));
await seg("near-none-short", () => findSimilarTagNames("丁", ["甲", "乙", "丙"]));
await seg("near-excludes-system", () => findSimilarTagNames("规矩", ["规矩", "规 矩", "规则"]));
await seg("near-literal", () => findSimilarTagNames("项目（复盘）表", ["项目（复盘）"]));
await seg("near-casefold", () => findSimilarTagNames("ABC复盘", ["abc复盘表"]));
await seg("near-fullhalf-same", () => findSimilarTagNames("项目(复盘)", ["项目（复盘）"]));
await seg("constants", () => ({ ttl: TAG_ADD_CONFIRM_TTL_MS, max: TAG_ADD_CONFIRM_MAX, perSession: TAG_ADD_CONFIRM_MAX_PER_SESSION }));

// ── ② 归一化同名直接复用（零写）────────────────────────────────────────
await seg("reuse-before", () => ledgerBytes());
await seg("reuse-case", async () => await add({ name: " api ", note: "想改备注" }));
await seg("reuse-fullwidth", async () => await add({ name: "ＡＰＩ", note: "还是想改" }));
await seg("reuse-whitespace", async () => await add({ name: " 甲 ", note: "改旧甲" }));
await seg("reuse-after", () => ledgerBytes());

// ── ③ 系统「规矩」与配置规则标签不能当普通标签新增 ─────────────────────
await seg("system-before", () => ledgerBytes());
await seg("system-exact", () => err(() => add({ name: "规矩" })));
await seg("system-spaced", () => err(() => add({ name: "规 矩" })));
await seg("system-zw", () => err(() => add({ name: "规\\u200b矩" })));
await seg("system-fullspace", () => err(() => add({ name: "　规矩　" })));
await seg("system-after", () => ledgerBytes());
await seg("config-rule-set", async () => (await svc.saveConfig({ ruleTags: "规则丁" })).ruleTags);
await seg("config-rule-reject", () => err(() => add({ name: " 规则丁 " })));
await seg("config-rule-after", () => ledgerBytes());
await seg("config-rule-reset", async () => (await svc.saveConfig({ ruleTags: "" })).ruleTags);

// ── ④ 无近似直接新增 + 响应字面值 + strict-tags 不变 ────────────────────
await seg("create-strict-before", () => err(() => svc.createNoteForModel({ scope: "private", sessionId: "session-a", title: "旧语义", body: "x", tags: "未注册新标签", loadMode: "automatic" })));
await seg("add-direct", async () => await add({ name: " 丁 ", note: "  多行\\n备注  " }));
await seg("add-direct-ledger", () => {
	const parsed = JSON.parse(ledgerBytes());
	return { version: parsed.version, tags: parsed.tags, note: readTagRegistry().tags.find((t) => t.name === "丁")?.note };
});
await seg("add-direct-reuse", async () => await add({ name: "丁", note: "不该覆盖" }));
await seg("add-direct-note-still", () => readTagRegistry().tags.find((t) => t.name === "丁").note);
await seg("create-strict-after-ok", async () => (await svc.createNoteForModel({ scope: "private", sessionId: "session-a", title: "新标签可用", body: "x", tags: "丁", loadMode: "automatic" })).tags);
await seg("add-bad-name", () => err(() => add({ name: "甲,乙" })));
await seg("add-empty-name", () => err(() => add({ name: "   " })));
await seg("add-long-note", () => err(() => add({ name: "新长备注", note: "x".repeat(201) })));
await seg("add-bad-after-ledger", () => ledgerNames());

// ── ⑤ 有近似：首次零写、最多 3 候选、不能自报确认跳过 ───────────────────
await seg("near-before", () => ledgerBytes());
await seg("near-first", async () => await add({ name: "项目总结", note: "季度", confirmed: true, confirm: true, reason: "自报确认不算" }));
await seg("near-after-first", () => ledgerBytes());
await seg("near-reason-without-token", async () => await add({ name: "待办事项", reason: "先写理由但没有令牌" }));

// ── ⑥ 二次提交：理由校验 / 一次性 / 成功给字面值 ────────────────────────
await seg("confirm-generic", async () => {
	const first = await add({ name: "测试环境2" });
	const token = tokenOf(first);
	return await err(() => add({ name: "测试环境2", confirmToken: token, reason: "确认" }));
});
await seg("confirm-generic-reuse", async () => {
	const first = await add({ name: "测试环境2" });
	const token = tokenOf(first);
	await err(() => add({ name: "测试环境2", confirmToken: token, reason: "确认" }));
	return await err(() => add({ name: "测试环境2", confirmToken: token, reason: "与测试环境不同，这是预发专用" }));
});
await seg("confirm-short-reason", async () => {
	const first = await add({ name: "测试环境3" });
	const token = tokenOf(first);
	return err(() => add({ name: "测试环境3", confirmToken: token, reason: "不同" }));
});
await seg("confirm-name-mismatch", async () => {
	const first = await add({ name: "测试环境4" });
	const token = tokenOf(first);
	return err(() => add({ name: "测试环境5", confirmToken: token, reason: "这是另一个环境的专用标签" }));
});
await seg("confirm-ok", async () => {
	const first = await add({ name: "项目总结", note: "季度" });
	const token = tokenOf(first);
	const out = await add({ name: "项目总结", confirmToken: token, reason: "季度性复盘，与项目复盘不同" });
	return { first, token, out };
});
await seg("confirm-ok-ledger", () => ({ names: ledgerNames(), note: readTagRegistry().tags.find((t) => t.name === "项目总结")?.note }));
await seg("confirm-replay", () => err(() => add({ name: "项目总结", confirmToken: VALUES["confirm-ok"].token, reason: "再次重放这个令牌" })));
await seg("confirm-bad-token", () => err(() => add({ name: "全新标签X", confirmToken: "不存在的令牌", reason: "这是全新标签没有近似候选" })));

// ── ⑦ 会话绑定 / 缺少身份 ───────────────────────────────────────────────
await seg("session-issue", async () => {
	const first = await add({ name: "测试环境6" }, A);
	return { first, token: tokenOf(first) };
});
await seg("session-cross", async () => {
	const token = VALUES["session-issue"].token;
	const msg = await err(() => add({ name: "测试环境6", confirmToken: token, reason: "这是会话A的预发专用标签" }, B));
	return { msg, leaked: msg.includes("测试环境") || msg.includes("session-a") };
});
await seg("session-cross-ledger", () => ledgerNames().includes("测试环境6"));
await seg("session-own", async () => {
	const token = VALUES["session-issue"].token;
	return await add({ name: "测试环境6", confirmToken: token, reason: "这是会话A的预发专用标签" }, A);
});
await seg("no-identity", () => err(() => add({ name: "无身份标签", note: "" }, {})));
await seg("no-identity-ledger", () => ledgerNames().includes("无身份标签"));

// ── ⑧ 复查最新候选：候选变化要重新确认；候选清空要求重新提交 ───────────
await seg("recheck-issue", async () => {
	const first = await add({ name: "待办事项" }, B);
	return { first, token: tokenOf(first) };
});
await seg("recheck-user-adds-near", async () => { await svc.registerTag({ name: "待办清单" }); return "ok"; });
await seg("recheck-second", async () => {
	const token = VALUES["recheck-issue"].token;
	const out = await add({ name: "待办事项", confirmToken: token, reason: "待办事项是独立清单，不是待办" }, B);
	return { out, newToken: tokenOf(out) };
});
await seg("recheck-not-written", () => ledgerNames().includes("待办事项"));
await seg("recheck-confirm-new", async () => {
	const token = VALUES["recheck-second"].newToken;
	return await add({ name: "待办事项", confirmToken: token, reason: "待办事项是独立清单，不是待办" }, B);
});
await seg("recheck-final", () => ledgerNames().includes("待办事项"));
await seg("cleared-issue", async () => {
	const first = await add({ name: "孤立项新" }, C);
	return { first, token: tokenOf(first) };
});
await seg("cleared-user-deletes", async () => { await svc.deleteTag({ name: "孤立项" }); return ledgerNames(); });
await seg("cleared-second", async () => {
	const token = VALUES["cleared-issue"].token;
	return await add({ name: "孤立项新", confirmToken: token, reason: "已经没有任何近似候选了" }, C);
});
await seg("cleared-not-written", () => ledgerNames().includes("孤立项新"));
await seg("cleared-direct", async () => await add({ name: "孤立项新" }, C));
await seg("cleared-final", () => ledgerNames().includes("孤立项新"));

// ── ⑨ 有界 / 过期 ───────────────────────────────────────────────────────
await seg("bounds-issue", async () => {
	const tokens = [];
	for (let i = 0; i < TAG_ADD_CONFIRM_MAX_PER_SESSION + 1; i += 1) {
		const out = await add({ name: "项目复盘测试" + i }, D);
		tokens.push(tokenOf(out));
	}
	return tokens;
});
await seg("bounds-old", async () => {
	const old = VALUES["bounds-issue"][0];
	return err(() => add({ name: "项目复盘测试0", confirmToken: old, reason: "这是被有界队列淘汰的旧令牌" }, D));
});
await seg("bounds-new", async () => {
	const tokens = VALUES["bounds-issue"];
	const last = tokens[tokens.length - 1];
	return await add({ name: "项目复盘测试" + (tokens.length - 1), confirmToken: last, reason: "这是最新一枚待确认令牌" }, D);
});
await seg("expiry-issue", async () => {
	const realNow = Date.now;
	let fake = 1000000;
	Date.now = () => fake;
	try {
		const first = await add({ name: "项目复盘过期" }, E);
		const token = tokenOf(first);
		fake += TAG_ADD_CONFIRM_TTL_MS + 1;
		const msg = await err(() => add({ name: "项目复盘过期", confirmToken: token, reason: "过期之后不能再使用" }, E));
		return { token, msg };
	} finally {
		Date.now = realNow;
	}
});
await seg("expiry-not-written", () => ledgerNames().includes("项目复盘过期"));

// ── ⑩ 权限 / schema / 用户入口不变 ──────────────────────────────────────
await seg("tool-names", () => [...tools().keys()].sort());
await seg("tags-schema", () => Object.keys(tools().get("sticky_notes_tags").parameters.properties));
await seg("add-schema", () => Object.keys(tools().get("sticky_notes_add_tag").parameters.properties));
await seg("remote-methods", () => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(svc), "@deepseek-ai/dsh-typert-protocol/remote-methods").value.methods.map((m) => m.method));
await seg("user-register-duplicate", () => err(() => svc.registerTag({ name: "丁", note: "" })));
await seg("user-register-case-distinct", async () => { await svc.registerTag({ name: " api ", note: "用户另建" }); return ledgerNames(); });
await seg("user-crud", async () => {
	await svc.updateTag({ name: "用户标签", note: "用户改备注" }).catch(async () => { await svc.registerTag({ name: "用户标签", note: "用户备注" }); await svc.updateTag({ name: "用户标签", note: "用户改备注" }); });
	const del = await svc.deleteTag({ name: "用户标签" });
	return { deleted: del.deleted, names: ledgerNames() };
});
await seg("model-rule-note-create", () => err(() => svc.createNoteForModel({ scope: "private", sessionId: "session-a", title: "规则贴", body: "x", tags: "规矩", loadMode: "automatic" })));
await seg("model-no-edit-delete-merge", () => ["sticky_notes_update_tag", "sticky_notes_delete_tag", "sticky_notes_replace_tag", "sticky_notes_register_tag"].filter((n) => tools().has(n)));
await seg("no-extra-remote", () => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(svc), "@deepseek-ai/dsh-typert-protocol/remote-methods").value.methods.map((m) => m.method).filter((m) => m === "addTag" || m === "addTagForModel" || m.endsWith("ForModel")));

// ── ⑪ 回归：候选展示真实字面值 / 全半角替换使旧令牌失效 / 大小写折叠 / 短理由 ──
await seg("literal-register", async () => { await svc.registerTag({ name: "专项（复盘）", note: "全角" }); return ledgerNames(); });
await seg("literal-before", () => ledgerBytes());
await seg("literal-reuse-halfwidth", async () => await add({ name: "专项(复盘)", note: "想改备注" }));
await seg("literal-reuse-after", () => ledgerBytes());
await seg("literal-reuse-note", () => readTagRegistry().tags.find((t) => t.name === "专项（复盘）")?.note);
await seg("literal-issue", async () => {
	const first = await add({ name: "专项（复盘）表" }, F);
	return { first, token: tokenOf(first) };
});
await seg("literal-replace-halfwidth", async () => {
	await svc.deleteTag({ name: "专项（复盘）" });
	await svc.registerTag({ name: "专项(复盘)", note: "半角" });
	return ledgerNames();
});
await seg("literal-old-token", async () => {
	const token = VALUES["literal-issue"].token;
	const out = await add({ name: "专项（复盘）表", confirmToken: token, reason: "这是专项流程专用" }, F);
	return { out, newToken: tokenOf(out) };
});
await seg("literal-old-token-added", () => ledgerNames().includes("专项（复盘）表"));
await seg("literal-short-reason", async () => {
	const token = VALUES["literal-old-token"].newToken;
	return await add({ name: "专项（复盘）表", confirmToken: token, reason: "预发" }, F);
});
await seg("literal-short-reason-added", () => ledgerNames().includes("专项(复盘)表"));
await seg("casefold-register", async () => { await svc.registerTag({ name: "abc复盘表", note: "小写" }); return ledgerNames(); });
await seg("casefold-issue", async () => await add({ name: "ABC复盘" }, G));
await seg("casefold-not-added", () => ledgerNames().includes("ABC复盘"));
`;
const childPath = join(sandbox, "child.mjs");
writeFileSync(childPath, child);
const out = execFileSync(process.execPath, [childPath], {
	encoding: "utf8",
	env: Object.assign({}, process.env, { HOME: sandbox }),
	cwd: sandbox
});
const results = new Map();
for (const line of out.split("\n")) {
	if (!line.startsWith("{")) continue;
	try {
		const item = JSON.parse(line);
		results.set(item.label, item);
	} catch { /* 忽略非结果行 */ }
}
const value = (label) => (results.get(label) || {}).value;
const rejection = (label) => { const item = results.get(label) || {}; return item.error || String(item.value == null ? "" : item.value); };

console.log("① 纯函数：归一化 / 系统等价 / 离线近似");
ok("NFKC + 去零宽 + 空白折叠 + trim 得到 API", value("norm-nfkc") === "API", JSON.stringify(value("norm-nfkc")));
ok("判同键大小写折叠为 api", value("norm-key") === "api", JSON.stringify(value("norm-key")));
ok("系统「规矩」的规范等价写法全部识别（含空白 / 零宽 / 全角空格）",
	Array.isArray(value("norm-system")) && value("norm-system").every(Boolean), JSON.stringify(value("norm-system")));
ok("明确近义组命中（工作规划 ~ 工作安排）", Array.isArray(value("near-synonym")) && value("near-synonym").includes("工作安排"), JSON.stringify(value("near-synonym")));
ok("近似候选最多 3 个", Array.isArray(value("near-limit")) && value("near-limit").length === 3, JSON.stringify(value("near-limit")));
ok("单字标签不会互相误报近似（丁 vs 甲乙丙）", JSON.stringify(value("near-none-short")) === "[]", JSON.stringify(value("near-none-short")));
ok("系统标签不进近似候选", !(value("near-excludes-system") || []).includes("规矩"), JSON.stringify(value("near-excludes-system")));
ok("近似候选保持台账真实字面值（项目（复盘）不被改写成半角）", JSON.stringify(value("near-literal")) === JSON.stringify(["项目（复盘）"]), JSON.stringify(value("near-literal")));
ok("近似匹配大小写折叠（ABC复盘 ↔ abc复盘表）", Array.isArray(value("near-casefold")) && value("near-casefold").includes("abc复盘表"), JSON.stringify(value("near-casefold")));
ok("全/半角规范同名不互相报近似（属直接复用）", JSON.stringify(value("near-fullhalf-same")) === "[]", JSON.stringify(value("near-fullhalf-same")));
ok("有界/过期常量存在且合理（TTL>0 / max>=perSession）",
	Number(value("constants")?.ttl) > 0 && Number(value("constants")?.max) >= Number(value("constants")?.perSession), JSON.stringify(value("constants")));

console.log("② 归一化同名直接复用（零写）");
ok("大小写 / 空白归一化同名返回已有标签「API」", String(value("reuse-case")).includes("已存在") && String(value("reuse-case")).includes("原样引用：API"), String(value("reuse-case")));
ok("全角 ＡＰＩ 也复用「API」", String(value("reuse-fullwidth")).includes("原样引用：API"), String(value("reuse-fullwidth")));
ok("带空白的「 甲 」复用「甲」且不改备注", String(value("reuse-whitespace")).includes("原样引用：甲") && String(value("reuse-whitespace")).includes("旧甲"), String(value("reuse-whitespace")));
ok("复用全程零写（tags.json 逐字未动）", value("reuse-before") === value("reuse-after"), String(value("reuse-after")).slice(0, 120));

console.log("③ 系统 / 配置规则标签不能当普通标签新增");
for (const label of ["system-exact", "system-spaced", "system-zw", "system-fullspace"]) {
	ok(label + " 被拒并说明系统/规则标签", rejection(label).includes("系统标签") && rejection(label).includes("规则标签"), rejection(label));
}
ok("系统等价写法尝试全程零写", value("system-before") === value("system-after"));
ok("配置追加的规则标签不能被模型新增", rejection("config-rule-reject").includes("规则标签"), rejection("config-rule-reject"));
ok("配置规则标签拒绝后零写", value("config-rule-after") === value("system-after"));

console.log("④ 无近似直接新增 + strict-tags 不变");
ok("未注册标签写便签仍被严格模式拒绝", rejection("create-strict-before").includes("未注册的标签"), rejection("create-strict-before"));
ok("无近似时直接新增并给出真实字面值「丁」", String(value("add-direct")).includes("已新增普通标签「丁」") && String(value("add-direct")).includes("原样引用：丁"), String(value("add-direct")));
ok("新增落盘保留原 schema（version/tags/name/note）且备注单行化",
	value("add-direct-ledger")?.version === 1 && Array.isArray(value("add-direct-ledger")?.tags) &&
	value("add-direct-ledger")?.tags.every((t) => Object.keys(t).sort().join(",") === "name,note") &&
	value("add-direct-ledger")?.note === "多行 备注", JSON.stringify(value("add-direct-ledger")));
ok("再次同名直接复用且不覆盖备注", String(value("add-direct-reuse")).includes("已存在") && value("add-direct-note-still") === "多行 备注", String(value("add-direct-reuse")) + " / " + String(value("add-direct-note-still")));
ok("新增后便签可以引用该标签（strict-tags 放行）", JSON.stringify(value("create-strict-after-ok")) === JSON.stringify(["丁"]), JSON.stringify(value("create-strict-after-ok")));
ok("非法标签名（含逗号）仍被拒", rejection("add-bad-name").includes("逗号"), rejection("add-bad-name"));
ok("空标签名仍被拒", rejection("add-empty-name").includes("标签名不能为空"), rejection("add-empty-name"));
ok("超长备注被拒且未落盘", rejection("add-long-note").includes("备注") && !(value("add-bad-after-ledger") || []).includes("新长备注"), rejection("add-long-note"));

console.log("⑤ 有近似：首次零写、最多 3 候选、不能自报确认跳过");
ok("首次调用给出近似候选与确认令牌", String(value("near-first")).includes("未写入") && String(value("near-first")).includes("项目复盘") && /confirmToken="[a-f0-9]{32}"/.test(String(value("near-first"))), String(value("near-first")));
ok("首次调用（即使自报 confirmed/confirm/reason）零写", value("near-before") === value("near-after-first"));
ok("带 reason 但不带 token 不会跳过确认", String(value("near-reason-without-token")).includes("未写入") && String(value("near-reason-without-token")).includes("confirmToken="), String(value("near-reason-without-token")));

console.log("⑥ 二次提交：区分理由 / 一次性 / 成功给字面值");
ok("只写「确认」被拒", rejection("confirm-generic").includes("区分理由") || rejection("confirm-generic").includes("不能把"), rejection("confirm-generic"));
ok("理由只写泛词「不同」被拒", rejection("confirm-short-reason").includes("区分理由"), rejection("confirm-short-reason"));
ok("令牌与标签名不匹配被拒并作废", rejection("confirm-name-mismatch").includes("不匹配"), rejection("confirm-name-mismatch"));
ok("确认成功给出可引用字面值「项目总结」", String(value("confirm-ok")?.out).includes("已新增普通标签「项目总结」") && String(value("confirm-ok")?.out).includes("原样引用：项目总结"), String(value("confirm-ok")?.out));
ok("确认后标签落盘且备注正确", (value("confirm-ok-ledger")?.names || []).includes("项目总结") && value("confirm-ok-ledger")?.note === "季度", JSON.stringify(value("confirm-ok-ledger")));
ok("被拒的令牌不能再次使用（失败尝试也消耗一次性令牌）", ["无效", "已使用", "过期", "作废"].some((word) => rejection("confirm-generic-reuse").includes(word)), rejection("confirm-generic-reuse"));
ok("成功令牌重放被拒", rejection("confirm-replay").includes("无效") || rejection("confirm-replay").includes("已使用"), rejection("confirm-replay"));
ok("伪造令牌被拒且错误不点名候选/其他会话", !rejection("confirm-bad-token").includes("项目复盘") && !rejection("confirm-bad-token").includes("session-"), rejection("confirm-bad-token"));

console.log("⑦ 会话绑定 / 缺少身份");
ok("其他会话使用令牌被拒且错误不泄漏候选名或会话 id", String(value("session-cross")?.msg).includes("无效") && value("session-cross")?.leaked === false, JSON.stringify(value("session-cross")));
ok("跨会话尝试不创建标签", value("session-cross-ledger") === false);
ok("原会话仍可使用同一令牌（跨会话尝试不消耗他人令牌）", String(value("session-own")).includes("已新增普通标签「测试环境6」"), String(value("session-own")));
ok("没有会话身份时拒绝新增且不落盘", rejection("no-identity").includes("会话身份") && value("no-identity-ledger") === false, rejection("no-identity"));

console.log("⑧ 复查最新候选");
ok("用户中途新增近似标签 ⇒ 旧令牌二次提交要求重新确认、零写",
	String(value("recheck-second")?.out).includes("候选已更新") && String(value("recheck-second")?.out).includes("待办清单") &&
	/^[a-f0-9]{32}$/.test(String(value("recheck-second")?.newToken)) && value("recheck-not-written") === false,
	String(value("recheck-second")?.out));
ok("用最新令牌与理由可成功新增", String(value("recheck-confirm-new")).includes("已新增普通标签「待办事项」") && value("recheck-final") === true, String(value("recheck-confirm-new")));
ok("候选被用户删除后，旧令牌二次提交要求重新提交且零写",
	String(value("cleared-second")).includes("已无近似候选") && value("cleared-not-written") === false, String(value("cleared-second")));
ok("候选清空后重新提交（不带令牌）直接新增", String(value("cleared-direct")).includes("已新增普通标签「孤立项新」") && value("cleared-final") === true, String(value("cleared-direct")));

console.log("⑨ 有界 / 过期");
ok("每会话最多保留 4 枚待确认令牌（第 1 枚被淘汰）",
	(value("bounds-issue") || []).length === 5 && (rejection("bounds-old").includes("无效") || rejection("bounds-old").includes("过期")), rejection("bounds-old"));
ok("最新令牌仍有效并可成功确认", String(value("bounds-new")).includes("已新增普通标签「项目复盘测试4」"), String(value("bounds-new")));
ok("超过 TTL 的令牌被拒（过期）", String(value("expiry-issue")?.msg).includes("无效") || String(value("expiry-issue")?.msg).includes("过期"), JSON.stringify(value("expiry-issue")));
ok("过期拒绝不落盘", value("expiry-not-written") === false);

console.log("⑩ 权限 / schema / 用户入口不变");
ok("模型工具恰好 7 个（新增 add_tag，旧四个台账管理工具仍下线）",
	JSON.stringify(value("tool-names")) === JSON.stringify(["sticky_notes_add_tag", "sticky_notes_create", "sticky_notes_delete", "sticky_notes_edit", "sticky_notes_list", "sticky_notes_read", "sticky_notes_tags"]),
	JSON.stringify(value("tool-names")));
ok("sticky_notes_tags 参数 schema 保留原样（只有 name）", JSON.stringify(value("tags-schema")) === JSON.stringify(["name"]), JSON.stringify(value("tags-schema")));
ok("add_tag 参数含 name/note/confirmToken/reason，没有 confirmed 字段",
	JSON.stringify(value("add-schema")) === JSON.stringify(["name", "note", "confirmToken", "reason"]), JSON.stringify(value("add-schema")));
ok("Remote 方法仍为 15 个且无新增模型方法",
	Array.isArray(value("remote-methods")) && value("remote-methods").length === 15 && Array.isArray(value("no-extra-remote")) && value("no-extra-remote").length === 0,
	JSON.stringify(value("remote-methods")) + " / extra=" + JSON.stringify(results.get("no-extra-remote")));
ok("用户 registerTag 重名仍按旧语义拒绝", rejection("user-register-duplicate").includes("已存在同样标签"), rejection("user-register-duplicate"));
ok("用户 registerTag 大小写不同按旧语义仍可另建（不走模型归一化复用）", (value("user-register-case-distinct") || []).includes("api") && (value("user-register-case-distinct") || []).includes("API"), JSON.stringify(value("user-register-case-distinct")));
ok("用户台账 CRUD（改备注 / 删除）仍可用", value("user-crud")?.deleted === true && !(value("user-crud")?.names || []).includes("用户标签"), JSON.stringify(value("user-crud")));
ok("模型仍不能创建规则贴（规矩）", rejection("model-rule-note-create").includes("规则贴") || rejection("model-rule-note-create").includes("规则标签"), rejection("model-rule-note-create"));
ok("模型没有改 / 删 / 合并 / 替换标签的工具", JSON.stringify(value("model-no-edit-delete-merge")) === "[]", JSON.stringify(value("model-no-edit-delete-merge")));

console.log("⑪ 回归：真实字面值 / 全半角替换 / 大小写折叠 / 短理由");
ok("全/半角规范同名直接复用已有标签真实字面值「专项（复盘）」",
	String(value("literal-reuse-halfwidth")).includes("标签「专项（复盘）」已存在") && String(value("literal-reuse-halfwidth")).includes("原样引用：专项（复盘）") &&
	value("literal-before") === value("literal-reuse-after") && value("literal-reuse-note") === "全角",
	String(value("literal-reuse-halfwidth")));
ok("首次近似提示展示真实字面值「专项（复盘）」（不是半角替身）",
	String(value("literal-issue")?.first).includes("近似候选（最多 3 个）：「专项（复盘）」") &&
	!String(value("literal-issue")?.first).includes("近似候选（最多 3 个）：「专项(复盘)」") &&
	/confirmToken="[a-f0-9]{32}"/.test(String(value("literal-issue")?.first)),
	String(value("literal-issue")?.first));
ok("台账里的全角名替换成半角后，候选真实字面值变化 ⇒ 旧令牌失效并要求重新确认、零写",
	String(value("literal-old-token")?.out).includes("候选已更新") &&
	String(value("literal-old-token")?.out).includes("近似候选（最多 3 个）：「专项(复盘)」") &&
	/^[a-f0-9]{32}$/.test(String(value("literal-old-token")?.newToken)) && value("literal-old-token-added") === false,
	String(value("literal-old-token")?.out));
ok("短而清楚的区分理由「预发」可用并成功新增（新名按归一化落盘）", String(value("literal-short-reason")).includes("已新增普通标签「专项(复盘)表」") && String(value("literal-short-reason")).includes("原样引用：专项(复盘)表") && value("literal-short-reason-added") === true, String(value("literal-short-reason")));
ok("大小写折叠触发近似提示（ABC复盘 ↔ abc复盘表）且首次零写",
	String(value("casefold-issue")).includes("未写入") && String(value("casefold-issue")).includes("abc复盘表") && value("casefold-not-added") === false,
	String(value("casefold-issue")));

rmSync(sandbox, { recursive: true, force: true });
console.log(failed === 0 ? `模型普通标签新增自检通过（${passed} 项断言）。` : `模型普通标签新增自检失败：${failed} 项（通过 ${passed} 项）。`);
process.exit(failed === 0 ? 0 : 1);
