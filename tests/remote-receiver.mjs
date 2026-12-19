/**
 * Remote receiver regression: the typert gateway may invoke a Remote method with
 * a proxy receiver. Private `#` methods brand-check `this` and fail there; the
 * user-facing save/delete path must remain callable through a proxy.
 * Temp HOME, no profile/network/model.
 */
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "sn-remote-receiver-"));
process.env.HOME = home;
mkdirSync(join(home, ".dsh", "sticky-notes", "global", "notes"), { recursive: true });
const mod = await import("../lib/index.js?remote-receiver=" + Date.now());
const d = () => {};
const svc = new mod.StickyNotesService({
  get: () => undefined, provide: () => d, on: () => d, effect: () => d, set: () => {},
  reflect: { provide: () => d, get: () => undefined, set: () => {} },
  scope: { get: () => undefined, reflect: { provide: () => d } }
});
const proxy = new Proxy(svc, {});
let failed = 0;
const ok = (name, cond, detail = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${cond ? "" : " —— " + detail}`); if (!cond) failed++; };
try {
  // 新建即有标签——createNote 必须带 ≥1 个已登记标签；saveNote 省略 tags 时保留原值。
  await proxy.registerTag({ name: "proxy-tag" });
  const created = await proxy.createNote({ scope: "global", title: "proxy note", tags: "proxy-tag" });
  ok("createNote through proxy", Boolean(created?.id));
  ok("createNote carries tags", Array.isArray(created?.tags) && created.tags.includes("proxy-tag"), JSON.stringify(created?.tags));
  const saved = await proxy.saveNote({ scope: "global", id: created.id, title: "proxy note", body: "BODY-PROXY" });
  ok("saveNote through proxy", saved.id === created.id);
  ok("omitted tags keep existing (≥1 gate satisfied)", Array.isArray(saved?.tags) && saved.tags.includes("proxy-tag"), JSON.stringify(saved?.tags));
  ok("saved body on disk", readFileSync(join(home, ".dsh", "sticky-notes", "global", "notes", created.id + ".md"), "utf8").includes("BODY-PROXY"));
  ok("tags persisted on disk", readFileSync(join(home, ".dsh", "sticky-notes", "global", "notes", created.id + ".md"), "utf8").includes("tags: proxy-tag"));
  const removed = await proxy.deleteNote({ scope: "global", id: created.id });
  ok("deleteNote through proxy", removed.id === created.id);
} catch (error) {
  ok("proxy path does not brand-fail", false, String(error?.message || error));
}
rmSync(home, { recursive: true, force: true });
console.log(failed ? "REMOTE RECEIVER FAIL: " + failed : "REMOTE RECEIVER PASS");
process.exit(failed ? 1 : 0);
