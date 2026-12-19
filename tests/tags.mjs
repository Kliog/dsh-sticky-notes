/**
 * 离线自检：标签台账。
 *
 * 隔离手法：进程的 HOME 指向临时沙箱 → 插件的 NOTES_ROOT = <沙箱>/.dsh/sticky-notes，
 * 于是注册/删除/替换/严格校验这些**写路径**全在沙箱里跑，不碰真实数据。
 *
 * 运行：node tests/tags.mjs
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
// 只读文件策略的会话（read-only）写不了任何位置——那就响亮地跳过，
// 而不是甩一段 EACCES 栈让读者以为功能坏了。
let sandbox;
try {
	sandbox = mkdtempSync(join(tmpdir(), "sn-tags-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
	process.exit(0);
}
const root = join(sandbox, ".dsh", "sticky-notes");
mkdirSync(join(root, "global", "notes"), { recursive: true });
mkdirSync(join(root, "private", "sessions", "session-x", "notes"), { recursive: true });
const note = (title, tags) => `---\nloadMode: title\ntags: ${tags.join(", ")}\n---\n\n# ${title}\n\n正文\n`;
writeFileSync(join(root, "global", "notes", "a.md"), note("甲贴", ["甲", "乙"]));
writeFileSync(join(root, "global", "notes", "b.md"), note("甲贴二", ["甲"]));
writeFileSync(join(root, "private", "sessions", "session-x", "notes", "c.md"), note("丙贴", ["丙"]));
// 删除保护②用夹具：三种在场形态 + 一条带规则标签的（私有作用域允许 automatic/title/manual）
const raw = (mode, tags, title) => `---\nloadMode: ${mode}\ntags: ${tags.join(", ")}\n---\n\n# ${title}\n\n正文\n`;
const privDir = join(root, "private", "sessions", "session-x", "notes");
writeFileSync(join(privDir, "del-auto.md"), raw("automatic", [], "自动贴"));
writeFileSync(join(privDir, "del-title.md"), raw("title", [], "标题贴"));
writeFileSync(join(privDir, "del-manual.md"), raw("manual", [], "手动贴"));
writeFileSync(join(privDir, "del-rule.md"), raw("automatic", ["规矩"], "规则贴"));

// 子进程：同一份插件代码，但 HOME 在沙箱里。
const child = `
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const seg = async (label, fn) => {
	try { const value = await fn(); console.log(JSON.stringify({ label, ok: true, value })); }
	catch (error) { console.log(JSON.stringify({ label, ok: false, error: String((error && error.message) || error) })); }
};
const mod = await import(${JSON.stringify(PLUGIN)});
const { StickyNotesService, ensureTagRegistry, readTagRegistry } = mod;

const d = () => {};
const svc = new StickyNotesService({ get: () => undefined, provide: () => d, on: () => d, effect: () => d, set: () => {}, reflect: { provide: () => d, get: () => undefined, set: () => {} }, scope: { get: () => undefined, reflect: { provide: () => d } } });

await seg("del-notice-auto", async () => (await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "del-auto" })).notice || "");
await seg("del-notice-title", async () => (await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "del-title" })).notice || "");
await seg("del-notice-manual", async () => (await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "del-manual" })).notice || "（无提示）");
await seg("del-rule-via-service", async () => {
	const res = await svc.deleteNote({ scope: "private", sessionId: "session-x", id: "del-rule" });
	return { notice: res.notice || "", exists: existsSync(join(process.env.HOME, ".dsh", "sticky-notes", "private", "sessions", "session-x", "notes", "del-rule.md")) };
});
await seg("bootstrap", () => { ensureTagRegistry(); return readTagRegistry().tags.map((t) => t.name).sort(); });
await seg("listTags", async () => (await svc.listTags({})).tags.map((t) => t.tag + ":" + t.count).sort());
await seg("register", async () => (await svc.registerTag({ name: "丁", note: "新标签" })).tag);
await seg("duplicate", async () => { await svc.registerTag({ name: "丁" }); return "未拒绝"; });
await seg("bad-name", async () => { await svc.registerTag({ name: "甲,乙" }); return "未拒绝"; });
await seg("save-unregistered", async () => { await svc.saveNote({ scope: "global", id: "b", tags: "戊" }); return "未拒绝"; });
await seg("save-registered", async () => (await svc.saveNote({ scope: "global", id: "b", tags: "甲, 丁" })).tags);
await seg("delete-referenced", async () => { await svc.deleteTag({ name: "甲" }); return "未拒绝"; });
await seg("update-note", async () => (await svc.updateTag({ name: "丁", note: "改过的备注" })).note);
await seg("note-persisted", () => readTagRegistry().tags.find((t) => t.name === "丁").note);
await seg("replace", async () => (await svc.replaceTag({ from: "甲", to: "丁" })).changed);
await seg("note-after-replace", () => readFileSync(${JSON.stringify(join(root, "global", "notes", "b.md"))}, "utf8").split(String.fromCharCode(10)).find((l) => l.startsWith("tags:")));
await seg("registry-after-replace", () => readTagRegistry().tags.map((t) => t.name).sort());
await seg("delete-unreferenced", async () => { await svc.deleteTag({ name: "戊" }).catch(() => null); return readTagRegistry().tags.map((t) => t.name).sort(); });
await seg("delete-nonexistent", async () => { await svc.deleteTag({ name: "不存在" }); return "未拒绝"; });
// ⑧ 模型工具 sticky_notes_tags：不传 = 列全部（含系统标签）；传 = 名字 + 备注；不存在 = 明确说
//    台账的改 / 删 / 替换不再注册为模型工具；新增改走 sticky_notes_add_tag（另见 tests/tag-add.mjs），本节仍直接走服务（用户路径）。
const { defineStickyNotesTools } = mod;
const tagTool = defineStickyNotesTools(svc).find((t) => t.name === "sticky_notes_tags");
await seg("tool-names-only", async () => (await tagTool.execute({}))[0].text);
await seg("tool-one", async () => (await tagTool.execute({ name: "丁" }))[0].text);
await seg("tool-missing", async () => (await tagTool.execute({ name: "丁丁" }))[0].text);
await seg("tool-names", () => defineStickyNotesTools(svc).map((t) => t.name).sort());
await seg("tool-description", () => tagTool.description);
await seg("tool-system-one", async () => (await tagTool.execute({ name: "规矩" }))[0].text);
await seg("svc-register", async () => (await svc.registerTag({ name: "戊", note: "  工具" + String.fromCharCode(10) + "注册。  " })).tag);
await seg("register-normalized-note", () => readTagRegistry().tags.find((t) => t.name === "戊").note);
await seg("register-dot-note", async () => (await svc.registerTag({ name: "辛。", note: "注册回报。" })).tag);
await seg("tags-dot-near", async () => (await tagTool.execute({ name: "辛" }))[0].text);
await seg("register-cleanup", async () => (await svc.deleteTag({ name: "辛。" })).tag);
await seg("register-dup", async () => { await svc.registerTag({ name: "戊" }); return "未拒绝"; });
await seg("delete-referenced", async () => { await svc.deleteTag({ name: "乙" }); return "未拒绝"; });
await seg("delete-ok", async () => (await svc.deleteTag({ name: "戊" })).tag);
await seg("delete-missing", async () => { await svc.deleteTag({ name: "不存在xyz" }); return "未拒绝"; });
await seg("replace-create", async () => { await svc.registerTag({ name: "己" }); await svc.registerTag({ name: "庚" }); return "ok"; });
await seg("replace-same", async () => { await svc.replaceTag({ from: "己", to: "己" }); return "未拒绝"; });
await seg("replace-target-missing", async () => { await svc.replaceTag({ from: "己", to: "不存在xyz" }); return "未拒绝"; });
await seg("replace-ok", async () => { const r = await svc.replaceTag({ from: "乙", to: "庚" }); return { from: r.from, to: r.to, changed: r.changed, byScope: r.byScope }; });
await seg("replace-source-gone", async () => { const names = readTagRegistry().tags.map((t) => t.name); return names.includes("乙") ? "源标签还在" : "源标签已移除"; });
// ⑪ 改备注（0.1.12）：改已有标签的备注——与注册互斥（注册重名会拒）
await seg("svc-update-note", async () => (await svc.updateTag({ name: "丁", note: "工具改的备注。" })).note);
await seg("update-persisted", () => readTagRegistry().tags.find((t) => t.name === "丁").note);
await seg("update-normalized", async () => (await svc.updateTag({ name: "丁", note: "  甲行" + String.fromCharCode(10) + "乙行  " })).note);
await seg("update-normalized-persisted", () => readTagRegistry().tags.find((t) => t.name === "丁").note);
await seg("update-missing", async () => { await svc.updateTag({ name: "不存在xyz", note: "x" }); return "未拒绝"; });
await seg("update-too-long", async () => { await svc.updateTag({ name: "丁", note: "x".repeat(201) }); return "未拒绝"; });
await seg("update-empty-name", async () => { await svc.updateTag({ name: "   ", note: "x" }); return "未拒绝"; });
await seg("update-clear", async () => (await svc.updateTag({ name: "丁" })).note);
await seg("update-cleared-persisted", () => readTagRegistry().tags.find((t) => t.name === "丁").note);
await seg("update-keeps-name", () => { const names = readTagRegistry().tags.map((t) => t.name); return names.includes("丁") ? "名字未变" : "名字丢了"; });
// ⑫ 规则标签 × 加载方式：带规则标签的便利贴必须「在场」
//    「规矩」是内建系统标签——不需要注册就能挂，但台账 CRUD 改不掉它的定义。
await seg("rule-register", async () => { try { await svc.registerTag({ name: "规矩", note: "规则载体" }); return "未拒绝"; } catch (e) { return String(e.message); } });
await seg("rule-config-default", async () => (await svc.getConfig({})).ruleTags);
await seg("rule-attach-unregistered", async () => (await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "fixed" })).tags);
await seg("rule-title-rejected", async () => { await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "title" }); return "未拒绝"; });
await seg("rule-manual-rejected", async () => { await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "manual" }); return "未拒绝"; });
await seg("rule-fixed-ok", async () => (await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "fixed" })).loadMode);
await seg("rule-disabled-ok", async () => (await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "disabled" })).loadMode);
await seg("rule-precheck-title", async () => { await svc.precheckWrite({ scope: "global", title: "t", body: "b", tags: "规矩", loadMode: "title" }); return "未拒绝"; });
await seg("rule-precheck-scope-default", async () => (await svc.precheckWrite({ scope: "global", title: "t", body: "b", tags: "规矩" })).label);
await seg("rule-non-rule-title-ok", async () => (await svc.saveNote({ scope: "global", id: "b", tags: "丙", loadMode: "title" })).loadMode);
await seg("rule-custom-config", async () => { await svc.saveConfig({ ruleTags: "丙" }); return (await svc.getConfig({})).ruleTags; });
await seg("rule-custom-presence", async () => (await svc.getConfig({})).presenceRuleTags);
await seg("rule-custom-rejected", async () => { await svc.saveNote({ scope: "global", id: "b", tags: "丙", loadMode: "title" }); return "未拒绝"; });
// 配置只**追加**——换成「丙」之后，内建「规矩」照样禁止显式 title / manual。
await seg("rule-custom-system-title", async () => { await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "title" }); return "未拒绝"; });
await seg("rule-off-constraint", async () => { await svc.saveConfig({ ruleTags: "" }); const tags = (await svc.getConfig({})).ruleTags; const presence = (await svc.getConfig({})).presenceRuleTags; const mode = (await svc.saveNote({ scope: "global", id: "b", tags: "丙", loadMode: "title" })).loadMode; return JSON.stringify(tags) + " | " + JSON.stringify(presence) + " | " + mode; });
// 留空只关掉额外规则（丙）；内建「规矩」关不掉。
await seg("rule-off-system-title", async () => { await svc.saveNote({ scope: "global", id: "a", tags: "规矩", loadMode: "title" }); return "未拒绝"; });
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

console.log("① 自举：把存量便利贴里在用的标签写进台账");
ok("台账文件已创建", existsSync(join(root, "tags.json")), join(root, "tags.json"));
ok("登记了 甲/乙/丙", JSON.stringify([...(value("bootstrap") || [])].sort()) === JSON.stringify(["丙", "乙", "甲"].sort()), JSON.stringify(value("bootstrap")));

console.log("② 列表：台账为权威，次数来自扫描（系统标签内建可见）");
ok("甲:2 乙:1 丙:1 + 规矩:0（系统标签）", JSON.stringify([...(value("listTags") || [])].sort()) === JSON.stringify(["甲:2", "乙:1", "丙:1", "规矩:0"].sort()), JSON.stringify(value("listTags")));

console.log("③ 注册校验");
ok("注册「丁」成功", value("register") === "丁", JSON.stringify(results.get("register")));
ok("重名被拒", errorOf("duplicate").includes("已存在同样标签"), errorOf("duplicate"));
ok("含逗号的名字被拒", errorOf("bad-name").includes("逗号"), errorOf("bad-name"));

console.log("④ 严格模式：未注册标签不许写进便利贴（系统标签除外）");
ok("写「戊」被拒", errorOf("save-unregistered").includes("未注册的标签"), errorOf("save-unregistered"));
ok("写「甲, 丁」通过", JSON.stringify(value("save-registered")) === JSON.stringify(["甲", "丁"]), JSON.stringify(value("save-registered")));

console.log("⑤ 删除：引用不为 0 一律拒绝");
ok("删「甲」被拒（引用不为 0）", errorOf("delete-referenced").includes("引用不为"), errorOf("delete-referenced"));

console.log("⑥ 备注：只在台账里，不落便利贴");
ok("备注更新成功", value("update-note") === "改过的备注", JSON.stringify(results.get("update-note")));
ok("备注已落盘", value("note-persisted") === "改过的备注", JSON.stringify(results.get("note-persisted")));

console.log("⑦ 替换：改写引用并移除源标签");
ok("改写了贴子数 > 0", Number(value("replace")) > 0, JSON.stringify(value("replace")));
ok("贴子里的 tags 已换成 丁", String(value("note-after-replace")).includes("丁"), String(value("note-after-replace")));
ok("替换后源标签已从台账移除（剩 乙/丙/丁）", JSON.stringify([...(value("registry-after-replace") || [])].sort()) === JSON.stringify(["乙", "丙", "丁"].sort()), JSON.stringify(value("registry-after-replace")));
ok("删除未注册标签被拒", errorOf("delete-nonexistent").includes("标签未注册"), errorOf("delete-nonexistent"));

console.log("⑧ 模型工具 sticky_notes_tags（台账改删合并入口不再注册为工具；新增见 tag-add.mjs）");
ok("不传参数列出全部标签且不含备注", String(value("tool-names-only")).includes("个标签：") && !String(value("tool-names-only")).includes("备注"), String(value("tool-names-only")));
ok("系统标签「规矩」在列表里标注为系统标签", String(value("tool-names-only")).includes("规矩（系统标签）"), String(value("tool-names-only")));
ok("传名字返回备注", String(value("tool-one")).includes("标签“丁”") && String(value("tool-one")).includes("改过的备注"), String(value("tool-one")));
ok("不存在时明确说不存在", String(value("tool-missing")).includes("不存在"), String(value("tool-missing")));
ok("模型工具 7 个（新增 add_tag；四个台账管理工具已下线）", JSON.stringify(value("tool-names")) === JSON.stringify(["sticky_notes_add_tag", "sticky_notes_create", "sticky_notes_delete", "sticky_notes_edit", "sticky_notes_list", "sticky_notes_read", "sticky_notes_tags"]), JSON.stringify(value("tool-names")));
ok("标签工具描述交代「只读 + 台账由用户维护」", String(value("tool-description")).includes("只读") && String(value("tool-description")).includes("标签管理"), String(value("tool-description")).slice(0, 160));
ok("按名字查系统标签：标注 + 内建定义可见", String(value("tool-system-one")).includes("（系统标签）") && String(value("tool-system-one")).includes("系统标签："), String(value("tool-system-one")));

console.log("⑨ 注册 / 删除（服务路径；模型已无此入口）");
ok("注册成功并回报标签名", value("register-dot-note") === "辛。", JSON.stringify(results.get("register-dot-note")));
ok("注册备注换行转单空格并 trim 后落盘", value("register-normalized-note") === "工具 注册。", JSON.stringify(value("register-normalized-note")));
ok("相近标签以闭合「」包裹并仅一处尾句号", String(value("tags-dot-near")).includes("「辛。」。") && !String(value("tags-dot-near")).includes("辛。。"), String(value("tags-dot-near")));
ok("相近标签探针清理成功", value("register-cleanup") === "辛。", JSON.stringify(value("register-cleanup")));
ok("重名被拒", errorOf("register-dup").includes("已存在同样标签"), errorOf("register-dup"));
ok("删引用中的标签被拒（带引用数）", errorOf("delete-referenced").includes("引用不为"), errorOf("delete-referenced"));
ok("删引用为 0 的成功", value("delete-ok") === "戊", JSON.stringify(value("delete-ok")));
ok("删不存在的被拒", errorOf("delete-missing").includes("未注册"), errorOf("delete-missing"));

console.log("⑩ 替换（服务路径）");
ok("同源同目标被拒", errorOf("replace-same").includes("不能是标签自己"), errorOf("replace-same"));
ok("目标未注册被拒", errorOf("replace-target-missing").includes("未注册"), errorOf("replace-target-missing"));
ok("替换成功并回报条数与归属", (value("replace-ok") || {}).changed > 0 && (value("replace-ok") || {}).to === "庚" && typeof (value("replace-ok") || {}).byScope === "object", JSON.stringify(value("replace-ok")));
ok("源标签已从台账移除", value("replace-source-gone") === "源标签已移除", String(value("replace-source-gone")));

console.log("⑪ 改备注（服务路径）");
ok("改备注成功、逐字保留句号", value("svc-update-note") === "工具改的备注。" && String(value("svc-update-note")).includes("。"), JSON.stringify(value("svc-update-note")));
ok("备注已落盘并逐字保留", value("update-persisted") === "工具改的备注。", JSON.stringify(value("update-persisted")));
ok("改备注换行转单空格并 trim", value("update-normalized") === "甲行 乙行" && value("update-normalized-persisted") === "甲行 乙行", JSON.stringify({ output: value("update-normalized"), stored: value("update-normalized-persisted") }));
ok("未注册标签被拒", errorOf("update-missing").includes("标签未注册"), errorOf("update-missing"));
ok("备注超 200 字节被拒", errorOf("update-too-long").includes("备注"), errorOf("update-too-long"));
ok("空名字被拒", errorOf("update-empty-name").includes("标签名不能为空"), errorOf("update-empty-name"));
ok("不传 note = 清空", value("update-clear") === "", JSON.stringify(value("update-clear")));
ok("清空后台账存的是空串", value("update-cleared-persisted") === "", JSON.stringify(value("update-cleared-persisted")));
ok("改备注不改名（姓名是键）", value("update-keeps-name") === "名字未变", String(value("update-keeps-name")));

console.log("⑫ 规则标签 × 加载方式（带规则标签必须「在场」）+ 系统标签保留名");
ok("系统标签不能经台账注册（保留名）", String(value("rule-register")).includes("系统标签"), String(value("rule-register")));
ok("默认规则标签是「规矩」", JSON.stringify(value("rule-config-default")) === JSON.stringify(["规矩"]), JSON.stringify(value("rule-config-default")));
ok("系统标签不用注册就能挂到便利贴上", JSON.stringify(value("rule-attach-unregistered")) === JSON.stringify(["规矩"]), JSON.stringify(value("rule-attach-unregistered")));
ok("规矩 + 标题注入被拒（正文不进上下文）", errorOf("rule-title-rejected").includes("要求贴子在场"), errorOf("rule-title-rejected"));
ok("规矩 + 手动读取被拒", errorOf("rule-manual-rejected").includes("要求贴子在场"), errorOf("rule-manual-rejected"));
ok("规矩 + 固定注入放行", value("rule-fixed-ok") === "fixed", JSON.stringify(value("rule-fixed-ok")));
ok("规矩 + 禁用放行（明确关掉，不算在场伪装）", value("rule-disabled-ok") === "disabled", JSON.stringify(value("rule-disabled-ok")));
ok("预检对 title 也拒（不留半成品）", errorOf("rule-precheck-title").includes("要求贴子在场"), errorOf("rule-precheck-title"));
ok("预检不传 loadMode 时按作用域默认（全局 = fixed）放行", value("rule-precheck-scope-default") === "全局", JSON.stringify(value("rule-precheck-scope-default")));
ok("非规则标签用标题注入不受影响", value("rule-non-rule-title-ok") === "title", JSON.stringify(value("rule-non-rule-title-ok")));
ok("规则标签可改（换成「丙」）", JSON.stringify(value("rule-custom-config")) === JSON.stringify(["丙"]), JSON.stringify(value("rule-custom-config")));
ok("换成「丙」后其标题注入被拒", errorOf("rule-custom-rejected").includes("要求贴子在场"), errorOf("rule-custom-rejected"));
ok("presenceRuleTags = 规矩 + 配置追加（丙）", JSON.stringify(value("rule-custom-presence")) === JSON.stringify(["规矩", "丙"]), JSON.stringify(value("rule-custom-presence")));
ok("换成「丙」后「规矩」仍禁止标题注入（配置只追加）", errorOf("rule-custom-system-title").includes("要求贴子在场"), errorOf("rule-custom-system-title"));
ok("留空 = 只关掉额外规则（丙 可标题注入），配置字段为空、presence 仍含规矩", String(value("rule-off-constraint")) === '[] | ["规矩"] | title', String(value("rule-off-constraint")));
ok("留空后「规矩」照样禁止标题注入（内建约束关不掉）", errorOf("rule-off-system-title").includes("要求贴子在场"), errorOf("rule-off-system-title"));

console.log("⑬ 删除保护②：服务回报点名「消失的是什么」（界面/服务不拦，只亮出）");
ok("自动注入贴被删 ⇒ 提示「自动注入 / 正文不再进入上下文」", String(value("del-notice-auto")).includes("自动注入") && String(value("del-notice-auto")).includes("不再进入上下文"), String(value("del-notice-auto")));
ok("标题注入贴被删 ⇒ 提示「索引行不再出现」", String(value("del-notice-title")).includes("标题注入") && String(value("del-notice-title")).includes("索引行"), String(value("del-notice-title")));
ok("手动读取贴被删 ⇒ 无提示（本来就不进上下文）", value("del-notice-manual") === "（无提示）", String(value("del-notice-manual")));
ok("带规则标签的贴走**服务**仍可删（界面/用户不受限，闸门只在工具侧）", value("del-rule-via-service") && value("del-rule-via-service").exists === false, JSON.stringify(value("del-rule-via-service")));
ok("服务删除也照样点名（规则贴原本在场同样会离场）", String((value("del-rule-via-service") || {}).notice).includes("自动注入"), JSON.stringify(value("del-rule-via-service")));

rmSync(sandbox, { recursive: true, force: true });
console.log(failed === 0 ? "标签台账自检通过。" : "标签台账自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
