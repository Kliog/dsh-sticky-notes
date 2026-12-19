/**
 * Host-side proof for the narrow title-section split.
 * - Compares candidate buildInjection output with untouched next 0.1.23 on the same fixture.
 * - Proves the title-only section keeps its stable locator and is single-line.
 * - Offline: temp HOME, no service/profile/model.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const NEXT = process.env.STICKY_NOTES_BASELINE
  ? resolve(process.env.STICKY_NOTES_BASELINE)
  : fileURLToPath(new URL("./fixtures/0.1.23/lib/index.js", import.meta.url));
const CANDIDATE = fileURLToPath(new URL("../lib/index.js", import.meta.url));
const HOME = mkdtempSync(join(tmpdir(), "sn-runtime-split-"));
process.env.HOME = HOME;
const root = join(HOME, ".dsh", "sticky-notes");
mkdirSync(join(root, "global", "notes"), { recursive: true });
mkdirSync(join(root, "local", "presets", "p", "notes"), { recursive: true });
const note = (mode, tags, title, body) => `---\nloadMode: ${mode}${tags ? `\ntags: ${tags}` : ""}\n---\n\n# ${title}\n\n${body}\n`;
writeFileSync(join(root, "global", "notes", "title-a.md"), note("title", "发布, 周报", "标题甲", "BODY-TITLE-A"));
writeFileSync(join(root, "global", "notes", "fixed-a.md"), note("fixed", "", "固定甲", "BODY-FIXED-A"));
writeFileSync(join(root, "local", "presets", "p", "notes", "auto-a.md"), note("automatic", "", "自动甲", "BODY-AUTO-A"));
writeFileSync(join(root, "local", "presets", "p", "notes", "title-b.md"), note("title", "", "标题乙", "BODY-TITLE-B"));

const next = await import(pathToFileURL(NEXT).href);
const candidate = await import(pathToFileURL(CANDIDATE).href);
const identity = { sessionId: "session-proof", preset: "p" };
const a = next.buildInjection(identity);
const b = candidate.buildInjection(identity);

let failed = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log("  ✓ " + name);
  else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
};

ok("fixed/automatic/title channels byte-identical to untouched next", JSON.stringify(a) === JSON.stringify(b));
ok("fixed still contains fixed body", b.fixed.includes("BODY-FIXED-A"));
ok("automatic still contains automatic body", b.automatic.includes("BODY-AUTO-A"));
ok("title still contains title locators", b.title.includes("(scope=global, id=title-a)") && b.title.includes("(scope=local, id=title-b)"));
ok("title still has no title body", !b.title.includes("BODY-TITLE-A") && !b.title.includes("BODY-TITLE-B"));
ok("normal title markdown untouched", a.title === b.title);
writeFileSync(join(root, "global", "notes", "weird.md"), note("title", "标签\u0085x", "标题\u0085伪装", "BODY-WEIRD"));
const c = candidate.buildInjection(identity);
ok("title section lines are single-line for NEL title/tag", c.title.split("\n").every((line) => !/[\u000B\u000C\u0085\u2028\u2029\r]/.test(line)), JSON.stringify(c.title));
ok("weird title still has stable locator", c.title.includes("(scope=global, id=weird)"));

rmSync(HOME, { recursive: true, force: true });
console.log(failed ? "RUNTIME SPLIT FAIL: " + failed : "RUNTIME SPLIT PASS");
process.exit(failed ? 1 : 0);
