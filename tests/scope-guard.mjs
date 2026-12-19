/**
 * 离线自检：作用域身份守卫（模型工具路径身份解析的对称面）。
 *
 * 缺陷回顾：身份解析修的是「模型工具路径」——工具没接 exec，local / private 静默落到
 * _unknown-preset / _unknown-session。对称面在「界面（Remote）通道」：客户端 8 处调用
 * 只透传 sessionId、从不传 preset，也没有任何守卫；一旦 sessionId 缺失，
 * createNote 会照样 mkdirSync 并写进 _unknown-session，而私有作用域的 label 恒为「私有」，
 * 占位目录与真实会话目录在界面上长得一模一样。
 *
 * 本测试用桩 ctx 构造真实 StickyNotesService（不落盘：全部命中守卫或被读路径拒绝），
 * 并检查测试前后磁盘上没有出现 _unknown-* 目录。
 *
 * 运行：node tests/scope-guard.mjs
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { StickyNotesService, assertRealTarget, scopeTarget, UNKNOWN_PRESET, UNKNOWN_SESSION } from "../lib/index.js";

const ROOT = join(homedir(), ".dsh", "sticky-notes");
let failed = 0;
function ok(name, cond, detail) {
	if (cond) {
		console.log("  ✓ " + name);
	} else {
		failed += 1;
		console.log("  ✗ " + name + (detail ? " —— " + detail : ""));
	}
}
async function rejects(fn) {
	try {
		await fn();
		return null;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}
/** 磁盘上是否还有占位目录（守卫生效时必须是 0）。 */
function placeholderDirs() {
	const hits = [];
	for (const [dir, name] of [[join(ROOT, "local", "presets"), UNKNOWN_PRESET], [join(ROOT, "private", "sessions"), UNKNOWN_SESSION]]) {
		if (existsSync(join(dir, name))) hits.push(join(dir, name));
		if (existsSync(dir)) for (const entry of readdirSync(dir)) if (entry === name) hits.push(join(dir, entry));
	}
	return hits;
}
const disposer = () => {};
/** 桩 ctx：只够构造服务，不接任何真实服务（sessions 取不到 = preset 解析不出来）。 */
function makeCtx(sessions) {
	return {
		get: (key) => (key === "sessions" ? sessions : undefined),
		provide: () => disposer,
		on: () => disposer,
		effect: () => disposer,
		set: () => {},
		reflect: { provide: () => disposer, get: () => undefined, set: () => {} },
		scope: { get: () => undefined, reflect: { provide: () => disposer } }
	};
}

const before = placeholderDirs();

console.log("① 纯函数：占位目标必须被判为非法");
{
	ok("local + 无 preset 命中", (() => { try { assertRealTarget("local", scopeTarget("local", "session-x", undefined)); return false; } catch { return true; } })());
	ok("private + 无 sessionId 命中", (() => { try { assertRealTarget("private", scopeTarget("private", undefined, undefined)); return false; } catch { return true; } })());
	ok("真实 local 通过", (() => { assertRealTarget("local", scopeTarget("local", "session-x", "cordis")); return true; })());
	ok("真实 private 通过", (() => { assertRealTarget("private", scopeTarget("private", "session-x", "cordis")); return true; })());
	ok("global 永远放行", (() => { assertRealTarget("global", scopeTarget("global", undefined, undefined)); return true; })());
}

console.log("② 服务层：界面通道缺身份 → 当场拒绝（读路径）");
{
	const svc = new StickyNotesService(makeCtx(undefined));
	const priv = await rejects(() => svc.listNotes({ scope: "private" }));
	const loc = await rejects(() => svc.listNotes({ scope: "local" }));
	const glob = await svc.listNotes({ scope: "global" });
	ok("list(private) 无 sessionId 被拒", !!priv && priv.includes("无法确定当前会话 id"), String(priv));
	ok("list(local) 无 preset 被拒", !!loc && loc.includes("无法确定当前预设"), String(loc));
	ok("list(global) 照常可用", Array.isArray(glob.notes), JSON.stringify(glob && glob.label));
}

console.log("③ 服务层：写入路径也必须先被拦下（mkdirSync 之前）");
{
	const svc = new StickyNotesService(makeCtx(undefined));
	const created = await rejects(() => svc.createNote({ scope: "private", title: "守卫测试" }));
	const saved = await rejects(() => svc.saveNote({ scope: "private", id: "note-1", body: "x" }));
	const removed = await rejects(() => svc.deleteNote({ scope: "private", id: "note-1" }));
	ok("create(private) 被拒", !!created && created.includes("无法确定当前会话 id"), String(created));
	ok("save(private) 被拒", !!saved && saved.includes("无法确定当前会话 id"), String(saved));
	ok("delete(private) 被拒", !!removed && removed.includes("无法确定当前会话 id"), String(removed));
}

console.log("④ 有身份时一切照常（不许误伤正常调用）");
{
	const sessions = { get: (id) => (id === "session-x" ? { header: { agentPreset: "cordis" } } : undefined) };
	const svc = new StickyNotesService(makeCtx(sessions));
	const loc = await svc.listNotes({ scope: "local", sessionId: "session-x" });
	const priv = await svc.listNotes({ scope: "private", sessionId: "session-x" });
	ok("local 解析出真实预设", loc.label === "局部 · cordis", loc.label);
	ok("private 落到真实会话目录", priv.dir.endsWith(join("private", "sessions", "session-x", "notes")), priv.dir);
}

console.log("⑤ 磁盘终态：全程不得生成占位目录");
{
	const after = placeholderDirs();
	ok("无 _unknown-preset / _unknown-session（修复前 " + before.length + " 个 → 现在 " + after.length + " 个）", after.length === 0, after.join(", "));
}

console.log(failed === 0 ? "作用域守卫自检通过。" : "作用域守卫自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
