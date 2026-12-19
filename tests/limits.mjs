/**
 * 离线自检：限额与配置落盘。
 *
 * 隔离手法同 tests/tags.mjs：HOME 指向临时沙箱 → 插件的 NOTES_ROOT 全在沙箱里，
 * 配置写入、合计字节、注入上限全在沙箱里跑，不碰真实数据。
 *
 * 运行：node tests/limits.mjs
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

let sandbox;
try {
	sandbox = mkdtempSync(join(tmpdir(), "sn-limits-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
	process.exit(0);
}
const root = join(sandbox, ".dsh", "sticky-notes");
mkdirSync(join(root, "global", "notes"), { recursive: true });
// 一条 100 字节级的贴子；标题层级顶格用例另造
writeFileSync(join(root, "global", "notes", "a.md"), "---\nloadMode: fixed\n---\n\n# 甲\n\n正文\n");

const child = `
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const seg = async (label, fn) => {
	try { const value = await fn(); console.log(JSON.stringify({ label, ok: true, value })); }
	catch (error) { console.log(JSON.stringify({ label, ok: false, error: String((error && error.message) || error) })); }
};
const mod = await import(${JSON.stringify(PLUGIN)});
const { StickyNotesService, readRootConfig, ROOT_CONFIG_FILE } = mod;
const d = () => {};
const svc = new StickyNotesService({ get: () => undefined, provide: () => d, on: () => d, effect: () => d, set: () => {}, reflect: { provide: () => d, get: () => undefined, set: () => {} }, scope: { get: () => undefined, reflect: { provide: () => d } } });

await seg("getConfig-default", async () => (await svc.getConfig({})).inject);
await seg("save-config", async () => {
	const res = await svc.saveConfig({ scopes: { global: { maxNoteBytes: 400, maxTotalBytes: 120, maxNotes: 3, maxHeadingDepth: 3 } }, inject: { fixed: 300 }, titleMaxBytes: 8 });
	return { inject: res.inject, titleMaxBytes: res.titleMaxBytes, global: { note: res.scopes.global.maxNoteBytes, total: res.scopes.global.maxTotalBytes, notes: res.scopes.global.maxNotes, depth: res.scopes.global.maxHeadingDepth } };
});
await seg("config-file-kept-comments", () => {
	const text = readFileSync(join(process.env.HOME, ".dsh", "sticky-notes", "global", "config.yaml"), "utf8");
	return { hasComment: text.includes("#"), hasValue: text.includes("maxNoteBytes: 400") };
});
await seg("root-config-written", () => readRootConfig());
// precheckWrite 与 saveNote / createNote 同门槛（至少一个已登记标签）——
// 限额用例统一带上已注册标签，让被测错误保持是限额本身。
await seg("precheck-register-tag", async () => (await svc.registerTag({ name: "测试" })).tag);
await seg("title-too-long", async () => { await svc.precheckWrite({ scope: "global", title: "九个字的名字超了", body: "x", tags: "测试" }); return "未拒绝"; });
await seg("title-ok", async () => (await svc.precheckWrite({ scope: "global", title: "短名", body: "x", tags: "测试" })).bytes);
await seg("note-too-big", async () => { await svc.precheckWrite({ scope: "global", title: "短名", body: "x".repeat(500), tags: "测试" }); return "未拒绝"; });
await seg("depth-equal-ok", async () => (await svc.precheckWrite({ scope: "global", title: "短名", body: "## 二级\\n### 三级", tags: "测试" })).bytes);
await seg("depth-over-rejected", async () => { await svc.precheckWrite({ scope: "global", title: "短名", body: "## 二级\\n### 三级\\n#### 四级", tags: "测试" }); return "未拒绝"; });
await seg("total-over-rejected", async () => { await svc.precheckWrite({ scope: "global", title: "短名", body: "y".repeat(200), tags: "测试" }); return "未拒绝"; });
await seg("precheck-no-tag", async () => { await svc.precheckWrite({ scope: "global", title: "短名", body: "x" }); return "未拒绝"; });
await seg("scope-missing", async () => { await svc.listNotes({}); return "未拒绝"; });
await seg("scope-invalid", async () => { await svc.listNotes({ scope: "nope" }); return "未拒绝"; });
await seg("scope-create-missing", async () => { await svc.createNote({ title: "x" }); return "未拒绝"; });
await seg("step0-rules", async () => { await svc.saveConfig({ scopes: { global: { maxNoteBytes: 0, maxTotalBytes: 0, maxNotes: 0, maxHeadingDepth: 0 } }, inject: { fixed: 0 }, titleMaxBytes: 0 }); return (await svc.getConfig({})).scopes.global; });

// ⑤ 注入用量（只读视图的数据源）：与真实注入同一套装入规则
await seg("stats-accounting", () => {
	const parts = [{ label: "测试", texts: ["abcdef"] }];
	const noCap = mod.renderChannelWithStats(parts, 0);
	const tight = mod.renderChannelWithStats(parts, 16);
	const loose = mod.renderChannelWithStats(parts, 17); // 恰好等于本条 17 字节 ⇒ 按 > 判定应放行
	return {
		headerPlusText: noCap.bytes, // 通道头 8 字节 + 空行 2 字节 + 正文 6 字节 = 16
		notes: noCap.notes,
		tightSkipped: tight.skipped,
		looseSkipped: loose.skipped,
		sameAsRenderChannel: mod.renderChannel(parts, 0) === noCap.text
	};
});
await seg("stats-session", async () => {
	const dir = join(process.env.HOME, ".dsh", "sticky-notes", "global", "notes");
	writeFileSync(join(dir, "s-fixed.md"), "---\\nloadMode: fixed\\n---\\n\\n# 甲\\n\\n" + "A".repeat(60));
	writeFileSync(join(dir, "s-title.md"), "---\\nloadMode: title\\n---\\n\\n# 丙\\n\\n" + "C".repeat(60));
	// automatic 贴放**会话**作用域：全局作用域默认加载方式是 fixed，automatic 会被回退（这不是统计的错）
	const priv = join(process.env.HOME, ".dsh", "sticky-notes", "private", "sessions", "s-x", "notes");
	mkdirSync(priv, { recursive: true });
	writeFileSync(join(priv, "s-auto.md"), "---\\nloadMode: automatic\\n---\\n\\n# 乙\\n\\n" + "B".repeat(60));
	await svc.saveConfig({ inject: { fixed: 24, automatic: 0, title: 0 } });
	const stats = mod.injectionStats({ sessionId: "s-x", preset: "cordis" });
	const sum = (channel) => (stats[channel].scopes || []).reduce((acc, s) => acc + (s.bytes || 0), 0);
	return {
		fixedCap: stats.fixed.cap, fixedNotes: stats.fixed.notes, fixedSkipped: stats.fixed.skipped, fixedBytes: stats.fixed.bytes,
		autoCap: stats.automatic.cap, autoNotes: stats.automatic.notes, autoBytes: stats.automatic.bytes,
		titleNotes: stats.title.notes,
		bytesEqualsScopeSum: stats.fixed.bytes === sum("fixed") && stats.automatic.bytes === sum("automatic") && stats.title.bytes === sum("title"),
		preset: stats.preset
	};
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
	try { const item = JSON.parse(line); results.set(item.label, item); } catch { /* 忽略 */ }
}
const value = (label) => (results.get(label) || {}).value;
const errorOf = (label) => (results.get(label) || {}).error || "";

console.log("① 读配置：默认全 0（不限）");
ok("三个注入通道默认 0", JSON.stringify(value("getConfig-default")) === JSON.stringify({ fixed: 0, automatic: 0, title: 0 }), JSON.stringify(value("getConfig-default")));

console.log("② 写配置：作用域数值 + 注入上限 + 主题长度都落盘");
const saved = value("save-config") || {};
ok("global 四项写入", saved.global && saved.global.note === 400 && saved.global.total === 120 && saved.global.notes === 3 && saved.global.depth === 3, JSON.stringify(saved));
ok("注入上限写入", saved.inject && saved.inject.fixed === 300, JSON.stringify(saved.inject));
ok("主题长度写入", saved.titleMaxBytes === 8, String(saved.titleMaxBytes));
ok("config.yaml 的手写注释保留", value("config-file-kept-comments") && value("config-file-kept-comments").hasComment === true, JSON.stringify(value("config-file-kept-comments")));
ok("根配置可读回", value("root-config-written") && value("root-config-written").injectFixed === 300, JSON.stringify(value("root-config-written")));

console.log("③ 限额判定（全部发生在写之前）");
ok("主题超长被拒", errorOf("title-too-long").includes("主题"), errorOf("title-too-long"));
ok("主题合规通过（返回字节数）", Number(value("title-ok")) > 0, JSON.stringify(value("title-ok")));
ok("单条超限被拒（带差值）", errorOf("note-too-big").includes("超出"), errorOf("note-too-big"));
ok("标题层级**恰好等于上限**放行（防 >= 回归）", Number(value("depth-equal-ok")) > 0, JSON.stringify(value("depth-equal-ok")));
ok("标题层级超一级被拒", errorOf("depth-over-rejected").includes("标题层级"), errorOf("depth-over-rejected"));
ok("合计超限被拒", errorOf("total-over-rejected").includes("合计"), errorOf("total-over-rejected"));
ok("预检与保存同门槛：无标签被拒", errorOf("precheck-no-tag").includes("至少一个"), errorOf("precheck-no-tag"));

console.log("③.5 scope 必须显式给出（缺参不再静默落 global）");
ok("listNotes 缺 scope 被拒", errorOf("scope-missing").includes("scope 必须显式给出"), errorOf("scope-missing"));
ok("非法 scope 被拒", errorOf("scope-invalid").includes("scope 必须显式给出"), errorOf("scope-invalid"));
ok("createNote 缺 scope 被拒（写路径也不许静默落 global）", errorOf("scope-create-missing").includes("scope 必须显式给出"), errorOf("scope-create-missing"));

console.log("③.9 注入用量：与真实注入同一套装入规则（0 = 不限）");
const acct = value("stats-accounting") || {};
ok("计量含通道头（通道头 11 + 正文 6 = 17）", acct.headerPlusText === 17, JSON.stringify(acct));
ok("条数计 1", acct.notes === 1, JSON.stringify(acct));
ok("上限 16 装不下（17 > 16 ⇒ 跳过）", acct.tightSkipped === 1, JSON.stringify(acct));
ok("上限恰好 17 ⇒ 放行（按 > 判定，防 >= 回归）", acct.looseSkipped === 0, JSON.stringify(acct));
ok("上限卡紧时整条跳过", (value("stats-session") || {}).fixedSkipped >= 1, JSON.stringify(value("stats-session")));
ok("renderChannel 与带计量版同源（薄壳等价）", acct.sameAsRenderChannel === true, JSON.stringify(acct));
const ss = value("stats-session") || {};
ok("fixed 上限 24 字节 ⇒ 装不下 60 字节正文，全部跳过", ss.fixedCap === 24 && ss.fixedNotes === 0 && ss.fixedSkipped >= 1, JSON.stringify(ss));
ok("automatic 上限 0 = 不限 ⇒ 照常装入（会话作用域）", ss.autoCap === 0 && ss.autoNotes >= 1 && ss.autoBytes > 0, JSON.stringify(ss));
ok("title 通道有索引行", ss.titleNotes >= 1, JSON.stringify(ss));
ok("通道字节 = 各作用域之和（同一套计量）", ss.bytesEqualsScopeSum === true, JSON.stringify(ss));
ok("回传局部预设名", ss.preset === "cordis", JSON.stringify(ss));

console.log("④ 0 = 不限（写回 0 后全部放行）");
const zero = value("step0-rules") || {};
ok("四项回到 0", zero.maxNoteBytes === 0 && zero.maxTotalBytes === 0 && zero.maxNotes === 0 && zero.maxHeadingDepth === 0, JSON.stringify(zero));

rmSync(sandbox, { recursive: true, force: true });
console.log(failed === 0 ? "限额自检通过。" : "限额自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
