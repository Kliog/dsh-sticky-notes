/**
 * 更新客户端装配器（build 侧、确定性工具）—— 把「更新客户端 factory 前导 + 现有 usage 客户端
 * + 唯一配置入口」拼成一段纯 CJS TS 源，交给调用方 strip（node:module stripTypeScriptTypes）
 * 并用原 ModuleLoader 包裹（包裹本身仍归 scripts/build.mjs，本模块不产出完整 bundle）。
 *
 * 职责边界（与 updater lane 分工一致）：
 * - 不打包 Host（host.mjs 由他人负责，运行时相对导入、随本插件 tarball 分发）；
 * - 唯一 react require 机制不在本模块去重/校验：两个源原样透传，护栏仍归主 build 的
 *   baseline module table 检查；
 * - 无动态代码求值、无 env、无网络、无定时器；读文件只有 readUpdaterBuildConfig 的
 *   两个显式路径（<root>/package.json、<root>/update.config.json），绝不触任何 profile；
 * - 配置只有一个入口：`const EMBEDDED_UPDATER_CONFIG = <深冻结 JSON>`（单条声明、与下游
 *   factory 前导同一词法作用域）。输入 config 必须是 ./config.mjs normalizeUpdaterConfig
 *   的深冻结产物；raw 形状在这里会被拒绝 —— 不允许混写多份 config，也不提供任何
 *   「可注入动态 URL」的口子（全部值来自构建期校验过的配置文件）。
 *
 * 精确碰撞与注入面：
 * - 装配是纯拼接（配置前言 → updater 源 → consumer 源），没有任何基于哨兵的解析/切割，
 *   「假 marker」无从插入；在此之上再把主 build 的两个插值哨兵（CLIENT_SOURCE_SENTINELS）
 *   与配置常量名做成**代码层**检查 —— 判定前先做确定性词法扫描把注释、字符串/模板/正则
 *   字面量挖空，因此注释里引用约定原文（如「const EMBEDDED_UPDATER_CONFIG = 深冻结JSON」）
 *   或字符串里出现哨兵文本都是惰性内容，放行；只有真正的代码层再声明/裸哨兵才拒绝。
 * - 配置字面量经 serializeUpdaterConfigLiteral：JSON.stringify 之后把 < > & / 与
 *   U+2028/U+2029 统一转义成 \uXXXX（仍是合法 JSON，可直接 JSON.parse 回读自检），
 *   调用方与本模块的校验都不需要任何求值。
 * - 本模块自身不出现任何 react require 文本，也不写 loader；主 build 的
 *   「client 源不得自调 loader」等护栏照常作用于最终产物。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  normalizeUpdaterConfig,
  isStrictSemVer,
  deriveNamespace,
  deriveArchivePrefix,
  UpdaterConfigError,
} from './config.mjs';

/** 配置入口的唯一定名；装配前言用 `const <EMBEDDED_CONFIG_CONST_NAME> = …` 声明一次。 */
export const EMBEDDED_CONFIG_CONST_NAME = 'EMBEDDED_UPDATER_CONFIG';

/**
 * 主 build 插值槽位的两个哨兵原文。装配体最终会被放进这两个哨兵之间，
 * 因此源代码层（非注释/字符串）出现它们一律拒绝；惰性文本不算。
 */
export const CLIENT_SOURCE_SENTINELS = Object.freeze([
  '__CLIENT_SOURCE_BEGIN__',
  '__CLIENT_SOURCE_END__',
]);

/** normalizeUpdaterConfig 产物的闭合顶层键集合（16 键；raw 配置缺 namespace/manifest 等）。 */
const NORMALIZED_CONFIG_KEYS = Object.freeze([
  'schemaVersion', 'packageName', 'manifest', 'namespace', 'apiBase', 'archivePrefix',
  'storageKey', 'overlayId', 'localePrefix', 'stylesheetId', 'check', 'display',
  'sources', 'local', 'remote', 'limits',
]);
const NORMALIZED_CONFIG_KEY_SET = Object.freeze(
  Object.fromEntries(NORMALIZED_CONFIG_KEYS.map((key) => [key, true])),
);

/** 代码层再声明检测：const/let/var + 常量名（带类型注解的 TS 声明同样命中）。 */
const EMBEDDED_DECL_RE = /\b(?:const|let|var)[ \t]+EMBEDDED_UPDATER_CONFIG\b/;
/** 方言护栏：行首的顶层 import/export（对象属性 import:/export: 不命中）。 */
const DIALECT_LINE_RE = /^[ \t]*(?:import|export)\b[ \t]*[(A-Za-z_{*]/;

const MAX_ROOT_LENGTH = 4096; // 与 config.mjs 的路径上限同口径

function fail(code, path, message) {
  throw new UpdaterConfigError(code, path, message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertDeepFrozenValue(value, path) {
  if (value === null || typeof value !== 'object') return;
  if (!Object.isFrozen(value)) {
    fail('embed-config-frozen', path, '必须是深冻结对象（normalizeUpdaterConfig 产物递归冻结）；请传入归一化结果，不要传可变对象');
  }
  for (const key of Object.keys(value)) assertDeepFrozenValue(value[key], `${path}.${key}`);
}

/* ------------------------------------------------------------------ *
 * 确定性词法扫描：把注释与字符串/模板/正则字面量挖空
 * ------------------------------------------------------------------ */

const WORD_CHAR_RE = /[A-Za-z0-9_$]/;
/** 这些 token 之后 `/` 一律按除法处理（标识符/数字/收尾括号/成员点）。 */
const DIVISION_PREV_RE = /[A-Za-z0-9_$)\].]/;
/** 这些保留字之后 `/` 按正则字面量开头处理。 */
const RESERVED_BEFORE_REGEX = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'do', 'else', 'case', 'throw', 'yield', 'await',
]);

/**
 * 确定性扫描一段 TS/JS 源，返回挖空了注释与字符串/模板/正则字面量内容的「纯代码文本」
 * （保留换行与空白，长度对齐，便于按行检查）。结束时仍处于注释/字符串/模板/正则中段、
 * 或 `${` 插值 / `{` 未闭合，说明该源会吞掉紧随其后的插入内容，抛错。
 * 正则字面量用「前一个有效代码字符 + 保留字」启发式识别（与现实源一致；strip 解析器
 * 仍是最终权威，这里只服务于下方的碰撞/哨兵/方言护栏）。零求值、零正则回溯风险。
 */
function stripNonCodeText(source, path) {
  const n = source.length;
  let out = '';
  let state = 'code'; // code | line | block | single | double | template | regex
  let braceDepth = 0;       // 当前 code 层的 {} 深度（进入 ${ 插值时归零重计）
  let regexClass = false;   // 正则字符类 [...] 内
  let prevCode = '';        // 上一处代码态的非空白字符
  let prevWord = '';        // 最近的连续词法 run（供保留字判断）
  let wordRun = false;      // prevWord 是否仍在连续累积
  const templateStack = [];
  let i = 0;
  const blank = (ch) => { out += ch === '\n' ? '\n' : ' '; };

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (ch === '/') {
        const asRegex = prevCode === ''
          || RESERVED_BEFORE_REGEX.has(prevWord)
          || !DIVISION_PREV_RE.test(prevCode);
        if (asRegex) { state = 'regex'; regexClass = false; blank(ch); i += 1; continue; }
        out += ch; prevCode = '/'; wordRun = false; i += 1; continue;
      }
      if (ch === '{') { braceDepth += 1; out += ch; prevCode = '{'; wordRun = false; i += 1; continue; }
      if (ch === '}') {
        if (braceDepth > 0) { braceDepth -= 1; out += ch; prevCode = '}'; wordRun = false; i += 1; continue; }
        if (templateStack.length > 0) { templateStack.pop(); state = 'template'; blank(ch); i += 1; continue; }
        out += ch; prevCode = '}'; wordRun = false; i += 1; continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        state = ch === '`' ? 'template' : (ch === "'" ? 'single' : 'double');
        blank(ch); prevCode = ch; wordRun = false; i += 1; continue;
      }
      if (WORD_CHAR_RE.test(ch)) {
        prevWord = wordRun ? prevWord + ch : ch;
        wordRun = true; prevCode = ch; out += ch; i += 1; continue;
      }
      if (!/\s/.test(ch)) { prevCode = ch; wordRun = false; }
      out += ch; i += 1; continue;
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += '\n'; } else { blank(ch); }
      i += 1; continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; } else { blank(ch); i += 1; }
      continue;
    }
    if (state === 'single' || state === 'double') {
      if (ch === '\\') {
        blank(ch);
        if (next === '') { i += 1; } else { blank(next); i += 2; }
        continue;
      }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) state = 'code';
      blank(ch); i += 1; continue;
    }
    if (state === 'template') {
      if (ch === '\\') {
        blank(ch);
        if (next === '') { i += 1; } else { blank(next); i += 2; }
        continue;
      }
      if (ch === '`') { state = 'code'; blank(ch); prevCode = '`'; wordRun = false; i += 1; continue; }
      if (ch === '$' && next === '{') {
        templateStack.push('template'); state = 'code'; braceDepth = 0;
        prevCode = '{'; wordRun = false; out += '  '; i += 2; continue;
      }
      blank(ch); i += 1; continue;
    }
    // state === 'regex'
    if (ch === '\\') {
      blank(ch);
      if (next === '') { i += 1; } else { blank(next); i += 2; }
      continue;
    }
    if (ch === '[') { regexClass = true; blank(ch); i += 1; continue; }
    if (ch === ']') { regexClass = false; blank(ch); i += 1; continue; }
    if (ch === '/' && !regexClass) {
      blank(ch); state = 'code'; prevCode = ')'; wordRun = false; i += 1; continue;
    }
    blank(ch); i += 1; continue;
  }
  // 行注释允许在文件末尾自然终止（合法 JS）；其余中段结束都会吞掉后续插入，拒绝。
  if ((state !== 'code' && state !== 'line') || templateStack.length > 0 || braceDepth > 0) {
    fail('embed-source-lex', path, '源在未闭合的注释/字符串/模板/正则/`${`/`{` 中段结束（会吞掉紧随其后的插入内容）');
  }
  return out;
}

/**
 * 源级安全检查：字符串 + 非空；词法可闭合；代码层不得再声明 EMBEDDED_UPDATER_CONFIG、
 * 不得裸出现主 build 哨兵、不得有顶层 import/export。注释/字符串里的提及是惰性文本，放行。
 */
function assertSourceSafe(source, path) {
  if (typeof source !== 'string') fail('embed-source', path, '必须是字符串（CJS 方言、无 import/export 的 TS 源文本）');
  if (source.length === 0) fail('embed-source', path, '不能是空字符串');
  const codeText = stripNonCodeText(source, path);
  if (EMBEDDED_DECL_RE.test(codeText)) {
    fail('embed-collision', path, `源不得再声明 ${EMBEDDED_CONFIG_CONST_NAME}（装配前言已唯一声明；注释/字符串里的提及不算）`);
  }
  for (const token of CLIENT_SOURCE_SENTINELS) {
    if (codeText.includes(token)) {
      fail('embed-source-marker', path, `源代码层出现主 build 插值哨兵 ${token}（注释/字符串里的惰性文本不算）`);
    }
  }
  if (DIALECT_LINE_RE.test(codeText)) {
    fail('embed-source-dialect', path, '源不得含顶层 import/export（factory 前导是 CJS 方言，由调用方用原 loader 包裹）');
  }
}

/* ------------------------------------------------------------------ *
 * 配置：形状校验 + 安全序列化
 * ------------------------------------------------------------------ */

/**
 * 校验 config 是 normalizeUpdaterConfig 的深冻结产物（闭合 16 键 + 身份/端点字段抽检）。
 * 字段级规则（路径/hostname/pins/limits 区间…）由 ./config.mjs 负责，这里只防
 * 「把 raw 或别的形状混进来」—— 混写多份 config 在入口即拒绝。
 */
function assertAssembleableConfig(config) {
  if (!isPlainObject(config)) {
    fail('embed-config-shape', 'config', '必须是普通对象（normalizeUpdaterConfig 的深冻结产物）');
  }
  const keys = Object.keys(config);
  if (keys.length !== NORMALIZED_CONFIG_KEYS.length || keys.some((key) => !NORMALIZED_CONFIG_KEY_SET[key])) {
    fail('embed-config-shape', 'config', `键集合必须恰为 normalize 产物的闭合集合（${NORMALIZED_CONFIG_KEYS.join(', ')}）`);
  }
  if (config.schemaVersion !== 1) fail('embed-config-shape', 'config.schemaVersion', '必须是 1');
  if (typeof config.packageName !== 'string' || config.packageName.length === 0) {
    fail('embed-config-shape', 'config.packageName', '必须是非空字符串');
  }
  const manifest = config.manifest;
  if (!isPlainObject(manifest) || typeof manifest.name !== 'string' || manifest.name.length === 0
      || !isStrictSemVer(manifest.version)) {
    fail('embed-config-shape', 'config.manifest', '必须是 { name: 非空字符串, version: 严格 SemVer }');
  }
  if (manifest.name !== config.packageName) {
    fail('embed-config-shape', 'config.manifest.name', `与 packageName 不一致（单一身份）：${JSON.stringify(manifest.name)} !== ${JSON.stringify(config.packageName)}`);
  }
  if (typeof config.namespace !== 'string' || !config.namespace.startsWith('ns-')) {
    fail('embed-config-shape', 'config.namespace', '必须是 ns-<hex> 派生标识');
  }
  // 派生一致性：namespace/archivePrefix 与全部端点/标识必须由同一个 packageName 派生，
  // 把另一身份的 namespace/storageKey 等混进来的 config 在这里 fail closed。
  if (config.namespace !== deriveNamespace(config.packageName)) {
    fail('embed-config-shape', 'config.namespace', 'namespace 必须由本 config 的 packageName 派生（禁止混写多份 config）');
  }
  if (config.archivePrefix !== deriveArchivePrefix(config.packageName)) {
    fail('embed-config-shape', 'config.archivePrefix', 'archivePrefix 必须由本 config 的 packageName 派生（禁止混写多份 config）');
  }
  const ns = config.namespace;
  const derivedEndpoints = {
    apiBase: `/api/${ns}`,
    storageKey: `${ns}.update.sources.v1`,
    overlayId: `${ns}-updater-overlay`,
    localePrefix: `${ns}-updater-locale`,
    stylesheetId: `${ns}-updater-styles`,
  };
  for (const [key, expected] of Object.entries(derivedEndpoints)) {
    if (config[key] !== expected) {
      fail('embed-config-shape', `config.${key}`, `必须由 namespace 派生（期望 ${JSON.stringify(expected)}；禁止混写多份 config）`);
    }
  }
  if (!isPlainObject(config.check) || typeof config.check.onOpen !== 'boolean') {
    fail('embed-config-shape', 'config.check', '必须是 { onOpen: boolean }');
  }
  if (!isPlainObject(config.display) || typeof config.display.showSourceManager !== 'boolean') {
    fail('embed-config-shape', 'config.display', '必须是 { showSourceManager: boolean }');
  }
  if (!Array.isArray(config.sources) || !config.sources.every((entry) => typeof entry === 'string')) {
    fail('embed-config-shape', 'config.sources', '必须是字符串数组');
  }
  const local = config.local;
  if (!isPlainObject(local) || typeof local.enabled !== 'boolean'
      || typeof local.includeWorkspaceArtifacts !== 'boolean'
      || !Array.isArray(local.allowedRoots) || !local.allowedRoots.every((entry) => typeof entry === 'string')) {
    fail('embed-config-shape', 'config.local', '必须是 { enabled, includeWorkspaceArtifacts: boolean, allowedRoots: string[] }');
  }
  const remote = config.remote;
  if (!isPlainObject(remote) || typeof remote.enabled !== 'boolean'
      || !Array.isArray(remote.allowedRepositories) || !remote.allowedRepositories.every((entry) => typeof entry === 'string')
      || !Array.isArray(remote.allowedDownloadHosts) || !remote.allowedDownloadHosts.every((entry) => typeof entry === 'string')
      || !isPlainObject(remote.pins) || !Object.values(remote.pins).every((entry) => typeof entry === 'string')) {
    fail('embed-config-shape', 'config.remote', '必须是 { enabled: boolean, allowedRepositories: string[], allowedDownloadHosts: string[], pins: Record<string,string> }');
  }
  const limits = config.limits;
  if (!isPlainObject(limits) || !Number.isInteger(limits.archiveBytes) || !Number.isInteger(limits.timeoutMs)) {
    fail('embed-config-shape', 'config.limits', '必须是 { archiveBytes, timeoutMs: 整数 }');
  }
  // 冻结性最后校验：形状正确的可变对象得到最精确的 embed-config-frozen。
  assertDeepFrozenValue(config, 'config');
}

/** JSON 字符串内容的附加转义：HTML/脚本敏感字符与 JS 行分隔符，全部走 \uXXXX（仍是合法 JSON）。 */
const JSON_ESCAPE_RE = /[<>&/\u2028\u2029]/g;
const JSON_ESCAPE_MAP = Object.freeze({
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '/': '\\u002f',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
});

/**
 * 把（经过验证、深冻结的）config 序列化成可嵌入的 JSON 字面量文本：
 * JSON.stringify(config, null, 2) 后对 < > & / 与 U+2028/U+2029 做 \uXXXX 转义。
 * 结果仍是合法 JSON，函数内部用 JSON.parse 回读并与原配置规范化比对自检 —— 全程无求值。
 *
 * @param {object} config normalizeUpdaterConfig 的深冻结产物
 * @returns {string} JSON 字面量文本（不含外层 const 声明）
 */
export function serializeUpdaterConfigLiteral(config) {
  assertAssembleableConfig(config);
  const canonical = JSON.stringify(config);
  const literal = JSON.stringify(config, null, 2).replace(JSON_ESCAPE_RE, (ch) => JSON_ESCAPE_MAP[ch]);
  let reparsed;
  try {
    reparsed = JSON.parse(literal);
  } catch (err) {
    fail('embed-config-serialize', 'config', `转义后的字面量不再是合法 JSON：${err && err.message}`);
  }
  if (JSON.stringify(reparsed) !== canonical) {
    fail('embed-config-serialize', 'config', '字面量回读与原配置不等价（拒绝装配）');
  }
  return literal;
}

/** 生成装配前言：唯一的 `const EMBEDDED_UPDATER_CONFIG = 深冻结 JSON` 声明（IIFE 内递归冻结）。 */
function buildConfigPrologue(config) {
  const literal = serializeUpdaterConfigLiteral(config);
  return [
    '/* ==== EMBEDDED_UPDATER_CONFIG：装配器生成的唯一配置入口（深冻结 JSON） ====',
    ' * 与下游 factory 前导同一词法作用域；下游只允许读取，任何一侧再声明同名常量都会被拒绝',
    ' *（不允许多份 config）。字符串内容经 \\uXXXX 转义，构建期确定，无求值、无动态注入点。 */',
    `const ${EMBEDDED_CONFIG_CONST_NAME} = (() => {`,
    `  const json = ${literal};`,
    '  const deepFreeze = (v) => {',
    "    if (v && typeof v === 'object') {",
    '      for (const k of Object.keys(v)) deepFreeze(v[k]);',
    '      Object.freeze(v);',
    '    }',
    '    return v;',
    '  };',
    '  return deepFreeze(json);',
    '})();',
    '',
  ].join('\n');
}

/* ------------------------------------------------------------------ *
 * 公开 API
 * ------------------------------------------------------------------ */

/**
 * 装配更新客户端源（通用入口）。
 *
 * 约定：
 * - updaterSource：更新客户端 factory 前导（无 import/export 的 CJS 方言 TS 源文本），
 *   末尾可自行以 `createEmbeddedUpdaterClient(EMBEDDED_UPDATER_CONFIG)` 等只读方式消费配置；
 * - consumerSource：现有 usage 客户端源文本（同一 CJS 方言）；
 * - config：normalizeUpdaterConfig 的深冻结产物（不是 raw）。
 * 输出：`前言（唯一 const 声明）→ updaterSource → consumerSource` 纯拼接的单段 CJS TS 源，
 * 顺序保证任何一侧的顶层只读引用都不会踩 TDZ。调用方随后 strip 并用原 ModuleLoader 包裹；
 * react require 的唯一性护栏不在这里（原样透传，归主 build）。
 *
 * @param {{updaterSource: string, consumerSource: string, config: object}} options
 * @returns {string} 待 strip 的装配体源文本
 * @throws {UpdaterConfigError} 源为空/非字符串、词法未闭合、代码层碰撞/哨兵/方言违规、
 *                              config 形状或冻结性不合规
 */
export function assembleUpdaterClient(options = {}) {
  if (!isPlainObject(options)) fail('embed-options', 'options', '必须是普通对象');
  for (const key of Object.keys(options)) {
    if (key !== 'updaterSource' && key !== 'consumerSource' && key !== 'config') {
      fail('embed-options', `options.${key}`, '未知选项');
    }
  }
  const { updaterSource, consumerSource, config } = options;
  assertSourceSafe(updaterSource, 'updaterSource');
  assertSourceSafe(consumerSource, 'consumerSource');
  assertAssembleableConfig(config);
  const prologue = buildConfigPrologue(config);
  return `${prologue}\n${updaterSource}\n${consumerSource}`;
}

function readJsonObjectFile(filePath, label) {
  const codeBase = label === 'package.json' ? 'package-json' : 'update-config';
  let text;
  try {
    text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    const suffix = err && err.code === 'ENOENT' ? 'missing' : 'read';
    fail(`${codeBase}-${suffix}`, label, `读取失败：${err && err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(`${codeBase}-parse`, label, `不是合法 JSON：${err && err.message}`);
  }
}

/**
 * 从明确目录读取构建期更新配置：只读 `<root>/package.json`（身份与版本唯一来源）与
 * `<root>/update.config.json`（raw 配置），交由 ./config.mjs 的同一个 normalizeUpdaterConfig
 * 校验并归一化。只做这两次显式读取：不 glob、不看 cwd/env、不触任何 profile；
 * 任何缺失/解析失败/校验失败一律 fail closed（UpdaterConfigError）。
 *
 * @param {{root: string}} options 候选插件根目录（显式传入）
 * @returns {{config: object, manifest: {name: string, version: string}, root: string}} 深冻结结果
 * @throws {UpdaterConfigError} root 非法、文件缺失/不可读/非 JSON/非对象，或 normalize 拒绝
 */
export function readUpdaterBuildConfig(options = {}) {
  if (!isPlainObject(options)) fail('root', 'options', '必须是普通对象');
  for (const key of Object.keys(options)) {
    if (key !== 'root') fail('root', `options.${key}`, '未知选项');
  }
  const { root } = options;
  if (typeof root !== 'string' || root.length === 0 || root.length > MAX_ROOT_LENGTH) {
    fail('root', 'root', `必须是长度 1..${MAX_ROOT_LENGTH} 的目录路径字符串`);
  }
  for (let idx = 0; idx < root.length; idx++) {
    const c = root.charCodeAt(idx);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) fail('root', 'root', '包含控制字符');
  }
  const manifestRaw = readJsonObjectFile(join(root, 'package.json'), 'package.json');
  if (!isPlainObject(manifestRaw)) fail('package-json-shape', 'package.json', '必须是普通 JSON 对象');
  const raw = readJsonObjectFile(join(root, 'update.config.json'), 'update.config.json');
  // 身份/版本/包名一致性校验全部在 normalizeUpdaterConfig（同一 normalize）内 fail closed。
  const config = normalizeUpdaterConfig(raw, { name: manifestRaw.name, version: manifestRaw.version });
  return Object.freeze({ config, manifest: config.manifest, root });
}
