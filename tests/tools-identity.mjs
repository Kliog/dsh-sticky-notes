/**
 * 离线自检：模型工具的作用域身份解析（历史缺陷回归测试）。
 *
 * 缺陷回顾：四个工具原先只写 execute(args)，没接 exec，于是 svc.* 收到的 sessionId
 * 恒为 undefined，local / private 静默落到 local/presets/_unknown-preset、
 * private/sessions/_unknown-session 占位目录——表现为「当前没有便利贴」，看不出错。
 *
 * 本测试不碰磁盘：svc 是记录调用的桩，只验证身份有没有被正确解析、透传，以及
 * 取不到身份时是否当场拒绝（而不是静默降级成占位目录）。
 *
 * 运行：node tests/tools-identity.mjs
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 合成 HOME：create 的预检会读作用域 config.yaml；不落真实 ~/.dsh（本测试仍不写便签）。
const SANDBOX = mkdtempSync(join(tmpdir(), "sn-tools-identity-"));
process.env.HOME = SANDBOX;
mkdirSync(join(SANDBOX, ".dsh", "sticky-notes", "global", "notes"), { recursive: true });
process.on("exit", () => { try { rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* 清理失败不影响断言 */ } });
const { defineStickyNotesTools } = await import("../lib/index.js");

let failed = 0;
function ok(name, cond, detail) {
	if (cond) {
		console.log("  ✓ " + name);
	} else {
		failed += 1;
		console.log("  ✗ " + name + (detail ? " —— " + detail : ""));
	}
}
function textOf(result) {
	return (result || []).map((block) => block.text || "").join("\n");
}
async function rejects(fn) {
	try {
		await fn();
		return null;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

/** 桩服务：只记录调用参数，不落盘。 */
function labelOf(a) {
	if (a.scope === "global") return "全局";
	if (a.scope === "local") return "局部 · " + a.preset;
	return "私有";
}
function makeSvc(options) {
	const opts = options || {};
	const calls = [];
	const presetFor = (sessionId) => (sessionId === "session-x" ? opts.preset || "cordis" : undefined);
	return {
		calls,
		ctx: {
			get(key) {
				if (key !== "agents") return undefined;
				return { currentInitiator: () => (opts.initiator ? { id: opts.initiator } : undefined) };
			}
		},
		presetFor,
		async listNotes(a) {
			calls.push(["listNotes", a]);
			return { scope: a.scope, label: a.scope === "global" ? "全局" : a.preset ? "局部 · " + a.preset : "私有", dir: "/tmp/" + a.scope, notes: opts.notes || [] };
		},
		async getConfig() {
			calls.push(["getConfig", {}]);
			return { ruleTags: opts.ruleTags || [] };
		},
		// 只实现模型入口：若工具误用用户入口（saveNote / createNote / deleteNote），
		// 这里会直接 TypeError，测试红——这是有意的「入口分离」回归闸。
		async createNoteForModel(a) {
			calls.push(["createNoteForModel", a]);
			return { id: "note-1", title: a.title, loadMode: a.loadMode || "title", bytes: 100, label: labelOf(a), dir: "/tmp/" + a.scope };
		},
		async saveNoteForModel(a) {
			calls.push(["saveNoteForModel", a]);
			return { id: a.id, priority: null, pinned: false, label: labelOf(a) };
		},
		async deleteNoteForModel(a) {
			calls.push(["deleteNoteForModel", a]);
			return { id: a.id, notice: opts.deleteNotice };
		},
		async replaceTagForModel(a) {
			calls.push(["replaceTagForModel", a]);
			return { from: a.from, to: a.to, changed: 0, byScope: { global: 0, local: 0, private: 0 }, bySession: {} };
		}
	};
}
function toolsOf(svc) {
	const map = new Map();
	for (const def of defineStickyNotesTools(svc)) map.set(def.name, def);
	return map;
}
const EXEC = { agent: { id: "session-x" } };

console.log("① 主源：exec.agent.id 透传");
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	const res = await tools.get("sticky_notes_list").execute({ scope: "local" }, EXEC);
	const call = svc.calls[0][1];
	ok("local 带上 sessionId", call.sessionId === "session-x", JSON.stringify(call));
	ok("local 解析出 preset", call.preset === "cordis", JSON.stringify(call));
	ok("输出里写明真实作用域", textOf(res).includes("局部 · cordis"), textOf(res));
}
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	await tools.get("sticky_notes_list").execute({ scope: "private" }, EXEC);
	const call = svc.calls[0][1];
	ok("private 带上 sessionId", call.sessionId === "session-x", JSON.stringify(call));
	ok("private 不要求 preset", call.preset === undefined, JSON.stringify(call));
}
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	// 模型写权限只到 private——create 的 local 分支改为 private，身份仍必须透传。
	await tools.get("sticky_notes_create").execute({ scope: "private", title: "t", body: "b", tags: "甲" }, EXEC);
	const names = svc.calls.map((c) => c[0]).join(",");
	const allIdentified = svc.calls.every((c) => c[1].sessionId === "session-x");
	ok("create 一次写入且带身份（" + names + "）", svc.calls.length === 1 && svc.calls[0][0] === "createNoteForModel" && allIdentified, JSON.stringify(svc.calls));
}
{
	// 写权限收窄到当前会话——global / local 在工具层就被拒，且零 svc 调用。
	const svc = makeSvc();
	const tools = toolsOf(svc);
	const g = await rejects(() => tools.get("sticky_notes_create").execute({ scope: "global", title: "t", body: "b", tags: "甲" }, EXEC));
	const l = await rejects(() => tools.get("sticky_notes_edit").execute({ scope: "local", id: "note-1", body: "x" }, EXEC));
	const d = await rejects(() => tools.get("sticky_notes_delete").execute({ scope: "global", id: "note-1" }, EXEC));
	ok("create / edit / delete 只写 private（global 与 local 一律拒）",
		[g, l, d].every((m) => m && m.includes("scope=private")), [g, l, d].join(" | "));
	ok("写权限收窄的拒绝发生在任何 svc 调用之前", svc.calls.length === 0, JSON.stringify(svc.calls));
}
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	const res = await tools.get("sticky_notes_edit").execute({ scope: "private", id: "note-1", body: "x" }, EXEC);
	ok("edit 走模型入口", svc.calls[0][0] === "saveNoteForModel", JSON.stringify(svc.calls));
	ok("edit 带身份", svc.calls[0][1].sessionId === "session-x");
	ok("edit 输出写明作用域", textOf(res).includes("私有"), textOf(res));
}
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	await tools.get("sticky_notes_delete").execute({ scope: "private", id: "note-1" }, EXEC);
	// 删除保护落地后，删除工具会多一次 getConfig（读规则标签表）⇒ 断言按**名字筛**，不按位置。
	// 强度不放宽：listNotes 与 deleteNote **两步都必须带身份**，且两步都必须发生。
	const deleteCalls = svc.calls.filter((c) => c[0] === "listNotes" || c[0] === "deleteNoteForModel");
	ok("delete 查 + 删两步都带身份", deleteCalls.length === 2 && deleteCalls.every((c) => c[1].sessionId === "session-x"), JSON.stringify(svc.calls));
	ok("delete 先查规则标签表再删（删除保护①）", svc.calls.some((c) => c[0] === "getConfig"), JSON.stringify(svc.calls.map((c) => c[0])));
}

console.log("② 兜底源：agents.currentInitiator()");
{
	const svc = makeSvc({ initiator: "session-x" });
	const tools = toolsOf(svc);
	await tools.get("sticky_notes_list").execute({ scope: "local" }, undefined);
	ok("exec 缺失时用 initiator", svc.calls[0][1].sessionId === "session-x", JSON.stringify(svc.calls));
}

console.log("③ 身份取不到：当场拒绝，绝不落到占位目录");
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	const local = await rejects(() => tools.get("sticky_notes_list").execute({ scope: "local" }, undefined));
	const priv = await rejects(() => tools.get("sticky_notes_create").execute({ scope: "private", title: "t", body: "b", tags: "甲" }, undefined));
	ok("local 拒绝并说明原因", !!local && local.includes("无法确定当前会话身份"), String(local));
	ok("private 拒绝并说明原因", !!priv && priv.includes("无法确定当前会话身份"), String(priv));
	ok("被拒时一次 svc 调用都没发生", svc.calls.length === 0, JSON.stringify(svc.calls));
}
{
	const svc = makeSvc({ preset: undefined, initiator: undefined });
	const tools = toolsOf(svc);
	// presetFor 桩对未知会话返回 undefined：旧实现会静默落到 _unknown-preset。
	const msg = await rejects(() => tools.get("sticky_notes_list").execute({ scope: "local" }, { agent: { id: "session-unknown" } }));
	ok("解析不出预设时拒绝（不再静默用 _unknown-preset）", !!msg && msg.includes("解析出预设"), String(msg));
}

console.log("④ global 与身份无关，任何情况下都放行");
{
	const svc = makeSvc();
	const tools = toolsOf(svc);
	const res = await tools.get("sticky_notes_list").execute({ scope: "global" }, undefined);
	ok("global 无身份也能列", textOf(res).includes("全局"), textOf(res));
	ok("global 不带 sessionId", svc.calls[0][1].sessionId === undefined, JSON.stringify(svc.calls));
}

console.log("⑨ 删除保护（工具侧硬拦规则标签 + 回报点名「消失的是什么」）");
{
	// ① 带规则标签：必须被拦，且**不能**落到 svc.deleteNote（零写入）
	const svcRule = makeSvc({ notes: [{ id: "note-rule", title: "规则贴", tags: ["规矩"], loadMode: "automatic" }], ruleTags: ["规矩"] });
	const msg = await rejects(() => toolsOf(svcRule).get("sticky_notes_delete").execute({ scope: "private", id: "note-rule" }, EXEC));
	ok("带规则标签的贴被拒", Boolean(msg) && msg.includes("规则标签"), msg || "(未拒绝)");
	ok("拒绝信息给出动作（让用户在界面上删 / 摘标签）", Boolean(msg) && msg.includes("界面上") && msg.includes("规则由用户"), msg || "");
	ok("被拒时**没有**调用 deleteNote（零写入）", !svcRule.calls.some((c) => c[0] === "deleteNoteForModel"), JSON.stringify(svcRule.calls));

	// ② 不带规则标签：放行，且回报带上「原本在场」的提示
	const svcPlain = makeSvc({ notes: [{ id: "note-plain", title: "普通贴", tags: [], loadMode: "automatic" }], ruleTags: ["规矩"], deleteNotice: "⚠️ 该贴原为「自动注入」：删除后其正文不再进入上下文。" });
	const res = await toolsOf(svcPlain).get("sticky_notes_delete").execute({ scope: "private", id: "note-plain" }, EXEC);
	const text = textOf(res);
	ok("不带规则标签的贴放行", svcPlain.calls.some((c) => c[0] === "deleteNoteForModel"), JSON.stringify(svcPlain.calls));
	ok("回报点名消失的是什么", text.includes("不再进入上下文"), text);

	// ③ 配置里关掉 ruleTags ⇒ 也只关「在场约束」；系统标签「规矩」的规则贴仍不交给模型。
	//    （规则贴边界不随配置开关漂移——配置不能当绕过口。）
	const svcOff = makeSvc({ notes: [{ id: "note-rule", title: "规则贴", tags: ["规矩"], loadMode: "automatic" }], ruleTags: [] });
	const offMsg = await rejects(() => toolsOf(svcOff).get("sticky_notes_delete").execute({ scope: "private", id: "note-rule" }, EXEC));
	ok("关掉 ruleTags 后系统标签规则贴仍被拒", Boolean(offMsg) && offMsg.includes("规则标签"), offMsg || "(未拒绝)");
	ok("仍然零写入", !svcOff.calls.some((c) => c[0] === "deleteNoteForModel"), JSON.stringify(svcOff.calls));
}

console.log(failed === 0 ? "身份自检通过。" : "身份自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
