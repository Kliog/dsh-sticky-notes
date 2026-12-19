/**
 * 离线自检：随仓库分发的**合成种子样例**（tests/fixtures/synthetic-seed/，纯合成数据）。
 *
 * 样例包含 `global/notes/` 下的 3 条合成便签与 `tags.json` 的 3 个合成标签。
 * 本套件保证：① 每条样例都能被插件自己的解析器解析且 front 合法；② 每条样例引用的标签都在
 * 样例台账里（自足）；③ 台账结构与标签说明齐全；④ 文件清单稳定（防误删/误加）。
 *
 * 这是格式自检用的纯合成夹具：不含任何真实用户数据，插件的运行时也不读取该目录。
 *
 * 运行：node tests/seed-fixture.mjs
 */
import { readFileSync, readdirSync } from "node:fs";

const mod = await import(new URL("../lib/index.js", import.meta.url).pathname);
const SEED = new URL("./fixtures/synthetic-seed/", import.meta.url);
const NOTES_DIR = new URL("global/notes/", SEED);
const LEDGER = new URL("tags.json", SEED);

let failed = 0;
function ok(name, condition, detail) {
	if (condition) console.log("  ✓ " + name);
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

const EXPECTED_NOTES = [
	"example-welcome.md", "example-quick-note.md", "example-title-injection.md",
];
const REQUIRED_TAGS = ["示例", "演示", "合成"];
const MODES = new Set(["fixed", "automatic", "title", "manual", "disabled"]);

// —— 台账 ——
const ledger = JSON.parse(readFileSync(LEDGER, "utf8"));
ok("样例台账结构为 {version, tags[]}", ledger && Array.isArray(ledger.tags));
const names = (ledger.tags || []).map((t) => t.name);
ok("样例台账正好是 3 个合成标签", names.length === 3 && REQUIRED_TAGS.every((t) => names.includes(t)),
	"实际 " + JSON.stringify(names));
ok("每个标签都有非空说明", (ledger.tags || []).every((t) => typeof t.note === "string" && t.note.trim() !== ""));

// —— 样例便签 ——
const files = readdirSync(NOTES_DIR).filter((f) => f.endsWith(".md")).sort();
ok("样例目录恰好 3 条", files.length === 3, "实际 " + files.length);
ok("文件清单与预期一致（文件名即 id）", JSON.stringify(files) === JSON.stringify([...EXPECTED_NOTES].sort()),
	"实际 " + JSON.stringify(files));

let allTagsOk = true;
let allFrontOk = true;
for (const file of files) {
	const text = readFileSync(new URL(file, NOTES_DIR), "utf8");
	const parsed = mod.parseNoteText(text);
	const errors = mod.validateFront(parsed.front);
	const tags = String(parsed.front.tags || "").replace(/，/g, ",").split(",").map((x) => x.trim()).filter(Boolean);
	const badTags = tags.filter((t) => !names.includes(t));
	const modeOk = MODES.has(parsed.front.loadMode);
	if (errors.length > 0 || !modeOk || tags.length === 0 || badTags.length > 0 || !parsed.title) allFrontOk = false;
	if (badTags.length > 0) allTagsOk = false;
	console.log("  " + (errors.length === 0 && modeOk && tags.length > 0 && badTags.length === 0 && parsed.title ? "✓" : "✗") +
		" " + file + "  [" + parsed.front.loadMode + "] 标签=" + JSON.stringify(tags) +
		(errors.length ? " 错误=" + JSON.stringify(errors) : "") +
		(badTags.length ? " 未登记=" + JSON.stringify(badTags) : "") +
		(!parsed.title ? " 缺标题" : ""));
}
ok("全部样例：front 合法 + loadMode 合法 + 有标题 + 标签非空", allFrontOk);
ok("全部样例引用的标签都在样例台账里（自足）", allTagsOk);

console.log("");
if (failed) {
	console.log("合成样例检查失败：" + failed + " 项。");
	process.exit(1);
}
console.log("合成样例检查通过（3 条合成便签 + 3 个合成标签，自足）。");
