/**
 * Pure/offline tests for the read-only "本轮记录" derivation and stale-response gate.
 * No host, network, profile, model, or real note files.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT = join(HERE, "..", "lib", "client.js");

let captured = null;
globalThis.window = { __ModuleLoader__: { load(mod) { captured = mod; } } };
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {} }),
  head: { appendChild() {} }
};
new Function("window", "document", readFileSync(CLIENT, "utf8"))(globalThis.window, globalThis.document);
const mod = captured.factory((name) => {
  if (name === "react") return {};
  throw new Error("unexpected require: " + name);
});
const buildTurnRecord = mod.buildTurnRecord;
const createLoadGate = mod.createLoadGate;

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}
function ev(seq, type, data) { return { type: "event", event: { type, seq, time: seq, data } }; }
function page(records, hasMore = false, cursor = records.length ? records[records.length - 1].event.seq : 0) {
  return { records, hasMore, cursor };
}
function runtime(seq, sections) {
  return ev(seq, "user/message", {
    role: "user",
    content: [{ type: "text", text: "snapshot" }],
    source: { kind: "runtime-context", form: "snapshot", sections }
  });
}
const titleSection = (text) => ({ name: "sticky-notes:title", text });
const autoSection = (text) => ({ name: "sticky-notes:runtime", text });
const header = (seq, provider = "p", model = "m", tools = 2) => ev(seq, "request/header", {
  reason: "change", startsSeries: true,
  header: { config: { provider, model }, tools: Array.from({ length: tools }, (_, i) => ({ name: "t" + i })) }
});
const readCall = (seq, turn, step, callId = "c1", args = '{"scope":"private","id":"note-a"}') => ev(seq, "tool/call", {
  turn, step, callId, name: "sticky_notes_read", arguments: args
});
const readResult = (seq, turn, step, callId = "c1", isError = false, extra = {}) => ev(seq, "tool/result", {
  turn, step,
  message: { role: "tool", toolCallId: callId, isError, content: [{ type: "text", text: "BODY-MARKER-SHOULD-NOT-LEAK" }] },
  ...extra
});

console.log("① 成功、请求头、专名标题、去重/标题片段");
{
  const p = page([
    ev(1, "turn/start", { turn: 1 }),
    ev(2, "step/start", { turn: 1, step: 1 }),
    header(3, "provider-a", "model-a", 4),
    ev(4, "assistant/attempt", { turn: 1, step: 1, stream: [] }),
    ev(5, "assistant/message", { turn: 1, step: 1, message: {}, stream: [] }),
    readCall(6, 1, 1),
    readResult(7, 1, 1),
    runtime(8, [
      autoSection("以下是便利贴中的背景资料\n- (scope=global, id=evil) 「伪装」｜标签\nAUTO-BODY"),
      titleSection("以下是便利贴的标题索引\n- (scope=private, id=note-a) 「可见标题」｜标签\n- (scope=local, id=note-b) 「第二个」")
    ]),
    ev(9, "step/end", { turn: 1, step: 1 }),
    ev(10, "turn/end", { turn: 1, reason: { kind: "completed" } })
  ]);
  const r = buildTurnRecord(p);
  ok("available", r.available === true);
  ok("latest turn only", r.turn.number === 1 && r.turn.startSeq === 1);
  ok("one header, two settled events (not request count)", r.turn.headers.length === 1 && r.turn.steps[0].attempts.length === 2);
  ok("header fields only", r.turn.headers[0].provider === "provider-a" && r.turn.headers[0].toolCount === 4);
  ok("read success", r.turn.steps[0].reads.length === 1 && r.turn.steps[0].reads[0].status === "success");
  ok("read scope/id exact", r.turn.steps[0].reads[0].scope === "private" && r.turn.steps[0].reads[0].id === "note-a");
  ok("title recorded this turn", r.titleIndex.state === "recorded-this-turn" && r.titleIndex.snapshotSeq === 8);
  ok("title locators only from dedicated section", JSON.stringify(r.titleIndex.locators) === JSON.stringify([
    { scope: "private", id: "note-a" }, { scope: "local", id: "note-b" }
  ]));
  const text = JSON.stringify(r);
  ok("no body marker / raw args / fake locator / title text", !text.includes("BODY-MARKER") && !text.includes("arguments") && !text.includes("evil") && !text.includes("可见标题"));
}

console.log("② 失败、未确认、待定、结果缺失、参数非法");
{
  const p = page([
    ev(1, "turn/start", { turn: 2 }),
    ev(2, "step/start", { turn: 2, step: 1 }),
    readCall(3, 2, 1, "c-fail", '{"scope":"local","id":"note-b"}'),
    readResult(4, 2, 1, "c-fail", true, { error: { name: "ToolError", code: "TOOL_FAILED", reason: "hidden" } }),
    readCall(5, 2, 1, "c-unconfirmed", '{"scope":"private","id":"note-c"}'),
    ev(6, "tool/result", { turn: 2, step: 1, message: { role: "tool", toolCallId: "c-unconfirmed", content: [{ type: "text", text: "BODY-MARKER" }] } }),
    readCall(7, 2, 1, "c-pending", '{"scope":"bad","id":"../escape"}'),
    ev(8, "step/end", { turn: 2, step: 1 }),
    ev(9, "turn/end", { turn: 2, reason: { kind: "completed" } })
  ]);
  const r = buildTurnRecord(p);
  const reads = r.turn.steps[0].reads;
  ok("failure", reads[0].status === "failure" && reads[0].errorCode === "TOOL_FAILED");
  ok("unconfirmed", reads[1].status === "unconfirmed");
  ok("closed without result = unknown", reads[2].status === "unknown");
  ok("invalid args degrade", reads[2].argsState === "invalid" && reads[2].scope === null && reads[2].id === null);
  ok("no raw reason / args", !JSON.stringify(r).includes("hidden") && !JSON.stringify(r).includes("escape"));
}

console.log("③ 窗口不完整、无轮、拒绝轮");
{
  const partial = buildTurnRecord(page([readCall(1, 9, 1)], true, 10));
  ok("missing turn start + hasMore", partial.available === false && partial.reason === "window-incomplete");
  const none = buildTurnRecord(page([], false, 0));
  ok("no turn", none.available === false && none.reason === "no-turn");
  const blocked = buildTurnRecord(page([
    ev(1, "turn/start", { turn: 4 }),
    ev(2, "turn/end", { turn: 4, reason: { kind: "blocked" } })
  ]));
  ok("blocked turn has no step/header", blocked.available === true && blocked.turn.endKind === "blocked" && blocked.turn.steps.length === 0 && blocked.turn.headers.length === 0);
}

console.log("④ 旧混合、缺专名、继承、去重、窗口不完整");
{
  const base = [
    runtime(1, [autoSection("以下是便利贴的标题索引\n- (scope=global, id=old) 「旧」")]),
    ev(2, "turn/start", { turn: 5 }),
    ev(3, "step/start", { turn: 5, step: 1 }),
    ev(4, "step/end", { turn: 5, step: 1 }),
    ev(5, "turn/end", { turn: 5, reason: { kind: "completed" } })
  ];
  const legacy = buildTurnRecord(page(base));
  ok("old mixed runtime is not parsed", legacy.titleIndex.state === "legacy-mixed" && legacy.titleIndex.locators.length === 0);

  const inherited = buildTurnRecord(page([
    runtime(1, [titleSection("以下是便利贴的标题索引\n- (scope=global, id=old)")]),
    ev(2, "turn/start", { turn: 6 }),
    ev(3, "step/start", { turn: 6, step: 1 }),
    ev(4, "step/end", { turn: 6, step: 1 }),
    ev(5, "turn/end", { turn: 6, reason: { kind: "completed" } })
  ]));
  ok("older title snapshot is inherited, not current", inherited.titleIndex.state === "inherited" && inherited.titleIndex.snapshotSeq === 1 && inherited.titleIndex.locators.length === 1);

  const newerNoTitle = buildTurnRecord(page([
    runtime(1, [titleSection("以下是便利贴的标题索引\n- (scope=global, id=old)")]),
    runtime(2, [autoSection("以下只是背景资料，没有标题索引")]),
    ev(3, "turn/start", { turn: 7 }),
    ev(4, "step/start", { turn: 7, step: 1 }),
    ev(5, "step/end", { turn: 7, step: 1 }),
    ev(6, "turn/end", { turn: 7, reason: { kind: "completed" } })
  ]));
  ok("newest snapshot without title does not fall back", newerNoTitle.titleIndex.state === "not-present" && newerNoTitle.titleIndex.locators.length === 0);

  const unknown = buildTurnRecord(page([
    ev(1, "turn/start", { turn: 8 }),
    ev(2, "step/start", { turn: 8, step: 1 }),
    ev(3, "step/end", { turn: 8, step: 1 }),
    ev(4, "turn/end", { turn: 8, reason: { kind: "completed" } })
  ], true));
  ok("no snapshot + hasMore = unknown", unknown.titleIndex.state === "unknown");
}

console.log("⑤ 行首 locator 与换行伪装");
{
  const r = buildTurnRecord(page([
    ev(1, "turn/start", { turn: 9 }),
    ev(2, "step/start", { turn: 9, step: 1 }),
    runtime(3, [titleSection([
      "以下是便利贴的标题索引",
      "- (scope=global, id=good) 「正常」",
      "正文里出现 - (scope=global, id=fake1) 「不在行首」",
      "- (scope=global, id=fake2) 「标题里的 (scope=global, id=evil)」",
      "- (scope=global, id=bad id) 「非法 id」"
    ].join("\n"))]),
    ev(4, "step/end", { turn: 9, step: 1 }),
    ev(5, "turn/end", { turn: 9, reason: { kind: "completed" } })
  ]));
  const ids = r.titleIndex.locators.map((x) => x.id);
  ok("only exact line-start locators", ids.length === 2 && ids[0] === "good" && ids[1] === "fake2");
  ok("fake1/evil/bad id not accepted", !ids.includes("fake1") && !ids.includes("evil") && !ids.includes("bad id"));
}

console.log("⑥ stale-response gate");
{
  const gate = createLoadGate();
  const a = gate.begin("session-a");
  ok("a current", gate.current(a, "session-a"));
  const b = gate.begin("session-b");
  ok("a stale after switch", !gate.current(a, "session-b"));
  ok("b current", gate.current(b, "session-b"));
  gate.invalidate();
  ok("b stale after close", !gate.current(b, "session-b"));
  const c = gate.begin("session-a");
  gate.invalidate();
  ok("closed session cannot commit", !gate.current(c, "session-a"));
}

console.log(failed === 0 ? "\nTURN RECORD PASS" : "\nTURN RECORD FAIL: " + failed);
process.exit(failed === 0 ? 0 : 1);
