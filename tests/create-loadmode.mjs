/**
 * 离线自检：sticky_notes_create 的 loadMode 参数。
 *
 * 规则：不传 = 标题注入（title）；显式传入时必须是合法模式名且在该作用域白名单内，
 * 否则当场拒绝（绝不静默回落——回落是 saveNote 对已有文件的兜底，不该被 create 借道）。
 *
 * 桩服务记录调用参数，不落盘。运行：node tests/create-loadmode.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 合成 HOME：create 的预检会读作用域 config.yaml；不落真实 ~/.dsh。
const SANDBOX = mkdtempSync(join(tmpdir(), "sn-create-loadmode-"));
process.env.HOME = SANDBOX;
mkdirSync(join(SANDBOX, ".dsh", "sticky-notes", "global", "notes"), { recursive: true });
// 模型写权限只到 private——本套件的写用例全部落在会话作用域，
// 想验证「越界模式被拒」时用 private 的白名单（全局的 automatic 分支已无意义）。
mkdirSync(join(SANDBOX, ".dsh", "sticky-notes", "private"), { recursive: true });
process.on("exit", () => { try { rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* 清理失败不影响断言 */ } });
const { defineStickyNotesTools } = await import("../lib/index.js");

let failed = 0;
function ok(name, cond, detail) {
	if (cond) console.log("  ✓ " + name);
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}
async function rejects(fn) {
	try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}
const EXEC = { agent: { id: "session-x" } };

function makeSvc(options) {
	const opts = options || {};
	const calls = [];
	return {
		calls,
		ctx: { get: () => undefined },
		presetFor: (id) => (id === "session-x" ? "cordis" : undefined),
		async listNotes() { return { notes: [] }; },
		// 只实现模型入口：工具若退回 createNote + saveNote + precheckWrite，
		// 这里会 TypeError —— 「一次写入」是有意的回归闸。
		async createNoteForModel(a) {
			calls.push(["createNoteForModel", a]);
			return { id: "note-1", title: a.title, loadMode: a.loadMode || "title", bytes: 100, label: opts.label || "全局", dir: "/tmp" };
		}
	};
}
function createToolOf(svc) {
	return defineStickyNotesTools(svc).find((d) => d.name === "sticky_notes_create");
}

console.log("① schema：loadMode 可选且说明含缺省语义");
{
	const def = createToolOf(makeSvc());
	const props = def.parameters.properties;
	ok("loadMode 在参数表里", !!props.loadMode);
	ok("loadMode 非必填", !(def.parameters.required || []).includes("loadMode"));
	ok("描述写明「不传 = 标题注入」", props.loadMode.description.includes("不传 = 标题注入"));
	// 新建即有标签——tags 必填（wrapper 先拒缺参，宿主门槛仍兜底空串）。
	ok("tags 必填（新建即有标签）", (def.parameters.required || []).includes("tags"));
}

console.log("② 不传 loadMode → 落到 title（标题注入）");
{
	const svc = makeSvc();
	const res = await createToolOf(svc).execute({ scope: "private", title: "t", body: "b", tags: "甲" }, EXEC);
	const save = svc.calls[0][1];
	ok("createNoteForModel 收到 loadMode=title", save.loadMode === "title", JSON.stringify(save));
	ok("输出标注「标题注入」", res[0].text.includes("标题注入"), res[0].text);
}

console.log("③ fixed 被拒（用户维护的加载方式）；其它合法值原样透传");
{
	// 让 fixed 先过作用域白名单，才能证明拒绝来自「fixed 是用户维护的加载方式」这条授权，
	// 而不是白名单顺带挡下（两者文案不同，混在一起就测不出真实闸门）。
	writeFileSync(join(SANDBOX, ".dsh", "sticky-notes", "private", "config.yaml"), "allowedLoadModes:\n  - fixed\n  - automatic\n  - title\n  - manual\n  - disabled\n");
	const svc = makeSvc();
	const msg = await rejects(() => createToolOf(svc).execute({ scope: "private", title: "t", body: "b", tags: "甲", loadMode: "fixed" }, EXEC));
	ok("fixed 被拒，文案说明是用户维护", !!msg && msg.includes("固定") && msg.includes("不能创建"), String(msg));
	ok("fixed 拒绝发生在任何 svc 调用之前（零写入）", svc.calls.length === 0, JSON.stringify(svc.calls));

	const svc2 = makeSvc({ label: "私有" });
	const res2 = await createToolOf(svc2).execute({ scope: "private", title: "t", body: "b", tags: "甲", loadMode: "automatic" }, EXEC);
	ok("私有 automatic 透传", svc2.calls[0][1].loadMode === "automatic");
	ok("输出标注「自动注入」", res2[0].text.includes("自动注入"), res2[0].text);
}

console.log("③.5 一次写入：不经过 precheckWrite / createNote / saveNote");
{
	const svc = makeSvc();
	await createToolOf(svc).execute({ scope: "private", title: "t", body: "b", tags: "甲" }, EXEC);
	ok("只调用一次 createNoteForModel", svc.calls.length === 1 && svc.calls[0][0] === "createNoteForModel", JSON.stringify(svc.calls.map((c) => c[0])));
}

console.log("④ 越界 / 未知值 → 当场拒绝，且拒绝必须发生在落盘之前");
{
	writeFileSync(join(SANDBOX, ".dsh", "sticky-notes", "private", "config.yaml"), "allowedLoadModes:\n  - title\n  - manual\n  - disabled\n");
	const svc = makeSvc(); // 私有白名单此时不含 automatic
	const msg = await rejects(() => createToolOf(svc).execute({ scope: "private", title: "t", body: "b", tags: "甲", loadMode: "automatic" }, EXEC));
	ok("白名单外的 automatic 被拒", !!msg && msg.includes("不允许使用加载方式"), String(msg));
	ok("拒绝路径零 svc 调用", svc.calls.length === 0, JSON.stringify(svc.calls.map((c) => c[0])));
	const svc2 = makeSvc();
	const msg2 = await rejects(() => createToolOf(svc2).execute({ scope: "private", title: "t", body: "b", tags: "甲", loadMode: "nonsense" }, EXEC));
	// 宿主端 saveNote 的校验顺序：先查 LOAD_MODES（未知值），再查作用域白名单（越界值）；
	// 桩里两者都归到同一条拒绝消息，文本不同但行为一致：当场拒绝、绝不静默回落。
	ok("未知模式被拒", !!msg2 && msg2.includes("加载方式"), String(msg2));
	ok("未知模式同样零落盘", svc2.calls.length === 0, JSON.stringify(svc2.calls.map((c) => c[0])));
}

console.log("⑤ 身份守卫照常生效（缺身份拒绝，参数再多也不放行）");
{
	// local 的写入口在工具层先被「只写 private」拒掉（更早、更具体）。
	const svc = makeSvc({ allowed: ["automatic", "title", "manual", "disabled"] });
	const msg = await rejects(() => createToolOf(svc).execute({ scope: "local", title: "t", body: "b", tags: "甲" }, undefined));
	ok("local 写被拒（写权限只到当前会话）", !!msg && msg.includes("scope=private"), String(msg));
	ok("被拒时未发生任何 svc 调用", svc.calls.length === 0);
	const svc2 = makeSvc({ allowed: ["automatic", "title", "manual", "disabled"] });
	const msg2 = await rejects(() => createToolOf(svc2).execute({ scope: "private", title: "t", body: "b", tags: "甲" }, undefined));
	ok("private 缺身份仍被身份守卫拦下", !!msg2 && msg2.includes("无法确定当前会话身份"), String(msg2));
	ok("身份拒绝同样零 svc 调用", svc2.calls.length === 0);
}

console.log(failed === 0 ? "create-loadmode 自检通过。" : "create-loadmode 自检失败：" + failed + " 项。");
process.exit(failed === 0 ? 0 : 1);
