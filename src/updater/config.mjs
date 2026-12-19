/**
 * 更新模块配置解析（build / Host 复用）—— dsh-updater-design 契约的确定性实现。
 *
 * 设计红线（与 dsh-updater-design/INTEGRATION.md 一致）：
 * - 纯函数模块：零依赖、零 import、无 fs、无网络、无定时器、无任何"校验关闭"开关。
 * - fail closed：任何显式不合法值抛 `UpdaterConfigError`（带 code/path），绝不静默收窄或放宽；
 *   默认值只会更严格（开关默认关、集合默认空、archiveBytes 缺省封顶、timeoutMs 缺省 15000ms），
 *   显式空 allowed* 列表保持为空（无 fallback），从不用空集暗自变宽。
 * - 版本只取自 manifest；raw 中的版本字段属于未知字段，一律拒绝。
 * - symlink / 路径存在性 / 最终来源识别与允许策略不在这里：仍由现有 runtime policy 与
 *   预览/列表路由负责；本模块不做任何文件系统访问。
 *
 * 配置形状（update.config.example.json）：
 *   schemaVersion(=1) / packageName / local{enabled,allowedRoots} /
 *   remote{enabled,allowedRepositories,allowedDownloadHosts,pins} / sources[] /
 *   check{onOpen} / limits{archiveBytes,timeoutMs} / display{showSourceManager}
 */

export class UpdaterConfigError extends Error {
  /**
   * @param {string} code 稳定错误码，供调用方程序化区分
   * @param {string} path 出错字段路径（顶层字段名或 `a.b.c` 链）
   * @param {string} message 人类可读说明
   */
  constructor(code, path, message) {
    super(`[${code}] ${path}: ${message}`);
    this.name = 'UpdaterConfigError';
    this.code = code;
    this.path = path;
  }
}

const SCHEMA_VERSION = 1;
const MAX_PACKAGE_NAME_LENGTH = 214; // npm 包名上限
const MAX_PATH_LENGTH = 4096;        // 本地根与本地路径来源上限（与既有 dir 行一致）
const MAX_REMOTE_URL_LENGTH = 2048;  // https 来源 URL 上限（与既有 remote 行一致）
const MAX_SOURCES = 20;              // 来源行上限（与既有来源管理器一致）
const MIN_ARCHIVE_BYTES = 1024;             // 字节下限
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024; // 16 MiB 上限
const MIN_TIMEOUT_MS = 3000;        // 既有推荐下限；只拒不钳（不向上钳到缺省值）
const DEFAULT_TIMEOUT_MS = 15000;   // 缺省超时（既有默认；样例显式 30000 照收）
const MAX_TIMEOUT_MS = 60000;       // 60s 上限
const MAX_HOSTNAME_LENGTH = 253;
const MAX_REPO_PART_LENGTH = 100;

// semver.org 官方正则（严格 SemVer：拒绝 1.2、v1.2.3、01.2.3、1.2.3.4）
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
// npm 包名（严格现代规则：≤214、全小写、不以 . 或 _ 开头；scope 形如 @scope/name，各段仅 [a-z0-9._-]）
const NPM_NAME_PART_RE = /^[a-z0-9][a-z0-9._-]*$/;
// 精确 hostname：全小写、≥2 段、无通配/端口/路径/凭据
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// 精确 owner/repo：两段、无通配/凭据/URL 形
const REPO_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function fail(code, path, message) {
  throw new UpdaterConfigError(code, path, message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function asPlainObject(value, code, path, what) {
  if (value === undefined) return {};
  if (!isPlainObject(value)) fail(code, path, `${what} 必须是普通 JSON 对象`);
  return value;
}

function rejectUnknownKeys(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!Object.prototype.hasOwnProperty.call(allowed, key)) {
      fail('unknown-field', `${path}.${key}`, `未知字段 "${key}"（已拒绝；显式不合法值 fail closed）`);
    }
  }
}

function requireStrictBoolean(value, fallback, path, key) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(`${key}-type`, path, `${key} 必须是严格 boolean（true/false）`);
  return value;
}

function hasControlChars(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return true;
  }
  return false;
}

function requireStringArray(value, path, itemCode) {
  if (!Array.isArray(value)) fail(`${itemCode}-list`, path, '必须是字符串数组');
  return value;
}

/** 严格 SemVer 校验（仅格式；比较语义由调用方的既有版本逻辑负责）。 */
export function isStrictSemVer(value) {
  return typeof value === 'string' && SEMVER_RE.test(value);
}

/** 合法 npm 包名（严格现代规则；scope 必须 @scope/name）。 */
export function isValidNpmPackageName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > MAX_PACKAGE_NAME_LENGTH) return false;
  if (hasControlChars(name)) return false;
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash <= 1 || slash === name.length - 1 || name.indexOf('/', slash + 1) !== -1) return false;
    return NPM_NAME_PART_RE.test(name.slice(1, slash)) && NPM_NAME_PART_RE.test(name.slice(slash + 1));
  }
  if (name.includes('/') || name.includes('@')) return false;
  if (name.startsWith('.') || name.startsWith('_')) return false;
  return NPM_NAME_PART_RE.test(name);
}

/**
 * 从完整包名确定性派生 `namespace`：`ns-` + 包名 UTF-8 的小写十六进制。
 * 可逆（decodeNamespace）、确定性、显式无冲突（十六进制编码单射）；
 * 故意不用 `scope-name` 拼接（`@a/b-c` 与 `@a-b/c` 会撞车）。
 * 结果以 `ns-` 开头，可直接用作 localStorage key 段、DOM id、CSS 标识符段。
 */
export function deriveNamespace(packageName) {
  if (!isValidNpmPackageName(packageName)) {
    fail('package-name', 'packageName', `不是合法 npm 包名：${JSON.stringify(packageName)}`);
  }
  const bytes = new TextEncoder().encode(packageName);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `ns-${hex}`;
}

/** deriveNamespace 的逆映射；非本编码产物或解码结果不是合法包名时拒绝。 */
export function decodeNamespace(namespace) {
  if (typeof namespace !== 'string' || !namespace.startsWith('ns-') || namespace.length < 5) {
    fail('namespace', 'namespace', '不是 ns-<hex> 形式的 namespace');
  }
  const hex = namespace.slice(3);
  if (hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex)) {
    fail('namespace', 'namespace', 'namespace 十六进制段非法');
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const packageName = new TextDecoder().decode(bytes);
  if (!isValidNpmPackageName(packageName)) {
    fail('namespace', 'namespace', `namespace 解码结果不是合法包名：${JSON.stringify(packageName)}`);
  }
  return packageName;
}

/** 标准 npm pack basename：无 `@`，scope 的 `/` → `-`（@local/x → local-x）。 */
export function deriveArchivePrefix(packageName) {
  if (!isValidNpmPackageName(packageName)) {
    fail('package-name', 'packageName', `不是合法 npm 包名：${JSON.stringify(packageName)}`);
  }
  return packageName.startsWith('@') ? packageName.slice(1).replace('/', '-') : packageName;
}

function validateAllowedRoots(value) {
  const list = requireStringArray(value, 'local.allowedRoots', 'allowed-root');
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const path = `local.allowedRoots[${list.indexOf(entry)}]`;
    if (typeof entry !== 'string') fail('allowed-root', path, '必须是字符串');
    if (entry.length < 2 || entry.length > MAX_PATH_LENGTH) {
      fail('allowed-root', path, `必须是长度 2..${MAX_PATH_LENGTH} 的绝对路径`);
    }
    if (!entry.startsWith('/')) fail('allowed-root', path, '必须是绝对路径（以 / 开头）');
    if (hasControlChars(entry)) fail('allowed-root', path, '包含控制字符');
    if (entry.includes('\\')) fail('allowed-root', path, '包含反斜杠（拒绝跨平台歧义路径）');
    const segments = entry.split('/');
    for (let i = 1; i < segments.length; i++) {
      if (segments[i] === '') fail('allowed-root', path, '包含空路径段（// 或结尾 /）');
      if (segments[i] === '.' || segments[i] === '..') fail('allowed-root', path, '包含相对路径段（. / ..）');
    }
    if (entry === '/') fail('allowed-root', path, '拒绝文件系统根 `/`（root 通配）');
    if (seen.has(entry)) continue; // lexical 精确去重，保持首见顺序
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

function validateSources(value) {
  const list = requireStringArray(value, 'sources', 'source');
  if (list.length > MAX_SOURCES) {
    fail('source-item', 'sources', `来源行上限 ${MAX_SOURCES}，收到 ${list.length}（超出即拒绝，不截断）`);
  }
  const seen = new Set();
  const out = [];
  list.forEach((entry, index) => {
    const canonical = classifySource(entry, `sources[${index}]`);
    if (seen.has(canonical)) return; // 精确去重（repo 形大小写归一后比较），保持行序
    seen.add(canonical);
    out.push(canonical);
  });
  return out;
}

/**
 * 来源行只接受三种形状（最终识别 dir/archive/remote 与允许策略仍走现有预览/列表路由，
 * 这里只做形状与安全界限，不联网）：
 * 1) 绝对本地路径：以 / 开头，≤4096，合法含空格；
 * 2) https URL：仅 https://，≤2048，拒 credentials(@)/query(?)/fragment(#)/空白；
 * 3) 裸 GitHub owner/repo：大小写不敏感，归一为小写。
 * 其余形状（http(s) 之外 scheme、相对路径、多段路径等）一律拒绝。
 */
function classifySource(entry, path) {
  if (typeof entry !== 'string') fail('source-item', path, '必须是字符串');
  if (entry.length < 1 || entry.length > MAX_PATH_LENGTH) {
    fail('source-item', path, `长度必须为 1..${MAX_PATH_LENGTH}`);
  }
  if (hasControlChars(entry)) fail('source-item', path, '包含控制字符');
  if (entry.startsWith('/')) return entry; // 绝对本地路径（含空格合法）
  if (entry.startsWith('https://')) {
    if (entry.length > MAX_REMOTE_URL_LENGTH) {
      fail('source-item', path, `https URL 长度必须 ≤ ${MAX_REMOTE_URL_LENGTH}`);
    }
    if (/\s/.test(entry)) fail('source-item', path, 'URL 来源包含空白');
    if (entry.includes('@')) fail('source-item', path, 'URL 来源包含 @（可能藏 credentials）');
    if (entry.includes('?')) fail('source-item', path, 'URL 来源包含 query（?）');
    if (entry.includes('#')) fail('source-item', path, 'URL 来源包含 fragment（#）');
    return entry;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(entry)) fail('source-item', path, 'URL 来源仅接受 https://');
  const parts = entry.split('/');
  if (parts.length === 2 && parts.every((p) => REPO_PART_RE.test(p))) {
    return entry.toLowerCase(); // 裸 GitHub owner/repo
  }
  fail('source-item', path, '仅接受：绝对本地路径（可含空格）/ https:// URL / 裸 owner/repo');
}

function validateRepositories(value) {
  const list = requireStringArray(value, 'remote.allowedRepositories', 'repo');
  const seen = new Set();
  const out = [];
  list.forEach((entry, index) => {
    const path = `remote.allowedRepositories[${index}]`;
    const reject = (why) => fail('repo', path, why);
    if (typeof entry !== 'string') reject('必须是 owner/repo 精确串');
    const parts = entry.split('/');
    if (parts.length !== 2) reject(`必须是精确 owner/repo（一段 /），收到 ${JSON.stringify(entry)}`);
    if (!parts.every((p) => REPO_PART_RE.test(p))) {
      reject('owner/repo 各段必须匹配 [A-Za-z0-9][A-Za-z0-9._-]* 且 ≤100 字符');
    }
    const canonical = entry.toLowerCase(); // GitHub slug 大小写不敏感，归一为小写
    if (seen.has(canonical)) return;
    seen.add(canonical);
    out.push(canonical);
  });
  return out;
}

function validateHosts(value) {
  const list = requireStringArray(value, 'remote.allowedDownloadHosts', 'host');
  const seen = new Set();
  const out = [];
  list.forEach((entry, index) => {
    const path = `remote.allowedDownloadHosts[${index}]`;
    const reject = (why) => fail('host', path, why);
    if (typeof entry !== 'string') reject('必须是精确 hostname');
    if (entry.length < 3 || entry.length > MAX_HOSTNAME_LENGTH) reject('长度必须为 3..253');
    if (hasControlChars(entry)) reject('包含控制字符');
    if (/[A-Z]/.test(entry)) reject('必须全小写');
    if (entry.includes('@') || entry.includes('/') || entry.includes(':') ||
        entry.includes('?') || entry.includes('#') || entry.includes('*') || /\s/.test(entry)) {
      reject('拒绝凭据(@)/路径(/)/端口(:)/query(?)/fragment(#)/通配(*)/空白');
    }
    const labels = entry.split('.');
    if (labels.length < 2) reject('至少两个域名段（拒绝裸主机名）');
    if (!labels.every((l) => HOST_LABEL_RE.test(l))) reject('存在非法域名段');
    if (seen.has(entry)) return;
    seen.add(entry);
    out.push(entry);
  });
  return out;
}

function validatePins(value) {
  // 既有 schema：pins: { "<严格 SemVer>": "<64 位十六进制 sha256>" }
  const pins = asPlainObject(value, 'pins', 'remote.pins', 'pins');
  const out = {};
  for (const key of Object.keys(pins)) {
    const path = `remote.pins[${JSON.stringify(key)}]`;
    if (!isStrictSemVer(key)) fail('pin-version', path, `键必须是严格 SemVer 版本，收到 ${JSON.stringify(key)}`);
    const digest = pins[key];
    if (typeof digest !== 'string' || !/^[0-9a-fA-F]{64}$/.test(digest)) {
      fail('pin-sha256', path, '值必须是 64 位十六进制 sha256');
    }
    out[key] = digest.toLowerCase(); // 大写 hex 归一为小写
  }
  return out;
}

function validateLimit(value, min, cap, path, code) {
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(code, path, '必须是整数');
  if (value < min) fail(code, path, `低于下限 ${min}（fail closed，不向上钳制）`);
  if (value > cap) fail(code, path, `超出上限 ${cap}（fail closed，不截断）`);
  return value;
}

/**
 * 解析并归一化更新配置。
 *
 * @param {unknown} raw 已解析的 update.config.json 内容（未知形状安全：一切不合法显式值抛错）
 * @param {{name: string, version: string}} manifest 宿主插件真实 manifest（身份与版本的唯一来源）
 * @returns 深只读（递归冻结）config
 * @throws {UpdaterConfigError} 任何显式不合法值
 */
export function normalizeUpdaterConfig(raw, manifest) {
  const manifestObj = asPlainObject(manifest, 'manifest-type', 'manifest', 'manifest');
  if (typeof manifestObj.name !== 'string' || manifestObj.name.length === 0) {
    fail('manifest-name', 'manifest.name', 'manifest.name 必须是非空字符串');
  }
  if (!isStrictSemVer(manifestObj.version)) {
    fail('manifest-version', 'manifest.version', 'manifest.version 必须是严格 SemVer');
  }

  if (raw === undefined || raw === null || !isPlainObject(raw)) {
    fail('raw-type', 'raw', 'raw 必须是普通 JSON 对象（不接受 null/undefined/其他类型）');
  }
  const config = raw;

  if (config.schemaVersion === undefined) {
    fail('schema-version', 'schemaVersion', 'schemaVersion 必填（只接受 1）');
  }
  if (config.schemaVersion !== SCHEMA_VERSION || typeof config.schemaVersion !== 'number') {
    fail('schema-version', 'schemaVersion', `只接受严格 ${SCHEMA_VERSION}，收到 ${JSON.stringify(config.schemaVersion)}`);
  }
  rejectUnknownKeys(config, {
    schemaVersion: true, packageName: true, local: true, remote: true,
    sources: true, check: true, limits: true, display: true,
  }, '(root)');

  if (config.packageName === undefined) {
    fail('package-name', 'packageName', 'packageName 必填，且必须与 manifest.name 完全一致');
  }
  const rawPackageName = config.packageName;
  if (!isValidNpmPackageName(rawPackageName)) {
    fail('package-name', 'packageName', `不是合法 npm 包名：${JSON.stringify(rawPackageName)}`);
  }
  if (rawPackageName !== manifestObj.name) {
    fail('package-mismatch', 'packageName', `配置包名与 manifest.name 不一致：${JSON.stringify(rawPackageName)} !== ${JSON.stringify(manifestObj.name)}`);
  }

  const namespace = deriveNamespace(rawPackageName);
  const archivePrefix = deriveArchivePrefix(rawPackageName);

  const local = asPlainObject(config.local, 'local', 'local', 'local');
  rejectUnknownKeys(local, { enabled: true, allowedRoots: true, includeWorkspaceArtifacts: true }, 'local');
  const remote = asPlainObject(config.remote, 'remote', 'remote', 'remote');
  rejectUnknownKeys(remote, { enabled: true, allowedRepositories: true, allowedDownloadHosts: true, pins: true }, 'remote');
  const check = asPlainObject(config.check, 'check', 'check', 'check');
  rejectUnknownKeys(check, { onOpen: true }, 'check');
  const limits = asPlainObject(config.limits, 'limits', 'limits', 'limits');
  rejectUnknownKeys(limits, { archiveBytes: true, timeoutMs: true }, 'limits');
  const display = asPlainObject(config.display, 'display', 'display', 'display');
  rejectUnknownKeys(display, { showSourceManager: true }, 'display');

  const out = {
    schemaVersion: SCHEMA_VERSION,
    packageName: rawPackageName,
    manifest: { name: manifestObj.name, version: manifestObj.version },
    namespace,
    apiBase: `/api/${namespace}`,
    archivePrefix,
    storageKey: `${namespace}.update.sources.v1`,
    overlayId: `${namespace}-updater-overlay`,
    localePrefix: `${namespace}-updater-locale`,
    stylesheetId: `${namespace}-updater-styles`,
    check: { onOpen: requireStrictBoolean(check.onOpen, false, 'check.onOpen', 'check.onOpen') },
    display: { showSourceManager: requireStrictBoolean(display.showSourceManager, true, 'display.showSourceManager', 'display.showSourceManager') },
    sources: validateSources(config.sources === undefined ? [] : config.sources),
    local: {
      enabled: requireStrictBoolean(local.enabled, false, 'local.enabled', 'local.enabled'),
      allowedRoots: validateAllowedRoots(local.allowedRoots === undefined ? [] : local.allowedRoots),
      includeWorkspaceArtifacts: requireStrictBoolean(local.includeWorkspaceArtifacts, false, 'local.includeWorkspaceArtifacts', 'local.includeWorkspaceArtifacts'),
    },
    remote: {
      enabled: requireStrictBoolean(remote.enabled, false, 'remote.enabled', 'remote.enabled'),
      allowedRepositories: validateRepositories(remote.allowedRepositories === undefined ? [] : remote.allowedRepositories),
      allowedDownloadHosts: validateHosts(remote.allowedDownloadHosts === undefined ? [] : remote.allowedDownloadHosts),
      pins: validatePins(remote.pins),
    },
    limits: {
      archiveBytes: limits.archiveBytes === undefined
        ? MAX_ARCHIVE_BYTES
        : validateLimit(limits.archiveBytes, MIN_ARCHIVE_BYTES, MAX_ARCHIVE_BYTES, 'limits.archiveBytes', 'limits-archive-bytes'),
      timeoutMs: limits.timeoutMs === undefined
        ? DEFAULT_TIMEOUT_MS
        : validateLimit(limits.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, 'limits.timeoutMs', 'limits-timeout-ms'),
    },
  };
  return deepFreeze(out);
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

export const LIMITS = Object.freeze({
  archiveBytes: Object.freeze({ min: MIN_ARCHIVE_BYTES, max: MAX_ARCHIVE_BYTES, default: MAX_ARCHIVE_BYTES }),
  timeoutMs: Object.freeze({ min: MIN_TIMEOUT_MS, max: MAX_TIMEOUT_MS, default: DEFAULT_TIMEOUT_MS }),
});
