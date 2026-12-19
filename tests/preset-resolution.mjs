/**
 * 离线自检：局部作用域的「当前预设」解析。
 *
 * 背景：会话的 `header.agentPreset` 是**创建事实**，
 * 会话可在 blank 窗口内用 `agent-preset/selected` 切走；旧实现三处都读 header，
 * 于是 minimal 会话被注入/可读写 `cordis` 的局部便利贴（跨预设误读，写入还会落错目录）。
 * 官方口径 `@deepseek-ai/dsh-agent-preset-registry`：投影 `agentPreset`
 *   { init: (header) => header.agentPreset ?? null, … }，并明说
 *   "Reconstruction reads the `agentPreset` Session projection, never the header"；
 * 官方自己读投影也走 `sessionProjections.stateOf(session, "…")`。
 *
 * 本套件钉三件事：
 *   ① 行为：解析函数按可信度取源——先 owner domain service（agentPresets.presetForSession，
 *      0.2.2-rc.3 已验证存在；null = 明确无预设），再旧投影 API（stateOf，0.2.x 已弃用但旧宿主可用），
 *      最后才 header；两路投影**明确给出 null** 都视为"无预设"，绝不退回 header。
 *   ② 兼容与防御：agentPresets 缺失 / presetForSession 抛错 ⇒ 落到投影；投影缺失/抛错才退回 header。
 *   ③ 接线：读/写/注入三条路都调用同一个解析函数，代码里不再有按 header 直接取预设的调用点。
 * 运行：node tests/preset-resolution.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PLUGIN = fileURLToPath(new URL("../lib/index.js", import.meta.url));
let failed = 0;
function ok(name, condition, detail) {
	if (condition) console.log("  ✓ " + name);
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}

const mod = await import(PLUGIN);
const resolve = mod.resolveSessionPreset;
ok("导出了 resolveSessionPreset（供离线自检）", typeof resolve === "function");

// 会话桩：header 说 cordis（创建事实），投影说 minimal（当前事实）——正是事故现场。
const session = { id: "session-x", header: { agentPreset: "cordis" } };
function ctxWith(projections) {
	return { get: (name) => (name === "sessionProjections" ? projections : undefined) };
}

console.log("⓪ 新宿主口径：agentPresets.presetForSession 是第一优先源");
const ctxWithPresets = (presetValue, extra) => ({
	get: (name) => {
		if (name === "agentPresets") {
			return { presetForSession: (s) => (s === session ? presetValue : extra?.other ?? undefined) };
		}
		if (name === "sessionProjections") return extra?.projections;
		return undefined;
	}
});
ok("① agentPresets 有值 ⇒ 压过 header 与投影", resolve(ctxWithPresets("minimal", { projections: { stateOf: () => "cordis" } }), session) === "minimal");
ok("① agentPresets 明确 null ⇒ 视为无预设，**不**退回 header", resolve(ctxWithPresets(null, { projections: { stateOf: () => "cordis" } }), session) === undefined,
	"得到 " + JSON.stringify(resolve(ctxWithPresets(null), session)));
ok("① agentPresets undefined（未就绪）⇒ 落到投影源", resolve(ctxWithPresets(undefined, { projections: { stateOf: () => "minimal" } }), session) === "minimal");
ok("① agentPresets 抛错 ⇒ 落到投影源", resolve({
	get: (name) => (name === "agentPresets"
		? { presetForSession: () => { throw new Error("boom"); } }
		: name === "sessionProjections" ? { stateOf: () => "minimal" } : undefined)
}, session) === "minimal");
ok("① presetForSession 收到的是会话对象", (() => {
	let got = null;
	resolve({ get: (name) => (name === "agentPresets" ? { presetForSession: (s) => { got = s; return "minimal"; } } : undefined) }, session);
	return got === session;
})());

console.log("① 投影优先（事故现场：header=cordis，投影=minimal）");
ok("解析为 minimal（不再被 header 带偏）", resolve(ctxWith({ stateOf: () => "minimal" }), session) === "minimal",
	"得到 " + JSON.stringify(resolve(ctxWith({ stateOf: () => "minimal" }), session)));

console.log("② 兼容与防御");
ok("无投影服务 ⇒ 退回 header", resolve(ctxWith(undefined), session) === "cordis");
ok("stateOf 抛错 ⇒ 退回 header", resolve(ctxWith({ stateOf: () => { throw new Error("not registered"); } }), session) === "cordis");
ok("投影未初始化（undefined）⇒ 退回 header", resolve(ctxWith({ stateOf: () => undefined }), session) === "cordis");
ok("投影明确 null ⇒ 视为无预设（**不**退回 header）", resolve(ctxWith({ stateOf: () => null }), session) === undefined,
	"得到 " + JSON.stringify(resolve(ctxWith({ stateOf: () => null }), session)));
ok("无会话 ⇒ undefined", resolve(ctxWith({ stateOf: () => "minimal" }), undefined) === undefined);
ok("投影查询传的是会话对象与投影名 agentPreset", (() => {
	let seen = null;
	resolve(ctxWith({ stateOf: (s, n) => { seen = [s, n]; return "minimal"; } }), session);
	return seen !== null && seen[0] === session && seen[1] === "agentPreset";
})());

console.log("③ 接线：三条路共用一个解析函数，代码里不再按 header 直接取预设");
const source = readFileSync(PLUGIN, "utf8");
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
const callSites = code.match(/resolveSessionPreset\(/g) || [];
ok("resolveSessionPreset 共 3 处（1 个定义 + 读/写 1 处 + 注入 helper 1 处）", callSites.length === 3, "实际 " + callSites.length + " 处");
ok("注入 helper 用 resolveSessionPreset（1 处）", (code.match(/preset: resolveSessionPreset\(ctx, session\)/g) || []).length === 1);
ok("代码里没有 `preset: session.header` 这类直取", !/preset:\s*session\.header/.test(code));
ok("代码里 header 取预设只剩解析函数内 1 处（兼容回退）",
	(code.match(/session\.header\?\.agentPreset/g) || []).length === 1,
	"实际 " + (code.match(/session\.header\?\.agentPreset/g) || []).length + " 处");

console.log("");
if (failed) {
	console.log("预设解析检查失败：" + failed + " 项。");
	process.exit(1);
}
console.log("预设解析检查通过（投影优先 + 三条路接线一致）。");
