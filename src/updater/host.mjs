/**
 * Generic updater Host — dsh-updater-design contract, extracted mechanically from the
 * 0.2.16 usage host (baseline src/host/index.js @ e255666d) into one reusable module.
 *
 * Shape (frozen):
 * - `createUpdaterHost(config, hooks?)` → `{ register(ctx), __test }`. `config` is the
 *   deep-frozen normalizeUpdaterConfig product (./config.mjs); the ONLY activation entry
 *   is `createUpdaterHost(normalized).register(ctx)`. Every route path derives from
 *   `config.apiBase`, staging is isolated by `config.namespace`, and archive/path names
 *   derive from `config.archivePrefix`.
 * - `ownerFence(res, peer)` is exported for the usage entry's summary route — same Peer
 *   contract, same fixed 403 `{ error: 'forbidden', message: 'owner access required' }`.
 * - Authorization comes ONLY from the deployment config: the exact `local.allowedRoots`
 *   list, `remote.enabled`, `remote.allowedRepositories`, `remote.allowedDownloadHosts`
 *   and `remote.pins`; bounds are `limits.archiveBytes` (narrowing local AND remote) and
 *   `limits.timeoutMs`. Empty remote lists stay empty (no fallback, no default repo).
 *   With an empty roots list AND the explicit `local.includeWorkspaceArtifacts` opt-in,
 *   the legacy workspace-artifact derivation (env fact + XDG documents + harness
 *   workspace layout) is kept; otherwise no root exists at all.
 * - Environment is read only as runtime FACTS, never authorization: the DSH_HOME staging
 *   location, the documented legacy artifact root, the XDG documents hints, and the
 *   fail-closed proxy refusal. `hooks` exists for a trusted constructor to inject a fake
 *   transport/env in tests; production passes nothing.
 * - Prototype safety is verbatim baseline: symlink rejection on every opened path,
 *   `O_NOFOLLOW` + fstat re-checks, exact-path root membership, per-route owner fence
 *   FIRST, all SHA256/digest trust chains, the SSRF address fence, https-only remote
 *   transport with bounded redirects, and no install, no child process, no new egress.
 * - 0.2.21 adds ONE persisted update-source list: a ninth exact route
 *   `<apiBase>/local-update/sources` (GET read, PUT compare-and-write) backed by a
 *   single file per package, `<DSH_HOME|~/.dsh>/updater-state/<sha256(packageName)>/update-sources.json`.
 *   The path derives only from trusted env facts and the verified package name — never
 *   from a request or a stored entry. The on-disk shape is exactly
 *   `{"version":1,"items":[...]}` (bounded, hand-writable, symlink-refusing, 0600/0700).
 *   GET on a missing file answers the deployment config's legal default sources and
 *   writes nothing; an existing anomalous file is an explicit refusal, never treated as
 *   missing and never overwritten. PUT is a revision-gated atomic replace (create is
 *   no-clobber via `link`), answers only after the commit succeeded, and keeps the old
 *   file on any failure. Nothing here is fetched, opened or installed.
 */

import { constants as fsConstants } from 'node:fs'
import { chmod, lstat, link, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { promises as dns } from 'node:dns'
import https from 'node:https'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import {
  deriveArchivePrefix,
  deriveNamespace,
  isValidNpmPackageName,
  isStrictSemVer,
  LIMITS,
} from './config.mjs'

const gunzipAsync = promisify(gunzip)

/** Escape a literal into a regex source (used to derive the archive-name pattern). */
function escapeRegExpText(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ---------------------------------------------------------------------------
// Shared refusal plumbing (module level: the usage entry imports ownerFence)
// ---------------------------------------------------------------------------

/**
 * Refusal of one preview request: carries the HTTP status and the stable machine
 * code the routes answer with.
 */
class PreviewRefusal extends Error {
  /**
   * @param {number} status - HTTP status to return.
   * @param {string} code - stable machine-readable error code.
   * @param {string} message - short human-readable explanation.
   */
  constructor(status, code, message) {
    super(message)
    this.name = 'PreviewRefusal'
    this.status = status
    this.code = code
  }
}

/**
 * A failure of the check itself rather than of one candidate: the running
 * version is unusable, or a root that exists cannot be listed. Only these map
 * to a 500. Every candidate fault skips that candidate instead, so one
 * corrupt archive can never hide the good archive below it.
 */
class LatestFailure extends Error {
  /**
   * @param {string} code - internal diagnostic code.
   * @param {string} message - short human-readable explanation.
   */
  constructor(code, message) {
    super(message)
    this.name = 'LatestFailure'
    this.code = code
  }
}

/** A transport failure with the stable code the route reports it as. */
class RemoteTransportError extends Error {
  /**
   * @param {string} code - `unreachable`, `timeout` or `too-large`.
   * @param {string} [detail] - diagnostics for the log only, never the response.
   */
  constructor(code, detail) {
    super(detail ?? `remote ${code}`)
    this.name = 'RemoteTransportError'
    this.remoteCode = code
  }
}

/**
 * Send one JSON preview response without caching.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {object} body
 */
function sendPreviewJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Length', Buffer.byteLength(payload))
  res.end(payload)
}

/**
 * The one principal this plugin serves: the local user who owns this Host. Every
 * other kind a driver may merge into the principal map — and a request with no Peer
 * at all — is refused. Never relaxed per route, per method or per configuration.
 */
const FENCE_OWNER = 'owner'

/**
 * The single refusal this plugin answers for itself. 401 and 503 belong to the carrier's
 * admission and cannot be produced here: a handler runs only once the WebServer decided
 * the request is authenticated, so the only thing left to refuse is wrong provenance.
 */
const FENCE_REFUSAL_STATUS = 403
const FENCE_REFUSAL_ERROR = 'forbidden'

/**
 * Decide one request's trust from the Peer its carrier already admitted, and answer it
 * when it does not pass, so a caller that is not the host owner cannot observe anything
 * else about the route.
 *
 * Every route of this module is registered `auth: 'required'`, so the carrier runs its
 * trust fence BEFORE dispatch; this fence then reads ONLY its `peer` argument — no
 * `ctx`, no `req`, no capability detection, no second admission of an already-admitted
 * request — so a carrier that hands over nothing cannot fall through to a permissive
 * path. The verdict runs first in every handler, before the method check, the content
 * type, the body, any row config, any filesystem access and any socket.
 * @param {import('node:http').ServerResponse} res - answered here when this returns false.
 * @param {{ principal?: { kind?: string } } | undefined} peer - carrier-admitted Peer.
 * @returns {boolean} true only when the caller is the admitted owner.
 */
export function ownerFence(res, peer) {
  if (peer?.principal?.kind === FENCE_OWNER) return true
  sendPreviewJson(res, FENCE_REFUSAL_STATUS, {
    error: FENCE_REFUSAL_ERROR,
    message: 'owner access required',
  })
  return false
}

// ---------------------------------------------------------------------------
// Frozen wire-contract vocabulary and pure bounds (module level, identity-free)
// ---------------------------------------------------------------------------

/** The required `dir` query parameter of the versions route. */
const LOCAL_UPDATE_DIR_PARAM = 'dir'
/** The metadata route's discovery statement: explicit rows only, never an implicit scan. */
const LOCAL_UPDATE_DISCOVERY = 'explicit'
/** Kill-switch answer code of the versions route. */
const LOCAL_UPDATE_REASON_DISABLED = 'disabled'

/** Provenance labels of the permitted artifact roots. */
const ARTIFACT_ORIGIN_CONFIG = 'config'
const ARTIFACT_ORIGIN_ENV = 'env'
const ARTIFACT_ORIGIN_WORKSPACE = 'workspace'

/** The five dir refusals frozen at 0.2.11 plus the listing failures. */
const LOCAL_UPDATE_ERROR_DIR_REQUIRED = 'dir-required'
const LOCAL_UPDATE_ERROR_DIR_INVALID = 'dir-invalid'
const LOCAL_UPDATE_ERROR_DIR_NOT_ALLOWED = 'dir-not-allowed'
const LOCAL_UPDATE_ERROR_DIR_UNAVAILABLE = 'dir-unavailable'
const LOCAL_UPDATE_ERROR_VERSIONS_FAILED = 'versions-failed'
const LOCAL_UPDATE_ERROR_METADATA_FAILED = 'metadata-failed'
const LOCAL_UPDATE_ERROR_PATH_NOT_ALLOWED = 'path-not-allowed'
const LOCAL_UPDATE_ERROR_SUMS_MISSING = 'sums-missing'
const LOCAL_UPDATE_ERROR_RETIRED = 'retired'

/** Legacy-row vocabulary of the workspace-artifact opt-in derivation. */
const ARTIFACT_ROOT_ENV = 'DSH_MODEL_USAGE_ARTIFACT_ROOT'
const ARTIFACT_ROOT_CONFIG_KEY = 'localUpdateArtifactRoot'
const LATEST_CHECK_CONFIG_KEY = 'localUpdateCheck'
const UPDATE_SOURCE_KIND = 'local'

/** Update-source persistence vocabulary and bounds (one bounded JSON file per package). */
const UPDATER_STATE_DIR_NAME = 'updater-state'
const UPDATE_SOURCES_FILE_NAME = 'update-sources.json'
const UPDATE_SOURCES_SCHEMA_VERSION = 1
const SOURCES_STORE_MAX_BYTES = 512 * 1024
const SOURCES_STORE_MAX_ITEMS = 20
const SOURCES_STORE_REVISION_MISSING = 'missing'
const SOURCES_STORE_REVISION_PATTERN = /^[0-9a-f]{64}$/
const SOURCE_ITEM_MAX_LENGTH = 4096
const SOURCE_URL_MAX_LENGTH = 2048
const SOURCE_REPO_PART_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const SOURCE_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i
const SOURCE_GITHUB_REPO_URL_PATTERN = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/?$/
const LOCAL_UPDATE_ERROR_SOURCES_INVALID = 'source-list-invalid'
const LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE = 'source-list-unavailable'
const LOCAL_UPDATE_ERROR_SOURCES_CONFLICT = 'source-write-conflict'

/** Remote staging vocabulary and legacy-row config keys (values come from config). */
const REMOTE_STAGING_DIR_NAME = 'remote'
const REMOTE_ENABLED_CONFIG_KEY = 'remoteUpdateEnabled'
const REMOTE_HOSTS_CONFIG_KEY = 'remoteUpdateAllowedHosts'
const REMOTE_BYTES_CONFIG_KEY = 'remoteUpdateMaxBytes'
const REMOTE_TIMEOUT_CONFIG_KEY = 'remoteUpdateTimeoutMs'
const REMOTE_PINS_CONFIG_KEY = 'remoteUpdatePins'
const REMOTE_REPOS_CONFIG_KEY = 'remoteUpdateAllowedRepos'
const REMOTE_UPDATE_SOURCE_KIND = 'remote'
const REPO_SOURCE_KIND = 'repo'

/** The two GitHub hosts (API composition + asset URL agreement); allow-lists stay in config. */
const GITHUB_API_HOST = 'api.github.com'
const GITHUB_RELEASE_HOST = 'github.com'

const REMOTE_URL_LIMIT = 2048
const REMOTE_MAX_REDIRECTS = 3
const REMOTE_MAX_BYTES_CEILING = 16 * 1024 * 1024
const REMOTE_TIMEOUT_CEILING_MS = 60000
const REMOTE_CONNECT_TIMEOUT_MS = 15000
const REMOTE_TEMP_STALE_MS = 30 * 60 * 1000
const REMOTE_TEMP_SCAN_LIMIT = 2000

const RELEASES_PER_PAGE = 100
const RELEASES_MAX_PAGES = 20
const RELEASES_MAX_ROWS = 100
const RELEASES_MAX_ASSETS = 32
const RELEASES_REPO_LIMIT = 512
const RELEASES_TAG_LIMIT = 128
const RELEASES_TEXT_LIMIT = 200
const RELEASES_API_MAX_BYTES = 512 * 1024
const RELEASES_SUMS_MAX_BYTES = 16 * 1024

const GITHUB_RELEASE_ASSET = /^\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/releases\/download\/[^\s/]{1,200}\/[^\s/]{1,200}$/
const GITHUB_PAGE_SHAPE = /^\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}(?:\/(?:releases|archive)(?:\/|$)|$)/
const TARBALL_NAME = /\.(?:tgz|tar\.gz)$/i
const REPO_SLUG_PATTERN = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/
const RELEASE_TAG_PATTERN = /^[A-Za-z0-9._-]{1,128}$/
const RELEASE_VERSION_PATTERN = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[A-Za-z-][0-9A-Za-z-]*))*))?$/
const API_DIGEST_PATTERN = /^sha256:([0-9a-f]{64})$/i
const RELEASE_SUMS_ASSET_NAME = 'SHA256SUMS.txt'

const LOCAL_ONLY_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.localdomain', '.home.arpa', '.intranet', '.lan']
const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']

const PREVIEW_BODY_LIMIT = 4 * 1024
const PREVIEW_PATH_LIMIT = 4096
const PREVIEW_ARCHIVE_LIMIT = 16 * 1024 * 1024
const PREVIEW_TAR_LIMIT = 32 * 1024 * 1024
const PREVIEW_MANIFEST_LIMIT = 256 * 1024
const TAR_BLOCK = 512
const TAR_MANIFEST = 'package/package.json'
const TAR_MAX_ENTRIES = 20000

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** Leaf names of the derived official harness workspace layout (workspace opt-in only). */
const ARTIFACTS_DIRECTORY = 'artifacts'
const HARNESS_DIRECTORY = 'deepseek-harness'
const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

/**
 * English and localized spelling of the XDG Documents directory, consulted only by the
 * legacy workspace-artifact opt-in derivation. The result is cached in the XDG file, so
 * reading that file derives the same directory without ever starting a child process.
 */
const DOCUMENTS_LEAVES = ['Documents', '文档']

/** `v<strict SemVer>` version directory; `v0.2` and `v0.2.6-old` never match. */
const VERSION_DIR_PATTERN = new RegExp(`^v(${SEMVER_PATTERN.source.slice(1, -1)})$`)

/** Checksum sidecar shipped beside every archive by the packaging standard. */
const SUMS_FILE_NAME = 'SHA256SUMS.txt'
const SUMS_ENTRY_PATTERN = /^([0-9a-fA-F]{64})[ \t]+\*?(.+?)[ \t]*$/
const USER_DIRS_LINE_PATTERN = /^XDG_DOCUMENTS_DIR=(?:"([^"]*)"|'([^']*)'|([^"'\r\n]*))?$/

/** Bounds that make one newest-artifact scan's cost finite whatever the root holds. */
const LATEST_MAX_ENTRIES = 512
const LATEST_MAX_VERSION_DIRS = 32
const LATEST_MAX_CANDIDATES = 64
const LATEST_MAX_VALIDATIONS = 24
const LATEST_TOTAL_READ_LIMIT = 64 * 1024 * 1024
const LATEST_SUMS_LIMIT = 64 * 1024
const LATEST_MAX_ANCESTORS = 6
const USER_DIRS_LIMIT = 16 * 1024

/** Wider (still hard) bounds of the 0.2.7 version listing. */
const VERSIONS_MAX_ENTRIES = 512
const VERSIONS_MAX_VERSION_DIRS = 64
const VERSIONS_MAX_CANDIDATES = 128
const VERSIONS_MAX_VALIDATIONS = 128
const VERSIONS_TOTAL_READ_LIMIT = 96 * 1024 * 1024

/** Row reason codes that block an install on their own. */
const RELEASE_INSTALL_BLOCKERS = [
  'tag-name-not-semver',
  'version-not-newer',
  'no-tgz-asset',
  'asset-name-mismatch',
  'asset-state-not-uploaded',
  'digest-unavailable',
]

/** Every reason code a row can carry, hard and soft, for the page's copy table. */
const RELEASE_ROW_REASONS = [...RELEASE_INSTALL_BLOCKERS, 'prerelease', 'draft', 'sums-missing', 'digest-missing']

// ---------------------------------------------------------------------------
// createUpdaterHost — everything identity- or config-dependent lives in this closure
// ---------------------------------------------------------------------------

/**
 * Build one updater Host instance from the normalized deployment config.
 *
 * @param {object} config - the deep-frozen normalizeUpdaterConfig product (./config.mjs).
 * @param {{env?: object, transport?: Function, resolveRecords?: Function,
 *   now?: () => number}} [hooks] - trusted-constructor test seams ONLY: a fake env, a
 *   fake transport, a fake DNS record resolver, a fake clock. Production passes nothing.
 * @returns {{register: (ctx: object) => void, __test: object}} the activation entry
 *   plus the helpers previous tests re-bind.
 */
export function createUpdaterHost(config, hooks) {
  // Fail closed on anything that is not the normalized shape's load-bearing fields.
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('createUpdaterHost: config must be the normalized updater config object')
  }
  if (!isValidNpmPackageName(config.packageName)) {
    throw new TypeError('createUpdaterHost: config.packageName must be a valid npm package name')
  }
  if (config.manifest === null || typeof config.manifest !== 'object' || Array.isArray(config.manifest)
    || config.manifest.name !== config.packageName) {
    throw new TypeError('createUpdaterHost: config.manifest.name must match config.packageName')
  }
  if (!isStrictSemVer(config.manifest.version)) {
    throw new TypeError('createUpdaterHost: config.manifest.version must be strict SemVer')
  }
  if (config.namespace !== deriveNamespace(config.packageName)) {
    throw new TypeError('createUpdaterHost: config.namespace must equal deriveNamespace(config.packageName)')
  }
  if (config.apiBase !== `/api/${config.namespace}`) {
    throw new TypeError('createUpdaterHost: config.apiBase must equal `/api/${config.namespace}`')
  }
  if (config.archivePrefix !== deriveArchivePrefix(config.packageName)) {
    throw new TypeError('createUpdaterHost: config.archivePrefix must equal deriveArchivePrefix(config.packageName)')
  }
  if (!Number.isInteger(config.limits?.archiveBytes)
    || config.limits.archiveBytes < LIMITS.archiveBytes.min
    || config.limits.archiveBytes > LIMITS.archiveBytes.max
    || !Number.isInteger(config.limits?.timeoutMs)
    || config.limits.timeoutMs < LIMITS.timeoutMs.min
    || config.limits.timeoutMs > LIMITS.timeoutMs.max) {
    throw new TypeError('createUpdaterHost: config.limits must carry in-range integer bounds')
  }
  if (hooks !== undefined && (hooks === null || typeof hooks !== 'object' || Array.isArray(hooks))) {
    throw new TypeError('createUpdaterHost: hooks must be a plain object when given')
  }

  const hookEnv = hooks?.env ?? process.env
  const hookTransport = typeof hooks?.transport === 'function' ? hooks.transport : undefined
  const hookResolveRecords = typeof hooks?.resolveRecords === 'function' ? hooks.resolveRecords : undefined
  const hookNow = typeof hooks?.now === 'function' ? hooks.now : undefined

  const packageName = config.packageName
  const archivePrefix = config.archivePrefix
  const currentVersion = config.manifest.version
  /** One archive cap for BOTH local reads and remote downloads (config narrows the ceiling). */
  const archiveLimit = Math.min(PREVIEW_ARCHIVE_LIMIT, config.limits.archiveBytes)
  /** The only archive file name this host offers: this config's package, gzip tarball, strict SemVer. */
  const ARTIFACT_FILE_PATTERN = new RegExp(`^${escapeRegExpText(archivePrefix)}-(${SEMVER_PATTERN.source.slice(1, -1)})\\.tgz$`)

  // Legacy-row adapter: the extracted helpers read this exact key vocabulary, and every
  // value comes from the ONE normalized deployment configuration.
  const pluginConfig = Object.freeze({
    [LATEST_CHECK_CONFIG_KEY]: config.local?.enabled === true,
    [REMOTE_ENABLED_CONFIG_KEY]: config.remote?.enabled === true,
    [REMOTE_HOSTS_CONFIG_KEY]: Object.freeze([...(config.remote?.allowedDownloadHosts ?? [])]),
    [REMOTE_REPOS_CONFIG_KEY]: Object.freeze([...(config.remote?.allowedRepositories ?? [])]),
    [REMOTE_PINS_CONFIG_KEY]: Object.freeze({ ...(config.remote?.pins ?? {}) }),
    [REMOTE_BYTES_CONFIG_KEY]: config.limits.archiveBytes,
    [REMOTE_TIMEOUT_CONFIG_KEY]: config.limits.timeoutMs,
  })

  // Route paths derive from config.apiBase; there is no hardcoded route literal here.
  const localUpdatePreviewPath = `${config.apiBase}/local-update/preview`
  const localUpdateLatestPath = `${config.apiBase}/local-update/latest`
  const localUpdateMetadataPath = `${config.apiBase}/local-update/metadata`
  const localUpdateVersionsPath = `${config.apiBase}/local-update/versions`
  const localUpdateSourcesPath = `${config.apiBase}/local-update/sources`
  const remoteUpdatePreviewPath = `${config.apiBase}/remote-update/preview`
  const remoteUpdateStatusPath = `${config.apiBase}/remote-update/status`
  const remoteReleasesPath = `${config.apiBase}/remote-update/releases`
  const remoteReleasePreviewPath = `${config.apiBase}/remote-update/release-preview`

  // Private staging: DSH_HOME is a runtime fact; isolation comes from namespace +
  // archivePrefix, and the leaf keeps the frozen staging vocabulary.
  const updaterHome = typeof hookEnv.DSH_HOME === 'string' && isSaneRootPath(hookEnv.DSH_HOME.trim())
    ? resolve(hookEnv.DSH_HOME.trim())
    : homedir()
  const remoteStagingDir = join(updaterHome, 'updater-staging', config.namespace, archivePrefix, REMOTE_STAGING_DIR_NAME)
  const remoteGate = { busy: false }

  // Update-source persistence: the same DSH_HOME runtime fact the staging derives
  // from, with the documented fallback being the user's own `.dsh` directory, and
  // a per-package leaf that is the SHA256 of the VERIFIED package name — so a long
  // or scoped name can never exceed one directory-name length, two packages can
  // never share one file, and no request or stored entry can move the path.
  const updaterStateHome = typeof hookEnv.DSH_HOME === 'string' && isSaneRootPath(hookEnv.DSH_HOME.trim())
    ? resolve(hookEnv.DSH_HOME.trim())
    : join(homedir(), '.dsh')
  const sourcesStateDir = join(updaterStateHome, UPDATER_STATE_DIR_NAME, createHash('sha256').update(packageName).digest('hex'))
  const sourcesStorePath = join(sourcesStateDir, UPDATE_SOURCES_FILE_NAME)
  /** Serializes every PUT of this Host instance; each queued write re-compares. */
  let sourcesWriteChain = Promise.resolve()

  // The permitted local roots: the exact configured roots when the list is not empty;
  // otherwise the legacy workspace-artifact derivation ONLY on the explicit opt-in;
  // otherwise nothing.
  const localRoots = rootsOnce(async () => {
    const exact = Array.isArray(config.local?.allowedRoots)
      ? config.local.allowedRoots
        .filter((entry) => typeof entry === 'string' && isSaneRootPath(entry))
        .map((path) => ({ path, origin: ARTIFACT_ORIGIN_CONFIG }))
      : []
    if (exact.length > 0) return exact
    if (config.local?.includeWorkspaceArtifacts === true) {
      const legacyEnv = { ...hookEnv }
      delete legacyEnv[ARTIFACT_ROOT_ENV]
      return permittedArtifactRoots({ config: pluginConfig, env: legacyEnv })
    }
    return []
  })

  // =====================================================================
  // Archive preview primitives (verbatim baseline bodies)
  // =====================================================================

  /**
   * Parse one strict SemVer 2.0.0 string.
   * @param {unknown} value
   * @returns {{major: number, minor: number, patch: number, pre: string[]} | undefined}
   */
  function parseSemver(value) {
    if (typeof value !== 'string') return undefined
    const match = SEMVER_PATTERN.exec(value)
    if (match === null) return undefined
    const major = Number(match[1])
    const minor = Number(match[2])
    const patch = Number(match[3])
    if (![major, minor, patch].every(Number.isSafeInteger)) return undefined
    return {
      major,
      minor,
      patch,
      pre: match[4] === undefined ? [] : match[4].split('.'),
    }
  }

  /**
   * Whether a semver string is syntactically valid.
   * @param {unknown} value
   * @returns {boolean}
   */
  function isValidSemver(value) {
    return parseSemver(value) !== undefined
  }

  /**
   * Compare two valid SemVer versions by precedence, ignoring build metadata.
   * @param {{major: number, minor: number, patch: number, pre: string[]}} a
   * @param {{major: number, minor: number, patch: number, pre: string[]}} b
   * @returns {number} negative, zero, or positive.
   */
  function compareSemver(a, b) {
    for (const key of ['major', 'minor', 'patch']) {
      if (a[key] !== b[key]) return a[key] - b[key]
    }
    if (a.pre.length === 0 && b.pre.length === 0) return 0
    if (a.pre.length === 0) return 1
    if (b.pre.length === 0) return -1
    const length = Math.max(a.pre.length, b.pre.length)
    for (let index = 0; index < length; index += 1) {
      const left = a.pre[index]
      const right = b.pre[index]
      if (left === undefined) return -1
      if (right === undefined) return 1
      const leftNumeric = /^\d+$/.test(left)
      const rightNumeric = /^\d+$/.test(right)
      if (leftNumeric && rightNumeric) {
        if (left.length !== right.length) return left.length - right.length
        if (left !== right) return left < right ? -1 : 1
      } else if (leftNumeric) {
        return -1
      } else if (rightNumeric) {
        return 1
      } else if (left !== right) {
        return left < right ? -1 : 1
      }
    }
    return 0
  }

  /**
   * Parse a bounded integer from a tar header field.
   * @param {Buffer} header
   * @param {number} offset
   * @param {number} length
   * @returns {number}
   */
  function parseTarNumber(header, offset, length) {
    const field = header.subarray(offset, offset + length).toString('ascii')
    const end = field.indexOf('\0')
    const text = (end === -1 ? field : field.slice(0, end)).trim()
    if (text === '') return 0
    if (!/^[0-7]+$/.test(text)) throw new PreviewRefusal(400, 'invalid-archive', 'archive header is malformed')
    const value = Number.parseInt(text, 8)
    if (!Number.isSafeInteger(value)) throw new PreviewRefusal(400, 'invalid-archive', 'archive header is too large')
    return value
  }

  /**
   * Read a NUL-terminated tar string field without interpreting it as a path.
   * @param {Buffer} header
   * @param {number} offset
   * @param {number} length
   * @returns {string}
   */
  function tarString(header, offset, length) {
    const field = header.subarray(offset, offset + length)
    const end = field.indexOf(0)
    return (end === -1 ? field : field.subarray(0, end)).toString('utf8')
  }

  /**
   * Verify the standard unsigned tar checksum. The checksum field itself is
   * treated as spaces, as the tar format requires.
   * @param {Buffer} header
   */
  function verifyTarChecksum(header) {
    let sum = 0
    for (let index = 0; index < TAR_BLOCK; index += 1) {
      sum += index >= 148 && index < 156 ? 32 : header[index]
    }
    const stored = parseTarNumber(header, 148, 8)
    if (stored !== sum) throw new PreviewRefusal(400, 'invalid-archive', 'archive header checksum is invalid')
  }

  /**
   * Find exactly one regular `package/package.json` entry in an uncompressed tar
   * stream. This does not extract files; PAX/GNU long-name entries are skipped
   * and therefore cannot smuggle a different manifest path.
   * @param {Buffer} tar
   * @returns {Buffer}
   */
  function findTarManifest(tar) {
    let offset = 0
    let found
    let entries = 0
    while (offset + TAR_BLOCK <= tar.length) {
      const header = tar.subarray(offset, offset + TAR_BLOCK)
      if (header.every(byte => byte === 0)) break
      entries += 1
      if (entries > TAR_MAX_ENTRIES) throw new PreviewRefusal(400, 'invalid-archive', 'archive has too many entries')
      verifyTarChecksum(header)
      const name = tarString(header, 0, 100)
      const prefix = tarString(header, 345, 155)
      const path = prefix === '' ? name : `${prefix}/${name}`
      const size = parseTarNumber(header, 124, 12)
      const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
      const dataStart = offset + TAR_BLOCK
      const dataEnd = dataStart + size
      if (dataEnd > tar.length) throw new PreviewRefusal(400, 'invalid-archive', 'archive entry is truncated')
      if (path === TAR_MANIFEST && (type === '0' || type === '5')) {
        if (type !== '0') throw new PreviewRefusal(400, 'invalid-archive', 'package manifest is not a regular file')
        if (found !== undefined) throw new PreviewRefusal(400, 'invalid-archive', 'archive has duplicate package manifests')
        if (size > PREVIEW_MANIFEST_LIMIT) throw new PreviewRefusal(413, 'too-large', 'package/package.json is too large')
        found = tar.subarray(dataStart, dataEnd)
      }
      offset = dataStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
    }
    if (found === undefined) throw new PreviewRefusal(400, 'invalid-archive', 'archive has no package/package.json')
    return found
  }

  /**
   * Read the archive's sole manifest without extracting or executing anything.
   * @param {Buffer} archive
   * @returns {Promise<object>}
   */
  async function readArchiveManifest(archive) {
    let tar
    try {
      tar = await gunzipAsync(archive, { maxOutputLength: PREVIEW_TAR_LIMIT })
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw new PreviewRefusal(413, 'too-large', 'archive expands beyond the preview limit')
      throw new PreviewRefusal(400, 'invalid-archive', 'archive is not valid gzip data')
    }
    const manifestBytes = findTarManifest(tar)
    let manifest
    try {
      manifest = JSON.parse(manifestBytes.toString('utf8'))
    } catch {
      throw new PreviewRefusal(400, 'invalid-archive', 'package/package.json is not valid JSON')
    }
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new PreviewRefusal(400, 'invalid-archive', 'package/package.json must be a JSON object')
    }
    return manifest
  }

  /**
   * Read a JSON request body with a hard byte cap, independent of
   * Content-Length. The body must be a single object with exactly `path`.
   * @param {import('node:http').IncomingMessage} req
   * @returns {Promise<{path: string}>}
   */
  async function readPreviewBody(req) {
    const declared = req.headers?.['content-length']
    if (declared !== undefined && Number(declared) > PREVIEW_BODY_LIMIT) {
      throw new PreviewRefusal(413, 'too-large', 'request body is too large')
    }
    if (typeof req[Symbol.asyncIterator] !== 'function') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body is unreadable')
    }
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += bytes.length
      if (total > PREVIEW_BODY_LIMIT) throw new PreviewRefusal(413, 'too-large', 'request body is too large')
      chunks.push(bytes)
    }
    if (total === 0) throw new PreviewRefusal(400, 'invalid-request', 'request body must not be empty')
    let parsed
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be valid JSON')
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, 'path')
      || typeof parsed.path !== 'string') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be exactly { path: string }')
    }
    return parsed
  }

  /**
   * Validate the caller-provided host path without opening anything.
   * @param {string} value
   * @returns {string} resolved absolute path.
   */
  function resolvePreviewPath(value) {
    if (value.length === 0 || value.length > PREVIEW_PATH_LIMIT || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new PreviewRefusal(400, 'invalid-path', 'path must be a non-empty absolute .tgz/.tar.gz path without control characters')
    }
    if (!isAbsolute(value)) throw new PreviewRefusal(400, 'invalid-path', 'path must be absolute')
    if (!/\.(?:tgz|tar\.gz)$/i.test(value)) throw new PreviewRefusal(400, 'invalid-path', 'path must end in .tgz or .tar.gz')
    const absolute = resolve(value)
    if (!/\.(?:tgz|tar\.gz)$/i.test(absolute)) throw new PreviewRefusal(400, 'invalid-path', 'path must end in .tgz or .tar.gz')
    return absolute
  }

  /**
   * Open and read one bounded regular archive. `lstat` rejects a final symlink,
   * directory, device, FIFO or socket before open; `O_NOFOLLOW` and `fstat`
   * re-check the opened object to close the lstat/open race on POSIX. The byte
   * cap is the config's archive bound narrowed into the frozen ceiling.
   * @param {string} path
   * @returns {Promise<Buffer>}
   */
  async function readArchiveFile(path) {
    let before
    try {
      before = await lstat(path)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new PreviewRefusal(404, 'not-found', 'archive was not found')
      throw new PreviewRefusal(400, 'unreadable-path', 'archive cannot be read')
    }
    if (before.isSymbolicLink() || !before.isFile()) {
      throw new PreviewRefusal(400, 'not-regular-file', 'path must name a regular archive file, not a symlink, directory or device')
    }
    if (before.size === 0) throw new PreviewRefusal(400, 'invalid-archive', 'archive is empty')
    if (before.size > archiveLimit) throw new PreviewRefusal(413, 'too-large', 'archive is too large')

    let handle
    try {
      handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new PreviewRefusal(404, 'not-found', 'archive was not found')
      if (error?.code === 'ELOOP') throw new PreviewRefusal(400, 'not-regular-file', 'path must not be a symlink')
      throw new PreviewRefusal(400, 'unreadable-path', 'archive cannot be read')
    }
    try {
      const opened = await handle.stat()
      if (!opened.isFile()) throw new PreviewRefusal(400, 'not-regular-file', 'path must name a regular archive file')
      if (opened.size === 0) throw new PreviewRefusal(400, 'invalid-archive', 'archive is empty')
      if (opened.size > archiveLimit) throw new PreviewRefusal(413, 'too-large', 'archive is too large')
      const buffer = await handle.readFile()
      if (buffer.length > archiveLimit) throw new PreviewRefusal(413, 'too-large', 'archive is too large')
      return buffer
    } finally {
      await handle.close()
    }
  }

  /**
   * The archive-identity rules, in one place: same package, valid SemVer, declares a
   * bundle patch, and — unless `currentVersion` is null — strictly newer. `name` and
   * `version` come back for the caller to build its own answer.
   * @param {{ name?: unknown, version?: unknown, dsh?: unknown }} manifest
   * @param {string | null} currentVersion
   * @returns {{ name: string, version: string }}
   */
  function validateArchiveIdentity(manifest, currentVersion) {
    if (manifest.name !== packageName) {
      throw new PreviewRefusal(422, 'wrong-package', `archive package must be ${packageName}`)
    }
    if (!isValidSemver(manifest.version)) {
      throw new PreviewRefusal(422, 'invalid-version', 'archive package version must be valid SemVer')
    }
    if (typeof manifest.dsh?.bundle?.patch !== 'string' || manifest.dsh.bundle.patch.trim() === '') {
      throw new PreviewRefusal(422, 'not-bundle', 'archive package must declare a dsh.bundle.patch')
    }
    if (currentVersion !== null) {
      const target = parseSemver(manifest.version)
      const current = parseSemver(currentVersion)
      if (target === undefined || current === undefined || compareSemver(target, current) <= 0) {
        throw new PreviewRefusal(422, 'not-newer', `archive version must be newer than the running ${String(currentVersion)}`)
      }
    }
    return { name: manifest.name, version: manifest.version }
  }

  async function inspectLocalUpdateArchive(path, currentVersion) {
    const absolute = resolvePreviewPath(path)
    const archive = await readArchiveFile(absolute)
    const manifest = await readArchiveManifest(archive)
    const identity = validateArchiveIdentity(manifest, currentVersion)
    return { spec: `file:${absolute}`, name: identity.name, version: identity.version }
  }

  /**
   * Inspect a local update archive and enforce same-package, declared-bundle and
   * newer-version invariants. Pure read-only work: no install, no extraction,
   * no child process.
   * @param {string} path - absolute host path.
   * @param {string} currentVersion - running package version.
   * @returns {Promise<{spec: string, name: string, version: string}>}
   */
  async function previewLocalUpdate(path, currentVersion) {
    return inspectLocalUpdateArchive(path, currentVersion)
  }

  /**
   * Answer one local-update preview POST. The owner fence is applied
   * before method, body, path or archive handling; no install is ever started.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {string | undefined} currentVersion
   */
  async function handleLocalUpdatePreview(ctx, req, res, peer, currentVersion, options = {}) {
    if (!ownerFence(res, peer)) return
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('Allow', 'POST')
      res.end()
      return
    }
    const contentType = req.headers?.['content-type']
    if (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      sendPreviewJson(res, 415, { error: 'unsupported-media-type', message: 'Content-Type must be application/json' })
      return
    }
    try {
      if (currentVersion === undefined) {
        throw new PreviewRefusal(500, 'preview-failed', 'cannot determine the running package version')
      }
      const body = await readPreviewBody(req)
      const result = await previewLocalUpdateWithinRoots(body.path, currentVersion, options)
      sendPreviewJson(res, 200, result)
    } catch (error) {
      if (error instanceof PreviewRefusal) {
        sendPreviewJson(res, error.status, { error: error.code, message: error.message })
        return
      }
      sendPreviewJson(res, 500, { error: 'preview-failed', message: 'local update preview failed' })
    }
  }

  // =====================================================================
  // Local-update discovery: explicit roots, exact-path membership
  // =====================================================================

  /**
   * Whether a value can serve as a scan root. A relative configured path is
   * never resolved against the working directory, so a misconfiguration can
   * only narrow the scan, never widen it.
   * @param {unknown} value
   * @returns {boolean}
   */
  function isSaneRootPath(value) {
    return typeof value === 'string'
      && value.length > 0
      && value.length <= PREVIEW_PATH_LIMIT
      && !/[\u0000-\u001f\u007f]/.test(value)
      && isAbsolute(value)
  }

  /**
   * Classify one candidate root with `lstat`, so a symlinked root is refused
   * rather than followed into a directory the operator never named.
   * @param {string} path
   * @returns {Promise<'ok' | 'missing' | 'symlink' | 'not-a-directory' | 'unreadable'>}
   */
  async function checkRootDirectory(path) {
    let info
    try {
      info = await lstat(path)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return 'missing'
      if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'unreadable'
      return 'unreadable'
    }
    if (info.isSymbolicLink()) return 'symlink'
    if (!info.isDirectory()) return 'not-a-directory'
    return 'ok'
  }

  /**
   * Read `~/.config/user-dirs.dirs` if it is a small regular file. Missing or
   * unusable is normal and simply yields no derivation input.
   * @param {string} home
   * @returns {Promise<string | undefined>}
   */
  async function readUserDirsText(home) {
    const path = join(home, '.config', 'user-dirs.dirs')
    try {
      const info = await lstat(path)
      if (info.isSymbolicLink() || !info.isFile() || info.size === 0 || info.size > USER_DIRS_LIMIT) return undefined
      return await readFile(path, 'utf8')
    } catch {
      return undefined
    }
  }

  /**
   * Derive the XDG Documents directory from one `user-dirs.dirs` body, the same
   * `$HOME`-relative form the file itself documents. A directory equal to the
   * home directory is rejected exactly as the harness rejects it.
   * @param {string | undefined} text
   * @param {string} home
   * @returns {string | undefined}
   */
  function documentsFromUserDirs(text, home = homedir()) {
    if (typeof text !== 'string' || text.length === 0 || text.length > USER_DIRS_LIMIT) return undefined
    for (const line of text.split(/\r?\n/)) {
      const match = USER_DIRS_LINE_PATTERN.exec(line.trim())
      if (match === null) continue
      const raw = match[1] ?? match[2] ?? match[3]
      if (typeof raw !== 'string' || raw.length === 0) continue
      const candidate = raw.startsWith('$HOME') ? join(home, raw.slice(5)) : raw
      if (!isAbsolute(candidate)) continue
      const absolute = resolve(candidate)
      if (absolute === resolve(home)) continue
      return absolute
    }
    return undefined
  }

  /**
   * Ordered list of possible workspace artifact roots (the legacy opt-in derivation):
   * the deployment environment variable, the derived official harness workspace, the
   * working directory's ancestors, and the home-relative Documents spellings. Nothing
   * here reads a request, and a non-absolute value is dropped rather than resolved
   * against the cwd.
   * @param {{ config?: Record<string, unknown>, env?: Record<string, string | undefined>,
   *   home?: string, cwd?: string, userDirs?: string }} [options]
   * @returns {string[]} absolute candidate paths, best first, de-duplicated
   */
  function artifactRootCandidates(options = {}) {
    const legacy = options.config && typeof options.config === 'object' ? options.config : {}
    const env = options.env ?? hookEnv
    const home = isSaneRootPath(options.home) ? options.home : homedir()
    const cwd = isSaneRootPath(options.cwd) ? options.cwd : process.cwd()
    const out = []
    const seen = new Set()
    const push = (value) => {
      if (typeof value !== 'string') return
      const trimmed = value.trim()
      if (!isSaneRootPath(trimmed) || seen.has(trimmed)) return
      seen.add(trimmed)
      out.push(trimmed)
    }
    push(legacy[ARTIFACT_ROOT_CONFIG_KEY])
    push(env[ARTIFACT_ROOT_ENV])
    const documents = []
    if (isSaneRootPath(env.XDG_DOCUMENTS_DIR)) documents.push(env.XDG_DOCUMENTS_DIR.trim())
    const derived = documentsFromUserDirs(options.userDirs, home)
    if (derived !== undefined) documents.push(derived)
    for (const leaf of DOCUMENTS_LEAVES) documents.push(join(home, leaf))
    for (const directory of documents) {
      push(join(directory, HARNESS_DIRECTORY, DEFAULT_WORKSPACE_DIRECTORY, ARTIFACTS_DIRECTORY))
    }
    let directory = resolve(cwd)
    for (let depth = 0; depth < LATEST_MAX_ANCESTORS; depth += 1) {
      push(join(directory, ARTIFACTS_DIRECTORY))
      const parent = dirname(directory)
      if (parent === directory) break
      directory = parent
    }
    return out
  }

  /**
   * First host-side explicit root, whatever its shape: the legacy row key, then
   * the deployment environment variable. A value that is present but unusable is
   * a deliberate stop, never a reason to scan some other directory the operator
   * did not name, so an explicit root can only narrow the scan.
   * @param {Record<string, unknown>} legacyConfig
   * @param {Record<string, string | undefined>} env
   * @returns {string | undefined}
   */
  function explicitArtifactRoot(legacyConfig, env) {
    for (const value of [legacyConfig[ARTIFACT_ROOT_CONFIG_KEY], env[ARTIFACT_ROOT_ENV]]) {
      if (typeof value !== 'string') continue
      const trimmed = value.trim()
      if (trimmed.length > 0) return trimmed
    }
    return undefined
  }

  /**
   * The host's own artifact roots, each labelled with the fact that produced it.
   * This is the allow-list form of the legacy derivation: it only answers the
   * question "may a request name this directory"; nothing here opens, lists or
   * stats a single path. An explicit root NARROWS: when the legacy row or the
   * environment names one, the permitted set is that root alone.
   * @param {{ config?: Record<string, unknown>, env?: Record<string, string | undefined>,
   *   home?: string, cwd?: string, userDirs?: string }} [options]
   * @returns {Array<{path: string, origin: 'config' | 'env' | 'workspace'}>}
   */
  function allowedArtifactRoots(options = {}) {
    const legacy = options.config && typeof options.config === 'object' && !Array.isArray(options.config)
      ? options.config
      : {}
    const env = options.env ?? hookEnv
    const explicit = explicitArtifactRoot(legacy, env)
    if (explicit !== undefined) {
      return isSaneRootPath(explicit)
        ? [{ path: explicit, origin: explicit === (typeof legacy[ARTIFACT_ROOT_CONFIG_KEY] === 'string'
          ? legacy[ARTIFACT_ROOT_CONFIG_KEY].trim()
          : undefined) ? ARTIFACT_ORIGIN_CONFIG : ARTIFACT_ORIGIN_ENV }]
        : []
    }
    return artifactRootCandidates(options).map(path => ({ path, origin: ARTIFACT_ORIGIN_WORKSPACE }))
  }

  /**
   * The permitted roots including the one host fact that costs a file: the XDG
   * `user-dirs.dirs` line that says where the localized Documents directory is.
   * The same bounded read (regular non-symlink file, <= 16 KiB) runs at most
   * once per activation, and it is not a scan.
   * @param {{ config?: Record<string, unknown>, env?: Record<string, string | undefined>,
   *   home?: string, cwd?: string, userDirs?: string | undefined }} [options]
   * @returns {Promise<Array<{path: string, origin: string}>>}
   */
  async function permittedArtifactRoots(options = {}) {
    const legacy = options.config && typeof options.config === 'object' && !Array.isArray(options.config)
      ? options.config
      : {}
    const env = options.env ?? hookEnv
    const home = isSaneRootPath(options.home) ? options.home : homedir()
    // With an explicit root there is nothing to derive, so no file is read at all.
    const skipDerivation = explicitArtifactRoot(legacy, env) !== undefined
    const userDirs = options.userDirs !== undefined
      ? options.userDirs
      : skipDerivation ? '' : await readUserDirsText(home)
    return allowedArtifactRoots({ ...options, config: legacy, env, home, userDirs })
  }

  /**
   * Wrap a roots computation so the derivation runs at most once and every later
   * request reads the same array.
   * @param {() => Promise<Array<{path: string, origin: string}>>} compute
   * @returns {() => Promise<Array<{path: string, origin: string}>>}
   */
  function rootsOnce(compute) {
    let cached = null
    return async () => {
      if (cached === null) cached = await compute()
      return cached
    }
  }

  /**
   * Read the permitted roots out of a handler option: an injected array (unit tests),
   * a cached producer (the activated routes), or the plain host facts.
   * @param {{ config?: unknown, env?: Record<string, string | undefined>,
   *   allowedRoots?: Array<{path: string}> | (() => Promise<Array<{path: string}>>) }} options
   * @returns {Promise<Array<{path: string}>>}
   */
  async function resolvePermittedRoots(options) {
    if (Array.isArray(options.allowedRoots)) return options.allowedRoots
    if (typeof options.allowedRoots === 'function') return await options.allowedRoots()
    return permittedArtifactRoots({
      config: options.config && typeof options.config === 'object' && !Array.isArray(options.config)
        ? options.config
        : {},
      env: options.env ?? hookEnv,
    })
  }

  /**
   * The two `dir` gates, run in this order and nothing else: the syntax pass with
   * NO host facts at all (dir-required / dir-invalid), then the policy pass that is
   * the only gate needing the allow-list (exact `resolve` equality, no realpath,
   * so a symlink spelled differently is refused).
   * @param {string[] | null} values - every `dir` value in the query, in order.
   * @returns {{ok: true, path: string} | {ok: false, code: string, message: string}}
   */
  function normalizeDirInput(values) {
    if (!Array.isArray(values) || values.length === 0) {
      return { ok: false, code: LOCAL_UPDATE_ERROR_DIR_REQUIRED, message: 'an explicit artifact directory is required' }
    }
    if (values.length > 1) {
      return { ok: false, code: LOCAL_UPDATE_ERROR_DIR_INVALID, message: 'exactly one artifact directory must be supplied' }
    }
    const raw = values[0]
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return { ok: false, code: LOCAL_UPDATE_ERROR_DIR_REQUIRED, message: 'an explicit artifact directory is required' }
    }
    if (!isSaneRootPath(raw)) {
      return { ok: false, code: LOCAL_UPDATE_ERROR_DIR_INVALID, message: 'the artifact directory is not a usable absolute path' }
    }
    return { ok: true, path: resolve(raw) }
  }

  /**
   * @param {string} wanted - the canonicalised request value, from `normalizeDirInput`.
   * @param {Array<{path: string}>} permitted - `allowedArtifactRoots()` output.
   * @returns {{ok: true, path: string} | {ok: false, code: string, message: string}}
   */
  function permitPath(wanted, permitted) {
    const permittedPaths = Array.isArray(permitted) ? permitted : []
    for (const entry of permittedPaths) {
      const path = typeof entry === 'string' ? entry : entry?.path
      if (typeof path !== 'string' || !isSaneRootPath(path)) continue
      if (resolve(path) === wanted) return { ok: true, path: wanted }
    }
    return { ok: false, code: LOCAL_UPDATE_ERROR_DIR_NOT_ALLOWED, message: 'that directory is not one of this host artifact roots' }
  }

  /**
   * The artifact root a request may be answered for, or a refusal.
   *
   * The kill switch is consulted before any path is examined, so an operator-disabled
   * facility cannot be woken by a well-formed request. Then `dir` must be present
   * explicitly and must be one of the permitted roots. Only a permitted directory
   * is classified with `lstat`, and a permitted directory that turns out to be missing,
   * symlinked, not a directory or unreadable is an explicit `dir-unavailable`: never a
   * silent fallback to another root.
   * @param {{ config?: Record<string, unknown>, env?: Record<string, string | undefined>,
   *   home?: string, cwd?: string, userDirs?: string, values?: string[] | null,
   *   allowedRoots?: Array<{path: string}>,
   *   warn?: (message: string) => void }} options
   * @returns {Promise<{ok: true, path: string, disabled: false}
   *   | {ok: false, status: number, code: string, message: string, disabled?: boolean}>}
   */
  async function resolveExplicitArtifactRoot(options = {}) {
    const warn = typeof options.warn === 'function' ? options.warn : () => {}
    const legacy = options.config && typeof options.config === 'object' && !Array.isArray(options.config)
      ? options.config
      : {}
    if (legacy[LATEST_CHECK_CONFIG_KEY] === false) {
      return {
        ok: false,
        status: 200,
        code: LOCAL_UPDATE_REASON_DISABLED,
        message: 'the local artifact listing is switched off',
        disabled: true,
      }
    }
    // Syntax first, with no host facts and no filesystem.
    const input = normalizeDirInput(options.values)
    if (input.ok === false) {
      warn(`listing refused (${input.code})`)
      return { ok: false, status: 400, code: input.code, message: input.message }
    }
    const permitted = await resolvePermittedRoots(options)
    const decision = permitPath(input.path, permitted)
    if (decision.ok === false) {
      const status = decision.code === LOCAL_UPDATE_ERROR_DIR_NOT_ALLOWED ? 403 : 400
      warn(`listing refused (${decision.code})`)
      return { ok: false, status, code: decision.code, message: decision.message }
    }
    const state = await checkRootDirectory(decision.path)
    if (state !== 'ok') {
      warn(`the permitted artifact root is unusable (${state}): ${decision.path}`)
      return {
        ok: false,
        status: 404,
        code: LOCAL_UPDATE_ERROR_DIR_UNAVAILABLE,
        message: 'the artifact directory is not a listable directory',
      }
    }
    return { ok: true, path: decision.path, disabled: false }
  }

  /**
   * Read one version directory's `SHA256SUMS.txt`. `null` means "no usable
   * manifest", which is a candidate fault and skips that candidate.
   * @param {string} sumsPath
   * @param {(message: string) => void} warn
   * @returns {Promise<string | null>}
   */
  async function readSumsText(sumsPath, warn) {
    try {
      const info = await lstat(sumsPath)
      if (info.isSymbolicLink() || !info.isFile()) {
        warn(`checksum manifest is not a regular file: ${sumsPath}`)
        return null
      }
      if (info.size === 0 || info.size > LATEST_SUMS_LIMIT) {
        warn(`checksum manifest has an unusable size: ${sumsPath}`)
        return null
      }
      const handle = await open(sumsPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
      try {
        const opened = await handle.stat()
        if (!opened.isFile() || opened.size === 0 || opened.size > LATEST_SUMS_LIMIT) return null
        return await handle.readFile('utf8')
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error?.code === 'ELOOP') warn(`checksum manifest is a symlink: ${sumsPath}`)
      else if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') warn(`checksum manifest is missing: ${sumsPath}`)
      else warn(`checksum manifest cannot be read: ${sumsPath}`)
      return null
    }
  }

  /**
   * The `SHA256SUMS.txt` digest recorded for one exact file name. Lines are the
   * portable `<64 hex>  <file name>` form the packaging standard mandates; a
   * leading `*` (binary mode) is tolerated, a path prefix is not.
   * @param {string} text
   * @param {string} fileName
   * @returns {string | undefined} lowercase hex digest
   */
  function expectedDigestOf(text, fileName) {
    for (const line of text.split(/\r?\n/)) {
      const match = SUMS_ENTRY_PATTERN.exec(line)
      if (match === null) continue
      if (match[2] !== fileName) continue
      return match[1].toLowerCase()
    }
    return undefined
  }

  /**
   * Which host-allowed artifact root and version directory an archive path belongs to.
   *
   * The answer is only `ok` when the path is EXACTLY
   * `<one allowed root>/v<semver>/<archivePrefix>-<the same semver>.tgz`. It is path
   * arithmetic on `path.relative` (cross-platform, no string prefix tricks), and it
   * costs no filesystem call and no directory listing.
   * @param {string} absolute - already resolved, already syntax-validated archive path.
   * @param {Array<{path: string}> | string[]} permitted - `allowedArtifactRoots()` output.
   * @returns {{ok: true, root: string, versionDir: string, version: string, fileName: string, sumsPath: string}
   *   | {ok: false, code: string, message: string}}
   */
  function classifyPreviewLocation(absolute, permitted) {
    const entries = Array.isArray(permitted) ? permitted : []
    for (const entry of entries) {
      const rootPath = typeof entry === 'string' ? entry : entry?.path
      if (typeof rootPath !== 'string' || !isSaneRootPath(rootPath)) continue
      const root = resolve(rootPath)
      const rel = relative(root, absolute)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
      const segments = rel.split(sep)
      if (segments.length !== 2) continue
      const directory = VERSION_DIR_PATTERN.exec(segments[0])
      if (directory === null) continue
      const file = ARTIFACT_FILE_PATTERN.exec(segments[1])
      if (file === null) continue
      if (directory[1] !== file[1]) continue
      const versionDir = join(root, segments[0])
      return {
        ok: true,
        root,
        versionDir,
        version: file[1],
        fileName: segments[1],
        sumsPath: join(versionDir, SUMS_FILE_NAME),
      }
    }
    return {
      ok: false,
      code: LOCAL_UPDATE_ERROR_PATH_NOT_ALLOWED,
      message: 'the archive must live in a v<version> directory of one of this host artifact roots',
    }
  }

  /**
   * The boundary the preview ROUTE enforces: root membership, version-directory layout, a
   * usable `SHA256SUMS.txt` beside the archive, and the digest that manifest records.
   * @param {string} path - the requested absolute archive path.
   * @param {string} currentVersion - the running package version.
   * @param {{ config?: Record<string, unknown>, env?: Record<string, string | undefined>,
   *   allowedRoots?: Array<{path: string}> | (() => Promise<Array<{path: string}>>),
   *   warn?: (message: string) => void }} [options]
   * @returns {Promise<{spec: string, name: string, version: string}>}
   */
  async function previewLocalUpdateWithinRoots(path, currentVersion, options = {}) {
    const warn = typeof options.warn === 'function' ? options.warn : () => {}
    const absolute = resolvePreviewPath(path)
    const location = classifyPreviewLocation(absolute, await resolvePermittedRoots(options))
    if (location.ok === false) {
      warn(`preview refused (${location.code})`)
      throw new PreviewRefusal(403, location.code, location.message)
    }
    // Both levels must be real directories of the roots this host derived — the same
    // classification the listing uses, so a symlinked hop is never followed.
    const rootState = await checkRootDirectory(location.root)
    if (rootState !== 'ok') {
      warn(`preview refused (artifact root ${rootState})`)
      throw new PreviewRefusal(404, LOCAL_UPDATE_ERROR_DIR_UNAVAILABLE, 'the artifact directory is not a usable directory')
    }
    if (await checkRootDirectory(location.versionDir) !== 'ok') {
      throw new PreviewRefusal(404, 'not-found', 'the version directory was not found')
    }
    const archive = await readArchiveFile(absolute)
    const sumsText = await readSumsText(location.sumsPath, warn)
    if (sumsText === null) {
      throw new PreviewRefusal(422, LOCAL_UPDATE_ERROR_SUMS_MISSING,
        'the version directory carries no usable SHA256SUMS.txt for this archive')
    }
    const expected = expectedDigestOf(sumsText, location.fileName)
    if (expected === undefined) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'SHA256SUMS.txt records no digest for this archive')
    }
    const actual = createHash('sha256').update(archive).digest('hex')
    if (actual !== expected) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the archive digest does not match SHA256SUMS.txt')
    }
    const manifest = await readArchiveManifest(archive)
    const identity = validateArchiveIdentity(manifest, currentVersion)
    return { spec: `file:${absolute}`, name: identity.name, version: identity.version }
  }

  async function collectVersionCandidates(root, warn, limits = {}) {
    const maxEntries = limits.maxEntries ?? LATEST_MAX_ENTRIES
    const maxVersionDirs = limits.maxVersionDirs ?? LATEST_MAX_VERSION_DIRS
    const maxCandidates = limits.maxCandidates ?? LATEST_MAX_CANDIDATES
    if (!isSaneRootPath(root)) return null
    // Validated here as well as by `resolveExplicitArtifactRoot`, so a direct
    // caller gets the same guarantee: a symlinked or non-directory root is
    // refused rather than followed.
    const rootState = await checkRootDirectory(root)
    if (rootState !== 'ok') {
      warn(`artifact root is unusable (${rootState}): ${root}`)
      return null
    }

    let entries
    let truncated = false
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        warn('artifact root disappeared before it could be listed')
        return null
      }
      throw new LatestFailure('root-unreadable', 'artifact root cannot be listed')
    }
    if (entries.length > maxEntries) {
      warn('artifact root holds more entries than the scan lists')
      truncated = true
    }

    const versionDirs = []
    for (const entry of entries.slice(0, maxEntries)) {
      if (versionDirs.length >= maxVersionDirs) {
        warn('artifact root holds more version directories than the scan covers')
        truncated = true
        break
      }
      const match = VERSION_DIR_PATTERN.exec(entry.name)
      if (match === null) continue
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        warn(`skipped ${entry.name}: a version directory must be a real directory`)
        continue
      }
      versionDirs.push({ version: match[1], path: join(root, entry.name) })
    }

    const candidates = []
    for (const directory of versionDirs) {
      let files
      try {
        files = await readdir(directory.path, { withFileTypes: true })
      } catch {
        warn(`skipped ${directory.path}: cannot be listed`)
        continue
      }
      if (files.length > maxEntries) {
        warn(`skipped late entries of ${directory.path}: too many files`)
        truncated = true
      }
      for (const entry of files.slice(0, maxEntries)) {
        const match = ARTIFACT_FILE_PATTERN.exec(entry.name)
        if (match === null) continue
        if (match[1] !== directory.version) {
          warn(`skipped ${entry.name}: its version does not match the ${directory.path} directory`)
          continue
        }
        if (!entry.isFile() || entry.isSymbolicLink()) {
          warn(`skipped ${entry.name}: not a regular file`)
          continue
        }
        const path = resolve(directory.path, entry.name)
        if (path.length > PREVIEW_PATH_LIMIT) {
          warn(`skipped ${entry.name}: path is too long`)
          continue
        }
        candidates.push({
          name: entry.name,
          version: match[1],
          parsed: parseSemver(match[1]),
          path,
          sumsPath: join(directory.path, SUMS_FILE_NAME),
        })
        if (candidates.length >= maxCandidates) {
          warn('artifact root holds more candidate archives than the scan covers')
          truncated = true
          break
        }
      }
      if (candidates.length >= maxCandidates) break
    }

    candidates.sort((a, b) => {
      const byVersion = compareSemver(b.parsed, a.parsed)
      if (byVersion !== 0) return byVersion
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
    })
    return { candidates, truncated }
  }

  /**
   * Verify one discovered candidate from bytes: the file's own SHA256 against that
   * version directory's `SHA256SUMS.txt`, then the full archive identity
   * validation, so a listed entry is exactly a file the Host has confirmed.
   * @param {{name: string, version: string, path: string, sumsPath: string}} candidate
   * @param {(message: string) => void} warn
   * @param {string | null} currentVersion - running version, or `null` to list
   *   older and equal releases as well.
   * @returns {Promise<{status: 'ok', entry: {path: string, spec: string, name: string, version: string}, reason: string | undefined, bytes: number} | {status: 'skip' | 'stop' | 'fatal', entry: undefined, reason: string | undefined, bytes: number}>}
   */
  async function verifyVersionCandidate(candidate, warn, currentVersion) {
    const sumsText = await readSumsText(candidate.sumsPath, warn)
    if (sumsText === null) return { status: 'skip', entry: undefined, reason: 'no-sums', bytes: 0 }
    const expected = expectedDigestOf(sumsText, candidate.name)
    if (expected === undefined) {
      warn(`skipped ${candidate.name}: no ${SUMS_FILE_NAME} entry for this exact file name`)
      return { status: 'skip', entry: undefined, reason: 'no-sums-entry', bytes: 0 }
    }

    let buffer
    try {
      // The shared reader: bounded size, `lstat` plus `O_NOFOLLOW` and `fstat`
      // re-check, so a swap between listing and opening is refused.
      buffer = await readArchiveFile(candidate.path)
    } catch (error) {
      if (error instanceof PreviewRefusal) {
        warn(`skipped ${candidate.name}: ${error.code}`)
        return { status: 'skip', entry: undefined, reason: error.code, bytes: 0 }
      }
      return { status: 'fatal', entry: undefined, reason: 'scan-failed', bytes: 0 }
    }
    const bytes = buffer.length

    const actual = createHash('sha256').update(buffer).digest('hex')
    if (actual !== expected) {
      warn(`skipped ${candidate.name}: checksum does not match its ${SUMS_FILE_NAME} entry`)
      return { status: 'skip', entry: undefined, reason: 'digest-mismatch', bytes }
    }

    let preview
    try {
      // Full identity validation on a fresh open, so neither route can offer
      // something the other would refuse.
      preview = await inspectLocalUpdateArchive(candidate.path, currentVersion)
    } catch (error) {
      if (error instanceof PreviewRefusal) {
        warn(`skipped ${candidate.name}: ${error.code}`)
        // Descending order: once a candidate is not newer, nothing below can be.
        const stop = currentVersion !== null && (error.code === 'not-newer' || error.code === 'invalid-version')
        return { status: stop ? 'stop' : 'skip', entry: undefined, reason: error.code, bytes }
      }
      return { status: 'fatal', entry: undefined, reason: 'scan-failed', bytes }
    }

    if (preview.name !== packageName
      || preview.version !== candidate.version
      || preview.spec !== `file:${candidate.path}`) {
      warn(`skipped ${candidate.name}: preview identity does not match its path`)
      return { status: 'skip', entry: undefined, reason: 'identity-mismatch', bytes }
    }
    return {
      status: 'ok',
      reason: undefined,
      bytes,
      entry: {
        path: candidate.path,
        spec: preview.spec,
        name: preview.name,
        version: preview.version,
      },
    }
  }

  /**
   * Find the newest trustworthy local update archive under one trusted root.
   * No route calls this any more — the listing answers `latest` from its own
   * single walk — but it stays as the reference form of the strictly-newer rule.
   * @param {string} root - trusted absolute artifact root, never request input.
   * @param {string} currentVersion - running package version.
   * @param {{ warn?: (message: string) => void }} [options]
   * @returns {Promise<{path: string, spec: string, name: string, version: string} | null>}
   */
  async function latestLocalUpdate(root, currentVersion, options = {}) {
    const warn = typeof options.warn === 'function' ? options.warn : () => {}
    if (!isValidSemver(currentVersion)) {
      throw new LatestFailure('unknown-version', 'cannot determine the running package version')
    }
    const collected = await collectVersionCandidates(root, warn)
    if (collected === null) return null
    const { candidates } = collected

    let readBytes = 0
    let validations = 0
    for (const candidate of candidates) {
      if (validations >= LATEST_MAX_VALIDATIONS) {
        warn('candidate budget reached before a trustworthy archive was found')
        break
      }
      if (readBytes >= LATEST_TOTAL_READ_LIMIT) {
        warn('read budget reached before a trustworthy archive was found')
        break
      }
      validations += 1
      const outcome = await verifyVersionCandidate(candidate, warn, currentVersion)
      readBytes += outcome.bytes
      if (outcome.status === 'fatal') throw new LatestFailure(outcome.reason, 'artifact scan failed')
      if (outcome.status === 'stop') break
      if (outcome.status === 'ok') return outcome.entry
    }
    return null
  }

  /**
   * The complete update-source list of one trusted root, newest first.
   * @param {string} root - trusted absolute artifact root, never request input.
   * @param {string} currentVersion - running package version.
   * @param {{ warn?: (message: string) => void }} [options]
   * @returns {Promise<{versions: Array<{path: string, spec: string, name: string, version: string}>, truncated: boolean}>}
   */
  async function versionsLocalUpdate(root, currentVersion, options = {}) {
    const warn = typeof options.warn === 'function' ? options.warn : () => {}
    if (!isValidSemver(currentVersion)) {
      throw new LatestFailure('unknown-version', 'cannot determine the running package version')
    }
    const collected = await collectVersionCandidates(root, warn, {
      maxEntries: VERSIONS_MAX_ENTRIES,
      maxVersionDirs: VERSIONS_MAX_VERSION_DIRS,
      maxCandidates: VERSIONS_MAX_CANDIDATES,
    })
    if (collected === null) return { versions: [], truncated: false }
    const { candidates } = collected
    let truncated = collected.truncated

    const versions = []
    let readBytes = 0
    let validations = 0
    for (const candidate of candidates) {
      if (validations >= VERSIONS_MAX_VALIDATIONS) {
        warn('candidate budget reached; the version list may be incomplete')
        truncated = true
        break
      }
      if (readBytes >= VERSIONS_TOTAL_READ_LIMIT) {
        warn('read budget reached; the version list may be incomplete')
        truncated = true
        break
      }
      validations += 1
      // `null` current version: verify the identity of every release, never the
      // upgrade direction. The newer-than-running rule still guards preview.
      const outcome = await verifyVersionCandidate(candidate, warn, null)
      readBytes += outcome.bytes
      if (outcome.status === 'fatal') throw new LatestFailure(outcome.reason, 'artifact scan failed')
      if (outcome.status === 'ok') versions.push(outcome.entry)
    }
    return { versions, truncated }
  }

  /**
   * The newest entry of a verified listing: the highest version strictly newer than
   * the running one, or `null`.
   * @param {Array<{version: string}>} versions
   * @param {string} currentVersion
   * @returns {{version: string} | null}
   */
  function newestEntry(versions, currentVersion) {
    const current = parseSemver(currentVersion)
    if (current === undefined || !Array.isArray(versions)) return null
    for (const entry of versions) {
      const parsed = parseSemver(entry?.version)
      if (parsed !== undefined && compareSemver(parsed, current) > 0) return entry
    }
    return null
  }

  /**
   * Build one versions response body. `source.path` is the permitted directory the list
   * came from, or `null` when nothing was walked; `reason` is null for a real listing
   * and `'disabled'` for a kill-switch answer.
   * @param {string | null} path
   * @param {string} currentVersion
   * @param {{versions: Array<object>, truncated: boolean}} listing
   * @param {{latest?: object | null, reason?: string | null}} [extras]
   */
  function versionsPayload(path, currentVersion, listing, extras = {}) {
    return {
      source: { kind: UPDATE_SOURCE_KIND, path },
      currentVersion,
      latest: extras.latest === undefined ? null : extras.latest,
      versions: listing.versions,
      truncated: listing.truncated,
      reason: extras.reason === undefined ? null : extras.reason,
    }
  }

  /**
   * Answer the retired newest-artifact GET: fence, then a flat 410
   * `{ error: 'retired' }` for every method, with no directory access behind it.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   */
  async function handleLocalUpdateLatest(ctx, req, res, peer) {
    if (!ownerFence(res, peer)) return
    sendPreviewJson(res, 410, {
      error: LOCAL_UPDATE_ERROR_RETIRED,
      message: 'the implicit newest-artifact check is retired; list one explicit artifact directory instead',
    })
  }

  /**
   * Answer one current-version metadata GET: what a page needs to label rows and to
   * offer an explicit directory source, computed with no artifact-directory access.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{ config: unknown, currentVersion: string | undefined,
   *   env?: Record<string, string | undefined>,
   *   allowedRoots?: Array<{path: string}> | (() => Promise<Array<{path: string}>>),
   *   warn?: (message: string) => void }} options
   */
  async function handleLocalUpdateMetadata(ctx, req, res, peer, options) {
    if (!ownerFence(res, peer)) return
    if (req.method !== 'GET') {
      res.statusCode = 405
      res.setHeader('Allow', 'GET')
      res.end()
      return
    }
    try {
      const legacy = options.config && typeof options.config === 'object' && !Array.isArray(options.config)
        ? options.config
        : {}
      if (!isValidSemver(options.currentVersion)) {
        throw new LatestFailure('unknown-version', 'cannot determine the running package version')
      }
      sendPreviewJson(res, 200, {
        package: packageName,
        currentVersion: options.currentVersion,
        discovery: LOCAL_UPDATE_DISCOVERY,
        localUpdateCheck: legacy[LATEST_CHECK_CONFIG_KEY] !== false,
        allowedRoots: await resolvePermittedRoots({ config: legacy, env: options.env ?? hookEnv, allowedRoots: options.allowedRoots }),
      })
    } catch (error) {
      const message = error instanceof LatestFailure
        ? error.message
        : 'local update metadata unavailable'
      sendPreviewJson(res, 500, { error: LOCAL_UPDATE_ERROR_METADATA_FAILED, message })
    }
  }

  /**
   * Answer one explicit-directory listing GET. The owner fence runs before
   * the method check, and the method check runs before any path is examined, so an
   * untrusted request never reaches the filesystem. This route has no default root:
   * `dir` must be supplied explicitly, must be one of this host's own artifact roots,
   * and a refusal costs no filesystem call at all.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{ config: unknown, currentVersion: string | undefined,
   *   env?: Record<string, string | undefined>,
   *   allowedRoots?: Array<{path: string}> | (() => Promise<Array<{path: string}>>),
   *   warn?: (message: string) => void }} options
   */
  async function handleLocalUpdateVersions(ctx, req, res, peer, options) {
    if (!ownerFence(res, peer)) return
    if (req.method !== 'GET') {
      res.statusCode = 405
      res.setHeader('Allow', 'GET')
      res.end()
      return
    }
    const warn = typeof options.warn === 'function' ? options.warn : () => {}
    try {
      const legacy = options.config && typeof options.config === 'object' && !Array.isArray(options.config)
        ? options.config
        : {}
      // The response always names the running version, including the kill-switch
      // answer, so a version this Host cannot read is an internal failure here and
      // never an empty string handed to the page.
      if (!isValidSemver(options.currentVersion)) {
        throw new LatestFailure('unknown-version', 'cannot determine the running package version')
      }
      let values = null
      try {
        values = new URL(req.url ?? localUpdateVersionsPath, 'http://dsh.invalid').searchParams
          .getAll(LOCAL_UPDATE_DIR_PARAM)
      } catch {
        values = []
      }
      const root = await resolveExplicitArtifactRoot({
        config: legacy,
        env: options.env ?? hookEnv,
        allowedRoots: options.allowedRoots,
        values,
        warn,
      })
      if (root.ok === false) {
        if (root.disabled === true) {
          sendPreviewJson(res, 200, versionsPayload(null, options.currentVersion,
            { versions: [], truncated: false }, { reason: LOCAL_UPDATE_REASON_DISABLED }))
          return
        }
        sendPreviewJson(res, root.status, { error: root.code, message: root.message })
        return
      }
      const listing = await versionsLocalUpdate(root.path, options.currentVersion, { warn })
      sendPreviewJson(res, 200, versionsPayload(root.path, options.currentVersion, listing, {
        latest: newestEntry(listing.versions, options.currentVersion),
      }))
    } catch (error) {
      const message = error instanceof LatestFailure
        ? error.message
        : 'local update version listing failed'
      sendPreviewJson(res, 500, { error: LOCAL_UPDATE_ERROR_VERSIONS_FAILED, message })
    }
  }

  // =====================================================================
  // Update-source persistence: one reviewed JSON file per package, fixed path
  // =====================================================================

  /**
   * Whether a string carries a character the source contract refuses outright:
   * C0 controls, DEL and the C1 block — the config validator's exact rule.
   * @param {string} text
   * @returns {boolean}
   */
  function sourceEntryHasControlCharacter(text) {
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true
    }
    return false
  }

  /**
   * Classify one update-source entry into the three stored shapes and its
   * canonical dedup key, exactly the located config contract plus the one
   * documented normalization: an absolute local path (plain spaces legal,
   * kept verbatim), an https archive address (no credentials, no query, no
   * fragment, no whitespace, kept verbatim), or a GitHub repository named as
   * a bare `owner/repo` slug or as the plain repository URL — both stored as
   * the lowercased slug. Nothing is fetched, opened or resolved here.
   * @param {unknown} entry
   * @param {string} label - the entry's 1-based position in the list.
   * @returns {{text: string, key: string}} the stored text and the dedup key.
   * @throws {PreviewRefusal} 400 source-list-invalid on any unusable entry.
   */
  function classifySourceEntry(entry, label) {
    const refuse = () => new PreviewRefusal(400, LOCAL_UPDATE_ERROR_SOURCES_INVALID,
      `source ${label} is not a usable absolute path, https address or GitHub owner/repo`)
    if (typeof entry !== 'string') throw refuse()
    if (entry.length === 0 || entry.length > SOURCE_ITEM_MAX_LENGTH) throw refuse()
    if (sourceEntryHasControlCharacter(entry)) throw refuse()
    if (entry.startsWith('/')) return { text: entry, key: entry }
    if (entry.startsWith('https://')) {
      if (entry.length > SOURCE_URL_MAX_LENGTH) throw refuse()
      if (/\s/.test(entry) || entry.includes('@') || entry.includes('?') || entry.includes('#')) throw refuse()
      let url
      try {
        url = new URL(entry)
      } catch {
        throw refuse()
      }
      if (url.protocol !== 'https:' || url.hostname === '') throw refuse()
      // An https text whose authority is empty (`https:///x.tgz`) is silently
      // re-homed by the URL parser (href becomes `https://x.tgz/`); the typed
      // address names no origin at all, so it is obviously invalid here.
      if (entry.slice('https://'.length).startsWith('/')) throw refuse()
      const plain = SOURCE_GITHUB_REPO_URL_PATTERN.exec(entry)
      if (plain !== null && SOURCE_REPO_PART_PATTERN.test(plain[1]) && SOURCE_REPO_PART_PATTERN.test(plain[2])) {
        const slug = `${plain[1]}/${plain[2]}`.toLowerCase()
        return { text: slug, key: slug }
      }
      return { text: entry, key: entry }
    }
    if (SOURCE_SCHEME_PATTERN.test(entry)) throw refuse()
    const parts = entry.split('/')
    if (parts.length === 2 && parts.every((part) => SOURCE_REPO_PART_PATTERN.test(part))) {
      const slug = entry.toLowerCase()
      return { text: slug, key: slug }
    }
    throw refuse()
  }

  /**
   * Validate and normalize one update-source list: at most twenty entries, each
   * classified by the contract, de-duplicated on the canonical key with the
   * first occurrence's stored text, order preserved.
   * @param {unknown} value
   * @returns {string[]}
   * @throws {PreviewRefusal} 400 source-list-invalid.
   */
  function normalizeSourceItems(value) {
    if (!Array.isArray(value)) {
      throw new PreviewRefusal(400, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source list must be an array of source entries')
    }
    if (value.length > SOURCES_STORE_MAX_ITEMS) {
      throw new PreviewRefusal(400, LOCAL_UPDATE_ERROR_SOURCES_INVALID,
        `the source list holds more than the ${SOURCES_STORE_MAX_ITEMS} entries one source file accepts`)
    }
    const seen = new Set()
    const items = []
    for (let index = 0; index < value.length; index += 1) {
      const classified = classifySourceEntry(value[index], String(index + 1))
      if (seen.has(classified.key)) continue
      seen.add(classified.key)
      items.push(classified.text)
    }
    return items
  }

  /**
   * Parse and validate one stored document: exactly
   * `{"version":1,"items":[...]}` — no NUL byte, no BOM, no unknown keys, and
   * every entry judged by the same contract a request uses. A stored document
   * that fails here is an explicit refusal wherever it is read; it is never
   * repaired, defaulted or overwritten.
   * @param {Buffer} raw
   * @returns {string[]}
   * @throws {PreviewRefusal} 500 source-list-invalid.
   */
  function parseSourcesStoreDocument(raw) {
    const refuse = () => new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store is not a usable source document')
    if (!Buffer.isBuffer(raw) || raw.length === 0 || raw.length > SOURCES_STORE_MAX_BYTES) throw refuse()
    if (raw.includes(0)) throw refuse()
    const text = raw.toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) throw refuse()
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw refuse()
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw refuse()
    const keys = Object.keys(parsed)
    if (keys.length !== 2 || !keys.includes('version') || !keys.includes('items')) throw refuse()
    if (typeof parsed.version !== 'number' || parsed.version !== UPDATE_SOURCES_SCHEMA_VERSION) throw refuse()
    try {
      return normalizeSourceItems(parsed.items)
    } catch (error) {
      if (error instanceof PreviewRefusal) {
        throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store holds an entry the contract refuses')
      }
      throw error
    }
  }

  /**
   * Read the persisted source file WITHOUT creating anything. A missing file is
   * the ordinary initial state; anything else that exists must be a bounded,
   * regular, non-symlink document — a symlinked hop is refused, never followed.
   * @returns {Promise<{state: 'missing'} | {state: 'ok', revision: string, items: string[]}>}
   * @throws {PreviewRefusal} 500 source-list-invalid / source-list-unavailable.
   */
  async function readSourcesStore() {
    let before
    try {
      before = await lstat(sourcesStorePath)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { state: 'missing' }
      if (error?.code === 'ELOOP') {
        throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store is not a regular file')
      }
      throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source store cannot be examined')
    }
    if (before.isSymbolicLink() || !before.isFile()) {
      throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store is not a regular file')
    }
    if (before.size === 0 || before.size > SOURCES_STORE_MAX_BYTES) {
      throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store has an unusable size')
    }
    let handle
    try {
      handle = await open(sourcesStorePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { state: 'missing' }
      if (error?.code === 'ELOOP') {
        throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store is not a regular file')
      }
      throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source store cannot be read')
    }
    let raw
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.size === 0 || opened.size > SOURCES_STORE_MAX_BYTES) {
        throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store is not a bounded regular file')
      }
      raw = await handle.readFile()
      if (raw.length === 0 || raw.length > SOURCES_STORE_MAX_BYTES) {
        throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the source store has an unusable size')
      }
    } finally {
      await handle.close()
    }
    const revision = createHash('sha256').update(raw).digest('hex')
    return { state: 'ok', revision, items: parseSourcesStoreDocument(raw) }
  }

  /**
   * Prepare the fixed state directories for a write: created 0700 level by
   * level, a symlink or non-directory at any level is refused (never followed),
   * a loose mode on an existing directory is tightened. A GET never calls this.
   * @returns {Promise<void>}
   * @throws {PreviewRefusal} 500 source-list-unavailable.
   */
  async function ensureSourcesStateDir() {
    const levels = [updaterStateHome, join(updaterStateHome, UPDATER_STATE_DIR_NAME), sourcesStateDir]
    for (const directory of levels) {
      let info
      try {
        info = await lstat(directory)
      } catch (error) {
        if (error?.code === 'ENOENT') {
          try {
            await mkdir(directory, { recursive: false, mode: 0o700 })
            continue
          } catch (mkdirError) {
            if (mkdirError?.code !== 'EEXIST') {
              throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source state directory cannot be prepared')
            }
            try {
              info = await lstat(directory)
            } catch {
              throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source state directory cannot be prepared')
            }
          }
        } else if (error?.code === 'ELOOP') {
          throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source state path is not a directory of this plugin')
        } else {
          throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source state directory cannot be prepared')
        }
      }
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source state path is not a directory of this plugin')
      }
      if ((info.mode & 0o077) !== 0) {
        try {
          await chmod(directory, 0o700)
        } catch {
          throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source state directory permissions could not be tightened')
        }
      }
    }
  }

  /**
   * Write the new document to a fresh private temporary file in the same
   * directory (O_EXCL, O_NOFOLLOW, 0600) and read it back once, so a commit
   * replaces only bytes this process wrote and verified.
   * @param {Buffer} document
   * @returns {Promise<string>} the temporary path, not yet committed.
   * @throws {PreviewRefusal} 500 source-list-unavailable.
   */
  async function writeSourcesTempFile(document) {
    const tempPath = join(sourcesStateDir, `.update-sources-${randomBytes(12).toString('hex')}.tmp`)
    try {
      const handle = await open(tempPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL
        | (fsConstants.O_NOFOLLOW ?? 0), 0o600)
      try {
        await handle.writeFile(document)
      } finally {
        await handle.close()
      }
    } catch {
      await rm(tempPath, { force: true }).catch(() => {})
      throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source store could not be written')
    }
    try {
      const verify = await open(tempPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
      let verified = false
      try {
        const opened = await verify.stat()
        const readBack = await verify.readFile()
        verified = opened.isFile() && opened.size === document.length && readBack.equals(document)
      } finally {
        await verify.close()
      }
      if (!verified) throw new Error('temporary source store verification failed')
    } catch {
      await rm(tempPath, { force: true }).catch(() => {})
      throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source store could not be written')
    }
    return tempPath
  }

  /**
   * One compare-and-write against the persisted file, serialized with every
   * other write of this Host: the current document is re-read and its revision
   * re-compared inside the same critical section, a create commits through
   * `link` (no-clobber), a replace through `rename` (atomic), and any failure
   * leaves the previous file exactly as it was.
   * @param {string} baseRevision - the revision the caller read, or `missing`.
   * @param {string[]} items - the already-normalized source list.
   * @returns {Promise<{exists: true, revision: string, items: string[]}>}
   * @throws {PreviewRefusal} 409 conflict, 500 invalid or unavailable.
   */
  async function commitSourcesStore(baseRevision, items) {
    const document = Buffer.from(
      `${JSON.stringify({ version: UPDATE_SOURCES_SCHEMA_VERSION, items }, null, 2)}\n`,
      'utf8',
    )
    if (document.length > SOURCES_STORE_MAX_BYTES) {
      throw new PreviewRefusal(400, LOCAL_UPDATE_ERROR_SOURCES_INVALID, 'the normalized source document exceeds the stored size bound')
    }
    const revision = createHash('sha256').update(document).digest('hex')
    const conflict = () => new PreviewRefusal(409, LOCAL_UPDATE_ERROR_SOURCES_CONFLICT,
      'the source list changed since it was read; read it again and reapply the edit')
    const current = await readSourcesStore()
    if (current.state === 'ok') {
      if (baseRevision !== current.revision) throw conflict()
    } else if (baseRevision !== SOURCES_STORE_REVISION_MISSING) {
      throw conflict()
    }
    await ensureSourcesStateDir()
    const tempPath = await writeSourcesTempFile(document)
    let tempGone = false
    try {
      if (current.state === 'missing') {
        try {
          await link(tempPath, sourcesStorePath)
        } catch (error) {
          if (error?.code === 'EEXIST') throw conflict()
          throw new PreviewRefusal(500, LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, 'the source store could not be put in place')
        }
        // The committed file and the temporary link share one inode now.
        await rm(tempPath, { force: true }).catch(() => {})
        tempGone = true
      } else {
        await rename(tempPath, sourcesStorePath)
        tempGone = true
      }
    } finally {
      if (!tempGone) await rm(tempPath, { force: true }).catch(() => {})
    }
    return { exists: true, revision, items }
  }

  /**
   * Enqueue one write on the per-instance chain, so overlapping PUTs serialize
   * and a later write always re-compares against what an earlier one committed.
   * @param {() => Promise<object>} task
   * @returns {Promise<object>}
   */
  function enqueueSourcesWrite(task) {
    const run = sourcesWriteChain.then(task, task)
    sourcesWriteChain = run.then(() => {}, () => {})
    return run
  }

  /**
   * The one GET/PUT answer shape: the package identity, whether a persisted
   * file exists, its opaque revision — the SHA256 of the exact stored bytes, or
   * the literal `missing` — and the source list: the file's own, or the
   * deployment config's legal default sources when nothing is persisted.
   * @param {{state: string, revision?: string, items?: string[]}} store
   */
  function sourcesEnvelope(store) {
    if (store.state === 'ok') {
      return { package: packageName, exists: true, revision: store.revision, items: store.items }
    }
    return {
      package: packageName,
      exists: false,
      revision: SOURCES_STORE_REVISION_MISSING,
      items: [...config.sources],
    }
  }

  /**
   * Read one bounded JSON request body for the sources route: the same
   * streaming-cap discipline as the preview bodies but bounded by the stored
   * file ceiling, shaped exactly `{ baseRevision: string, items: string[] }`,
   * with the revision either the literal `missing` or 64 lowercase hex digits.
   * @param {import('node:http').IncomingMessage} req
   * @returns {Promise<{baseRevision: string, items: unknown}>}
   * @throws {PreviewRefusal} 400 source-list-invalid on any unusable body.
   */
  async function readSourcesBody(req) {
    const invalid = () => new PreviewRefusal(400, LOCAL_UPDATE_ERROR_SOURCES_INVALID,
      'the request body must be exactly { baseRevision: string, items: string[] }')
    const declared = req.headers?.['content-length']
    if (declared !== undefined && Number(declared) > SOURCES_STORE_MAX_BYTES) throw invalid()
    if (typeof req[Symbol.asyncIterator] !== 'function') throw invalid()
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += bytes.length
      if (total > SOURCES_STORE_MAX_BYTES) throw invalid()
      chunks.push(bytes)
    }
    if (total === 0) throw invalid()
    let parsed
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw invalid()
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid()
    const keys = Object.keys(parsed)
    if (keys.length !== 2 || !keys.includes('baseRevision') || !keys.includes('items')) throw invalid()
    const baseRevision = parsed.baseRevision
    if (typeof baseRevision !== 'string'
      || (baseRevision !== SOURCES_STORE_REVISION_MISSING && !SOURCES_STORE_REVISION_PATTERN.test(baseRevision))) {
      throw invalid()
    }
    return { baseRevision, items: parsed.items }
  }

  /**
   * Answer one update-source GET/PUT. The owner fence runs before the method
   * check, the content type, the body and any filesystem access. GET is
   * read-only and never creates; PUT is a revision-gated compare-and-write
   * that answers only after the commit succeeded. A 409 tells the page to
   * re-read and reapply — never a blind overwrite.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   */
  async function handleLocalUpdateSources(ctx, req, res, peer) {
    if (!ownerFence(res, peer)) return
    if (req.method === 'GET') {
      try {
        sendPreviewJson(res, 200, sourcesEnvelope(await readSourcesStore()))
      } catch (error) {
        if (error instanceof PreviewRefusal) {
          sendPreviewJson(res, error.status, { error: error.code, message: error.message })
          return
        }
        sendPreviewJson(res, 500, { error: LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, message: 'the source store cannot be read' })
      }
      return
    }
    if (req.method === 'PUT') {
      const contentType = req.headers?.['content-type']
      if (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
        sendPreviewJson(res, 415, { error: 'unsupported-media-type', message: 'Content-Type must be application/json' })
        return
      }
      try {
        const body = await readSourcesBody(req)
        const items = normalizeSourceItems(body.items)
        const store = await enqueueSourcesWrite(() => commitSourcesStore(body.baseRevision, items))
        sendPreviewJson(res, 200, sourcesEnvelope({ state: 'ok', revision: store.revision, items: store.items }))
      } catch (error) {
        if (error instanceof PreviewRefusal) {
          sendPreviewJson(res, error.status, { error: error.code, message: error.message })
          return
        }
        sendPreviewJson(res, 500, { error: LOCAL_UPDATE_ERROR_SOURCES_UNAVAILABLE, message: 'the source list could not be saved' })
      }
      return
    }
    res.statusCode = 405
    res.setHeader('Allow', 'GET, PUT')
    res.end()
  }

  // =====================================================================
  // Remote-update transport and preview: bounded https into private staging
  // =====================================================================

  /** Refuse anything that is not a plain IPv4 or IPv6 address. */
  function addressGroups(ip) {  const text = ip.toLowerCase().trim().replace(/^\[|\]$/g, '')
    if (text.includes('%')) return null
    const embedded = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
    let tail = null
    let body = text
    if (embedded !== null) {
      const octets = embedded.slice(1).map(Number)
      if (octets.some((part) => part > 255)) return null
      tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
      body = text.slice(0, embedded.index)
    }
    if (body.includes('.')) return null
    const halves = body.split('::')
    if (halves.length > 2) return null
    const head = halves[0] === '' ? [] : halves[0].split(':')
    const last = halves.length === 2
      ? (halves[1] === '' ? [] : halves[1].split(':'))
      : []
    if ([...head, ...last].some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
    const parsedHead = head.map((group) => Number.parseInt(group, 16))
    const parsedLast = [...last, ...(tail ?? [])].map((group) => (typeof group === 'number' ? group : Number.parseInt(group, 16)))
    const missing = 8 - parsedHead.length - parsedLast.length
    if (halves.length === 1 && missing !== 0) return null
    if (missing < 0) return null
    return [...parsedHead, ...Array(missing).fill(0), ...parsedLast]
  }

  /**
   * Whether an IP literal names a private, reserved or otherwise unreachable-by-
   * design range. Used as the SSRF fence: a name that resolves to any of these is
   * refused before a socket opens, and every redirect hop is checked again.
   * @param {unknown} ip - IPv4 dotted-quad or IPv6 text form.
   * @returns {boolean} true when the address must not be contacted.
   */
  function isBlockedIpAddress(ip) {
    if (typeof ip !== 'string' || ip.length === 0) return true
    const version = isIP(ip.trim())
    if (version === 0) return true
    if (version === 4) {
      const parts = ip.trim().split('.')
      if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return true
      const [a, b, c, d] = parts.map(Number)
      return blockedIpv4Octets(a, b, c, d)
    }
    const groups = addressGroups(ip)
    if (groups === null) return true
    if (groups.every((group) => group === 0)) return true
    if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true
    const first = groups[0]
    if ((first & 0xfe00) === 0xfc00) return true
    if ((first & 0xffc0) === 0xfe80) return true
    if ((first & 0xff00) === 0xff00) return true
    if (first === 0x2002) return true
    if (first === 0x2001 && groups[1] === 0x0db8) return true
    if (groups.slice(0, 5).every((group) => group === 0) && (groups[5] === 0xffff || groups[5] === 0x0000)) {
      // An embedded IPv4 address (v4-mapped, or the deprecated v4-compatible form)
      // is judged by the IPv4 rules, never as a global v6 destination.
      return blockedIpv4Octets(groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255)
    }
    return false
  }

  /** The range test for one IPv4 address given as four octets. */
  function blockedIpv4Octets(a, b, c, d) {
    if (a === undefined || b === undefined || c === undefined || d === undefined) return true
    if (![a, b, c, d].every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) return true
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && (b === 0 || b === 168)) return true
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return true
    if (a === 203 && b === 0) return true
    if (a >= 224) return true
    return false
  }

  /**
   * The `owner/repo` a github.com path names, lowercased, or `null` when the path
   * does not start with two slug-shaped segments. Pure string arithmetic.
   * @param {string} path - an already-parsed URL pathname.
   * @returns {string | null}
   */
  function repoOfReleasePath(path) {
    const match = /^\/([A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100})\//.exec(path)
    return match === null ? null : match[1].toLowerCase()
  }

  /**
   * Validate one remote address against the policy and return the pieces the fetch
   * and the response need. Only the origin and pathname are ever returned for
   * display: a query string can hold a signature or an access credential and is
   * never echoed. A `github.com` address in release-asset form must also name a
   * repository on the configured allow-list (empty list = nothing allowed).
   * @param {string} raw - the address as typed, or a redirect target.
   * @param {{hosts: string[], repos?: string[], isRedirect?: boolean}} policy
   * @returns {{href: string, host: string, path: string}}
   */
  function classifyRemoteUrl(raw, policy) {
    const invalid = (reason) => new PreviewRefusal(400, 'invalid-url', reason)
    if (typeof raw !== 'string') throw invalid('the address must be a string')
    const text = raw.trim()
    if (text.length === 0 || text.length > REMOTE_URL_LIMIT) {
      throw invalid('the address must be non-empty and within the length limit')
    }
    if (/[\u0000-\u001f\u007f\s]/.test(text)) throw invalid('the address must not contain control characters or spaces')
    let url
    try {
      url = new URL(text)
    } catch {
      throw invalid('the address is not a URL')
    }
    if (url.protocol !== 'https:') throw invalid('only an https address is accepted')
    const authority = text.slice(text.indexOf('://') + 3).split(/[/?#]/)[0]
    if (authority.includes('@')) throw invalid('the address must not carry access information')
    if (url.port !== '' && url.port !== '443') throw invalid('only the default https port is accepted')
    const host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
    if (host === '') throw invalid('the address names no host')
    if (isIP(host) !== 0) throw invalid('a bare IP address is not accepted; name the host')
    if (LOCAL_ONLY_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) throw invalid('the host name is not usable here')
    const allowed = Array.isArray(policy?.hosts) ? policy.hosts : []
    if (!allowed.includes(host)) throw invalid('the host is not in the configured remote allowlist')
    const path = url.pathname
    const repoSet = Array.isArray(policy?.repos) ? policy.repos : []
    const gateRepo = () => {
      if (host !== GITHUB_RELEASE_HOST) return
      const repo = repoOfReleasePath(path)
      if (repo !== null && !repoSet.includes(repo)) {
        throw new PreviewRefusal(403, 'repo-not-allowed', 'that repository is not on the configured remote target allowlist')
      }
    }
    if (policy?.isRedirect === true) {
      gateRepo()
      return { href: `${url.origin}${path}${url.search}`, host, path }
    }
    if (policy?.requireArchiveName !== false && !TARBALL_NAME.test(path)) {
      if (host === 'github.com' && GITHUB_PAGE_SHAPE.test(path)) {
        throw new PreviewRefusal(400, 'unsupported-form', 'paste the exact release asset download link, not the repository or release page')
      }
      throw invalid('the archive name must end in .tgz or .tar.gz')
    }
    if (host === 'github.com' && !GITHUB_RELEASE_ASSET.test(path)) {
      throw new PreviewRefusal(400, 'unsupported-form', 'only a github.com release asset download link is accepted')
    }
    gateRepo()
    return { href: `${url.origin}${path}${url.search}`, host, path }
  }

  /**
   * Read the deployment config's remote keys into bounded, normalized values.
   * There is NO fallback: an empty host or repository allow-list stays empty, and
   * the capability route reports it (`no-hosts` / `no-repos`) while every network
   * route refuses.
   */
  function normalizeRemoteConfig(legacyConfig = {}, env = hookEnv) {
    const rawHosts = Array.isArray(legacyConfig?.[REMOTE_HOSTS_CONFIG_KEY]) ? legacyConfig[REMOTE_HOSTS_CONFIG_KEY] : []
    const hosts = [...new Set(rawHosts
      .filter((entry) => typeof entry === 'string' && !entry.includes('*') && !entry.includes('@'))
      .map((entry) => entry.trim().toLowerCase().replace(/^\[|\]$/g, ''))
      .filter((entry) => /^[a-z0-9][a-z0-9._-]{0,252}$/.test(entry) && entry.includes('.')))]
    const rawRepos = Array.isArray(legacyConfig?.[REMOTE_REPOS_CONFIG_KEY]) ? legacyConfig[REMOTE_REPOS_CONFIG_KEY] : []
    const repos = [...new Set(rawRepos
      .filter((entry) => typeof entry === 'string' && entry.trim().length <= RELEASES_REPO_LIMIT)
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => REPO_SLUG_PATTERN.test(entry)))]
    const maxBytes = clampNumber(legacyConfig?.[REMOTE_BYTES_CONFIG_KEY], REMOTE_MAX_BYTES_CEILING, 1024, REMOTE_MAX_BYTES_CEILING)
    const timeoutMs = clampNumber(legacyConfig?.[REMOTE_TIMEOUT_CONFIG_KEY], REMOTE_CONNECT_TIMEOUT_MS, 3000, REMOTE_TIMEOUT_CEILING_MS)
    const pins = {}
    const rawPins = legacyConfig?.[REMOTE_PINS_CONFIG_KEY]
    if (rawPins !== null && typeof rawPins === 'object' && !Array.isArray(rawPins)) {
      for (const [version, digest] of Object.entries(rawPins)) {
        if (isValidSemver(version) && typeof digest === 'string' && /^[0-9a-f]{64}$/i.test(digest.trim())) {
          pins[version] = digest.trim().toLowerCase()
        }
      }
    }
    return {
      enabled: legacyConfig?.[REMOTE_ENABLED_CONFIG_KEY] === true,
      hosts,
      configuredHosts: hosts,
      repos,
      configuredRepos: repos,
      reposProvided: rawRepos.length > 0,
      maxBytes,
      timeoutMs,
      pins,
      proxyConfigured: PROXY_ENV_KEYS.some((key) => typeof env?.[key] === 'string' && env[key].trim() !== ''),
    }
  }

  /** Clamp a config number, falling back to the default for anything unusable. */
  function clampNumber(value, fallback, floor, ceiling) {
    const numeric = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(numeric)) return fallback
    return Math.min(Math.max(Math.trunc(numeric), floor), ceiling)
  }

  /** Resolve a host name and drop every address the fence refuses. */
  async function resolveAllowedRecords(hostname) {
    const records = await dns.lookup(hostname, { all: true, verbatim: true })
    const list = Array.isArray(records) ? records : [records]
    return list
      .map((record) => (typeof record === 'string' ? { address: record } : record))
      .filter((record) => typeof record?.address === 'string')
  }

  /**
   * Build the resolver handed to the socket: it runs on every connect, so the
   * address actually contacted is one the fence accepted, and a name that answers
   * with both a public and an internal address cannot be steered to the latter.
   * @param {(hostname: string) => Promise<Array<{address: string}>>} [resolveRecords]
   * @returns {(hostname: string, options: object, callback: Function) => void}
   */
  function makeGuardedLookup(resolveRecords = resolveAllowedRecords) {
    return (hostname, options, callback) => {
      const done = (error, value, family) => {
        if (typeof options === 'function') options(error, value)
        else callback(error, value, family)
      }
      resolveAllowedGuarded(hostname, options, resolveRecords).then((result) => {
        if (result.all) done(null, result.records, undefined)
        else done(null, result.address, result.family)
      }, (error) => done(error))
    }
  }

  async function resolveAllowedGuarded(hostname, options, resolveRecords) {
    const wantAll = options === true || (options && options.all === true)
    const records = await resolveRecords(hostname)
    const allowed = records.filter((record) => !isBlockedIpAddress(record.address))
    if (allowed.length === 0) {
      const error = new Error('the host name resolves to an address this plugin will not contact')
      error.remoteCode = 'address-blocked'
      throw error
    }
    const first = allowed[0]
    return wantAll
      ? { all: true, records: allowed.map((record) => ({ address: record.address, family: isIP(record.address) })) }
      : { all: false, address: first.address, family: isIP(first.address) }
  }

  /**
   * The only request headers a caller may replace on the shared transport: the API
   * listing needs a different `accept`. Everything else is fixed, and a caller
   * cannot add access information — an `authorization`, `cookie` or `host` key here
   * is dropped, never merged, because this plugin sends no credentials anywhere.
   * @param {object | undefined} headers
   * @returns {Record<string, string>}
   */
  function safeRequestHeaders(headers) {
    const safe = {}
    if (headers === null || typeof headers !== 'object') return safe
    for (const key of ['accept', 'user-agent']) {
      const value = headers[key]
      if (typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\r\n]/.test(value)) {
        safe[key] = value
      }
    }
    return safe
  }

  /**
   * Read one https URL with a hard byte cap and a hard deadline. Redirects are
   * `manual` at the caller: this reads exactly one response. This is the module's
   * single outbound call site; the releases listing reuses it rather than opening
   * a second one.
   * @param {{href: string, maxBytes: number, timeoutMs: number, lookup?: Function,
   *   headers?: object}} request
   * @returns {Promise<{status: number, headers: object, body: Buffer}>}
   */
  function httpsTransport({ href, maxBytes, timeoutMs, lookup, headers }) {
    return new Promise((resolvePromise, rejectPromise) => {
      let url
      try {
        url = new URL(href)
      } catch {
        rejectPromise(new RemoteTransportError('unreachable'))
        return
      }
      const chunks = []
      let received = 0
      let settled = false
      let request
      const deadline = setTimeout(() => reject(new RemoteTransportError('timeout')), timeoutMs)
      const settle = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(deadline)
        fn(value)
      }
      const reject = (error) => settle(rejectPromise, error)
      const fail = (code) => {
        try {
          request?.destroy()
        } catch {
          // The socket is already gone; the answer stands.
        }
        reject(new RemoteTransportError(code))
      }
      request = https.get({
        protocol: 'https:',
        hostname: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        servername: url.hostname.toLowerCase(),
        headers: {
          accept: 'application/octet-stream',
          'accept-encoding': 'identity',
          'user-agent': 'dsh-updater-host/remote-preview',
          ...safeRequestHeaders(headers),
        },
        timeout: timeoutMs,
        ...lookup === undefined ? {} : { lookup },
      }, (response) => {
        const declared = Number(response.headers?.['content-length'])
        if (Number.isFinite(declared) && declared > maxBytes) {
          fail('too-large')
          return
        }
        response.on('data', (chunk) => {
          received += chunk.length
          if (received > maxBytes) {
            fail('too-large')
            return
          }
          chunks.push(chunk)
        })
        response.on('error', () => fail('unreachable'))
        response.on('aborted', () => fail('unreachable'))
        response.on('end', () => settle(resolvePromise, {
          status: Number(response.statusCode ?? 0),
          headers: response.headers ?? {},
          body: Buffer.concat(chunks),
        }))
      })
      request.on('timeout', () => fail('timeout'))
      request.on('error', (error) => {
        if (error?.remoteCode === 'address-blocked') {
          settle(rejectPromise, error)
          return
        }
        fail('unreachable')
      })
    })
  }

  /** Translate a transport failure into the route's stable refusal. */
  function remoteRefusal(error) {
    if (error instanceof PreviewRefusal) return error
    if (error?.remoteCode === 'too-large') {
      return new PreviewRefusal(413, 'too-large', 'the remote archive is larger than the configured limit')
    }
    if (error?.remoteCode === 'address-blocked') {
      return new PreviewRefusal(400, 'address-blocked', 'the host name resolves to an address this plugin will not contact')
    }
    return new PreviewRefusal(502, 'remote-unreachable', 'the remote archive could not be reached')
  }

  /** Name the staged archive from its verified identity and digest only. */
  function stagedArchiveName(version, sha256) {
    return `${archivePrefix}-${version}-${sha256}.tgz`
  }

  /** Create or check the private staging directory, refusing a symlink or a file. */
  async function ensureStagingDir(dir) {
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 })
    } catch {
      // Re-read below: an existing directory with tight bits is fine.
    }
    let stat
    try {
      stat = await lstat(dir)
    } catch {
      throw new PreviewRefusal(503, 'staging-unavailable', 'the staging directory cannot be prepared')
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new PreviewRefusal(503, 'staging-unavailable', 'the staging path is not a directory of this plugin')
    }
    if ((stat.mode & 0o077) !== 0) {
      try {
        await chmod(dir, 0o700)
      } catch {
        throw new PreviewRefusal(503, 'staging-unavailable', 'the staging directory permissions could not be tightened')
      }
    }
    return dir
  }

  /** Remove this plugin's own temporary downloads older than the stale window. */
  async function cleanStaleTempFiles(dir, nowMs, warn) {
    let entries
    try {
      entries = await readdir(dir)
    } catch {
      return
    }
    let scanned = 0
    for (const entry of entries) {
      if (scanned >= REMOTE_TEMP_SCAN_LIMIT) break
      scanned += 1
      if (!entry.startsWith('.part-') || !entry.endsWith('.tmp')) continue
      try {
        const stat = await lstat(join(dir, entry))
        if (!stat.isFile() || nowMs - stat.mtimeMs <= REMOTE_TEMP_STALE_MS) continue
        await rm(join(dir, entry), { force: true })
        warn?.(`removed a stale temporary download (${entry})`)
      } catch {
        // Cleanup is best effort and never fails a request.
      }
    }
  }

  /** Whether a staged archive already holds exactly these bytes. */
  async function stagedDigestMatches(path, sha256, maxBytes) {
    try {
      const stat = await lstat(path)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return false
      const buffer = await readFile(path)
      return buffer.length <= maxBytes && createHash('sha256').update(buffer).digest('hex') === sha256
    } catch {
      return false
    }
  }

  /**
   * Fetch one remote archive, stage it in this plugin's private directory, and
   * validate it with the unchanged local-preview rules. Nothing is extracted,
   * installed, or executed.
   * @param {string} rawUrl - the https address as typed.
   * @param {string} currentVersion - the running package version.
   * @param {{policy?: object, stagingDir: string, transport?: Function,
   *   resolveRecords?: Function, now?: () => number, warn?: (m: string) => void,
   *   allowProxy?: boolean}} options
   * @returns {Promise<{spec: string, name: string, version: string,
   *   source: {kind: string, host: string, path: string},
   *   archive: {filename: string, bytes: number, sha256: string, reused: boolean}}>}
   */
  async function previewRemoteUpdate(rawUrl, currentVersion, options) {
    const policy = options?.policy ?? normalizeRemoteConfig(options?.config, options?.env)
    if (policy.proxyConfigured && options?.allowProxy !== true) {
      throw new PreviewRefusal(502, 'proxy-unsupported', 'a proxy is configured on this host; the remote check does not bypass it')
    }
    if (!Array.isArray(policy.hosts) || policy.hosts.length === 0) {
      throw new PreviewRefusal(503, 'remote-disabled', 'no remote host is configured for update previews')
    }
    const stagingDir = options?.stagingDir
    if (typeof stagingDir !== 'string' || stagingDir.length === 0) {
      throw new PreviewRefusal(503, 'staging-unavailable', 'the staging directory is not configured')
    }
    const transport = options?.transport ?? httpsTransport
    const lookup = makeGuardedLookup(options?.resolveRecords ?? resolveAllowedRecords)
    const now = options?.now ?? (() => Date.now())
    const warn = options?.warn
    const downloaded = await fetchRemoteArchiveBytes(rawUrl, policy, transport, lookup, {})
    const archive = downloaded.buffer
    const sha256 = createHash('sha256').update(archive).digest('hex')
    // Read the manifest once to learn the version the staged name is built from;
    // the authoritative decision is still the on-disk validation below.
    const manifest = await readArchiveManifest(archive)
    if (manifest.name !== packageName) {
      throw new PreviewRefusal(422, 'wrong-package', `archive package must be ${packageName}`)
    }
    if (!isValidSemver(manifest.version)) {
      throw new PreviewRefusal(422, 'invalid-version', 'archive package version must be valid SemVer')
    }
    const pin = policy.pins?.[manifest.version]
    if (typeof pin === 'string' && pin !== sha256) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the archive digest does not match the digest pinned for that version')
    }
    const staged = await stageRemoteArchive({ archive, version: manifest.version, sha256, policy, stagingDir, now, warn })
    // Same-package, valid SemVer, declared bundle, strictly newer — re-read from
    // disk, exactly as the local preview route validates a caller-named archive.
    let verified
    try {
      verified = await inspectLocalUpdateArchive(staged.path, currentVersion)
    } catch (error) {
      await rm(staged.path, { force: true }).catch(() => {})
      throw error
    }
    return {
      spec: verified.spec,
      name: verified.name,
      version: verified.version,
      source: { kind: REMOTE_UPDATE_SOURCE_KIND, host: downloaded.host, path: downloaded.path },
      archive: { filename: staged.filename, bytes: archive.length, sha256, reused: staged.reused },
    }
  }

  // =====================================================================
  // GitHub Releases source: one host, two fixed path shapes, no credential
  // =====================================================================

  /**
   * Whether a string holds a control character or any space separator.
   * @param {string} text
   * @returns {boolean}
   */
  function hasUnsafeCharacter(text) {
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      if (code < 0x21 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true
      if (code === 0xa0 || code === 0x2028 || code === 0x2029 || code === 0xfeff) return true
      if (code >= 0x2000 && code <= 0x200f) return true
      if (code >= 0x202a && code <= 0x202f) return true
      if (code === 0x3000) return true
    }
    return false
  }

  /**
   * Canonicalize one repository source into an owner/repo slug: the bare slug, or
   * the canonical repository address reduced to that slug. Lowercased, because that
   * is the spelling the allow-list is stored in and the composed URL uses.
   * @param {unknown} value - the repo field of a request body.
   * @returns {string} a slug matching the repository grammar, lowercased.
   * @throws {PreviewRefusal} 400 repo-invalid, before any other work.
   */
  function normalizeRepoSlug(value) {
    const refuse = (detail) => new PreviewRefusal(400, 'repo-invalid', `the repository source must be an exact owner/repo pair; ${detail}`)
    if (typeof value !== 'string') throw refuse('it must be a string')
    const text = value.trim()
    if (text.length === 0 || text.length > RELEASES_REPO_LIMIT) {
      throw refuse('it must be non-empty and within the length limit')
    }
    if (hasUnsafeCharacter(text)) throw refuse('it must not contain whitespace or control characters')
    let candidate = text
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      let url
      try {
        url = new URL(text)
      } catch {
        throw refuse('a URL form is only accepted as the canonical repository address')
      }
      if (url.protocol !== 'https:') throw refuse('only an https address is accepted')
      const authority = text.slice(text.indexOf('://') + 3).split(/[/?#]/)[0]
      if (authority.includes('@')) throw refuse('the address must not carry access information')
      if (url.port !== '' && url.port !== '443') throw refuse('only the default https port is accepted')
      if (url.hostname.toLowerCase().replace(/\.$/, '') !== GITHUB_RELEASE_HOST) {
        throw refuse('the only accepted address host is the canonical release host')
      }
      if (url.search !== '' || url.hash !== '') throw refuse('the address must not carry a query or a fragment')
      candidate = url.pathname.replace(/^\/+|\/+$/g, '')
    }
    candidate = candidate.toLowerCase()
    if (!REPO_SLUG_PATTERN.test(candidate)) throw refuse('expected owner and repo, each 1-100 of A-Z a-z 0-9 . _ -')
    return candidate
  }

  /**
   * Validate one release tag and read the version it names: a single path segment
   * spelling v plus a strict SemVer, or a bare strict SemVer.
   * @param {unknown} value - the tag field of a request body.
   * @returns {{tag: string, version: string}}
   * @throws {PreviewRefusal} 400 tag-invalid, or 400 tag-name-not-semver.
   */
  function normalizeReleaseTag(value) {
    const invalid = (detail) => new PreviewRefusal(400, 'tag-invalid', `the release tag must be one usable path segment; ${detail}`)
    if (typeof value !== 'string') throw invalid('it must be a string')
    const text = value.trim()
    if (text.length === 0 || text.length > RELEASES_TAG_LIMIT) throw invalid('it must be non-empty and within the length limit')
    if (hasUnsafeCharacter(text)) throw invalid('it must not contain whitespace or control characters')
    if (!RELEASE_TAG_PATTERN.test(text)) throw invalid('it must not contain a slash or an unusual character')
    if (!RELEASE_VERSION_PATTERN.test(text)) {
      throw new PreviewRefusal(400, 'tag-name-not-semver', 'this plugin only names releases tagged v plus a valid SemVer')
    }
    return { tag: text, version: text.startsWith('v') ? text.slice(1) : text }
  }

  /**
   * The archive name one release is expected to carry, derived from the confirmed
   * tag version and this config's archive prefix and nothing else.
   * @param {string} version
   * @returns {string}
   */
  function releaseArchiveName(version) {
    return `${archivePrefix}-${version}.tgz`
  }

  /**
   * Compose one API address. The host is a constant, the path is one of exactly two
   * shapes for this repository, and the query is a fixed pair of parameters.
   * Nothing a caller typed becomes an address.
   * @param {string} repo - a canonical slug from normalizeRepoSlug.
   * @param {{kind: 'list'|'tag', page?: number, tag?: string}} target
   * @returns {string}
   */
  function composeApiHref(repo, target) {
    if (target.kind === 'tag') return `https://${GITHUB_API_HOST}/repos/${repo}/releases/tags/${target.tag}`
    const page = Number.isInteger(target.page) && target.page >= 1 ? target.page : 1
    return `https://${GITHUB_API_HOST}/repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`
  }

  /**
   * Refuse any address this file did not just compose. The comparison is exact and
   * the structure is re-read, so a future edit that builds an API URL somewhere
   * else fails closed instead of fetching it.
   * @param {string} href - the address about to be read.
   * @param {string} repo - the canonical slug it was composed for.
   * @param {{kind: 'list'|'tag', page?: number, tag?: string}} target
   * @returns {string} the same href, for chaining.
   * @throws {PreviewRefusal} 500 releases-failed on any disagreement.
   */
  function assertApiHref(href, repo, target) {
    const failure = () => new PreviewRefusal(500, 'releases-failed', 'the composed release address was unusable')
    if (typeof href !== 'string' || href !== composeApiHref(repo, target)) throw failure()
    let url
    try {
      url = new URL(href)
    } catch {
      throw failure()
    }
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== GITHUB_API_HOST) throw failure()
    if (url.port !== '' || url.username !== '' || url.password !== '' || url.hash !== '') throw failure()
    const listPath = `/repos/${repo}/releases`
    if (target.kind === 'tag') {
      if (url.pathname !== `${listPath}/tags/${target.tag}` || url.search !== '') throw failure()
      return href
    }
    if (url.pathname !== listPath) throw failure()
    const params = new URLSearchParams(url.search)
    const keys = [...params.keys()].sort().join(',')
    if (keys !== 'page,per_page' || params.get('per_page') !== String(RELEASES_PER_PAGE)) throw failure()
    const page = Number(params.get('page'))
    if (!Number.isInteger(page) || page < 1 || page > RELEASES_MAX_PAGES) throw failure()
    return href
  }

  /**
   * Read the upstream quota headers into the honest answer this route gives back.
   * @param {object} headers - lower-cased response headers.
   * @returns {{limit: number|null, remaining: number|null, used: number|null, resetAt: string|null}}
   */
  function readRateLimits(headers) {
    const number = (key) => {
      const raw = headers?.[key]
      if (typeof raw !== 'string' || !/^\d{1,10}$/.test(raw.trim())) return null
      return Number(raw.trim())
    }
    const reset = number('x-ratelimit-reset')
    return {
      limit: number('x-ratelimit-limit'),
      remaining: number('x-ratelimit-remaining'),
      used: number('x-ratelimit-used'),
      resetAt: reset === null || reset < 1000000000 || reset > 4102444800
        ? null
        : new Date(reset * 1000).toISOString(),
    }
  }

  /** Whether the upstream answer says the quota is spent, not that the host is down. */
  function rateLimited(status, headers) {
    if (status === 429) return true
    if (status !== 403) return false
    const raw = headers?.['x-ratelimit-remaining']
    return typeof raw === 'string' && raw.trim() === '0'
  }

  /** How long the caller should wait, from retry-after when present, else the reset. */
  function retryAfterSeconds(headers, rate) {
    const raw = Number(headers?.['retry-after'])
    if (Number.isFinite(raw) && raw >= 0 && raw <= 86400) return Math.trunc(raw)
    if (rate.resetAt !== null) {
      const seconds = Math.round((Date.parse(rate.resetAt) - Date.now()) / 1000)
      return Number.isFinite(seconds) && seconds > 0 ? seconds : null
    }
    return null
  }

  /**
   * Translate a non-success API answer into a stable refusal. A rate limit is
   * reported as itself, never folded into the generic unreachable answer.
   * @param {number} status
   * @param {object} headers
   * @returns {PreviewRefusal}
   */
  function upstreamFailure(status, headers) {
    const rate = readRateLimits(headers)
    if (rateLimited(status, headers)) {
      const refusal = new PreviewRefusal(503, 'rate-limited', 'the release host is rate limiting anonymous release lookups; try again later')
      refusal.retryAfterSeconds = retryAfterSeconds(headers, rate)
      refusal.resetAt = rate.resetAt
      return refusal
    }
    if (status === 404 || status === 451) {
      return new PreviewRefusal(404, 'release-not-found', 'the release was not found at the configured repository')
    }
    if (status >= 300 && status < 400) {
      return new PreviewRefusal(502, 'upstream-redirect', 'the release API redirected, and this plugin does not follow an API redirect')
    }
    return new PreviewRefusal(502, 'upstream-error', 'the release API did not answer')
  }

  /**
   * One fixed-shape API read. It re-checks the composed address, sends no access
   * information, reads at most RELEASES_API_MAX_BYTES, and never follows a
   * redirect: a 3xx is a refusal, not a hop.
   * @param {{repo: string, target: object, policy: object, transport: Function,
   *   lookup: Function, warn?: (message: string) => void}} options
   * @returns {Promise<{json: any, status: number, headers: object, rate: object}>}
   */
  async function fetchGitHubApi(options) {
    const { repo, target, policy, transport, lookup } = options
    const href = assertApiHref(composeApiHref(repo, target), repo, target)
    let answer
    try {
      answer = await transport({
        href,
        maxBytes: RELEASES_API_MAX_BYTES,
        timeoutMs: policy.timeoutMs,
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-updater-host/remote-releases' },
        ...(lookup === undefined ? {} : { lookup }),
      })
    } catch (error) {
      if (error instanceof PreviewRefusal) throw error
      if (error?.remoteCode === 'too-large') {
        throw new PreviewRefusal(413, 'releases-too-large', 'the release listing is larger than this plugin will read')
      }
      if (error?.remoteCode === 'address-blocked') {
        throw new PreviewRefusal(400, 'address-blocked', 'the host name resolves to an address this plugin will not contact')
      }
      throw new PreviewRefusal(502, 'remote-unreachable', 'the release API could not be reached')
    }
    const status = Number(answer?.status ?? 0)
    const headers = answer?.headers ?? {}
    if (status < 200 || status >= 300) throw upstreamFailure(status, headers)
    // Belt and braces: the transport enforces the cap on its own, and the answer is
    // refused again here so no caller can widen it by swapping the transport.
    if (Buffer.isBuffer(answer.body) && answer.body.length > RELEASES_API_MAX_BYTES) {
      throw new PreviewRefusal(413, 'releases-too-large', 'the release listing is larger than this plugin will read')
    }
    let json
    try {
      json = JSON.parse(Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : '')
    } catch {
      throw new PreviewRefusal(422, 'releases-malformed', 'the release API did not return readable JSON')
    }
    return { json, status, headers, rate: readRateLimits(headers) }
  }

  /**
   * Decide whether the upstream offered a next page this plugin is allowed to ask
   * for: only when its rel="next" URL equals, character for character, the address
   * this Host would itself compose for page N+1 of the same repository.
   * @param {string | string[] | undefined} header - the raw link header.
   * @param {string} repo - the canonical slug of this listing.
   * @param {number} page - the page just read.
   * @returns {{state: 'link-validated'|'link-invalid'|'link-absent', next: {page: number}|null}}
   */
  function parseReleasesLink(header, repo, page) {
    const raw = Array.isArray(header) ? header[0] : header
    if (typeof raw !== 'string' || raw.trim() === '') return { state: 'link-absent', next: null }
    let found = null
    let malformed = false
    for (const part of raw.split(',')) {
      const match = /^\s*<([^>]*)>\s*(?:;(.*))?$/.exec(part)
      if (match === null) {
        malformed = true
        continue
      }
      const rel = /rel="?([^";]+)"?/i.exec(match[2] ?? '')
      if (rel === null) {
        malformed = true
        continue
      }
      if (rel[1].trim().toLowerCase() !== 'next') continue
      if (found !== null) return { state: 'link-invalid', next: null }
      found = match[1].trim()
    }
    if (found === null) return { state: malformed ? 'link-invalid' : 'link-absent', next: null }
    const expectedPage = Number(page) + 1
    if (!Number.isInteger(expectedPage) || expectedPage > RELEASES_MAX_PAGES) return { state: 'link-invalid', next: null }
    const expected = composeApiHref(repo, { kind: 'list', page: expectedPage })
    if (found !== expected) return { state: 'link-invalid', next: null }
    return { state: 'link-validated', next: { page: expectedPage } }
  }

  /** A short text field of a release object, or null when it is unusable. */
  function releaseText(value, limit) {
    if (typeof value !== 'string') return null
    const text = value.trim()
    if (text.length === 0 || text.length > limit || hasUnsafeCharacter(text)) return null
    return text
  }

  /** The lowercase hex digest the upstream computed for one asset, when published. */
  function apiDigestOf(asset) {
    const match = API_DIGEST_PATTERN.exec(String(asset?.digest ?? '').trim())
    return match === null ? null : match[1].toLowerCase()
  }

  /**
   * Map one upstream release into the row the page renders. Every release is
   * mapped, including a prerelease, a draft, an older version and a release with
   * no usable archive; what the row carries instead is a grade. The row never
   * carries a spec: a listing is information, not an offer.
   * @param {object} release - one element of the API array.
   * @param {string} currentVersion - the running package version.
   * @returns {{row: object, truncated: boolean}|null} null when the row is unusable.
   */
  function releaseRow(release, currentVersion) {
    if (release === null || typeof release !== 'object' || Array.isArray(release)) return null
    let truncated = false
    const tag = releaseText(release.tag_name, RELEASES_TAG_LIMIT)
    if (tag === null) return null
    const rawAssets = Array.isArray(release.assets) ? release.assets : []
    if (rawAssets.length > RELEASES_MAX_ASSETS) truncated = true
    const assets = rawAssets.slice(0, RELEASES_MAX_ASSETS)
    const reasons = []
    let version = null
    if (RELEASE_VERSION_PATTERN.test(tag)) {
      version = tag.startsWith('v') ? tag.slice(1) : tag
    } else {
      reasons.push('tag-name-not-semver')
    }
    let newer = null
    if (version !== null) {
      const target = parseSemver(version)
      const current = parseSemver(currentVersion)
      newer = target !== undefined && current !== undefined && compareSemver(target, current) > 0
      if (target !== undefined && current !== undefined && !newer) reasons.push('version-not-newer')
    }
    let asset = null
    if (version !== null) {
      const expected = releaseArchiveName(version)
      const named = assets.find((entry) => releaseText(entry?.name, RELEASES_TEXT_LIMIT) === expected)
      const tgz = named ?? assets.find((entry) => TARBALL_NAME.test(String(entry?.name ?? '')))
      if (tgz === undefined) reasons.push('no-tgz-asset')
      else {
        const name = releaseText(tgz.name, RELEASES_TEXT_LIMIT)
        const size = Number.isFinite(tgz.size) && tgz.size >= 0 ? tgz.size : null
        const state = releaseText(tgz.state, 32)
        const sums = assets.some((entry) => releaseText(entry?.name, RELEASES_TEXT_LIMIT) === RELEASE_SUMS_ASSET_NAME)
        asset = { name, size, state, digest: apiDigestOf(tgz), sums }
        if (name !== expected) reasons.push('asset-name-mismatch')
        if (state !== 'uploaded') reasons.push('asset-state-not-uploaded')
        if (!sums) reasons.push('sums-missing')
        if (asset.digest === null) reasons.push('digest-missing')
      }
    }
    if (asset !== null && asset.digest === null && !asset.sums) reasons.push('digest-unavailable')
    if (release.prerelease === true) reasons.push('prerelease')
    if (release.draft === true) reasons.push('draft')
    const installable = reasons.every((reason) => !RELEASE_INSTALL_BLOCKERS.includes(reason))
    return {
      row: {
        id: Number.isInteger(release.id) ? release.id : null,
        tag,
        version,
        name: releaseText(release.name, RELEASES_TEXT_LIMIT),
        prerelease: release.prerelease === true,
        draft: release.draft === true,
        publishedAt: releaseText(release.published_at, 40),
        createdAt: releaseText(release.created_at, 40),
        newer,
        installable,
        reasons,
        asset,
      },
      truncated,
    }
  }

  /**
   * List the published releases of one allow-listed repository. One request, one
   * page, no asset read, nothing staged, nothing installed.
   * @param {string} rawRepo - the source as named by the caller.
   * @param {{page?: number, currentVersion: string, policy: object,
   *   transport?: Function, resolveRecords?: Function,
   *   warn?: (message: string) => void}} options
   * @returns {Promise<object>} the listing payload.
   */
  async function listGitHubReleases(rawRepo, options) {
    const policy = options.policy ?? normalizeRemoteConfig(options.config, options.env)
    if (policy.proxyConfigured && options.allowProxy !== true) {
      throw new PreviewRefusal(502, 'proxy-unsupported', 'a proxy is configured on this host; the remote check does not bypass it')
    }
    const repo = normalizeRepoSlug(rawRepo)
    if (!policy.repos.includes(repo)) {
      throw new PreviewRefusal(403, 'repo-not-allowed', 'that repository is not on the configured remote target allowlist')
    }
    const requested = options.page === undefined || options.page === null ? 1 : Number(options.page)
    if (!Number.isInteger(requested) || requested < 1 || requested > RELEASES_MAX_PAGES) {
      throw new PreviewRefusal(400, 'page-invalid', `the page must be an integer from 1 to ${RELEASES_MAX_PAGES}`)
    }
    const transport = options.transport ?? httpsTransport
    const lookup = makeGuardedLookup(options.resolveRecords ?? resolveAllowedRecords)
    const answer = await fetchGitHubApi({
      repo,
      target: { kind: 'list', page: requested },
      policy,
      transport,
      ...(lookup === undefined ? {} : { lookup }),
      warn: options.warn,
    })
    const releases = Array.isArray(answer.json) ? answer.json : []
    if (!Array.isArray(answer.json)) {
      throw new PreviewRefusal(422, 'releases-malformed', 'the release API did not return a list')
    }
    const rows = []
    let truncated = releases.length > RELEASES_MAX_ROWS
    for (const release of releases.slice(0, RELEASES_MAX_ROWS)) {
      const mapped = releaseRow(release, options.currentVersion)
      if (mapped === null) {
        truncated = true
        continue
      }
      truncated = truncated || mapped.truncated
      rows.push(mapped.row)
    }
    rows.sort(compareReleaseRows)
    const link = parseReleasesLink(answer.headers?.link, repo, requested)
    if (link.state === 'link-invalid') truncated = true
    return {
      source: { kind: REPO_SOURCE_KIND, host: GITHUB_API_HOST, repo },
      currentVersion: options.currentVersion,
      page: requested,
      perPage: RELEASES_PER_PAGE,
      limits: { maxPages: RELEASES_MAX_PAGES, perPage: RELEASES_PER_PAGE },
      releases: rows,
      latest: rows.find((row) => row.installable && row.newer === true) ?? null,
      truncated,
      next: link.next,
      pagination: link.state,
      reason: null,
      rate: answer.rate,
    }
  }

  /**
   * Newest first by version, which is not the order upstream sends.
   * @param {object} a
   * @param {object} b
   * @returns {number}
   */
  function compareReleaseRows(a, b) {
    if (a.version === null && b.version === null) return 0
    if (a.version === null) return 1
    if (b.version === null) return -1
    const left = parseSemver(a.version)
    const right = parseSemver(b.version)
    if (left === undefined || right === undefined) return 0
    return compareSemver(right, left)
  }

  /** The release-asset address this Host composes for one file of one release. */
  function composedAssetUrl(repo, tag, fileName) {
    return `https://${GITHUB_RELEASE_HOST}/${repo}/releases/download/${tag}/${fileName}`
  }

  /**
   * [LOCAL PATCH · dsh-embedded-updater v0.2.22 · public 0.1.28] ASCII case-equivalent
   * comparison for the pathname's owner and repo segments ONLY. GitHub's public API
   * returns `browser_download_url` with the canonical case of owner/repo even when the
   * release is looked up by a lowercase slug (normalizeRepoSlug lowercases the slug),
   * so upstream v0.2.22's byte-exact pathname comparison refused every normal public
   * release with 422 asset-url-mismatch. The fold is strict ASCII ([A-Z] only) and
   * applies only to split segments 1 and 2 (owner, repo); `releases`, `download`,
   * the tag and the file name stay byte-exact, so a different tag, a different or
   * differently cased file name, or a differently named owner/repo is still refused.
   * Protocol, exact hostname, no port, the repository allowlist and every checksum /
   * package-identity gate are unchanged; the download itself is still composed from
   * the verified repo, tag and file name, never taken from the API pointer.
   */
  function assetPathnameMatches(actualPathname, expectedPathname) {
    const asciiFold = (segment) => segment.replace(/[A-Z]/g, (ch) => ch.toLowerCase())
    const actual = actualPathname.split('/')
    const expected = expectedPathname.split('/')
    if (actual.length !== expected.length) return false
    for (let index = 0; index < expected.length; index += 1) {
      // '/<owner>/<repo>/releases/download/<tag>/<file>' → split index 1 = owner, 2 = repo.
      if (index === 1 || index === 2) {
        if (asciiFold(actual[index]) !== asciiFold(expected[index])) return false
      } else if (actual[index] !== expected[index]) {
        return false
      }
    }
    return true
  }

  /**
   * The API's own pointer must agree with the address this Host composed from the
   * confirmed repo, tag and file name; the composed address is what gets read.
   * @param {unknown} value - the asset's browser_download_url.
   * @param {string} repo
   * @param {string} tag
   * @param {string} fileName
   * @throws {PreviewRefusal} 422 asset-url-mismatch.
   */
  function assertAssetUrl(value, repo, tag, fileName) {
    const mismatch = () => new PreviewRefusal(422, 'asset-url-mismatch', `the published download address for ${fileName} is not the release asset address of that tag`)
    if (typeof value !== 'string') throw mismatch()
    let url
    try {
      url = new URL(value)
    } catch {
      throw mismatch()
    }
    const expected = new URL(composedAssetUrl(repo, tag, fileName))
    if (url.protocol !== expected.protocol || url.hostname.toLowerCase() !== expected.hostname
      || url.port !== '' || !assetPathnameMatches(url.pathname, expected.pathname)) throw mismatch()
  }

  /**
   * A bounded, printable `SHA256SUMS.txt` body. A NUL, an oversized file, an
   * unreasonable line count or an unreasonable line length is a malformed manifest.
   * @param {Buffer} buffer
   * @returns {string}
   */
  function decodeSumsText(buffer) {
    const malformed = () => new PreviewRefusal(422, 'sums-malformed', 'the checksum manifest of that release is not a usable text file')
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > RELEASES_SUMS_MAX_BYTES) throw malformed()
    if (buffer.includes(0)) throw malformed()
    const text = buffer.toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) throw malformed()
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
    if (lines.length === 0 || lines.length > 200) throw malformed()
    if (lines.some((line) => line.length > 300)) throw malformed()
    return text
  }

  /**
   * Stage a verified archive in this plugin's private directory and hand back the
   * same validated answer the local preview produces: a private temporary file,
   * an atomic rename, mode 600, a reuse shortcut, removal by the caller on a
   * later refusal.
   * @param {{archive: Buffer, version: string, sha256: string, policy: object,
   *   stagingDir: string, now: () => number, warn?: (message: string) => void}} input
   * @returns {Promise<{path: string, filename: string, reused: boolean}>}
   */
  async function stageRemoteArchive(input) {
    const { archive, version, sha256, policy, stagingDir } = input
    const now = input.now ?? (() => Date.now())
    const filename = stagedArchiveName(version, sha256)
    await ensureStagingDir(stagingDir)
    await cleanStaleTempFiles(stagingDir, now(), input.warn)
    const staged = join(stagingDir, filename)
    const reused = await stagedDigestMatches(staged, sha256, policy.maxBytes)
    if (reused) return { path: staged, filename, reused: true }
    const temp = join(stagingDir, `.part-${randomBytes(6).toString('hex')}.tmp`)
    let handle
    try {
      handle = await open(temp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL
        | (fsConstants.O_NOFOLLOW ?? 0), 0o600)
      await handle.writeFile(archive)
    } catch (error) {
      if (error instanceof PreviewRefusal) throw error
      throw new PreviewRefusal(503, 'staging-unavailable', 'the staging directory is not writable')
    } finally {
      await handle?.close?.()
    }
    try {
      await chmod(temp, 0o600)
      await rename(temp, staged)
    } catch {
      await rm(temp, { force: true }).catch(() => {})
      throw new PreviewRefusal(503, 'staging-unavailable', 'the staged archive could not be put in place')
    }
    return { path: staged, filename, reused: false }
  }

  /**
   * Download one remote address with the unchanged archive rules: https, default
   * port, no access information, allow-listed host, allow-listed repository for a
   * github.com address, bounded hops each re-validated the same way, a hard byte
   * cap and a hard deadline. The only download path in this module.
   * @param {string} rawUrl
   * @param {object} policy
   * @param {Function} transport
   * @param {Function} lookup
   * @param {{maxBytes?: number, requireArchiveName?: boolean, missingCode?: string,
   *   missingStatus?: number, tooLargeCode?: string}} opts
   * @returns {Promise<{buffer: Buffer, host: string, path: string}>}
   */
  async function fetchRemoteArchiveBytes(rawUrl, policy, transport, lookup, opts = {}) {
    const maxBytes = typeof opts.maxBytes === 'number' ? opts.maxBytes : policy.maxBytes
    const shape = {}
    if (Array.isArray(policy.repos)) shape.repos = policy.repos
    if (opts.requireArchiveName === false) shape.requireArchiveName = false
    let current = classifyRemoteUrl(rawUrl, { hosts: policy.hosts, ...shape })
    let response
    for (let hop = 0; ; hop += 1) {
      let answer
      try {
        answer = await transport({
          href: current.href,
          maxBytes,
          timeoutMs: policy.timeoutMs,
          ...(lookup === undefined ? {} : { lookup }),
        })
      } catch (error) {
        const refusal = remoteRefusal(error)
        if (refusal.code === 'too-large' && typeof opts.tooLargeCode === 'string') {
          throw new PreviewRefusal(413, opts.tooLargeCode, 'the checksum manifest is larger than this plugin will read')
        }
        throw refusal
      }
      const status = Number(answer?.status ?? 0)
      if (status >= 300 && status < 400) {
        if (hop >= REMOTE_MAX_REDIRECTS) {
          throw new PreviewRefusal(502, 'remote-unreachable', 'the remote host redirected too many times')
        }
        const location = answer?.headers?.location
        if (typeof location !== 'string' || location.trim() === '') {
          throw new PreviewRefusal(502, 'remote-unreachable', 'the remote redirect was unusable')
        }
        let next
        try {
          next = new URL(location, current.href).href
        } catch {
          throw new PreviewRefusal(502, 'remote-unreachable', 'the remote redirect was unusable')
        }
        current = classifyRemoteUrl(next, { hosts: policy.hosts, isRedirect: true, ...shape })
        continue
      }
      response = answer
      break
    }
    const status = Number(response?.status ?? 0)
    if (status === 404 || status === 410) {
      throw new PreviewRefusal(opts.missingStatus ?? 404, opts.missingCode ?? 'remote-not-found', 'the remote archive was not found')
    }
    if (status >= 400) {
      throw new PreviewRefusal(502, 'remote-unreachable', 'the remote host did not return the archive')
    }
    if (status < 200 || status >= 300) {
      throw new PreviewRefusal(422, 'invalid-archive', 'the remote host did not return an archive')
    }
    const buffer = Buffer.isBuffer(response.body) ? response.body : Buffer.alloc(0)
    if (buffer.length === 0) throw new PreviewRefusal(422, 'invalid-archive', 'the downloaded archive is empty')
    if (buffer.length > maxBytes) {
      throw new PreviewRefusal(413, opts.tooLargeCode ?? 'too-large', 'the remote archive is larger than the configured limit')
    }
    return { buffer, host: current.host, path: current.path }
  }

  /**
   * Preview one release of one allow-listed repository. The archive is named by
   * the tag, not by the caller; a published pointer that disagrees with it is a
   * refusal. The sidecar is required by default and the upstream per-asset digest
   * is compared as well; an operator pin is a precondition of every download.
   * @param {string} rawRepo - the source as named by the caller.
   * @param {string} rawTag - the release tag the user selected.
   * @param {string} currentVersion - the running package version.
   * @param {{policy?: object, config?: object, env?: object, stagingDir: string,
   *   transport?: Function, resolveRecords?: Function, now?: () => number,
   *   allowProxy?: boolean, warn?: (message: string) => void}} options
   * @returns {Promise<{spec: string, name: string, version: string, source: object,
   *   archive: object, digest: {computed: string, api: string|null, sums: string,
   *   basis: 'sums'|'sums+api'}}>}
   */
  async function previewGitHubRelease(rawRepo, rawTag, currentVersion, options) {
    const policy = options?.policy ?? normalizeRemoteConfig(options?.config, options?.env)
    if (policy.proxyConfigured && options?.allowProxy !== true) {
      throw new PreviewRefusal(502, 'proxy-unsupported', 'a proxy is configured on this host; the remote check does not bypass it')
    }
    if (!Array.isArray(policy.hosts) || policy.hosts.length === 0) {
      throw new PreviewRefusal(503, 'remote-disabled', 'no remote host is configured for update previews')
    }
    const stagingDir = options?.stagingDir
    if (typeof stagingDir !== 'string' || stagingDir.length === 0) {
      throw new PreviewRefusal(503, 'staging-unavailable', 'the staging directory is not configured')
    }
    const repo = normalizeRepoSlug(rawRepo)
    if (!policy.repos.includes(repo)) {
      throw new PreviewRefusal(403, 'repo-not-allowed', 'that repository is not on the configured remote target allowlist')
    }
    const { tag, version } = normalizeReleaseTag(rawTag)
    const transport = options?.transport ?? httpsTransport
    const lookup = makeGuardedLookup(options?.resolveRecords ?? resolveAllowedRecords)
    const answer = await fetchGitHubApi({
      repo,
      target: { kind: 'tag', tag },
      policy,
      transport,
      ...(lookup === undefined ? {} : { lookup }),
      warn: options?.warn,
    })
    const release = answer.json
    if (release === null || typeof release !== 'object' || Array.isArray(release)) {
      throw new PreviewRefusal(422, 'releases-malformed', 'the release API did not return one release object')
    }
    if (releaseText(release.tag_name, RELEASES_TAG_LIMIT) !== tag) {
      throw new PreviewRefusal(422, 'release-tag-mismatch', 'the release at that tag is not the release the API described')
    }
    const rawAssets = Array.isArray(release.assets) ? release.assets : []
    const assets = rawAssets.slice(0, RELEASES_MAX_ASSETS)
    const expectedName = releaseArchiveName(version)
    const named = assets.find((entry) => releaseText(entry?.name, RELEASES_TEXT_LIMIT) === expectedName)
    if (named === undefined) {
      const code = assets.some((entry) => TARBALL_NAME.test(String(entry?.name ?? ''))) ? 'asset-name-mismatch' : 'no-tgz-asset'
      throw new PreviewRefusal(422, code, `that release publishes no ${expectedName} asset`)
    }
    if (releaseText(named.state, 32) !== 'uploaded') {
      throw new PreviewRefusal(422, 'asset-state-not-uploaded', 'that release asset is not finished uploading')
    }
    assertAssetUrl(named.browser_download_url, repo, tag, expectedName)
    const sumsAsset = assets.find((entry) => releaseText(entry?.name, RELEASES_TEXT_LIMIT) === RELEASE_SUMS_ASSET_NAME)
    if (sumsAsset === undefined) {
      throw new PreviewRefusal(422, 'sums-missing', 'that release publishes no checksum manifest, so nothing verifies its archive')
    }
    if (releaseText(sumsAsset.state, 32) !== 'uploaded') {
      throw new PreviewRefusal(422, 'asset-state-not-uploaded', 'that release asset is not finished uploading')
    }
    assertAssetUrl(sumsAsset.browser_download_url, repo, tag, RELEASE_SUMS_ASSET_NAME)
    const target = parseSemver(version)
    const current = parseSemver(currentVersion)
    if (target === undefined || current === undefined || compareSemver(target, current) <= 0) {
      throw new PreviewRefusal(422, 'not-newer', `archive version must be newer than the running ${String(currentVersion)}`)
    }
    const apiDigest = apiDigestOf(named)
    // An operator digest pin is a precondition of every remote download in this
    // plugin, not only of the pasted-address route.
    const pin = typeof policy.pins?.[version] === 'string' ? policy.pins[version] : null
    if (pin !== null && apiDigest !== null && apiDigest !== pin) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the digest the upstream published for that asset does not match the digest pinned for that version')
    }
    const sums = await fetchRemoteArchiveBytes(composedAssetUrl(repo, tag, RELEASE_SUMS_ASSET_NAME), policy, transport, lookup, {
      maxBytes: RELEASES_SUMS_MAX_BYTES,
      requireArchiveName: false,
      missingCode: 'sums-missing',
      missingStatus: 422,
      tooLargeCode: 'sums-too-large',
    })
    const sumsText = decodeSumsText(sums.buffer)
    const sumsDigest = expectedDigestOf(sumsText, expectedName)
    if (typeof sumsDigest !== 'string') {
      throw new PreviewRefusal(422, 'sums-entry-missing', 'that checksum manifest records no entry for the release archive')
    }
    if (pin !== null && sumsDigest !== pin) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the checksum manifest of that release does not match the digest pinned for that version')
    }
    const downloaded = await fetchRemoteArchiveBytes(composedAssetUrl(repo, tag, expectedName), policy, transport, lookup, {})
    const archive = downloaded.buffer
    const sha256 = createHash('sha256').update(archive).digest('hex')
    if (sha256 !== sumsDigest) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the archive digest does not match that release checksum manifest')
    }
    if (apiDigest !== null && apiDigest !== sha256) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the archive digest does not match the digest the upstream published for that asset')
    }
    if (pin !== null && sha256 !== pin) {
      throw new PreviewRefusal(422, 'digest-mismatch', 'the archive digest does not match the digest pinned for that version')
    }
    const manifest = await readArchiveManifest(archive)
    const identity = validateArchiveIdentity(manifest, currentVersion)
    if (identity.version !== version) {
      throw new PreviewRefusal(422, 'version-mismatch', 'the archive inside that release is not the version its tag names')
    }
    const staged = await stageRemoteArchive({
      archive,
      version,
      sha256,
      policy,
      stagingDir,
      now: options?.now,
      warn: options?.warn,
    })
    let verified
    try {
      verified = await inspectLocalUpdateArchive(staged.path, currentVersion)
    } catch (error) {
      await rm(staged.path, { force: true }).catch(() => {})
      throw error
    }
    return {
      spec: verified.spec,
      name: verified.name,
      version: verified.version,
      source: { kind: REPO_SOURCE_KIND, host: GITHUB_RELEASE_HOST, repo, tag, path: downloaded.path },
      archive: { filename: staged.filename, bytes: archive.length, sha256, reused: staged.reused },
      digest: { computed: sha256, api: apiDigest, sums: sumsDigest, basis: apiDigest === null ? 'sums' : 'sums+api' },
    }
  }

  // =====================================================================
  // Remote route handlers
  // =====================================================================

  /**
   * The shared JSON body reader for the repository routes: same 4 KiB cap, same
   * single-object rule, and an exact key set rather than a key count.
   * @param {import('node:http').IncomingMessage} req
   * @param {...string} allowed
   * @returns {Promise<object>}
   */
  async function readPreviewJson(req, ...allowed) {
    const declared = req.headers?.['content-length']
    if (declared !== undefined && Number(declared) > PREVIEW_BODY_LIMIT) {
      throw new PreviewRefusal(413, 'too-large', 'request body is too large')
    }
    if (typeof req[Symbol.asyncIterator] !== 'function') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body is unreadable')
    }
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += bytes.length
      if (total > PREVIEW_BODY_LIMIT) throw new PreviewRefusal(413, 'too-large', 'request body is too large')
      chunks.push(bytes)
    }
    if (total === 0) throw new PreviewRefusal(400, 'invalid-request', 'request body must not be empty')
    let parsed
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be valid JSON')
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be a single JSON object')
    }
    const keys = Object.keys(parsed)
    const optional = ['page']
    if (keys.some((key) => !allowed.includes(key) && !optional.includes(key))) {
      throw new PreviewRefusal(400, 'invalid-request', `request body must hold only ${allowed.join(', ')}`)
    }
    if (allowed.some((key) => !keys.includes(key))) {
      throw new PreviewRefusal(400, 'invalid-request', `request body must hold ${allowed.join(', ')}`)
    }
    return parsed
  }

  /**
   * Read a releases-route body: a repo string, plus an optional plain page number.
   * @param {import('node:http').IncomingMessage} req
   * @returns {Promise<{repo: string, page?: number}>}
   */
  async function readReleasesBody(req) {
    const parsed = await readPreviewJson(req, 'repo')
    if (typeof parsed.repo !== 'string') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must carry a repo string')
    }
    const page = parsed.page
    if (page !== undefined && !Number.isInteger(page) && !(typeof page === 'string' && /^\d{1,4}$/.test(page))) {
      throw new PreviewRefusal(400, 'page-invalid', 'the page must be a plain integer')
    }
    return { repo: parsed.repo, ...(page === undefined ? {} : { page: Number(page) }) }
  }

  /**
   * Read a release-preview body: exactly { repo, tag }.
   * @param {import('node:http').IncomingMessage} req
   * @returns {Promise<{repo: string, tag: string}>}
   */
  async function readReleasePreviewBody(req) {
    const parsed = await readPreviewJson(req, 'repo', 'tag')
    if (typeof parsed.repo !== 'string' || typeof parsed.tag !== 'string') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be exactly { repo: string, tag: string }')
    }
    return { repo: parsed.repo, tag: parsed.tag }
  }

  /**
   * The gate order the repository routes share: owner fence, method, content type,
   * the operator switch, the proxy refusal, the running version, then one-in-flight.
   * @param {object} ctx
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{config?: object, env?: object, gate?: {busy: boolean},
   *   currentVersion?: string}} options
   * @returns {Promise<{policy: object, gate: object} | null>} null when answered.
   */
  async function remoteReleaseGate(ctx, req, res, peer, options) {
    if (!ownerFence(res, peer)) return null
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('Allow', 'POST')
      res.end()
      return null
    }
    const contentType = req.headers?.['content-type']
    if (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      sendPreviewJson(res, 415, { error: 'unsupported-media-type', message: 'Content-Type must be application/json' })
      return null
    }
    const policy = normalizeRemoteConfig(options.config, options.env)
    if (!policy.enabled) {
      sendPreviewJson(res, 503, { error: 'remote-disabled', message: 'remote update preview is not enabled on this host' })
      return null
    }
    if (policy.proxyConfigured) {
      sendPreviewJson(res, 502, { error: 'proxy-unsupported', message: 'a proxy is configured on this host, and this plugin does not bypass it' })
      return null
    }
    if (options.currentVersion === undefined) {
      throw new PreviewRefusal(500, 'remote-failed', 'cannot determine the running package version')
    }
    const gate = options.gate ?? { busy: false }
    if (gate.busy) {
      sendPreviewJson(res, 409, { error: 'busy', message: 'another remote check is already running' })
      return null
    }
    return { policy, gate }
  }

  /** One refusal body: { error, message }, plus the wait for a rate limit. */
  function releaseRefusal(res, error, fallbackCode, fallbackMessage) {
    if (!(error instanceof PreviewRefusal)) {
      sendPreviewJson(res, 500, { error: fallbackCode, message: fallbackMessage })
      return
    }
    const body = { error: error.code, message: error.message }
    if (error.code === 'rate-limited') {
      body.retryAfterSeconds = error.retryAfterSeconds ?? null
      body.resetAt = error.resetAt ?? null
    }
    sendPreviewJson(res, error.status, body)
  }

  /**
   * Answer one repository listing POST: the explicit Check of one repo row, and
   * the only thing a Check of that row does.
   * @param {object} ctx
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{config?: object, env?: object, currentVersion?: string, gate?: object,
   *   transport?: Function, resolveRecords?: Function}} options
   */
  async function handleRemoteReleases(ctx, req, res, peer, options) {
    const opened = await remoteReleaseGate(ctx, req, res, peer, options)
    if (opened === null) return
    const { policy, gate } = opened
    try {
      const body = await readReleasesBody(req)
      gate.busy = true
      try {
        const result = await listGitHubReleases(body.repo, {
          ...(body.page === undefined ? {} : { page: body.page }),
          policy,
          currentVersion: options.currentVersion,
          transport: options.transport,
          resolveRecords: options.resolveRecords,
          warn: (message) => {
            try {
              ctx.logger?.warn?.(`dsh-updater: remote release listing: ${message}`)
            } catch {
              // Diagnostics never turn into a route failure.
            }
          },
        })
        sendPreviewJson(res, 200, result)
      } finally {
        gate.busy = false
      }
    } catch (error) {
      releaseRefusal(res, error, 'releases-failed', 'remote release listing failed')
    }
  }

  /**
   * Answer one release preview POST: the explicit selection of one listed release.
   * @param {object} ctx
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{config?: object, env?: object, currentVersion?: string, stagingDir?: string,
   *   gate?: object, transport?: Function, resolveRecords?: Function,
   *   now?: () => number}} options
   */
  async function handleRemoteReleasePreview(ctx, req, res, peer, options) {
    const opened = await remoteReleaseGate(ctx, req, res, peer, options)
    if (opened === null) return
    const { policy, gate } = opened
    try {
      const body = await readReleasePreviewBody(req)
      gate.busy = true
      try {
        const result = await previewGitHubRelease(body.repo, body.tag, options.currentVersion, {
          policy,
          stagingDir: options.stagingDir,
          transport: options.transport,
          resolveRecords: options.resolveRecords,
          now: options.now,
          warn: (message) => {
            try {
              ctx.logger?.warn?.(`dsh-updater: remote release preview: ${message}`)
            } catch {
              // Diagnostics never turn into a route failure.
            }
          },
        })
        sendPreviewJson(res, 200, result)
      } finally {
        gate.busy = false
      }
    } catch (error) {
      releaseRefusal(res, error, 'remote-failed', 'remote release preview failed')
    }
  }

  /**
   * Read a JSON remote-preview body with a hard byte cap. The body must be a
   * single object holding exactly `url`.
   * @param {import('node:http').IncomingMessage} req
   * @returns {Promise<{url: string}>}
   */
  async function readRemoteBody(req) {
    const declared = req.headers?.['content-length']
    if (declared !== undefined && Number(declared) > PREVIEW_BODY_LIMIT) {
      throw new PreviewRefusal(413, 'too-large', 'request body is too large')
    }
    if (typeof req[Symbol.asyncIterator] !== 'function') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body is unreadable')
    }
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += bytes.length
      if (total > PREVIEW_BODY_LIMIT) throw new PreviewRefusal(413, 'too-large', 'request body is too large')
      chunks.push(bytes)
    }
    if (total === 0) throw new PreviewRefusal(400, 'invalid-request', 'request body must not be empty')
    let parsed
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be valid JSON')
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, 'url')
      || typeof parsed.url !== 'string') {
      throw new PreviewRefusal(400, 'invalid-request', 'request body must be exactly { url: string }')
    }
    return parsed
  }

  /**
   * Answer one remote-preview POST. The owner fence runs before the
   * method, body, configuration and any network work; the download is bounded,
   * read-only into a private directory, and nothing is installed here.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{config?: object, env?: object, currentVersion?: string,
   *   stagingDir?: string, gate?: {busy: boolean}, transport?: Function,
   *   resolveRecords?: Function, now?: () => number}} options
   */
  async function handleRemoteUpdatePreview(ctx, req, res, peer, options) {
    if (!ownerFence(res, peer)) return
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('Allow', 'POST')
      res.end()
      return
    }
    const contentType = req.headers?.['content-type']
    if (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      sendPreviewJson(res, 415, { error: 'unsupported-media-type', message: 'Content-Type must be application/json' })
      return
    }
    const gate = options.gate ?? { busy: false }
    try {
      const policy = normalizeRemoteConfig(options.config, options.env)
      if (!policy.enabled) {
        sendPreviewJson(res, 503, { error: 'remote-disabled', message: 'remote update preview is not enabled on this host' })
        return
      }
      if (policy.proxyConfigured) {
        sendPreviewJson(res, 502, { error: 'proxy-unsupported', message: 'a proxy is configured on this host, and this plugin does not bypass it' })
        return
      }
      if (options.currentVersion === undefined) {
        throw new PreviewRefusal(500, 'remote-failed', 'cannot determine the running package version')
      }
      if (gate.busy) {
        sendPreviewJson(res, 409, { error: 'busy', message: 'another remote check is already running' })
        return
      }
      const body = await readRemoteBody(req)
      gate.busy = true
      try {
        const result = await previewRemoteUpdate(body.url, options.currentVersion, {
          policy,
          stagingDir: options.stagingDir,
          transport: options.transport,
          resolveRecords: options.resolveRecords,
          now: options.now,
          warn: (message) => {
            try {
              ctx.logger?.warn?.(`dsh-updater: remote update check: ${message}`)
            } catch {
              // Diagnostics never turn into a route failure.
            }
          },
        })
        sendPreviewJson(res, 200, result)
      } finally {
        gate.busy = false
      }
    } catch (error) {
      if (error instanceof PreviewRefusal) {
        sendPreviewJson(res, error.status, { error: error.code, message: error.message })
        return
      }
      sendPreviewJson(res, 500, { error: 'remote-failed', message: 'remote update preview failed' })
    }
  }

  /**
   * Answer the read-only remote capability GET: what the host would accept, with
   * no filesystem scan and no network request of any kind.
   * @param {object} ctx - Cordis plugin context.
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {{ principal?: { kind?: string } } | undefined} peer - admitted Peer.
   * @param {{config?: object, env?: object}} options
   */
  async function handleRemoteUpdateStatus(ctx, req, res, peer, options) {
    if (!ownerFence(res, peer)) return
    if (req.method !== 'GET') {
      res.statusCode = 405
      res.setHeader('Allow', 'GET')
      res.end()
      return
    }
    const policy = normalizeRemoteConfig(options.config, options.env)
    const reason = !policy.enabled ? 'disabled'
      : policy.hosts.length === 0 ? 'no-hosts'
        : policy.repos.length === 0 ? 'no-repos'
          : policy.proxyConfigured ? 'proxy-unsupported' : null
    sendPreviewJson(res, 200, {
      enabled: policy.enabled && reason === null,
      reason,
      hosts: policy.hosts,
      maxBytes: policy.maxBytes,
      timeoutMs: policy.timeoutMs,
      repos: policy.repos,
      releasePaths: [
        `/repos/{owner}/{repo}/releases`,
        `/repos/{owner}/{repo}/releases/tags/{tag}`,
      ],
      releaseLimits: {
        maxPages: RELEASES_MAX_PAGES,
        perPage: RELEASES_PER_PAGE,
        maxRows: RELEASES_MAX_ROWS,
        maxAssets: RELEASES_MAX_ASSETS,
        apiMaxBytes: RELEASES_API_MAX_BYTES,
        sumsMaxBytes: RELEASES_SUMS_MAX_BYTES,
      },
    })
  }

  // =====================================================================
  // Activation: exactly nine config-derived, fenced, exact routes
  // =====================================================================

  /**
    * Register the nine updater routes on the plugin context. Every route is
   * `kind: 'exact'` + `auth: 'required'`, derives its path from config.apiBase,
   * and runs the owner fence before any method, body, filesystem or network work.
   * @param {object} ctx - the cordis plugin context carrying `webServer` + `effect`.
   */
  function register(ctx) {
    const warnFor = (label) => (message) => {
      try {
        ctx.logger?.warn?.(`dsh-updater: ${label}: ${message}`)
      } catch {
        // Diagnostics never turn into a route failure.
      }
    }

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: localUpdatePreviewPath,
      handler: async (req, res, peer) => {
        await handleLocalUpdatePreview(ctx, req, res, peer, currentVersion, {
          config: pluginConfig,
          allowedRoots: localRoots,
          warn: warnFor('local update preview'),
        })
      },
    }), `dsh-updater: POST ${localUpdatePreviewPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: localUpdateLatestPath,
      handler: async (req, res, peer) => {
        // Retired: fence first, then a flat 410 — no filesystem work at all.
        await handleLocalUpdateLatest(ctx, req, res, peer)
      },
    }), `dsh-updater: GET ${localUpdateLatestPath} (retired)`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: localUpdateMetadataPath,
      handler: async (req, res, peer) => {
        await handleLocalUpdateMetadata(ctx, req, res, peer, {
          config: pluginConfig,
          currentVersion,
          allowedRoots: localRoots,
          warn: warnFor('local update metadata'),
        })
      },
    }), `dsh-updater: GET ${localUpdateMetadataPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: localUpdateVersionsPath,
      handler: async (req, res, peer) => {
        await handleLocalUpdateVersions(ctx, req, res, peer, {
          config: pluginConfig,
          currentVersion,
          allowedRoots: localRoots,
          warn: warnFor('local update source list'),
        })
      },
    }), `dsh-updater: GET ${localUpdateVersionsPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: localUpdateSourcesPath,
      handler: async (req, res, peer) => {
        await handleLocalUpdateSources(ctx, req, res, peer)
      },
    }), `dsh-updater: GET|PUT ${localUpdateSourcesPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: remoteUpdatePreviewPath,
      handler: async (req, res, peer) => {
        await handleRemoteUpdatePreview(ctx, req, res, peer, {
          config: pluginConfig,
          env: hookEnv,
          currentVersion,
          stagingDir: remoteStagingDir,
          gate: remoteGate,
          transport: hookTransport,
          resolveRecords: hookResolveRecords,
          now: hookNow,
          warn: warnFor('remote update check'),
        })
      },
    }), `dsh-updater: POST ${remoteUpdatePreviewPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: remoteUpdateStatusPath,
      handler: async (req, res, peer) => {
        await handleRemoteUpdateStatus(ctx, req, res, peer, { config: pluginConfig, env: hookEnv })
      },
    }), `dsh-updater: GET ${remoteUpdateStatusPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: remoteReleasesPath,
      handler: async (req, res, peer) => {
        await handleRemoteReleases(ctx, req, res, peer, {
          config: pluginConfig,
          env: hookEnv,
          currentVersion,
          gate: remoteGate,
          transport: hookTransport,
          resolveRecords: hookResolveRecords,
        })
      },
    }), `dsh-updater: POST ${remoteReleasesPath}`)

    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: remoteReleasePreviewPath,
      handler: async (req, res, peer) => {
        await handleRemoteReleasePreview(ctx, req, res, peer, {
          config: pluginConfig,
          env: hookEnv,
          currentVersion,
          stagingDir: remoteStagingDir,
          gate: remoteGate,
          transport: hookTransport,
          resolveRecords: hookResolveRecords,
          now: hookNow,
        })
      },
    }), `dsh-updater: POST ${remoteReleasePreviewPath}`)
  }

  // Test re-binding surface: the helpers previous suites pinned, plus the seam
  // values this instance froze. Read-only; production never touches it.
  return {
    register,
    __test: {
      paths: Object.freeze({
        localUpdatePreviewPath,
        localUpdateLatestPath,
        localUpdateMetadataPath,
        localUpdateVersionsPath,
        localUpdateSourcesPath,
        remoteUpdatePreviewPath,
        remoteUpdateStatusPath,
        remoteReleasesPath,
        remoteReleasePreviewPath,
      }),
      currentVersion,
      packageName,
      archivePrefix,
      archiveLimit,
      stagingDir: remoteStagingDir,
      updaterStateHome,
      sourcesStateDir,
      sourcesStorePath,
      pluginConfig,
      hookEnv,
      localRoots,
      remoteGate,
      remotePolicy: () => normalizeRemoteConfig(pluginConfig, hookEnv),
      PreviewRefusal,
      LatestFailure,
      RemoteTransportError,
      parseSemver,
      isValidSemver,
      compareSemver,
      resolvePreviewPath,
      readArchiveFile,
      readArchiveManifest,
      validateArchiveIdentity,
      inspectLocalUpdateArchive,
      previewLocalUpdate,
      classifyPreviewLocation,
      previewLocalUpdateWithinRoots,
      resolveExplicitArtifactRoot,
      latestLocalUpdate,
      versionsLocalUpdate,
      newestEntry,
      versionsPayload,
      allowedArtifactRoots,
      permittedArtifactRoots,
      isBlockedIpAddress,
      classifyRemoteUrl,
      normalizeRemoteConfig,
      httpsTransport,
      makeGuardedLookup,
      safeRequestHeaders,
      normalizeRepoSlug,
      sourceEntryHasControlCharacter,
      classifySourceEntry,
      normalizeSourceItems,
      parseSourcesStoreDocument,
      readSourcesStore,
      commitSourcesStore,
      sourcesEnvelope,
      normalizeReleaseTag,
      releaseArchiveName,
      composedAssetUrl,
      listGitHubReleases,
      previewGitHubRelease,
      previewRemoteUpdate,
    },
  }
}
