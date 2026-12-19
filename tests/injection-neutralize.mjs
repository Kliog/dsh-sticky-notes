/**
 * 离线自检：便利贴注入副本的模板中性化。
 *
 * 背景：宿主 systemPrompt 会把任意注入文本里的 {{name}} 当变量；未知或无值时
 * 整轮 prompt assembly 会抛错。这里验证：只改送入 fixed/automatic/title 的副本，
 * 磁盘原文保持逐字不变；所有相邻左花括号都被断开（连 {{{ 也不漏）。
 *
 * 运行：node tests/injection-neutralize.mjs
 */
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const PLUGIN = new URL("../lib/index.js", import.meta.url).pathname;
let failed = 0;
function ok(name, condition, detail) {
	if (condition) console.log("  ✓ " + name);
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

let sandbox;
try {
	sandbox = mkdtempSync(join(tmpdir(), "sn-inject-neutralize-"));
} catch (error) {
	console.log("跳过：本套件需要可写临时目录（当前文件策略可能是 read-only）:" + String((error && error.message) || error));
	process.exit(0);
}
const root = join(sandbox, ".dsh", "sticky-notes");
const globalNotes = join(root, "global", "notes");
const privateNotes = join(root, "private", "sessions", "session-x", "notes");
mkdirSync(globalNotes, { recursive: true });
mkdirSync(privateNotes, { recursive: true });

// 固定 / automatic：标题、正文均包含普通、未知和重叠三个左花括号。
const fixedPath = join(globalNotes, "fixed.md");
const automaticPath = join(privateNotes, "automatic.md");
const titlePath = join(privateNotes, "title.md");
const manualPath = join(privateNotes, "manual.md");
const disabledPath = join(privateNotes, "disabled.md");
writeFileSync(fixedPath, "---\nloadMode: fixed\n---\n\n# 固定{{unknown}}\n\n正文 {{{missing}} 与 {{model}}\n");
writeFileSync(automaticPath, "---\nloadMode: automatic\n---\n\n# 自动{{unknown}}\n\n正文 {{{missing}} 与 {{model}}\n");
// title 通道正文不出现；标题和 tags 都必须覆盖。
writeFileSync(titlePath, "---\nloadMode: title\ntags: 标{{unknown}}, 三{{{broken}}\n---\n\n# 标题{{model}}\n\n正文不应进入索引\n");
writeFileSync(manualPath, "---\nloadMode: manual\n---\n\n# 手动{{unknown}}\n\nmanual 正文\n");
writeFileSync(disabledPath, "---\nloadMode: disabled\n---\n\n# 禁用{{unknown}}\n\ndisabled 正文\n");

const child = `
import { readFileSync } from "node:fs";
const mod = await import(${JSON.stringify(PLUGIN)});
const identity = { sessionId: "session-x", preset: "cordis" };
const built1 = mod.buildInjection(identity);
const built2 = mod.buildInjection(identity);
const disk = {
  fixed: readFileSync(${JSON.stringify(fixedPath)}, "utf8"),
  automatic: readFileSync(${JSON.stringify(automaticPath)}, "utf8"),
  title: readFileSync(${JSON.stringify(titlePath)}, "utf8")
};
const probe = ["{{x}}", "{{{x}}", "{{{{x}}", "{ {x}}", "plain"];
const guarded = probe.map((x) => mod.neutralizePromptTemplateSyntax(x));
// 判别性构造（旧写法 cap=8 卡不住更长的花括号嵌套）：
// 同一段文本：原始 5 B、中性化后 8 B；通道头（"## 测试" + 一个空行）11 B。
// cap 必须落在 (11+5, 11+8] 之间，否则"计量在中性化之前/之后"两种实现结果相同、断言无法判别。
const rawText = "{{x}}";
const neutralizedText = mod.neutralizePromptTemplateSyntax(rawText);
const capRaw = mod.renderChannel([{ label: "测试", texts: [rawText] }], 17);
const capNeutralized = mod.renderChannel([{ label: "测试", texts: [neutralizedText] }], 17);
const sizes = {
  rawText: Buffer.byteLength(rawText, "utf8"),
  neutralizedText: Buffer.byteLength(neutralizedText, "utf8"),
  rawChannel: Buffer.byteLength(capRaw, "utf8"),
  neutralizedChannel: Buffer.byteLength(capNeutralized, "utf8")
};
console.log(JSON.stringify({ built1, built2, disk, guarded, capRaw, capNeutralized, sizes }));
`;
const out = execFileSync(process.execPath, ["--input-type=module", "-e", child], {
	encoding: "utf8",
	env: Object.assign({}, process.env, { HOME: sandbox }),
	cwd: sandbox
});
const result = JSON.parse(out.trim());
const allInjected = [result.built1.fixed, result.built1.automatic, result.built1.title].join("\n");
const zwsp = "\u200B";

console.log("① 三条注入通道：标题 / 正文 / 标签均中性化");
ok("fixed 中没有原始双左花括号", !result.built1.fixed.includes("{{") && result.built1.fixed.includes("{" + zwsp + "{unknown}}"), JSON.stringify(result.built1.fixed));
ok("automatic 中没有原始双左花括号", !result.built1.automatic.includes("{{") && result.built1.automatic.includes("{" + zwsp + "{missing}}"), JSON.stringify(result.built1.automatic));
ok("title 索引标题与标签均中性化", !result.built1.title.includes("{{") && result.built1.title.includes("{" + zwsp + "{model}}") && result.built1.title.includes("{" + zwsp + "{unknown}}"), JSON.stringify(result.built1.title));
ok("title 索引仍保留合法 id（新行首定位参数格式）", result.built1.title.includes("(scope=private, id=title)"), JSON.stringify(result.built1.title));
ok("标题模式正文没有泄漏到索引", !result.built1.title.includes("正文不应进入索引"), JSON.stringify(result.built1.title));
ok("所有注入通道都不含模板开头", !allInjected.includes("{{"), JSON.stringify(result.built1));

console.log("② 重叠 / 畸形开头与幂等性");
ok("连续 3 / 4 个左花括号也不残留模板开头", result.guarded.slice(0, 3).every((v) => !v.includes("{{")), JSON.stringify(result.guarded.slice(0, 3)));
ok("非模板文本不变", result.guarded[3] === "{ {x}}" && result.guarded[4] === "plain", JSON.stringify(result.guarded.slice(3)));
ok("重复构造注入包稳定", JSON.stringify(result.built1) === JSON.stringify(result.built2), "两次 buildInjection 输出不同");

console.log("③ 中性化只作用于注入副本");
ok("fixed 磁盘原文仍含双花括号", result.disk.fixed.includes("{{unknown}}") && result.disk.fixed.includes("{{{missing}}"), JSON.stringify(result.disk.fixed));
ok("automatic 磁盘原文仍含双花括号", result.disk.automatic.includes("{{unknown}}") && result.disk.automatic.includes("{{{missing}}"), JSON.stringify(result.disk.automatic));
ok("title 磁盘标题与 tags 原文仍含双花括号", result.disk.title.includes("标题{{model}}") && result.disk.title.includes("标{{unknown}}"), JSON.stringify(result.disk.title));

console.log("④ 中性化在通道限额之前计字节（判别性构造）");
{
	const raw = result.capRaw;
	const neutralized = result.capNeutralized;
	const s = result.sizes || {};
	// 先锁住"这条断言有判别力"：cap 必须卡在原始尺寸与中性化尺寸之间。
	ok("判别性成立（cap 卡在原始与中性化之间）", s.rawChannel <= 17 && s.neutralizedChannel > 17, JSON.stringify(s));
	ok("不中性化时该条装得下（对照组）", raw.includes("{{x}}") && !raw.includes("已跳过"), JSON.stringify(raw));
	ok("中性化后整条跳过、不是截断", neutralized.includes("已跳过 1 条便利贴") && !neutralized.includes("{{x}}") && !neutralized.includes("{" + zwsp + "{x}}"), JSON.stringify(neutralized));
}

rmSync(sandbox, { recursive: true, force: true });
console.log(failed === 0 ? "注入模板中性化自检通过。" : "注入模板中性化自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
