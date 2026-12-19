/**
 * 离线自检：至少一个合法标签（宿主是最终门槛）。
 *
 * 用户硬性要求：帖子（便利贴）必须至少挂一个已登记标签。判据只有一条——
 * **任何一次落盘后，结果标签列表长度 ≥ 1**（系统标签「规矩」内建合法，无须注册）；
 * 不看作用域、不看加载方式、不看调用方。
 *
 * 本套件钉住六条线，全部在**沙箱 HOME** 里跑真代码路径（真 StickyNotesService / 真工具定义）：
 *   ① 新建即有标签：createNote 的 args.tags 必填 ≥1 合法，拒绝零落盘（不 mkdir、不写文件）；
 *   ② 保存末尾验证：saveNote 省略 tags 保留原值，但移除最后一个标签 / 清空标签一律拒绝；
 *   ③ 旧无标签便签：不自动改、列表 / 读取 / 注入行为不变、删除仍允许，修改前先补标签；
 *   ④ 模型路径：createNoteForModel / saveNoteForModel / sticky_notes_create / sticky_notes_edit 同门槛；
 *   ⑤ 批量保护：replaceTag 落点必为非空合法标签，deleteTag 引用 >0 拒绝（旧语义不变）；
 *   ⑥ 预检同门槛：precheckWrite 与保存 / 新建同一拒绝（先建后存不留半成品）。
 *
 * 隔离手法与 tests/tags.mjs 相同：子进程 HOME → 临时沙箱，插件的 NOTES_ROOT 落在沙箱里。
 * 不读真实便签、不调用模型、不启停任何服务、零网络。
 *
 * 运行：node tests/require-tag.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const PLUGIN = new URL("../lib/index.js", import.meta.url).pathname;

let failed = 0;
function ok(name, cond, detail) {
	if (cond) console.log("  ✓ " + name);
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

// 环境依赖：本套件要在临时目录里造沙箱 HOME 跑真写路径。
// 只读文件策略的会话写不了任何位置——响亮地跳过，而不是甩一段 EACCES 栈。
let sandbox;
try {
	sandbox = mkdtempSync(join(tmpdir(), "sn-require-tag-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
	process.exit(0);
}
const root = join(sandbox, ".dsh", "sticky-notes");
const gDir = join(root, "global", "notes");
const pDir = join(root, "private", "sessions", "session-x", "notes");
mkdirSync(gDir, { recursive: true });
mkdirSync(pDir, { recursive: true });

// 旧无标签便签夹具（历史存量形态）：global 一条 fixed、private 一条 automatic。
// 它们代表「旧数据」：不自动改、照常列出 / 读取 / 注入；被修改时才要求补标签。
writeFileSync(join(gDir, "legacy-fixed.md"), "---\nloadMode: fixed\n---\n\n# 旧固定贴\n\n旧正文\n");
writeFileSync(join(pDir, "legacy-auto.md"), "---\nloadMode: automatic\n---\n\n# 旧自动贴\n\n旧正文\n");

// 子进程：同一份插件代码，HOME 在沙箱里。
const child = `
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
const seg = async (label, fn) => {
	try { const value = await fn(); console.log(JSON.stringify({ label, ok: true, value })); }
	catch (error) { console.log(JSON.stringify({ label, ok: false, error: String((error && error.message) || error) })); }
};
const err = async (fn) => { try { await fn(); return "未拒绝"; } catch (e) { return String((e && e.message) || e); } };
const mod = await import(${JSON.stringify(PLUGIN)});
const { StickyNotesService, defineStickyNotesTools, buildInjection } = mod;
const d = () => {};
const ctx = { get: () => undefined, provide: () => d, on: () => d, effect: () => d, set: () => {}, reflect: { provide: () => d, get: () => undefined, set: () => {} }, scope: { get: () => undefined, reflect: { provide: () => d } } };
const svc = new StickyNotesService(ctx);
const EXEC = { agent: { id: "session-x" } };
const ROOT = join(process.env.HOME, ".dsh", "sticky-notes");
const G = join(ROOT, "global", "notes");
const P = join(ROOT, "private", "sessions", "session-x", "notes");
const PRIV_CFG = join(ROOT, "private", "config.yaml");
const bytes = (p) => { try { return readFileSync(p, "utf8"); } catch { return "(缺失)"; } };
const listed = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };
const tools = () => { const m = new Map(); for (const t of defineStickyNotesTools(svc)) m.set(t.name, t); return m; };
const text = (blocks) => (blocks || []).map((b) => (b && b.text) || "").join("\\n");

await seg("register-jia", async () => (await svc.registerTag({ name: "甲", note: "测试标签" })).tag);

// ── ① 新建即有标签（createNote）─────────────────────────────────────
await seg("create-no-tags", () => err(() => svc.createNote({ scope: "global", title: "无签新建" })));
await seg("create-no-tags-zero-trace", () => {
	// 拒绝必须零落盘：私有作用域连会话目录都不许建出来。
	svc.createNote({ scope: "private", sessionId: "session-fresh", title: "无签新建" }).catch(() => {});
	return new Promise((resolve) => setTimeout(() => resolve(existsSync(join(ROOT, "private", "sessions", "session-fresh")) ? "留了痕" : "零落盘"), 30));
});
await seg("create-unregistered", () => err(() => svc.createNote({ scope: "global", title: "自造标签", tags: "未注册签" })));
await seg("create-empty-tags", () => err(() => svc.createNote({ scope: "global", title: "空签", tags: "" })));
await seg("create-ok", async () => {
	const created = await svc.createNote({ scope: "global", title: "新建即存", tags: "甲" });
	return { id: created.id, tags: created.tags, loadMode: created.loadMode, file: bytes(join(G, created.id + ".md")).split("\\n").filter((l) => l.startsWith("tags:") || l.startsWith("loadMode:")) };
});
await seg("create-ok-array-form", async () => {
	const created = await svc.createNote({ scope: "global", title: "数组形式", tags: ["甲"] });
	return { tags: created.tags, disk: bytes(join(G, created.id + ".md")).includes("tags: 甲") };
});
await seg("create-rule-manual-rejected", async () => {
	writeFileSync(PRIV_CFG, "defaultLoadMode: manual\\n");
	const msg = await err(() => svc.createNote({ scope: "private", sessionId: "session-x", title: "规则缺席稿", tags: "规矩" }));
	rmSync(PRIV_CFG, { force: true });
	return msg;
});
await seg("create-rule-automatic-ok", async () => {
	const created = await svc.createNote({ scope: "private", sessionId: "session-x", title: "规则在场稿", tags: "规矩" });
	const removed = await svc.deleteNote({ scope: "private", sessionId: "session-x", id: created.id });
	return { tags: created.tags, loadMode: created.loadMode, cleaned: removed.id === created.id };
});

// ── ② 保存末尾验证（saveNote）───────────────────────────────────────
await seg("save-tagged-body-ok", async () => {
	const list = await svc.listNotes({ scope: "global" });
	const target = list.notes.find((n) => n.title === "新建即存");
	const saved = await svc.saveNote({ scope: "global", id: target.id, body: "改过的正文" });
	return { tags: saved.tags, body: saved.body };
});
await seg("save-remove-last-tag", async () => {
	const list = await svc.listNotes({ scope: "global" });
	const target = list.notes.find((n) => n.title === "新建即存");
	const before = bytes(join(G, target.id + ".md"));
	const msg = await err(() => svc.saveNote({ scope: "global", id: target.id, tags: [] }));
	return { msg, unchanged: bytes(join(G, target.id + ".md")) === before };
});
await seg("save-tags-empty-string", async () => {
	const list = await svc.listNotes({ scope: "global" });
	const target = list.notes.find((n) => n.title === "新建即存");
	return err(() => svc.saveNote({ scope: "global", id: target.id, tags: "" }));
});
await seg("save-unregistered-first", async () => {
	const list = await svc.listNotes({ scope: "global" });
	const target = list.notes.find((n) => n.title === "新建即存");
	return err(() => svc.saveNote({ scope: "global", id: target.id, tags: "未注册签" }));
});
await seg("save-system-tag-fixed-ok", async () => {
	// 旧固定贴还无标签——这里只验证系统标签合法可用；补签语义在 ③。
	const created = await svc.createNote({ scope: "global", title: "系统签贴", tags: "规矩" });
	return { tags: created.tags, loadMode: created.loadMode };
});

// ── ③ 旧无标签便签：不自动改、照常可见，修改前先补标签 ────────────────
await seg("legacy-listed", async () => {
	const list = await svc.listNotes({ scope: "global" });
	const hit = list.notes.find((n) => n.id === "legacy-fixed");
	return { present: Boolean(hit), title: hit && hit.title, tags: hit && hit.tags };
});
await seg("legacy-readable", async () => {
	const note = await svc.readNote({ scope: "global", id: "legacy-fixed" });
	return { tags: note.tags, body: note.body, disk: bytes(join(G, "legacy-fixed.md")) };
});
await seg("legacy-still-injected", () => {
	const pack = buildInjection({ sessionId: "session-x" });
	return { fixedHasLegacy: pack.fixed.includes("旧固定贴"), autoHasLegacy: pack.automatic.includes("旧自动贴") };
});
await seg("legacy-edit-rejected", async () => {
	const before = bytes(join(G, "legacy-fixed.md"));
	const msg = await err(() => svc.saveNote({ scope: "global", id: "legacy-fixed", body: "偷改正文" }));
	return { msg, unchanged: bytes(join(G, "legacy-fixed.md")) === before };
});
await seg("legacy-pin-rejected", async () => {
	const before = bytes(join(G, "legacy-fixed.md"));
	const msg = await err(() => svc.saveNote({ scope: "global", id: "legacy-fixed", pinned: true }));
	return { msg, unchanged: bytes(join(G, "legacy-fixed.md")) === before };
});
await seg("legacy-tag-then-edit-ok", async () => {
	await svc.saveNote({ scope: "global", id: "legacy-fixed", tags: "甲" });
	const saved = await svc.saveNote({ scope: "global", id: "legacy-fixed", body: "补签后改" });
	const pinned = await svc.saveNote({ scope: "global", id: "legacy-fixed", pinned: true });
	return { tags: saved.tags, body: saved.body, pinned: pinned.pinned };
});
await seg("legacy-auto-tagged-then-injected-still", async () => {
	await svc.saveNote({ scope: "private", sessionId: "session-x", id: "legacy-auto", tags: "甲" });
	return { autoHasLegacy: buildInjection({ sessionId: "session-x" }).automatic.includes("旧自动贴") };
});
await seg("legacy-delete-allowed", async () => {
	writeFileSync(join(G, "legacy-spare.md"), "---\\nloadMode: manual\\n---\\n\\n# 备用旧贴\\n\\n正文\\n");
	const removed = await svc.deleteNote({ scope: "global", id: "legacy-spare" });
	return { removed: removed.id === "legacy-spare", gone: !existsSync(join(G, "legacy-spare.md")) };
});

// ── ④ 模型路径：create / edit / 工具面同门槛 ─────────────────────────
await seg("model-create-no-tags", async () => {
	const before = listed(P).length;
	const msg = await err(() => svc.createNoteForModel({ scope: "private", sessionId: "session-x", title: "模型无签稿", body: "x" }));
	return { msg, zeroTrace: listed(P).length === before };
});
await seg("model-create-ok", async () => {
	const saved = await svc.createNoteForModel({ scope: "private", sessionId: "session-x", title: "模型有签稿", body: "x", tags: "甲", loadMode: "title" });
	return { id: saved.id, tags: saved.tags, exists: existsSync(join(P, saved.id + ".md")) };
});
await seg("model-edit-remove-last", async () => {
	const list = await svc.listNotes({ scope: "private", sessionId: "session-x" });
	const target = list.notes.find((n) => n.title === "模型有签稿");
	const before = bytes(join(P, target.id + ".md"));
	const msg = await err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: target.id, tags: "" }));
	return { msg, unchanged: bytes(join(P, target.id + ".md")) === before };
});
await seg("model-edit-keep-tags", async () => {
	const list = await svc.listNotes({ scope: "private", sessionId: "session-x" });
	const target = list.notes.find((n) => n.title === "模型有签稿");
	const saved = await svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: target.id, body: "x2" });
	return { tags: saved.tags };
});
await seg("model-legacy-edit-rejected-then-tagged", async () => {
	// ③ 已把 legacy-auto 补过签；这里另造一条无标签贴当「旧数据」靶子，测完即删。
	writeFileSync(join(P, "model-legacy-probe.md"), "---\\nloadMode: manual\\n---\\n\\n# 模型旧数据靶\\n\\n正文\\n");
	const before = bytes(join(P, "model-legacy-probe.md"));
	const msg = await err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "model-legacy-probe", body: "偷改" }));
	const afterReject = bytes(join(P, "model-legacy-probe.md"));
	const saved = await svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "model-legacy-probe", tags: "甲", body: "补签后改" });
	await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "model-legacy-probe" });
	return { msg, unchangedAfterReject: afterReject === before, tagsAfter: saved.tags };
});
await seg("tool-create-schema-required", () => {
	const def = tools().get("sticky_notes_create");
	// defineTool 把字段上的 required: true 编译进顶层 required 数组（wrapper 据此先行拒参）。
	const required = def.parameters.required || [];
	const tags = def.parameters.properties.tags;
	return { requiredFlag: required.includes("tags"), described: Boolean(tags && tags.description && tags.description.includes("至少一个")) };
});
await seg("tool-create-rejected-through-tool", async () => {
	const before = listed(P).length;
	const msg = await err(() => tools().get("sticky_notes_create").execute({ scope: "private", title: "工具无签稿", body: "x" }, EXEC));
	return { msg, zeroTrace: listed(P).length === before };
});
await seg("tool-create-empty-tags-host-gate", async () => {
	// 缺 tags 在工具包装层就被 schema 拒掉；空串能进 execute，由宿主门槛（至少一个）拒绝。
	const before = listed(P).length;
	const msg = await err(() => tools().get("sticky_notes_create").execute({ scope: "private", title: "工具空签稿", body: "x", tags: "" }, EXEC));
	return { msg, zeroTrace: listed(P).length === before };
 });
await seg("tool-edit-remove-last-through-tool", async () => {
	const list = await svc.listNotes({ scope: "private", sessionId: "session-x" });
	const target = list.notes.find((n) => n.title === "模型有签稿");
	const before = bytes(join(P, target.id + ".md"));
	const msg = await err(() => tools().get("sticky_notes_edit").execute({ scope: "private", id: target.id, tags: "" }, EXEC));
	return { msg, unchanged: bytes(join(P, target.id + ".md")) === before };
});
await seg("tool-list-untagged-badge", async () => {
	// 系统签贴（global）此刻仍带标签；造一条临时无标签贴只为看徽标，看完即删。
	writeFileSync(join(G, "badge-probe.md"), "---\\nloadMode: manual\\n---\\n\\n# 徽标探针\\n\\n正文\\n");
	const out = text(await tools().get("sticky_notes_list").execute({ scope: "global" }, EXEC));
	const probe = out.includes("badge-probe.md") && out.includes("⚠️ 无标签");
	await svc.deleteNote({ scope: "global", id: "badge-probe" });
	return { probe };
});

// ── ⑤ 批量保护（replaceTag / deleteTag）─────────────────────────────
await seg("batch-register-yi", async () => (await svc.registerTag({ name: "乙", note: "替换落点" })).tag);
await seg("batch-replace-keeps-tag", async () => {
	const res = await svc.replaceTag({ from: "甲", to: "乙" });
	const g = await svc.listNotes({ scope: "global" });
	const p = await svc.listNotes({ scope: "private", sessionId: "session-x" });
	const tagless = [...g.notes, ...p.notes].filter((n) => !n.invalid && (!n.tags || n.tags.length === 0)).map((n) => n.id);
	return { changed: res.changed, tagless, legacyNow: (g.notes.find((n) => n.id === "legacy-fixed") || {}).tags };
});
await seg("batch-delete-referenced", () => err(() => svc.deleteTag({ name: "乙" })));
await seg("batch-replace-to-unregistered", () => err(() => svc.replaceTag({ from: "乙", to: "未注册签" })));
await seg("batch-replace-to-system", () => err(() => svc.replaceTag({ from: "乙", to: "规矩" })));
await seg("batch-delete-unreferenced-ok", async () => {
	await svc.registerTag({ name: "丙", note: "临时" });
	await svc.deleteTag({ name: "丙" });
	return "ok";
});

// ── ⑥ 预检同门槛（precheckWrite）────────────────────────────────────
await seg("precheck-no-tags", () => err(() => svc.precheckWrite({ scope: "global", title: "短名", body: "x" })));
await seg("precheck-with-tags-ok", async () => (await svc.precheckWrite({ scope: "global", title: "短名", body: "x", tags: "乙" })).bytes > 0);
await seg("precheck-rule-manual", () => err(() => svc.precheckWrite({ scope: "global", title: "短名", body: "x", tags: "规矩", loadMode: "manual" })));

// ── ⑦ 只读锁与硬约束的交界（如实钉住行为）────────────────────────────
await seg("lock-tagless-rejected", async () => {
	writeFileSync(join(G, "lock-probe.md"), "---\\nloadMode: manual\\n---\\n\\n# 锁探针\\n\\n正文\\n");
	const before = bytes(join(G, "lock-probe.md"));
	const msg = await err(() => svc.saveNote({ scope: "global", id: "lock-probe", readOnly: true }));
	const cleaned = await svc.deleteNote({ scope: "global", id: "lock-probe" });
	return { msg, unchanged: bytes(join(G, "lock-probe.md")) === before || cleaned.id === "lock-probe" };
});
await seg("lock-tagged-ok", async () => {
	const list = await svc.listNotes({ scope: "global" });
	const target = list.notes.find((n) => n.title === "新建即存");
	await svc.saveNote({ scope: "global", id: target.id, readOnly: true });
	const unlocked = await svc.saveNote({ scope: "global", id: target.id, readOnly: false });
	return { unlocked: unlocked.readOnly === false };
});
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
	try { const item = JSON.parse(line); results.set(item.label, item); } catch { /* 忽略非 JSON 行 */ }
}
const value = (label) => (results.get(label) || {}).value;
// err() 包裹的段：拒绝消息落在 error（seg 本身抛出）或 value（err 把消息当成功值返回）——两处都认。
const msgOf = (label) => {
	const item = results.get(label) || {};
	return item.error || (typeof item.value === "string" ? item.value : (item.value && item.value.msg) || "");
};

console.log("① 新建即有标签（createNote）");
ok("缺 tags 被拒，文案可操作", msgOf("create-no-tags").includes("新建") && msgOf("create-no-tags").includes("至少一个"), msgOf("create-no-tags"));
ok("缺 tags 拒绝零落盘（连会话目录都不建）", value("create-no-tags-zero-trace") === "零落盘", JSON.stringify(value("create-no-tags-zero-trace")));
ok("未注册标签被拒（严格模式仍在最前）", msgOf("create-unregistered").includes("未注册"), msgOf("create-unregistered"));
ok("空串 tags 被拒", msgOf("create-empty-tags").includes("至少一个"), msgOf("create-empty-tags"));
const created = value("create-ok") || {};
ok("带合法标签新建成功", Array.isArray(created.tags) && created.tags.includes("甲"), JSON.stringify(created));
ok("新贴落盘带 tags 且用作用域默认加载方式", (created.file || []).includes("tags: 甲") && (created.file || []).join(" ").includes("loadMode: fixed"), JSON.stringify(created.file));
const arrayForm = value("create-ok-array-form") || {};
ok("tags 也接受数组形式（UI 直传）", Array.isArray(arrayForm.tags) && arrayForm.tags.length === 1 && arrayForm.disk === true, JSON.stringify(arrayForm));
ok("规则标签 × 缺席加载方式：新建即拒", msgOf("create-rule-manual-rejected").includes("在场"), msgOf("create-rule-manual-rejected"));
const ruleOk = value("create-rule-automatic-ok") || {};
ok("规则标签在场时新建照常（规矩 + automatic）", ruleOk.cleaned === true && (ruleOk.tags || []).includes("规矩") && ruleOk.loadMode === "automatic", JSON.stringify(ruleOk));

console.log("② 保存末尾验证（saveNote）");
const savedBody = value("save-tagged-body-ok") || {};
ok("有标签贴只改正文照常，tags 保留", (savedBody.tags || []).includes("甲") && savedBody.body === "改过的正文", JSON.stringify(savedBody));
const removeLast = value("save-remove-last-tag") || {};
ok("移除最后一个标签被拒", removeLast.msg && removeLast.msg.includes("至少一个"), removeLast.msg);
ok("被拒后磁盘字节不变", removeLast.unchanged === true, JSON.stringify(removeLast));
ok("tags 空串被拒", msgOf("save-tags-empty-string").includes("至少一个"), msgOf("save-tags-empty-string"));
ok("未注册标签先于「至少一个」被拒（闸门次序）", msgOf("save-unregistered-first").includes("未注册"), msgOf("save-unregistered-first"));
const sysTag = value("save-system-tag-fixed-ok") || {};
ok("系统标签「规矩」内建合法（无须注册）", (sysTag.tags || []).includes("规矩") && sysTag.loadMode === "fixed", JSON.stringify(sysTag));

console.log("③ 旧无标签便签：不自动改、照常可见，修改前先补标签");
const listedLegacy = value("legacy-listed") || {};
ok("旧无标签贴仍在列表（tags 原样为空）", listedLegacy.present === true && listedLegacy.title === "旧固定贴" && Array.isArray(listedLegacy.tags) && listedLegacy.tags.length === 0, JSON.stringify(listedLegacy));
const readable = value("legacy-readable") || {};
ok("旧无标签贴照常可读，磁盘原文一字不动", readable.body === "旧正文" && typeof readable.disk === "string" && readable.disk.includes("# 旧固定贴") && !readable.disk.includes("tags:"), JSON.stringify({ tags: readable.tags, body: readable.body }));
const injected = value("legacy-still-injected") || {};
ok("旧贴注入行为不变（fixed / automatic 照常在场）", injected.fixedHasLegacy === true && injected.autoHasLegacy === true, JSON.stringify(injected));
const editRejected = value("legacy-edit-rejected") || {};
ok("旧贴改正文被拒（末尾统一验证）", editRejected.msg && editRejected.msg.includes("至少一个"), editRejected.msg);
ok("被拒后旧贴磁盘原文不变", editRejected.unchanged === true, JSON.stringify(editRejected));
const pinRejected = value("legacy-pin-rejected") || {};
ok("旧贴置顶同样被拒（同一条写入门槛）", pinRejected.msg && pinRejected.msg.includes("至少一个") && pinRejected.unchanged === true, JSON.stringify(pinRejected));
const tagged = value("legacy-tag-then-edit-ok") || {};
ok("补标签后一切照旧（改正文 / 置顶放行）", (tagged.tags || []).includes("甲") && tagged.body === "补签后改" && tagged.pinned === true, JSON.stringify(tagged));
ok("旧自动贴补签后注入照常", (value("legacy-auto-tagged-then-injected-still") || {}).autoHasLegacy === true, JSON.stringify(value("legacy-auto-tagged-then-injected-still")));
const deleted = value("legacy-delete-allowed") || {};
ok("删除权不动：旧无标签贴仍可删除（清理权保留）", deleted.removed === true && deleted.gone === true, JSON.stringify(deleted));

console.log("④ 模型路径：create / edit / 工具面同门槛");
const modelCreate = value("model-create-no-tags") || {};
ok("模型 create 缺 tags 被拒", modelCreate.msg && modelCreate.msg.includes("至少一个"), modelCreate.msg);
ok("模型 create 拒绝零落盘", modelCreate.zeroTrace === true, JSON.stringify(modelCreate));
const modelOk = value("model-create-ok") || {};
ok("模型 create 带 tags 成功落盘", (modelOk.tags || []).includes("甲") && modelOk.exists === true, JSON.stringify(modelOk));
const modelRemove = value("model-edit-remove-last") || {};
ok("模型 edit 移除最后标签被拒且磁盘不变", modelRemove.msg && modelRemove.msg.includes("至少一个") && modelRemove.unchanged === true, JSON.stringify(modelRemove));
const keepTags = value("model-edit-keep-tags") || {};
ok("模型 edit 只改正文 tags 保留", (keepTags.tags || []).includes("甲"), JSON.stringify(keepTags));
const legacyModel = value("model-legacy-edit-rejected-then-tagged") || {};
ok("模型改旧无标签贴被拒；补签后放行", legacyModel.msg && legacyModel.msg.includes("至少一个") && legacyModel.unchangedAfterReject === true && (legacyModel.tagsAfter || []).includes("甲"), JSON.stringify(legacyModel));
const schema = value("tool-create-schema-required") || {};
ok("sticky_notes_create 的 tags 为必填且文案写明「至少一个」", schema.requiredFlag === true && schema.described === true, JSON.stringify(schema));
const toolCreate = value("tool-create-rejected-through-tool") || {};
ok("工具面 create 缺 tags 被 schema 当场拒、零落盘", toolCreate.msg && (toolCreate.msg.includes("required property") || toolCreate.msg.includes("至少一个")) && toolCreate.zeroTrace === true, JSON.stringify(toolCreate));
const toolEmpty = value("tool-create-empty-tags-host-gate") || {};
ok("工具面 create 空串 tags 由宿主门槛拒（至少一个）、零落盘", toolEmpty.msg && toolEmpty.msg.includes("至少一个") && toolEmpty.zeroTrace === true, JSON.stringify(toolEmpty));
const toolEdit = value("tool-edit-remove-last-through-tool") || {};
ok("工具面 edit 移除最后标签被拒且磁盘不变", toolEdit.msg && toolEdit.msg.includes("至少一个") && toolEdit.unchanged === true, JSON.stringify(toolEdit));
ok("列表给无标签贴打「⚠️ 无标签」徽标（只标不改）", (value("tool-list-untagged-badge") || {}).probe === true, JSON.stringify(value("tool-list-untagged-badge")));

console.log("⑤ 批量保护（replaceTag / deleteTag）");
const batch = value("batch-replace-keeps-tag") || {};
ok("批量替换后没有任何贴子变成无标签", Array.isArray(batch.tagless) && batch.tagless.length === 0, JSON.stringify(batch));
ok("批量替换的落点仍是合法标签（旧贴 甲→乙）", (batch.legacyNow || []).includes("乙"), JSON.stringify(batch.legacyNow));
ok("deleteTag 引用 >0 照旧拒绝（旧语义不变）", msgOf("batch-delete-referenced").includes("无法删除"), msgOf("batch-delete-referenced"));
ok("替换到未注册标签照旧拒绝", msgOf("batch-replace-to-unregistered").includes("未注册"), msgOf("batch-replace-to-unregistered"));
ok("替换到系统标签照旧拒绝（保留名）", msgOf("batch-replace-to-system").includes("系统标签"), msgOf("batch-replace-to-system"));
ok("无引用标签照常可删（台账管理不受影响）", value("batch-delete-unreferenced-ok") === "ok", JSON.stringify(value("batch-delete-unreferenced-ok")));

console.log("⑥ 预检同门槛（precheckWrite）");
ok("预检无 tags 被拒（与保存 / 新建同一门槛）", msgOf("precheck-no-tags").includes("至少一个"), msgOf("precheck-no-tags"));
ok("预检带合法 tags 照常返回字节数", value("precheck-with-tags-ok") === true, JSON.stringify(value("precheck-with-tags-ok")));
ok("预检保留规则标签在场判定", msgOf("precheck-rule-manual").includes("在场"), msgOf("precheck-rule-manual"));

console.log("⑦ 只读锁与硬约束的交界（如实钉住行为）");
const lockProbe = value("lock-tagless-rejected") || {};
ok("给无标签贴上锁被拒（硬约束优先于上锁）", lockProbe.msg && lockProbe.msg.includes("至少一个"), lockProbe.msg);
ok("有标签贴上锁 / 解锁照常", (value("lock-tagged-ok") || {}).unlocked === true, JSON.stringify(value("lock-tagged-ok")));

rmSync(sandbox, { recursive: true, force: true });
console.log("");
if (failed) {
	console.log("至少一个标签自检失败：" + failed + " 项。");
	process.exit(1);
}
console.log("至少一个标签自检通过（新建 / 保存 / 模型 / 批量 / 预检 / 旧数据兼容 全绿）。");
process.exit(0);
