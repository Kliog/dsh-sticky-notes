/**
 * 环境依赖型检查：**真实浏览器 boot 契约**（服务端可见的那一半）。
 *
 * 为什么需要它：客户端插件失败只会在**浏览器 boot 时**暴露
 * （console: `web boot: 1 entry did not activate` / 页面横幅 `@包名: failed`），
 * 而「服务端 8 套件全绿 + 清单合规」**一个都发现不了**。这里把服务端能看见的部分钉住：
 *   ① `__DSH_BOOT__` 里有本包的 entry（页面确实被要求加载它）；
 *   ② 该 entry 的模块包 URL（`plugins/??…/client.js&rev=…`）可取、200、且确实是我们的 bundle；
 *   ③ bundle 里带 `window.__ModuleLoader__.load` 与我们的包名（格式与官方模板一致）。
 * 看不到的部分（必须由人或浏览器补）：
 *   · 你那个**已打开的页面**是否加载了新模块 —— 页面本地状态，刷新（必要时硬刷新）才更新；
 *   · 浏览器 console 里是否报 `did not activate`；
 *   · 界面是否真的画出便利贴标签页。
 * 这三条用界面里的「📊 → 客户端/磁盘/宿主 三值」与 console 自查（0.1.20 起有）。
 *
 * 运行：node tests/browser-boot.mjs
 * 跳过：服务不在 / 拿不到 token ⇒ 显式打印「跳过」并 exit 0（环境依赖型测试的规矩）。
 */
import { execFileSync } from "node:child_process";

const BASE = process.env.DSH_WEB_URL || "http://127.0.0.1:3099";
const PKG = "@vagrant/dsh-sticky-notes";
let failed = 0;
function ok(name, cond, detail) {
	if (cond) console.log("  ✓ " + name);
	else { failed += 1; console.log("  ✗ " + name + (detail ? " —— " + detail : "")); }
}
function skip(reason) {
	console.log("跳过：本套件需要运行中的 dsh web 与有效 token（" + reason + "）。");
	process.exit(0);
}

function readToken() {
	if (process.env.DSH_WEB_TOKEN) return process.env.DSH_WEB_TOKEN;
	try {
		const out = execFileSync("journalctl", ["-u", "dsh-web", "--since", "-30 min"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
		const m = /token=([A-Za-z0-9_-]+)/.exec(out);
		return m ? m[1] : null;
	} catch (error) {
		return null;
	}
}

const token = readToken();
if (!token) skip("journalctl 里没有近期 token，也没有 DSH_WEB_TOKEN");

// 服务端要求：?token=… 先 303 下 cookie，再带 cookie 取根路径。
async function fetchWithToken(path) {
	const first = await fetch(BASE + "/?token=" + token, { redirect: "manual" });
	if (first.status === 200) return { status: 200, body: await first.text(), cookie: "" };
	if (first.status !== 302 && first.status !== 303) return { status: first.status, body: "", cookie: "" };
	const raw = first.headers.getSetCookie ? first.headers.getSetCookie() : [first.headers.get("set-cookie")];
	const cookie = raw.filter(Boolean).map((c) => String(c).split(";")[0]).join("; ");
	const page = await fetch(BASE + path, { headers: cookie ? { cookie } : {} });
	return { status: page.status, body: await page.text(), cookie };
}

let page;
try {
	page = await fetchWithToken("/");
} catch (error) {
	skip("取页面失败：" + String((error && error.message) || error));
}
if (page.status === 401) skip("token 已失效（401）");
if (page.status !== 200) skip("页面返回 " + page.status);

console.log("① 页面 boot 载荷里有本包 entry");
const entryRe = new RegExp('\\{"id":"' + PKG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '","url":"([^"]+)","rev":"([0-9a-f]+)"');
const entry = entryRe.exec(page.body);
ok("__DSH_BOOT__ 含本包 entry", Boolean(entry), entry ? "" : "载荷里没有 " + PKG + " 的 entry —— 客户端半边没被要求加载");
ok("载荷里确实带 __DSH_BOOT__", page.body.includes("__DSH_BOOT__"));

if (entry) {
	console.log("② 该 entry 的模块包可取、且确实是我们的 bundle");
	const url = new URL(entry[1].replace(/&amp;/g, "&"), BASE + "/").toString();
	let moduleResponse = null;
	try {
		moduleResponse = await fetch(url, { headers: page.cookie ? { cookie: page.cookie } : {} });
	} catch (error) {
		moduleResponse = null;
	}
	ok("模块包 HTTP 200", Boolean(moduleResponse) && moduleResponse.status === 200, moduleResponse ? "status=" + moduleResponse.status : "取模块包失败");
	const bundle = moduleResponse && moduleResponse.status === 200 ? await moduleResponse.text() : "";
	ok("bundle 是 __ModuleLoader__ 形态", bundle.includes("window.__ModuleLoader__.load"), bundle ? bundle.slice(0, 80) : "(空)");
	ok("bundle 里带本包 id", bundle.includes(PKG));
	ok("bundle 里带远端抢跑修复（ctx.inject 声明 remote 依赖）", bundle.includes("remote.stickyNotes"), "bundle 里没找到 remote.stickyNotes —— 可能还是旧写法");
	// codec 形态（已定位的真实失败点）：strict codec 必须是 create 工厂，
	// 否则框架在 $mount 内部抛 "strict codec has no create() factory" ⇒ 客户端 fiber FAILED。
	ok("bundle 的 strict codec 是 create 工厂形态", bundle.includes("create: () => ({ parse") || /create:\s*(\(|function)/.test(bundle), "bundle 里没有 create 工厂 —— codec 形态可能回退");
	// 旧**代码**形态的精确特征（不能只查 `schema: { parse` —— 注释里也会出现，会误报）
	ok("bundle 里没有旧的 schema-only codec 代码形态", !bundle.includes("sym, schema:"), "bundle 里仍有 `typeSymbol: sym, schema:` —— 旧 codec 代码未清除");
	console.log("  · entry rev = " + entry[2]);
}

console.log("");
if (failed) {
	console.log("浏览器 boot 契约检查失败：" + failed + " 项。");
	process.exit(1);
}
console.log("浏览器 boot 契约检查通过（服务端可见部分）。");
console.log("仍需人/浏览器确认：刷新后界面出现便利贴标签页、console 无 did not activate。");
