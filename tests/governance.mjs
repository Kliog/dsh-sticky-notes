/**
 * 离线自检：治理边界。
 *
 * 覆盖五条线，全部在**沙箱 HOME** 里跑真代码路径（真 StickyNotesService / 真工具定义）：
 *   ① 系统标签「规矩」：内建可见、不写旧 tags.json、台账 CRUD 改不掉它的定义；
 *   ② 用户可给便利贴挂 / 摘规矩，模型不能创建 / 挂摘 / 改删规则贴；
 *   ③ 模型写权限只限当前会话（private）；Remote 面与会话权限一律不扩大；actor 不来自 args；
 *   ④ 已启用规则禁止仅标题 / 手动；旧冲突数据只标不改（不晋升、不静默写文件）；disabled 仍可用；
 *   ⑤ 配置与批量写（replaceTag）不能绕过规则贴边界。
 *
 * 隔离手法与 tests/tags.mjs 相同：子进程 HOME → 临时沙箱，插件的 NOTES_ROOT 落在沙箱里。
 * 不读真实便签、不调用模型、不启停任何服务。
 *
 * 运行：node tests/governance.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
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
	sandbox = mkdtempSync(join(tmpdir(), "sn-governance-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
	process.exit(0);
}
const root = join(sandbox, ".dsh", "sticky-notes");
const gDir = join(root, "global", "notes");
const pDir = join(root, "private", "sessions", "session-x", "notes");
const lDir = join(root, "local", "presets", "cordis", "notes");
for (const dir of [gDir, pDir, lDir]) mkdirSync(dir, { recursive: true });

const noteText = (mode, tags, title, body) =>
	"---\nloadMode: " + mode + (tags.length ? "\ntags: " + tags.join(", ") : "") + "\n---\n\n# " + title + "\n\n" + (body || "正文") + "\n";
const fixture = (dir, id, mode, tags, title, body) => writeFileSync(join(dir, id + ".md"), noteText(mode, tags, title, body));

// 全局夹具：不受写权限收窄影响的「用户地界」，也是旧冲突数据的现场。
fixture(gDir, "plain", "fixed", ["甲"], "普通固定贴");
fixture(gDir, "selfactor", "fixed", ["甲"], "自报 actor 靶子");
fixture(gDir, "rule-legacy", "title", ["规矩"], "旧规则贴（标题注入）");
fixture(gDir, "mutable", "fixed", ["甲"], "在场约束靶子");
fixture(gDir, "bulk-title", "title", ["戊"], "批量靶子·标题注入");
fixture(gDir, "bulk-auto", "automatic", ["戊"], "批量靶子·自动注入");
// 私有夹具（模型唯一可写的作用域）
fixture(pDir, "priv", "automatic", ["乙"], "会话普通贴");
fixture(pDir, "rule", "automatic", ["规矩"], "会话规则贴");
fixture(pDir, "rule-auto", "automatic", ["规矩"], "会话自动规则贴");
fixture(pDir, "selfrule", "automatic", ["规矩"], "自报 actor 规则贴");
// 局部夹具（用户地界）
fixture(lDir, "local", "title", ["丙"], "局贴");

// 子进程：同一份插件代码，HOME 在沙箱里。
const child = `
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
const seg = async (label, fn) => {
	try { const value = await fn(); console.log(JSON.stringify({ label, ok: true, value })); }
	catch (error) { console.log(JSON.stringify({ label, ok: false, error: String((error && error.message) || error) })); }
};
const err = async (fn) => { try { await fn(); return "未拒绝"; } catch (e) { return String((e && e.message) || e); } };
const mod = await import(${JSON.stringify(PLUGIN)});
const { StickyNotesService, defineStickyNotesTools, ensureTagRegistry, readTagRegistry, readRootConfig, buildInjection, TAGS_FILE, SYSTEM_RULE_TAG } = mod;
const d = () => {};
const ctx = { get: () => undefined, provide: () => d, on: () => d, effect: () => d, set: () => {}, reflect: { provide: () => d, get: () => undefined, set: () => {} }, scope: { get: () => undefined, reflect: { provide: () => d } } };
const svc = new StickyNotesService(ctx);
const EXEC = { agent: { id: "session-x" } };
const ROOT = join(process.env.HOME, ".dsh", "sticky-notes");
const G = join(ROOT, "global", "notes");
const P = join(ROOT, "private", "sessions", "session-x", "notes");
const L = join(ROOT, "local", "presets", "cordis", "notes");
const PRIV_CFG = join(ROOT, "private", "config.yaml");
const bytes = (p) => { try { return readFileSync(p, "utf8"); } catch { return "(缺失)"; } };
const listed = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };
const tools = () => { const m = new Map(); for (const t of defineStickyNotesTools(svc)) m.set(t.name, t); return m; };
const text = (blocks) => (blocks || []).map((b) => (b && b.text) || "").join("\\n");
const S = () => SYSTEM_RULE_TAG;

// ── ① 系统标签：内建、可见、不写旧台账 ────────────────────────────────
await seg("bootstrap", () => { ensureTagRegistry(); return readTagRegistry().tags.map((t) => t.name).sort(); });
await seg("system-in-ledger", () => readTagRegistry().tags.some((t) => t.name === S()));
await seg("system-visible", async () => {
	const listedTags = (await svc.listTags({})).tags;
	const hits = listedTags.filter((t) => t.tag === S());
	return { hits: hits.length, entry: hits[0] || null, first: listedTags[0] ? listedTags[0].tag : null };
});
await seg("system-unregistered-list", async () => (await svc.listTags({})).unregistered.map((t) => t.tag));
await seg("config-system", async () => (await svc.getConfig({})).systemRuleTag);
await seg("tags-file-after-list", () => bytes(TAGS_FILE));

// 旧台账里遗留同名条目（旧版自举写过）：列表按内建定义去重，且不改写文件。
const legacyLedger = JSON.stringify({ version: 1, tags: ["甲", "乙", "丙", "戊"].map((name) => ({ name, note: "" })).concat([{ name: S(), note: "旧台账遗留" }]) }, null, "\\t") + "\\n";
writeFileSync(TAGS_FILE, legacyLedger);
await seg("legacy-ledger-dedup", async () => {
	const hits = (await svc.listTags({})).tags.filter((t) => t.tag === S());
	return { hits: hits.length, note: hits[0] ? hits[0].note : null, system: hits[0] ? Boolean(hits[0].system) : null };
});
await seg("legacy-ledger-untouched", () => (bytes(TAGS_FILE) === legacyLedger ? "未改写" : "被改写了"));

// ── ② 台账 CRUD 改不掉系统定义；普通标签照常管理 ──────────────────────
await seg("register-system", () => err(() => svc.registerTag({ name: S(), note: "冒名" })));
await seg("update-system", () => err(() => svc.updateTag({ name: S(), note: "冒名" })));
await seg("delete-system", () => err(() => svc.deleteTag({ name: S() })));
await seg("replace-from-system", () => err(() => svc.replaceTag({ from: S(), to: "甲" })));
await seg("replace-to-system", () => err(() => svc.replaceTag({ from: "甲", to: S() })));
await seg("ledger-untouched", () => (bytes(TAGS_FILE) === legacyLedger ? "未改写" : "被改写了"));
await seg("ordinary-crud", async () => {
	await svc.registerTag({ name: "辛", note: "普通" });
	const upd = await svc.updateTag({ name: "辛", note: "改过" });
	const reg2 = await svc.registerTag({ name: "己", note: "" });
	const del = await svc.deleteTag({ name: "己" });
	return { registered: reg2.tag, updated: "辛", note: upd.note, deleted: del.deleted };
});
await seg("ordinary-replace", async () => {
	const reg = await svc.registerTag({ name: "庚", note: "" });
	void reg;
	const res = await svc.replaceTag({ from: "庚", to: "戊" });
	return { changed: res.changed, from: res.from, to: res.to };
});

// ── ③ 用户可挂摘规矩；模型零写权（零落盘）────────────────────────────
await seg("user-detach", async () => (await svc.saveNote({ scope: "private", sessionId: "session-x", id: "rule", tags: "乙", loadMode: "automatic" })).tags);
await seg("user-attach", async () => (await svc.saveNote({ scope: "private", sessionId: "session-x", id: "rule", tags: S() + ", 乙", loadMode: "automatic" })).tags);
await seg("rule-before", () => bytes(join(P, "rule.md")));
await seg("priv-before", () => listed(P).join(","));
await seg("model-create-rule", () => err(() => svc.createNoteForModel({ scope: "private", sessionId: "session-x", title: "模型规则贴", body: "x", tags: S(), loadMode: "automatic" })));
await seg("model-attach-rule", () => err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "rule", tags: S() })));
await seg("model-detach-rule", () => err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "rule", tags: "乙" })));
await seg("model-edit-rule", () => err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "rule", body: "偷改" })));
await seg("model-delete-rule", () => err(() => svc.deleteNoteForModel({ scope: "private", sessionId: "session-x", id: "rule" })));
await seg("rule-after", () => bytes(join(P, "rule.md")));
await seg("priv-after", () => listed(P).join(","));

// ── ④ 模型写权限只限当前会话；Remote 面不扩大；actor 不来自 args ──────
await seg("global-before", () => bytes(join(G, "plain.md")));
await seg("model-create-global", () => err(() => svc.createNoteForModel({ scope: "global", title: "t", body: "b", loadMode: "title" })));
await seg("model-create-local", () => err(() => svc.createNoteForModel({ scope: "local", sessionId: "session-x", preset: "cordis", title: "t", body: "b", loadMode: "title" })));
await seg("model-edit-global", () => err(() => svc.saveNoteForModel({ scope: "global", id: "plain", body: "偷改" })));
await seg("model-edit-local", () => err(() => svc.saveNoteForModel({ scope: "local", preset: "cordis", id: "local", body: "偷改" })));
await seg("model-delete-global", () => err(() => svc.deleteNoteForModel({ scope: "global", id: "plain" })));
await seg("model-delete-local", () => err(() => svc.deleteNoteForModel({ scope: "local", preset: "cordis", id: "local" })));
await seg("global-after", () => bytes(join(G, "plain.md")));
await seg("model-create-unregistered", () => err(() => svc.createNoteForModel({ scope: "private", sessionId: "session-x", title: "自造标签", body: "x", tags: "不存在的标签", loadMode: "automatic" })));
await seg("model-private-ok", async () => {
	const created = await svc.createNoteForModel({ scope: "private", sessionId: "session-x", title: "模型普通贴", body: "b", tags: "乙", loadMode: "automatic" });
	const edited = await svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: created.id, body: "b2" });
	const deleted = await svc.deleteNoteForModel({ scope: "private", sessionId: "session-x", id: created.id });
	return { created: created.id, edited: edited.id, deleted: deleted.id, gone: !existsSync(join(P, created.id + ".md")) };
});
await seg("remote-methods", () =>
	Object.getOwnPropertyDescriptor(Object.getPrototypeOf(svc), "@deepseek-ai/dsh-typert-protocol/remote-methods").value.methods.map((m) => m.method));
await seg("self-actor-not-trusted", async () => {
	const edited = await svc.saveNote({ scope: "global", id: "selfactor", body: "用户路径改", actor: "sticky-notes.tool-actor", actorKind: "tool" });
	const removed = await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "selfrule", actor: "tool" });
	return { edited: edited.id, deleted: removed.id };
});
await seg("user-global-write-ok", async () => (await svc.saveNote({ scope: "global", id: "plain", body: "用户改" })).id);
await seg("user-rule-delete-ok", async () => {
	const res = await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "rule" });
	return { deleted: res.id, gone: !existsSync(join(P, "rule.md")) };
});

// ── ⑤ 在场约束 / 旧冲突数据 / 自定义与关闭 ────────────────────────────
await seg("legacy-before", () => bytes(join(G, "rule-legacy.md")));
await seg("legacy-list", async () => {
	const res = await svc.listNotes({ scope: "global" });
	const hit = (res.notes || []).find((n) => n.id === "rule-legacy") || {};
	return { loadMode: hit.loadMode || null, tags: hit.tags || null, conflict: hit.ruleConflict === true };
});
await seg("legacy-bytes-after-list", () => bytes(join(G, "rule-legacy.md")));
await seg("legacy-read", async () => { const r = await svc.readNote({ scope: "global", id: "rule-legacy" }); return { title: r.title, hasBody: r.body.includes("正文") }; });
await seg("legacy-injection", () => {
	const built = buildInjection({ sessionId: "session-x" });
	return {
		inTitleIndex: built.title.includes("rule-legacy"),
		// 会自动注入的规则贴照常在场（跳过只针对标题索引，不误伤在场通道）
		ruleAutoInContext: built.automatic.includes("会话自动规则贴")
	};
});
await seg("legacy-stats", () => mod.injectionStats({ sessionId: "session-x" }).ruleConflictsSkipped);
await seg("presence-default", async () => (await svc.getConfig({})).presenceRuleTags);
await seg("rule-title-rejected", () => err(() => svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "title" })));
await seg("rule-manual-rejected", () => err(() => svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "manual" })));
await seg("rule-fixed-ok", async () => (await svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "fixed" })).loadMode);
await seg("rule-disabled-ok", async () => (await svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "disabled" })).loadMode);
await seg("restore-mutable", async () => (await svc.saveNote({ scope: "global", id: "mutable", tags: "甲", loadMode: "fixed" })).loadMode);
await seg("custom-rule", async () => (await svc.saveConfig({ ruleTags: "丙" })).ruleTags);
await seg("custom-presence", async () => (await svc.getConfig({})).presenceRuleTags);
await seg("custom-enforced", () => err(() => svc.saveNote({ scope: "local", preset: "cordis", id: "local", tags: "丙", loadMode: "title" })));
// 配置只追加——换成「丙」之后，内建「规矩」仍然禁止显式 title。
await seg("system-still-presence-when-custom", () => err(() => svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "title" })));
await seg("system-disabled-still-ok-when-custom", async () => (await svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "disabled" })).loadMode);
await seg("restore-mutable-2", async () => (await svc.saveNote({ scope: "global", id: "mutable", tags: "甲", loadMode: "fixed" })).loadMode);
await seg("model-guard-custom-rule", async () => {
	await svc.saveNote({ scope: "private", sessionId: "session-x", id: "priv", tags: "丙", loadMode: "automatic" });
	const msg = await err(() => svc.deleteNoteForModel({ scope: "private", sessionId: "session-x", id: "priv" }));
	await svc.saveNote({ scope: "private", sessionId: "session-x", id: "priv", tags: "乙", loadMode: "automatic" });
	return msg;
});
await seg("rule-off", async () => {
	const tags = (await svc.saveConfig({ ruleTags: "" })).ruleTags;
	const presence = (await svc.getConfig({})).presenceRuleTags;
	const mode = (await svc.saveNote({ scope: "local", preset: "cordis", id: "local", tags: "丙", loadMode: "title" })).loadMode;
	return { tags, presence, mode };
});
// 留空只关掉**配置追加**的那条（丙）；内建「规矩」那条关不掉。
await seg("rule-off-system", () => err(() => svc.saveNote({ scope: "global", id: "mutable", tags: S(), loadMode: "title" })));
await seg("model-guard-when-off", async () => {
	await svc.saveNote({ scope: "private", sessionId: "session-x", id: "priv", tags: S(), loadMode: "automatic" });
	const msg = await err(() => svc.deleteNoteForModel({ scope: "private", sessionId: "session-x", id: "priv" }));
	await svc.saveNote({ scope: "private", sessionId: "session-x", id: "priv", tags: "乙", loadMode: "automatic" });
	return msg;
});

// ── ⑥ 配置与批量写不能绕过 ───────────────────────────────────────────
await seg("config-block-list", () => {
	writeFileSync(join(ROOT, "config.yaml"), "titleMaxBytes: 0\\nruleTags:\\n  - 丙\\n  - 丁\\n");
	return readRootConfig().ruleTags;
});
await seg("config-dedupe", async () => (await svc.saveConfig({ ruleTags: ["丙", "丙", " 丁 "] })).ruleTags);
await seg("bulk-targets", () => ({ g: bytes(join(G, "bulk-title.md")), a: bytes(join(G, "bulk-auto.md")), ledger: bytes(TAGS_FILE) }));
await seg("bulk-rejected", () => err(() => svc.replaceTag({ from: "戊", to: "丙" })));
await seg("bulk-targets-after", () => ({ g: bytes(join(G, "bulk-title.md")), a: bytes(join(G, "bulk-auto.md")), ledger: bytes(TAGS_FILE) }));
// 全局白名单不含 automatic（产品规矩），所以「走到在场」用 fixed——它同样算在场。
await seg("bulk-prepare", async () => (await svc.saveNote({ scope: "global", id: "bulk-title", tags: "戊", loadMode: "fixed" })).loadMode);
await seg("bulk-ok", async () => {
	const res = await svc.replaceTag({ from: "戊", to: "丙" });
	return { changed: res.changed, tags: readTagRegistry().tags.map((t) => t.name) };
});
await seg("bulk-not-through-system", () => err(() => svc.replaceTag({ from: "丙", to: S() })));

await seg("rule-config-for-tools", async () => (await svc.saveConfig({ ruleTags: "规矩, 丙" })).ruleTags);

// ── ⑦ 工具表面：没有台账增改删合并入口；读工具照旧；系统标签可见 ────────
await seg("tool-names", () => [...tools().keys()].sort());
await seg("tool-tags-list", async () => text(await tools().get("sticky_notes_tags").execute({})));
await seg("tool-tags-one", async () => text(await tools().get("sticky_notes_tags").execute({ name: S() })));
await seg("tool-register-gone", () => ["sticky_notes_register_tag", "sticky_notes_update_tag", "sticky_notes_delete_tag", "sticky_notes_replace_tag"].filter((n) => tools().has(n)));
await seg("tool-write-global", () => err(() => tools().get("sticky_notes_edit").execute({ scope: "global", id: "plain", body: "x" }, EXEC)));
await seg("tool-write-local", () => err(() => tools().get("sticky_notes_create").execute({ scope: "local", title: "t", body: "b", tags: "甲" }, EXEC)));
await seg("tool-delete-global", () => err(() => tools().get("sticky_notes_delete").execute({ scope: "global", id: "plain" }, EXEC)));
await seg("tool-read-global", async () => {
	const out = text(await tools().get("sticky_notes_list").execute({ scope: "global" }));
	return { hasRuleConflictMark: out.includes("规则标签与"), sample: out.slice(0, 200) };
});
await seg("tool-create-private", async () => {
	const blocks = await tools().get("sticky_notes_create").execute({ scope: "private", title: "工具建贴", body: "b", tags: "乙" }, EXEC);
	return text(blocks).slice(0, 120);
});
await seg("tool-delete-rule", async () => {
	await svc.saveNote({ scope: "private", sessionId: "session-x", id: "priv", tags: S(), loadMode: "automatic" });
	return err(() => tools().get("sticky_notes_delete").execute({ scope: "private", id: "priv" }, EXEC));
});

// ── ⑧ fixed 校验与归一化：保护判据与注入同一口径 ──────────────────────
await seg("fixed-literal-not-protected", async () => {
	writeFileSync(PRIV_CFG, "defaultLoadMode: automatic\\nallowedLoadModes:\\n  - automatic\\n  - title\\n  - manual\\n  - disabled\\nallowNoteOverrides: true\\ncontentPolicy: editable\\n");
	writeFileSync(join(P, "fixednote.md"), "---\\nloadMode: fixed\\ntags: 乙\\n---\\n\\n# 字面固定\\n\\n正文\\n");
	const msg = await err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "fixednote", body: "改" }));
	return { msg, mode: (await svc.readNote({ scope: "private", sessionId: "session-x", id: "fixednote" })).loadMode };
});
await seg("fixed-effective-protected", async () => {
	writeFileSync(PRIV_CFG, "defaultLoadMode: automatic\\nallowedLoadModes:\\n  - fixed\\n  - automatic\\n  - title\\n  - manual\\n  - disabled\\nallowNoteOverrides: true\\ncontentPolicy: editable\\n");
	writeFileSync(join(P, "fixedkeep.md"), "---\\nloadMode: fixed\\ntags: 乙\\n---\\n\\n# 生效固定\\n\\n正文\\n");
	return err(() => svc.saveNoteForModel({ scope: "private", sessionId: "session-x", id: "fixedkeep", body: "再改" }));
});
await seg("fixed-delete-protected", () => err(() => svc.deleteNoteForModel({ scope: "private", sessionId: "session-x", id: "fixedkeep" })));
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
const errorOf = (label) => (results.get(label) || {}).error || "";
// 拒绝文案是子进程 err() 的**返回值**（一次被拒绝的调用，不是崩溃），所以先看 error 再看 value。
const rejection = (label) => {
	const item = results.get(label) || {};
	return item.error || String(item.value == null ? "" : item.value);
};

console.log("① 系统标签「规矩」：内建、可见、不动旧台账");
ok("自举把存量普通标签写进台账（甲/乙/丙/戊）",
	JSON.stringify(value("bootstrap")) === JSON.stringify(["丙", "乙", "甲", "戊"].sort()), JSON.stringify(value("bootstrap")));
ok("自举**没有**把系统标签写进 tags.json", value("system-in-ledger") === false, JSON.stringify(value("system-in-ledger")));
ok("listTags 里「规矩」恰好一行且 system: true",
	(value("system-visible") || {}).hits === 1 && (value("system-visible") || {}).entry?.system === true,
	JSON.stringify(value("system-visible")));
ok("「规矩」排在列表首位（固定的可见位置）", (value("system-visible") || {}).first === "规矩", JSON.stringify(value("system-visible")));
ok("用到了「规矩」却不进 unregistered（内建即合法）", JSON.stringify(value("system-unregistered-list")) === "[]", JSON.stringify(value("system-unregistered-list")));
ok("getConfig 给出内建定义（systemRuleTag.system = true）",
	(value("config-system") || {}).system === true && (value("config-system") || {}).tag === "规矩", JSON.stringify(value("config-system")));
ok("列标签不改写 tags.json", value("tags-file-after-list") === value("tags-file-after-list") && String(value("tags-file-after-list")).includes("\"甲\""), String(value("tags-file-after-list")).slice(0, 120));

console.log("② 台账 CRUD 改不掉系统定义；普通标签照常管理");
ok("注册「规矩」被拒并说明是系统标签", rejection("register-system").includes("系统标签"), rejection("register-system"));
ok("改备注「规矩」被拒", rejection("update-system").includes("系统标签"), rejection("update-system"));
ok("删除「规矩」被拒", rejection("delete-system").includes("系统标签"), rejection("delete-system"));
ok("以「规矩」为替换源被拒", rejection("replace-from-system").includes("系统标签"), rejection("replace-from-system"));
ok("以「规矩」为替换目标被拒", rejection("replace-to-system").includes("系统标签"), rejection("replace-to-system"));
ok("旧台账（含遗留规矩条目）逐字未动", value("ledger-untouched") === "未改写", String(value("ledger-untouched")));
ok("普通标签仍可注册 / 改备注 / 删除",
	(value("ordinary-crud") || {}).registered === "己" && (value("ordinary-crud") || {}).updated === "辛" && (value("ordinary-crud") || {}).note === "改过" && (value("ordinary-crud") || {}).deleted === true,
	JSON.stringify(value("ordinary-crud")));
ok("普通标签仍可替换（含源标签从台账移除）",
	(value("ordinary-replace") || {}).from === "庚" && (value("ordinary-replace") || {}).to === "戊", JSON.stringify(value("ordinary-replace")));

console.log("③ 用户可挂摘「规矩」；模型对规则贴零写权（零落盘）");
ok("用户能摘掉「规矩」", JSON.stringify(value("user-detach")) === JSON.stringify(["乙"]), JSON.stringify(value("user-detach")));
ok("用户能挂上「规矩」", JSON.stringify(value("user-attach")) === JSON.stringify(["规矩", "乙"]), JSON.stringify(value("user-attach")));
ok("模型新建规则贴被拒", rejection("model-create-rule").includes("规则贴"), rejection("model-create-rule"));
ok("模型挂「规矩」被拒", rejection("model-attach-rule").includes("规则标签"), rejection("model-attach-rule"));
ok("模型摘「规矩」被拒（摘也不许）", rejection("model-detach-rule").includes("规则贴"), rejection("model-detach-rule"));
ok("模型改规则贴正文被拒", rejection("model-edit-rule").includes("规则贴"), rejection("model-edit-rule"));
ok("模型删规则贴被拒", rejection("model-delete-rule").includes("规则贴"), rejection("model-delete-rule"));
ok("连续五次拒绝后规则贴逐字未动", value("rule-after") === value("rule-before"), "before=" + String(value("rule-before")).replace(/\n/g, "\\n") + " after=" + String(value("rule-after")).replace(/\n/g, "\\n"));
ok("拒绝也不留半成品（会话目录文件清单不变）", value("priv-after") === value("priv-before"), String(value("priv-before")) + " → " + String(value("priv-after")));

console.log("④ 模型写权限只限当前会话；Remote 面不扩大；actor 不来自 args");
for (const [label, want] of [["model-create-global", "global"], ["model-create-local", "local"], ["model-edit-global", "global"], ["model-edit-local", "local"], ["model-delete-global", "global"], ["model-delete-local", "local"]]) {
	ok(label + " 被拒且点名 " + want, rejection(label).includes("scope=private") && rejection(label).includes(want), rejection(label));
}
ok("六次拒绝后全局贴逐字未动", value("global-after") === value("global-before"), String(value("global-before")).replace(/\n/g, "\\n"));
ok("模型只能挑现成标签：未注册标签被严格模式挡下",
	rejection("model-create-unregistered").includes("未注册的标签"), rejection("model-create-unregistered"));
ok("private 下 create / edit / delete 全部放行",
	(value("model-private-ok") || {}).created === (value("model-private-ok") || {}).edited &&
	(value("model-private-ok") || {}).deleted === (value("model-private-ok") || {}).created &&
	(value("model-private-ok") || {}).gone === true,
	JSON.stringify(value("model-private-ok")));
ok("Remote 方法表未扩大（15 个，且无任何 *ForModel）",
	Array.isArray(value("remote-methods")) && value("remote-methods").length === 15 &&
	value("remote-methods").every((m) => !m.endsWith("ForModel")),
	JSON.stringify(value("remote-methods")));
ok("args 里自报 actor 不算数：用户路径照样改 fixed、删规则贴",
	(value("self-actor-not-trusted") || {}).edited === "selfactor" && (value("self-actor-not-trusted") || {}).deleted === "selfrule",
	JSON.stringify(value("self-actor-not-trusted")));
ok("用户路径仍可写全局（写权限收窄只针对模型）", value("user-global-write-ok") === "plain", JSON.stringify(value("user-global-write-ok")));
ok("用户路径仍可删规则贴", (value("user-rule-delete-ok") || {}).gone === true, JSON.stringify(value("user-rule-delete-ok")));

console.log("⑤ 在场约束 / 旧冲突数据 / 自定义与关闭");
ok("旧冲突贴仍是标题注入（不晋升）", (value("legacy-list") || {}).loadMode === "title", JSON.stringify(value("legacy-list")));
ok("旧冲突贴在列表里标 ruleConflict 供用户修", (value("legacy-list") || {}).conflict === true, JSON.stringify(value("legacy-list")));
ok("列一次不改写旧冲突文件", value("legacy-bytes-after-list") === value("legacy-before"), "before=" + String(value("legacy-before")).replace(/\n/g, "\\n"));
ok("旧冲突贴照常可读（只挡索引，不藏数据）", (value("legacy-read") || {}).title === "旧规则贴（标题注入）" && (value("legacy-read") || {}).hasBody === true, JSON.stringify(value("legacy-read")));
ok("旧冲突贴**不送标题索引**（不再误示「规则已启用」）", (value("legacy-injection") || {}).inTitleIndex === false, JSON.stringify(value("legacy-injection")));
ok("自动注入的规则贴仍照常进上下文（跳过只限标题索引）", (value("legacy-injection") || {}).ruleAutoInContext === true, JSON.stringify(value("legacy-injection")));
ok("跳过索引的条数在用量里可见（不静默）", Number(value("legacy-stats")) >= 1, JSON.stringify(value("legacy-stats")));
ok("默认 presenceRuleTags 只有内建「规矩」", JSON.stringify(value("presence-default")) === JSON.stringify(["规矩"]), JSON.stringify(value("presence-default")));
ok("规矩 + 标题注入被拒", rejection("rule-title-rejected").includes("要求贴子在场"), rejection("rule-title-rejected"));
ok("规矩 + 手动读取被拒", rejection("rule-manual-rejected").includes("要求贴子在场"), rejection("rule-manual-rejected"));
ok("规矩 + 固定注入放行", value("rule-fixed-ok") === "fixed", JSON.stringify(value("rule-fixed-ok")));
ok("规矩 + 禁用仍放行（disabled 仍可用）", value("rule-disabled-ok") === "disabled", JSON.stringify(value("rule-disabled-ok")));
ok("自定义 ruleTags 兼容（配置字段仍是丙）", JSON.stringify(value("custom-rule")) === JSON.stringify(["丙"]), JSON.stringify(value("custom-rule")));
ok("presenceRuleTags = 规矩 + 配置追加（丙）", JSON.stringify(value("custom-presence")) === JSON.stringify(["规矩", "丙"]), JSON.stringify(value("custom-presence")));
ok("自定义规则标签同样禁止 title", rejection("custom-enforced").includes("要求贴子在场"), rejection("custom-enforced"));
ok("自定义后「规矩」仍禁止显式标题注入（配置只追加）", rejection("system-still-presence-when-custom").includes("要求贴子在场"), rejection("system-still-presence-when-custom"));
ok("自定义后「规矩 + 禁用」仍合法（disabled 可用）", value("system-disabled-still-ok-when-custom") === "disabled", JSON.stringify(value("system-disabled-still-ok-when-custom")));
ok("ruleTags 留空 ⇒ 只关掉额外规则（丙），配置字段为空", JSON.stringify((value("rule-off") || {}).tags) === "[]" && (value("rule-off") || {}).mode === "title", JSON.stringify(value("rule-off")));
ok("留空后 presenceRuleTags 仍含「规矩」", JSON.stringify((value("rule-off") || {}).presence) === JSON.stringify(["规矩"]), JSON.stringify(value("rule-off")));
ok("留空后「规矩」照样禁止标题注入（内建约束关不掉）", rejection("rule-off-system").includes("要求贴子在场"), rejection("rule-off-system"));
ok("关掉在场约束也不把规则贴交给模型（边界不随配置漂移）", rejection("model-guard-when-off").includes("规则贴"), rejection("model-guard-when-off"));
ok("自定义规则标签（丙）的贴模型也不能删", rejection("model-guard-custom-rule").includes("规则贴"), rejection("model-guard-custom-rule"));

console.log("⑥ 配置与批量写不能绕过");
ok("手写块列表 ruleTags 被读成两项（不再静默关掉约束）",
	JSON.stringify(value("config-block-list")) === JSON.stringify(["丙", "丁"]), JSON.stringify(value("config-block-list")));
ok("saveConfig 归一化去重（保序）", JSON.stringify(value("config-dedupe")) === JSON.stringify(["丙", "丁"]), JSON.stringify(value("config-dedupe")));
ok("批量替换会造出「规则贴却不在场」⇒ 整单拒绝",
	rejection("bulk-rejected").includes("不在场"), rejection("bulk-rejected"));
ok("拒绝时三份文件（两条贴 + 台账）逐字未动",
	JSON.stringify(value("bulk-targets-after")) === JSON.stringify(value("bulk-targets")), JSON.stringify(value("bulk-targets-after")));
ok("把靶子改成在场模式（固定注入）后批量替换放行", (value("bulk-ok") || {}).changed === 2, JSON.stringify(results.get("bulk-ok")) + " / prepare=" + JSON.stringify(results.get("bulk-prepare")));
ok("替换目标仍不能是系统标签", rejection("bulk-not-through-system").includes("系统标签"), rejection("bulk-not-through-system"));

console.log("⑦ 工具表面：只新增普通标签（add_tag），无改 / 删 / 合并 / 替换入口；读工具照旧；系统标签可见");
ok("模型工具恰好 7 个（list / read / tags / add_tag / create / edit / delete）",
	JSON.stringify(value("tool-names")) === JSON.stringify(["sticky_notes_add_tag", "sticky_notes_create", "sticky_notes_delete", "sticky_notes_edit", "sticky_notes_list", "sticky_notes_read", "sticky_notes_tags"]),
	JSON.stringify(value("tool-names")));
ok("四个台账工具全部未注册", JSON.stringify(value("tool-register-gone")) === "[]", JSON.stringify(value("tool-register-gone")));
ok("sticky_notes_tags 列出系统标签并标注", String(value("tool-tags-list")).includes("规矩（系统标签）"), String(value("tool-tags-list")));
ok("按名字查系统标签也标注", String(value("tool-tags-one")).includes("（系统标签）"), String(value("tool-tags-one")));
ok("工具层 create/edit/delete 拒绝 global", rejection("tool-write-global").includes("scope=private"), rejection("tool-write-global"));
ok("工具层 create 拒绝 local", rejection("tool-write-local").includes("scope=private"), rejection("tool-write-local"));
ok("工具层 delete 拒绝 global", rejection("tool-delete-global").includes("scope=private"), rejection("tool-delete-global"));
ok("读工具照旧可列全局，且标出旧冲突", (value("tool-read-global") || {}).hasRuleConflictMark === true, JSON.stringify(value("tool-read-global")));
ok("工具层 private 新建照常", String(value("tool-create-private")).includes("已创建便利贴"), String(value("tool-create-private")));
ok("工具层删除规则贴被拒（并给出用户路径）", rejection("tool-delete-rule").includes("规则标签") && rejection("tool-delete-rule").includes("用户"), rejection("tool-delete-rule"));

console.log("⑧ fixed 校验与归一化：与注入同一口径");
ok("字面 fixed 但白名单不含 fixed ⇒ 归一化为 automatic，模型可改",
	(value("fixed-literal-not-protected") || {}).msg === "未拒绝" && (value("fixed-literal-not-protected") || {}).mode === "automatic",
	JSON.stringify(value("fixed-literal-not-protected")));
ok("白名单含 fixed ⇒ 生效 fixed，模型改被拒", rejection("fixed-effective-protected").includes("固定注入"), rejection("fixed-effective-protected"));
ok("生效 fixed 的贴模型也不能删", rejection("fixed-delete-protected").includes("固定注入"), rejection("fixed-delete-protected"));

rmSync(sandbox, { recursive: true, force: true });
console.log(failed === 0 ? "治理边界自检通过。" : "治理边界自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
