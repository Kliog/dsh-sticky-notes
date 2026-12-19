// 给 lib/client.js 盖「内容指纹」章（CLIENT_BUILD）。
//
// 为什么需要它：客户端改动只需刷新页面 ⇒ 没有"重启→生效确认"链。
// 盖上内容指纹后：页面挂载自报 → 宿主写一行日志 + getConfig/getInjectionStats 回传，
// 于是"页面实际跑的是哪一份字节"可以被对账（而不是只靠肉眼）。
//
// 配方（六处钉死，与说明书一致；唯一实现在 lib/index.js 的 clientBuildHash）：
//   ① 输入 lib/client.js，UTF-8 无 BOM，CRLF→LF；
//   ② 正则必须恰好匹配 1 处 CLIENT_BUILD 行，整行替换为固定占位行；
//   ③ 去掉整串末尾换行（不带 m）；④ md5 前 8 位十六进制；
//   ⑤ 盖章三步：插入占位行 → 算 → 回填；⑥ 不得另抄正则。
//
// 用法：node tools/stamp-client-build.mjs          （写完并复核稳定性）
//       node tools/stamp-client-build.mjs --check  （只检查，不写盘；不一致则退出码 1）
//       也可以 import { stampClientSource } 供 scripts/build.mjs 复用同一份配方。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clientBuildHash } from "../lib/index.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLIENT = join(ROOT, "lib", "client.js");
const ANCHOR = '    const TYPE_ID = "@vagrant/dsh-sticky-notes/notes";\n';
const LINE_RE = /^[ \t]*const CLIENT_BUILD = "[^"]*";[ \t]*$/gm;

/** 按同一配方给一段 client 源盖章；返回盖好的文本与指纹。 */
export function stampClientSource(original) {
	let source = String(original);
	if (source.match(LINE_RE) === null) {
		// 未盖章：先插入占位行（锚点后），再按配方算
		if (!source.includes(ANCHOR)) {
			throw new Error("盖章失败：找不到插入锚点，请手工加上 CLIENT_BUILD 行");
		}
		source = source.replace(ANCHOR, ANCHOR + '    const CLIENT_BUILD = "__CLIENT_BUILD__";\n', 1);
	}
	const hash = clientBuildHash(source);
	const stamped = source.replace(LINE_RE, '    const CLIENT_BUILD = "' + hash + '";');
	const verify = clientBuildHash(stamped);
	if (verify !== hash) {
		throw new Error("盖章失败：回填后重算不一致（" + hash + " → " + verify + "），配方或实现有问题");
	}
	return { source: stamped, hash };
}

function isDirectRun() {
	return process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
}

if (isDirectRun()) {
	const current = readFileSync(CLIENT, "utf8");
	let stamped;
	let hash;
	try {
		({ source: stamped, hash } = stampClientSource(current));
	} catch (error) {
		console.error(String(error && error.message ? error.message : error));
		process.exit(1);
	}
	if (process.argv.includes("--check")) {
		const ok = current === stamped;
		console.log(ok ? "CLIENT_BUILD 已是最新：" + hash : "CLIENT_BUILD 过期：磁盘值与按配方算出的 " + hash + " 不一致（跑 node tools/stamp-client-build.mjs 重盖）");
		process.exit(ok ? 0 : 1);
	}
	writeFileSync(CLIENT, stamped);
	console.log("已盖章 CLIENT_BUILD = " + hash + "（回填后重算一致 ✔）");
}
