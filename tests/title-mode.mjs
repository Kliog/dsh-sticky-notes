/**
 * 离线自检：标题注入（loadMode=title）通道与索引行格式。
 *
 * title 的产品语义：只把「(scope=…, id=…) 「标题」｜标签」索引行送进上下文，正文不进；
 * 模型按需用 sticky_notes_read(scope, id) 取正文——scope 与 id 从行首定位参数**原样复制**。
 * 本套件把 HOME 指到临时沙箱（子进程），夹具全部合成，不碰真实数据目录。
 * 读取工具端到端（真实 cordis/systemPrompt/defineTool 部件）见 tests/title-read-e2e.mjs。
 *
 * 运行：node tests/title-mode.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readScopeDefaults, allowedModesOf, normalizeLoadMode, LOAD_MODE_LABELS } from "../lib/index.js";

let failed = 0;
function ok(name, cond, detail) {
	if (cond) {
		console.log("  ✓ " + name);
	} else {
		failed += 1;
		console.log("  ✗ " + name + (detail ? " —— " + detail : ""));
	}
}

console.log("① 常量与白名单");
{
	ok("LOAD_MODE_LABELS 含 title", LOAD_MODE_LABELS.title === "标题注入", JSON.stringify(LOAD_MODE_LABELS));
	const d = readScopeDefaults("global", join(tmpdir(), "sn-no-such-dir", "global", "config.yaml"));
	ok("global 兜底白名单含 title", allowedModesOf(d).includes("title"), [...allowedModesOf(d)].join(","));
	const fb = readScopeDefaults("global", "/nonexistent/config.yaml");
	ok("global 兜底仍不含 automatic", ![...fb.allowed].includes("automatic"), [...fb.allowed].join(","));
	ok("local / private 兜底含 title 且不含 fixed",
		[readScopeDefaults("local", "/nonexistent/config.yaml"), readScopeDefaults("private", "/nonexistent/config.yaml")]
			.every((dd) => allowedModesOf(dd).includes("title") && !allowedModesOf(dd).includes("fixed")));
}

console.log("② 归一化：title 合法、未知模式回落默认");
{
	const allowed = new Set(["automatic", "title", "manual", "disabled"]);
	ok("title 是合法 loadMode", normalizeLoadMode("title", "automatic", allowed) === "title");
	ok("未知值回落默认", normalizeLoadMode("nonsense", "automatic", allowed) === "automatic");
	ok("白名单外的值回落默认", normalizeLoadMode("fixed", "automatic", allowed) === "automatic");
}

// ── 沙箱夹具 + 子进程装配（HOME=沙箱 ⇒ NOTES_ROOT 指向副本）─────────────
let sandbox;
try {
	sandbox = mkdtempSync(join(tmpdir(), "sn-title-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）：" + String((error && error.message) || error));
	process.exit(0);
}
const gDir = join(sandbox, ".dsh", "sticky-notes", "global", "notes");
const pDir = join(sandbox, ".dsh", "sticky-notes", "private", "sessions", "session-t", "notes");
mkdirSync(gDir, { recursive: true });
mkdirSync(pDir, { recursive: true });
const mk = (mode, tags, title, body) => `---\nloadMode: ${mode}${tags.length ? `\ntags: ${tags.join(", ")}` : ""}\n---\n\n# ${title}\n\n${body}\n`;
writeFileSync(join(gDir, "alpha.md"), mk("title", ["甲", "乙"], "甲贴", "GLOBAL-正文-不应出现在索引"));
writeFileSync(join(gDir, "beta.md"), mk("title", [], "乙贴", "GLOBAL-正文乙"));
writeFileSync(join(pDir, "alpha.md"), mk("title", ["丙"], "甲贴", "PRIVATE-正文-同名同ID"));
writeFileSync(join(gDir, "full.md"), mk("fixed", [], "全文贴", "FIXED-全文正文"));

const child = `
const mod = await import(${JSON.stringify(join(process.cwd(), "lib", "index.js"))});
const SANDBOX = ${JSON.stringify(sandbox)};
let failed = 0;
const ok = (name, cond, detail) => { if (cond) console.log("  ✓ " + name); else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + String(detail) : "")); } };

// 真实装配（global 全量 + private/session-t）：本进程 HOME 已指向沙箱。
const built = mod.buildInjection({ sessionId: "session-t", preset: undefined });
const lines = built.title.split("\\n").filter((l) => l.startsWith("- (scope="));
ok("title 通道只含索引行（无三级标题正文形态）", built.title !== "" && !built.title.includes("###"), built.title.slice(0, 120));
ok("索引行以行首 locator 开头且可解析", lines.length >= 3 && lines.every((l) => /^- \\(scope=(global|local|private), id=[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\) /.test(l)), lines.join(" ; "));
ok("索引行含标签数据（甲、乙 / 丙）", lines.some((l) => l.includes("｜甲、乙")) && lines.some((l) => l.includes("｜丙")), lines.join(" ; "));
ok("无标签贴索引行没有空「｜」段", lines.every((l) => !l.includes("｜ )") && !l.includes("｜(") && !l.includes("「」")), lines.join(" ; "));
ok("索引不含正文（两条 title 正文标记都不在）", !built.title.includes("不应出现在索引") && !built.title.includes("正文乙"), "");
ok("title 正文也不在 fixed / automatic 通道", !built.fixed.includes("不应出现在索引") && !built.automatic.includes("不应出现在索引"), "");
ok("fixed 条目正文只进 fixed 通道（设计使然）", built.fixed.includes("FIXED-全文正文") && !built.title.includes("FIXED-全文正文"), "");
ok("同名同 ID 的两条贴各自带 scope= 定位",
	lines.some((l) => l.includes("scope=global") && l.includes("id=alpha")) &&
	lines.some((l) => l.includes("scope=private") && l.includes("id=alpha")), lines.join(" ; "));
ok("locator 的 scope 字面值就是 global / local / private 之一", lines.every((l) => /^- \\(scope=(global|local|private),/.test(l)), "");
console.log(JSON.stringify({ failed }));
process.exit(failed === 0 ? 0 : 1);
`;

let code;
try {
	code = execFileSync(process.execPath, ["--input-type=module", "-e", child], {
		encoding: "utf8",
		cwd: process.cwd(),
		env: Object.assign({}, process.env, { HOME: sandbox }),
		timeout: 30_000
	});
} catch (error) {
	console.log(error.stdout || "");
	console.log(error.stderr || "");
	console.log("  ✗ 子进程装配失败（exit=" + error.status + "）");
	failed += 1;
	code = "";
}
// 子进程的 ✓/✗ 断言行原样转述（其 stdout 就是断言记录）。
for (const line of code.split("\n")) if (/[✓✗]/.test(line)) console.log(line);
{
	const tail = code.trim().split("\n").pop() || "";
	let sub = -1;
	try { sub = JSON.parse(tail).failed; } catch { /* 缺汇总行按失败计 */ }
	ok("子进程装配断言全部通过", sub === 0, "failed=" + tail);
}
rmSync(sandbox, { recursive: true, force: true });

console.log("");
console.log(failed === 0 ? "标题注入自检通过。" : "标题注入自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
