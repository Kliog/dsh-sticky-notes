/**
 * 合成 npm tarball 生成器（测试夹具工具，离线）。
 *
 * 生成一个最小合法的 npm 归档：gzip + ustar，恰好一个常规条目 `package/package.json`，
 * 内容为给定的 {name, version}。updater Host 的归档预览只读这一个条目（SHA256SUMS 与
 * 摘要比对由调用方另做），所以夹具不需要完整的 npm pack 产物。
 *
 * 只被 `updater-local-publish.mjs` / `updater-remote-release.mjs` 显式导入；不是任何运行时代码。
 */
import { gzipSync } from "node:zlib";

/** 写一个 512 字节 ustar 头（typeflag '0'，ustar\0 + "00"），校验和按 POSIX 规则计算。 */
function ustarHeader(name, size) {
	const block = Buffer.alloc(512, 0);
	block.write(name, 0, 100, "utf8");
	block.write("0000644\0", 100, 8, "utf8");   // mode
	block.write("0000000\0", 108, 8, "utf8");   // uid
	block.write("0000000\0", 116, 8, "utf8");   // gid
	block.write(size.toString(8).padStart(11, "0") + " ", 124, 12, "utf8"); // size
	block.write(Math.floor(1700000000).toString(8).padStart(11, "0") + " ", 136, 12, "utf8"); // mtime
	block.write("        ", 148, 8, "utf8");    // checksum 占位（空格）
	block.write("0", 156, 1, "utf8");           // typeflag：常规文件
	block.write("ustar\0", 257, 6, "utf8");     // magic
	block.write("00", 263, 2, "utf8");          // version
	block.write("synthetic", 265, 32, "utf8");  // uname
	block.write("synthetic", 297, 32, "utf8");  // gname
	let sum = 0;
	for (const byte of block) sum += byte;
	block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "utf8");
	return block;
}

/**
 * 生成最小合成 tarball。
 * @param {{name: string, version: string}} manifest 写进 package/package.json 的身份
 * @returns {Buffer} gzip 压缩的 tar 字节
 */
export function makeSyntheticTarGz({ name, version }) {
	// 带 dsh.bundle.patch 声明：官方归档预览要求包 manifest 声明 bundle patch（not-bundle 闸门）。
	const manifest = Buffer.from(JSON.stringify({
		name,
		version,
		private: true,
		dsh: { manifestVersion: 1, bundle: { patch: "./cordis.patch.yml" } },
	}, null, "\t") + "\n", "utf8");
	const padded = Buffer.alloc(Math.ceil(manifest.length / 512) * 512, 0);
	manifest.copy(padded);
	const tar = Buffer.concat([
		ustarHeader("package/package.json", manifest.length),
		padded,
		Buffer.alloc(1024, 0), // 结尾两个 512 零块
	]);
	return gzipSync(tar, { level: 6 });
}
