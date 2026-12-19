/**
 * src/updater/client.ts —— 嵌入式通用 updater 客户端（机械拆分自 v0217 冻结版 src/client/index.ts，
 * 冻结 SHA 940cc5973cf1cf4899f565087d9afce9a05d523637b457075ba62cd5c925ee56）。
 *
 * 形态契约（与 src/updater/embed-build.mjs / scripts/build.mjs 一致）：
 * - 本文件是 CJS 工厂体片段 + 可擦除 TS 类型：无 import/export、无 require。
 *   构建侧按「const EMBEDDED_UPDATER_CONFIG = <深冻结 JSON> → 本文件 → src/client/index.ts」
 *   纯拼接进同一个 ModuleLoader factory，再由 node:module.stripTypeScriptTypes 擦除类型。
 * - React 绑定（createElement/useState/useEffect/useRef…）来自同一 factory 里入口文件
 *   的唯一共享 require('react')（两侧之间允许共享的只有这一份 React require）；
 *   本文件不反向依赖用量统计：入口的同名顶层 util（isPlainObject/detectLang/…）
 *   由本工厂闭包内的同名声明 shadow，两侧零交叉引用。
 * - 产品身份全部来自归一化 config（normalizeUpdaterConfig 的深冻结产物，经
 *   EMBEDDED_UPDATER_CONFIG 注入）：packageName/apiBase/storageKey/overlayId/
 *   localePrefix/stylesheetId/namespace；协议子路径固定不变
 *   （/local-update/preview|metadata|versions、/remote-update/preview|releases|release-preview）。
 * - localStorage 历史键不在本文件出现：消费方显式读 legacy 值并经 options.legacyValue 传入，
 *   本模块只按 config.storageKey 读写自己的存储。
 *
 * 工厂返回结构：
 * - mount(ctx) → UpdaterMountHandle | null：注册官方 shell.overlay 条目（id=config.overlayId）、
 *   注入本实例样式（id=config.stylesheetId，规则全部限定在本实例 scope class 之下）、
 *   经 ctx.effect 注册订阅/清理；返回 { controller, public, dispose }。
 *   · controller：完整 LocalUpdateController（消费方 adapter 用——用量页的 LocalUpdateButton
 *     需要它提供 open/close 与 busy/open 状态）。
 *   · public：只暴露 open / check / getSnapshot / subscribe / dispose 五项给泛化消费方
 *     （冻结对象）；check/getSnapshot 来自 controller lane 的 patch —— 已合并。
 *   · dispose：dispose 本实例控制器（幂等；样式与 overlay 的回收走 ctx.effect）。
 * - __test：原 v0217 exports.__test 的全部 updater 出口（LocalUpdateButton 留在消费方）+
 *   本实例的 ids/endpoints/scopeClass/styleText 供定向测试与 CSS 范围断言使用。
 *
 * controller hook（已接线）：mount() 内的 createLocalUpdateController 调用点按
 * controller.patch（.updater-v0217-lanes/check-controller）传入三个只读配置
 * checkOnOpen/configuredSources/currentVersion（同见 configView）；controller patch 只进
 * 控制器/类型/测试出口三个域，UI 渲染、图表、Host、RPC 形状零改动。
 * display.showSourceManager=false 是本文件的 UI 展示口径：只裁掉来源管理入口并在主弹窗
 * 用短名+既有红「!」徽章列出失败来源，控制器与安全闸一字不动。
 *
 * 与冻结版的逐字节差异（仅身份配置化，其余为原样搬移）：
 * - 端点常量改为 config.apiBase + 固定子路径；UPDATE_PACKAGE/SOURCE_STORAGE_KEY/
 *   OVERLAY_ID/NS(localePrefix)/STYLE_ID(stylesheetId)/PLUGIN_TAG(packageName) 改读 config；
 *   弹窗/子弹窗/输入/tooltip 的 HTML id 与 SOURCE_FAIL_TIP_PREFIX 改为 namespace 派生。
 *   下文搬移而来的历史注释仍写 /api/dsh-model-usage/…，那是 0.2.7–0.2.16 的产品口径记录，
 *   实际前缀一律是 config.apiBase + 固定子路径。
 * - update CSS 组原样进本文件，注入时统一加实例 scope 前缀（namespace+'-updater-scope'），
 *   根层 .dshmu-dialog-layer 用复合选择器限定；DOM 类名与全部 data-dshmu-* 标记不动。
 * - 新增：本实例 scope 下的 .dshmu-refresh 控件样式拷贝（弹层不在 .dshmu-shell 内，
 *   不依赖消费方样式也能成立）与 legacy 一次性迁移 seedLegacySourcesOnce
 *   （0.2.21 起删除：迁移并入控制器的首次权威 GET，见下条）。
 * - 0.2.19：来源行显示口径从「短名（sourceShortName）」改为「真实完整地址
 *   （SourceAddress 组件：实测中间缩略「开头…结尾」+ 悬停/focus 同宽盒内 WAAPI
 *   走马灯 + prefers-reduced-motion/无 WAAPI 降级）」；sourceShortName 只留作兼容
 *   出口。新增 CSS 全部是扁平选择器（scopeUpdaterStyleRules 只吃扁平规则，本文件
 *   绝不出现 @media/@keyframes），滚动动效走 Web Animations API，不需要 keyframes。
 * - 0.2.20：来源行外壳拆两层 —— li.dshmu-source-row 不再画边框，只当稳定两列 grid
 *   （内框 .dshmu-source-row-box 三列 + 20px 框外徽章 rail）；红「!」徽章移出显示框
 *   右缘，Edit/Remove 整体右移；SourceAddress 口径与数据/文案零改动。
 * - 0.2.21：来源清单的唯一事实改为宿主来源文件（GET local-update/sources 读、PUT 乐观写）。
 *   控制器：单实例 GET 合流通道（打开来源管理 / 每次启动 check 各重读一次）、缺文件一次性
 *   迁移（v0220 namespaced 键原文 > 注入 legacy 行 > config 默认按序补足，≤20；Host 已存在
 *   含空 items:[] 永远优先，绝不写浏览器存储）、add/remove/edit 改异步 PUT baseRevision
 *   （409 只重读一次，绝不按旧 index 套行）；seedLegacySourcesOnce 删除（mount 改传只读
 *   legacy items）。运输层（端点常量 + createLocalUpdateFace 接线）由
 *   .sources-v0221-lanes/transport/client.transport-sources.patch（e302ddb0…，纯新增 lane）
 *   按符号合入：SOURCES_ENDPOINT/SOURCES_REVISION_*、UpdateSourcesList/UpdateSourcesSaveInput、
 *   SourcesFetchLike、fetchSourcesList/saveSourcesList、face 第 7 注入参 sourcesFetchImpl
 *   与 face.listSources()/face.saveSources() 接线；信封解析只保留 transport 的严格
 *   parseSourcesEnvelope（坏信封/坏条目抛 sources-protocol，绝不部分采纳）。
 */

interface EmbeddedUpdaterConfigLike {
  packageName: string;
  namespace: string;
  apiBase: string;
  storageKey: string;
  overlayId: string;
  localePrefix: string;
  stylesheetId: string;
  manifest?: { name?: string; version?: string };
  check?: { onOpen?: boolean };
  display?: { showSourceManager?: boolean };
  sources?: readonly string[];
}

interface EmbeddedUpdaterOptionsLike {
  /** 消费方显式传入的历史来源存储原文（legacy 键名只存在于消费方；本模块不持有键名）。 */
  legacyValue?: unknown;
}

function createEmbeddedUpdaterClient(
  config: EmbeddedUpdaterConfigLike,
  options?: EmbeddedUpdaterOptionsLike,
) {


  /* ------------------------------------------------------------------ *
   * 身份：只从归一化 config 读（fail closed —— 身份字段缺失整包拒绝装配）。
   * ------------------------------------------------------------------ */

  if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
  const identityKeys: string[] = ['packageName', 'namespace', 'apiBase', 'storageKey', 'overlayId', 'localePrefix', 'stylesheetId'];
  for (let identityIndex = 0; identityIndex < identityKeys.length; identityIndex += 1) {
    const identityValue = (config as Record<string, unknown>)[identityKeys[identityIndex]];
    if (typeof identityValue !== 'string' || identityValue === '') return null;
  }

  const packageName: string = config.packageName;
  const ns: string = config.namespace;
  const apiBase: string = config.apiBase;
  /** 每个实例自己的 CSS 作用域类：所有 updater 规则限定在它之下，实例之间互不可见。 */
  const UPD_SCOPE_CLASS: string = ns + '-updater-scope';
  /**
   * 0.2.17：display.showSourceManager 的展示口径（只影响本实例 UI，不碰控制器与安全闸）：
   * - false：弹窗内不渲染任何「来源管理」入口（opener 一并消失，「本地浏览」随之不可达）；
   *   一次检查里失败的来源改在主弹窗用「完整地址（SourceAddress）+ 既有红「!」徽章」
   *   逐条列出（0.2.19 起行内不再用短名）；短句只活在徽章的按需 tooltip 里。
   * - true / 字段缺省：既有来源管理可用（缺省 = 不因为配置省略而砍功能）。
   */
  const SHOW_SOURCE_MANAGER: boolean = !(config.display !== undefined && config.display !== null
    && config.display.showSourceManager === false);

/** 本地更新预览：仅校验宿主机 .tgz 并返回官方安装可用的 spec/name/version，不安装。 */
const PREVIEW_ENDPOINT = apiBase + '/local-update/preview';
/**
 * 0.2.11：不扫描的元数据通道（同源 GET，Host 侧零文件系统访问）。
 * 回答「正在运行的是哪个版本」与「哪些目录被允许作为显式来源」，
 * 因此版本列表的新旧判定不再依赖任何目录扫描。
 */
const METADATA_ENDPOINT = apiBase + '/local-update/metadata';
/**
 * 0.2.7 起就存在的只读列表路由；0.2.11 只接受**显式**的宿主机目录参数：
 * GET /api/dsh-model-usage/local-update/versions?dir=<绝对目录>。
 * 无 dir 的调用在 0.2.11 的 Host 上是 400 dir-required，本客户端永不那样调用。
 */
const VERSIONS_ENDPOINT = apiBase + '/local-update/versions';
/** 0.2.11：目录来源的查询参数名（Host 冻结的口径：param 是 dir，不是 path）。 */
const VERSIONS_DIR_PARAM = 'dir';
/** 0.2.11：元数据里最多采纳的允许目录数；超出只计数，绝不多渲染。 */
const ALLOWED_ROOTS_MAX = 20;
/** 0.2.11：Host 允许目录的三种出处；其它值按不合法丢弃。 */
const ALLOWED_ORIGIN_SET: Record<string, boolean> = { config: true, env: true, workspace: true };
/** 0.2.7：Host 目前唯一真实可用的来源。GitHub 只是占位文案，不是这个值。 */
const UPDATE_SOURCE_KIND = 'local';
/**
 * 0.2.9：远程仓库地址的只读预检端点（同源 POST）。浏览器永不直连 GitHub：
 * Host 自己下载、自己校验，并回答「是不是本包、哪个版本、可安装规格是什么」。
 * 契约（与 src/host 的 REMOTE_UPDATE_PREVIEW_PATH 逐字一致）：
 *   请求 application/json，键集合恰好 {url}，url ≤2048、无控制符；
 *   200 {spec,name,version,source:{kind:'remote',host,path},archive:{filename,bytes,sha256}}；
 *   非 200 {error:<受限 code>,message:<固定短句>}。
 * Host 另有一条可选的能力探测读取（远程状态），本客户端不调用它：没有用户点击就没有任何请求，
 *   文案也不依赖它。
 */
const REMOTE_PREVIEW_ENDPOINT = apiBase + '/remote-update/preview';
/** 0.2.9：远程预检的请求体字段名。本机预览用的是 path，两者永不互换。 */
const REMOTE_PREVIEW_FIELD = 'url';
/**
 * 0.2.13：GitHub Releases 来源的两条同源路由（宿主 lane repo213-host 注册，
 * 口径见 workspace 根 contract-213-releases.md §1/§4/§5/§7）。
 * 触发点只有两个，都在用户手上：显式「检查」/显式「加载更多」→ …/releases；
 * 某个可安装 tag 上的「安装」→ …/release-preview。
 * 两条都只有 POST：没有 GET 形态、没有页面加载调用、没有轮询、没有自动重试，
 * 列表期间 Host 也绝不下载任何资产（contract §5：listing 里永远没有 spec）。
 */
const REMOTE_RELEASES_ENDPOINT = apiBase + '/remote-update/releases';
const REMOTE_RELEASE_PREVIEW_ENDPOINT = apiBase + '/remote-update/release-preview';
/**
 * 0.2.21（transport lane）：服务端来源清单的两条同源路由（Host 契约冻结）：
 *   GET  {apiBase}/local-update/sources →
 *     200 {package,exists,revision,items}。missing 是 exists:false + revision:'missing'
 *     + items=Host 配置默认规范来源；已存在是 exists:true + 64 位小写 sha256 revision。
 *   PUT  同路径，body 严格 {baseRevision,items}、content-type application/json →
 *     200 同形状（exists:true + 新 revision）；409 → source-write-conflict。
 *   非 200 只回受限错误码（source-list-invalid / source-list-unavailable …）；
 *   本客户端绝不外泄请求路径或下游响应原文，也绝不假成功。
 */
const SOURCES_ENDPOINT = apiBase + '/local-update/sources';
/** 0.2.21：清单不存在时 Host 冻结的 revision 令牌（无其它「缺失」拼写）。 */
const SOURCES_REVISION_MISSING = 'missing';
/** 0.2.21：已存在清单的 revision 形状（64 位小写 sha256；与 SHA256_HEX_RE 同一口径）。 */
const SOURCES_REVISION_RE = /^[0-9a-f]{64}$/;
/** 0.2.13：列表/预览的请求体键集合，逐字与 Host 一致，不多不少。 */
const REMOTE_RELEASES_REPO_FIELD = 'repo';
const REMOTE_RELEASES_PAGE_FIELD = 'page';
const REMOTE_RELEASE_PREVIEW_TAG_FIELD = 'tag';
/** 0.2.13：仓库 slug 语法（contract §2 一字不差），规范形态一律小写。 */
const GITHUB_REPO_SLUG_RE = /^[a-z0-9._-]{1,100}\/[a-z0-9._-]{1,100}$/;
/** 0.2.13：规范仓库地址 —— 仅此一种 URL 形态算「仓库」：没有多余路径、query、fragment、凭据、端口。 */
const GITHUB_REPO_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})(?:\.git)?$/i;
/** 0.2.13：裸 github.com/owner/repo（www. 与 .git 尾巴、结尾斜杠都可以有）指的是同一个仓库。 */
const GITHUB_REPO_BARE_RE = /^(?:www\.)?github\.com\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})(?:\.git)?\/?$/i;
/** 0.2.13：一段仓库名的形状；裸 owner/repo 只有在「不像主机名、不像归档」时才算仓库。 */
const REPO_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
/** 0.2.13：release tag 语法（contract §2）：无空白无控制符，且必须是 v<严格 semver> 或 <严格 semver>。 */
const RELEASE_TAG_RE = /^[A-Za-z0-9._-]{1,128}$/;
const RELEASE_TAG_VERSION_RE = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;
/** 0.2.13：Host 若没有回显 `limits.maxPages`，按客户端硬上限对待（宿主 lane 已把上限定为 20）。 */
const RELEASE_PAGE_HARD_MAX = 20;
/** 0.2.13：一条仓库来源最多渲染的行数（与 Host 的 perPage=100 同阶；超出只计数并说明）。 */
const RELEASE_ROWS_PER_SOURCE_MAX = 100;
/** 0.2.13：一行最多采纳的 reason 短码数；再多只计数，绝不把长文挤进表格。 */
const RELEASE_REASONS_MAX = 8;
/** 0.2.13：列表里 pagination 四种取值；其它一律折成 'link-invalid'（更保守的那一侧）。 */
const RELEASE_PAGINATION_SET: Record<string, boolean> = {
  'link-validated': true,
  'link-invalid': true,
  'link-absent': true,
  'not-requested': true,
};
/** 0.2.13：预览回执里 digest.basis 的取值。校验和旁文件（SHA256SUMS.txt）是安装的必备前提，
 * 所以 Host 只会回答 'sums+api' 或 'sums'；'api' 单独出现按不合法丢弃（宿主 lane 已冻结这一点）。 */
const RELEASE_DIGEST_BASIS_SET: Record<string, boolean> = {
  'sums+api': true, 'sums': true,
};
/** 0.2.13：资产展示名的形状（Host 已消毒；这里只做二次消毒，不是白名单业务判定）。 */
const RELEASE_ASSET_NAME_RE = /^[A-Za-z0-9._@+-]{1,200}$/;
/** 0.2.13：仓库 slug 的原始输入上限。 */
const RELEASE_REPO_MAX_LENGTH = 512;
/** 0.2.9：宿主机路径的既有上限（与 isHostAbsolutePath 同口径）。 */
const UPDATE_PATH_MAX_LENGTH = 4096;
/** 0.2.9：Host 对远程 URL 的硬上限；超长一律不提交，不做半截请求。 */
const UPDATE_REMOTE_MAX_LENGTH = 2048;
/**
 * 0.2.9：「看起来是归档」的后缀识别 = .tgz/.tar.gz（允许 npm 的 #fragment 尾巴，
 * 与 isInstallSpec 的口径一致）。它只用来把归档形态从「目录」里排除，以及对 Host
 * 回执规格的形状复检；识别只用正则，绝不访问网络，也绝不打开文件。
 * 可保存/可检查的本机归档行只认 .tgz，见 LOCAL_ARCHIVE_ROW_RE。
 */
const LOCAL_ARCHIVE_RE = /\.(?:tgz|tar\.gz)(?:#.*)?$/i;
/**
 * 0.2.11 公开候选：一条本机归档来源必须以 `.tgz` 结尾（大小写与 Host 的
 * ARTIFACT_FILE_PATTERN 完全一致，`x.TGZ` 也一样不会进列表）。Host 的严格布局
 * （<允许根>/v<semver>/<包名>-<同 semver>.tgz）不接受任何 .tar.gz 拼写，
 * 那种路径只会在预览里得到 403 path-not-allowed，所以这里就不让它可以被保存或被检查。
 * 远程来源不受影响：https 归档链接仍以 .tgz/.tar.gz 两种拼写为准（Host 侧未变）。
 */
const LOCAL_ARCHIVE_ROW_RE = /\.tgz(?:#.*)?$/;
/** 0.2.9：https URL 的最小形状：有主机名、有至少一段路径，中间不许有任何空白。 */
const HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9._-]+(?::\d{1,5})?(?:\/\S*)?$/;
/** 0.2.9：裸 github.com/owner/repo（无协议）——提交前归一为 https://，裸串从不出门。 */
const GITHUB_BARE_RE = /^(?:www\.)?github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\.git)?\/?$/i;
/** 0.2.9：URL 的 authority 段（截出主机名，用于文案与形状再校验）。 */
const URL_AUTHORITY_RE = /^https:\/\/([^/?#]+)/;
/** 0.2.9：主机名形状：无凭据（不含 @）、无空白；端口单独剥掉。 */
const URL_HOSTNAME_RE = /^[a-z0-9]([a-z0-9._-]{0,251}[a-z0-9])?$/i;
/** 0.2.9：控制符/空白一旦出现就不提交；Host 侧同样拒绝，这里不让它白跑一趟。 */
const URL_UNSAFE_CHARS_RE = /[\u0000-\u0020\u007f]/;
/** 0.2.9：识别结果里远程来源的两种标签。 */
const REMOTE_HOST_GITHUB = 'github';
const REMOTE_HOST_HTTPS = 'https';
/** 0.2.9：Host 回显的来源主机只可能是这个形状，否则当作协议问题丢掉展示值。 */
const SAFE_HOSTNAME_RE = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/;
/** 0.2.9：Host 回显的来源路径只可能是这个形状（无 query/fragment/空白）。 */
const SAFE_REMOTE_PATH_RE = /^\/[A-Za-z0-9._@+~%/=-]{0,511}$/;
/** 0.2.9：Host 自检摘要的形状（64 位小写十六进制；只作自检，不是签名）。 */
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
/** 0.2.9：Host 回显文件名的形状。 */
const SAFE_FILENAME_RE = /^[A-Za-z0-9._@+-]{1,200}\.(?:tgz|tar\.gz)$/i;
/** 本地更新只允许替换这个包；preview 返回的 name 必须严格相等。 */
const UPDATE_PACKAGE = packageName;
/** 本地更新弹窗的稳定 id，按钮 aria-controls、焦点接管与测试共用。 */
const UPDATE_PANEL_ID = ns + '-local-update';
/** 弹窗标题的稳定 id，供 aria-labelledby 指向（不用 aria-label 复述长文案）。 */
const UPDATE_TITLE_ID = ns + '-local-update-title';
// 0.2.11：主弹窗不再有说明段落，UPDATE_DESC_ID 随之删除（子弹窗仍用各自的 desc id）。
/**
 * 0.2.10：来源列表的浏览器本机持久化 key。带作用域（插件 slug + 用途 + 结构版本），
 * 值是本包私有的 `{version:1,items:[string,…]}`；除它以外不写任何东西，
 * 也绝不写进包目录或 profile。上限见 SOURCE_MAX_ITEMS。
 */
const SOURCE_STORAGE_KEY = config.storageKey;
/** 0.2.10：持久化信封的结构版本；不认识的版本整份忽略（只计数，绝不当地址用）。 */
const SOURCE_STORE_VERSION = 1;
/** 0.2.10：可持久化的地址条数上限；超出只报 truncated + 计数，绝不静默覆盖已存项。 */
const SOURCE_MAX_ITEMS = 20;
/** 0.2.10：一次「检查」最多处理的候选地址数（已存 20 条 + 默认路径，仍截到 20 并说明）。 */
const SOURCE_CHECK_MAX_CANDIDATES = 20;
/** 0.2.10：一次检查最多逐条列出的失败短句数；超出只汇总计数。 */
const SOURCE_CHECK_MAX_FAILURES = 20;
/** 0.2.10：来源管理子弹窗标题的稳定 id（aria-labelledby）。 */
const SOURCE_MANAGER_TITLE_ID = ns + '-source-manager-title';
// 0.2.13：来源管理顶部那段说明整块删除，SOURCE_MANAGER_DESC_ID 随之删除
// （与 0.2.11 删掉主弹窗 UPDATE_DESC_ID 同一处理：不留悬空的 aria-describedby）。
/** 0.2.13：「本地浏览」那一层的标题/说明 id（这一层自己留了一句短说明，所以有 desc）。 */
const SOURCE_BROWSE_TITLE_ID = ns + '-source-browse-title';
const SOURCE_BROWSE_DESC_ID = ns + '-source-browse-desc';
/** 0.2.10：来源管理里那个紧凑新增输入框的稳定 id。 */
const SOURCE_INPUT_ID = ns + '-source-input';
/** 0.2.10：确认/回滚子弹窗的标题与说明 id。 */
const SUBDIALOG_TITLE_ID = ns + '-subdialog-title';
const SUBDIALOG_DESC_ID = ns + '-subdialog-desc';
/** DSH 官方覆盖层槽位：真弹窗挂在这里，不受统计页滚动容器裁剪。 */
const OVERLAY_SLOT = 'shell.overlay';
/** 覆盖层里的注册 id（与其它插件的 overlay 条目区分开）。 */
const OVERLAY_ID = config.overlayId;
/** 覆盖层条目的排序值：list 槽位内部自序，与其它插件的 overlay 互不影响。 */
const OVERLAY_ORDER = 20;
/** 焦点圈定用的可聚焦元素选择器（弹窗内 Tab 循环）。 */
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])',
  'textarea:not([disabled])', 'a[href]', 'summary', '[tabindex]:not([tabindex="-1"])',
].join(',');

/** locale 服务命名空间（仅当 ctx.locale 可用时使用）。 */
const NS = config.localePrefix;
/** 构建注入的包名（ModuleLoader id 同源），用于 style 标记回收。 */
const PLUGIN_TAG = packageName;
const STYLE_ID = config.stylesheetId;

  /* ------------------------------------------------------------------ *
   * 文案：update.* 自带词典（zh/en）。0.2.17 拆分：原 DICT_* 的 update.* 键整体迁入；
   * 消费方词典只保留它自己的 'update.local'（按钮文案属于用量入口）。
   * ------------------------------------------------------------------ */

  const DICT_ZH: Record<string, string> = {
  'update.title': '本地更新',
  'update.panelAria': '本地更新',
  'update.hint': `填写 DSH 宿主机上的 .tgz 绝对路径。浏览器本机文件不会被上传；仅替换 ${packageName}。`,
  'update.pathLabel': '宿主机 tgz 路径',
  'update.pathPlaceholder': '/path/to/<package>-0.2.3.tgz',
  'update.check': '检查',
  'update.checking': '正在检查…',
  'update.confirmTitle': '确认本地更新',
  'update.confirmHint': '将用 Host 预览确认的包替换正在运行的同一插件。更新不会自动重启 DSH；需要重启时会明确提示。',
  'update.name': '包名',
  'update.version': '版本',
  'update.spec': '安装规格',
  'update.specHint': '安装使用 Host 预览返回的 spec，不由页面自行拼装。',
  'update.confirm': '确认更新',
  'update.back': '返回',
  'update.install': '正在安装…',
  'update.applying': '正在应用…',
  'update.cancelling': '正在取消…',
  'update.cancel': '取消安装',
  'update.cancelNote': '已进入应用阶段，无法取消。',
  'update.cancelFailed': '取消请求失败，请稍后重试。',
  'update.cancelUnavailable': '当前 Host 不支持取消安装。',
  'update.cancelled': '已取消；若 Host 已恢复文件，安装前版本保持不变。',
  'update.doneApplied': '已更新到 {version}，已生效。',
  'update.doneRestart': '已安装 {version}，重启 DSH 后生效（{reason}）。',
  'update.doneOverridden': '已安装 {version}，但被更高层覆盖；请到插件页核对。',
  'update.doneNoVersion': '更新已完成。',
  'update.failedTitle': '更新失败',
  'update.failedInstall': '安装没有完成；旧版是否保留取决于失败阶段。',
  'update.failedEnable': '新版本已安装但未能启动；旧版不再运行，请到插件页重试或重装。',
  'update.unknownTitle': '结果未知',
  'update.unknown': '没有收到 Host 的最终结果；安装可能仍在后台进行。请到插件页核对，不要重复提交。',
  'update.log': '日志：{path}',
  'update.openPlugins': '在插件页查看',
  'update.close': '关闭',
  'update.retry': '重试',
  'update.again': '再次更新',
  'update.edit': '修改路径',
  'update.managerUnavailable': '插件管理不可用，无法安装。',
  'update.packageFixed': `仅支持 ${packageName}。`,
  'update.pathLocked': '安装进行中，路径不可修改。',
  // 0.2.11：0.2.6 的「latest 检查」整条通道下线（Host 侧已 410 retired），
  // 因此 update.checkLatest / update.check* / update.checkFailed* 这些键一并删除。
  // 0.2.7：真弹窗 + 显式来源的版本列表。
  'update.dialogAria': '本地更新弹窗',
  'update.closeTip': '关闭弹窗（Esc）',
  'update.versionsTitle': '本次检查的可用版本',
  'update.versionsEmpty': `已保存的来源里没有可校验的 ${packageName} 包。`,
  'update.emptyNoSources': '还没有添加任何更新来源；先在「更新来源与自定义路径」里添加，再点「检查」。',
  'update.emptyAwaitCheck': '已保存 {count} 条来源；点页脚的「检查」才会逐条读取。',
  'update.statusNewest': '最新',
  'update.versionsCurrent': '正在运行的版本：{version}',
  'update.metadataUnavailable': '没有读到正在运行的版本；行内判定为「未知」，安装保持禁用。',
  'update.versionsTruncated': '该目录超出列表预算，结果已被截断；未列出的包仍可单独作为来源添加。',
  'update.versionsDropped': '已忽略 {count} 个无法校验的条目（字段不完整或不是本包）。',
  'update.versionsRowAria': '本机版本列表',
  'update.colVersion': '版本',
  'update.colStatus': '状态',
  'update.colAction': '操作',
  'update.statusCurrent': '当前',
  'update.statusNewer': '可更新',
  'update.statusOlder': '较旧',
  'update.installAction': '安装',
  'update.installNewerTip': '安装 {version}：先向 Host 预览，再由你显式确认。',
  'update.installCurrentTip': '{version} 正在运行，无需安装。',
  'update.installOlderTip': '{version} 比当前运行的版本旧；这里只说明官方回滚步骤，不会自动降级。',
  'update.rollingBack': '正在为 {version} 说明官方回滚步骤；本页没有预览，也没有安装。',
  'update.rollbackTitle': '降级需要官方回滚流程',
  'update.rollbackBody': '本页不会尝试降级安装。官方做法是在插件页先移除当前版本，再安装目标 tarball（用归档的旧 tarball 按 remove → install 的官方顺序回滚），并只在你显式确认后执行。',
  'update.rollbackTarget': '目标版本：{version}',
  'update.rollbackStepRemove': `第 1 步（官方 CLI）：dsh plugin --profile <name> remove ${packageName}`,
  'update.rollbackStepAdd': '第 2 步（官方 CLI）：dsh plugin --profile <name> add {path}',
  'update.rollbackFlow': '两步的顺序与校验都按 DSH 官方插件流程执行；每一步都需要你对该次操作明确批准。',
  'update.rollbackDismiss': '知道了',
  // 0.2.11：只读扫描根一行（update.rootLabel/rootUnknown）、来源单选（update.sourceLocalLabel/
  // sourceCustomLabel/sourceGroupAria）与 GitHub 占位（update.githubLabel/githubPlanned/
  // githubDisabledTip）全部删除：来源只剩「用户显式添加的行」。
  'update.sourceLabel': '宿主机目录、归档路径、GitHub 仓库或远程地址',
  'update.sourcePlaceholder': '/path/to/artifacts 或 /path/to/<package>-<版本>.tgz 或 owner/repo 或 https://github.com/owner/repo/releases/download/…',
  // 0.2.17：输入框下的类型/规则长说明（update.sourceHint*）与来源行的类型标签
  // （update.sourceKind*）整块删除：可访问名只靠 label/aria-label，不留悬空引用。
  // 0.2.13：来源管理里那组「允许目录」的内联清单整块删除，改由「本地浏览」这一层按需读取；
  // 所以 suggestTitle/suggestAdd/suggestSaved 三键一起删，只留下面这批 browse* 与 origin 标签。
  'update.sourceBrowse': '本地浏览',
  'update.browseTitle': '浏览 DSH 宿主机',
  'update.browseDesc': '只列 Host 已经允许的目录；点「列出」才会读取，选中的文件只回填到输入框，仍然要你点「添加」。',
  'update.browseNoRoots': 'Host 没有报告任何允许的目录（元数据里没有允许的目录）。',
  'update.browseRootsAria': 'DSH 宿主机允许的目录',
  'update.browseList': '列出',
  'update.browseListAria': '列出 {path} 里已校验的归档',
  'update.browseLoading': '正在读取 {path}…',
  'update.browseListed': '{path} 里已校验的归档',
  'update.browseNone': '这个目录里没有通过校验的归档。',
  'update.browseFilesAria': '可选择的归档',
  'update.browseChoose': '选用',
  'update.browseChooseAria': '把 {path} 填入来源输入框',
  'update.browseFillNote': '这只是回填输入框；点「添加」才会保存这条来源。',
  'update.browseCancel': '取消浏览',
  // 0.2.13：GitHub Releases 列表行 —— 状态、原因、续读与失败短句（zh/en 槽位必须一致）。
  'update.rowOriginRepo': '来自这次检查的 GitHub Releases 列表：Host 只读了已发布页面，没有下载任何资产；安装前还要一次经校验的 release-preview。',
  'update.installReleaseTip': '安装 {repo} 的 {tag}：先让 Host 取这一笔并校验，再让你确认。',
  'update.releaseBlocked': '不可安装',
  'update.rowsHidden': '受 {max} 行的显示上限，另有 {count} 行没有显示（它们仍在结果里，不是不存在）。',
  'update.reasonTagNameNotSemver': '该 tag 不是本插件能比较的版本号，这里仅供参考。',
  'update.reasonVersionNotNewer': '不比当前运行的版本更新——仅供查看。',
  'update.reasonNoTgzAsset': '该发行版根本没有 tar 包资产；GitHub 自动生成的“Source code”压缩包不是可安装包。',
  'update.reasonAssetNameMismatch': '仓库里有 tar 包，但文件名不是本插件在该版本应有的包名，说明它不是本发行版发布的那个文件。',
  'update.reasonAssetState': '某个资产尚未上传完成——tar 包和校验清单都算，所以现在都无法校验。',
  'update.reasonSumsMissing': '该发行版没有可用的校验清单——可能没有 SHA256SUMS.txt，也可能那个资产已经取不到了。无法校验的压缩包一律不提供安装入口。',
  'update.reasonDigestUnavailable': '既没有附带清单也没有公开摘要，无法确认这个压缩包的完整性。',
  'update.reasonDigestMissing': '只有附带清单里的摘要——GitHub 没有公开可供交叉校验的第二份摘要。',
  'update.reasonPrerelease': '预发布版本',
  'update.reasonDraft': '草稿发行版（匿名查询看不到草稿）',
  'update.reasonOther': '受限项 {code}',
  'update.loadMore': '读取 {repo} 的第 {page} 页',
  'update.releaseMoreAria': '{repo} 的续读',
  'update.releaseLoading': '正在读取 {repo} 的第 {page} 页…',
  'update.releaseLoaded': '{repo}：已读 {pages} 页，共 {rows} 行',
  'update.releaseCeiling': '已到 Host 允许的最后一页（第 {page} 页，上限 {max} 页）；更早的公开版本没有被读取。',
  'update.releaseNoNext': 'Host 没有给出可验证的下一页；这份列表不完整。',
  'update.releaseComplete': '这个仓库的已发布版本已全部列出。',
  'update.releaseRateInfo': 'GitHub 匿名配额：剩余 {remaining} / {limit}。',
  'update.releaseBusy': '已有一次检查在进行。本插件同一时刻只发一个请求。',
  'update.releaseRateLimited': 'GitHub 的匿名 API 配额已用完。没有下载任何发行版资产，也不会自动重试。请在 {seconds} 秒后再试{reset}。',
  'update.releaseRateWithReset': '（配额在 {resetAt} 恢复）',
  'update.releaseRateUnknown': 'GitHub 的匿名 API 配额已用完。没有下载任何发行版资产，也不会自动重试。请稍后再试。',
  'update.releaseNotFound': '在该仓库里找不到、或无法取得这个发行版（GitHub 也可能因法律原因屏蔽，在这里看起来一样）。',
  'update.releaseVersionMismatch': '压缩包里声明的版本与你所选发行版 tag 不一致，因此不提供安装入口。',
  'update.releaseAssetUrlMismatch': '发行版里给出的资产地址与本来源将要拼出的地址不一致，已拒绝。',
  'update.releaseSumsEntryMissing': '附带清单里没有这个压缩包的条目，无法从它确认摘要。',
  'update.releaseSumsMalformed': '附带清单不是可解析的校验和列表，不能作为凭据。',
  'update.releaseDigestMismatch': '压缩包摘要与本主机信任的某一份摘要不一致（清单与公开摘要这两路比对在取回任何压缩字节之前就会触发）；具体是哪一路只写进日志。',
  'update.releasesFailedNetwork': '无法连接 DSH 宿主机，这份仓库列表没有被读取。',
  'update.releasesFailedAuth': '登录状态已失效，这份仓库列表没有被读取。',
  'update.releasesFailedUnavailable': 'Host 没有这条仓库列表接口。',
  'update.releasesFailedServer': 'Host 没能读完这份仓库列表。',
  'update.releasesFailedProtocol': '仓库列表的响应不合法，整份被丢弃。',
  'update.releasesFailedRepoInvalid': '请以 owner/repo 形式填写仓库（或其规范的 GitHub 地址）——其他写法都不是合法来源。',
  'update.releasesFailedRepoNotAllowed': '本主机的目标允许清单里没有这个仓库——这句话不涉及该仓库是否真的存在。你填的地址会在发出任何请求之前就被拒；一次重定向落进未列出的仓库时，那一跳在中途被拒（此前对已列出地址的请求确实发生过），而那个仓库自始至终没有被访问。两种情况都不写盘、不暂存、不安装。请把确切的 owner/repo 写进 remoteUpdateAllowedRepos，或改选清单内的仓库。',
  'update.releasesFailedPageInvalid': '当前列表没有这个页码。',
  'update.releasesFailedTagInvalid': 'tag 必须是明确的版本号（v0.2.13 或 0.2.13）。',
  'update.releasesFailedTooLarge': '发行版列表超过可接受上限，因此整体拒绝，而不是读一半。',
  'update.releaseSumsTooLarge': 'SHA256SUMS.txt 附带文件超过可接受上限，已拒绝。',
  'update.releaseBodyTooLarge': '请求体超过本路由可接受的大小（4 KiB）；这与列表或校验清单无关，那两类另有说明。',
  'update.releaseFailedNoRequest': '本主机无法完成列表的准备。没有发出请求。',
  'update.releaseMalformed': '列表返回的不是可用的发行版数组，已拒绝。',
  'update.releaseTagNameNotComparable': '该发行版的 tag 不是可比较的版本号，因此没有进行预览。',
  'update.releaseRemoteDisabled': '本插件的远程来源处于关闭状态（remoteUpdateEnabled）。没有任何请求离开本机。',
  'update.releaseUpstreamError': '该仓库有回应，但没成功（服务端错误，或不是配额限制的那类拒绝）。没有暂存、没有写盘、没有解压、没有安装；压缩包这一步失败发生在读完校验清单之后，所以这里不承诺字节数。',
  'update.releaseUpstreamRedirect': '本主机从不跟随 API 请求的重定向，因此该回答被拒绝。这不是重定向死循环，也与下载发行版资产时那次正常跳转无关。',
  'update.releaseUnreachable': '根本连不上该仓库（域名解析、TLS、套接字、超时或跳转过多）。没有暂存、没有写盘、没有解压、没有安装——和上游错误一样，诚实的说法是关于暂存与安装，而不是关于字节数。',
  'update.releaseInvalidArchive': '下载没有返回可用的压缩包内容（空，或状态码不成功），因此在任何暂存之前就被拒绝——此时那份较小的校验清单已经读过了。',
  'update.suggestOrigin.config': '插件配置',
  'update.suggestOrigin.env': '环境变量',
  'update.suggestOrigin.workspace': '工作区',
  'update.sourceEdit': '编辑',
  'update.sourceEditSave': '保存',
  'update.sourceEditCancel': '取消',
  'update.sourceEditAria': '编辑第 {index} 条地址',
  'update.listError': '该目录的版本列表读取失败。',
  'update.listFailedNetwork': '无法连接 DSH 宿主机，版本列表读取未完成。',
  'update.listFailedAuth': '登录状态已失效，版本列表读取未完成。',
  'update.listFailedUnavailable': '版本列表接口不可用。',
  'update.listFailedServer': '宿主机没能完成版本列表读取。',
  'update.listFailedProtocol': '版本列表响应无效。',
  'update.listFailedCode': '版本列表读取失败（{code}）。',
  'update.listFailedDirRequired': 'Host 要求显式目录；这次没有带上目录参数，页脚不会再这样调用。',
  'update.listFailedDirInvalid': '这不是合法的宿主机绝对目录路径。',
  'update.listFailedDirNotAllowed': '该目录不在 Host 允许的列表里，Host 没有读取它。',
  'update.listFailedDirUnavailable': '该目录不存在、是符号链接、不是目录或不可读。',
  'update.listFailedDisabled': '运维已关闭本机更新检查（localUpdateCheck=false）；显式来源仍可逐个预览。',
  'update.previewInvalidPath': '请输入 DSH 宿主机上的绝对路径。',
  'update.previewInvalidAddress': '请输入 DSH 宿主机 .tgz 绝对路径，或 https 远程存档地址（.tgz 或 .tar.gz）。',
  'update.previewNotFound': '找不到该文件。',
  'update.previewUnreadable': '无法读取该文件。',
  'update.previewNotPackage': '该文件不是有效的 npm 包。',
  'update.previewWrongPackage': `该包不是 ${packageName}。`,
  'update.previewNotBundle': '该包没有声明 DSH bundle。',
  'update.previewTooLarge': '压缩包超过允许大小。',
  'update.previewNotRegular': '该路径不是普通文件。',
  'update.previewBadArchive': '该文件不是有效的 tgz。',
  'update.previewUnreadablePath': '无法读取该宿主机路径。',
  'update.previewInvalidRequest': '预览请求无效。',
  'update.previewUnauthorized': '登录状态已失效，请刷新页面后重试。',
  'update.previewUnsupported': '预览请求类型不受支持。',
  'update.previewNotNewer': '该版本不比当前运行的版本新。',
  'update.previewInvalidVersion': '压缩包中的版本号无效。',
  'update.previewFailedHost': 'Host 预览失败。',
  'update.previewTOCTOU': '预览后文件仍可能变化；Host 会在安装后校验包名与版本，不符时尝试恢复 profile。',
  'update.previewProtocol': 'Host 预览响应无效。',
  'update.previewNetwork': '无法连接 DSH 宿主机。',
  'update.previewUnavailable': '预览接口不可用（HTTP {status}）。',
  'update.previewFailed': '预览失败（{code}）。',
  // 0.2.9：单输入框的确认区与远程预检的短句（远程来源默认关闭）。
  'update.previewRemoteDisabled': '远程来源默认关闭：需要运维在该插件行开启 remoteUpdateEnabled，之后重试。',
  'update.previewRemoteBusy': 'Host 正在处理另一个远程请求，请稍后再试。',
  'update.previewRemoteUnreachable': 'Host 无法读取该远程地址（网络或代理限制）。',
  'update.previewProxyUnsupported': '配置了代理，Host 不会绕过它；请运维检查代理设置。',
  'update.previewUnsupportedForm': '该地址不是可直接安装的归档地址；GitHub 请使用 Releases 中的 .tgz 资产链接。',
  'update.previewAddressBlocked': '该地址被 Host 的地址策略拒绝（仅 https、允许的主机、非内网）。',
  'update.previewRemoteDigest': '下载内容的 SHA256 与 Host 的计算不一致，已拒绝。',
  'update.previewPathNotAllowed': 'Host 只允许预览本机允许的产物根目录下 v<版本> 子目录里的归档。',
  'update.previewSumsMissing': '该版本目录没有可用的 SHA256SUMS.txt，Host 无法校验这个归档。',
  'update.previewDigestMismatch': '归档的 SHA256 与 Host 认定的那条摘要不一致（本机归档看该版本目录的 SHA256SUMS.txt，远程看配置里的 pin），已拒绝。',
  'update.previewDirUnavailable': '这条归档所在的 Host 产物根目录不存在、是符号链接、不是目录或不可读，Host 没有预览它。',
  'update.previewStagingUnavailable': 'Host 无法写入暂存目录，远程预检未完成。',
  'update.previewRemoteFailed': 'Host 远程预检失败。',
  'update.previewRemoteUnavailable': '当前 Host 没有远程预检接口（HTTP {status}）。',
  // 0.2.10：来源管理子弹窗 + 串行检查 + 分层确认/回滚子弹窗。
  // 0.2.11：解释性短句 update.sourcesButtonTip / update.checkTip 删除（页脚只剩两个自解释按钮）。
  'update.sourcesButton': '更新来源与自定义路径',
  'update.footerAria': '更新操作',
  'update.sourcesListAria': '已保存的更新地址',
  'update.sourcesTitle': '更新来源与自定义路径',
  'update.sourcesAria': '更新来源管理',
  'update.sourceAdd': '添加',
  'update.sourceDelete': '删除',
  'update.sourceDeleteAria': '删除第 {index} 条地址',
  'update.sourcesEmpty': '宿主来源清单当前没有任何地址。',
  'update.sourcesCount': '已保存 {count} / {max} 条',
  'update.sourcesTruncated': '保存的地址已达 {max} 条上限，多出来的条目没有被恢复。',
  'update.sourcesDropped': '已忽略 {count} 条不合规的地址（含凭据、query、fragment 或形状不合法）；它们没有进入列表。',
  'update.sourcesReading': '正在读取宿主来源清单…',
  'update.sourcesSaving': '正在保存来源清单…',
  'update.sourcesChannelUnavailable': '更新来源通道不可用；无法读取或保存宿主来源清单。',
  'update.sourcesDone': '完成',
  'update.sourcesCloseTip': '关闭来源管理（Esc 返回更新弹窗）',
  'update.sourceErrorInvalid': '这条地址没有被保存：需要是 DSH 宿主机的绝对目录路径、以 .tgz 结尾的绝对归档路径（.tar.gz 拼写不在 Host 的严格布局里，不会被预览），或 https 远程存档地址，且不能含账号密码、?query 或 #fragment。',
  'update.sourceErrorDuplicate': '这条地址已经在列表里了。',
  'update.sourceErrorLimit': '最多保存 {max} 条地址；请先删除不再使用的条目。',
  'update.sourceErrorNotFound': '这一行已经不存在了。',
  // 0.2.21：宿主来源文件通道的读失败短句（浏览器存储旧码已随通道删除，绝不复用
  // 「浏览器不可用/易失」旧文案）；其余未知码由 sourceErrorText 折叠成 invalid 兜底。
  'update.sourceErrorUnavailable': '更新来源通道不可用，宿主来源清单没有读取。',
  'update.sourceErrorNetwork': '无法连接 DSH 宿主机，来源清单没有读取。',
  'update.sourceErrorReadInvalid': '宿主来源文件无法解析；本页保留当前显示，不会基于它写入。',
  'update.sourceErrorReadFailed': '宿主机这次没有读到来源清单，请稍后重试。',
  'update.sourceErrorUnauthorized': '登录状态已失效，请刷新页面后再管理来源。',
  // 0.2.21：PUT 失败（saveError）的短句 —— 冲突=已重读请重试；不可写=只读/不可写；
  // 宿主文件不是有效 JSON=这次没有覆盖；其余折叠成一句通用提示。
  'update.sourceSaveConflict': '来源清单刚被其他窗口修改，已重新读取；请基于当前清单重试。',
  'update.sourceSaveUnavailable': '宿主机这次无法写入来源文件（只读或不可写）；改动没有保存。',
  'update.sourceSaveInvalid': '宿主来源文件无法解析（不是有效 JSON）；这次改动没有覆盖它。',
  'update.sourceSaveFailed': '这次改动没有保存，请稍后重试。',
  'update.sourceEditLost': '要改的那一行已被其他窗口更新；内容已放回下方输入框，请重新选择。',
  // 0.2.21：主弹窗在尚未读取/读失败时的短句 —— 绝不把「没读到」说成「零来源」。
  'update.emptySourcesNotRead': '还没有读取宿主来源清单；点「检查」会先读取当前清单再判断。',
  // 0.2.17：来源行失败徽章（红「!」）的无障碍名；短原因一律走 runFailureText。
  'update.sourceFailAria': '这条来源检查失败；查看原因',
  'update.runRunning': '正在按顺序检查 {done} / {total} 条来源…',
  'update.runSummary': '检查完成：成功 {ok} 条，失败 {failed} 条，忽略 {dropped} 条。',
  'update.runTruncated': '候选来源超过 {max} 条上限；本次只检查了前面的 {max} 条。',
  'update.runAria': '来源检查结果',
  'update.statusUnknown': '未知',
  'update.installUnknownTip': '没有读到正在运行的版本，无法判断 {version} 是更新还是更旧；本页不安装未判定的条目。',
  'update.rowOriginDir': '来自这次检查的宿主机目录列表：Host 已逐个校验，安装规格由 Host 给出。',
  'update.rowOriginLocal': '来自这次检查的本机存档预览：Host 已校验，安装规格由 Host 给出。',
  'update.rowOriginRemote': '来自这次检查的远程预检：Host 已下载并校验，安装的是本机暂存件而非该地址。',
  'update.subdialogCloseTip': '关闭（Esc 返回上一级）',
  'update.confirmAria': '本地更新确认',
  'update.confirmRepo': '来源仓库与 tag',
  'update.confirmDigest': 'SHA256（Host 计算值与依据）',
  'update.rollbackAria': '官方回滚说明',
  'update.errorAlreadyInstalled': '该 tgz 的安装规格与已安装版本相同，Host 未开始安装；请换一个文件名或版本路径，本页不会自动卸载旧版。',
  'update.errorUnexpectedPackage': '安装结果不是预览确认的包/版本；Host 会尝试恢复 profile，请到插件页核对。',
  'update.errorNotBundle': '该包没有 DSH bundle；Host 会尝试恢复 profile，请到插件页核对。',
  'update.errorIncompatible': '该版本与当前 DSH 不兼容。',
  'update.errorOperation': '安装或启用过程出错。',
  'update.errorManager': '插件管理不可用，未开始安装。',
  'update.installRejected': 'Host 拒绝安装（{code}）。',
  'update.reasonNoHmr': '未启用 HMR',
  'update.reasonPackageMoved': '包目录发生变化',
  'update.reasonHostModule': '涉及 Host 自身模块',
  'update.reasonUnmanaged': '插件在 Loader 之外运行',
  'update.reasonComparison': '无法比较已加载模块',

  };

  const DICT_EN: Record<string, string> = {
  'update.title': 'Local update',
  'update.panelAria': 'Local update',
  'update.hint': `Enter the absolute path of a .tgz on the DSH host. Browser files are not uploaded; only ${packageName} can be replaced.`,
  'update.pathLabel': 'Host .tgz path',
  'update.pathPlaceholder': '/path/to/<package>-0.2.3.tgz',
  'update.check': 'Check',
  'update.checking': 'Checking…',
  'update.confirmTitle': 'Confirm local update',
  'update.confirmHint': 'The package confirmed by the Host preview replaces the running copy. The update never restarts DSH; a required restart is stated explicitly.',
  'update.name': 'Package',
  'update.version': 'Version',
  'update.spec': 'Install spec',
  'update.specHint': 'The install uses the spec returned by the Host preview; the page never assembles it.',
  'update.confirm': 'Update',
  'update.back': 'Back',
  'update.install': 'Installing…',
  'update.applying': 'Applying…',
  'update.cancelling': 'Cancelling…',
  'update.cancel': 'Cancel install',
  'update.cancelNote': 'The install is already being applied and can no longer be cancelled.',
  'update.cancelFailed': 'The cancellation request failed; try again shortly.',
  'update.cancelUnavailable': 'This Host does not support cancelling the install.',
  'update.cancelled': 'Cancelled; the earlier version remains if the Host restored it.',
  'update.doneApplied': 'Updated to {version}; it is active.',
  'update.doneRestart': 'Installed {version}; restart DSH to load it ({reason}).',
  'update.doneOverridden': 'Installed {version}, but a higher layer overrides it; check the Plugins page.',
  'update.doneNoVersion': 'The update finished.',
  'update.failedTitle': 'Update failed',
  'update.failedInstall': 'The install did not finish; whether the earlier version remains depends on the stage that failed.',
  'update.failedEnable': 'The new version is installed but did not start; the earlier version no longer runs. Retry or reinstall from the Plugins page.',
  'update.unknownTitle': 'Result unknown',
  'update.unknown': 'No final result arrived; the install may still be running. Check the Plugins page and do not resubmit.',
  'update.log': 'Log: {path}',
  'update.openPlugins': 'View in Plugins',
  'update.close': 'Close',
  'update.retry': 'Retry',
  'update.again': 'Update again',
  'update.edit': 'Change path',
  'update.managerUnavailable': 'Plugin management is unavailable; the install cannot run.',
  'update.packageFixed': `Only ${packageName} is supported.`,
  'update.pathLocked': 'The path cannot change while the install runs.',
  // 0.2.11: the whole 0.2.6 "latest" channel is retired host-side (410), so every
  // update.checkLatest / update.check* / update.checkFailed* key is gone.
  // 0.2.7: real modal + explicit-source version list.
  'update.dialogAria': 'Local update dialog',
  'update.closeTip': 'Close dialog (Esc)',
  'update.versionsTitle': 'Versions found by this check',
  'update.versionsEmpty': `No verifiable ${packageName} archive among the saved sources.`,
  'update.emptyNoSources': 'No update source has been added yet; add one under Update sources & custom path before pressing Check.',
  'update.emptyAwaitCheck': '{count} source(s) saved; they are read only when you press Check in the footer.',
  'update.statusNewest': 'Newest',
  'update.versionsCurrent': 'Running version: {version}',
  'update.metadataUnavailable': 'The running version could not be read, so rows stay Unknown and install stays disabled.',
  'update.versionsTruncated': 'That directory exceeded the list budget and the result was truncated; an unlisted archive can still be added as its own source.',
  'update.versionsDropped': 'Ignored {count} unverifiable entries (incomplete fields or a different package).',
  'update.versionsRowAria': 'Local version list',
  'update.colVersion': 'Version',
  'update.colStatus': 'Status',
  'update.colAction': 'Action',
  'update.statusCurrent': 'Current',
  'update.statusNewer': 'Newer',
  'update.statusOlder': 'Older',
  'update.installAction': 'Install',
  'update.installNewerTip': 'Install {version}: the Host previews first, then you confirm explicitly.',
  'update.installCurrentTip': '{version} is already running; nothing to install.',
  'update.installOlderTip': '{version} is older than the running version; this only explains the official rollback, it never downgrades.',
  'update.rollingBack': 'Showing the official rollback steps for {version}; nothing was previewed and nothing was installed.',
  'update.rollbackTitle': 'Downgrading needs the official rollback flow',
  'update.rollbackBody': 'This page never attempts a downgrade. The official flow removes the running version on the Plugins page and then installs the target tarball (rolling back with the archived older tarball, in the official remove → install order), and it only runs after your explicit confirmation.',
  'update.rollbackTarget': 'Target version: {version}',
  'update.rollbackStepRemove': `Step 1 (official CLI): dsh plugin --profile <name> remove ${packageName}`,
  'update.rollbackStepAdd': 'Step 2 (official CLI): dsh plugin --profile <name> add {path}',
  'update.rollbackFlow': 'Both steps follow DSH\'s official plugin flow for order and verification; each one needs its own explicit approval from you.',
  'update.rollbackDismiss': 'Got it',
  // 0.2.11: the read-only scan root (update.rootLabel/rootUnknown), the source radio labels
  // (update.sourceLocalLabel/sourceCustomLabel/sourceGroupAria) and the GitHub placeholder
  // (update.githubLabel/githubPlanned/githubDisabledTip) are deleted: a source is now only
  // ever a row the user added explicitly.
  'update.sourceLabel': 'Host directory, archive path, GitHub repository or remote address',
  'update.sourcePlaceholder': '/path/to/artifacts or /path/to/<package>-<version>.tgz or owner/repo or https://github.com/owner/repo/releases/download/…',
  // 0.2.17: the type/rule hint below the input (update.sourceHint*) and the per-row
  // type tag (update.sourceKind*) are gone; the accessible name is label/aria-label only.
  // 0.2.13: the inline allowed-roots list is gone from the source manager; it is reached through
  // the Browse layer instead, so suggestTitle/suggestAdd/suggestSaved are deleted with it and the
  // browse* keys below take their place (the origin labels stay, they name a root in that layer).
  'update.sourceBrowse': 'Browse host',
  'update.browseTitle': 'Browse the DSH host',
  'update.browseDesc': 'Only directories the Host already allows. Nothing is read until you press List, and choosing a file only fills the input — Add still has to be your click.',
  'update.browseNoRoots': 'The Host reported no allowed directories (the metadata carries none).',
  'update.browseRootsAria': 'Directories the DSH host allows',
  'update.browseList': 'List',
  'update.browseListAria': 'List verified archives in {path}',
  'update.browseLoading': 'Reading {path}…',
  'update.browseListed': 'Verified archives in {path}',
  'update.browseNone': 'No archive in that directory passed verification.',
  'update.browseFilesAria': 'Selectable archives',
  'update.browseChoose': 'Use',
  'update.browseChooseAria': 'Fill {path} into the source input',
  'update.browseFillNote': 'This only fills the input; pressing Add is what saves the source.',
  'update.browseCancel': 'Cancel browsing',
  // 0.2.13: GitHub Releases listing rows — status, reasons, continuation and failure copy
  // (the zh/en parameter slots below must stay identical).
  'update.rowOriginRepo': 'From this run\'s GitHub Releases listing: the Host only read published pages and downloaded no asset; installing still needs one verified release-preview.',
  'update.installReleaseTip': 'Install {tag} of {repo}: the Host fetches and verifies that one asset first, then you confirm.',
  'update.releaseBlocked': 'Not installable',
  'update.rowsHidden': '{max} rows is the display cap, so {count} more rows are not shown (they are still in the result, not missing).',
  'update.reasonTagNameNotSemver': 'The tag is not a version this package can compare, so it is listed for reference only.',
  'update.reasonVersionNotNewer': 'Not newer than the running version — listed for reference only.',
  'update.reasonNoTgzAsset': 'This release publishes no tarball at all; GitHub\'s automatic "Source code" archive is not an installable package.',
  'update.reasonAssetNameMismatch': 'A tarball exists, but its name is not this package\'s archive at this version, so it is not the file this release publishes.',
  'update.reasonAssetState': 'An asset has not finished uploading — this covers the tarball and the checksum sidecar, so nothing can be verified yet.',
  'update.reasonSumsMissing': 'There is no usable checksum manifest for that release — it may publish no SHA256SUMS.txt, or that asset may no longer be reachable. An archive we cannot verify is never offered for install.',
  'update.reasonDigestUnavailable': 'Neither a sidecar nor a published digest is available, so nothing can confirm this archive\'s integrity.',
  'update.reasonDigestMissing': 'Sidecar digest only — GitHub published no second digest to cross-check against.',
  'update.reasonPrerelease': 'Pre-release',
  'update.reasonDraft': 'Draft release (an unauthenticated query never sees drafts)',
  'update.reasonOther': 'constraint {code}',
  'update.loadMore': 'Read page {page} of {repo}',
  'update.releaseMoreAria': 'Continuation for {repo}',
  'update.releaseLoading': 'Reading page {page} of {repo}…',
  'update.releaseLoaded': '{repo}: {pages} pages read, {rows} rows',
  'update.releaseCeiling': 'This is the last page the Host allows (page {page} of at most {max}); older public releases were not read.',
  'update.releaseNoNext': 'The Host gave no validatable next page, so this listing is incomplete.',
  'update.releaseComplete': 'Every published release of this repository is listed.',
  'update.releaseRateInfo': 'GitHub anonymous quota: {remaining} of {limit} left.',
  'update.releaseBusy': 'A check is already running. This plugin makes one request at a time.',
  'update.releaseRateLimited': 'GitHub\'s anonymous API quota is used up for this address. No release asset was downloaded and nothing is retried automatically. Try again in {seconds} seconds{reset}.',
  'update.releaseRateWithReset': ' (quota resets {resetAt})',
  'update.releaseRateUnknown': 'GitHub\'s anonymous API quota is used up for this address. No release asset was downloaded and nothing is retried automatically. Try again a little later.',
  'update.releaseNotFound': 'That release is not found or not available at that repository (GitHub can also withhold one for legal reasons, which looks the same here).',
  'update.releaseVersionMismatch': 'The package inside that archive declares a different version than the release tag you picked, so it was not offered for install.',
  'update.releaseAssetUrlMismatch': 'The asset address in the release does not match the address this source would compose, so it was refused.',
  'update.releaseSumsEntryMissing': 'The sidecar has no entry for this archive, so its digest cannot be confirmed from it.',
  'update.releaseSumsMalformed': 'The sidecar is not a parseable checksum list, so it cannot attest anything.',
  'update.releaseDigestMismatch': 'The archive digest does not match one of the digests this host trusts. Two of those comparisons (pin against GitHub\'s published digest, and pin against the sidecar entry) fire before a single archive byte is fetched. The specific source goes to the log, not to this sentence.',
  'update.releasesFailedNetwork': 'Cannot reach the DSH host; the repository listing was not read.',
  'update.releasesFailedAuth': 'The session is no longer authorized; the repository listing was not read.',
  'update.releasesFailedUnavailable': 'This Host has no repository listing route.',
  'update.releasesFailedServer': 'The Host could not finish reading that repository listing.',
  'update.releasesFailedProtocol': 'The repository listing response was invalid and was dropped whole.',
  'update.releasesFailedRepoInvalid': 'Enter a repository as owner/repo (or its plain GitHub address) — nothing else is a source.',
  'update.releasesFailedRepoNotAllowed': 'This host\'s target allow-list does not name that repository — and this says nothing about whether the repository exists. For an address you named, the refusal happens before any request at all. For a redirect that lands in an unlisted repository, the hop is refused mid-chain (earlier requests to the allow-listed address already happened) and that repository is never contacted. Either way: nothing reaches disk, nothing is staged, nothing is installed. Add the exact owner/repo to remoteUpdateAllowedRepos, or pick an allow-listed one.',
  'update.releasesFailedPageInvalid': 'That page number is not available for this listing.',
  'update.releasesFailedTagInvalid': 'A tag must be a plain version (v0.2.13 or 0.2.13).',
  'update.releasesFailedTooLarge': 'The release listing is larger than the accepted limit, so it was refused instead of partially read.',
  'update.releaseSumsTooLarge': 'The SHA256SUMS.txt sidecar is larger than the accepted limit and was refused.',
  'update.releaseBodyTooLarge': 'The request body is larger than this route accepts (4 KiB); this is not about a listing or a checksum manifest, which keep their own codes.',
  'update.releaseFailedNoRequest': 'This host could not finish preparing the listing. No request was sent.',
  'update.releaseMalformed': 'The listing answer is not a usable release array, so it was refused.',
  'update.releaseTagNameNotComparable': 'That release\'s tag is not a comparable version, so no preview was made.',
  'update.releaseRemoteDisabled': 'Remote sources are off for this plugin (remoteUpdateEnabled). Nothing left this machine.',
  'update.releaseUpstreamError': 'The repository answered, but not successfully (a server-side error, or a refusal that is not a quota limit). Nothing was staged, written, extracted or installed. On the preview route an archive-step failure comes after the small SHA256SUMS.txt read, so this makes no claim about byte counts.',
  'update.releaseUpstreamRedirect': 'This host never follows a redirect on the API call, so the answer was refused instead. This is not a redirect loop, and it is unrelated to the normal redirect a release asset download takes.',
  'update.releaseUnreachable': 'The repository could not be reached at all (name lookup, TLS, socket, deadline, or too many redirects). Nothing was staged, written, extracted or installed; the honest claim here is about staging and installing, not about byte counts.',
  'update.releaseInvalidArchive': 'The download did not return a usable archive body (empty, or a non-success status), so it was refused before anything was staged — the small checksum manifest had already been read at that point.',
  'update.suggestOrigin.config': 'plugin config',
  'update.suggestOrigin.env': 'environment',
  'update.suggestOrigin.workspace': 'workspace',
  'update.sourceEdit': 'Edit',
  'update.sourceEditSave': 'Save',
  'update.sourceEditCancel': 'Cancel',
  'update.sourceEditAria': 'Edit address {index}',
  'update.listError': 'Reading that directory failed.',
  'update.listFailedNetwork': 'Cannot reach the DSH host; the version list was not read.',
  'update.listFailedAuth': 'The session is no longer authorized; the version list was not read.',
  'update.listFailedUnavailable': 'The version list endpoint is unavailable.',
  'update.listFailedServer': 'The host could not finish reading the version list.',
  'update.listFailedProtocol': 'The version list response was invalid.',
  'update.listFailedCode': 'Reading the version list failed ({code}).',
  'update.listFailedDirRequired': 'The Host requires an explicit directory; this client never calls the list route without one.',
  'update.listFailedDirInvalid': 'That is not a valid absolute host directory path.',
  'update.listFailedDirNotAllowed': 'That directory is not on the Host allow-list, so the Host never read it.',
  'update.listFailedDirUnavailable': 'That directory is missing, a symlink, not a directory, or unreadable.',
  'update.listFailedDisabled': 'The operator disabled local update checks (localUpdateCheck=false); explicit archive sources can still be previewed.',
  'update.previewInvalidPath': 'Enter an absolute path on the DSH host.',
  'update.previewInvalidAddress': 'Enter an absolute DSH host path to a .tgz, or an https remote archive address (.tgz or .tar.gz).',
  'update.previewNotFound': 'The file was not found.',
  'update.previewUnreadable': 'The file could not be read.',
  'update.previewNotPackage': 'The file is not a valid npm package.',
  'update.previewWrongPackage': `The package is not ${packageName}.`,
  'update.previewNotBundle': 'The package declares no DSH bundle.',
  'update.previewTooLarge': 'The archive is too large.',
  'update.previewNotRegular': 'The path is not a regular file.',
  'update.previewBadArchive': 'The file is not a valid tgz.',
  'update.previewUnreadablePath': 'The host path could not be read.',
  'update.previewInvalidRequest': 'The preview request is invalid.',
  'update.previewUnauthorized': 'Your session has expired; refresh the page and try again.',
  'update.previewUnsupported': 'The preview request type is unsupported.',
  'update.previewNotNewer': 'The version is not newer than the running copy.',
  'update.previewInvalidVersion': 'The archive declares an invalid version.',
  'update.previewFailedHost': 'The Host preview failed.',
  'update.previewTOCTOU': 'The file can still change after the preview; the Host checks name and version after installing and attempts to restore the profile on a mismatch.',
  'update.previewProtocol': 'The Host preview response is invalid.',
  'update.previewNetwork': 'Could not reach the DSH host.',
  'update.previewUnavailable': 'The preview endpoint is unavailable (HTTP {status}).',
  'update.previewFailed': 'Preview failed ({code}).',
  // 0.2.9: single-input confirm block and the remote preflight sentences (off by default).
  'update.previewRemoteDisabled': 'Remote sources are off by default: an operator must set remoteUpdateEnabled on this plugin row, then retry.',
  'update.previewRemoteBusy': 'The Host is already handling another remote request; try again shortly.',
  'update.previewRemoteUnreachable': 'The Host could not read that remote address (network or proxy restriction).',
  'update.previewProxyUnsupported': 'A proxy is configured and the Host will not bypass it; ask the operator to check the proxy settings.',
  'update.previewUnsupportedForm': 'That address is not an installable archive address; for GitHub use the .tgz asset link from Releases.',
  'update.previewAddressBlocked': 'The Host address policy refused that address (https only, allow-listed hosts, no private ranges).',
  'update.previewRemoteDigest': 'The downloaded SHA256 did not match the Host digest; the archive was refused.',
  'update.previewPathNotAllowed': 'The Host previews only archives inside a v<version> directory of one of its own allowed artifact roots.',
  'update.previewSumsMissing': 'That version directory has no usable SHA256SUMS.txt, so the Host cannot verify this archive.',
  'update.previewDigestMismatch': 'The archive SHA-256 did not match the digest the Host holds for it (SHA256SUMS.txt beside a local archive, the configured pin for a remote one); the archive was refused.',
  'update.previewDirUnavailable': 'The Host artifact root holding that archive is missing, a symlink, not a directory, or unreadable, so the Host did not preview it.',
  'update.previewStagingUnavailable': 'The Host could not write its staging directory; the remote preflight did not finish.',
  'update.previewRemoteFailed': 'The Host remote preflight failed.',
  'update.previewRemoteUnavailable': 'This Host has no remote preflight route (HTTP {status}).',
  // 0.2.10: source-manager sub-dialog, sequential check run, nested confirm/rollback dialogs.
  // 0.2.11: the explanatory one-liners update.sourcesButtonTip / update.checkTip are deleted.
  'update.sourcesButton': 'Update sources & custom path',
  'update.footerAria': 'Update actions',
  'update.sourcesListAria': 'Saved update addresses',
  'update.sourcesTitle': 'Update sources & custom path',
  'update.sourcesAria': 'Update source manager',
  'update.sourceAdd': 'Add',
  'update.sourceDelete': 'Remove',
  'update.sourceDeleteAria': 'Remove address {index}',
  'update.sourcesEmpty': 'The host source list currently has no addresses.',
  'update.sourcesCount': '{count} of {max} saved',
  'update.sourcesTruncated': 'The saved list already holds {max} addresses; the extra entries were not restored.',
  'update.sourcesDropped': 'Ignored {count} addresses that are not allowed (credentials, query, fragment or malformed); they never reached the list.',
  'update.sourcesReading': 'Reading the host source list…',
  'update.sourcesSaving': 'Saving the source list…',
  'update.sourcesChannelUnavailable': 'The update-sources channel is unavailable; sources cannot be read or saved.',
  'update.sourcesDone': 'Done',
  'update.sourcesCloseTip': 'Close source manager (Esc returns to the update dialog)',
  'update.sourceErrorInvalid': 'Not saved: use an absolute DSH host directory, an absolute path ending in .tgz (a .tar.gz spelling is outside the Host layout and can never be previewed), or an https remote archive address without credentials, ?query or #fragment.',
  'update.sourceErrorDuplicate': 'That address is already in the list.',
  'update.sourceErrorLimit': 'At most {max} addresses can be saved; remove an entry you no longer use first.',
  'update.sourceErrorNotFound': 'That row no longer exists.',
  // 0.2.21: short read-failure lines of the host source-file channel (the browser
  // storage codes are gone with that channel; never reuse the old volatile wording).
  'update.sourceErrorUnavailable': 'The update-sources channel is unavailable; the host source list was not read.',
  'update.sourceErrorNetwork': 'The DSH host is unreachable; the source list was not read.',
  'update.sourceErrorReadInvalid': 'The host source file cannot be parsed; nothing is written from it.',
  'update.sourceErrorReadFailed': 'The host could not read the source list this time; try again later.',
  'update.sourceErrorUnauthorized': 'Your session has expired; refresh the page before managing sources.',
  // 0.2.21: short lines for a failed PUT (saveError) — conflict = re-read and retry;
  // unwritable = read-only; unparsable file = this change did not overwrite it;
  // anything else folds into one generic line.
  'update.sourceSaveConflict': 'The list changed elsewhere and was re-read; retry against the current list.',
  'update.sourceSaveUnavailable': 'The host could not write the source file this time; the change was not saved.',
  'update.sourceSaveInvalid': 'The host source file is not valid JSON; this change did not overwrite it.',
  'update.sourceSaveFailed': 'The change was not saved; try again later.',
  'update.sourceEditLost': 'That row changed elsewhere; your text is in the box below — pick again.',
  // 0.2.21: main-dialog line while the list has not been read or the read failed —
  // never present "not read" as "no sources".
  'update.emptySourcesNotRead': 'The host source list has not been read yet; Check reads it before judging.',
  // 0.2.17: accessible name of the per-row failure badge; the short reason always goes
  // through runFailureText, never the raw server content or the saved address.
  'update.sourceFailAria': 'This source failed its check; view the reason',
  'update.runRunning': 'Checking saved sources in order: {done} of {total}…',
  'update.runSummary': 'Check finished: {ok} succeeded, {failed} failed, {dropped} ignored.',
  'update.runTruncated': 'More than {max} sources were queued; only the first {max} were checked.',
  'update.runAria': 'Source check results',
  'update.statusUnknown': 'Unknown',
  'update.installUnknownTip': 'The running version is unknown, so there is no basis to compare {version} with; an unclassified row is never installed.',
  'update.rowOriginDir': 'From this run\'s host directory listing: the Host verified each archive and supplied the install spec.',
  'update.rowOriginLocal': 'From this run\'s local archive preview: the Host verified it and supplied the install spec.',
  'update.rowOriginRemote': 'From this run\'s remote preflight: the Host downloaded and verified it, and installs the local staged archive, not the address.',
  'update.subdialogCloseTip': 'Close (Esc returns to the previous layer)',
  'update.confirmAria': 'Local update confirmation',
  'update.confirmRepo': 'Source repository and tag',
  'update.confirmDigest': 'SHA256 (computed by the Host) and basis',
  'update.rollbackAria': 'Official rollback guidance',
  'update.errorAlreadyInstalled': 'This tgz has the same install spec as the installed copy, so the Host did not start; use a different file name or version path. This page never uninstalls the old copy.',
  'update.errorUnexpectedPackage': 'The install produced another package or version than the preview confirmed; the Host attempts to restore the profile. Check the Plugins page.',
  'update.errorNotBundle': 'The package declares no DSH bundle; the Host attempts to restore the profile. Check the Plugins page.',
  'update.errorIncompatible': 'The version is incompatible with this DSH.',
  'update.errorOperation': 'The install or activation failed.',
  'update.errorManager': 'Plugin management is unavailable; nothing was installed.',
  'update.installRejected': 'The Host refused the install ({code}).',
  'update.reasonNoHmr': 'HMR is off',
  'update.reasonPackageMoved': 'the package directory moved',
  'update.reasonHostModule': 'a Host module is involved',
  'update.reasonUnmanaged': 'the plugin runs outside the Loader',
  'update.reasonComparison': 'loaded modules could not be compared',

  };

  const DICTS: Record<string, Record<string, string>> = { zh: DICT_ZH, en: DICT_EN };

/** 语言探测：navigator.languages 优先，zh* → zh，其余 → en。 */
function detectLang(): string {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (nav) {
    const langs: unknown[] = Array.isArray(nav.languages) && nav.languages.length > 0
      ? nav.languages as unknown[]
      : (typeof nav.language === 'string' && nav.language ? [nav.language] : []);
    for (const tag of langs) {
      if (typeof tag === 'string' && /^zh/i.test(tag)) return 'zh';
    }
  }
  return 'en';
}

function interpolate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match);
}

/** 词典直译（ctx.locale 不可用时的回退）。 */
function dictionaryTranslate(key: string, params?: Record<string, unknown>): string {
  const lang = detectLang();
  const dict = DICTS[lang] || DICT_EN;
  const template = dict[key] !== undefined ? dict[key] : DICT_EN[key];
  return interpolate(template !== undefined ? template : key, params);
}

/**
 * 宿主 locale 服务查不到键时会原样回吐键名（可能是裸 `history.prev`，
 * 也可能带命名空间前缀 `dshModelUsage.history.prev`）。0.2.3 装到真实 DSH 上
 * 露出的一串裸键就是这么来的。凡是这种输出都当作「没翻出来」处理：
 * 只有整串是点分标识符、并且去掉最前面的命名空间段后正好等于 key 时才判裸键，
 * 因此带插值参数的正常文案（`第 2 / 3 页`）不会被误伤。
 */
const RAW_KEY_SHAPE = /^[A-Za-z0-9_$]+(?:\.[A-Za-z0-9_$-]+)+$/;

function looksLikeRawKey(output: unknown, key: string): boolean {
  if (typeof output !== 'string') return true;
  const text = output.trim();
  if (text === '') return true;
  if (text === key) return true;
  if (!RAW_KEY_SHAPE.test(text)) return false;
  const parts = text.split('.');
  const keyParts = key.split('.');
  if (parts.length <= keyParts.length) return false;
  return parts.slice(parts.length - keyParts.length).join('.') === key;
}

/** 先问宿主翻译器，命中失败/抛错/回吐裸键时回退自带词典（并补插值）。 */
function safeTranslate(bound: Translate, key: string, params?: Record<string, unknown>): string {
  let out: unknown;
  try {
    out = bound(key, params);
  } catch {
    return dictionaryTranslate(key, params);
  }
  return looksLikeRawKey(out, key) ? dictionaryTranslate(key, params) : (out as string);
}

/** 优先走 Client locale 服务（随界面语言切换），失败回退自带词典。 */
function createTranslator(ctx?: ClientContextLike): Translate {
  const locale = ctx && ctx.locale;
  if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
    try {
      locale.register(NS, DICTS);
    } catch {
      /* 命名空间已注册（重复激活）：词典仍在，直接绑定。 */
    }
    try {
      const bound = locale.bind(NS);
      if (typeof bound === 'function') {
        return (key, params) => safeTranslate(bound as Translate, key, params);
      }
    } catch {
      /* 绑定失败：回退自带词典。 */
    }
  }
  return dictionaryTranslate;
}

  function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }


/* 拆分说明：消费方引用的 Translate 与共享 infra 类型在入口文件里各有一份原样拷贝；
 * 本工厂闭包内的同名声明把它们 shadow 进 updater 视图（类型整体可擦除，零运行时产物）。 */

type Translate = (key: string, params?: Record<string, unknown>) => string;

/* ------------------------------------------------------------------ *
 * 本地更新：Host 预览 + 官方 pluginManager.installBundle
 * ------------------------------------------------------------------ */

/**
 * Host 预览成功返回；客户端只逐字使用这三项，不自行拼装 spec。
 * 0.2.9：origin 说明这份权威结果来自哪条通道 —— 'local' = 本机存档预览，
 * 'remote' = 远程来源经 Host 预检确认。缺省按 'local' 处理（旧 Host/旧替身）。
 */
interface LocalUpdatePreview {
  spec: string;
  name: string;
  version: string;
  origin?: LocalUpdateOrigin;
  /** 0.2.9：远程来源的展示摘要（Host 已消毒）；本机预览没有这两项。 */
  source?: RemotePreviewSource;
  archive?: RemotePreviewArchive;
  /** 0.2.13：仓库通道独有 —— 我提交的那一对 repo/tag 的回显（客户端逐字比对后才用）。 */
  repoSource?: RepoPreviewSource;
  /** 0.2.13：仓库通道独有的校验和对账摘要（Host 已把资产与本包清单都算过一遍）。 */
  digest?: RepoPreviewDigest;
}

/** 0.2.13：一条已确认安装目标的来源通道（Host 预览回执只会是这三者之一）。 */
type LocalUpdateOrigin = 'archive' | 'remote' | 'repo';

/**
 * 0.2.13：仓库预览回执里的来源（contract §7 + 宿主 lane 冻结口径）：
 * `path` 是真正取到那笔资产的最终一跳路径，永不含 query；repo/tag 必须等于我提交的那一对。
 */
interface RepoPreviewSource {
  host: string;
  repo: string;
  tag: string;
  path: string;
}

/** 0.2.13：仓库预览回执里的校验和对账摘要；basis 只会是 'sums+api' 或 'sums'。 */
interface RepoPreviewDigest {
  computed: string;
  api: string | null;
  sums: string | null;
  basis: string;
}

/** 0.2.9：Host 回显的远程来源：只有主机名与路径，绝无 query/fragment。 */
interface RemotePreviewSource {
  host: string;
  path: string;
}

/** 0.2.9：Host 暂存归档的展示摘要；sha256 只是 Host 的自检摘要，不是签名。 */
interface RemotePreviewArchive {
  filename: string;
  bytes: number;
  sha256: string;
}

/** 0.2.13：一条来源的识别结果；dir / archive / remote / repo 四种可以提交，其余 invalid。 */
type UpdateSourceKind = 'dir' | 'archive' | 'remote' | 'repo' | 'invalid';

/**
 * 0.2.9：classifyUpdateSource 的产出。value 是去掉首尾空白的原文，
 * url 是提交给 Host 的归一化值（remote 专用：裸 github.com 会被补上 https://），
 * host 只在 remote 时出现（可安全展示的主机名，已小写、去凭据）。
 * 识别本身绝不发请求、绝不读文件、绝不改状态。
 */
interface UpdateSourceInfo {
  kind: UpdateSourceKind;
  value: string;
  /** local 为 null（提交 value）；remote 为归一化后的 https URL。 */
  url: string | null;
  /** 'github' | 'https'，仅 kind==='remote' 时有值。 */
  remote?: string;
  host?: string | null;
  /**
   * 0.2.13：仅 kind==='repo' 时有值 —— 规范后的小写 `owner/repo` slug，
   * 也就是这一行存进 localStorage、并且唯一会被提交给 Host 的那一串。
   * canonical https://github.com/owner/repo、裸 github.com/owner/repo、
   * 以及无歧义的裸 owner/repo 三种输入都归一到它；识别本身零请求、零文件访问。
   */
  repo?: string;
}

/**
 * 0.2.11：Host 的**不扫描**元数据（GET local-update/metadata）。
 * currentVersion 用于版本行的新/旧判定；allowedRoots 只是「用户点一下才添加」的建议，
 * 客户端绝不把它写进来源列表或存储。
 */
interface UpdateMetadata {
  currentVersion: string;
  localUpdateCheck: boolean;
  allowedRoots: AllowedRoot[];
  /** 形状合法但超出 ALLOWED_ROOTS_MAX 被丢掉的条目数；只计数，绝不进 DOM。 */
  dropped: number;
}

/** 0.2.11：一条被 Host 允许作为显式目录来源的宿主机目录。 */
interface AllowedRoot {
  path: string;
  origin: string;
}

/** 0.2.11：元数据通道自身的状态；与 phase/preview/run 互不覆盖。 */
interface UpdateMetadataChannel {
  status: 'idle' | 'loading' | 'ready' | 'error';
  info: UpdateMetadata | null;
  error: LocalUpdateError | null;
  /** 本控制器生命周期里是否已经请求过至少一次（只请求一次，除非安装成功作废）。 */
  attempted: boolean;
}

/** 0.2.13：一条显式来源在「检查」里的通道归属。宿主机目录 / 宿主机归档 / https 远程 / GitHub 仓库。 */
type SourceLinkKind = 'dir' | 'archive' | 'remote' | 'repo';

/**
 * 0.2.13：一行已发布 GitHub Release 的展示模型（contract §5 + 宿主 lane 冻结口径）。
 * 全部字段逐字来自 Host 的列表回执；**列表里永远没有 spec**，也没有任何资产被下载过，
 * 所以这一份数据本身永远不是安装目标 —— 安装目标只能来自一次显式 release-preview 回执。
 */
interface RepoReleaseRow {
  /** Host 的 release id；不可用时 null（只作 key 的补充，不参与判定）。 */
  id: number | null;
  tag: string;
  /** tag 里解析出的严格 SemVer；解析不出为 null（行仍然显示，只是不可安装且没有版本可比）。 */
  version: string | null;
  name: string | null;
  prerelease: boolean;
  draft: boolean;
  publishedAt: string | null;
  createdAt: string | null;
  /** Host 的 newer 判定；null = 版本解析不出来，客户端也一律按「不可判定」对待。 */
  newer: boolean | null;
  /** Host 的 installable（hard 原因为空）。客户端再叠一道自己的闸：见 releaseRowInstallable。 */
  installable: boolean;
  reasons: string[];
  asset: RepoReleaseAsset | null;
  /** 产生这一行的那条已保存来源原文（= canonical slug）。 */
  sourceValue: string;
}

/** 0.2.13：一行 Release 的资产摘要；只有名字/大小/状态/摘要可用性，绝无下载链接。 */
interface RepoReleaseAsset {
  name: string;
  size: number;
  state: string;
  digest: string | null;
  sums: boolean;
}

/** 0.2.13：Host 回显的匿名速率信息（只在响应头带过时出现）。 */
interface ReleaseRate {
  limit: number | null;
  remaining: number | null;
  used: number | null;
  resetAt: string | null;
}

/**
 * 0.2.13：一份「某一页」的列表回执（已消毒）。
 * `next` 只是整数页码 —— 客户端从不保存、从不渲染 Host 回显的任何 URL。
 */
interface RemoteReleasesInfo {
  repo: string;
  currentVersion: string;
  page: number;
  perPage: number;
  maxPages: number;
  rows: RepoReleaseRow[];
  latestTag: string | null;
  truncated: boolean;
  next: number | null;
  pagination: string;
  reason: string | null;
  rate: ReleaseRate | null;
  /** 形状不合法、没进 DOM 的行数；只有数字，绝无原文。 */
  dropped: number;
}

/** 0.2.13：一条仓库来源在本轮检查里的读取结果（可能来自多页：只由显式「加载更多」增长）。 */
interface RepoListing {
  repo: string;
  status: 'done' | 'loading' | 'error';
  rows: RepoReleaseRow[];
  /** 已经读到过的页码（升序、去重）。用于诚实说明「这是前 N 页，不是全部」。 */
  loadedPages: number[];
  next: number | null;
  maxPages: number;
  perPage: number;
  truncated: boolean;
  pagination: string;
  reason: string | null;
  rate: ReleaseRate | null;
  error: LocalUpdateError | null;
  dropped: number;
  currentVersion: string;
}

/**
 * 0.2.13：本地浏览选择层的通道状态。
 * 它只在用户显式点某一行的「列出」时才持有一份数据；打开这一层本身零请求。
 * rows 复用本机列表那一份已消毒的形状（path/spec/name/version/status），
 * 「选用」只把 path 回填进输入框，绝不添加、绝不预览、绝不安装。
 */
interface SourceBrowseState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  root: string;
  rows: LocalVersionEntry[];
  truncated: boolean;
  dropped: number;
  reason: string | null;
  error: LocalUpdateError | null;
}

/** 0.2.11：一条候选来源的检查结果行；字段全部逐字来自 Host 权威回执。 */
interface MergedVersionEntry {
  /** 显示用路径 = spec 剥掉 file: 之后的宿主机绝对路径（远程则是 Host 暂存件路径）。 */
  path: string;
  /** 唯一可以进安装 RPC 的值；已由 isStagedArchiveSpec 校验。 */
  spec: string;
  name: string;
  version: string;
  /** 相对「正在运行的版本」的位置；与本机列表同一套 SemVer 判定。 */
  status: LocalVersionStatus;
  /** 这一行来自哪条来源通道。 */
  origin: SourceLinkKind;
  /** 产生这一行的**那条已保存来源的原文**；删除/编辑该来源时按它精确剔除。 */
  sourceValue: string;
}

/**
 * 0.2.7：Host 版本列表里的一行。四字段全部逐字来自 Host（path/spec/name/version），
 * 客户端不拼 spec；status 由客户端按 SemVer 优先级与 currentVersion 比较得出。
 */
interface LocalVersionEntry {
  path: string;
  spec: string;
  name: string;
  version: string;
  status: LocalVersionStatus;
}

/** 一行相对「正在运行的版本」的位置；unknown 只在版本字符串不可比较时出现。 */
type LocalVersionStatus = 'current' | 'newer' | 'older';

/** 0.2.11：版本列表的读取来源。Host 只回答 kind:'local'，path 可为 null（reason:'disabled' 时）。 */
interface LocalVersionsSource {
  kind: string;
  path: string | null;
}

/**
 * 0.2.11：一次「显式目录」读取的全部展示数据（GET versions?dir=…）。
 * dropped 只计数，绝不带出原始内容；`latest` 是 Host 自己标出的最新可更新项，
 * 客户端只用它做展示与文案，判定仍以 currentVersion 的 SemVer 比较为准。
 */
interface LocalVersionsInfo {
  source: LocalVersionsSource;
  currentVersion: string;
  latest: LocalVersionEntry | null;
  versions: LocalVersionEntry[];
  truncated: boolean;
  dropped: number;
  /** null = 正常；'disabled' = 运维关掉了本机检查（Host 的既有开关键不变）。 */
  reason: string | null;
}

/** 0.2.7：older 行点击后显示的官方回滚说明（纯文案，不触发任何 RPC）。 */
interface LocalRollbackNotice {
  version: string;
  path: string;
}

/* ------------------------------------------------------------------ *
 * 0.2.10/0.2.11：多来源管理 + 串行检查 + 分层子弹窗
 * ------------------------------------------------------------------ */

/** 此刻主弹窗之上叠着哪一层子弹窗；null = 只有主弹窗（背景可交互）。 */
type SubDialogKind = 'sources' | 'confirm' | 'rollback' | 'browse';

/** 一次串行检查里的一笔失败；code 已过 safePreviewCode，绝不含原文与响应体。 */
interface SourceCheckFailure {
  /** 候选序号（1 起），用于「第 N 条地址」这种可指认的短句。 */
  index: number;
  kind: SourceLinkKind | 'invalid';
  code: string;
  status?: number;
  /** 这一笔属于哪条已保存来源；来源被编辑/删除时按它剔除。 */
  sourceValue: string;
}

/** 串行检查通道自身的状态；与 phase/preview/metadata 互不覆盖。 */
type SourceCheckStatus = 'idle' | 'running' | 'done';

interface SourceCheckRun {
  status: SourceCheckStatus;
  /** 本次被接受的候选数（只来自已保存来源），也是进度分母。 */
  candidates: number;
  /** 已经完成的候选笔数（成功 + 失败都算）。 */
  checked: number;
  /** 成功的候选数（= results.length + 被去重的那几笔）。 */
  succeeded: number;
  results: MergedVersionEntry[];
  failures: SourceCheckFailure[];
  /** 逐条列出的失败上限内之外的笔数；只计数。 */
  failuresHidden: number;
  /** 回执形状不合法、没进 DOM 的条目数；只计数，绝不带出原始内容。 */
  dropped: number;
  /** 同一次检查里按 Host 权威 name/version/spec 去重掉的条目数。 */
  duplicates: number;
  /** 候选数超过 SOURCE_CHECK_MAX_CANDIDATES，被截掉的部分。 */
  truncated: boolean;
  /** 0.2.11：某条目录来源自己的列表被 Host 截断（与候选数上限是两件事）。 */
  listingTruncated: boolean;
  /**
   * 0.2.13：本轮里每一条仓库来源的列表结果（顺序 = 候选顺序）。
   * 这些行**不是**可安装行：列表没有 spec、没有下载过资产。可安装只可能来自一次
   * 显式 release-preview。行数/页数的显示上界与「历史可读性」是分开的两件事。
   */
  listings: RepoListing[];
  /** 本次真正检查过的候选原文（顺序 = 行序），用于来源删除/编辑后重算汇总。 */
  candidateValues: string[];
  /** 本次用于新旧判定的参照版本；'' = 没有参照（行一律 unknown）。 */
  reference: string;
  /** 本控制器生命周期里是否至少跑过一次。 */
  attempted: boolean;
  /** 最近一次运行完成的时间戳。 */
  at: number | null;
}

/** 来源列表通道：宿主文件事实 + 最近一次动作的受限错误码（0.2.21 起唯一事实 = 宿主文件）。 */
interface UpdateSourcesState {
  /** 规范后的地址原文（已通过 normalizeSourceLink），顺序 = 添加顺序。 */
  items: string[];
  /** 最近一次权威读取/迁移合并时被丢弃的条目数（形状不合法/重复/超上限）；只计数。 */
  dropped: number;
  /** 条目超过 SOURCE_MAX_ITEMS：多出来的没有恢复。 */
  truncated: boolean;
  /** 最近一次客户端校验/读取的受限错误码；null = 没有待处理的错误。 */
  error: string | null;
  /** 0.2.21：宿主来源通道是否已接线（face 提供 listSources/saveSources）；false 时检查不可用。 */
  available: boolean;
  /**
   * 0.2.21：最近一次权威读取/写入确认的 revision；'missing' = 宿主还没有这份文件；
   * '' = 从未读到。UI 用它与 exists/ready/loading/pending 组合表达通道语义。
   */
  revision: string;
  /** 0.2.21：宿主文件是否已存在；null = 尚无一次成功读取可判断。 */
  exists: boolean | null;
  /** 0.2.21：清单来自一次**成功**的权威读取（读失败即退回 false，检查与改动都等下一次）。 */
  ready: boolean;
  /** 0.2.21：一笔来源 GET 在途。 */
  loading: boolean;
  /** 0.2.21：一笔来源 PUT 在途（含首次建档迁移）。 */
  pending: boolean;
  /** 0.2.21：最近一次 PUT 失败的受限错误码（含 source-write-conflict）；null = 无。 */
  saveError: string | null;
}

/** 预览失败（HTTP 状态/受限 code），供 UI 文案映射。 */
interface LocalUpdateError {
  code: string;
  status?: number;
  detail?: string;
  /**
   * 0.2.11：这一笔失败来自哪条通道（dir / archive / remote）。只用于挑选文案：
   * 同一个受限码在本机归档与远程预检下的事实不同（例如 digest-mismatch 一边比
   * SHA256SUMS.txt、一边比 pin）。缺省时一律走两边都成立的通用短句，绝不猜。
   */
  origin?: SourceLinkKind;
  /**
   * 0.2.13：仅 'rate-limited' 使用 —— Host 回显的整数秒（retry-after 或按
   * x-ratelimit-reset 算出），拿不到就是 null。界面只渲染这个数字，
   * 绝不渲染 Host 的 message 原文。
   */
  retryAfter?: number | null;
  /** 0.2.13：配额的恢复时刻（Host 回显的 ISO 串，形状不合法就 null）；与 retryAfter 一样只渲染值本身。 */
  resetAt?: string | null;
}

type LocalUpdatePhase =
  | 'editing'
  | 'checking'
  | 'confirm'
  | 'installing'
  | 'cancelling'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'unknown';

/** 官方 ChangeResult 中 UI 需要的字段；不承诺原子回滚或立即生效。 */
interface LocalUpdateResult {
  application: string;
  version?: string;
  restartReason?: string;
  bundle?: string;
  stage?: string;
  code?: string;
  detail?: string;
}

interface LocalUpdateState {
  open: boolean;
  /** 当前进入预览/确认链路的那条宿主机归档路径（列表行的 path）。 */
  path: string;
  phase: LocalUpdatePhase;
  preview: LocalUpdatePreview | null;
  requestId: string | null;
  /** 安装中的 Host 阶段：installing / applying / cancelling。 */
  stage: string | null;
  result: LocalUpdateResult | null;
  error: LocalUpdateError | null;
  logPath: string | null;
  /** 不改变成功的非致命提示（如取消已太晚）。 */
  note: string | null;
  /** 0.2.11：不扫描的运行版本元数据通道（唯一一处「不检查也算数」的读取）。 */
  metadata: UpdateMetadataChannel;
  /** 0.2.7：当前正在预览/确认的那一行的 path；与列表行对齐用。 */
  selectedPath: string | null;
  /** 0.2.7：older 行的官方回滚说明；null = 不显示。点击它绝不安装。 */
  rollback: LocalRollbackNotice | null;
  /** 0.2.10：持久化的来源地址列表（localStorage，带作用域 key；绝不进包目录）。 */
  sources: UpdateSourcesState;
  /** 0.2.10：来源管理子弹窗是否叠在主弹窗上。 */
  sourceManagerOpen: boolean;
  /** 0.2.11：正在被就地编辑的来源行下标；null = 没有编辑中的行。 */
  editingSource: number | null;
  /**
   * 0.2.13：来源管理里那个新增输入框的草稿。搬进控制器状态只有一个理由：
   * 「本地浏览」是叠在来源管理之上的另一层，它选中一项时要**回填**这一串，
   * 而回填之后仍然只有用户点「添加」才会写进列表/存储。组件局部 state 做不到跨层写回。
   */
  draft: string;
  /** 0.2.13：本地浏览选择层（零自动请求；只有显式「列出」才会读一个允许的目录）。 */
  browse: SourceBrowseState;
  /** 0.2.10：手动串行检查通道；只由页脚唯一的「检查」按钮触发，永不自动跑。 */
  run: SourceCheckRun;
  /** 0.2.10：此刻主弹窗之上的子弹窗层；'sources' 与 sourceManagerOpen 同义（保持单一事实）。 */
  subdialog: SubDialogKind | null;
}

/* ---------------- 0.2.17：INTEGRATION 快照（stable frozen getSnapshot + subscribe 取消） ---------------- */

/** 0.2.17：partial 的受限原因码。只给 UI 挑文案用，绝不带任何原文或响应体。 */
type UpdatePartialReason =
  | 'checking'
  | 'never-checked'
  | 'stale-run'
  | 'sources-changed'
  | 'no-reference'
  | 'candidates-truncated'
  | 'listing-truncated'
  | 'source-failures'
  | 'receipt-dropped'
  | 'repo-blocked-newer';

/**
 * 0.2.17：INTEGRATION 快照。判定口径：
 * - `checking` = 有一轮检查在途（同一实例合并在途，绝不并行两轮）。
 * - `hasUpdate: true` 只来自一份**可预览且严格更高**的权威结果：run.results 的行
 *   （入列前已过 name/spec/version/path 四道闸），或 GitHub 列表里够格的那一行
 *   （权威回执原文 + releaseRowInstallable + tag⇔version 一致 + 严格高于参照；
 *   只表示存在可预览候选，绝不为红点下载资产、也不承诺预览/安装会通过）。
 * - `hasUpdate: false` 只属于一轮**完整**的检查：status done、参照已知、候选与
 *   来源列表都没有截断、零失败笔数、零丢弃回执、且没有任何新版迹象。
 * - 其余一律 `null`（未查 / 在查 / 失败 / 截断 / 无参照 / 有被拦下的新版迹象 /
 *   候选集合相对本轮已变更），并由 `partial` 给出原因 —— 永不把「不知道」
 *   说成「没有新版本」。
 * - 检查证据属于控制器实例：close()/open() 不重算也不清空；只有安装成功、
 *   来源改变、重新检查、dispose 这类证据更新才让它变化。
 * - `latestVersion` 是严格高于参照版本的那份可预览版本号里的最大者；非此情形 null。
 */
interface UpdateSnapshot {
  checking: boolean;
  hasUpdate: true | false | null;
  latestVersion: string | null;
  partial: UpdatePartialReason | null;
}

type RemoteResultLike<T> =
  | { ok: true; value: T }
  | { ok: false; error?: { code?: string; message?: string } };

interface PluginManagerRemoteLike {
  installBundle(spec: string, options: Record<string, unknown>): Promise<RemoteResultLike<Record<string, unknown>>>;
  waitForInstall?(requestId: string): Promise<RemoteResultLike<Record<string, unknown> | null>>;
  cancelInstall?(requestId: string): Promise<RemoteResultLike<{ status?: string }>>;
}

interface RemoteLike {
  pluginManager?: PluginManagerRemoteLike;
  $on?: (event: string, listener: (payload: Record<string, unknown>) => void) => () => void;
}

/**
 * 0.2.21（transport lane）：服务端来源清单回执的消毒形态。
 * exists:false 只配 revision 'missing'（items=Host 配置默认规范来源）；
 * exists:true 只配 64 位小写 sha256 revision；items 已逐条严格校验并规范去重（0..20 条）。
 */
interface UpdateSourcesList {
  exists: boolean;
  revision: string;
  items: string[];
}

/** 0.2.21：saveSources 的输入；写请求体由它构成，键集合严格 {baseRevision,items}。 */
interface UpdateSourcesSaveInput {
  baseRevision: string;
  items: string[];
}

/** 统计页可选的本地更新实例；remote 迟到可用时才可确认安装。 */
interface LocalUpdateFace {
  remote: RemoteLike | null;
  available(): boolean;
  subscribe(listener: () => void): () => void;
  preview(path: string): Promise<LocalUpdatePreview>;
  /** 0.2.9：远程地址只走 Host 的同源预检；客户端不直连远程主机、下载或安装。 */
  previewRemote?(url: string): Promise<LocalUpdatePreview>;
  /**
   * 0.2.11：只读地取「正在运行的版本 + 被允许的目录」，Host 侧零文件系统访问。
   * 它不是扫描：不列目录、不读归档、不比较版本。
   */
  metadata?(): Promise<UpdateMetadata>;
  /**
   * 0.2.7 起存在、0.2.11 起**只接受显式目录**：GET versions?dir=<绝对目录>。
   * 只在用户点「检查」并逐条访问已保存的目录来源时调用；不预览、不安装。
   */
  versions?(dir: string): Promise<LocalVersionsInfo>;
  /**
   * 0.2.13：读一页**已发布**的 GitHub Releases（同源 POST，Host 侧只 GET api.github.com 一次）。
   * 只在用户显式「检查」或显式「加载更多」时调用；列表期间零资产下载、零 spec。
   * page 省略 = 第 1 页；客户端从不自己拼任何远程 URL，也从不保存 Host 回显的 URL。
   */
  releases?(repo: string, page?: number): Promise<RemoteReleasesInfo>;
  /**
   * 0.2.13：仓库 tag 的权威预览（同源 POST {repo,tag}）。只在用户对某个可安装且更新的 tag
   * 点了「安装」之后调用；回执经严格校验后才进既有的显式确认层 → 官方 installBundle。
   */
  releasePreview?(repo: string, tag: string): Promise<LocalUpdatePreview>;
  /**
   * 0.2.21：读服务端来源清单（GET local-update/sources）。只读同源一条窄通道：
   * 零扫描、零文件访问；missing 时 items 是 Host 配置默认规范来源。
   * 坏信封/坏条目一律失败（受限 code），绝不部分采纳，也绝不静默当空清单。
   */
  listSources?(): Promise<UpdateSourcesList>;
  /**
   * 0.2.21：以 baseRevision 乐观并发写回整份清单（PUT {baseRevision,items}）。
   * 冲突 409 → 'source-write-conflict'；空 items 是显式清空；一条不合法整笔拒绝。
   */
  saveSources?(input: UpdateSourcesSaveInput): Promise<UpdateSourcesList>;
  /** 只做官方导航，用于失败/未知结果后让用户去插件页核对。 */
  openPlugins?(): void;
  /** 当前页面是否存在官方 Plugins 导航；缺失时不显示无效按钮。 */
  canOpenPlugins?(): boolean;
}
/** React 元素的最小结构类型（仅文档用途，运行时以测试为准）。 */
type ReactElementLike = ReturnType<typeof createElement>;
interface LocaleServiceLike {
  register(ns: string, dicts: Record<string, Record<string, string>>): unknown;
  bind(ns: string): unknown;
}
interface SlotRegistryLike {
  inject(name: string, factory: () => unknown): unknown;
  register(options: Record<string, unknown>, component: unknown): () => void;
}
interface ClientContextLike {
  slots: SlotRegistryLike;
  locale?: LocaleServiceLike;
  effect?: (setup: () => unknown, label?: string) => unknown;
  /** 可选 Cordis 注入：只等待依赖可用，不阻塞统计页本身。 */
  inject?: (deps: string[], callback: (scope: ClientContextLike) => unknown) => unknown;
  get?: (key: string) => unknown;
}

/* ------------------------------------------------------------------ *
 * 本地更新的预览、控制器与 UI
 * ------------------------------------------------------------------ */

interface PreviewFetchLike {
  (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  }): Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
}

/** 0.2.6：新版检查是 GET，没有请求体；与 preview 的 POST 形状分开定义。 */
interface ReadFetchLike {
  (url: string, init: {
    method: string;
    headers: Record<string, string>;
  }): Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
}

/** 0.2.21（transport lane）：服务端来源清单两条路由（GET 无 body / PUT 带 JSON body）共用的 fetch 替身形状。 */
interface SourcesFetchLike {
  (url: string, init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  }): Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
}

interface PreviewFailure extends Error {
  code: string;
  status?: number;
}

function previewFailure(code: string, status?: number): PreviewFailure {
  const error = new Error(code) as PreviewFailure;
  error.code = code;
  if (typeof status === 'number') error.status = status;
  return error;
}

/** 只接受 Host 的受限错误码；未知/超长内容不进入 DOM。 */
function safePreviewCode(value: unknown): string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value) ? value : 'unknown';
}

function isSemver(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);
}

function defaultPreviewFetch(url: string, init: {
  method: string;
  headers: Record<string, string>;
  body: string;
}): Promise<{ ok: boolean; status: number; text(): Promise<string> }> {
  if (typeof fetch !== 'function') return Promise.reject(new Error('fetch is unavailable'));
  return fetch(url, init);
}

/**
 * 请 Host 预览一个宿主机 tgz。客户端只读取 Host 返回的 spec/name/version；
 * 不自行拼 spec，也不在预览阶段安装。
 * @param path - 用户在统计页输入的 DSH 宿主机绝对路径。
 * @param fetchImpl - 测试注入；生产为同源 fetch。
 * @returns Host 确认的安装目标。
 */
async function previewLocalUpdate(path: string, fetchImpl?: PreviewFetchLike): Promise<LocalUpdatePreview> {
  const request = fetchImpl || defaultPreviewFetch;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(PREVIEW_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ path }),
    });
  } catch (_error) {
    throw previewFailure('network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) {
    const rawCode = isPlainObject(body)
      ? (typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : '')
      : '';
    const code = rawCode !== ''
      ? safePreviewCode(rawCode)
      : response.status === 404 ? 'unavailable'
        : response.status === 401 || response.status === 403 ? 'unauthorized'
          : response.status === 405 ? 'method-not-allowed'
            : response.status === 415 ? 'unsupported-media-type' : 'server';
    throw previewFailure(code, response.status);
  }
  if (!isPlainObject(body)) throw previewFailure('protocol');
  const spec = typeof body.spec === 'string' ? body.spec : '';
  const name = typeof body.name === 'string' ? body.name : '';
  const version = typeof body.version === 'string' ? body.version : '';
  if (name !== UPDATE_PACKAGE) throw previewFailure('wrong-package');
  if (!isSemver(version)) throw previewFailure('protocol');
  if (spec.trim() === '' || spec.startsWith('-') || spec.includes('\u0000')
    || !/^(?:\/|file:)/i.test(spec) || !/\.(?:tgz|tar\.gz)(?:#.*)?$/i.test(spec)) {
    throw previewFailure('protocol');
  }
  return { spec, name: UPDATE_PACKAGE, version };
}

function previewErrorInfo(error: unknown, origin?: SourceLinkKind): LocalUpdateError {
  if (isPlainObject(error) && typeof error.code === 'string') {
    const retryAfter = (error as { retryAfterSeconds?: unknown }).retryAfterSeconds;
    const resetAt = (error as { resetAtIso?: unknown }).resetAtIso;
    return {
      code: safePreviewCode(error.code),
      ...(typeof error.status === 'number' ? { status: error.status } : {}),
      ...(typeof error.message === 'string' ? { detail: error.message } : {}),
      ...(origin === undefined ? {} : { origin }),
      // 0.2.13：只有 rate-limited 会带这两个字段；非整数 / 非 ISO 的值一律当「不知道」。
      ...(retryAfter === undefined ? {} : {
        retryAfter: typeof retryAfter === 'number' && Number.isInteger(retryAfter) && retryAfter >= 0
          ? retryAfter : null,
      }),
      ...(resetAt === undefined ? {} : { resetAt: typeof resetAt === 'string' ? resetAt : null }),
    };
  }
  return { code: 'network' };
}

/** 宿主机绝对路径：只接受以 / 开头、无 NUL/换行、长度受限的字符串。 */
function isHostAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && value.charAt(0) === '/'
    && value.indexOf('\u0000') === -1
    && value.indexOf('\n') === -1
    && value.indexOf('\r') === -1;
}

/** 安装规格必须是绝对路径或 file: URL，且指向 .tgz/.tar.gz；与 preview 的口径一致。 */
function isInstallSpec(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !value.startsWith('-')
    && value.indexOf('\u0000') === -1
    && /^(?:\/|file:)/i.test(value)
    && /\.(?:tgz|tar\.gz)(?:#.*)?$/i.test(value);
}

/** 0.2.9：远程预检回执里的来源 kind；Host 只可能回答这一种。 */
const REMOTE_SOURCE_KIND = 'remote';

/**
 * 0.2.9：Host 暂存并校验过的那份本机存档规格：file: 前缀或绝对路径，
 * 剥离协议头之后必须仍是绝对路径、仍落在 .tgz/.tar.gz 上。
 * 远程 URL 永远不可能通过这一关 —— 安装 RPC 只收本机暂存件。
 */
function isStagedArchiveSpec(value: unknown): value is string {
  if (!isInstallSpec(value)) return false;
  let bare = value;
  if (/^file:/i.test(bare)) bare = bare.slice(5);
  if (bare.startsWith('//')) bare = bare.slice(2);
  return bare.charAt(0) === '/'
    && bare.indexOf('\u0000') === -1
    && LOCAL_ARCHIVE_RE.test(bare);
}

/** 0.2.9：截出 https URL 的主机名（去端口、去凭据）；形状不合法返回 null。 */
function urlHostnameOf(value: string): string | null {
  const match = URL_AUTHORITY_RE.exec(value);
  if (!match) return null;
  const authority = match[1];
  if (authority.indexOf('@') !== -1) return null;
  const colon = authority.lastIndexOf(':');
  const host = colon === -1 ? authority : authority.slice(0, colon);
  if (host === '' || !URL_HOSTNAME_RE.test(host)) return null;
  return host.toLowerCase();
}

/** 0.2.11：归档/URL 之外的第二段协议头（例如 /c:/x）绝不当作目录来源。 */
const PATH_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
/** 0.2.11：路径里出现任何控制字符（含 NUL/CR/LF）都不接受；空格仍然允许。 */
const PATH_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * 0.2.11：把一串宿主机路径规范成「目录」形态，不合法返回 null。
 * 纯字符串判断：不发请求、不 stat、不读目录、不排定时器。
 * 条件：以 / 开头、不是根目录、不以 .tgz/.tar.gz 结尾、没有 ?query/#fragment、
 * 没有第二段协议头、没有控制字符；尾部斜杠被剥掉（Host 自己也会规范化）。
 */
function normalizeHostDirectory(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw === '' || raw === '/' || raw.length > UPDATE_PATH_MAX_LENGTH) return null;
  if (!isHostAbsolutePath(raw)) return null;
  if (LOCAL_ARCHIVE_RE.test(raw)) return null;
  if (raw.indexOf('?') !== -1 || raw.indexOf('#') !== -1) return null;
  if (PATH_CONTROL_RE.test(raw)) return null;
  if (PATH_SCHEME_RE.test(raw.slice(1))) return null;
  let bare = raw;
  while (bare.length > 1 && bare.charAt(bare.length - 1) === '/') bare = bare.slice(0, -1);
  if (bare === '/' || bare.length > UPDATE_PATH_MAX_LENGTH) return null;
  return bare;
}

/**
 * 0.2.13：把一串输入规范成 canonical `owner/repo` slug；不是仓库形态就返回 null。
 * 纯字符串判断：零请求、零文件访问、零状态改动。与 Host 的 §2 语法一字不差
 * （`^[A-Za-z0-9._-]{1,100}/[A-Za-z0-9._-]{1,100}$`，canonical 一律小写）。
 * 接受且只接受这三种写法：
 *   · `https://github.com/owner/repo` —— 不多一段路径、无 query、无 fragment、无凭据、仅默认端口；
 *   · `github.com/owner/repo`（可带 www.、`.git` 尾巴、结尾斜杠）—— 同一个仓库的裸写法；
 *   · `owner/repo` —— 仅在**无歧义**时：两段都过仓库名字法、首段不含 `.`（否则像主机名）、
 *     尾段不是归档后缀（`.tgz`/`.tar.gz`/`.zip`/`.gz`，那更像相对路径而不是仓库）。
 * @param value - 输入框里的原文或存储里的一串。
 * @returns canonical 小写 slug；不是仓库时 null。
 */
function normalizeRepoSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw === '' || raw.length > RELEASE_REPO_MAX_LENGTH) return null;
  if (PATH_CONTROL_RE.test(raw)) return null;
  if (raw.indexOf('@') !== -1 || raw.indexOf('?') !== -1 || raw.indexOf('#') !== -1) return null;
  // 写法一：canonical https 形态。锚死在「恰好两段」上，多一段就还是归档 URL。
  // 结尾那一个斜杠不参与判定（Host 的 canonical 形态没有它，用户手写常有）。
  const noSlash = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  const noGit = noSlash.endsWith('.git') ? noSlash.slice(0, -4) : noSlash;
  const asUrl = GITHUB_REPO_URL_RE.exec(noGit);
  if (asUrl !== null) {
    const slug = (asUrl[1] + '/' + asUrl[2]).toLowerCase();
    return GITHUB_REPO_SLUG_RE.test(slug) ? slug : null;
  }
  const asBare = GITHUB_REPO_BARE_RE.exec(noGit);
  if (asBare !== null) {
    const slug = (asBare[1] + '/' + asBare[2]).toLowerCase();
    return GITHUB_REPO_SLUG_RE.test(slug) ? slug : null;
  }
  // 写法三：裸 owner/repo，且只在没有歧义时。
  if (raw.indexOf(':') !== -1 || raw.indexOf('\\') !== -1) return null;
  if (raw.charAt(0) === '/' || raw.charAt(0) === '.' || raw.charAt(0) === '-') return null;
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash !== raw.lastIndexOf('/') || raw.indexOf('/', slash + 1) !== -1) return null;
  const owner = raw.slice(0, slash);
  // `.git` 尾巴是克隆地址的写法，不是仓库名的一部分；归档后缀的裸串则一律不当仓库。
  const name = raw.slice(slash + 1).replace(/\.git$/i, '');
  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(name)) return null;
  // 首段带 `.` 更像主机名（x.test/a、github.com/owner），不当仓库 slug；www 同理。
  if (owner.indexOf('.') !== -1 || owner === 'www') return null;
  // 尾段是归档后缀 → 那是一个相对路径/文件名，不是仓库名（宁可 invalid，也不猜）。
  if (/\.(?:tgz|tar\.gz|zip|gz)$/i.test(name)) return null;
  const slug = (owner + '/' + name).toLowerCase();
  return GITHUB_REPO_SLUG_RE.test(slug) ? slug : null;
}

/** 0.2.13：仓库 tag → 那一个版本串（`v1.2.3` 与 `1.2.3` 两种拼写都接受）。 */
function releaseTagVersionOf(tag: unknown): string | null {
  if (typeof tag !== 'string' || !RELEASE_TAG_RE.test(tag) || !RELEASE_TAG_VERSION_RE.test(tag)) {
    return null;
  }
  return tag.charAt(0) === 'v' || tag.charAt(0) === 'V' ? tag.slice(1) : tag;
}

/**
 * 0.2.13：Host 列出的行里哪些原因**挡住安装**（hard），哪些只是标签（soft）。
 * 口径以宿主 lane 冻结的集合为准：校验和旁文件（SHA256SUMS.txt）缺失是 hard，
 * 完全没有任何摘要佐证是 `digest-unavailable`（也是 hard），只有「有旁文件、没 API digest」
 * 才是 soft 的 `digest-missing`。客户端不靠这个集合替 Host 判定可安装性（那是 `installable`），
 * 它只作为**第二道闸**：Host 说可以但这里看到 hard 码时，一律不给安装入口。
 */
const RELEASE_HARD_REASONS: Record<string, boolean> = {
  'tag-name-not-semver': true,
  'version-not-newer': true,
  'no-tgz-asset': true,
  'asset-name-mismatch': true,
  'asset-state-not-uploaded': true,
  'sums-missing': true,
  'digest-unavailable': true,
};
const RELEASE_SOFT_REASONS: Record<string, boolean> = {
  'prerelease': true,
  'draft': true,
  'digest-missing': true,
};

/** 0.2.13：一行是否真的有安装入口 —— Host 的 installable 与我这一侧的 hard 码闸同时成立，且确实更新。 */
function releaseRowInstallable(row: RepoReleaseRow | null): boolean {
  if (row === null || typeof row !== 'object') return false;
  if (row.installable !== true || row.newer !== true) return false;
  if (!RELEASE_TAG_RE.test(row.tag) || releaseTagVersionOf(row.tag) === null) return false;
  if (typeof row.version !== 'string' || !isSemver(row.version)) return false;
  for (let index = 0; index < row.reasons.length; index += 1) {
    if (RELEASE_HARD_REASONS[row.reasons[index]] === true) return false;
  }
  return true;
}

/**
 * 0.2.11：把一条输入判成五种之一 —— 宿主机目录 / 宿主机归档 / 远程归档 / GitHub 仓库 / 不可提交。
 * 纯字符串判断：不发请求、不读文件、不排定时器、不改任何状态。
 * - archive = 宿主机绝对路径且以 .tgz 结尾（含 #fragment）→ POST /local-update/preview {path}；
 *             宿主机 .tar.gz 拼写不在 Host 的严格布局里，按 invalid 看待：不保存、不提交；
 * - dir     = 宿主机绝对目录路径（无归档后缀、无 query/fragment）→ GET /local-update/versions?dir=…；
 * - repo    = 0.2.13：canonical `owner/repo`（也接受 https://github.com/owner/repo 与无歧义裸 slug）
 *            → POST /remote-update/releases {repo[,page]}；这一类**永不**是归档预检的输入，
 *              也永不因为被识别就发请求：只有显式「检查」/「加载更多」才会；
 * - remote  = https **归档** URL（含 …/releases/download/<tag>/<file>.tgz）
 *            → POST /remote-update/preview {url}；裸 github.com/owner/repo 已归入 repo 一类；
 * - invalid = 其它任何值：不提交、不写 error 通道，只由短提示说明接受哪四种格式。
 * 只有 archive 与 remote 会被送进归档预览路由；dir 永远只走带 dir 参数的只读列表路由；
 * repo 永远只走那两条 releases/release-preview 路由，且必须经用户点击。
 * @param value - 输入框里的原文或存储里的一串（首尾空白会被忽略）。
 */
function classifyUpdateSource(value: unknown): UpdateSourceInfo {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '' || raw.length > UPDATE_PATH_MAX_LENGTH) {
    return { kind: 'invalid', value: raw, url: null };
  }
  // 宿主机存档优先：绝对路径 + .tgz 后缀（#fragment 与 isInstallSpec 同口径）。
  if (isHostAbsolutePath(raw) && LOCAL_ARCHIVE_ROW_RE.test(raw)) {
    return { kind: 'archive', value: raw, url: null };
  }
  // 0.2.13：仓库形态优先于「归档 URL」判定 —— 恰好两段的 github.com 地址是仓库，
  // 带 /releases/download/… 的才是归档；canonical slug 一律小写。
  const repo = normalizeRepoSlug(raw);
  if (repo !== null) return { kind: 'repo', value: repo, url: null, repo };
  if (raw.length <= UPDATE_REMOTE_MAX_LENGTH && HTTPS_URL_RE.test(raw)
    && !URL_UNSAFE_CHARS_RE.test(raw)) {
    const host = urlHostnameOf(raw);
    if (host === null) return { kind: 'invalid', value: raw, url: null };
    return {
      kind: 'remote',
      value: raw,
      url: raw,
      remote: host === 'github.com' ? REMOTE_HOST_GITHUB : REMOTE_HOST_HTTPS,
      host,
    };
  }
  // 最后是显式目录：只有绝对路径才可能被列出来。
  const dir = normalizeHostDirectory(raw);
  if (dir !== null) return { kind: 'dir', value: dir, url: null };
  return { kind: 'invalid', value: raw, url: null };
}

/* ------------------------------------------------------------------ *
 * 0.2.10：来源地址的持久化 / 规范化 / 合并（纯函数层，零网络、零定时器）
 * ------------------------------------------------------------------ */

/** 浏览器本机存储的最小形状（测试注入替身；生产读 localStorage）。 */
/**
 * 0.2.21：浏览器存储替身的只读接口 —— 本插件对浏览器存储只剩**迁移素材的只读**
 * （v0220 namespaced 键原文）；没有任何写回路径（b14：bundle 不得出现 .setItem）。
 */
interface StorageLike {
  getItem(key: string): string | null;
}

/** 0.2.10：整份存储文本的读取上限；超过就当没有读过（畸形/超大 blob 绝不进 DOM）。 */
const SOURCE_STORE_MAX_TEXT = 65536;

/** localStorage 是否可用；隐私模式/禁用存储时它会抛，这里一律当不可用处理。 */
function defaultStorage(): StorageLike | null {
  const globalAny: Record<string, unknown> = typeof globalThis === 'object' && globalThis !== null
    ? globalThis as Record<string, unknown> : {};
  const candidate = globalAny.localStorage;
  if (!candidate || typeof candidate !== 'object') return null;
  const store = candidate as StorageLike;
  if (typeof store.getItem !== 'function' || typeof store.setItem !== 'function') return null;
  return store;
}

/**
 * 0.2.11：一条地址能不能持久化。纯字符串判断：不发请求、不读文件、不改状态。
 * 形状先过 classifyUpdateSource（宿主机目录 / 宿主机 .tgz 绝对路径 / https 存档地址），
 * 再叠加「持久化专用」的更严边界：
 *   · 任何 fragment（#…）都拒 —— npm 的 #fragment 尾巴没有保存价值，且是 token 的常见藏身处；
 *   · 远程地址带 query（?…）或任何 @（凭据）都拒 —— 预签名 URL 与 user:pass 都不得落盘；
 *   · 远程地址仍受 2048、宿主机路径仍受 4096 的既有上限（由 classify 把关）。
 * 注意：宿主机路径里允许出现空格与 @（目录名如 @scope 很常见），远程地址里才禁 @。
 * 存进去的是「提交时会用的那一形态」：裸 github.com/owner/repo 归一为 https:// URL，
 * 目录尾部斜杠被剥掉，于是清单里显示的串与真正交给 Host 的串永远一致。
 * @param value - 输入框里的原文或存储里的一串。
 * @returns 规范地址；不可持久化时 null。
 */
function normalizeSourceLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw === '') return null;
  const info = classifyUpdateSource(raw);
  if (info.kind === 'invalid') return null;
  if (raw.indexOf('#') !== -1) return null;
  if (info.kind === 'remote') {
    if (raw.indexOf('?') !== -1) return null;
    if (raw.indexOf('@') !== -1) return null;
    if (info.url === null || info.url.length > UPDATE_REMOTE_MAX_LENGTH) return null;
    return info.url;
  }
  return info.value;
}

/** 0.2.11：一条地址的通道归属；不可识别时 null（与 normalizeSourceLink 同一口径）。 */
function sourceKindOf(value: string): SourceLinkKind | null {
  const kind = classifyUpdateSource(value).kind;
  return kind === 'invalid' ? null : kind;
}

/**
 * 0.2.10：解码存储文本。逐条重新过 normalizeSourceLink：存储是用户的，
 * 可能被别的标签页或旧版本写过 —— 形状不对的一律丢弃并计数，
 * dropped 是纯数字，被丢掉的原文绝不进 DOM。信封形状不对（含版本不认识）整份忽略。
 */
function decodeSourceStore(text: unknown): { items: string[]; dropped: number; truncated: boolean } {
  const items: string[] = [];
  let dropped = 0;
  let truncated = false;
  if (typeof text !== 'string' || text === '' || text.length > SOURCE_STORE_MAX_TEXT) {
    return { items, dropped, truncated };
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    return { items, dropped, truncated };
  }
  if (!isPlainObject(body) || body.version !== SOURCE_STORE_VERSION) return { items, dropped, truncated };
  const list = body.items;
  if (!Array.isArray(list)) return { items, dropped, truncated };
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < list.length; index += 1) {
    const value = normalizeSourceLink(list[index]);
    if (value === null || seen[value] === true) {
      dropped += 1;
      continue;
    }
    if (items.length >= SOURCE_MAX_ITEMS) {
      truncated = true;
      dropped += 1;
      continue;
    }
    seen[value] = true;
    items.push(value);
  }
  return { items, dropped, truncated };
}

/** 0.2.10：写盘形状 —— 只有 {version,items}，除地址原文外没有任何字段。 */
function encodeSourceStore(items: string[]): string {
  return JSON.stringify({ version: SOURCE_STORE_VERSION, items });
}

/** 0.2.10：读取持久化列表；存储不可用/读取抛错时返回空列表并标出原因。 */
function readSourceLinks(storage: StorageLike | null): UpdateSourcesState {
  if (storage === null) {
    return { items: [], dropped: 0, truncated: false, error: null, available: false };
  }
  let text: string | null = null;
  try {
    text = storage.getItem(SOURCE_STORAGE_KEY);
  } catch (_error) {
    return { items: [], dropped: 0, truncated: false, error: 'storage-failed', available: false };
  }
  const decoded = decodeSourceStore(text);
  return {
    items: decoded.items, dropped: decoded.dropped, truncated: decoded.truncated,
    error: null, available: true,
  };
}

/** 0.2.10：spec → 显示与去重用的本机绝对路径（剥 file:/ 与 #fragment，与 isStagedArchiveSpec 同口径）。 */
function bareArchivePath(spec: string): string {
  let bare = spec;
  if (/^file:/i.test(bare)) bare = bare.slice(5);
  if (bare.startsWith('//')) bare = bare.slice(2);
  const hash = bare.indexOf('#');
  if (hash !== -1) bare = bare.slice(0, hash);
  return bare;
}

/**
 * 0.2.11：Host 预览回执（archive / remote）→ 可以显示、也可以安装的一行。
 * 三道校验缺一不可：name 必须是本包、版本必须严格 SemVer、spec 必须是
 * 「宿主机存档 / Host 暂存件」规格（远程 URL 永远过不了 isStagedArchiveSpec）。
 * 任一项不合法 → null：调用方只计数，这一行绝不进 DOM，也绝不进安装 RPC。
 * @param preview - face.preview / face.previewRemote 的返回值。
 * @param currentVersion - 参照版本：不扫描的元数据，或同一次检查里目录回显的 currentVersion。
 * @param sourceValue - 产生这一行的**那条已保存来源原文**；来源被编辑/删除时按它剔除。
 */
function mergedEntryFromPreview(
  preview: LocalUpdatePreview | null,
  currentVersion: unknown,
  sourceValue: string,
): MergedVersionEntry | null {
  if (!preview || typeof preview !== 'object') return null;
  if (preview.name !== UPDATE_PACKAGE) return null;
  if (!isSemver(preview.version)) return null;
  if (!isStagedArchiveSpec(preview.spec)) return null;
  if (typeof sourceValue !== 'string' || sourceValue === '') return null;
  const path = bareArchivePath(preview.spec);
  if (!isHostAbsolutePath(path) || !LOCAL_ARCHIVE_RE.test(path)) return null;
  return {
    path,
    spec: preview.spec,
    name: UPDATE_PACKAGE,
    version: preview.version,
    status: classifyLocalVersion(preview.version, currentVersion),
    origin: preview.origin === 'remote' ? 'remote'
      : (preview.origin === 'repo' ? 'repo' : 'archive'),
    sourceValue,
  };
}

/**
 * 0.2.11：Host 目录列表回执（GET versions?dir=…）→ 若干行。
 * 每一行单独过与预览同一道闸：name 是本包、spec 是宿主机归档规格、
 * version 严格 SemVer、path 宿主机绝对路径；不合法的只计数（dropped），绝不进 DOM。
 * @param info - parseVersionsEnvelope 的产出。
 * @param sourceValue - 被显式检查的那条目录来源原文。
 * @param currentVersion - 参照版本；缺省时退回这份回执自带的 currentVersion。
 */
function mergedEntriesFromListing(
  info: LocalVersionsInfo | null,
  sourceValue: string,
  currentVersion: unknown,
): { entries: MergedVersionEntry[]; dropped: number } {
  const entries: MergedVersionEntry[] = [];
  if (info === null || typeof sourceValue !== 'string' || sourceValue === '') {
    return { entries, dropped: 0 };
  }
  const reference = currentVersion === null || currentVersion === undefined
    ? info.currentVersion
    : currentVersion;
  let dropped = info.dropped;
  for (let index = 0; index < info.versions.length; index += 1) {
    const row = info.versions[index];
    if (row.name !== UPDATE_PACKAGE || !isStagedArchiveSpec(row.spec)
      || !isSemver(row.version) || !isHostAbsolutePath(row.path)) {
      dropped += 1;
      continue;
    }
    entries.push({
      path: row.path,
      spec: row.spec,
      name: UPDATE_PACKAGE,
      version: row.version,
      status: classifyLocalVersion(row.version, reference),
      origin: 'dir',
      sourceValue,
    });
  }
  return { entries, dropped };
}

/** 0.2.11：来源管理里那条受限错误码 → 文案 key。 */
const SOURCE_ERROR_KEYS: Record<string, string> = {
  'invalid': 'update.sourceErrorInvalid',
  'duplicate': 'update.sourceErrorDuplicate',
  'limit': 'update.sourceErrorLimit',
  'not-found': 'update.sourceErrorNotFound',
  // 0.2.21：宿主来源文件通道的读失败码（storage-* 浏览器旧码已随通道删除）。
  'sources-unavailable': 'update.sourceErrorUnavailable',
  'sources-network': 'update.sourceErrorNetwork',
  'sources-unauthorized': 'update.sourceErrorUnauthorized',
  'sources-protocol': 'update.sourceErrorReadInvalid',
  'source-list-invalid': 'update.sourceErrorReadInvalid',
  'source-list-unavailable': 'update.sourceErrorReadFailed',
  'sources-server': 'update.sourceErrorReadFailed',
  'sources-method': 'update.sourceErrorReadFailed',
};

/**
 * 0.2.21：最近一次 PUT 失败（saveError）的短行映射。表内码各给一句专用短提示
 * （冲突=已重读请重试；不可写=只读；宿主文件无法解析=这次没有覆盖）；表外码一律
 * 折叠成同一句通用提示 —— 绝不渲染原始错误内容或响应体。
 */
const SOURCE_SAVE_ERROR_KEYS: Record<string, string> = {
  'source-write-conflict': 'update.sourceSaveConflict',
  'source-list-unavailable': 'update.sourceSaveUnavailable',
  'source-list-invalid': 'update.sourceSaveInvalid',
};

function sourceErrorText(code: string | null, t: Translate): string {
  if (code === null || code === '') return '';
  const key = SOURCE_ERROR_KEYS[code];
  return key === undefined ? t('update.sourceErrorInvalid') : t(key);
}

/** 0.2.21：saveError 的短行文案；表外码折叠成一句通用提示，不吐任何详情。 */
function sourceSaveErrorText(code: string | null, t: Translate): string {
  if (code === null || code === '') return '';
  const key = SOURCE_SAVE_ERROR_KEYS[code];
  return key === undefined ? t('update.sourceSaveFailed') : t(key);
}

/** 0.2.11：一行在显示与操作上的判定；'unknown' = 没有可用的运行版本作参照。 */
type DisplayVersionState = LocalVersionStatus | 'unknown';

/** 显示用的一行：来源标签 + 可点的那条通道，绝不携带任何未校验字段。 */
interface DisplayVersionRow {
  key: string;
  version: string;
  path: string;
  state: DisplayVersionState;
  /** 这一行来自哪一类显式来源：宿主机目录 / 宿主机存档 / 远程地址 / GitHub 仓库。 */
  origin: SourceLinkKind;
  /** 产生这一行的那条已保存来源原文（安装闸与陈旧剔除都看它）。 */
  sourceValue: string;
  /**
   * 0.2.11 起唯一的「已经拿到 Host 权威 spec」载体。
   * 0.2.13：GitHub Releases 的列表行**没有** spec（列表里永远不该出现），所以那一类行这里是 null。
   */
  entry: MergedVersionEntry | null;
  /** 0.2.13：来自某条仓库来源的一行已发布 Release；不是 release 行时为 null。 */
  release: RepoReleaseRow | null;
  /** 0.2.13：这一格到底给不给安装入口（Host 的 installable + 客户端 hard 码闸 + 确实更新）。 */
  installable: boolean;
  /** 0.2.13：release 行的展示用「路径」替代串（`owner/repo@tag`），绝不是一个宿主机路径。 */
  label: string;
}

/** 0.2.13：一行 release 在路径那一列里显示的身份串（无协议头、无 URL，只是 repo@tag）。 */
function releaseRowLabel(row: RepoReleaseRow): string {
  return row.sourceValue + '@' + row.tag;
}

/**
 * 0.2.11/0.2.13：把「这次检查的成功项」排成一张表。
 * 行序 = 版本降序（同版本按路径稳定）；同路径或同 spec 只留第一条。
 * 0.2.13 加进 GitHub Releases 的列表行：它们没有 spec、没有下载过任何资产，
 * 因此永远只能以「带原因的标签行」出现，安装入口只给真正合格的 tag。
 * 版本解析不出来的行排在最后（保持 Host 给出的相对顺序），绝不因为不可解析就消失。
 * 0.2.10 的「默认本机列表永远在前」随隐式扫描一起删除：这里没有任何一行不是显式检查来的。
 */
function buildDisplayRows(
  run: SourceCheckRun | null,
  currentVersion: unknown,
): DisplayVersionRow[] {
  const rows: DisplayVersionRow[] = [];
  const seen: Record<string, boolean> = {};
  const merged = run === null ? [] : run.results;
  const listings = run === null || run.listings === undefined ? [] : run.listings;
  const knownReference = typeof currentVersion === 'string' && STRICT_SEMVER_RE.test(currentVersion);
  const extra: MergedVersionEntry[] = [];
  for (let index = 0; index < merged.length; index += 1) {
    const entry = merged[index];
    if (seen[entry.path] === true || seen[entry.spec] === true) continue;
    seen[entry.path] = true;
    seen[entry.spec] = true;
    extra.push(entry);
  }
  extra.sort((a, b) => {
    const order = compareSemverText(b.version, a.version);
    if (!Number.isNaN(order) && order !== 0) return order;
    if (a.path === b.path) return 0;
    return a.path < b.path ? -1 : 1;
  });
  // 0.2.13：release 行按 tag 去重（同一条仓库来源多页读取时同一 tag 只出现一次）。
  const releaseRows: RepoReleaseRow[] = [];
  for (let index = 0; index < listings.length; index += 1) {
    const listing = listings[index];
    if (listing === null || listing === undefined) continue;
    for (let row = 0; row < listing.rows.length; row += 1) {
      const item = listing.rows[row];
      const identity = 'repo:' + item.sourceValue + ':' + item.tag;
      if (seen[identity] === true) continue;
      seen[identity] = true;
      releaseRows.push(item);
    }
  }
  releaseRows.sort((a, b) => {
    const order = compareSemverText(b.version, a.version);
    if (!Number.isNaN(order) && order !== 0) return order;
    // 不可比较的行（版本解析不出来）留在尾部，并保持 repo/tag 的稳定次序。
    const left = releaseRowLabel(a);
    const right = releaseRowLabel(b);
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
  for (let index = 0; index < extra.length; index += 1) {
    const entry = extra[index];
    rows.push({
      key: entry.origin + ':' + entry.spec,
      version: entry.version,
      path: entry.path,
      state: knownReference ? classifyLocalVersion(entry.version, currentVersion) : 'unknown',
      origin: entry.origin,
      sourceValue: entry.sourceValue,
      entry,
      release: null,
      installable: true,
      label: entry.path,
    });
  }
  for (let index = 0; index < releaseRows.length; index += 1) {
    const item = releaseRows[index];
    const state = knownReference ? releaseRowState(item, currentVersion) : 'unknown';
    rows.push({
      key: 'release:' + item.sourceValue + ':' + item.tag,
      version: item.version === null ? item.tag : item.version,
      path: releaseRowLabel(item),
      state,
      origin: 'repo',
      sourceValue: item.sourceValue,
      entry: null,
      release: item,
      installable: releaseRowInstallable(item) && state === 'newer',
      label: releaseRowLabel(item),
    });
  }
  return rows;
}

/**
 * 0.2.13：显示上限是「界面」的事，历史可读性是「Host 分页」的事，两件事分开说。
 * 这一函数是**唯一**一处施加 VERSIONS_MAX_ROWS 的地方，并且把被界面藏掉的行数还回去：
 * 界面说的永远是「还有 N 行没显示」，而不是假装这就是全部（旧的行仍然在 listing 里，
 * 要靠「加载更多」/删除别的来源把它们带到可见区间，不是靠一个静默的数组上限）。
 */
function displayRowBudget(
  run: SourceCheckRun | null,
  currentVersion: unknown,
): { rows: DisplayVersionRow[]; hidden: number } {
  const all = buildDisplayRows(run, currentVersion);
  const rows = all.length <= VERSIONS_MAX_ROWS ? all : all.slice(0, VERSIONS_MAX_ROWS);
  return { rows, hidden: all.length - rows.length };
}

/**
 * 0.2.11：来源被删除或就地改掉之后重算这一份检查结果。
 * 该来源产生的行与失败一并消失（按 sourceValue 精确匹配），汇总数字跟着收敛；
 * 其它来源的行保持原样，绝不因为一条改动而整表清空。
 */
function dropSourceFromRun(run: SourceCheckRun, sourceValue: string): SourceCheckRun {
  if (run === null || run.status === 'idle') return run;
  const results = run.results.filter((entry) => entry.sourceValue !== sourceValue);
  const failures = run.failures.filter((item) => item.sourceValue !== sourceValue);
  // 0.2.13：仓库来源被删/被改时，它那份多页累加的列表一起消失（按 canonical slug 精确匹配）。
  const listings = (run.listings === undefined ? [] : run.listings)
    .filter((listing) => listing.repo !== sourceValue);
  const candidates = run.candidateValues.filter((value) => value !== sourceValue);
  const removed = run.candidateValues.length - candidates.length;
  const listedFailures = run.failures.length - failures.length;
  return {
    ...run,
    candidates: candidates.length,
    checked: Math.max(0, run.checked - removed),
    succeeded: results.length,
    results,
    failures,
    listings,
    failuresHidden: Math.max(0, run.failuresHidden - (removed - listedFailures)),
  };
}

/**
 * 0.2.11：一次串行检查的候选 = **只有**已保存的来源行，规范 + 去重 + 有界。
 * 这里刻意不再有「当前默认路径」这一项：0.2.10 把它排在最前，0.2.11 起任何隐式
 * 目录都不存在，没保存过地址就没有候选（canRunCheck 返回 false，按钮 disabled）。
 */
function sourceCandidatesOf(items: string[]): { values: string[]; truncated: boolean } {
  const values: string[] = [];
  const seen: Record<string, boolean> = {};
  let overflow = 0;
  for (let index = 0; index < items.length; index += 1) {
    const value = normalizeSourceLink(items[index]);
    if (value === null || seen[value] === true) continue;
    seen[value] = true;
    if (values.length >= SOURCE_CHECK_MAX_CANDIDATES) {
      overflow += 1;
      continue;
    }
    values.push(value);
  }
  return { values, truncated: overflow > 0 };
}

/* ------------------------------------------------------------------ *
 * 0.2.21（transport lane + controller lane）：服务端来源清单读/写通道 + 迁移合并 + 旧结果剪枝
 * ------------------------------------------------------------------ */

/**
 * 0.2.21（transport lane）：sources 两条路由的生产 fetch（同源；init 形状与既有 metadata GET /
 * preview POST 完全一致：只有 method+headers(+body)，不覆写 cache/credentials ——
 * fetch 默认 same-origin 就是既有口径，新通道零例外）。
 */
function defaultSourcesFetch(url: string, init: {
  method: string;
  headers: Record<string, string>;
  body?: string;
}): Promise<{ ok: boolean; status: number; text(): Promise<string> }> {
  if (typeof fetch !== 'function') return Promise.reject(new Error('fetch is unavailable'));
  return fetch(url, init);
}

/** 把一次非 200 折成受限 code：Host 名单原样透传（safePreviewCode 消毒），其余按状态折叠。 */
function sourcesFailureCode(body: unknown, status: number, fallback: string): string {
  const rawCode = isPlainObject(body)
    ? (typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : '')
    : '';
  if (rawCode !== '') return safePreviewCode(rawCode);
  if (status === 409) return 'source-write-conflict';
  if (status === 401 || status === 403) return 'sources-unauthorized';
  if (status === 405) return 'sources-method';
  if (status === 404) return 'sources-unavailable';
  return fallback;
}

/**
 * 0.2.21（transport lane，唯一信封解析）：清单回执的逐字段消毒。信封任何一处不合法都抛
 * 'sources-protocol'：包名必须严格等于本包；exists:false 只配 revision 'missing'，exists:true
 * 只配 64 位小写 sha256；items 必须是 0..20 条且每一条都过 normalizeSourceLink ——
 * 一条不合法整份失败（已存在的坏文件绝不部分采纳、更不当成空清单），
 * canonical 重复只是冗余，收成一份。
 */
function parseSourcesEnvelope(body: unknown): UpdateSourcesList {
  if (!isPlainObject(body)) throw previewFailure('sources-protocol');
  if (body.package !== UPDATE_PACKAGE) throw previewFailure('sources-protocol');
  if (typeof body.exists !== 'boolean') throw previewFailure('sources-protocol');
  const revision = typeof body.revision === 'string' ? body.revision : '';
  if (body.exists === true
    ? !SOURCES_REVISION_RE.test(revision)
    : revision !== SOURCES_REVISION_MISSING) {
    throw previewFailure('sources-protocol');
  }
  const rawItems = body.items;
  if (!Array.isArray(rawItems) || rawItems.length > SOURCE_MAX_ITEMS) {
    throw previewFailure('sources-protocol');
  }
  const items: string[] = [];
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < rawItems.length; index += 1) {
    const value = normalizeSourceLink(rawItems[index]);
    if (value === null) throw previewFailure('sources-protocol');
    if (seen[value] === true) continue;
    seen[value] = true;
    items.push(value);
  }
  return { exists: body.exists, revision, items };
}

/**
 * 0.2.21（transport lane）：读服务端来源清单（GET {apiBase}/local-update/sources）。
 * 只同源、零扫描、零文件访问；请求 init 与 metadata 同款（method+headers，无 body）。
 * missing：exists:false + revision:'missing' + items=Host 配置默认规范来源；
 * 已存在：exists:true + 64 位小写 sha256 revision。坏信封/坏条目一律 sources-protocol。
 * @param fetchImpl - 测试注入；生产为同源 fetch（无任何本地 fallback）。
 */
async function fetchSourcesList(fetchImpl?: SourcesFetchLike): Promise<UpdateSourcesList> {
  const request: SourcesFetchLike = fetchImpl || defaultSourcesFetch;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(SOURCES_ENDPOINT, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
  } catch (_error) {
    throw previewFailure('sources-network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('sources-network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) {
    throw previewFailure(sourcesFailureCode(body, response.status, 'sources-server'), response.status);
  }
  return parseSourcesEnvelope(body);
}

/**
 * 0.2.21（transport lane）：整份写回服务端来源清单（PUT {apiBase}/local-update/sources）。
 * 请求体键集合严格 {baseRevision,items}、content-type application/json（由这里构造，
 * 输入对象上的任何其它键都不出门）。输入本地先严格校验：baseRevision 是 'missing'
 * 或 64 位小写 sha256；items 是 0..20 条且每一条都过 normalizeSourceLink ——
 * 一条不合法整笔拒绝（'sources-invalid'）：绝不发半截请求，绝不把「合法子集」
 * 写回去造成误清空；canonical 重复先去重再出门；空数组是显式清空（允许）。
 * 409 → 'source-write-conflict'；成功回执走与 GET 同一道信封消毒，且必须 exists:true。
 */
async function saveSourcesList(
  input: UpdateSourcesSaveInput,
  fetchImpl?: SourcesFetchLike,
): Promise<UpdateSourcesList> {
  const source: Record<string, unknown> | null = isPlainObject(input)
    ? input as Record<string, unknown> : null;
  const baseRevision = source !== null && typeof source.baseRevision === 'string'
    ? source.baseRevision : '';
  if (baseRevision !== SOURCES_REVISION_MISSING && !SOURCES_REVISION_RE.test(baseRevision)) {
    throw previewFailure('sources-invalid');
  }
  const rawItems = source !== null && Array.isArray(source.items) ? source.items : null;
  if (rawItems === null || rawItems.length > SOURCE_MAX_ITEMS) {
    throw previewFailure('sources-invalid');
  }
  const seen: Record<string, boolean> = {};
  const items: string[] = [];
  for (let index = 0; index < rawItems.length; index += 1) {
    const value = normalizeSourceLink(rawItems[index]);
    if (value === null) throw previewFailure('sources-invalid');
    if (seen[value] === true) continue;
    seen[value] = true;
    items.push(value);
  }
  const request: SourcesFetchLike = fetchImpl || defaultSourcesFetch;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(SOURCES_ENDPOINT, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ baseRevision, items }),
    });
  } catch (_error) {
    throw previewFailure('sources-network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('sources-network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) {
    throw previewFailure(sourcesFailureCode(body, response.status, 'sources-server'), response.status);
  }
  const saved = parseSourcesEnvelope(body);
  if (saved.exists !== true) throw previewFailure('sources-protocol');
  return saved;
}

/**
 * 0.2.21：首次迁移的合并清单（纯函数）。优先级（验收①）：
 * 1) v0220 namespaced 键的**原文**存在（非空）→ 它是唯一浏览器素材（decodeSourceStore
 *    已规范+去重+≤20，dropped/truncated 如实透传），绝不与注入行叠加；
 * 2) 原文不存在 → 用消费方注入的只读 legacy 行（逐条再规范）；
 * 3) config 默认按原序**补足**到上限，绝不挤掉前面的浏览器手动来源；
 * 全程先到先得去重 + SOURCE_MAX_ITEMS 上限；一个字都不写回浏览器。
 */
function mergeMigrationSources(
  browserText: string | null,
  injectedLegacy: readonly string[],
  defaults: readonly string[],
): { items: string[]; dropped: number; truncated: boolean } {
  const items: string[] = [];
  const seen: Record<string, boolean> = {};
  let dropped = 0;
  let truncated = false;
  if (typeof browserText === 'string' && browserText !== '') {
    const decoded = decodeSourceStore(browserText);
    dropped += decoded.dropped;
    truncated = truncated || decoded.truncated;
    for (let index = 0; index < decoded.items.length; index += 1) {
      const value = decoded.items[index];
      if (seen[value] !== true) {
        seen[value] = true;
        items.push(value);
      }
    }
  } else if (Array.isArray(injectedLegacy)) {
    for (let index = 0; index < injectedLegacy.length; index += 1) {
      const normalized = normalizeSourceLink(injectedLegacy[index]);
      if (normalized === null) {
        dropped += 1;
        continue;
      }
      if (seen[normalized] !== true) {
        seen[normalized] = true;
        items.push(normalized);
      }
    }
  }
  for (let index = 0; index < defaults.length; index += 1) {
    if (items.length >= SOURCE_MAX_ITEMS) {
      truncated = true;
      break;
    }
    const value = defaults[index];
    if (seen[value] !== true) {
      seen[value] = true;
      items.push(value);
    }
  }
  return { items, dropped, truncated };
}

/**
 * 0.2.21：清单采纳/并发改写后的旧结果剪枝。candidateValues 里已不在新清单中的每一条
 * 走既有 dropSourceFromRun（行、失败、列表与汇总同步收敛）；清单增长不删任何行，
 * 由快照的候选集合比对把旧「没有新版」退回 null。
 */
function pruneRunToActiveSources(run: SourceCheckRun, items: readonly string[]): SourceCheckRun {
  if (run === null || run.status === 'idle') return run;
  const active: Record<string, boolean> = {};
  for (let index = 0; index < items.length; index += 1) active[items[index]] = true;
  const removed: string[] = [];
  for (let index = 0; index < run.candidateValues.length; index += 1) {
    const value = run.candidateValues[index];
    if (active[value] !== true) removed.push(value);
  }
  let next = run;
  for (let index = 0; index < removed.length; index += 1) {
    next = dropSourceFromRun(next, removed[index]);
  }
  return next;
}

/**
 * 0.2.9：请求 Host 预检一个远程存档地址（同源 POST {url}）。
 * 浏览器只发这一笔同源请求，绝不直连远程主机；Host 自己下载、自己校验，
 * 200 回答的 spec 是「本机暂存好的那份已校验存档」——客户端只把它透传给
 * 既有的显式确认 → 官方 pluginManager.installBundle 流程，永不拼 spec。
 * @param url - classifyUpdateSource 归一化后的 https 地址。
 * @param fetchImpl - 测试注入；生产为同源 fetch。
 * @returns Host 确认的安装目标（origin 固定为 'remote'）。
 */
async function previewRemoteUpdate(url: string, fetchImpl?: PreviewFetchLike): Promise<LocalUpdatePreview> {
  if (typeof url !== 'string' || url === '' || url.length > UPDATE_REMOTE_MAX_LENGTH
    || URL_UNSAFE_CHARS_RE.test(url) || !HTTPS_URL_RE.test(url)) {
    throw previewFailure('invalid-url');
  }
  const request = fetchImpl || defaultPreviewFetch;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(REMOTE_PREVIEW_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ [REMOTE_PREVIEW_FIELD]: url }),
    });
  } catch (_error) {
    throw previewFailure('network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) {
    const rawCode = isPlainObject(body)
      ? (typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : '')
      : '';
    const code = rawCode !== ''
      ? safePreviewCode(rawCode)
      : response.status === 401 || response.status === 403 ? 'unauthorized'
        : response.status === 405 ? 'method-not-allowed'
          : response.status === 409 ? 'busy'
            : response.status === 413 ? 'too-large'
              : response.status === 415 ? 'unsupported-media-type'
                : response.status === 502 ? 'remote-unreachable'
                  : response.status === 404 ? 'unavailable' : 'server';
    throw previewFailure(code, response.status);
  }
  if (!isPlainObject(body)) throw previewFailure('protocol');
  const spec = typeof body.spec === 'string' ? body.spec : '';
  const name = typeof body.name === 'string' ? body.name : '';
  const version = typeof body.version === 'string' ? body.version : '';
  if (name !== UPDATE_PACKAGE) throw previewFailure('wrong-package');
  if (!isSemver(version)) throw previewFailure('protocol');
  // 唯一可以进安装 RPC 的值：Host 暂存好的本机 file:/绝对路径 归档，绝不是 URL。
  if (!isStagedArchiveSpec(spec)) throw previewFailure('protocol');
  // 来源/归档摘要只是可选的展示值：形状不合法就丢掉，绝不因此拦住一次合法安装。
  let source: RemotePreviewSource | undefined;
  if (isPlainObject(body.source) && body.source.kind === REMOTE_SOURCE_KIND) {
    const host = typeof body.source.host === 'string' ? body.source.host.toLowerCase() : '';
    const path = typeof body.source.path === 'string' ? body.source.path : '';
    if (SAFE_HOSTNAME_RE.test(host) && SAFE_REMOTE_PATH_RE.test(path)) source = { host, path };
  }
  let archive: RemotePreviewArchive | undefined;
  if (isPlainObject(body.archive)) {
    const filename = typeof body.archive.filename === 'string' ? body.archive.filename : '';
    const bytes = typeof body.archive.bytes === 'number' && Number.isFinite(body.archive.bytes)
      && body.archive.bytes >= 0 ? body.archive.bytes : -1;
    const sha256 = typeof body.archive.sha256 === 'string' ? body.archive.sha256 : '';
    if (SAFE_FILENAME_RE.test(filename) && bytes >= 0 && SHA256_HEX_RE.test(sha256)) {
      archive = { filename, bytes, sha256 };
    }
  }
  return {
    spec, name: UPDATE_PACKAGE, version, origin: 'remote',
    ...(source === undefined ? {} : { source }),
    ...(archive === undefined ? {} : { archive }),
  };
}

/** 0.2.11：同源只读 GET；不带请求体（GET + body 会被 fetch 直接拒绝）。 */
function defaultReadFetch(url: string, init: {
  method: string;
  headers: Record<string, string>;
}): Promise<{ ok: boolean; status: number; text(): Promise<string> }> {
  if (typeof fetch !== 'function') return Promise.reject(new Error('fetch is unavailable'));
  return fetch(url, init);
}

/** 把一次非 200 回答折成受限 code：绝不带出响应体原文。 */
function readFailureCode(
  body: unknown,
  status: number,
  prefix: string,
  fallback: string,
): string {
  const rawCode = isPlainObject(body)
    ? (typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : '')
    : '';
  if (rawCode !== '') return safePreviewCode(rawCode);
  if (status === 401 || status === 403) return prefix + '-unauthorized';
  if (status === 405) return prefix + '-method';
  if (status === 404) return prefix + '-unavailable';
  return fallback;
}

/**
 * 0.2.11：向 Host 只读地取「不扫描的元数据」（GET local-update/metadata）。
 * Host 侧零文件系统访问：不 readdir、不 stat、不读归档，因此它替代了 0.2.6/0.2.7
 * 那两条会被当成「默认本机目录检查」的通道。契约（与 src/host 的实现冻结一致）：
 *   200 {package, currentVersion, discovery:'explicit', localUpdateCheck, allowedRoots:[{path,origin}]}
 *   非 200 {error, message}（405 Allow: GET；401/403 空体；500 metadata-failed）。
 * 逐字段严格校验：package 必须是本包、currentVersion 必须严格 Semver、
 * discovery 必须是 'explicit'、allowedRoots 必须是数组，条目 path 必须宿主机绝对路径且
 * origin ∈ {config,env,workspace}；不合法的**单条**被丢弃并计入 dropped，绝不进 DOM。
 * 信封本身不合法才抛 metadata-protocol。客户端绝不把 allowedRoots 自动写进来源列表。
 * @param fetchImpl - 测试注入；生产为同源 fetch。
 */
async function fetchUpdateMetadata(fetchImpl?: ReadFetchLike): Promise<UpdateMetadata> {
  const request: ReadFetchLike = fetchImpl || defaultReadFetch;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(METADATA_ENDPOINT, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
  } catch (_error) {
    throw previewFailure('metadata-network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('metadata-network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) {
    throw previewFailure(readFailureCode(
      body, response.status, 'metadata', 'metadata-server',
    ), response.status);
  }
  if (!isPlainObject(body)) throw previewFailure('metadata-protocol');
  if (body.package !== UPDATE_PACKAGE) throw previewFailure('metadata-protocol');
  if (body.discovery !== 'explicit') throw previewFailure('metadata-protocol');
  const currentVersion = body.currentVersion;
  if (typeof currentVersion !== 'string' || !STRICT_SEMVER_RE.test(currentVersion)) {
    throw previewFailure('metadata-protocol');
  }
  if (typeof body.localUpdateCheck !== 'boolean') throw previewFailure('metadata-protocol');
  const rawRoots = body.allowedRoots;
  if (!Array.isArray(rawRoots)) throw previewFailure('metadata-protocol');
  const allowedRoots: AllowedRoot[] = [];
  let dropped = 0;
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < rawRoots.length; index += 1) {
    const raw = rawRoots[index];
    const path = isPlainObject(raw) ? normalizeHostDirectory(raw.path) : null;
    const origin = isPlainObject(raw) && typeof raw.origin === 'string' ? raw.origin : '';
    if (path === null || ALLOWED_ORIGIN_SET[origin] !== true || seen[path] === true) {
      dropped += 1;
      continue;
    }
    if (allowedRoots.length >= ALLOWED_ROOTS_MAX) {
      dropped += 1;
      continue;
    }
    seen[path] = true;
    allowedRoots.push({ path, origin });
  }
  return {
    currentVersion,
    localUpdateCheck: body.localUpdateCheck,
    allowedRoots,
    dropped,
  };
}

/* ------------------------------------------------------------------ *
 * 0.2.7：本机版本列表的协议层（只读 GET + 逐字段消毒 + 客户端 SemVer 判定）
 * ------------------------------------------------------------------ */

/**
 * 严格 SemVer：数字段不许前导零，预发布标识按 semver §11 的构成，
 * 构建元数据只许出现一次且非空。口径与 Host 的 SEMVER_PATTERN 一致。
 */
const STRICT_SEMVER_RE
  = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+(?:[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** 列表最多渲染的行数；超过就同样标记 truncated（Host 的上限只会更大区间内生效）。 */
const VERSIONS_MAX_ROWS = 200;

interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  /** 预发布标识（已按 '.' 拆段）；空数组 = 没有预发布。构建元数据被丢弃。 */
  pre: string[];
}

/** 解析严格 SemVer；不合法返回 null（构建元数据一律忽略，不参与比较）。 */
function parseSemverParts(value: unknown): SemverParts | null {
  if (typeof value !== 'string' || !STRICT_SEMVER_RE.test(value)) return null;
  const withoutBuild = value.split('+')[0];
  const dash = withoutBuild.indexOf('-');
  const core = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
  const pre = dash === -1 ? [] : withoutBuild.slice(dash + 1).split('.');
  const bits = core.split('.');
  return {
    major: Number(bits[0]),
    minor: Number(bits[1]),
    patch: Number(bits[2]),
    pre,
  };
}

/** 预发布标识比较：纯数字按数值、数字 < 字母数字、字母数字按 ASCII 字典序。 */
function comparePreIdentifier(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const a = Number(left);
    const b = Number(right);
    return a === b ? 0 : (a < b ? -1 : 1);
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left === right ? 0 : (left < right ? -1 : 1);
}

/**
 * 按 SemVer 优先级比较两个版本串：先 major/minor/patch，再预发布（有预发布 < 无预发布，
 * 逐段比较，段少者小），构建元数据忽略。任一串不合法时返回 NaN（调用方不得据此排序）。
 */
function compareSemverText(left: unknown, right: unknown): number {
  const a = parseSemverParts(left);
  const b = parseSemverParts(right);
  if (a === null || b === null) return Number.NaN;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const shared = Math.min(a.pre.length, b.pre.length);
  for (let index = 0; index < shared; index += 1) {
    const result = comparePreIdentifier(a.pre[index], b.pre[index]);
    if (result !== 0) return result;
  }
  if (a.pre.length === b.pre.length) return 0;
  return a.pre.length < b.pre.length ? -1 : 1;
}

/**
 * 0.2.7：一行相对「正在运行的版本」的位置。两侧都应先过 STRICT_SEMVER_RE，
 * 所以这里正常情况下永不遇到 NaN；万一拿到了不可解析的串，宁可判成 older ——
 * older 只给官方回滚说明，绝不预览、绝不安装，是安全的方向。
 * @param version - 列表里的版本。
 * @param currentVersion - Host 报告的正在运行的版本。
 * @returns 'newer' | 'current' | 'older'。
 */
function classifyLocalVersion(version: unknown, currentVersion: unknown): LocalVersionStatus {
  const order = compareSemverText(version, currentVersion);
  if (Number.isNaN(order)) return 'older';
  if (order === 0) return 'current';
  return order > 0 ? 'newer' : 'older';
}

/** 列表行的消毒：四字段逐字来自 Host，任一不合规格 → 丢弃这一行（绝不进入 DOM）。 */
function parseVersionsEntry(raw: unknown, currentVersion: string): LocalVersionEntry | null {
  if (!isPlainObject(raw)) return null;
  if (raw.name !== UPDATE_PACKAGE) return null;
  if (!isHostAbsolutePath(raw.path)) return null;
  if (!isInstallSpec(raw.spec)) return null;
  const version = raw.version;
  if (typeof version !== 'string' || !STRICT_SEMVER_RE.test(version)) return null;
  // 两侧都通过了严格校验，所以这里不可能是 NaN；0=当前、>0=可更新、<0=较旧。
  return {
    path: raw.path,
    spec: raw.spec,
    name: UPDATE_PACKAGE,
    version,
    status: classifyLocalVersion(version, currentVersion),
  };
}

/**
 * 0.2.11：目录列表信封校验。结构本身不合法才抛 versions-protocol；
 * 单行不合法只计数（dropped 是纯数字，绝不带出被丢弃的原始内容）。
 * Host 的键集合：{source,currentVersion,latest,versions,truncated,reason}。
 */
function parseVersionsEnvelope(body: unknown): LocalVersionsInfo {
  if (!isPlainObject(body)) throw previewFailure('versions-protocol');
  const source = body.source;
  if (!isPlainObject(source) || source.kind !== UPDATE_SOURCE_KIND) {
    throw previewFailure('versions-protocol');
  }
  const rootPath = source.path;
  if (rootPath !== null && !isHostAbsolutePath(rootPath)) throw previewFailure('versions-protocol');
  const currentVersion = body.currentVersion;
  if (typeof currentVersion !== 'string' || !STRICT_SEMVER_RE.test(currentVersion)) {
    throw previewFailure('versions-protocol');
  }
  if (!Array.isArray(body.versions)) throw previewFailure('versions-protocol');
  if (typeof body.truncated !== 'boolean') throw previewFailure('versions-protocol');
  // reason：null = 正常；'disabled' = 运维关掉本机检查（此时 path 为 null、versions 为空）。
  const reason = body.reason;
  if (reason !== null && reason !== undefined && typeof reason !== 'string') {
    throw previewFailure('versions-protocol');
  }
  // latest：可选的第 4 个字段；形状不合法只丢弃这一项，绝不拦住整份列表。
  let latest: LocalVersionEntry | null = null;
  if (body.latest !== null && body.latest !== undefined) {
    latest = parseVersionsEntry(body.latest, currentVersion);
  }
  let dropped = 0;
  let capped = 0;
  const rows: LocalVersionEntry[] = [];
  for (const raw of body.versions) {
    const entry = parseVersionsEntry(raw, currentVersion);
    if (entry === null) {
      dropped += 1;
      continue;
    }
    if (rows.length >= VERSIONS_MAX_ROWS) {
      // 合法的行也仍要受渲染上限约束：它计入 truncated，而不是 dropped。
      capped += 1;
      continue;
    }
    rows.push(entry);
  }
  return {
    source: { kind: UPDATE_SOURCE_KIND, path: rootPath },
    currentVersion,
    latest,
    versions: rows,
    truncated: body.truncated === true || capped > 0,
    dropped,
    reason: reason === undefined ? null : reason,
  };
}

/**
 * 0.2.11：向 Host 只读地列出**一个显式目录**里全部可校验的包。
 * 唯一形状：GET /api/dsh-model-usage/local-update/versions?dir=<宿主机绝对目录>。
 * 没有 dir 就不发请求（Host 那边是 400 dir-required，客户端自己先拦下来），
 * 因此不存在「无参 = 扫默认目录」这条退路；也没有请求体、没有包名参数。
 * @param dir - 用户显式保存并点「检查」的那条目录来源（已经过 normalizeHostDirectory）。
 * @param fetchImpl - 测试注入；生产为同源 fetch。
 * @returns 已通过逐字段消毒的列表。
 */
async function fetchLocalVersions(dir: unknown, fetchImpl?: ReadFetchLike): Promise<LocalVersionsInfo> {
  const value = normalizeHostDirectory(dir);
  if (value === null) throw previewFailure('dir-invalid');
  const request: ReadFetchLike = fetchImpl || defaultReadFetch;
  const url = VERSIONS_ENDPOINT + '?' + VERSIONS_DIR_PARAM + '=' + encodeURIComponent(value);
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
  } catch (_error) {
    throw previewFailure('versions-network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('versions-network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) {
    // Host 的受限 code（dir-required/dir-invalid/dir-not-allowed/dir-unavailable/versions-failed）
    // 过滤后只作为 code 显示；响应里的 message 原文绝不进 DOM，也绝不回显路径。
    throw previewFailure(readFailureCode(body, response.status, 'versions', 'versions-server'), response.status);
  }
  return parseVersionsEnvelope(body);
}

/** 目录列表自己的文案 key；与预览/安装/元数据三处文案互不复用。 */
const VERSIONS_ERROR_KEYS: Record<string, string> = {
  'versions-network': 'update.listFailedNetwork',
  'versions-unauthorized': 'update.listFailedAuth',
  'versions-unavailable': 'update.listFailedUnavailable',
  'versions-method': 'update.listFailedUnavailable',
  'versions-server': 'update.listFailedServer',
  'versions-failed': 'update.listFailedServer',
  'versions-protocol': 'update.listFailedProtocol',
  'dir-required': 'update.listFailedDirRequired',
  'dir-invalid': 'update.listFailedDirInvalid',
  'dir-not-allowed': 'update.listFailedDirNotAllowed',
  'dir-unavailable': 'update.listFailedDirUnavailable',
  'disabled': 'update.listFailedDisabled',
  network: 'update.listFailedNetwork',
  unauthorized: 'update.listFailedAuth',
  unavailable: 'update.listFailedUnavailable',
  'method-not-allowed': 'update.listFailedUnavailable',
  server: 'update.listFailedServer',
  protocol: 'update.listFailedProtocol',
};

function versionsErrorText(error: LocalUpdateError | null, t: Translate): string {
  if (!error) return t('update.listError');
  // 二次消毒：任意来源的 code 都必须先过白名单正则才允许进文案参数。
  const code = safePreviewCode(error.code);
  const key = VERSIONS_ERROR_KEYS[code];
  if (key !== undefined) return t(key);
  return t('update.listFailedCode', { code });
}

/** 0.2.11：元数据通道自己的文案 key；与列表/预览/安装互不复用。 */
const METADATA_ERROR_KEYS: Record<string, string> = {
  'metadata-network': 'update.metadataUnavailable',
  'metadata-unauthorized': 'update.metadataUnavailable',
  'metadata-unavailable': 'update.metadataUnavailable',
  'metadata-method': 'update.metadataUnavailable',
  'metadata-server': 'update.metadataUnavailable',
  'metadata-failed': 'update.metadataUnavailable',
  'metadata-protocol': 'update.metadataUnavailable',
};

function metadataErrorText(error: LocalUpdateError | null, t: Translate): string {
  if (!error) return t('update.metadataUnavailable');
  const code = safePreviewCode(error.code);
  const key = METADATA_ERROR_KEYS[code];
  if (key !== undefined) return t(key);
  return t('update.metadataUnavailable');
}

/**
 * 0.2.13：GitHub Releases 的协议层（contract §4/§5/§7 + 宿主 lane 冻结口径）。
 * 三条铁律在这一层里可断言：
 *   1) 形状不对的单行被丢弃并计数（dropped 是纯数字，被丢的原文绝不进 DOM）；
 *      信封本身不对才抛 releases-protocol；
 *   2) 客户端只保留**整数页码**：Host 回显的任何 URL（Link、browser_download_url、nextUrl）
 *      都不读、不存、不渲染 —— 这一层的输出里没有 URL 字段；
 *   3) 列表里永远没有 spec：可安装性只是 Host 的判定 + 客户端的 hard 码第二道闸，
 *      真正的安装目标只能来自一次显式 release-preview 回执。
 */

/** 0.2.13：列表回执里 Host 唯一可能回答的来源 kind 与 host。 */
const RELEASE_SOURCE_KIND = 'repo';
const RELEASE_SOURCE_HOST = 'api.github.com';
/** 0.2.13：预览回执里 Host 唯一可能回答的来源 kind 与 host（资产在 github.com 那一侧）。 */
const RELEASE_PREVIEW_HOST = 'github.com';
/** 0.2.13：release 展示字段的长度上界（消毒用，不是业务判定）。 */
const RELEASE_NAME_MAX = 200;
const RELEASE_STATE_MAX = 32;
/** 0.2.13：可显示的发布时间形状（Host 已按 ISO-8601 回显；不合法只丢这一项）。 */
const RELEASE_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** 0.2.13：一段可安全展示的短文本：无控制字符、有长度上界；不合法返回 null。 */
function releaseText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '' || text.length > max || PATH_CONTROL_RE.test(text)) return null;
  return text;
}

/** 0.2.13：非负安全整数（大小/id 一类）；不合法返回 null。 */
function releaseCountOr(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** 0.2.13：64 位小写十六进制摘要；null 是合法值（表示这一侧没有佐证）。 */
function releaseDigestOr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' && SHA256_HEX_RE.test(value) ? value : null;
}

/** 列表行里的资产摘要；形状不对只丢这一项，不丢整行。 */
function parseReleaseAsset(raw: unknown): RepoReleaseAsset | null {
  if (!isPlainObject(raw)) return null;
  const name = releaseText(raw.name, RELEASE_NAME_MAX);
  const state = releaseText(raw.state, RELEASE_STATE_MAX);
  if (name === null || !RELEASE_ASSET_NAME_RE.test(name)) return null;
  if (state === null) return null;
  const size = releaseCountOr(raw.size);
  if (size === null) return null;
  if (typeof raw.sums !== 'boolean') return null;
  return { name, size, state, digest: releaseDigestOr(raw.digest), sums: raw.sums === true };
}

/** 0.2.13：一行 Release 的消毒。返回 null = 这一行形状不对，只计数，绝不进 DOM。 */
function parseReleaseRow(raw: unknown, sourceValue: string): RepoReleaseRow | null {
  if (!isPlainObject(raw)) return null;
  const tag = raw.tag;
  if (typeof tag !== 'string' || !RELEASE_TAG_RE.test(tag)) return null;
  if (typeof raw.installable !== 'boolean') return null;
  if (typeof raw.prerelease !== 'boolean' || typeof raw.draft !== 'boolean') return null;
  const version = typeof raw.version === 'string' && isSemver(raw.version) ? raw.version : null;
  if (raw.version !== null && raw.version !== undefined && version === null) return null;
  const newer = raw.newer;
  // 缺键按「Host 没能判定」对待（null），不是把整行丢掉：行仍然要看得见。
  if (newer !== undefined && newer !== true && newer !== false && newer !== null) return null;
  const reasons: string[] = [];
  if (Array.isArray(raw.reasons)) {
    for (let index = 0; index < raw.reasons.length && reasons.length < RELEASE_REASONS_MAX; index += 1) {
      const item = raw.reasons[index];
      if (typeof item !== 'string') continue;
      const code = safePreviewCode(item);
      if (code === 'unknown' || reasons.indexOf(code) !== -1) continue;
      reasons.push(code);
    }
  }
  return {
    id: releaseCountOr(raw.id),
    tag,
    version,
    name: releaseText(raw.name, RELEASE_NAME_MAX),
    prerelease: raw.prerelease === true,
    draft: raw.draft === true,
    publishedAt: typeof raw.publishedAt === 'string' && RELEASE_ISO_RE.test(raw.publishedAt)
      ? raw.publishedAt : null,
    createdAt: typeof raw.createdAt === 'string' && RELEASE_ISO_RE.test(raw.createdAt)
      ? raw.createdAt : null,
    newer: newer === true ? true : (newer === false ? false : null),
    installable: raw.installable === true,
    reasons,
    asset: parseReleaseAsset(raw.asset),
    sourceValue,
  };
}

/** 0.2.13：分页回执里的 rate 段；任何一项不合法就整段丢弃（宁可不显示，也不显示假的配额）。 */
function parseReleaseRate(raw: unknown): ReleaseRate | null {
  if (!isPlainObject(raw)) return null;
  const resetAt = typeof raw.resetAt === 'string' && RELEASE_ISO_RE.test(raw.resetAt) ? raw.resetAt : null;
  const rate: ReleaseRate = {
    limit: releaseCountOr(raw.limit),
    remaining: releaseCountOr(raw.remaining),
    used: releaseCountOr(raw.used),
    resetAt,
  };
  if (rate.limit === null && rate.remaining === null && rate.used === null && resetAt === null) return null;
  return rate;
}

/** 0.2.13：Host 回显的 next 只接受「一个比本页更大的整数页码」，别的一律当作没有下一页。 */
function parseReleaseNext(raw: unknown, page: number, maxPages: number): number | null {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) return null;
  const next = raw.page;
  if (typeof next !== 'number' || !Number.isInteger(next)) return null;
  if (next <= page || next > maxPages) return null;
  return next;
}

/** 0.2.13：列表信封的逐字段消毒。 */
function parseReleasesEnvelope(body: unknown, repo: string): RemoteReleasesInfo {
  if (!isPlainObject(body)) throw previewFailure('releases-protocol');
  const source = body.source;
  if (!isPlainObject(source) || source.kind !== RELEASE_SOURCE_KIND
    || source.host !== RELEASE_SOURCE_HOST || source.repo !== repo) {
    throw previewFailure('releases-protocol');
  }
  const currentVersion = body.currentVersion;
  if (typeof currentVersion !== 'string' || !STRICT_SEMVER_RE.test(currentVersion)) {
    throw previewFailure('releases-protocol');
  }
  if (!Array.isArray(body.releases)) throw previewFailure('releases-protocol');
  if (typeof body.truncated !== 'boolean') throw previewFailure('releases-protocol');
  const page = releaseCountOr(body.page);
  const perPage = releaseCountOr(body.perPage);
  if (page === null || page < 1 || perPage === null || perPage < 1) {
    throw previewFailure('releases-protocol');
  }
  // limits 是宿主 lane 新加的那段「把上界说清楚」的数据：有就用，没有就用客户端硬上限。
  let maxPages = RELEASE_PAGE_HARD_MAX;
  if (isPlainObject(body.limits)) {
    const declared = releaseCountOr(body.limits.maxPages);
    if (declared !== null && declared >= 1 && declared <= RELEASE_PAGE_HARD_MAX) maxPages = declared;
  }
  let dropped = 0;
  const rows: RepoReleaseRow[] = [];
  for (let index = 0; index < body.releases.length; index += 1) {
    const row = parseReleaseRow(body.releases[index], repo);
    if (row === null) {
      dropped += 1;
      continue;
    }
    if (rows.length >= RELEASE_ROWS_PER_SOURCE_MAX) {
      // 合法行也要受本页显示上界约束：计入 dropped 并由 truncated 说话，绝不静默。
      dropped += 1;
      continue;
    }
    rows.push(row);
  }
  const latest = parseReleaseRow(body.latest, repo);
  const paginationRaw = body.pagination;
  const pagination = typeof paginationRaw === 'string'
    && RELEASE_PAGINATION_SET[paginationRaw] === true ? paginationRaw : 'link-invalid';
  const next = parseReleaseNext(body.next, page, maxPages);
  const reasonRaw = typeof body.reason === 'string' ? safePreviewCode(body.reason) : null;
  return {
    repo,
    currentVersion,
    page,
    perPage,
    maxPages,
    rows,
    latestTag: latest === null ? null : latest.tag,
    truncated: body.truncated === true,
    next,
    pagination,
    reason: reasonRaw === null || reasonRaw === 'unknown' ? null : reasonRaw,
    rate: parseReleaseRate(body.rate),
    dropped,
  };
}

/** 0.2.13：把一次非 200 的回答折成受限 code；绝不带出响应体原文。 */
function releaseFailureCode(body: unknown, status: number): string {
  const rawCode = isPlainObject(body)
    ? (typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : '')
    : '';
  if (rawCode !== '') return safePreviewCode(rawCode);
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 405) return 'releases-method';
  if (status === 409) return 'busy';
  if (status === 413) return 'releases-too-large';
  if (status === 415) return 'unsupported-media-type';
  if (status === 429) return 'rate-limited';
  if (status === 404) return 'releases-unavailable';
  return 'releases-server';
}

/** 0.2.13：受限失败对象；rate-limited 额外带上整数秒（Host 给 null 时界面就不报数字）。 */
/** 0.2.13：失败对象上可能挂的两个配额字段（都经过消毒；Host 的 message 原文永不参与）。 */
interface PreviewFailure extends Error {
  code: string;
  status?: number;
  retryAfterSeconds?: number | null;
  resetAtIso?: string | null;
}

function releaseFailure(body: unknown, status: number): PreviewFailure {
  const code = releaseFailureCode(body, status);
  const failure = previewFailure(code, status) as PreviewFailure;
  if ((code === 'rate-limited' || code === 'unauthorized' || code === 'releases-server')
    && isPlainObject(body)) {
    if (code === 'rate-limited') {
      failure.retryAfterSeconds = releaseCountOr(body.retryAfterSeconds);
    }
    // resetAt 只在形状合法时才带出去；null / 不合法 = 界面不提恢复时刻。
    failure.resetAtIso = typeof body.resetAt === 'string' && RELEASE_ISO_RE.test(body.resetAt)
      ? body.resetAt : null;
  }
  return failure;
}

/**
 * 0.2.13：读一页已发布的 Releases（同源 POST {repo[,page]}）。
 * 语法不对就**不发请求**（repo-invalid / page-invalid 都在本地判掉）；
 * 浏览器永不直连 api.github.com，也从不提交任何 URL —— 只有 canonical slug 与页码。
 * @param repo - 已保存的那条仓库来源（canonical owner/repo）。
 * @param page - 省略 = 第 1 页；只有显式「加载更多」才会带上 >1 的页码。
 * @param fetchImpl - 测试注入；生产为同源 fetch。
 */
async function fetchRemoteReleases(
  repo: unknown,
  page?: unknown,
  fetchImpl?: PreviewFetchLike,
): Promise<RemoteReleasesInfo> {
  const slug = normalizeRepoSlug(repo);
  if (slug === null) throw previewFailure('repo-invalid');
  let pageNo: number | undefined;
  if (page !== undefined && page !== null) {
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1
      || page > RELEASE_PAGE_HARD_MAX) {
      throw previewFailure('page-invalid');
    }
    pageNo = page;
  }
  const request = fetchImpl || defaultPreviewFetch;
  const payload: Record<string, unknown> = { [REMOTE_RELEASES_REPO_FIELD]: slug };
  if (pageNo !== undefined) payload[REMOTE_RELEASES_PAGE_FIELD] = pageNo;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(REMOTE_RELEASES_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (_error) {
    throw previewFailure('releases-network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('releases-network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) throw releaseFailure(body, response.status);
  const info = parseReleasesEnvelope(body, slug);
  // 回显的仓库必须就是我提交的那一个：一条仓库来源永远读不到另一个仓库的行。
  if (info.repo !== slug) throw previewFailure('releases-protocol');
  return info;
}

/**
 * 0.2.13：仓库 tag 的权威预览回执消毒。六道闸缺一不可（比归档预览多两道，
 * 因为用户确认的是「某个仓库的某个 tag」）：本包名、严格 SemVer、spec 是本机暂存件、
 * version 必须等于 tag 里的那个版本、回显的 repo/tag 必须等于我提交的那一对。
 * 任何一项不对 → 受限 code；这一份回执永远进不了确认层，也永远进不了安装 RPC。
 */
function parseRepoPreview(body: unknown, repo: string, tag: string): LocalUpdatePreview {
  if (!isPlainObject(body)) throw previewFailure('releases-protocol');
  const spec = typeof body.spec === 'string' ? body.spec : '';
  if (!isStagedArchiveSpec(spec)) throw previewFailure('releases-protocol');
  if (body.name !== UPDATE_PACKAGE) throw previewFailure('wrong-package');
  const version = typeof body.version === 'string' ? body.version : '';
  if (!isSemver(version)) throw previewFailure('invalid-version');
  const tagVersion = releaseTagVersionOf(tag);
  if (tagVersion === null) throw previewFailure('tag-invalid');
  // tag 才是用户确认的那一件事：清单版本与它对不上就是 release-preview 的 version-mismatch。
  if (version !== tagVersion) throw previewFailure('version-mismatch');
  const source = body.source;
  if (!isPlainObject(source) || source.kind !== RELEASE_SOURCE_KIND
    || source.host !== RELEASE_PREVIEW_HOST || source.repo !== repo || source.tag !== tag) {
    throw previewFailure('releases-protocol');
  }
  const path = typeof source.path === 'string' && SAFE_REMOTE_PATH_RE.test(source.path)
    ? source.path : '';
  let archive: RemotePreviewArchive | undefined;
  if (isPlainObject(body.archive)) {
    const filename = releaseText(body.archive.filename, RELEASE_NAME_MAX);
    const bytes = releaseCountOr(body.archive.bytes);
    const sha256 = typeof body.archive.sha256 === 'string' && SHA256_HEX_RE.test(body.archive.sha256)
      ? body.archive.sha256 : '';
    if (filename !== null && RELEASE_ASSET_NAME_RE.test(filename) && bytes !== null && sha256 !== '') {
      archive = { filename, bytes, sha256 };
    }
  }
  let digest: RepoPreviewDigest | undefined;
  if (isPlainObject(body.digest) && typeof body.digest.computed === 'string'
    && SHA256_HEX_RE.test(body.digest.computed)
    && RELEASE_DIGEST_BASIS_SET[String(body.digest.basis)] === true) {
    digest = {
      computed: body.digest.computed,
      api: releaseDigestOr(body.digest.api),
      sums: releaseDigestOr(body.digest.sums),
      basis: String(body.digest.basis),
    };
  }
  const repoSource: RepoPreviewSource = { host: RELEASE_PREVIEW_HOST, repo, tag, path };
  return {
    spec,
    name: UPDATE_PACKAGE,
    version,
    origin: 'repo',
    repoSource,
    ...(archive === undefined ? {} : { archive }),
    ...(digest === undefined ? {} : { digest }),
  };
}

/**
 * 0.2.13：POST …/release-preview {repo,tag}。只有这一笔同源请求之后 Host 才会去取
 * 那一笔资产（≤2 笔有界的资产 GET）；在此之前界面里没有任何下载。
 * @param fetchImpl - 测试注入；生产为同源 fetch。
 */
async function fetchReleasePreview(
  repo: unknown,
  tag: unknown,
  fetchImpl?: PreviewFetchLike,
): Promise<LocalUpdatePreview> {
  const slug = normalizeRepoSlug(repo);
  if (slug === null) throw previewFailure('repo-invalid');
  if (typeof tag !== 'string' || !RELEASE_TAG_RE.test(tag)
    || releaseTagVersionOf(tag) === null) {
    throw previewFailure('tag-invalid');
  }
  const request = fetchImpl || defaultPreviewFetch;
  let response: { ok: boolean; status: number; text(): Promise<string> };
  try {
    response = await request(REMOTE_RELEASE_PREVIEW_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        [REMOTE_RELEASES_REPO_FIELD]: slug,
        [REMOTE_RELEASE_PREVIEW_TAG_FIELD]: tag,
      }),
    });
  } catch (_error) {
    throw previewFailure('releases-network');
  }
  let text: string;
  try {
    text = await response.text();
  } catch (_error) {
    throw previewFailure('releases-network');
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch (_error) {
    body = null;
  }
  if (!response.ok) throw releaseFailure(body, response.status);
  return parseRepoPreview(body, slug, tag);
}

/** 0.2.13：仓库通道的受限码 → 自己的短句；表里没有的走既有预览/安装文案表兜底。 */
const RELEASES_ERROR_KEYS: Record<string, string> = {
  'releases-network': 'update.releasesFailedNetwork',
  'releases-unavailable': 'update.releasesFailedUnavailable',
  'releases-method': 'update.releasesFailedUnavailable',
  'releases-server': 'update.releasesFailedServer',
  'releases-failed': 'update.releaseFailedNoRequest',
  'releases-protocol': 'update.releasesFailedProtocol',
  'releases-malformed': 'update.releaseMalformed',
  'unauthorized': 'update.releasesFailedAuth',
  'repo-invalid': 'update.releasesFailedRepoInvalid',
  'repo-not-allowed': 'update.releasesFailedRepoNotAllowed',
  'page-invalid': 'update.releasesFailedPageInvalid',
  'tag-invalid': 'update.releasesFailedTagInvalid',
  'releases-too-large': 'update.releasesFailedTooLarge',
  'sums-too-large': 'update.releaseSumsTooLarge',
  'too-large': 'update.releaseBodyTooLarge',
  'remote-disabled': 'update.releaseRemoteDisabled',
  'rate-limited': 'update.releaseRateLimited',
  'busy': 'update.releaseBusy',
  'release-not-found': 'update.releaseNotFound',
  'release-tag-mismatch': 'update.releaseVersionMismatch',
  'version-mismatch': 'update.releaseVersionMismatch',
  'asset-url-mismatch': 'update.releaseAssetUrlMismatch',
  'sums-entry-missing': 'update.releaseSumsEntryMissing',
  'sums-malformed': 'update.releaseSumsMalformed',
  'staging-unavailable': 'update.previewStagingUnavailable',
  'proxy-unsupported': 'update.previewProxyUnsupported',
  'remote-unreachable': 'update.releaseUnreachable',
  'upstream-error': 'update.releaseUpstreamError',
  'upstream-redirect': 'update.releaseUpstreamRedirect',
  'unsupported-media-type': 'update.previewUnsupported',
  'invalid-request': 'update.previewInvalidRequest',
  'invalid-archive': 'update.releaseInvalidArchive',
  'wrong-package': 'update.previewWrongPackage',
  'invalid-version': 'update.previewInvalidVersion',
  'not-bundle': 'update.previewNotBundle',
  'not-newer': 'update.previewNotNewer',
  'digest-mismatch': 'update.releaseDigestMismatch',
  'address-blocked': 'update.previewAddressBlocked',
  'no-tgz-asset': 'update.reasonNoTgzAsset',
  'sums-missing': 'update.reasonSumsMissing',
  'digest-unavailable': 'update.reasonDigestUnavailable',
  'digest-missing': 'update.reasonDigestMissing',
  'tag-name-not-semver': 'update.reasonTagNameNotSemver',
  'version-not-newer': 'update.reasonVersionNotNewer',
  'asset-name-mismatch': 'update.reasonAssetNameMismatch',
  'asset-state-not-uploaded': 'update.reasonAssetState',
  // 同一个 code 在预览那侧是一次 400 拒绝，不是「仅供参考」的标签：两句分开（copy sheet §E.1）。
  'tag-name-not-semver': 'update.releaseTagNameNotComparable',
};

/** 0.2.13：一行 Release 的 reason 短码 → 短句 key（hard 与 soft 共用一张表，语气由界面决定）。 */
const RELEASE_REASON_KEYS: Record<string, string> = {
  'tag-name-not-semver': 'update.reasonTagNameNotSemver',
  'version-not-newer': 'update.reasonVersionNotNewer',
  'no-tgz-asset': 'update.reasonNoTgzAsset',
  'asset-name-mismatch': 'update.reasonAssetNameMismatch',
  'asset-state-not-uploaded': 'update.reasonAssetState',
  'sums-missing': 'update.reasonSumsMissing',
  'digest-unavailable': 'update.reasonDigestUnavailable',
  'prerelease': 'update.reasonPrerelease',
  'draft': 'update.reasonDraft',
  'digest-missing': 'update.reasonDigestMissing',
};

/** 0.2.13：一笔仓库通道失败的短句。速率那条只渲染整数秒，永不渲染 Host 的 message。 */
function releaseFailureText(error: LocalUpdateError | null, t: Translate): string {
  if (error === null) return t('update.releasesFailedServer');
  if (error.code === 'rate-limited') {
    // 倒计时可能整个拿不到（retryAfterSeconds 与 resetAt 都可能是 null）：
    // 这时换成「请稍后再试」，绝不渲染空的或 0 的倒计时。
    if (error.retryAfter === null || error.retryAfter === undefined) {
      return t('update.releaseRateUnknown');
    }
    const reset = typeof error.resetAt === 'string' && error.resetAt !== ''
      ? t('update.releaseRateWithReset', { resetAt: error.resetAt }) : '';
    return t('update.releaseRateLimited', { seconds: error.retryAfter, reset });
  }
  const key = RELEASES_ERROR_KEYS[error.code];
  if (key !== undefined) return t(key);
  return updateErrorText(error, t);
}

/** 0.2.13：一行的原因短句（最多 RELEASE_REASONS_MAX 条；未知码只回显受限 code）。 */
function releaseReasonText(reasons: string[], t: Translate): string {
  const parts: string[] = [];
  for (let index = 0; index < reasons.length && parts.length < RELEASE_REASONS_MAX; index += 1) {
    const code = safePreviewCode(reasons[index]);
    if (code === 'unknown') continue;
    const key = RELEASE_REASON_KEYS[code];
    parts.push(key === undefined ? t('update.reasonOther', { code }) : t(key));
  }
  return parts.join(' · ');
}

/** 0.2.13：一行的软标签（预览版/草稿）——只作标记，绝不冒充安装判定。 */
function releaseSoftLabels(row: RepoReleaseRow, t: Translate): string[] {
  const labels: string[] = [];
  if (row.prerelease === true) labels.push(t('update.reasonPrerelease'));
  if (row.draft === true) labels.push(t('update.reasonDraft'));
  return labels;
}

/** 0.2.13：把一份列表回执变成某条仓库来源的读取结果（页码累加、只显示已读到的那些页）。 */
function repoListingFromInfo(info: RemoteReleasesInfo): RepoListing {
  return {
    repo: info.repo,
    status: 'done',
    rows: info.rows.slice(),
    loadedPages: [info.page],
    next: info.next,
    maxPages: info.maxPages,
    perPage: info.perPage,
    truncated: info.truncated,
    pagination: info.pagination,
    reason: info.reason,
    rate: info.rate,
    error: null,
    dropped: info.dropped,
    currentVersion: info.currentVersion,
  };
}

/**
 * 0.2.13：把下一页并进同一条仓库来源的读取结果。
 * 只按 tag 去重（同一 tag 不重复出现两行），保留既有顺序，绝不整表清空。
 */
function mergeRepoListing(current: RepoListing, info: RemoteReleasesInfo): RepoListing {
  const rows: RepoReleaseRow[] = current.rows.slice();
  const known: Record<string, boolean> = {};
  for (let index = 0; index < rows.length; index += 1) known[rows[index].tag] = true;
  let dropped = current.dropped + info.dropped;
  for (let index = 0; index < info.rows.length; index += 1) {
    const row = info.rows[index];
    if (known[row.tag] === true || rows.length >= RELEASE_ROWS_PER_SOURCE_MAX) {
      dropped += 1;
      continue;
    }
    known[row.tag] = true;
    rows.push(row);
  }
  const loadedPages = current.loadedPages.indexOf(info.page) === -1
    ? current.loadedPages.concat([info.page]).sort((a, b) => a - b)
    : current.loadedPages.slice();
  return {
    ...current,
    status: 'done',
    rows,
    loadedPages,
    next: info.next,
    maxPages: Math.max(current.maxPages, info.maxPages),
    perPage: info.perPage,
    truncated: current.truncated === true || info.truncated === true,
    pagination: info.pagination,
    reason: info.reason,
    rate: info.rate,
    error: null,
    dropped,
    currentVersion: info.currentVersion,
  };
}

/** 0.2.13：在本轮检查结果里按 canonical slug 找那条仓库来源的读取结果。 */
function findRepoListing(run: SourceCheckRun | null, repo: string): RepoListing | null {
  if (run === null || run.listings === undefined) return null;
  for (let index = 0; index < run.listings.length; index += 1) {
    if (run.listings[index].repo === repo) return run.listings[index];
  }
  return null;
}

/** 0.2.13：就地替换那一条仓库来源的读取结果（别的来源一行都不动，也不重排）。 */
function replaceRepoListing(run: SourceCheckRun | null, listing: RepoListing): RepoListing[] {
  const listings = run === null || run.listings === undefined ? [] : run.listings;
  const next: RepoListing[] = [];
  let replaced = false;
  for (let index = 0; index < listings.length; index += 1) {
    if (listings[index].repo === listing.repo) {
      next.push(listing);
      replaced = true;
      continue;
    }
    next.push(listings[index]);
  }
  if (replaced !== true) next.push(listing);
  return next;
}

/** 0.2.13：一行 Release 相对「正在运行的版本」的位置；与本机列表同一套 SemVer 判定。 */
function releaseRowState(row: RepoReleaseRow, currentVersion: unknown): DisplayVersionState {
  if (row.version === null) return 'unknown';
  if (typeof currentVersion !== 'string' || !STRICT_SEMVER_RE.test(currentVersion)) return 'unknown';
  return classifyLocalVersion(row.version, currentVersion);
}

/** 0.2.13：选择层的初始值；idle = 一次都没列过（不是错误，也不发任何请求）。 */
function emptyBrowseState(): SourceBrowseState {
  return {
    status: 'idle', root: '', rows: [], truncated: false, dropped: 0, reason: null, error: null,
  };
}

/**
 * 0.2.13：这一条仓库来源读到头了没有 —— 三种情形分开说，绝不把「被上限截住」讲成「已全部列出」：
 *   · 已到 Host 声明的最后一页 → 说清是第几页 / 上限几页，更早的没被读取；
 *   · 被截但没有可验证的下一页 → 说不完整；
 *   · 既没截也没有下一页 → 才可以讲「已全部列出」。
 */
function releaseEndState(listing: RepoListing): string {
  const last = listing.loadedPages.length > 0
    ? Math.max.apply(null, listing.loadedPages) : 0;
  if (listing.truncated === true && last >= listing.maxPages) return 'ceiling';
  if (listing.truncated === true || listing.pagination === 'link-invalid') return 'incomplete';
  return 'complete';
}

function releaseEndText(listing: RepoListing, t: Translate): string {
  const last = listing.loadedPages.length > 0
    ? Math.max.apply(null, listing.loadedPages) : 0;
  const state = releaseEndState(listing);
  if (state === 'ceiling') {
    return t('update.releaseCeiling', { page: String(last), max: String(listing.maxPages) });
  }
  if (state === 'incomplete') return t('update.releaseNoNext');
  return t('update.releaseComplete');
}

/** 0.2.13：一条仓库来源是否还值得再点「加载更多」：Host 给了可验证的下一页才算。永不自动。 */
function repoListingCanLoadMore(listing: RepoListing | null): boolean {
  if (listing === null) return false;
  return listing.next !== null && listing.next >= 1 && listing.next <= listing.maxPages;
}

/** 0.2.13：合格 release 行的安装目标（repo + tag 一对，绝没有别的形态）。 */
function releaseInstallTarget(row: RepoReleaseRow | null): { repo: string; tag: string } | null {
  if (!releaseRowInstallable(row) || row === null) return null;
  const repo = normalizeRepoSlug(row.sourceValue);
  if (repo === null) return null;
  return { repo, tag: row.tag };
}

/** 按 path 找到列表里已经校验过的那一行（只有这一份数据可以驱动预览/回滚）。 */
function findLocalVersionEntry(info: LocalVersionsInfo | null, path: string): LocalVersionEntry | null {
  if (!info) return null;
  for (const entry of info.versions) {
    if (entry.path === path) return entry;
  }
  return null;
}

function makeRequestId(): string {
  const maybeCrypto = typeof crypto !== 'undefined' ? crypto : null;
  if (maybeCrypto && typeof maybeCrypto.randomUUID === 'function') {
    try {
      return maybeCrypto.randomUUID();
    } catch (_error) {
      /* fall through */
    }
  }
  return 'dshmu-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/** 官方 Remote 直接带回的、可安全展示的安装拒绝码；其余 ok:false 视为结果未知。 */
const OFFICIAL_INSTALL_ERRORS: Record<string, boolean> = {
  'already-installed': true,
  'invalid-spec': true,
  'not-bundle': true,
  'unexpected-package': true,
  'incompatible-version': true,
  'operation-error': true,
  'ambiguous-install': true,
  'unsupported-platform': true,
  'not-removable': true,
  'stop-profile': true,
  'bundle-in-use': true,
  'stale-approval': true,
  'management-required': true,
  'unknown-plugin': true,
};

/** 可选服务：没有插件管理时统计页照常渲染，只是不能确认安装。 */
function createLocalUpdateFace(
  ctx: ClientContextLike | undefined,
  fetchImpl?: PreviewFetchLike,
  metadataFetchImpl?: ReadFetchLike,
  versionsFetchImpl?: ReadFetchLike,
  /** 0.2.13：两条 releases 通道各自的 fetch 替身（测试注入；生产同源 fetch）。 */
  releasesFetchImpl?: PreviewFetchLike,
  releasePreviewFetchImpl?: PreviewFetchLike,
  /**
   * 0.2.21（transport lane）：服务端来源清单两条路由的 fetch 替身（测试注入；生产同源
   * fetch，无任何本地 fallback）。只 append 在参数表末尾：以上全部旧位置参数与其语义零改动。
   */
  sourcesFetchImpl?: SourcesFetchLike,
): LocalUpdateFace {
  const listeners = new Set<() => void>();
  let remote: RemoteLike | null = null;
  const setRemote = (next: RemoteLike | null): void => {
    if (remote === next) return;
    remote = next;
    face.remote = next;
    for (const listener of Array.from(listeners)) listener();
  };
  const face: LocalUpdateFace = {
    remote: null,
    available(): boolean {
      return Boolean(remote && remote.pluginManager
        && typeof remote.pluginManager.installBundle === 'function');
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    preview(path: string): Promise<LocalUpdatePreview> {
      return previewLocalUpdate(path, fetchImpl);
    },
    previewRemote(url: string): Promise<LocalUpdatePreview> {
      return previewRemoteUpdate(url, fetchImpl);
    },
    metadata(): Promise<UpdateMetadata> {
      return fetchUpdateMetadata(metadataFetchImpl);
    },
    versions(dir: string): Promise<LocalVersionsInfo> {
      return fetchLocalVersions(dir, versionsFetchImpl);
    },
    // 0.2.13：GitHub Releases 的两条窄通道（同源 POST；浏览器永不直连 api.github.com）。
    releases(repo: string, page?: number): Promise<RemoteReleasesInfo> {
      return fetchRemoteReleases(repo, page, releasesFetchImpl);
    },
    releasePreview(repo: string, tag: string): Promise<LocalUpdatePreview> {
      return fetchReleasePreview(repo, tag, releasePreviewFetchImpl);
    },
    // 0.2.21（transport lane）：服务端来源清单的读/写（同源一条端点；测试注入 fetch，
    // 生产走同源 fetch，无任何本地 fallback）。
    listSources(): Promise<UpdateSourcesList> {
      return fetchSourcesList(sourcesFetchImpl);
    },
    saveSources(input: UpdateSourcesSaveInput): Promise<UpdateSourcesList> {
      return saveSourcesList(input, sourcesFetchImpl);
    },
    canOpenPlugins(): boolean {
      const navigation = ctx && typeof ctx.get === 'function' ? ctx.get('pluginNavigation') : null;
      return Boolean(navigation && typeof navigation === 'object'
        && typeof (navigation as { openBundle?: unknown }).openBundle === 'function');
    },
    openPlugins(): void {
      const navigation = ctx && typeof ctx.get === 'function' ? ctx.get('pluginNavigation') : null;
      if (navigation && typeof navigation === 'object'
        && typeof (navigation as { openBundle?: unknown }).openBundle === 'function') {
        (navigation as { openBundle(name: string): void }).openBundle(UPDATE_PACKAGE);
      }
    },
  };
  const initial = ctx && typeof ctx.get === 'function' ? ctx.get('remote') : null;
  if (initial) setRemote(initial as RemoteLike);
  if (ctx && typeof ctx.inject === 'function') {
    ctx.inject(['remote', 'remote.pluginManager'], (scope) => {
      const scoped = scope && typeof scope.get === 'function' ? scope.get('remote') : null;
      if (scoped) setRemote(scoped as RemoteLike);
      return () => { setRemote(null); };
    });
  }
  return face;
}

interface LocalUpdateController {
  getState(): LocalUpdateState;
  subscribe(listener: () => void): () => void;
  dispose(): void;
  open(): void;
  close(): void;
  setPath(value: string): void;
  preview(): Promise<void>;
  confirm(): Promise<void>;
  cancel(): Promise<void>;
  retry(): void;
  edit(): void;
  reset(): void;
  available(): boolean;
  canOpenPlugins(): boolean;
  openPlugins(): void;
  /**
   * 0.2.11：取一次**不扫描的**运行版本元数据（GET local-update/metadata）。
   * 单条在途、不排定时器、绝不轮询；只在第一次打开弹窗与安装成功后各取一次。
   * @param force - 安装成功后的重取；缺省时「取过一次就不再取」。
   */
  loadMetadata(force?: boolean): Promise<void>;
  /** 当前 Host 是否提供元数据路由（旧 Host 上安静降级为 unknown）。 */
  canLoadMetadata(): boolean;
  /**
   * 0.2.11：目录行（origin 'dir'）的安装入口 —— 走 0.2.2 起完全不变的链：
   * setPath(该行 path) → POST preview → phase 'confirm'（显式确认）。
   * 本方法自身绝不安装；older/current/unknown 行调用它直接被拒绝。
   */
  installVersion(entry: MergedVersionEntry): Promise<void>;
  /** 0.2.7： older 行只打开官方回滚说明；不发预览、不发 RPC、不降级。 */
  showRollback(entry: MergedVersionEntry): void;
  /** 0.2.7：关掉官方回滚说明。 */
  dismissRollback(): void;
  /* ---- 0.2.10/0.2.11：来源管理 + 串行检查 + 分层子弹窗（全部零自动网络、零安装） ---- */
  /**
   * 0.2.10：打开来源管理子弹窗。
   * 0.2.21：打开即同源重读一次宿主来源文件（loadSources，GET 合流；缺文件顺带一次性
   * 迁移）；只读 metadata 照旧（本地浏览用）；本方法自身不扫描、不排定时器。
   */
  openSources(): void;
  /**
   * 0.2.21：同源 GET 重读宿主来源文件。同一实例在途合并为同一次；打开来源管理与
   * 每次启动 check 都经它；读失败如实进 sources.error 并把 ready 退回未就绪，
   * 绝不拿 stale 清单继续检查；缺文件顺带走一次性迁移通道。
   */
  loadSources(): Promise<void>;
  /** 0.2.10：关闭来源管理子弹窗（主弹窗保持打开、焦点归还给它）。 */
  closeSources(): void;
  /**
   * 0.2.21（异步）：添加一条地址。校验 -> 去重 -> 上限 -> 乐观 PUT baseRevision；
   * 成功才采纳宿主回执并清草稿；失败保留 items/draft 与错误码（invalid/duplicate/
   * limit/busy/not-loaded/source-write-conflict/…）。**永不**自动添加任何默认目录。
   */
  addSource(value: string): Promise<string | null>;
  /**
   * 0.2.21（异步）：按下标删除一条地址并乐观 PUT；成功后该来源的旧行随采纳清单剔除。
   * 409 只重读一次（绝不按旧 index 套到新列表另一行），返回 source-write-conflict，
   * 用户可对新清单重试。
   */
  removeSource(index: number): Promise<string | null>;
  /** 0.2.21（异步）：把第 index 行就地改成另一条地址并乐观 PUT；旧值的检查行随之剔除。 */
  updateSource(index: number, value: string): Promise<string | null>;
  /** 0.2.11：进入/退出某一行的就地编辑（纯 UI 状态，零网络、零写盘）。 */
  startEditSource(index: number): void;
  /** 0.2.11：取消某一行的就地编辑，原值不变。 */
  cancelEditSource(): void;
  /**
   * 0.2.11：手动「检查」。**只**逐条访问已保存的来源（无任何默认目录、无任何隐式路径），
   * 严格串行、一次一笔，成功项经校验后成为显示列表的行，失败逐条报告；
   * 绝不安装、绝不并发、绝不自动重试。
   */
  runCheck(): Promise<void>;
  /** 此刻能不能跑一次检查：至少有一条已保存来源，且没有在安装/取消/别的检查在途。 */
  canRunCheck(): boolean;
  /**
   * 0.2.10：archive/remote 行的安装入口 —— 不再重复请求：这一行的 spec 本来就是同一次
   * 检查里 Host 权威回执并经 isStagedArchiveSpec 校验；这里只打开确认子弹窗，等用户显式确认。
   * 0.2.11 额外要求：产生这一行的那条来源仍然在已保存列表里。
   */
  installMerged(entry: MergedVersionEntry): boolean;
  /** 0.2.10：older 行（含检查行）打开官方回滚说明子弹窗；不预览、不 RPC、不降级。 */
  showRollbackEntry(entry: { version: string; path: string }): void;
  /** 0.2.10：关掉此刻最上层的子弹窗（确认/回滚/来源管理）。 */
  closeSubDialog(): void;
  /** 0.2.10：当前叠在哪一层子弹窗上；null = 只有主弹窗。 */
  subDialogKind(): SubDialogKind | null;
  /* ---------------- 0.2.13：本地浏览选择层 + GitHub 仓库来源（零默认、零自动） ---------------- */
  /** 0.2.13：写输入框草稿。纯内存、零网络、零写盘；绝不因为打字而提交任何东西。 */
  setDraft(value: string): void;
  /**
   * 0.2.13：打开「本地浏览」这一层（叠在来源管理之上）。
   * 本身零请求：可选目录只来自已经取到的 metadata.allowedRoots；不扫描、不列目录。
   */
  openBrowse(): void;
  /**
   * 0.2.13：关掉这一层回到来源管理：草稿一字不改、任何在途读取作废、
   * 焦点由模态壳归还给打开它的「本地浏览」按钮。
   */
  closeBrowse(): void;
  /**
   * 0.2.13：显式列出**一个允许目录**（必须是 metadata.allowedRoots 里的那一条），
   * 走既有的 GET local-update/versions?dir=…。一次一笔、迟到丢弃、不重试、不排定时器。
   * 返回 null = 已接受并发出请求；否则是受限错误码（invalid/busy/not-allowed）。
   */
  listBrowseRoot(dir: string): string | null;
  /**
   * 0.2.13：把选中的那一条已校验归档**回填**进输入框并收起这一层。
   * 它绝不 addSource、绝不预览、绝不安装 —— 用户仍然必须自己点「添加」。
   */
  useBrowseArchive(path: string): boolean;
  /** 0.2.13：仓库 tag 的安装入口：POST …/release-preview {repo,tag} → 校验回执 → 既有显式确认层。本方法自身绝不安装。 */
  installRelease(row: RepoReleaseRow): Promise<boolean>;
  /** 0.2.13：显式「加载更多」：只读那一页，一次一笔；next 为 null 时直接拒绝，绝不自动翻页。 */
  loadMoreReleases(repo: string): Promise<boolean>;
  /** 0.2.13：此刻能不能对这条仓库来源点「加载更多」（next 有值、没有别的在途、不在安装流程里）。 */
  canLoadMore(repo: string): boolean;
  /* ---------------- 0.2.17：后台检查 + INTEGRATION 快照（stable frozen + subscribe 取消） ---------------- */
  /**
   * 独立发起一次检查：与弹窗开关解耦，可被插件任意入口在后台调用；
   * 与 UI 手动「检查」（runCheck）合并为同一次执行 —— 同一实例在途时共享同一个
   * Promise，关/重开绝不重复启动在途的那一轮。零来源时不发任何请求；
   * 无定时、不轮询、绝不安装；返回值在完成（或空转）后 resolve，永不 reject。
   */
  check(): Promise<void>;
  /**
   * INTEGRATION：本实例当前快照。stable frozen —— 值不变时返回同一个冻结对象，
   * 可直接喂给外层入口的 useSyncExternalStore 式订阅；subscribe() 返回取消函数。
   */
  getSnapshot(): UpdateSnapshot;
  /** 0.2.17：预置来源的规范化只读视图（构造后固定；未配置时为空数组）。 */
  configuredSources(): readonly string[];
}

/** 0.2.11：元数据通道的初始值；idle = 一次都没取过（不是错误）。 */
function emptyMetadataChannel(): UpdateMetadataChannel {
  return { status: 'idle', info: null, error: null, attempted: false };
}

/** 0.2.11：串行检查通道的初始值；从没跑过就是 idle，界面上也不占位。 */
function emptySourceRun(): SourceCheckRun {
  return {
    status: 'idle', candidates: 0, checked: 0, succeeded: 0,
    results: [], failures: [], failuresHidden: 0, dropped: 0, duplicates: 0,
    truncated: false, listingTruncated: false, listings: [],
    candidateValues: [], reference: '', attempted: false, at: null,
  };
}

/** 0.2.21：来源清单初始值：唯一事实未定（ready=false）；通道可用性由控制器按 face 覆盖。 */
function emptyUpdateSources(): UpdateSourcesState {
  return {
    items: [], dropped: 0, truncated: false, error: null, available: false,
    revision: '', exists: null, ready: false, loading: false, pending: false, saveError: null,
  };
}

function emptyLocalUpdateState(): LocalUpdateState {
  return {
    open: false, path: '', phase: 'editing', preview: null, requestId: null,
    stage: null, result: null, error: null, logPath: null, note: null,
    // 0.2.11：不扫描的运行版本元数据；取不到就是 idle，列表行一律 unknown。
    metadata: emptyMetadataChannel(),
    // 0.2.11：弹窗里没有临时输入行，也没有「默认本机列表」通道：
    // 版本行只可能来自一次显式「检查」。选中行/回滚说明照旧，默认「没选、没说」。
    selectedPath: null, rollback: null,
    // 0.2.10：来源清单（持久化）、检查通道与子弹窗层，默认全空、全关。
    // 0.2.11：多一个「正在就地编辑的行下标」，默认没有。
    sources: emptyUpdateSources(), sourceManagerOpen: false, editingSource: null,
    run: emptySourceRun(), subdialog: null,
    // 0.2.13：新增输入框的草稿与「本地浏览」层，默认空、关、一次都没列过。
    draft: '', browse: emptyBrowseState(),
  };
}

/* ------------------------------------------------------------------ *
 * 0.2.17：预置来源摄取 + INTEGRATION 快照判定（纯函数；零网络、零定时器）
 * ------------------------------------------------------------------ */

/**
 * 0.2.17：预置来源（options.configuredSources）只进内存。与用户来源同一把尺：
 * normalizeSourceLink 规范 → 先到先得去重 → SOURCE_MAX_ITEMS 上限，顺序 = 配置原序。
 * 一个字都不写进前端存储，也绝不因此添加任何默认目录或隐式路径。
 */
function ingestConfiguredSources(value: unknown): string[] {
  const items: string[] = [];
  if (!Array.isArray(value)) return items;
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < value.length && items.length < SOURCE_MAX_ITEMS; index += 1) {
    const normalized = normalizeSourceLink(value[index]);
    if (normalized === null || seen[normalized] === true) continue;
    seen[normalized] = true;
    items.push(normalized);
  }
  return items;
}

/**
 * 0.2.17 修订③：本轮检查**覆盖过**的候选集合是否仍等于当前活跃候选集合
 * （两边都已是规范+去重后的值，比长度 + 逐一在场即可）。
 * 新增/编辑有效来源会让当前集合长出本轮没查过的值 —— 旧的全量「没有新版」
 * 从此不再被当前候选覆盖，不得继续报 false；删除只会缩小集合（删掉的那条
 * 本来就不再是候选），覆盖关系保持，false 可以继续成立。
 */
function sameCandidateSet(checked: string[], current: string[]): boolean {
  if (checked.length !== current.length) return false;
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < checked.length; index += 1) seen[checked[index]] = true;
  for (let index = 0; index < current.length; index += 1) {
    if (seen[current[index]] !== true) return false;
  }
  return true;
}

/**
 * 0.2.17 修订①：一行 GitHub 列表是否够格当「可预览的新版候选」。
 * 证据逐字来自 Host 权威回执（模板不为红点下载任何 GitHub 资产）：
 * 在 releaseRowInstallable（Host installable+newer、tag 可解析、严格 SemVer、
 * 无 hard 拦截码）之上再叠两道：tag⇔version 逐字一致、按最终参照严格更高。
 * 通过 = 可以报 hasUpdate:true/latestVersion —— 只表示存在可预览候选，
 * 绝不承诺预览或安装会通过（那两步仍各走各的显式通道与全部既有闸）；
 * 被拦 / 不一致 / 部分无正证时返回 false，快照按 partial 规则停在 null。
 */
function repoPreviewableNewer(row: RepoReleaseRow, reference: string): boolean {
  if (releaseRowInstallable(row) !== true) return false;
  if (releaseTagVersionOf(row.tag) !== row.version) return false;
  return compareSemverText(row.version, reference) > 0;
}

/**
 * 0.2.17：由串行检查通道 + 在途标志推出 INTEGRATION 快照。纯函数：
 * 输入的 run 是控制器状态里那份不可变的检查通道，输出是冻结前的普通对象。
 * 部分结果规则（完整版见 UpdateSnapshot 注释）：
 * - true 优先：哪怕截断/有失败，只要存在严格更高的可预览权威行就报 true；
 * - 没有 true 时，任何「没读到全部来源」的迹象（截断、失败、丢弃回执、
 *   GitHub 列出被拦的新版、候选集合已变更）都让结果停在 null，绝不落成 false。
 * - 修订②③：已完成的结果跨开关弹窗保留（close 不作废也不清 run）；正证的
 *   保留条件 = 所属来源仍在当前活跃候选里（release 行按 listing.repo 同查）
 *   且版本判定按本轮参照现行；候选集合相对本轮发生增/改时 false 退回 null。
 */
function deriveUpdateVerdict(run: SourceCheckRun, checking: boolean, currentCandidates?: string[]): UpdateSnapshot {
  if (checking) return { checking: true, hasUpdate: null, latestVersion: null, partial: 'checking' };
  if (run.status !== 'done' || run.attempted !== true) {
    return { checking: false, hasUpdate: null, latestVersion: null, partial: 'never-checked' };
  }
  const reasons: UpdatePartialReason[] = [];
  const active: Record<string, boolean> = {};
  const coverage = Array.isArray(currentCandidates) ? currentCandidates : run.candidateValues;
  for (let index = 0; index < coverage.length; index += 1) active[coverage[index]] = true;
  // 0.2.17：检查完成之后，它的候选来源被逐一删光（dropSourceFromRun 会把
  // candidates 清零）—— 这一轮的证据基础已经不存在，结果退回「不知道」。
  if (run.candidates === 0) reasons.push('stale-run');
  // 0.2.17 修订③：当前候选集合相对本轮发生了新增/编辑（本轮没查过全部现值）
  // ⇒ 旧的全量「没有新版」不再被覆盖，false 必须退回 null + sources-changed。
  if (sameCandidateSet(run.candidateValues, coverage) !== true) reasons.push('sources-changed');
  if (run.reference === '') reasons.push('no-reference');
  if (run.truncated === true) reasons.push('candidates-truncated');
  if (run.listingTruncated === true) reasons.push('listing-truncated');
  if (run.failures.length > 0 || run.failuresHidden > 0) reasons.push('source-failures');
  let latest: string | null = null;
  for (let index = 0; index < run.results.length; index += 1) {
    const entry = run.results[index];
    if (entry.status !== 'newer') continue;
    // 修订③：正证只随它的所属来源有效而保留（编辑/删除已经过 dropSourceFromRun，
    // 这里再按当前活跃集合核一遍，双保险）。
    if (active[entry.sourceValue] !== true) continue;
    // 双保险：入列时已判过 newer，这里仍按最终参照重算一次「严格更高」。
    if (!(compareSemverText(entry.version, run.reference) > 0)) continue;
    if (latest === null || compareSemverText(entry.version, latest) > 0) latest = entry.version;
  }
  // 0.2.17 修订①：权威 GitHub 列表行里「可预览的新版候选」同样报 true ——
  // 否则只配置了 GitHub 仓库的插件永远等不到红点。资格 = releaseRowInstallable
  // （Host installable+newer、tag 可解析、严格 SemVer、无 hard 拦截码）
  // + tag⇔version 逐字一致 + 按最终参照严格更高。这只表示候选存在：
  // 绝不为红点下载资产，也绝不承诺预览/安装会通过（那两步仍各走各的显式通道）。
  for (let index = 0; index < run.listings.length; index += 1) {
    if (active[run.listings[index].repo] !== true) continue;
    const rows = run.listings[index].rows;
    for (let i = 0; i < rows.length; i += 1) {
      if (repoPreviewableNewer(rows[i], run.reference) !== true) continue;
      if (latest === null || compareSemverText(rows[i].version, latest) > 0) latest = rows[i].version;
    }
  }
  if (latest === null && run.dropped > 0) reasons.push('receipt-dropped');
  if (latest === null) {
    for (let index = 0; index < run.listings.length; index += 1) {
      const rows = run.listings[index].rows;
      for (let i = 0; i < rows.length; i += 1) {
        // Host 权威说这一条 tag 严格高于运行版本，但列表行没有 spec、不可预览：
        // 既不能报 true（不可预览）也不能报 false（新版确实存在）→ null 并解释。
        if (rows[i].newer === true) {
          reasons.push('repo-blocked-newer');
          break;
        }
      }
      if (reasons.length > 0 && reasons[reasons.length - 1] === 'repo-blocked-newer') break;
    }
  }
  const hasUpdate = latest !== null ? true : (reasons.length > 0 ? null : false);
  return {
    checking: false,
    hasUpdate,
    latestVersion: latest,
    partial: reasons.length > 0 ? reasons[0] : null,
  };
}

/**
 * 本地更新状态机。预览与安装互斥；安装结果只来自官方 Remote 的
 * ChangeResult 或 waitForInstall；丢失结果时进入 unknown，不谎报成功/失败。
 * 0.2.11：只有三条通道 —— 不扫描的 metadata、显式来源的串行 run、预览/安装本身。
 * 0.2.6 的 latest 通道与「打开弹窗/刷新统计自动读列表」都不复存在。
 * 0.2.21：第四条通道 —— 宿主来源文件（同源 GET 读 / 乐观 PUT 写）。清单唯一事实 =
 * state.sources.items；缺文件走一次性迁移通道，绝不写浏览器存储；不排定时器、不轮询。
 * @param face - 预览 + 只读 metadata + 只读 versions(dir) + 可选 pluginManager Remote
 *   + 可选来源文件通道（listSources/saveSources，transport lane 接线）。
 * @param options - 测试可注入 requestId / now / 存储替身。
 * @returns 可订阅的控制器。
 */
function createLocalUpdateController(
  face: LocalUpdateFace,
  options?: {
    requestId?: () => string;
    now?: () => number;
    cooldownMs?: number;
    versionsCooldownMs?: number;
    /**
     * 0.2.10：注入浏览器存储替身；显式 null = 本机存储不可用。缺省读 localStorage。
     * 0.2.21：它只作**只读**迁移素材的来源（v0220 namespaced 键原文）；生产绝不写浏览器。
     */
    storage?: StorageLike | null;
    /** 0.2.17：open() 在「关→开」瞬间是否自动检查一次；字段省略 = false（INTEGRATION）。 */
    checkOnOpen?: boolean;
    /**
     * 0.2.17：预置来源（只读）。0.2.21：不再与用户来源叠加候选 —— 只在宿主文件缺席的
     * 首次迁移里按原序**补足**清单（先到先得去重 + 上限）；绝不写前端存储、
     * 绝不自动添加任何默认路径。
     */
    configuredSources?: readonly string[];
    /**
     * 0.2.17：只读的运行版本参照（manifest/宿主配置）。
     * 只用于新旧判定；Host 回执仍逐条过 name/spec/version/path 校验。
     */
    currentVersion?: string;
  },
): LocalUpdateController {
  const initialStorage = options && Object.prototype.hasOwnProperty.call(options, 'storage')
    ? (options.storage === undefined ? defaultStorage() : options.storage)
    : defaultStorage();
  const storage: StorageLike | null = initialStorage === null ? null : initialStorage;
  /* ---- 0.2.21：宿主来源文件通道（唯一事实清单）+ 一次性迁移素材 ---- */
  /** 0.2.21：消费方注入的只读 legacy 行（历史键原文的解码结果；绝不写回浏览器）。 */
  const legacyItems: readonly string[] = options && Array.isArray(options.legacyItems)
    ? options.legacyItems
    : [];
  /** 0.2.21：宿主来源通道是否已接线（transport lane 提供 listSources/saveSources）。 */
  const sourcesChannelAvailable = (): boolean =>
    typeof face.listSources === 'function' && typeof face.saveSources === 'function';
  /**
   * 0.2.21：迁移用的浏览器原文（v0220 namespaced 键，只读）。原文不存在/不可用/为空
   * → null（验收①「原文是否存在决定优先」：存在即唯一浏览器素材，绝不与注入行叠加）。
   */
  const readLegacyBrowserText = (): string | null => {
    if (storage === null) return null;
    try {
      const text = storage.getItem(SOURCE_STORAGE_KEY);
      return typeof text === 'string' && text !== '' ? text : null;
    } catch (_error) {
      return null;
    }
  };
  let state = emptyLocalUpdateState();
  // 0.2.21：来源清单的唯一事实 = 宿主来源文件。构造时零读取、零请求、零迁移
  //（storage 替身只作只读迁移素材的来源）；初次权威读在首次显式 GET
  //（打开来源管理 / 每次启动 check），缺文件才进入一次性迁移通道。
  state = { ...state, sources: { ...emptyUpdateSources(), available: sourcesChannelAvailable() } };
  const listeners = new Set<() => void>();
  const gate = {
    busy: false, disposed: false, cancelling: false,
    requestId: null as string | null, previewToken: 0,
    /** 0.2.11：元数据一笔在途；迟到结果按 token 丢弃，不排定时器、绝不轮询。 */
    metadataBusy: false, metadataToken: 0,
    /** 0.2.11：串行检查通道 —— 一次只允许一轮，迟到结果按 token 丢弃，不排定时器。 */
    runBusy: false, runToken: 0,
    /**
     * 0.2.13：两条新的窄通道各自一笔在途 —— 「本地浏览」列一个目录、
     * 「加载更多」读一页 Releases。都不排定时器、不轮询、不自动重试；
     * 迟到结果按各自的 token 丢弃。
     */
    browseBusy: false, browseToken: 0,
    moreBusy: false, moreToken: 0,
    /** 0.2.21：宿主来源文件的 GET/PUT 两条窄通道 —— 各一笔在途，迟到按 token 丢弃。 */
    sourcesBusy: false, sourcesToken: 0,
    sourcesSaveBusy: false, sourcesSaveToken: 0,
  };
  const makeId = options && typeof options.requestId === 'function' ? options.requestId : makeRequestId;
  const nowMs = options && typeof options.now === 'function' ? options.now : () => Date.now();
  let boundRemote: RemoteLike | null = null;
  let unbindRemote = (): void => undefined;
  /* ---- 0.2.17：预置来源（只读内存清单；0.2.21 起只在首次迁移按序补足，不再叠加候选）
     + 只读参照 + 在途合并 + stable frozen 快照 ---- */
  const configSources: readonly string[] = Object.freeze(ingestConfiguredSources(options && options.configuredSources));
  const configReference = options && typeof options.currentVersion === 'string' && isSemver(options.currentVersion)
    ? options.currentVersion
    : null;
  /** 0.2.17：同一实例在途的那一轮检查；非 null 时 check()/runCheck() 共享同一个 Promise。 */
  let runPromise: Promise<void> | null = null;
  /** 0.2.21：同一实例在途的那笔来源 GET；非 null 时打开来源管理/启动 check 共享同一次。 */
  let sourcesLoadPromise: Promise<void> | null = null;
  let snapshotCache: UpdateSnapshot = Object.freeze(deriveUpdateVerdict(state.run, false));
  const refreshSnapshot = (): void => {
    const next = deriveUpdateVerdict(
      state.run,
      gate.runBusy === true,
      state.sources.items,
    );
    if (snapshotCache.checking === next.checking
      && snapshotCache.hasUpdate === next.hasUpdate
      && snapshotCache.latestVersion === next.latestVersion
      && snapshotCache.partial === next.partial) return;
    snapshotCache = Object.freeze(next);
  };

  const publish = (): void => {
    for (const listener of Array.from(listeners)) listener();
  };
  const set = (patch: Partial<LocalUpdateState>): void => {
    if (gate.disposed) return;
    state = { ...state, ...patch };
    // 0.2.10：subdialog 是唯一的分层事实，sourceManagerOpen 只是它的别名 ——
    // 任何一次改动都由这里同步，两者永远不会互相矛盾（背景 inert 只看一个真相）。
    // 0.2.13：'browse' 是叠在来源管理**之上**的一层，所以来源管理那层仍然算「开着」
    // （它保持挂载、只是随之 inert），别名照样只由 subdialog 派生，绝不各说各话。
    if (Object.prototype.hasOwnProperty.call(patch, 'subdialog')) {
      state = { ...state, sourceManagerOpen: state.subdialog === 'sources' || state.subdialog === 'browse' };
    } else if (Object.prototype.hasOwnProperty.call(patch, 'sourceManagerOpen')) {
      const open = patch.sourceManagerOpen === true;
      state = {
        ...state,
        sourceManagerOpen: open,
        subdialog: open
          ? (state.subdialog === 'browse' ? 'browse' : 'sources')
          : (state.subdialog === 'sources' || state.subdialog === 'browse' ? null : state.subdialog),
      };
    }
    refreshSnapshot();
    publish();
  };

  const bindRemote = (): void => {
    const next = face.remote;
    if (next === boundRemote) return;
    unbindRemote();
    unbindRemote = () => undefined;
    boundRemote = next;
    if (!next || typeof next.$on !== 'function') return;
    let offState = (): void => undefined;
    let offLog = (): void => undefined;
    try {
      offState = next.$on('plugin-manager/install-state', (progress) => {
        if (gate.disposed || progress.requestId !== gate.requestId) return;
        if (state.phase !== 'installing' && state.phase !== 'cancelling') return;
        const phase = typeof progress.phase === 'string' ? progress.phase : '';
        if (phase === 'cancelling') set({ phase: 'cancelling', stage: 'cancelling' });
        else if (phase === 'applying') set({ phase: 'installing', stage: 'applying' });
        else if (phase === 'installing') set({ phase: 'installing', stage: 'installing' });
      });
      offLog = next.$on('plugin-manager/install-log', () => {
        // 进度由 install-state/最终结果表达；这里只确保订阅存在，不展示原始 pnpm 输出。
      });
    } catch (_error) {
      // 非 owner 页面可能无权订阅事件；最终结果仍由 installBundle 返回。
      offState();
      offLog();
      boundRemote = null;
      return;
    }
    unbindRemote = () => { offState(); offLog(); };
  };
  const offFace = face.subscribe(() => {
    bindRemote();
    publish();
  });
  bindRemote();

  const settle = (value: Record<string, unknown>): void => {
    const application = typeof value.application === 'string' ? value.application : 'failed';
    const version = typeof value.version === 'string' ? value.version : undefined;
    const restartReason = typeof value.restartReason === 'string' ? value.restartReason : undefined;
    const bundle = typeof value.bundle === 'string' ? value.bundle : undefined;
    const stage = typeof value.stage === 'string' ? value.stage : undefined;
    const error = isPlainObject(value.error) ? value.error : null;
    const code = error && typeof error.code === 'string' ? error.code : undefined;
    const detail = error && typeof error.diagnostic === 'string' ? error.diagnostic : undefined;
    const packageResult = isPlainObject(value.packageResult) ? value.packageResult : null;
    const logPath = packageResult && typeof packageResult.logPath === 'string' ? packageResult.logPath : null;
    gate.requestId = null;
    gate.cancelling = false;
    if (application === 'applied' || application === 'restart-required' || application === 'overridden') {
      set({
        phase: 'done', stage: null, logPath: null, note: null,
        result: { application, ...(version === undefined ? {} : { version }), ...(restartReason === undefined ? {} : { restartReason }), ...(bundle === undefined ? {} : { bundle }), ...(stage === undefined ? {} : { stage }) },
        error: null,
        selectedPath: null,
        rollback: null,
        // 0.2.10/0.2.11：装完这一轮的临时检查结果全部作废（运行版本已经变了），
        // 子弹窗层一并收掉；来源清单是用户资产，保留。
        subdialog: null, sourceManagerOpen: false, editingSource: null, run: emptySourceRun(),
        // 0.2.13：装完这一轮，草稿与选择层同样收干净（来源清单是用户资产，保留）。
        draft: '', browse: emptyBrowseState(),
        // 运行版本变了：元数据作废并立刻重取一次（不扫描，也仍然只此一处）。
        metadata: { ...emptyMetadataChannel() },
      });
      void controller.loadMetadata(true);
      return;
    }
    if (application === 'cancelled') {
      set({ phase: 'cancelled', stage: null, result: null, error: null, logPath: null, note: null, subdialog: null });
      return;
    }
    set({
      phase: 'failed', stage: null, logPath,
      result: { application, ...(version === undefined ? {} : { version }), ...(bundle === undefined ? {} : { bundle }), ...(stage === undefined ? {} : { stage }), ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) },
      error: { code: code === undefined ? 'operation-error' : safePreviewCode(code), ...(detail === undefined ? {} : { detail }) },
      subdialog: null,
    });
  };

  const recoverLost = async (manager: PluginManagerRemoteLike, requestId: string): Promise<void> => {
    let recovered: Record<string, unknown> | null = null;
    if (typeof manager.waitForInstall === 'function') {
      try {
        const answer = await manager.waitForInstall(requestId);
        if (answer && answer.ok && answer.value) recovered = answer.value as Record<string, unknown>;
      } catch (_error) {
        recovered = null;
      }
    }
    if (gate.disposed) return;
    if (recovered) {
      settle(recovered);
      return;
    }
    gate.requestId = null;
    gate.cancelling = false;
    set({
      phase: 'unknown', stage: null, result: null, logPath: null,
      error: { code: 'unknown' }, note: null,
    });
  };

  /**
   * 0.2.11：某条来源此刻是否仍然保存在列表里。
   * 安装闸只认「显式检查出来的行 + 那条来源仍在列表」；删掉来源就同时删掉了它的行，
   * 这一层再校验是为了即使状态被别的通道改动也不可能装到过期条目。
   * 0.2.21：候选唯一事实 = state.sources.items（预置来源在首次迁移时已并入文件）。
   */
  const sourceStillSaved = (value: unknown): boolean => {
    if (typeof value !== 'string' || value === '') return false;
    const items = state.sources.items;
    for (let index = 0; index < items.length; index += 1) {
      if (items[index] === value) return true;
      const normalized = normalizeSourceLink(items[index]);
      if (normalized !== null && normalized === value) return true;
    }
    return false;
  };

  /**
   * 0.2.17：一轮串行检查的**唯一执行体**。原 runCheck 的方法体整体上移到这里，
   * 只有三处改动：
   * 1) 删掉「!state.open 就返回」—— 检查执行与弹窗开关解耦，check() 可后台调用；
   * 2) 候选 = 预置来源（在先）+ 已保存的用户来源，规范 + 去重 + 有界；
   *    预置来源绝不写用户存储，也仍没有任何默认路径/默认目录；
   * 3) 参照版本优先用只读的 options.currentVersion（manifest），
   *    其次才是元数据回执；Host 回执仍逐条过四道闸。
   * 其余逐字保持 0.2.16：严格串行、一次一笔、迟到丢弃、不重试、不排定时器、绝不安装。
   */
  const performRun = async (): Promise<void> => {
    if (gate.disposed || gate.runBusy || gate.busy) return;
    if (state.phase === 'installing' || state.phase === 'cancelling' || state.phase === 'unknown') return;
    if (!controller.canRunCheck()) return;
    // 候选 = 已保存来源清单（0.2.21：本轮权威读取的宿主文件事实），规范 + 去重 + 有界；
    // 没有任何默认路径、没有默认目录。空清单只完成这次读取语义、零版本/远程请求。
    const queue = sourceCandidatesOf(state.sources.items);
    const candidates = queue.values;
    const token = ++gate.runToken;
    gate.runBusy = true;
    const started = nowMs();
    const meta = state.metadata.info;
    let reference = configReference !== null
      ? configReference
      : (meta !== null && isSemver(meta.currentVersion) ? meta.currentVersion : '');
    const publishRun = (patch: Partial<SourceCheckRun>): void => {
      set({
        run: {
          status: 'running', candidates: candidates.length, checked: 0, succeeded: 0,
          results: [], failures: [], failuresHidden: 0, dropped: 0, duplicates: 0,
          truncated: queue.truncated, listingTruncated: false, listings: [],
          candidateValues: candidates.slice(), reference,
          attempted: true, at: started,
          ...patch,
        },
      });
    };
    publishRun({});
    const results: MergedVersionEntry[] = [];
    const failures: SourceCheckFailure[] = [];
    const listings: RepoListing[] = [];
    const knownPaths: Record<string, boolean> = {};
    const knownSpecs: Record<string, boolean> = {};
    let dropped = 0;
    let duplicates = 0;
    let failuresHidden = 0;
    let truncated = queue.truncated;
    let listingTruncated = false;
    // 逐条 await：一次只有一笔在途，串行、不并发、不重试、不排定时器。
    for (let index = 0; index < candidates.length; index += 1) {
      if (gate.disposed || token !== gate.runToken) {
        gate.runBusy = false;
        refreshSnapshot();
        return;
      }
      const value = candidates[index];
      const kind: SourceLinkKind | 'invalid' = sourceKindOf(value) === null
        ? 'invalid' : (sourceKindOf(value) as SourceLinkKind);
      const batch: MergedVersionEntry[] = [];
      let failure: LocalUpdateError | null = null;
      try {
        if (kind === 'dir') {
          // 显式目录：只走带 dir 参数的只读列表路由（Host 逐个校验后列出）。
          if (typeof face.versions !== 'function') throw previewFailure('versions-unavailable');
          const listing = await face.versions(value);
          if (reference === '' && isSemver(listing.currentVersion)) {
            // 没有元数据参照时，用这份显式回执自带的 currentVersion，并回填已有的行。
            reference = listing.currentVersion;
            for (let i = 0; i < results.length; i += 1) {
              results[i] = { ...results[i], status: classifyLocalVersion(results[i].version, reference) };
            }
          }
          if (listing.reason === 'disabled') {
            // 运维关掉本机检查：这是一条要如实报告的状态，不是「目录里没有包」。
            throw previewFailure('disabled');
          }
          if (listing.truncated === true) listingTruncated = true;
          const merged = mergedEntriesFromListing(listing, value, reference);
          for (let i = 0; i < merged.entries.length; i += 1) {
            batch.push(merged.entries[i]);
          }
          dropped += merged.dropped;
        } else if (kind === 'repo') {
          // 0.2.13：仓库来源 → 只读地列一页已发布的 Releases。
          // 一次一笔、串行、不并发、不重试；这一页之外的旧版本只能由显式「加载更多」带来。
          if (typeof face.releases !== 'function') throw previewFailure('releases-unavailable');
          const info = await face.releases(value);
          const listing = repoListingFromInfo(info);
          listings.push(listing);
          if (reference === '' && isSemver(info.currentVersion)) {
            // 没有元数据参照时用这份回执自带的 currentVersion，并回填已经落下的行。
            reference = info.currentVersion;
            for (let i = 0; i < results.length; i += 1) {
              results[i] = { ...results[i], status: classifyLocalVersion(results[i].version, reference) };
            }
          }
          // 只有 Host 自己说「这一页被截了」才算不完整；「没有下一页」是 link-absent 的正常
          // 到底，两件事在界面上分开说（各自的短句见续读那一块）。
          if (listing.truncated === true) listingTruncated = true;
          dropped += listing.dropped;
        } else if (kind === 'archive') {
          const preview = await face.preview(value);
          const entry = mergedEntryFromPreview(preview, reference, value);
          if (entry === null) dropped += 1;
          else batch.push(entry);
        } else if (kind === 'remote') {
          const remotePreview = typeof face.previewRemote === 'function' ? face.previewRemote : null;
          const url = classifyUpdateSource(value).url;
          if (remotePreview === null || url === null) throw previewFailure('remote-unavailable');
          const preview = await remotePreview(url);
          const entry = mergedEntryFromPreview(preview, reference, value);
          if (entry === null) dropped += 1;
          else batch.push(entry);
        } else {
          throw previewFailure('invalid-address');
        }
      } catch (error) {
        failure = previewErrorInfo(error);
      }
      if (gate.disposed || token !== gate.runToken) {
        gate.runBusy = false;
        refreshSnapshot();
        return;
      }
      if (failure !== null) {
        const item: SourceCheckFailure = {
          index: index + 1, kind, code: safePreviewCode(failure.code),
          ...(failure.status === undefined ? {} : { status: failure.status }),
          sourceValue: value,
        };
        if (failures.length < SOURCE_CHECK_MAX_FAILURES) failures.push(item);
        else failuresHidden += 1;
      } else {
        for (let i = 0; i < batch.length; i += 1) {
          const entry = batch[i];
          if (knownPaths[entry.path] === true || knownSpecs[entry.spec] === true) {
            // 同一次检查里同路径/同规格：Host 权威第一条留下，后面这条算重复。
            duplicates += 1;
            continue;
          }
          if (results.length >= VERSIONS_MAX_ROWS) {
            truncated = true;
            dropped += 1;
            continue;
          }
          knownPaths[entry.path] = true;
          knownSpecs[entry.spec] = true;
          results.push(entry);
        }
      }
      publishRun({
        status: 'running',
        checked: index + 1,
        succeeded: results.length + duplicates,
        results: results.slice(),
        failures: failures.slice(),
        failuresHidden,
        dropped,
        duplicates,
        truncated,
        listingTruncated,
        listings: listings.slice(),
        reference,
      });
    }
    gate.runBusy = false;
    if (gate.disposed || token !== gate.runToken) return;
    set({
      run: {
        status: 'done', candidates: candidates.length, checked: candidates.length,
        succeeded: results.length + duplicates, results: results.slice(),
        failures: failures.slice(), failuresHidden, dropped, duplicates,
        truncated, listingTruncated, listings: listings.slice(),
        candidateValues: candidates.slice(), reference,
        attempted: true, at: nowMs(),
      },
    });
  };
  /**
   * 0.2.21：检查入口 = 先同源重读宿主来源文件（loadSources，GET 合流；手改文件一次
   * 「检查」必达；空清单只完成这次读取、零版本/远程请求），再用**本轮读到的**清单
   * 串行检查。同一实例在途时返回**同一个 Promise** —— check()（后台）与 runCheck()
   * （UI 手动「检查」）从此是同一次执行；读失败如实进 sources.error 并放弃本轮
   *（绝不拿 stale 清单继续 check）。内部每笔 await 都有自己的 try/catch，
   * 这里的兜底只为让共享 Promise 永不变成 rejection。
   */
  const startCheckedRun = (): Promise<void> => {
    if (runPromise !== null) return runPromise;
    runPromise = (async () => {
      await controller.loadSources();
      if (gate.disposed) return;
      if (state.sources.ready !== true) return;
      await performRun();
    })().catch(() => undefined).finally(() => { runPromise = null; });
    return runPromise;
  };

  /* ------------------------------------------------------------------
   * 0.2.21：宿主来源文件通道。GET 一条合流通道（打开来源管理/每次启动 check 共享）；
   * PUT 一条窄通道（用户改动与首次建档迁移共用，一次一笔）；清单唯一事实 =
   * state.sources.items；迟到按 token 丢弃；不排定时器、不轮询、绝不写浏览器存储。
   * ------------------------------------------------------------------ */

  /**
   * 0.2.21：采纳一份权威回执（GET/PUT 同形）。候选收缩（外部/并发改动删了来源）时
   * 旧结果、红点与安装候选立即随 pruneRunToActiveSources 作废；安装安全闸不变。
   * dropped/truncated 只在迁移采纳时透传（宿主信封是严格消毒过的，没有部分采纳）。
   */
  const adoptSources = (
    list: UpdateSourcesList,
    extra: Partial<UpdateSourcesState> = {},
  ): void => {
    const items = list.items.slice();
    const run = pruneRunToActiveSources(state.run, items);
    set({
      ...(run !== state.run ? { run } : {}),
      sources: {
        items,
        dropped: extra.dropped !== undefined ? extra.dropped : state.sources.dropped,
        truncated: extra.truncated !== undefined ? extra.truncated : state.sources.truncated,
        error: null, available: true,
        revision: list.revision, exists: list.exists,
        ready: true, loading: false,
        pending: extra.pending !== undefined ? extra.pending : state.sources.pending,
        saveError: extra.saveError !== undefined ? extra.saveError : state.sources.saveError,
      },
    });
  };

  /**
   * 0.2.21：一笔权威 GET 的执行体。通道未接线 → 如实报 sources-unavailable（绝不假空）；
   * 读失败 → ready 退回未就绪并显示错误码（检查与改动都等下一次成功读取）；
   * exists:false → 顺带走一次性迁移通道（文件已存在，含空 items:[]，永远优先）；
   * skipMigration=true 是 409 后的专用单次重读：不经共享在途 Promise（那一刻它就是
   * 本轮自己，await 会自等死锁）、绝不复种（lead 复查修复①）。
   */
  const performSourcesLoad = async (opts?: { skipMigration?: boolean }): Promise<void> => {
    if (gate.disposed) return;
    const listSources = face.listSources;
    if (typeof listSources !== 'function' || typeof face.saveSources !== 'function') {
      set({ sources: { ...state.sources, available: false, loading: false, error: 'sources-unavailable' } });
      return;
    }
    const token = ++gate.sourcesToken;
    gate.sourcesBusy = true;
    set({ sources: { ...state.sources, loading: true, error: null } });
    // 0.2.21 修订：face.listSources() 的返回值已经过 transport 唯一解析点
    //（fetchSourcesList → parseSourcesEnvelope）的逐字段消毒，是已验证的
    // UpdateSourcesList —— 这里直接采纳，绝不再用 parseSourcesEnvelope 二次解析
    //（回执在此已无 wire package 字段，二次解析会把所有正常回执拒成 sources-protocol）。
    let parsed: UpdateSourcesList | null = null;
    let failure: LocalUpdateError | null = null;
    try {
      parsed = await listSources();
    } catch (error) {
      failure = previewErrorInfo(error);
    }
    gate.sourcesBusy = false;
    // 卸载/迟到：更晚的一次已接管或页面已卸载 → 丢弃这份迟到结果。
    if (gate.disposed || token !== gate.sourcesToken) return;
    if (parsed === null) {
      const code = failure !== null ? failure.code : 'protocol';
      set({ sources: { ...state.sources, loading: false, ready: false, error: code } });
      return;
    }
    adoptSources(parsed, {});
    if (parsed.exists === false && (opts === undefined || opts.skipMigration !== true)) {
      await migrateSourcesOnce(parsed.items);
    }
  };

  /** 0.2.21：同一实例在途的 GET 合并为同一次（打开来源管理 / 启动 check 共用）。 */
  const loadSourcesOnce = (): Promise<void> => {
    if (sourcesLoadPromise !== null) return sourcesLoadPromise;
    sourcesLoadPromise = performSourcesLoad()
      .catch(() => undefined)
      .finally(() => { sourcesLoadPromise = null; });
    return sourcesLoadPromise;
  };

  /**
   * 0.2.21：首次迁移通道（只由权威 GET 的 exists:false 触发）。素材优先级见
   * mergeMigrationSources（补足素材 = GET missing 回执里的 Host 配置默认规范来源，
   * 客户端 configSources 只在回执为空时兜底）；建档 PUT 恰好 {baseRevision:'missing', items}。
   * 合并为空 → 不建档、不打扰宿主（空清单是真实的空）。待迁素材只留在本地变量：
   * PUT ack 之前 browser 源绝不上屏为已确认 state.sources.items、ready 保持未定局
   *（check/改动都被闸住），与「用户确认成功才显示」同口径（lead 复查修复②）。
   * 并发建档 409 → 只做一次专用单次重读（skipMigration）并采纳已建文件，绝不重放旧迁移；
   * 其余失败 → 保持权威清单（GET 回执）+ ready=false + saveError，不假空、不假成功。
   */
  const migrateSourcesOnce = async (hostDefaults: readonly string[]): Promise<void> => {
    const saveSources = face.saveSources;
    if (typeof saveSources !== 'function') return;
    const merged = mergeMigrationSources(
      readLegacyBrowserText(),
      legacyItems,
      hostDefaults.length > 0 ? hostDefaults : configSources,
    );
    if (merged.items.length === 0) {
      set({
        sources: {
          ...state.sources, items: [], dropped: merged.dropped, truncated: merged.truncated,
          pending: false,
        },
      });
      return;
    }
    // 权威清单（GET 回执）保持在 state；只标记迁移在途，素材不预上屏。
    set({
      sources: {
        ...state.sources, pending: true, saveError: null, ready: false,
      },
    });
    const token = ++gate.sourcesSaveToken;
    gate.sourcesSaveBusy = true;
    // 0.2.21 修订：face.saveSources() 的返回值已经过 transport 唯一解析点消毒
    //（saveSourcesList → parseSourcesEnvelope，且强制 exists:true）—— 这里直接采纳，
    // 不做二次解析（同上：二次解析会拒掉所有正常回执）。
    let parsed: UpdateSourcesList | null = null;
    let failure: LocalUpdateError | null = null;
    try {
      parsed = await saveSources({
        baseRevision: SOURCES_REVISION_MISSING, items: merged.items,
      });
    } catch (error) {
      failure = previewErrorInfo(error);
    }
    gate.sourcesSaveBusy = false;
    if (gate.disposed || token !== gate.sourcesSaveToken) return;
    if (parsed !== null) {
      adoptSources(parsed, { pending: false, saveError: null, dropped: merged.dropped, truncated: merged.truncated });
      return;
    }
    const code = failure !== null ? failure.code : 'protocol';
    if (code === 'source-write-conflict') {
      // 别人的并发建档现在就是事实：只做一次专用单次重读（不经共享在途 Promise ——
      // 那一刻它就是本轮自己，await 会自等死锁；skipMigration 保证绝不复种旧迁移）、
      // 采纳已建文件。
      set({ sources: { ...state.sources, pending: false, saveError: null } });
      await performSourcesLoad({ skipMigration: true });
      return;
    }
    // 失败：保持权威清单与未定局状态，错误如实显示（素材留在本地等下一次 GET 缺文件重试）。
    set({ sources: { ...state.sources, pending: false, ready: false, saveError: code } });
  };

  /**
   * 0.2.21：add/remove/edit 共用的乐观 PUT 提交体。调用点已校验意图值（规范/去重/
   * 上限/下标）与旧 revision；这里固定「已提交地址 = nextItems、旧 revision =
   * baseRevision」的原子意图：成功才采纳宿主回执（候选收缩的旧行随之剔除），
   * 失败清单/草稿/编辑态原样保留并显示错误码。409 只重读一次（绝不按旧 index
   * 套到新列表另一行、绝不盲覆盖），随后用户可对新清单重试。
   */
  const commitSourcesItems = async (
    nextItems: string[],
    baseRevision: string,
    successExtra?: Partial<LocalUpdateState>,
  ): Promise<string | null> => {
    if (gate.disposed) return 'busy';
    if (typeof baseRevision !== 'string' || baseRevision === '') return 'not-loaded';
    const saveSources = face.saveSources;
    if (typeof saveSources !== 'function') return 'sources-unavailable';
    const token = ++gate.sourcesSaveToken;
    gate.sourcesSaveBusy = true;
    set({ sources: { ...state.sources, pending: true, saveError: null } });
    // 0.2.21 修订：face.saveSources() 的返回值已经过 transport 唯一解析点消毒
    //（saveSourcesList → parseSourcesEnvelope，且强制 exists:true）—— 这里直接采纳，
    // 不做二次解析（同上：二次解析会拒掉所有正常回执）。
    let parsed: UpdateSourcesList | null = null;
    let failure: LocalUpdateError | null = null;
    try {
      parsed = await saveSources({ baseRevision, items: nextItems });
    } catch (error) {
      failure = previewErrorInfo(error);
    }
    gate.sourcesSaveBusy = false;
    if (gate.disposed || token !== gate.sourcesSaveToken) {
      return failure !== null ? failure.code : 'protocol';
    }
    if (parsed !== null) {
      adoptSources(parsed, { pending: false, saveError: null });
      if (successExtra !== undefined) set(successExtra);
      return null;
    }
    const code = failure !== null ? failure.code : 'protocol';
    if (code === 'source-write-conflict') {
      // 清单已被并发改写 → 只重读一次，以宿主新清单为准；绝不重放本次意图。
      set({ sources: { ...state.sources, pending: false, saveError: null } });
      await loadSourcesOnce();
      set({ sources: { ...state.sources, pending: false, saveError: 'source-write-conflict' } });
      return 'source-write-conflict';
    }
    set({ sources: { ...state.sources, pending: false, saveError: code } });
    return code;
  };

  /** 0.2.21：改动入口的公共闸：一次一笔 PUT；清单未就绪/读取在途时不接受改动。 */
  const sourcesMutationBlocked = (): string | null => {
    if (gate.disposed) return 'busy';
    if (state.phase === 'installing' || state.phase === 'cancelling') return 'busy';
    if (gate.sourcesSaveBusy) return 'busy';
    if (state.sources.loading || state.sources.pending) return 'busy';
    if (state.sources.ready !== true) return 'not-loaded';
    return null;
  };

  const controller: LocalUpdateController = {
    getState: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /* ---- 0.2.17：INTEGRATION 快照。stable frozen：值不变时引用稳定；subscribe 即上面的订阅。 ---- */
    getSnapshot(): UpdateSnapshot {
      return snapshotCache;
    },
    configuredSources(): readonly string[] {
      return configSources;
    },
    dispose(): void {
      gate.disposed = true;
      gate.previewToken += 1;
      // 卸载后在途读取的迟到结果一律丢弃（set 本身也已被 disposed 拦住）。
      gate.metadataToken += 1;
      // 0.2.10：在途的那轮串行检查同样作废。
      gate.runToken += 1;
      gate.runBusy = false;
      refreshSnapshot();
      // 0.2.13：选择层与「加载更多」那两条窄通道也跟着作废（迟到的目录/页结果不再落地）。
      gate.browseToken += 1;
      gate.browseBusy = false;
      gate.moreToken += 1;
      gate.moreBusy = false;
      // 0.2.21：来源文件两条窄通道在途的一并作废（迟到的 GET/PUT 回执不再落地）。
      gate.sourcesToken += 1;
      gate.sourcesBusy = false;
      gate.sourcesSaveToken += 1;
      gate.sourcesSaveBusy = false;
      unbindRemote();
      offFace();
      listeners.clear();
    },
    open(): void {
      if (gate.busy) return;
      // 0.2.10：打开的是主弹窗这一层；上一次遗留的子弹窗层与检查结果都不复活。
      const wasOpen = state.open;
      set({
        open: true, error: state.phase === 'failed' ? state.error : null,
        subdialog: null, sourceManagerOpen: false, draft: '', browse: emptyBrowseState(),
      });
      // 0.2.17：打开弹窗本身**零请求** —— 旧版首开的那一次不扫描 metadata GET
      // 迁到显式的来源管理/本地浏览（见 openSources/openBrowse）。只有「关→开」
      // 且 options.checkOnOpen === true（字段省略 = false）才自动检查一次：
      // 在途检查合并为同一次，零来源时 check() 直接空转、一个请求都不发。
      if (wasOpen !== true && options && options.checkOnOpen === true) {
        void controller.check();
      }
    },
    close(): void {
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      // 关闭弹窗：回滚说明、选中行、子弹窗层与草稿/选择层随这一次打开收掉。
      // 来源清单不跟着清：它是持久化的用户资产。
      // 0.2.17 修订②：检查证据属于控制器实例而不是这一次弹窗 —— 关闭弹窗
      // 既不作废在途轮（执行与弹窗解耦，重开接住同一次、绝不重启），也**不再
      // 清掉已完成的已知新版结果**：入口（红点 lane）在弹窗关着时仍能读到它。
      // 只有证据更新才重算：安装成功（settle 清 run）、来源改变（dropSourceFromRun
      // + 覆盖集合校验）、重新检查（新一轮覆盖）、dispose（作废）。
      // stale-run 与复开合流照常成立（分别见 deriveUpdateVerdict 与 startCheckedRun）。
      gate.browseToken += 1;
      gate.browseBusy = false;
      gate.moreToken += 1;
      gate.moreBusy = false;
      set({
        open: false, rollback: null, selectedPath: null, editingSource: null,
        subdialog: null, sourceManagerOpen: false, run: state.run,
        // 0.2.13：草稿与选择层属于这一次打开弹窗；关掉就收干净（存储里一个字都没写过）。
        draft: '', browse: emptyBrowseState(),
      });
    },
    setPath(value: string): void {
      if (gate.busy || state.phase === 'installing' || state.phase === 'cancelling') return;
      gate.previewToken += 1;
      set({
        path: value, phase: 'editing', preview: null, requestId: null,
        stage: null, result: null, error: null, logPath: null, note: null, open: true,
        // 0.2.10：预览都没了，确认子弹窗也没有存在的理由（回滚/来源层不受影响）。
        subdialog: state.subdialog === 'confirm' ? null : state.subdialog,
      });
    },
    async preview(): Promise<void> {
      if (gate.busy) return;
      // 0.2.9：来源由输入内容决定，不再由单选按钮决定；识别只读字符串，不发请求。
      const info = classifyUpdateSource(state.path);
      // 0.2.13：仓库来源不是归档 —— 它只能经 release-preview 那一窄条通道，
      // 永远不可能被塞进归档预览路由（那里只会 422 unsupported-form）。原地不动，零请求。
      if (info.kind === 'invalid' || info.kind === 'dir' || info.kind === 'repo') {
        // 目录不是归档，永远进不了预览路由；识别不出就原地不动，不写 error 通道。
        set({ phase: 'editing', preview: null, error: null, note: null });
        return;
      }
      const remotePreview = typeof face.previewRemote === 'function' ? face.previewRemote : null;
      let run: () => Promise<LocalUpdatePreview>;
      if (info.kind === 'archive') {
        run = () => face.preview(info.value);
      } else if (remotePreview === null || info.url === null) {
        // 旧 Host 没有远程预检路由：明确说不可用，绝不发半截请求。
        set({ phase: 'editing', preview: null, error: { code: 'remote-unavailable' }, note: null });
        return;
      } else {
        const target = info.url;
        run = () => remotePreview(target);
      }
      gate.busy = true;
      const token = ++gate.previewToken;
      set({ phase: 'checking', preview: null, error: null, result: null, logPath: null, note: null });
      try {
        const preview = await run();
        if (gate.disposed || token !== gate.previewToken) return;
        set({ phase: 'confirm', preview, subdialog: 'confirm' });
      } catch (error) {
        if (gate.disposed || token !== gate.previewToken) return;
        set({ phase: 'editing', error: previewErrorInfo(error, info.kind) });
      } finally {
        gate.busy = false;
      }
    },
    async confirm(): Promise<void> {
      if (gate.busy) return;
      const preview = state.preview;
      if (!preview) return;
      const manager = face.remote ? face.remote.pluginManager : undefined;
      if (!manager || typeof manager.installBundle !== 'function') {
        set({ phase: 'failed', error: { code: 'manager-unavailable' }, result: null, logPath: null });
        return;
      }
      gate.busy = true;
      const requestId = makeId();
      gate.requestId = requestId;
      gate.cancelling = false;
      set({
        phase: 'installing', stage: null, requestId, error: null, result: null,
        logPath: null, note: null,
        // 0.2.10：确认子弹窗使命完成，安装进度回到主弹窗里显示（背景随之可交互）。
        subdialog: null, sourceManagerOpen: false, selectedPath: null,
      });
      let answer: RemoteResultLike<Record<string, unknown>> | null = null;
      try {
        answer = await manager.installBundle(preview.spec, {
          enabled: true,
          requestId,
          expected: { name: preview.name, version: preview.version },
        });
      } catch (error) {
        answer = { ok: false, error: { message: String(error) } };
      }
      if (gate.disposed) return;
      if (answer && answer.ok && answer.value) {
        settle(answer.value);
      } else if (answer && answer.ok === false) {
        const code = answer.error && typeof answer.error.code === 'string' ? answer.error.code : '';
        if (code !== '' && OFFICIAL_INSTALL_ERRORS[code] === true) {
          // 官方 Remote 已明确拒绝（例如 HMR 下 spec 与已保存依赖相同）：
          // 不调用 waitForInstall，也不做 remove/install 补偿。
          gate.requestId = null;
          gate.cancelling = false;
          set({
            phase: 'failed', stage: null, result: null, logPath: null,
            error: { code: safePreviewCode(code), ...(typeof answer.error?.message === 'string' ? { detail: answer.error.message } : {}) },
          });
        } else {
          await recoverLost(manager, requestId);
        }
      } else {
        await recoverLost(manager, requestId);
      }
      gate.busy = false;
    },
    async cancel(): Promise<void> {
      const requestId = gate.requestId;
      if (!requestId || gate.cancelling) return;
      if (state.phase !== 'installing' && state.phase !== 'cancelling') return;
      const manager = face.remote ? face.remote.pluginManager : undefined;
      if (!manager || typeof manager.cancelInstall !== 'function') {
        set({ note: 'cancel-unavailable' });
        return;
      }
      gate.cancelling = true;
      set({ phase: 'cancelling', stage: 'cancelling', note: null });
      try {
        const answer = await manager.cancelInstall(requestId);
        if (gate.disposed) return;
        if (answer && answer.ok && answer.value) {
          const status = typeof answer.value.status === 'string' ? answer.value.status : '';
          if (status === 'too-late') {
            set({ phase: 'installing', stage: 'applying', note: 'too-late' });
          } else if (status === 'not-running') {
            set({ phase: 'unknown', stage: null, note: null, error: { code: 'unknown' } });
          }
        }
      } catch (_error) {
        if (!gate.disposed) set({ note: 'cancel-failed' });
      } finally {
        gate.cancelling = false;
      }
    },
    retry(): void {
      if (gate.busy) return;
      if (!state.preview) {
        set({ phase: 'editing', error: null, result: null, logPath: null, note: null, subdialog: null });
        return;
      }
      // 0.2.10：重试只是把同一份 Host 权威预览再拿回来一次，确认仍然在子弹窗里。
      set({ phase: 'confirm', error: null, result: null, logPath: null, note: null, subdialog: 'confirm' });
    },
    edit(): void {
      if (gate.busy || state.phase === 'installing' || state.phase === 'cancelling') return;
      gate.previewToken += 1;
      set({ phase: 'editing', preview: null, error: null, result: null, logPath: null, note: null, subdialog: null, sourceManagerOpen: false });
    },
    reset(): void {
      if (gate.busy || state.phase === 'installing' || state.phase === 'cancelling') return;
      gate.previewToken += 1;
      set({ phase: 'editing', preview: null, requestId: null, stage: null, result: null, error: null, logPath: null, note: null, subdialog: null, sourceManagerOpen: false });
    },
    available(): boolean {
      return face.available();
    },
    canLoadMetadata(): boolean {
      return typeof face.metadata === 'function';
    },
    /**
     * 0.2.11：取一次**不扫描**的运行版本元数据（Host 侧零文件系统访问）。
     * 触发点只有两个：第一次打开弹窗、一次安装成功之后。一笔在途、迟到丢弃、
     * 不排定时器、不在刷新统计/浏览/storage 变化时调用；旧 Host 上安静降级。
     */
    async loadMetadata(force?: boolean): Promise<void> {
      if (gate.disposed) return;
      if (typeof face.metadata !== 'function') return;
      if (gate.metadataBusy) return;
      const channel = state.metadata;
      // 已经拿到过可信值就不再重复（force = 安装完成后的那一次重取）。
      if (force !== true && channel.status === 'ready') return;
      gate.metadataBusy = true;
      const token = ++gate.metadataToken;
      set({ metadata: { status: 'loading', info: channel.info, error: null, attempted: true } });
      let info: UpdateMetadata | null = null;
      let failure: LocalUpdateError | null = null;
      try {
        info = await face.metadata();
      } catch (error) {
        failure = previewErrorInfo(error);
      }
      gate.metadataBusy = false;
      // 竞态与卸载：更晚的一次已经接管，或页面已经卸载 → 丢弃这份迟到结果。
      if (gate.disposed || token !== gate.metadataToken) return;
      if (failure !== null) {
        // 只写 metadata 通道：统计错误区、预览/安装 error 一概不碰。
        set({ metadata: { status: 'error', info: null, error: failure, attempted: true } });
        return;
      }
      set({ metadata: { status: 'ready', info, error: null, attempted: true } });
    },
    async installVersion(entry: MergedVersionEntry): Promise<void> {
      // 0.2.11：目录列表行才需要「再预览一次」的老链路（宿主机文件可能在列表之后变化）；
      // archive/remote 行的 spec 本来就是这一轮检查里 Host 的权威回执，走 installMerged。
      if (!entry || entry.origin !== 'dir') return;
      if (entry.status !== 'newer') return;
      if (gate.busy || state.phase === 'installing' || state.phase === 'cancelling') return;
      // 信任的前提：这一行来自一次显式「检查」，且那条来源仍然保存在列表里。
      if (!sourceStillSaved(entry.sourceValue)) return;
      // 标记选中的那一行，然后走 0.2.2 起完全不变的链路：
      // setPath（清旧预览）→ POST preview → phase 'confirm'。这里绝不安装。
      set({ selectedPath: entry.path, rollback: null });
      controller.setPath(entry.path);
      await controller.preview();
      // 预览失败时选中行作废，避免把错误高亮挂在没有预览的那一行上。
      if (state.phase !== 'confirm' && state.phase !== 'installing') {
        set({ selectedPath: null });
      }
    },
    showRollback(entry: MergedVersionEntry): void {
      if (!entry || entry.status !== 'older') return;
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      // 纯文案：不发预览、不发 RPC、不填路径、不清预览，也不启动任何流程。
      // 0.2.10：官方回滚说明是叠在主弹窗上的独立一层，不再嵌在列表下方。
      set({
        rollback: { version: entry.version, path: entry.path },
        selectedPath: null, subdialog: 'rollback',
      });
    },
    dismissRollback(): void {
      if (state.rollback === null) return;
      set({ rollback: null, subdialog: state.subdialog === 'rollback' ? null : state.subdialog });
    },
    /* ---------------- 0.2.11：来源管理（零网络；改动同步剔除陈旧结果行） ---------------- */
    openSources(): void {
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      set({ open: true, sourceManagerOpen: true, subdialog: 'sources', rollback: null });
      // 0.2.17：metadata 的取得点从「打开弹窗」迁到这一类显式动作：
      // loadMetadata 单笔在途、取过一次就不再取、绝不轮询，为「本地浏览」的
      // allowedRoots 与当前版本展示提供必要数据；弹窗打开本身仍然零请求。
      void controller.loadMetadata();
      // 0.2.21：打开来源管理即同源重读一次宿主来源文件（GET 合流；缺文件顺带一次性
      // 迁移通道）。本方法自身仍不扫描、不排定时器，每开一次至多一笔同源 GET。
      void controller.loadSources();
    },
    closeSources(): void {
      // 0.2.13：关掉来源管理 = 选择层跟着收起（它是叠在来源管理之上的），
      // 但草稿留着：用户可能只是想看一眼列表就回来接着点「添加」。
      gate.browseToken += 1;
      gate.browseBusy = false;
      set({
        sourceManagerOpen: false, editingSource: null,
        subdialog: state.subdialog === 'sources' || state.subdialog === 'browse' ? null : state.subdialog,
        sources: { ...state.sources, error: null },
        browse: emptyBrowseState(),
      });
    },
    /**
     * 0.2.21：同源 GET 重读宿主来源文件。同一实例在途合并为同一次；打开来源管理与
     * 每次启动 check 都经它；读失败如实进 sources.error 并把 ready 退回未就绪
     *（绝不拿 stale 清单继续 check）；缺文件顺带走一次性迁移通道。
     */
    loadSources(): Promise<void> {
      return loadSourcesOnce();
    },
    async addSource(value: string): Promise<string | null> {
      const blocked = sourcesMutationBlocked();
      if (blocked !== null) return blocked;
      const normalized = normalizeSourceLink(value);
      if (normalized === null) {
        set({ sources: { ...state.sources, error: 'invalid' } });
        return 'invalid';
      }
      if (state.sources.items.indexOf(normalized) !== -1) {
        set({ sources: { ...state.sources, error: 'duplicate' } });
        return 'duplicate';
      }
      if (state.sources.items.length >= SOURCE_MAX_ITEMS) {
        set({ sources: { ...state.sources, error: 'limit' } });
        return 'limit';
      }
      // 0.2.21（异步）：乐观 PUT baseRevision；成功才采纳回执并清草稿（清空动作
      // 交给 successExtra，与「被拒时草稿原样留着」同口径）。
      return commitSourcesItems(
        state.sources.items.concat([normalized]),
        state.sources.revision,
        { draft: '' },
      );
    },
    async removeSource(index: number): Promise<string | null> {
      const blocked = sourcesMutationBlocked();
      if (blocked !== null) return blocked;
      if (typeof index !== 'number' || !Number.isInteger(index)
        || index < 0 || index >= state.sources.items.length) return 'not-found';
      const nextItems = state.sources.items.slice();
      nextItems.splice(index, 1);
      // 0.2.21（异步）：意图 = 下标处的原文 + 其余原序；成功后采纳清单，被删来源的
      // 旧行/失败/列表随 pruneRunToActiveSources 收敛。409 只重读一次，绝不按旧
      // index 套到新列表另一行 —— 用户可对新清单重试。
      return commitSourcesItems(nextItems, state.sources.revision, { editingSource: null });
    },
    async updateSource(index: number, value: string): Promise<string | null> {
      const blocked = sourcesMutationBlocked();
      if (blocked !== null) return blocked;
      if (typeof index !== 'number' || !Number.isInteger(index)
        || index < 0 || index >= state.sources.items.length) return 'not-found';
      const previous = state.sources.items[index];
      const normalized = normalizeSourceLink(value);
      if (normalized === null) {
        set({ sources: { ...state.sources, error: 'invalid' } });
        return 'invalid';
      }
      if (normalized === previous) {
        set({ editingSource: null, sources: { ...state.sources, error: null } });
        return null;
      }
      // 0.2.21 修订：重复判定逐字对照当前权威清单（这里原来是闭包外的裸 `items`，
      // 任何真正的编辑都会 ReferenceError 拒绝 Promise 契约 —— 单 token 作用域修复）。
      if (state.sources.items.indexOf(normalized) !== -1) {
        set({ sources: { ...state.sources, error: 'duplicate' } });
        return 'duplicate';
      }
      const nextItems = state.sources.items.slice();
      nextItems[index] = normalized;
      // 0.2.21（异步）：旧值那一行的检查结果在成功采纳时随清单剪枝作废（新值要再点「检查」）。
      return commitSourcesItems(nextItems, state.sources.revision, { editingSource: null });
    },
    startEditSource(index: number): void {
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      if (index < 0 || index >= state.sources.items.length) return;
      // 纯 UI 状态：不发请求、不写盘、不动列表内容。
      set({ editingSource: index, sources: { ...state.sources, error: null } });
    },
    cancelEditSource(): void {
      if (state.editingSource === null) return;
      set({ editingSource: null, sources: { ...state.sources, error: null } });
    },
    canRunCheck(): boolean {
      if (gate.runBusy || gate.busy) return false;
      if (state.phase === 'installing' || state.phase === 'cancelling' || state.phase === 'unknown') return false;
      // 0.2.21：按钮即使本次清单为空也放行 —— 每次检查先同源重读宿主来源文件；
      // 读到的空清单只完成这次读取，零版本/远程请求。通道不可用时检查无从谈起。
      return state.sources.available;
    },
    /* ---- 0.2.17：检查执行与弹窗开关解耦。真正的串行循环体整体上移到闭包
       performRun / startCheckedRun（见 controller 定义之前）：check() 供后台与
       插件任意入口调用，runCheck() 是 UI 手动「检查」的同一入口 —— 两者共享
       同一个在途 Promise，绝不并发两轮、绝不自动重试、绝不安装。 ---- */
    check(): Promise<void> {
      return startCheckedRun();
    },
    runCheck(): Promise<void> {
      return startCheckedRun();
    },
    installMerged(entry: MergedVersionEntry): boolean {
      if (!entry || entry.origin === undefined) return false;
      // 0.2.11：目录列表行必须再走一次预览（installVersion）；这一入口只服务
      // 本轮已经拿到 Host 权威回执的 archive / remote 行。
      if (entry.origin === 'dir') return false;
      // 与 installVersion 同一道闸：只有「可更新」的那一行可能进入确认区；
      // 较旧/当前/无法判定的行调用它直接被拒绝（无法判定的行 status 是 older，安全方向）。
      if (entry.status !== 'newer') return false;
      if (gate.busy || gate.runBusy) return false;
      if (state.phase === 'installing' || state.phase === 'cancelling') return false;
      // 安装信任闸：这一行必须来自一次显式「检查」，且它所属的来源仍然保存在列表里。
      if (!sourceStillSaved(entry.sourceValue)) return false;
      // 再校验一次：只有 name/version/spec 全部合规的那条 spec 才可能进安装 RPC。
      if (entry.name !== UPDATE_PACKAGE || !isSemver(entry.version) || !isStagedArchiveSpec(entry.spec)) {
        set({ error: { code: 'protocol' }, subdialog: null });
        return false;
      }
      // 不再重复请求：这一行的 spec 就是这次检查里 Host 的权威回执。
      // 这里只把它放进确认区并打开子弹窗，安装必须等用户显式点「确认更新」。
      gate.previewToken += 1;
      set({
        path: entry.path, phase: 'confirm',
        preview: {
          spec: entry.spec, name: UPDATE_PACKAGE, version: entry.version, origin: entry.origin,
        },
        requestId: null, stage: null, result: null, logPath: null, note: null, error: null,
        selectedPath: entry.path, rollback: null, subdialog: 'confirm',
      });
      return true;
    },
    showRollbackEntry(entry: { version: string; path: string }): void {
      if (!entry || typeof entry.version !== 'string' || typeof entry.path !== 'string') return;
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      set({
        rollback: { version: entry.version, path: entry.path },
        selectedPath: null, subdialog: 'rollback',
      });
    },
    closeSubDialog(): void {
      const kind = state.subdialog;
      if (kind === null) return;
      if (kind === 'sources') {
        controller.closeSources();
        return;
      }
      // 0.2.13：选择层收起后回到来源管理那一层（不是主弹窗），草稿一字不改。
      if (kind === 'browse') {
        controller.closeBrowse();
        return;
      }
      if (kind === 'rollback') {
        set({ subdialog: null, rollback: null });
        return;
      }
      // 确认层：只收起子弹窗，预览留在 state 里，用户可以从那一行再打开一次。
      set({ subdialog: null });
    },
    subDialogKind(): SubDialogKind | null {
      return state.subdialog;
    },
    /* ---------------- 0.2.13：草稿 + 本地浏览选择层（零默认、零扫描、零隐藏写入） ---------------- */
    setDraft(value: string): void {
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      const next = typeof value === 'string' ? value : '';
      if (next === state.draft) return;
      // 纯内存：不发请求、不写存储、不动列表，也不改任何提交目标。
      set({ draft: next });
    },
    openBrowse(): void {
      if (state.phase === 'installing' || state.phase === 'cancelling') return;
      // 打开这一层**零请求**：可选目录只来自已经取到的 metadata.allowedRoots；
      // 没取到就空着显示，客户端绝不为了「有点东西看」去扫目录或补取元数据。
      // 0.2.17：「补取」的唯一定点在这里 —— 显式进入本地浏览时 loadMetadata
      // 一次取过就不再取；打开弹窗、checkOnOpen 与检查本身都不取。
      gate.browseToken += 1;
      gate.browseBusy = false;
      set({ open: true, subdialog: 'browse', browse: emptyBrowseState(), sources: { ...state.sources, error: null } });
      void controller.loadMetadata();
    },
    closeBrowse(): void {
      // 在途的那一笔目录读取作废：迟到结果不再落地（不重试、不补发）。
      gate.browseToken += 1;
      gate.browseBusy = false;
      // 回到来源管理这一层；草稿与列表都不动 —— 选中/取消都不会添加一条来源。
      set({ subdialog: 'sources', browse: emptyBrowseState() });
    },
    listBrowseRoot(dir: string): string | null {
      if (state.phase === 'installing' || state.phase === 'cancelling') return 'busy';
      if (typeof face.versions !== 'function') return 'unavailable';
      if (gate.browseBusy) return 'busy';
      const value = normalizeHostDirectory(dir);
      if (value === null) return 'invalid';
      // 这一层只允许列 Host 已经允许的目录：不在 allowedRoots 里就本地拒绝，
      // 于是「本地浏览」不可能变成一条通往宿主机任意路径的通道。零请求，也零猜测。
      const info = state.metadata.info;
      const roots = info === null || !Array.isArray(info.allowedRoots) ? [] : info.allowedRoots;
      let permitted = false;
      for (let index = 0; index < roots.length; index += 1) {
        if (roots[index].path === value) permitted = true;
      }
      if (permitted !== true) return 'not-allowed';
      gate.browseBusy = true;
      const token = ++gate.browseToken;
      set({
        browse: {
          status: 'loading', root: value, rows: [], truncated: false,
          dropped: 0, reason: null, error: null,
        },
      });
      void (async (): Promise<void> => {
        let listing: LocalVersionsInfo | null = null;
        let failure: LocalUpdateError | null = null;
        try {
          listing = face.versions ? await face.versions(value) : null;
        } catch (error) {
          failure = previewErrorInfo(error, 'dir');
        }
        gate.browseBusy = false;
        // 关掉这一层 / 换了一个目录 / 页面卸载 → 这份迟到的列表直接丢掉。
        if (gate.disposed || token !== gate.browseToken) return;
        if (failure !== null || listing === null) {
          set({
            browse: {
              status: 'error', root: value, rows: [], truncated: false, dropped: 0,
              reason: null, error: failure === null ? { code: 'versions-protocol' } : failure,
            },
          });
          return;
        }
        set({
          browse: {
            status: 'ready', root: value,
            rows: listing.versions.slice(),
            truncated: listing.truncated === true,
            dropped: listing.dropped,
            reason: listing.reason,
            error: listing.reason === 'disabled' ? { code: 'disabled', origin: 'dir' } : null,
          },
        });
      })();
      return null;
    },
    useBrowseArchive(path: string): boolean {
      if (state.phase === 'installing' || state.phase === 'cancelling') return false;
      const browse = state.browse;
      if (browse.status !== 'ready') return false;
      // 只接受这一份已校验列表里的那一条 path；别的一律不回填（界面上也没有别的入口）。
      let chosen: string | null = null;
      for (let index = 0; index < browse.rows.length; index += 1) {
        const row = browse.rows[index];
        if (row.path === path && isStagedArchiveSpec(row.spec) && isHostAbsolutePath(row.path)) {
          chosen = row.path;
        }
      }
      if (chosen === null) return false;
      // 回填 = 只改输入框那串草稿。添加仍然只有「添加」按钮那一条路。
      gate.browseToken += 1;
      gate.browseBusy = false;
      set({ draft: chosen, subdialog: 'sources', browse: emptyBrowseState() });
      return true;
    },
    async installRelease(row: RepoReleaseRow): Promise<boolean> {
      if (gate.disposed || gate.busy || gate.runBusy || gate.moreBusy) return false;
      if (state.phase === 'installing' || state.phase === 'cancelling') return false;
      if (typeof face.releasePreview !== 'function') {
        set({ error: { code: 'releases-unavailable', origin: 'repo' } });
        return false;
      }
      const target = releaseInstallTarget(row);
      if (target === null || row === null) return false;
      // 安装信任闸（与既有链路同一条规则）：这一行必须来自一次显式「检查」，
      // 且它所属的那条仓库来源仍然在已保存列表里；否则点什么都不做。
      if (!sourceStillSaved(row.sourceValue)) return false;
      if (normalizeRepoSlug(row.sourceValue) !== target.repo) return false;
      gate.busy = true;
      const token = ++gate.previewToken;
      set({
        phase: 'checking', preview: null, error: null, result: null,
        logPath: null, note: null, selectedPath: null,
      });
      let preview: LocalUpdatePreview | null = null;
      let failure: LocalUpdateError | null = null;
      try {
        preview = await face.releasePreview(target.repo, target.tag);
      } catch (error) {
        failure = previewErrorInfo(error, 'repo');
      }
      gate.busy = false;
      if (gate.disposed || token !== gate.previewToken) return false;
      if (failure !== null || preview === null) {
        set({ phase: 'editing', error: failure === null ? { code: 'protocol', origin: 'repo' } : failure });
        return false;
      }
      // 客户端再核一遍：本包、严格 SemVer、staged 本机 spec、tag 与版本一致、repo/tag 回显一致。
      if (preview.name !== UPDATE_PACKAGE || !isSemver(preview.version)
        || !isStagedArchiveSpec(preview.spec)
        || preview.repoSource === undefined
        || preview.repoSource.repo !== target.repo || preview.repoSource.tag !== target.tag
        || preview.version !== releaseTagVersionOf(target.tag)) {
        set({ phase: 'editing', error: { code: 'protocol', origin: 'repo' }, preview: null });
        return false;
      }
      // 到这里才第一次有了「可以进安装 RPC 的那份 spec」。它只进确认层，安装仍要显式点「确认更新」。
      set({
        path: bareArchivePath(preview.spec), phase: 'confirm', preview,
        requestId: null, stage: null, result: null, logPath: null, note: null,
        error: null, selectedPath: null, rollback: null, subdialog: 'confirm',
      });
      return true;
    },
    canLoadMore(repo: string): boolean {
      if (gate.disposed || gate.busy || gate.runBusy || gate.moreBusy) return false;
      if (state.phase === 'installing' || state.phase === 'cancelling' || state.phase === 'unknown') return false;
      return repoListingCanLoadMore(findRepoListing(state.run, repo));
    },
    async loadMoreReleases(repo: string): Promise<boolean> {
      if (gate.disposed || gate.busy || gate.runBusy || gate.moreBusy) return false;
      if (state.phase === 'installing' || state.phase === 'cancelling' || state.phase === 'unknown') return false;
      if (typeof face.releases !== 'function') return false;
      const slug = normalizeRepoSlug(repo);
      if (slug === null) return false;
      // 只服务本轮检查里已经存在的那条仓库来源；没检查过就没有「下一页」可言。
      const current = findRepoListing(state.run, slug);
      if (current === null || !repoListingCanLoadMore(current)) return false;
      if (sourceStillSaved(slug) !== true) return false;
      const page = current.next as number;
      gate.moreBusy = true;
      const token = ++gate.moreToken;
      // 先标「在途」，但保留已读到的行 —— 老数据在新页落地之前继续可见（不做整表清空）。
      set({
        run: {
          ...state.run,
          listings: replaceRepoListing(state.run, { ...current, status: 'loading' as const }),
        },
      });
      let info: RemoteReleasesInfo | null = null;
      let failure: LocalUpdateError | null = null;
      try {
        info = await face.releases(slug, page);
      } catch (error) {
        failure = previewErrorInfo(error, 'repo');
      }
      gate.moreBusy = false;
      if (gate.disposed || token !== gate.moreToken) return false;
      const base = findRepoListing(state.run, slug);
      if (base === null) return false;
      if (failure !== null || info === null) {
        // 失败只落在这一条仓库来源上：已经读到的行原样留着，界面对外说「这一页没读到」。
        set({
          run: {
            ...state.run,
            listings: replaceRepoListing(state.run, {
              ...base, status: 'error', error: failure === null ? { code: 'releases-server', origin: 'repo' } : failure,
            }),
          },
        });
        return false;
      }
      const merged = mergeRepoListing(base, info);
      set({
        run: {
          ...state.run,
          listingTruncated: state.run.listingTruncated === true || merged.truncated === true,
          listings: replaceRepoListing(state.run, merged),
        },
      });
      return true;
    },
    canOpenPlugins(): boolean {
      return typeof face.canOpenPlugins === 'function' && face.canOpenPlugins();
    },
    openPlugins(): void {
      if (typeof face.openPlugins === 'function') face.openPlugins();
    },
  };
  return controller;
}

const UPDATE_ERROR_KEYS: Record<string, string> = {
  'invalid-path': 'update.previewInvalidPath',
  'invalid-request': 'update.previewInvalidRequest',
  'not-found': 'update.previewNotFound',
  'not-regular-file': 'update.previewNotRegular',
  'invalid-archive': 'update.previewBadArchive',
  'unreadable': 'update.previewUnreadable',
  'unreadable-path': 'update.previewUnreadablePath',
  'unauthorized': 'update.previewUnauthorized',
  'unsupported-media-type': 'update.previewUnsupported',
  'not-newer': 'update.previewNotNewer',
  'invalid-version': 'update.previewInvalidVersion',
  'preview-failed': 'update.previewFailedHost',
  'method-not-allowed': 'update.previewUnsupported',
  'not-a-package': 'update.previewNotPackage',
  'wrong-package': 'update.previewWrongPackage',
  'not-bundle': 'update.previewNotBundle',
  'not-a-bundle': 'update.previewNotBundle',
  'too-large': 'update.previewTooLarge',
  'protocol': 'update.previewProtocol',
  'network': 'update.previewNetwork',
  // 0.2.9：远程预检的受限错误码（Host 固定短句，页面只做映射）。
  'remote-disabled': 'update.previewRemoteDisabled',
  'remote-busy': 'update.previewRemoteBusy',
  'busy': 'update.previewRemoteBusy',
  'remote-unreachable': 'update.previewRemoteUnreachable',
  'remote-failed': 'update.previewRemoteFailed',
  'remote-not-found': 'update.previewNotFound',
  'unsupported-form': 'update.previewUnsupportedForm',
  'address-blocked': 'update.previewAddressBlocked',
  'digest-mismatch': 'update.previewDigestMismatch',
  // 0.2.11 candidate: the direct local preview is bounded to a listed version directory.
  'path-not-allowed': 'update.previewPathNotAllowed',
  'sums-missing': 'update.previewSumsMissing',
  'dir-unavailable': 'update.previewDirUnavailable',
  'staging-unavailable': 'update.previewStagingUnavailable',
  'proxy-unsupported': 'update.previewProxyUnsupported',
  'remote-unavailable': 'update.previewRemoteUnavailable',
  'invalid-url': 'update.previewInvalidAddress',
  'already-installed': 'update.errorAlreadyInstalled',
  'unexpected-package': 'update.errorUnexpectedPackage',
  'incompatible-version': 'update.errorIncompatible',
  'operation-error': 'update.errorOperation',
  'manager-unavailable': 'update.errorManager',
};

function updateErrorText(error: LocalUpdateError, t: Translate, installing?: boolean): string {
  if (error.code === 'unavailable') {
    return t('update.previewUnavailable', { status: error.status === undefined ? 404 : error.status });
  }
  if (error.code === 'server') return t('update.previewFailed', { code: 'server' });
  if (error.code === 'not-bundle') {
    return t(installing === true ? 'update.errorNotBundle' : 'update.previewNotBundle');
  }
  // 同一个受限码在两条通道上的事实不同：远程比的是配置的 pin，本机归档比的是同目录
  // SHA256SUMS.txt。只有明确来自远程通道才用「下载内容」那一句，否则走两边都成立的通用短句。
  if (error.code === 'digest-mismatch') {
    return t(error.origin === 'remote' ? 'update.previewRemoteDigest' : 'update.previewDigestMismatch');
  }
  const key = UPDATE_ERROR_KEYS[error.code];
  return key === undefined ? t(installing === true ? 'update.installRejected' : 'update.previewFailed', { code: error.code }) : t(key);
}

function restartReasonText(reason: string | undefined, t: Translate): string {
  if (reason === 'no-hmr') return t('update.reasonNoHmr');
  if (reason === 'package-moved') return t('update.reasonPackageMoved');
  if (reason === 'host-module') return t('update.reasonHostModule');
  if (reason === 'unmanaged-plugin') return t('update.reasonUnmanaged');
  if (reason === 'module-comparison') return t('update.reasonComparison');
  return reason === undefined ? '' : reason;
}

function localUpdateResultText(result: LocalUpdateResult | null, t: Translate): string {
  if (!result) return t('update.doneNoVersion');
  const version = result.version === undefined ? '' : result.version;
  if (result.application === 'restart-required') {
    return t('update.doneRestart', { version: version || '?', reason: restartReasonText(result.restartReason, t) });
  }
  if (result.application === 'overridden') {
    return t('update.doneOverridden', { version: version || '?' });
  }
  if (!version) return t('update.doneNoVersion');
  return t('update.doneApplied', { version });
}


/**
 * 0.2.11：一笔失败的短句。目录（dir）通道走列表文案表（dir-not-allowed 等），
 * archive/remote 走既有的预览错误表（边界自己的 404 dir-unavailable 也算预览一事）；
 * 两条通道互不覆盖，也绝不显示响应原文或路径。
 * 0.2.17 起这段短句不再整段铺在检查块里，而是挂在对应来源行的失败徽章上。
 */
function runFailureText(failure: SourceCheckFailure, t: Translate): string {
  const code = safePreviewCode(failure.code);
  const origin = failure.kind === 'invalid' ? undefined : failure.kind;
  const error: LocalUpdateError = {
    code,
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(origin === undefined ? {} : { origin }),
  };
  // 目录通道（含它自己的 versions-* / disabled）只走列表文案；归档与远程通道即便拿到
  // dir 前缀的受限码（本机预览边界回应的 404 dir-unavailable 指的是产物根）也只走
  // 预览文案，绝不借用列表那一句。
  if (origin === 'dir' || code.indexOf('versions') === 0 || code === 'disabled') {
    return versionsErrorText(error, t);
  }
  return updateErrorText(error, t);
}

/**
 * 0.2.10：这次串行检查的进度与逐条结果。只在真的跑过之后出现；
 * 它自带 role=status，绝不复用统计错误区（.dshmu-error），也不碰预览/安装的 error。
 * 0.2.17：完成态只保留一行汇总；逐条失败改挂在来源行的红「!」徽章上
 * （见 SourceFailBadge），重复的失败/成功多段文案全部下线。
 */
function SourceRunStatus(props: {
  t: Translate;
  state: LocalUpdateState;
}) {
  const { t, state } = props;
  const run = state.run;
  if (run === null || run.status === 'idle') return null;
  const failed = run.failures.length + run.failuresHidden;
  const lines: Array<ReturnType<typeof createElement> | null> = [];
  if (run.status === 'running') {
    lines.push(createElement('p', {
      className: 'dshmu-update-run-progress',
      'data-dshmu-run-done': String(run.checked),
      'data-dshmu-run-total': String(run.candidates),
    }, t('update.runRunning', { done: run.checked, total: run.candidates })));
  } else {
    lines.push(createElement('p', {
      className: 'dshmu-update-run-summary',
      'data-dshmu-run-ok': String(run.succeeded),
      'data-dshmu-run-failed': String(failed),
      'data-dshmu-run-dropped': String(run.dropped),
    }, t('update.runSummary', { ok: run.succeeded, failed, dropped: run.dropped })));
    // 0.2.17：逐条失败段落整块下线 —— 失败原因改由来源行的失败徽章按需显示；
    // 被上限藏掉的失败数只留机器可读的块属性，不再重复播报。
    if (run.truncated) {
      lines.push(createElement('p', { className: 'dshmu-update-run-note' },
        t('update.runTruncated', { max: SOURCE_CHECK_MAX_CANDIDATES })));
    }
  }
  return createElement('div', {
    className: 'dshmu-update-run-block',
    role: 'status',
    'aria-live': 'polite',
    'aria-label': t('update.runAria'),
    'data-dshmu-run-state': run.status,
    // 汇总数字同时挂在块上：integration/文档只盯一处，不必再钻段落。
    'data-dshmu-run-total': String(run.candidates),
    'data-dshmu-run-done': String(run.checked),
    'data-dshmu-run-ok': String(run.succeeded),
    'data-dshmu-run-failed': String(failed),
    'data-dshmu-run-dropped': String(run.dropped),
    'data-dshmu-run-merged': String(run.results.length),
    'data-dshmu-run-failures-hidden': String(run.failuresHidden),
    'data-dshmu-run-reference': run.reference === '' ? 'none' : run.reference,
  }, lines);
}

function LocalUpdatePanel(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const phase = state.phase;
  const busy = phase === 'checking' || phase === 'installing' || phase === 'cancelling';
  const locked = busy || phase === 'installing' || phase === 'cancelling' || phase === 'unknown';
  const preview = state.preview;
  const children: Array<ReturnType<typeof createElement> | null> = [];

  // 0.2.10：折叠区（0.2.9 的单输入框）下线 —— 地址改由来源管理子弹窗维护，
  // 「检查」变成「按顺序跑完全部已知可用的地址」，所以这里只剩状态区 + 页脚两按钮。
  children.push(createElement(SourceRunStatus, { t, state }));
  // 0.2.19：display.showSourceManager=false ⇒ 行内徽章所在的来源管理不可达，
  // 失败来源改在主弹窗逐条列出：完整地址（SourceAddress，单行不换行、超宽实测
  // 中间缩略、悬停/focus 同宽盒内走马灯）+ 既有红「!」徽章（SourceFailBadge，
  // 悬停/焦点/触屏 tap 打开同一段短句）。地址语义是真实完整地址，不再是短名。
  if (SHOW_SOURCE_MANAGER !== true && state.run !== null && state.run.failures.length > 0) {
    children.push(createElement('div', {
      className: 'dshmu-source-fail-lines',
      'data-dshmu-source-fail-lines': 'true',
      role: 'list',
      'aria-label': t('update.runAria'),
    }, state.run.failures.map((failure: SourceCheckFailure, index: number) => createElement('span', {
      key: 'fail:' + index + ':' + failure.sourceValue,
      className: 'dshmu-source-fail-line',
      role: 'listitem',
      'data-dshmu-source-fail-line': String(index),
    },
      createElement(SourceAddress, { value: failure.sourceValue }),
      createElement(SourceFailBadge, {
        t,
        reason: runFailureText(failure, t),
        code: failure.code,
        tipId: SOURCE_FAIL_TIP_PREFIX + 'main-' + String(index),
      })))));
  }
  // 0.2.11：0.2.6 的「本机新版检查」区（.dshmu-update-latest-block + 「检查最新本地版本」
  // 按钮）整块下线：它是「检查」的第二个入口，而那条路由在 Host 上已经 410 retired。

  if (state.note === 'too-late') {
    children.push(createElement('p', { className: 'dshmu-update-note', role: 'status' }, t('update.cancelNote')));
  } else if (state.note === 'not-running') {
    children.push(createElement('p', { className: 'dshmu-update-note', role: 'status' }, t('update.unknown')));
  } else if (state.note === 'cancel-failed') {
    children.push(createElement('p', { className: 'dshmu-update-note', role: 'status' }, t('update.cancelFailed')));
  } else if (state.note === 'cancel-unavailable') {
    children.push(createElement('p', { className: 'dshmu-update-note', role: 'status' }, t('update.cancelUnavailable')));
  }

  if (state.error && phase !== 'failed') {
    children.push(createElement('p', { className: 'dshmu-update-error', role: 'alert' }, updateErrorText(state.error, t)));
  }

  const actions: Array<ReturnType<typeof createElement> | null> = [];
  // 0.2.10：确认区已经搬进独立子弹窗（UpdateConfirmDialog），这里只剩流程后段。
  if (phase === 'checking') {
    children.push(createElement('p', { className: 'dshmu-update-status', role: 'status' }, t('update.checking')));
  } else if (phase === 'installing') {
    const stageKey = state.stage === 'applying' ? 'update.applying' : 'update.install';
    children.push(createElement('p', { className: 'dshmu-update-status', role: 'status' }, t(stageKey)));
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      'data-dshmu-update-action': 'cancel',
      disabled: state.stage === 'applying',
      onClick: () => { void controller.cancel(); },
    }, t('update.cancel')));
  } else if (phase === 'cancelling') {
    children.push(createElement('p', { className: 'dshmu-update-status', role: 'status' }, t('update.cancelling')));
  } else if (phase === 'done') {
    children.push(createElement('p', { className: 'dshmu-update-success', role: 'status' }, localUpdateResultText(state.result, t)));
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      onClick: () => controller.reset(),
    }, t('update.again')));
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      onClick: () => controller.close(),
    }, t('update.close')));
  } else if (phase === 'failed') {
    const activationFailure = state.result !== null && state.result.stage === 'enable';
    // 0.2.17：失败只说一段 —— 错误短句一截；只有启用失败才补一句说明，
    // 不再把同一句 failedInstall 铺两遍。
    children.push(createElement('p', { className: 'dshmu-update-error', role: 'alert' },
      state.error ? updateErrorText(state.error, t, true) : t('update.failedInstall')));
    if (activationFailure) {
      children.push(createElement('p', { className: 'dshmu-update-note' }, t('update.failedEnable')));
    }
    if (state.logPath) children.push(createElement('p', { className: 'dshmu-update-log' }, t('update.log', { path: state.logPath })));
    if (preview) {
      actions.push(createElement('button', {
        type: 'button', className: 'dshmu-refresh',
        onClick: () => controller.retry(),
      }, t('update.retry')));
    }
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      onClick: () => controller.edit(),
    }, t('update.back')));
  } else if (phase === 'cancelled') {
    children.push(createElement('p', { className: 'dshmu-update-note', role: 'status' }, t('update.cancelled')));
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      onClick: () => controller.edit(),
    }, t('update.back')));
  } else if (phase === 'unknown') {
    children.push(createElement('p', { className: 'dshmu-update-error', role: 'alert' }, t('update.unknown')));
    if (controller.canOpenPlugins()) {
      actions.push(createElement('button', {
        type: 'button', className: 'dshmu-refresh',
        onClick: () => controller.openPlugins(),
      }, t('update.openPlugins')));
    }
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      onClick: () => controller.close(),
    }, t('update.close')));
  }

  if ((phase === 'failed' || phase === 'cancelled') && actions.length > 0 && controller.canOpenPlugins()) {
    actions.push(createElement('button', {
      type: 'button', className: 'dshmu-refresh',
      onClick: () => controller.openPlugins(),
    }, t('update.openPlugins')));
  }
  if (actions.length > 0) children.push(createElement('div', { className: 'dshmu-update-actions' }, actions));
  if (state.logPath && phase === 'done') {
    children.push(createElement('p', { className: 'dshmu-update-log' }, t('update.log', { path: state.logPath })));
  }

  // 0.2.10：页脚 = 右侧相邻的两个按钮，顺序固定「更新来源与自定义路径」在前、「检查」在最右。
  const canRun = typeof controller.canRunCheck === 'function' ? controller.canRunCheck() : true;
  const footer: Array<ReturnType<typeof createElement> | null> = [];
  // 0.2.11：页脚只剩这两个自解释按钮，解释性 title 短句（update.sourcesButtonTip /
  // update.checkTip）随说明段落一起删除；「检查」是整页唯一的检查入口。
  // 0.2.17：display.showSourceManager=false ⇒ 页脚不放任何管理 opener（openSources
  // 由此在 UI 上不可达，来源管理/本地浏览整层不出现）；控制器方法与快捷键通道本身
  // 一字不动 —— 检查仍按候选（预置 + 已保存）跑，失败改由上面的失败行徽章解释。
  if (SHOW_SOURCE_MANAGER === true) {
    footer.push(createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-update-sources',
      'data-dshmu-update-action': 'sources',
      'aria-haspopup': 'dialog',
      'aria-expanded': state.sourceManagerOpen === true || state.subdialog === 'sources',
      disabled: locked,
      onClick: () => controller.openSources(),
    }, t('update.sourcesButton')));
  }
  const checkEnabled = locked !== true && canRun === true;
  footer.push(createElement('button', {
    type: 'button',
    className: 'dshmu-refresh dshmu-update-run',
    'data-dshmu-update-action': 'check',
    'data-dshmu-check-enabled': checkEnabled ? 'true' : 'false',
    'data-dshmu-check-sources': String(state.sources.items.length),
    disabled: !checkEnabled,
    onClick: () => { void controller.runCheck(); },
  }, t('update.check')));
  children.push(createElement('div', {
    className: 'dshmu-update-footer',
    role: 'group',
    'aria-label': t('update.footerAria'),
    'data-dshmu-update-footer': 'true',
  }, footer));

  return createElement('section', {
    id: UPDATE_PANEL_ID,
    className: 'dshmu-update-panel',
    role: 'region',
    'aria-label': t('update.panelAria'),
  }, children);
}

/** 列表状态 → 文案 key（三个键都在 zh/en 里，不复用检查/预览的键）。 */
const LOCAL_VERSION_STATUS_KEYS: Record<LocalVersionStatus, string> = {
  current: 'update.statusCurrent',
  newer: 'update.statusNewer',
  older: 'update.statusOlder',
};

/** 0.2.10：显示用的判定 → 文案 key；'unknown' 是新加的一格，原有三格逐字不变。 */
const DISPLAY_VERSION_STATUS_KEYS: Record<DisplayVersionState, string> = {
  current: 'update.statusCurrent',
  newer: 'update.statusNewer',
  older: 'update.statusOlder',
  unknown: 'update.statusUnknown',
};

/**
 * 0.2.11：版本表 —— 表里的每一行都只可能来自一次显式「检查」。
 * 0.2.17：三列（版本/状态/操作）；文件路径列整列下线，行的 path/spec/source
 * 仍逐字保留在数据里（安装闸、确认回执与陈旧剔除原样不动），只是不再展示。
 * 版本/状态/spec 全部逐字来自 Host 已消毒的数据，页面不拼 spec、不自造行。
 * 三个空态各自独立：零来源（提示先添加）、有来源但没检查过、检查后没有可校验的行。
 * 「重新读取版本列表」按钮随隐式扫描一起删除：这里没有第二处能触发读取的地方。
 * 0.2.13：同一张表里加上 GitHub Releases 的列表行 —— 它们没有 spec，因此
 * · 状态那格额外带软标签（预览版/草稿），
 * · 不可安装/不比当前新的那一格不放任何控件，只放 Host 给的那几条原因，
 * · 表下面按仓库来源各挂一块「续读」区：只有 Host 给了可验证的下一页才有「加载更多」，
 *   并且它只在用户点击时才发那一笔 POST；页码是整数，客户端从不存 URL。
 */
function LocalVersionsList(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const run = state.run;
  const channel = state.metadata;
  const info = channel === null || channel === undefined ? null : channel.info;
  const metaVersion = info !== null && isSemver(info.currentVersion) ? info.currentVersion : '';
  const currentVersion = metaVersion !== '' ? metaVersion : (run === null ? '' : run.reference);
  const knownReference = currentVersion !== '' && STRICT_SEMVER_RE.test(currentVersion);
  // 0.2.13：显示上限只有这一处，并且把被界面藏掉的行数还回来（历史可读性是 Host 分页的事）。
  const budget = displayRowBudget(run, currentVersion);
  const rows = budget.rows;
  const listings = run === null || run.listings === undefined ? [] : run.listings;
  const phase = state.phase;
  const busyInstall = phase === 'installing' || phase === 'cancelling';
  const sourceCount = state.sources.items.length;
  const lines: Array<ReturnType<typeof createElement> | null> = [];

  lines.push(createElement('div', { className: 'dshmu-update-versions-head' },
    createElement('h4', { className: 'dshmu-update-versions-title' }, t('update.versionsTitle'))));

  if (knownReference) {
    lines.push(createElement('p', {
      className: 'dshmu-update-current-version',
      'data-dshmu-running-version': currentVersion,
      'data-dshmu-running-source': metaVersion !== '' ? 'metadata' : 'check',
    }, t('update.versionsCurrent', { version: currentVersion })));
  } else {
    lines.push(createElement('p', {
      className: 'dshmu-update-current-version',
      role: 'status',
      'data-dshmu-running-version': '',
      'data-dshmu-running-source': channel === null || channel === undefined ? 'none' : channel.status,
    }, t('update.metadataUnavailable')));
  }

  const block = (marker: string, key: string, params?: Record<string, unknown>): void => {
    lines.push(createElement('p', {
      className: 'dshmu-update-empty',
      role: 'status',
      'data-dshmu-update-empty': marker,
    }, params === undefined ? t(key) : t(key, params)));
  };

  if (sourceCount === 0) {
    // 0.2.21：零行 ≠ 真空。只有读到过空清单（ready）才说「零来源」；正在读取或
    // 从未读到/读失败各给一句短状态 —— 绝不把「没读到」说成「没有来源」，而
    // 「检查」始终可以先重读宿主清单（包括上次读到空、现在文件已有条目的情形）。
    if (state.sources.loading === true) {
      block('sources-reading', 'update.sourcesReading');
    } else if (state.sources.ready !== true) {
      block('sources-not-loaded', 'update.emptySourcesNotRead');
    } else {
      block('no-sources', 'update.emptyNoSources');
    }
  } else if (run === null || run.status === 'idle') {
    // 有来源但一次都没检查过：仍然空表，只说明要点「检查」。
    block('await-check', 'update.emptyAwaitCheck', { count: sourceCount });
  } else {
    if (run.listingTruncated) {
      lines.push(createElement('p', {
        className: 'dshmu-update-note',
        role: 'status',
        'data-dshmu-versions-truncated': 'true',
      }, t('update.versionsTruncated')));
    }
    if (run.dropped > 0) {
      // 只报数量：被丢弃的原始内容绝不进 DOM。
      lines.push(createElement('p', {
        className: 'dshmu-update-note',
        role: 'status',
        'data-dshmu-versions-dropped': String(run.dropped),
      }, t('update.versionsDropped', { count: run.dropped })));
    }
    if (budget.hidden > 0) {
      // 0.2.13：界面显示上限 ≠ 没有这些版本。说还欠多少行，而不是假装列表到此为止。
      lines.push(createElement('p', {
        className: 'dshmu-update-note',
        role: 'status',
        'data-dshmu-rows-hidden': String(budget.hidden),
      }, t('update.rowsHidden', { count: budget.hidden, max: VERSIONS_MAX_ROWS })));
    }
    if (rows.length === 0) {
      block('no-results', 'update.versionsEmpty');
    } else {
      lines.push(createElement('table', {
        className: 'dshmu-update-versions',
        'data-dshmu-versions-rows': String(rows.length),
        'aria-label': t('update.versionsRowAria'),
      },
        createElement('thead', null, createElement('tr', null,
          createElement('th', { scope: 'col' }, t('update.colVersion')),
          createElement('th', { scope: 'col' }, t('update.colStatus')),
          createElement('th', { scope: 'col', className: 'dshmu-update-action' }, t('update.colAction')))),
        createElement('tbody', null, rows.map((row) => {
          const entry = row.entry;
          const release = row.release;
          const isRelease = release !== null;
          const selected = !isRelease && entry !== null
            && state.selectedPath !== null && state.selectedPath === row.path;
          const inFlow = selected && (phase === 'checking' || phase === 'confirm' || phase === 'installing');
          const fromDir = !isRelease && row.origin === 'dir';
          let action: ReturnType<typeof createElement> | null = null;
          if (isRelease && release !== null) {
            // 0.2.13：仓库列表行永远没有 spec —— 安装入口只给「Host 说可安装 + 客户端 hard 码闸
            // 通过 + 确实比正在运行的版本新」的那一格，并且它先走一次 release-preview 再谈确认。
            if (row.installable && entry === null) {
              action = createElement('button', {
                type: 'button',
                className: 'dshmu-refresh dshmu-update-install',
                'data-dshmu-install-status': 'newer',
                'data-dshmu-install-origin': 'repo',
                'data-dshmu-install-channel': 'release-preview',
                'data-dshmu-install-target': release.tag,
                'data-dshmu-source-value': row.sourceValue,
                'aria-haspopup': 'dialog',
                disabled: busyInstall || inFlow,
                title: t('update.installReleaseTip', { repo: release.sourceValue, tag: release.tag }),
                onClick: () => { void controller.installRelease(release); },
              }, t('update.installAction'));
            } else {
              // 不可安装 / 不比当前新：这一格什么都没有，只有那一行原因短句。
              action = null;
            }
          } else if (entry !== null && row.state === 'current') {
            // 正在运行的那一版：唯一入口仍在，但它被禁用，也没有 onClick。
            action = createElement('button', {
              type: 'button',
              className: 'dshmu-refresh dshmu-update-install',
              'data-dshmu-install-status': 'current',
              'data-dshmu-install-origin': row.origin,
              'data-dshmu-source-value': row.sourceValue,
              disabled: true,
              title: t('update.installCurrentTip', { version: row.version }),
            }, t('update.installAction'));
          } else if (entry === null || row.state === 'unknown') {
            // 没有运行版本可参照，无从判定新旧：宁可禁用，什么都不做。
            action = createElement('button', {
              type: 'button',
              className: 'dshmu-refresh dshmu-update-install',
              'data-dshmu-install-status': 'unknown',
              'data-dshmu-install-origin': row.origin,
              'data-dshmu-source-value': row.sourceValue,
              disabled: true,
              title: t('update.installUnknownTip', { version: row.version }),
            }, t('update.installAction'));
          } else if (row.state === 'older') {
            // 较旧：只打开官方回滚说明子弹窗，绝不预览、绝不安装、绝不降级。
            action = createElement('button', {
              type: 'button',
              className: 'dshmu-refresh dshmu-update-install',
              'data-dshmu-install-status': 'older',
              'data-dshmu-install-origin': row.origin,
              'data-dshmu-source-value': row.sourceValue,
              'aria-haspopup': 'dialog',
              disabled: busyInstall,
              title: t('update.installOlderTip', { version: row.version }),
              onClick: () => { controller.showRollback(entry); },
            }, t('update.installAction'));
          } else if (fromDir) {
            // 目录列表里的可更新行：仍走「预览 → 显式确认」，本按钮自身不装任何东西。
            action = createElement('button', {
              type: 'button',
              className: 'dshmu-refresh dshmu-update-install',
              'data-dshmu-install-status': 'newer',
              'data-dshmu-install-origin': row.origin,
              'data-dshmu-install-channel': 'preview',
              'data-dshmu-install-target': entry.version,
              'data-dshmu-source-value': row.sourceValue,
              'aria-haspopup': 'dialog',
              disabled: busyInstall || inFlow,
              title: t('update.installNewerTip', { version: entry.version }),
              onClick: () => { void controller.installVersion(entry); },
            }, t('update.installAction'));
          } else {
            // 本轮 Host 权威回执行：不再重复请求，只打开确认子弹窗。
            action = createElement('button', {
              type: 'button',
              className: 'dshmu-refresh dshmu-update-install',
              'data-dshmu-install-status': 'newer',
              'data-dshmu-install-origin': row.origin,
              'data-dshmu-install-channel': 'checked',
              'data-dshmu-install-target': entry.version,
              'data-dshmu-source-value': row.sourceValue,
              'aria-haspopup': 'dialog',
              disabled: busyInstall || inFlow,
              title: t('update.installNewerTip', { version: entry.version }),
              onClick: () => { controller.installMerged(entry); },
            }, t('update.installAction'));
          }
          const statusLabel = t(DISPLAY_VERSION_STATUS_KEYS[row.state]);
          const soft = release !== null ? releaseSoftLabels(release, t) : [];
          const reasons = release !== null ? releaseReasonText(release.reasons, t) : '';
          return createElement('tr', {
            key: row.key,
            className: selected ? 'dshmu-update-version-row is-selected' : 'dshmu-update-version-row',
            'data-dshmu-version': row.version,
            'data-dshmu-status': row.state,
            'data-dshmu-origin': row.origin,
            'data-dshmu-source-value': row.sourceValue,
            'data-dshmu-selected': selected ? 'true' : 'false',
            ...(release === null ? {} : {
              'data-dshmu-release-tag': release.tag,
              'data-dshmu-release-installable': release.installable ? 'true' : 'false',
              'data-dshmu-release-row-installable': row.installable ? 'true' : 'false',
              'data-dshmu-release-prerelease': release.prerelease ? 'true' : 'false',
              'data-dshmu-release-draft': release.draft ? 'true' : 'false',
              'data-dshmu-release-reasons': release.reasons.join(','),
            }),
          },
            createElement('td', { className: 'dshmu-update-version' }, row.version),
            createElement('td', {
              className: 'dshmu-update-flag',
              'data-dshmu-status': row.state,
            }, statusLabel, ...(soft.length > 0
              ? [createElement('span', {
                key: 'soft',
                className: 'dshmu-release-soft',
                'data-dshmu-release-soft': soft.join(','),
              }, ' · ' + soft.join(' · '))]
              : [])),
            createElement('td', {
              // 只有「原因短句」这种文字格才允许换行；按钮那一格保持原来的窄列语义。
              className: action === null
                ? 'dshmu-update-action dshmu-update-action--text' : 'dshmu-update-action',
            }, action === null
              ? createElement('span', {
                className: 'dshmu-release-blocked',
                'data-dshmu-release-blocked': 'true',
                title: reasons === '' ? t('update.releaseBlocked') : reasons,
              }, t('update.releaseBlocked'), reasons === '' ? null
                : createElement('span', {
                  key: 'reasons', className: 'dshmu-release-reasons',
                }, ' · ' + reasons))
              : action));
        }))));
      // 0.2.17：行数不再表格外重播一遍 —— 表格自带的 data-dshmu-versions-rows
      // 与检查块上的汇总计数就是唯一的两处，多段重复文案下线。
    }

    // 0.2.13：分页续读 —— 一条仓库来源一块，只在 Host 给了可验证的下一页时出现。
    // 客户端从不保存 Host 回显的任何 URL，这里也只有整数页码；不自动点、不自动读。
    for (let index = 0; index < listings.length; index += 1) {
      const listing = listings[index];
      const canMore = controller.canLoadMore(listing.repo);
      lines.push(createElement('div', {
        className: 'dshmu-release-more',
        role: 'group',
        'aria-label': t('update.releaseMoreAria', { repo: listing.repo }),
        'data-dshmu-release-repo': listing.repo,
        'data-dshmu-release-loaded': String(listing.loadedPages.length),
        'data-dshmu-release-pages': String(listing.maxPages),
        'data-dshmu-release-pagination': listing.pagination,
        'data-dshmu-release-next': listing.next === null ? '' : String(listing.next),
      },
        createElement('p', {
          className: 'dshmu-update-note',
          role: 'status',
          'data-dshmu-release-progress': listing.status,
        }, listing.status === 'loading'
          ? t('update.releaseLoading', { repo: listing.repo, page: listing.next === null ? 0 : listing.next })
          : t('update.releaseLoaded', {
            repo: listing.repo,
            pages: String(listing.loadedPages.length),
            rows: String(listing.rows.length),
          })),
        ...(listing.status === 'error' && listing.error !== null
          ? [createElement('p', {
            key: 'err',
            className: 'dshmu-update-error',
            role: 'alert',
            'data-dshmu-release-error': listing.error.code,
          }, releaseFailureText(listing.error, t))]
          : []),
        ...(listing.next === null
          ? [createElement('p', {
            key: 'end',
            className: 'dshmu-update-note',
            role: 'status',
            'data-dshmu-release-end': releaseEndState(listing),
            'data-dshmu-release-last-page': String(listing.loadedPages.length > 0
              ? Math.max.apply(null, listing.loadedPages) : 0),
          }, releaseEndText(listing, t))]
          : [createElement('button', {
            key: 'more',
            type: 'button',
            className: 'dshmu-refresh dshmu-release-load-more',
            'data-dshmu-release-action': 'load-more',
            'data-dshmu-release-value': listing.repo,
            'data-dshmu-release-page': String(listing.next),
            disabled: busyInstall || canMore !== true,
            onClick: () => { void controller.loadMoreReleases(listing.repo); },
          }, t('update.loadMore', { repo: listing.repo, page: String(listing.next) }))]),
        ...(listing.rate !== null
          ? [createElement('p', {
            key: 'rate',
            className: 'dshmu-update-note',
            role: 'status',
            'data-dshmu-release-rate': 'true',
            'data-dshmu-release-remaining': listing.rate.remaining === null ? '' : String(listing.rate.remaining),
            'data-dshmu-release-limit': listing.rate.limit === null ? '' : String(listing.rate.limit),
          }, t('update.releaseRateInfo', {
            remaining: listing.rate.remaining === null ? '?' : String(listing.rate.remaining),
            limit: listing.rate.limit === null ? '?' : String(listing.rate.limit),
          }))]
          : [])));
    }
  }

  return createElement('section', {
    className: 'dshmu-update-versions-block',
    role: 'group',
    'aria-label': t('update.versionsTitle'),
    'data-dshmu-versions-state': run === null ? 'idle' : run.status,
    'data-dshmu-versions-rows': String(rows.length),
    'data-dshmu-versions-hidden': String(budget.hidden),
    'data-dshmu-releases-listings': String(listings.length),
    'data-dshmu-sources-count': String(sourceCount),
  }, lines);
}
/** 弹窗容器只需要这三项能力（真实 DOM 或测试里的替身都满足）。 */
interface DialogSurfaceLike {
  focus?: () => void;
  querySelectorAll?: (selector: string) => ArrayLike<unknown>;
  ownerDocument?: { activeElement?: unknown } | null;
}

interface DialogKeyDownLike {
  key?: string;
  shiftKey?: boolean;
  target?: unknown;
  preventDefault?: () => void;
}

/** 弹窗内当前可聚焦的元素（顺序 = DOM 顺序，禁用项已被选择器排除）。 */
function focusableElements(container: DialogSurfaceLike | null): unknown[] {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const found = container.querySelectorAll(FOCUSABLE_SELECTOR);
  const items: unknown[] = [];
  if (!found) return items;
  const length = Number((found as { length?: unknown }).length) || 0;
  for (let index = 0; index < length; index += 1) items.push(found[index]);
  return items;
}

/** 当前焦点：优先容器的 ownerDocument，其次全局 document（测试可注入）。 */
function currentFocusElement(container: DialogSurfaceLike | null): unknown {
  const owner = container ? container.ownerDocument : null;
  if (owner && Object.prototype.hasOwnProperty.call(owner, 'activeElement')) {
    return owner.activeElement === undefined ? null : owner.activeElement;
  }
  const doc = typeof document !== 'undefined' ? document : null;
  if (doc && Object.prototype.hasOwnProperty.call(doc, 'activeElement')) {
    return doc.activeElement === undefined ? null : doc.activeElement;
  }
  return null;
}

/**
 * 0.2.7：弹窗的键盘契约。
 * - Escape：`canClose` 为真才关闭（安装/取消中为假 → 完全无反应）；
 * - Tab / Shift+Tab：焦点在弹窗内第一个与最后一个可聚焦元素之间绕圈；
 * - 其它键一律不拦截，输入框照常打字。
 * @param event - 键盘事件（只需 key/shiftKey/preventDefault）。
 * @param container - 弹窗容器元素或其测试替身。
 * @param canClose - 此刻是否允许关闭。
 * @param onClose - 关闭动作。
 * @returns 是否已由本函数处理（便于测试断言）。
 */
function dialogKeydown(
  event: DialogKeyDownLike,
  container: DialogSurfaceLike | null,
  canClose: boolean,
  onClose: () => void,
): boolean {
  const prevent = (): void => {
    if (typeof event.preventDefault === 'function') event.preventDefault();
  };
  if (event.key === 'Escape') {
    prevent();
    if (!canClose) return true;
    onClose();
    return true;
  }
  if (event.key !== 'Tab') return false;
  const items = focusableElements(container);
  if (items.length === 0) {
    prevent();
    return true;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = currentFocusElement(container);
  if (event.shiftKey === true) {
    if (active === first || active === container || active === null) {
      prevent();
      const focus = (last as { focus?: () => void }).focus;
      if (typeof focus === 'function') focus.call(last);
    }
    return true;
  }
  if (active === last) {
    prevent();
    const focus = (first as { focus?: () => void }).focus;
    if (typeof focus === 'function') focus.call(first);
  }
  return true;
}

/**
 * 0.2.10：子弹窗共用的模态壳（确认、回滚、来源管理三层都用它）。
 * 与主弹窗同一套键盘/焦点契约，但作用域只在它自己那一层：
 * - 挂载即接管焦点，卸载即归还给打开它的那个元素（通常是某一行的「安装」按钮）；
 * - Esc 只在 canClose 时关闭这一层，主弹窗保持挂载（列表滚动位置与行都不重建）；
 * - Tab 在子弹窗内圈定；点到自己的遮罩只关这一层；
 * - 遮罩 z-index 高于主弹窗（见 STYLE_TEXT），主弹窗在子弹窗打开期间被 inert。
 * 0.2.13 两处扩展（都为「本地浏览」那第三层服务）：
 * - `descId` 可以省略：说明段落被删掉之后不留悬空的 aria-describedby（与 0.2.11
 *   处理主弹窗说明块的做法同一口径）；
 * - `inactive`：这一层之上还叠了一层时，自己跟着 inert —— 键盘与遮罩都不再参与，
 *   但内容保持挂载（已填的草稿、已列出的那一页都在）。
 */
function SubDialogSurface(props: {
  t: Translate;
  modalClass: string;
  layer: SubDialogKind;
  titleId: string;
  titleText: string;
  descId?: string | null;
  inactive?: boolean;
  canClose: boolean;
  onClose: () => void;
  children: Array<ReturnType<typeof createElement> | null>;
}) {
  const t = props.t;
  const dialogRef = useRef<DialogSurfaceLike | null>(null);
  const restoreRef = useRef<unknown>(null);

  useEffect(() => {
    const container = dialogRef.current;
    if (container && typeof container.focus === 'function') {
      try {
        container.focus();
      } catch (_error) {
        /* 没有布局的测试环境里 focus 可能是空的。 */
      }
    }
    return () => {
      const previous = restoreRef.current as { focus?: () => void } | null;
      restoreRef.current = null;
      if (previous && typeof previous.focus === 'function') {
        try {
          previous.focus();
        } catch (_error) {
          /* 归还失败不影响任何数据。 */
        }
      }
    };
  }, []);

  const attemptClose = (): void => {
    if (!props.canClose) return;
    props.onClose();
  };
  const inactive = props.inactive === true;

  return createElement('div', {
    className: 'dshmu-subdialog-backdrop',
    'data-dshmu-subdialog-state': props.canClose ? 'open' : 'open-busy',
    'data-dshmu-subdialog-layer': props.layer,
    'data-dshmu-subdialog-inactive': inactive ? 'true' : 'false',
    onMouseDown: (event: { target?: unknown } | null) => {
      // 只有点在自己这层的遮罩本身（而不是内容）上才关闭；背景那层的遮罩碰不到。
      if (inactive) return;
      if (!event || event.target !== dialogRef.current) return;
      attemptClose();
    },
  }, createElement('div', {
    ref: (element: DialogSurfaceLike | null) => {
      dialogRef.current = element;
      if (element === null) return;
      const doc = typeof document !== 'undefined' ? document : null;
      const active = doc && Object.prototype.hasOwnProperty.call(doc, 'activeElement')
        ? doc.activeElement : null;
      if (restoreRef.current === null && active !== undefined) restoreRef.current = active;
    },
    className: 'dshmu-dialog dshmu-subdialog ' + props.modalClass,
    role: 'dialog',
    'aria-modal': true,
    'aria-labelledby': props.titleId,
    // 0.2.13：没有说明段落就不挂 aria-describedby（悬空引用比少一个引用更糟）。
    ...(props.descId ? { 'aria-describedby': props.descId } : {}),
    tabIndex: -1,
    'data-dshmu-subdialog': props.layer,
    ...(inactive ? { inert: '', 'data-dshmu-dialog-inactive': 'true' } : {}),
    onKeyDown: (event: DialogKeyDownLike) => {
      if (inactive) return;
      dialogKeydown(event, dialogRef.current, props.canClose, attemptClose);
    },
  },
    createElement('div', { className: 'dshmu-update-head' },
      createElement('h4', { id: props.titleId, className: 'dshmu-update-title' }, props.titleText),
      createElement('button', {
        type: 'button',
        className: 'dshmu-update-close dshmu-subdialog-close',
        'data-dshmu-subdialog-action': 'close',
        'aria-label': t('update.subdialogCloseTip'),
        disabled: !props.canClose || inactive,
        onClick: () => attemptClose(),
      }, '×')),
    props.children));
}

/** 0.2.13：宿主机归档路径的展示用文件名（只截最后一段，不拼、不解析、不访问文件系统）。 */
function archiveBaseName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** 0.2.17：失败徽章 tooltip 的 id 前缀（调用方按行给序号，保证一层弹窗内唯一）。 */
const SOURCE_FAIL_TIP_PREFIX = ns + '-source-fail-tip-';

/**
 * 0.2.17：按 canonical sourceValue 找这条已保存来源的失败。
 * 两边都是「已保存来源原文」——failures 的 sourceValue 来自同一份候选队列
 * （sourceCandidatesOf 对已规范化的保存行逐字取值），精确相等即对应；
 * 绝不按显示短名、行序号或响应内容匹配。
 */
function sourceFailureOf(run: SourceCheckRun | null, sourceValue: string): SourceCheckFailure | null {
  if (run === null || run.failures.length === 0) return null;
  for (let index = 0; index < run.failures.length; index += 1) {
    if (run.failures[index].sourceValue === sourceValue) return run.failures[index];
  }
  return null;
}

/**
 * 0.2.17：来源行的显示短名（历史口径）。0.2.19 起行内显示改为 SourceAddress
 * 真实完整地址，本函数不再用于任何渲染，仅为旧断言迁移期保留的兼容出口
 * （纯字符串截取，零解析、零网络）。
 */
function sourceShortName(value: string): string {
  const info = classifyUpdateSource(value);
  if (info.kind === 'repo' && typeof info.repo === 'string' && info.repo !== '') return info.repo;
  const raw = info.value === '' ? value : info.value;
  const cut = raw.split('#')[0];
  const slash = Math.max(cut.lastIndexOf('/'), cut.lastIndexOf('\\'));
  const tail = slash === -1 ? cut : cut.slice(slash + 1);
  return tail === '' ? value : tail;
}

/* ------------------------------------------------------------------ *
 * 0.2.19：来源地址显示（SourceAddress）—— 行内显示真实完整地址，替代短名。
 * 保存行 / 预置行 / 主弹窗失败行共用同一组件，同一口径。
 * ------------------------------------------------------------------ */

/** 中间缩略连接符：U+2026 单一字形，宽度参与可用像素预算测量。 */
const SOURCE_ADDRESS_ELLIPSIS: string = '…';

interface SourceAddressBoxLike {
  clientWidth?: number;
  appendChild?(node: unknown): unknown;
  removeChild?(node: unknown): unknown;
}

interface SourceAddressTextLike {
  scrollWidth?: number;
  animate?(keyframes: unknown, options: unknown): { cancel?(): void } | void;
}

interface SourceAddressMeter {
  measure(text: string): number;
  dispose(): void;
}

/** Unicode 安全分段：grapheme cluster 优先（emoji/组合符号不劈开），退化按码点。 */
const SOURCE_ADDRESS_SEGMENTER: { segment(text: string): Iterable<{ segment: string }> } | null = (() => {
  if (typeof Intl === 'undefined') return null;
  try {
    const intl = Intl as unknown as {
      Segmenter?: new (locale?: string, options?: { granularity?: string })
        => { segment(text: string): Iterable<{ segment: string }> };
    };
    if (typeof intl.Segmenter === 'function') {
      return new intl.Segmenter(undefined, { granularity: 'grapheme' });
    }
  } catch {
    /* 老宿主没有 Intl.Segmenter */
  }
  return null;
})();

function splitSourceAddressClusters(text: string): string[] {
  if (SOURCE_ADDRESS_SEGMENTER !== null) {
    const parts: string[] = [];
    for (const part of SOURCE_ADDRESS_SEGMENTER.segment(text)) parts.push(part.segment);
    if (parts.join('') === text) return parts;
  }
  return Array.from(text);
}

/**
 * 在地址盒的同一字体环境里逐串测量：一次性隐藏 measurer（position:absolute +
 * visibility:hidden + white-space:pre），用完即摘，不留持久 DOM。
 */
function createSourceAddressMeter(box: SourceAddressBoxLike | null): SourceAddressMeter | null {
  if (box === null || typeof box.appendChild !== 'function' || typeof box.removeChild !== 'function') return null;
  const doc = typeof document !== 'undefined' ? document : null;
  if (doc === null || typeof doc.createElement !== 'function') return null;
  type MeasurerNode = { textContent?: string; offsetWidth?: number; style?: { cssText?: string } };
  let node: MeasurerNode | null = null;
  try {
    node = doc.createElement('span') as MeasurerNode;
    if (node.style !== undefined && node.style !== null && typeof node.style.cssText === 'string') {
      node.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:0;top:0;margin:0;padding:0;';
    }
    box.appendChild(node);
  } catch {
    node = null;
  }
  if (node === null) return null;
  return {
    measure(text: string): number {
      if (node === null) return NaN;
      node.textContent = text;
      const width = node.offsetWidth;
      return typeof width === 'number' && isFinite(width) && width >= 0 ? width : NaN;
    },
    dispose(): void {
      if (node === null) return;
      const target = node;
      node = null;
      try { box.removeChild(target); } catch { /* 盒已被卸载 */ }
    },
  };
}

/**
 * 纯函数：给定可用像素宽与逐串测量函数，计算来源地址的静态显示文本。
 * - 放得下：原样显示全文（truncated=false）。
 * - 放不下：按真实可用像素显示「开头…结尾」（truncated=true）；头尾分段只在
 *   Unicode 安全点（grapheme cluster，缺 Intl.Segmenter 时退化为码点）切开，
 *   绝不劈开代理对/组合符号，也不猜固定字符数。
 * - 测量不可用（measure 缺失或返回非有限数）：放弃缩略，原样返回全文 —— 宁可交给
 *   外层 overflow:hidden 裁剪，也不伪造截断。
 * 预算分配（确定性）：对称起点（头尾等段数且放得下的最大值）→ 固定头部二分补满
 * 尾部 → 固定尾部回头扩头部；共三轮二分，O(log n) 次测量。overflowPx = 全文宽
 * 超出可用宽的净溢出量（供走马灯决策用，≤0 表示不溢出）。
 */
function computeSourceAddressFit(
  value: string,
  availablePx: number,
  measure: ((text: string) => number) | null,
): { shown: string; truncated: boolean; overflowPx: number } {
  if (value === '') return { shown: '', truncated: false, overflowPx: 0 };
  if (measure === null || typeof measure !== 'function') return { shown: value, truncated: false, overflowPx: 0 };
  if (!(availablePx > 0) || !isFinite(availablePx)) return { shown: value, truncated: false, overflowPx: 0 };
  const cache = new Map<string, number>();
  const widthOf = (text: string): number => {
    const cached = cache.get(text);
    if (cached !== undefined) return cached;
    const width = measure(text);
    cache.set(text, width);
    return width;
  };
  const fullWidth = widthOf(value);
  if (!isFinite(fullWidth)) return { shown: value, truncated: false, overflowPx: 0 };
  const overflowPx = Math.max(0, fullWidth - availablePx);
  if (overflowPx <= 0) return { shown: value, truncated: false, overflowPx: 0 };
  const clusters = splitSourceAddressClusters(value);
  const prefix = (count: number): string => clusters.slice(0, count).join('');
  const suffix = (count: number): string => clusters.slice(clusters.length - count).join('');
  const ellWidth = widthOf(SOURCE_ADDRESS_ELLIPSIS);
  if (!isFinite(ellWidth) || ellWidth > availablePx) return { shown: value, truncated: false, overflowPx };
  const fits = (headCount: number, tailCount: number): boolean => {
    const total = widthOf(prefix(headCount)) + ellWidth + widthOf(suffix(tailCount));
    return isFinite(total) && total <= availablePx;
  };
  const length = clusters.length;
  let lo = 0;
  let hi = Math.min(length, Math.floor(length / 2));
  let head = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, mid)) { head = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  lo = 0; hi = length;
  let tail = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(head, mid)) { tail = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  lo = 0; hi = length;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, tail)) { head = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  if (head + tail >= length) return { shown: value, truncated: false, overflowPx };
  return { shown: prefix(head) + SOURCE_ADDRESS_ELLIPSIS + suffix(tail), truncated: true, overflowPx };
}

/**
 * 0.2.19：来源地址显示组件（保存行 / 预置行 / 主弹窗失败行共用）。
 *
 * 口径（替代 0.2.17 的「行内只显示短名」）：
 * - 静态：地址盒 flex:1 1 0 + min-width:0 —— 同弹窗同清单内各行同宽、窄屏先缩地址
 *   给动作按钮与红「!」徽章让位；单行严格 no-wrap、可视范围 clip。放得下显示全文；
 *   放不下按实测（本行真实渲染字体）显示「开头…结尾」，宽度不够时退回全文交给裁剪。
 * - 悬停 / 键盘 focus（等价）：只在真的溢出且环境允许动效时，同一宽度的盒内用
 *   Web Animations API 平滑往返滚动显示全文；移开/失焦立即回静态并取消动画。短文本
 *   不动；没有定时器、没有抖动、不算副标题；滚动距离只到真实溢出
 *   （textEl.scrollWidth - boxEl.clientWidth）。
 * - 降级（prefers-reduced-motion 或无 WAAPI）：不动效 —— 盒子内联 overflow-x:auto
 *   可手动滚动，悬停给原生 title 全文；默认动效模式绝不挂 title（避免双份提示）。
 * - 可读性：aria-label 始终是完整地址；dir="ltr"（HTML 默认 bidi 隔离）保证混合方向
 *   地址不被重排劈开。事件处理器不 preventDefault/stopPropagation，不抢输入与动作。
 * - 几何/环境防御：clientWidth/scrollWidth 非有限数一律按「量不了」处理（保持全文）；
 *   ResizeObserver 可用则观察并随卸载断开，不可用退化为 window resize；
 *   document.fonts.ready 只补量一次；全部监听/动画在卸载时回收。
 */
function SourceAddress(props: { value: string }) {
  const value: string = typeof props.value === 'string' ? props.value : '';
  const boxRef = useRef<SourceAddressBoxLike | null>(null);
  const textRef = useRef<SourceAddressTextLike | null>(null);
  const animRef = useRef<{ cancel?(): void } | null>(null);
  const overflowRef = useRef(0);
  const [fitState, setFitState] = useState<{ value: string; shown: string; truncated: boolean } | null>(null);
  const [scrollMode, setScrollMode] = useState(false);
  const [noAnimation, setNoAnimation] = useState(false);
  const [geoTick, setGeoTick] = useState(0);

  const cancelAnim = (): void => {
    const current = animRef.current;
    animRef.current = null;
    if (current !== null && typeof current.cancel === 'function') {
      try { current.cancel(); } catch { /* 动画已被宿主回收 */ }
    }
  };

  /** 实测重排：一次隐藏 measurer、纯读几何，随后一个 setState 批次（无定时器）。 */
  const remeasure = useCallback((): void => {
    const box = boxRef.current;
    const text = textRef.current;
    if (box === null || text === null) return;
    const clientWidth = box.clientWidth;
    if (typeof clientWidth !== 'number' || !isFinite(clientWidth) || clientWidth <= 0) return;
    const meter = createSourceAddressMeter(box);
    if (meter === null) return;
    let fit: { shown: string; truncated: boolean; overflowPx: number };
    try {
      fit = computeSourceAddressFit(value, clientWidth, meter.measure);
    } finally {
      meter.dispose();
    }
    overflowRef.current = fit.overflowPx;
    // 带上计算时的 value：换行/换实例时旧测量自动失效（旧渲染器同型实例共帧也不串）。
    setFitState({ value, shown: fit.shown, truncated: fit.truncated });
    setGeoTick((tick) => tick + 1);
  }, [value]);

  // 挂载/值变化：先量一次；ResizeObserver 可用就持续观察盒子（卸载断开），
  // 不可用退化为 window resize；字体晚到（fonts.ready）只补量一次。
  useEffect(() => {
    remeasure();
    let disposed = false;
    let observer: { observe(target: unknown): void; disconnect(): void } | null = null;
    if (typeof ResizeObserver === 'function' && boxRef.current !== null) {
      try {
        observer = new ResizeObserver(() => { if (disposed !== true) remeasure(); });
        observer.observe(boxRef.current);
      } catch {
        observer = null;
      }
    }
    const win = typeof window !== 'undefined' ? window : null;
    const onWindowResize = (): void => { if (disposed !== true) remeasure(); };
    if (observer === null && win !== null && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', onWindowResize);
    }
    const fonts = typeof document !== 'undefined' && document !== null
      ? (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts : undefined;
    if (fonts !== undefined && fonts !== null && fonts.ready !== undefined && fonts.ready !== null
      && typeof fonts.ready.then === 'function') {
      fonts.ready.then(() => { if (disposed !== true) remeasure(); }, () => { /* 字体失败不重试 */ });
    }
    return () => {
      disposed = true;
      if (observer !== null) { try { observer.disconnect(); } catch { /* 已断开 */ } observer = null; }
      if (win !== null && typeof win.removeEventListener === 'function') {
        win.removeEventListener('resize', onWindowResize);
      }
      cancelAnim();
    };
  }, [remeasure]);

  // 动效降级侦测：prefers-reduced-motion 或环境没有 WAAPI。变化即退出滚动态并取消动画。
  useEffect(() => {
    const text = textRef.current;
    const hasAnimator = text !== null && typeof text.animate === 'function';
    const query = typeof matchMedia === 'function'
      ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    const reduced = (): boolean => {
      try { return query !== null && query.matches === true; } catch { return false; }
    };
    const apply = (): void => { setNoAnimation(reduced() || hasAnimator !== true); };
    apply();
    if (query !== null && typeof (query as { addEventListener?: unknown }).addEventListener === 'function') {
      const listener = (): void => {
        cancelAnim();
        setScrollMode(false);
        apply();
      };
      (query as { addEventListener: (type: string, fn: () => void) => void }).addEventListener('change', listener);
      if (typeof (query as { removeEventListener?: unknown }).removeEventListener === 'function') {
        return () => {
          (query as { removeEventListener: (type: string, fn: () => void) => void })
            .removeEventListener('change', listener);
        };
      }
    }
    return undefined;
  }, []);

  // 滚动态：进入后按真实溢出距离往返滚动（WAAPI 合成器驱动，无 JS 定时器/抖动）。
  useEffect(() => {
    if (scrollMode !== true) return undefined;
    cancelAnim();
    const box = boxRef.current;
    const text = textRef.current;
    if (box === null || text === null) return undefined;
    const scrollWidth = text.scrollWidth;
    const clientWidth = box.clientWidth;
    if (typeof scrollWidth !== 'number' || !isFinite(scrollWidth)
      || typeof clientWidth !== 'number' || !isFinite(clientWidth)) return undefined;
    const distance = Math.max(0, scrollWidth - clientWidth);
    if (distance <= 0 || typeof text.animate !== 'function') return undefined;
    const duration = Math.max(1200, Math.min(Math.round(distance * 30), 15000));
    try {
      const handle = text.animate(
        [{ transform: 'translateX(0px)' }, { transform: 'translateX(-' + String(distance) + 'px)' }],
        { duration, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' },
      );
      animRef.current = handle !== undefined && handle !== null && typeof handle.cancel === 'function' ? handle : null;
    } catch {
      animRef.current = null;
    }
    return () => { cancelAnim(); };
  }, [scrollMode, geoTick, value]);

  const beginReveal = useCallback((): void => {
    if (noAnimation === true) return;
    if (!(overflowRef.current > 0)) return;
    const text = textRef.current;
    if (text === null || typeof text.animate !== 'function') return;
    setScrollMode(true);
  }, [noAnimation]);

  const endReveal = useCallback((): void => { setScrollMode(false); }, []);

  const fitValid = fitState !== null && fitState.value === value;
  const shown: string = scrollMode === true ? value : (fitValid === true ? fitState.shown : value);
  // 截断标记描述「当前可视内容」：滚动态显示的是全文，不算截断。
  const displayTruncated: boolean = scrollMode === true ? false : (fitValid === true ? fitState.truncated : false);
  return createElement('span', {
    className: 'dshmu-source-value dshmu-source-address',
    ref: boxRef,
    tabIndex: 0,
    dir: 'ltr',
    'aria-label': value,
    'data-dshmu-source-address': 'true',
    'data-dshmu-source-address-mode': scrollMode === true ? 'scroll' : 'static',
    'data-dshmu-source-address-truncated': displayTruncated === true ? 'true' : 'false',
    ...(noAnimation === true && value !== '' ? { title: value } : {}),
    ...(noAnimation === true ? { style: { overflowX: 'auto' } } : {}),
    onMouseEnter: beginReveal,
    onMouseLeave: endReveal,
    onFocus: beginReveal,
    onBlur: endReveal,
  }, createElement('span', { className: 'dshmu-source-address-text', ref: textRef }, shown));
}

/**
 * 0.2.17：可复用的行内失败徽章 —— 行右侧一个红「!」按钮。
 * 悬停 / 键盘 focus / 触屏 tap 打开同一段短句（role=tooltip）；title 绝不当唯一实现
 * （这里根本不设 title，避免双份提示）。短句由调用方先用 runFailureText 算好，
 * 本组件零网络、零格式化，绝不出现原始服务器内容或地址原文。
 * 键盘契约：徽章 focus 时 tooltip 打开；Esc 在徽章上按下时只收起 tooltip 并阻止冒泡，
 * 绝不连着关掉子弹窗/主弹窗两层；tooltip 未打开时 Esc 照常冒泡，弹窗契约不受影响。
 * 参数（后续「隐藏管理按钮时的最简失败来源行」直接复用）：
 * - t：词典翻译（只用 update.sourceFailAria 一个键）；
 * - reason：经过 runFailureText 的短原因字符串；
 * - code：可选错误码，只作为 data-dshmu-source-fail 的测试锚点，不进可见文本；
 * - tipId：tooltip 元素 id（SOURCE_FAIL_TIP_PREFIX + 行号）。
 */
function SourceFailBadge(props: {
  t: Translate;
  reason: string;
  code?: string;
  tipId: string;
}) {
  const [open, setOpen] = useState(false);
  const shown = open === true && props.reason !== '';
  return createElement('span', { className: 'dshmu-source-fail-wrap' },
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-source-fail-badge',
      'data-dshmu-source-fail': props.code === undefined ? 'true' : props.code,
      'aria-label': props.t('update.sourceFailAria'),
      'aria-expanded': shown,
      // 只在 tooltip 真正渲染时才挂 aria-describedby：不留悬空引用。
      ...(shown ? { 'aria-describedby': props.tipId } : {}),
      onMouseEnter: () => setOpen(true),
      onMouseLeave: () => setOpen(false),
      onFocus: () => setOpen(true),
      onBlur: () => setOpen(false),
      // 触屏 tap（以及键盘 Enter/Space 触发的 click）：开 ⇄ 关切换。
      onClick: () => setOpen(!open),
      onKeyDown: (event: { key?: string; preventDefault?: () => void; stopPropagation?: () => void }) => {
        if (event.key !== 'Escape' || shown === false) return;
        // 只收起 tooltip：不让这次 Esc 再被任何一层弹窗当成「关闭」。
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        if (typeof event.preventDefault === 'function') event.preventDefault();
        setOpen(false);
      },
    }, '!'),
    ...(shown ? [createElement('span', {
      key: 'tip',
      id: props.tipId,
      role: 'tooltip',
      className: 'dshmu-source-fail-tip',
      'data-dshmu-fail-tip': 'open',
    }, props.reason)] : []));
}

/**
 * 0.2.13：来源管理子弹窗 —— 每行一条已保存地址（目录 / 归档 / 远程 / GitHub 仓库），
 * 行右侧一个「编辑」＋一个「删除」，下面一行「输入框 + 本地浏览 + 添加」。
 *
 * 0.2.13 删掉三处说明性内容（顶部长说明、允许目录内联清单、底部删除说明）；
 * 0.2.17 再删两类重复信息：输入框下的类型/规则长说明（update.sourceHint*，连
 * aria-describedby 一起摘掉，可访问名只留 label）、来源行上的类型标签；
 * 0.2.19 行内显示改为完整地址（SourceAddress）：单行不换行、放不下按实测
 * 「开头…结尾」、悬停/focus 同宽盒内走马灯看全文；某条来源最近一次检查失败时，
 * 行右侧追加红「!」徽章（SourceFailBadge），短原因按需显示。
 * 0.2.20 行外壳拆两层：边框/圆角/内边距移到行内盒 .dshmu-source-row-box（地址+编辑+
 * 动作三列不变），红「!」徽章移出显示框到行右缘 rail；Edit/Remove 因此右移，
 * 其余交互、数据与文案零改动。
 *
 * 0.2.21：唯一事实 = state.sources.items（宿主来源文件；配置默认已随首次迁移并入）。
 * 清单只有一组统一行：**每一条**都是「地址 + 编辑 + 删除」，不再有第二组只读预置清单。
 * 只有读到过（ready）才谈空与计数 —— 真空清单显示空句，读取/保存在途给一行短状态，
 * 读失败给一行短错误，绝不假报「0 条」；GET/PUT 在途或清单未就绪时写动作（添加/
 * 编辑/删除/保存）一律禁用，已显示的旧清单与草稿原样保留、不用占位内容替换。
 * 编辑保存只有宿主确认（回执 null）才收局部编辑框，失败/冲突草稿留值（409 已由
 * controller 重读并对齐 revision，本层绝不按旧 index 把编辑套到新清单的另一行）；
 * 编辑/删除目标一律按「render 时的原地址」绑定（重复地址已被禁止，地址即条目身份）：
 * 保存/删除前先确认同一条仍在原位，并发重读（手改文件/409）把行重排或删除时立即收起
 * 编辑框、草稿放回「添加」输入框并给一行短提示请用户重新选择 —— 绝不按旧 index 盲套、
 * 绝不自动重试；
 * 保存失败按 storage code 给一行短提示（冲突=已重读请重试；不可写=只读；宿主文件
 * 无法解析=这次没有覆盖；其余折叠成一句通用短句，绝不吐详情），也不再出现
 * 「浏览器存储不可用/易失」的旧文案。
 *
 * add/edit/delete/open/close 以及「本地浏览」这一层的开关本身全部零网络：写只经
 * controller 那一条窄 PUT 通道（见 commitSourcesItems）。
 * 允许目录不再内联铺开 —— 要看目录里有什么，得在「本地浏览」那一层对某一条点「列出」（见 SourceBrowseDialog）。
 */
function SourceManagerDialog(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const sources = state.sources;
  const busy = state.phase === 'installing' || state.phase === 'cancelling';
  // 0.2.21：GET（loading）或 PUT（pending）在途 → 一次一笔、禁重复写；清单尚未
  // 一次成功读取（ready=false，含读失败）→ 绝不拿已显示的旧清单编辑或改动。
  const syncBusy = sources.loading === true || sources.pending === true;
  const writeBlocked = busy || syncBusy || sources.ready !== true;
  // 0.2.13：草稿住在控制器状态里，唯一的原因是叠在上面的选择层要能把它回填一次。
  const draft = state.draft;
  const [editing, setEditing] = useState('');
  // 0.2.21 修订：编辑目标绑定（原地址）+「目标被并发改动挪走」的短提示状态。
  const [editTarget, setEditTarget] = useState<string | null>(null);
  const [editLost, setEditLost] = useState(false);
  const editingIndex = state.editingSource;
  const browseOpen = state.subdialog === 'browse';

  /** 目标行已被并发重读挪走/删除：退出编辑、草稿放回「添加」输入框、短提示重新选择。 */
  const abandonEdit = (): void => {
    if (editing !== '') controller.setDraft(editing);
    setEditing('');
    setEditTarget(null);
    setEditLost(true);
    controller.cancelEditSource();
  };

  // 0.2.21 修订：旧 index + 草稿绝不被下一次保存盲套到另一条 —— 并发重读采纳后目标
  // 地址不在原位就立即收起编辑框（幂等守卫；重复地址已被禁止，地址即条目身份）。
  useEffect(() => {
    if (editingIndex === null || editTarget === null) return;
    const fresh = controller.getState().sources;
    if (fresh.items[editingIndex] === editTarget) return;
    abandonEdit();
  });

  const submit = (): void => {
    if (writeBlocked) return;
    // 收下了才清空（清空在 controller.addSource 里做）；被拒时草稿原文留着方便改。
    void controller.addSource(draft);
  };
  const saveEdit = (index: number): void => {
    if (writeBlocked) return;
    // 0.2.21 修订：保存前确认同一条仍在原位（原地址绑定）；目标不在就不提交。
    if (editTarget !== null && controller.getState().sources.items[index] !== editTarget) {
      abandonEdit();
      return;
    }
    // 0.2.21（异步）：只有宿主确认（回执 null）才清局部编辑框；失败/冲突把草稿
    // 原样留在输入框里，用户可对新清单显式重试。
    void (async () => {
      let code: string | null;
      try {
        code = await controller.updateSource(index, editing);
      } catch (_error) {
        code = 'protocol';
      }
      if (code === null) {
        setEditing('');
        setEditTarget(null);
        setEditLost(false);
      }
    })();
  };

  const body: Array<ReturnType<typeof createElement> | null> = [];

  body.push(createElement('div', {
    className: 'dshmu-source-add',
    'data-dshmu-source-block': 'add',
  },
    createElement('label', { className: 'dshmu-update-label', htmlFor: SOURCE_INPUT_ID },
      t('update.sourceLabel')),
    createElement('input', {
      id: SOURCE_INPUT_ID,
      type: 'text',
      className: 'dshmu-update-path dshmu-source-input',
      value: draft,
      placeholder: t('update.sourcePlaceholder'),
      disabled: busy,
      spellCheck: false,
      autoComplete: 'off',
      'aria-expanded': browseOpen,
      'data-dshmu-source': 'draft',
      onChange: (event: { currentTarget: { value: string } }) => controller.setDraft(event.currentTarget.value),
      onKeyDown: (event: { key?: string; preventDefault?: () => void }) => {
        if (event.key !== 'Enter' || writeBlocked) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        submit();
      },
    }),
    // 0.2.13：唯一的浏览入口，夹在输入框与「添加」之间。它只打开选择层，自己什么都不提交。
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-source-browse-btn',
      'data-dshmu-source-action': 'browse',
      'aria-haspopup': 'dialog',
      'aria-expanded': browseOpen,
      disabled: busy,
      onClick: () => {
        if (browseOpen) controller.closeBrowse();
        else controller.openBrowse();
      },
    }, t('update.sourceBrowse')),
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-source-add-btn',
      'data-dshmu-source-action': 'add',
      disabled: writeBlocked,
      onClick: () => submit(),
    }, t('update.sourceAdd'))));
  // 0.2.17：输入框下的类型/规则长说明整块下线 —— 识别只发生在提交那一刻，
  // 平时不向用户重复规则；输入框的无障碍名仍来自上面的 label。

  if (sources.available === true && sources.error !== null) {
    body.push(createElement('p', {
      className: 'dshmu-update-error dshmu-source-error',
      role: 'alert',
      'data-dshmu-source-error': sources.error,
    }, sourceErrorText(sources.error, t)));
  }
  // 0.2.21：最近一次 PUT 失败 → 一行短提示（码在 data 锚点上，正文绝不吐详情）。
  if (sources.saveError !== null) {
    body.push(createElement('p', {
      className: 'dshmu-update-error dshmu-source-error',
      role: 'alert',
      'data-dshmu-source-save-error': sources.saveError,
    }, sourceSaveErrorText(sources.saveError, t)));
  }
  // 0.2.21 修订：编辑目标被并发重读挪走/删除 → 一行短提示（草稿已放回「添加」输入框）。
  if (editLost === true) {
    body.push(createElement('p', {
      className: 'dshmu-update-note',
      role: 'status',
      'data-dshmu-source-edit-lost': 'true',
    }, t('update.sourceEditLost')));
  }
  // 0.2.21：读取/保存在途 → 一行短状态；已显示的旧清单与草稿照旧渲染。
  if (syncBusy) {
    body.push(createElement('p', {
      className: 'dshmu-update-note',
      role: 'status',
      'data-dshmu-source-status': sources.pending === true ? 'saving' : 'reading',
    }, sources.pending === true ? t('update.sourcesSaving') : t('update.sourcesReading')));
  }

  // 0.2.21：只有一组统一行；下面的行循环对**每一条** item 一视同仁。
  if (sources.items.length > 0) {
    const rows: Array<ReturnType<typeof createElement>> = [];
    for (let index = 0; index < sources.items.length; index += 1) {
      const item = sources.items[index];
      const kind = sourceKindOf(item);
      // 0.2.17：这条来源最近一次检查失败 → 行右侧红「!」，短原因按需显示。
      const failure = sourceFailureOf(state.run, item);
      const controls: Array<ReturnType<typeof createElement> | null> = [];
      if (editingIndex === index) {
        controls.push(createElement('input', {
          type: 'text',
          className: 'dshmu-update-path dshmu-source-edit-input',
          // 进入编辑态时预填当前值（本地草稿还没动过时就用行原值）。
          value: editing === '' ? item : editing,
          disabled: writeBlocked,
          spellCheck: false,
          autoComplete: 'off',
          'aria-label': t('update.sourceEditAria', { index: index + 1 }),
          'data-dshmu-source': 'editing',
          'data-dshmu-source-index': String(index),
          onChange: (event: { currentTarget: { value: string } }) => setEditing(event.currentTarget.value),
          onKeyDown: (event: { key?: string; preventDefault?: () => void }) => {
            if (event.key !== 'Enter' || writeBlocked) return;
            if (typeof event.preventDefault === 'function') event.preventDefault();
            saveEdit(index);
          },
        }));
        controls.push(createElement('button', {
          type: 'button',
          className: 'dshmu-refresh dshmu-source-edit-save',
          'data-dshmu-source-action': 'edit-save',
          'data-dshmu-source-index': String(index),
          disabled: writeBlocked,
          onClick: () => saveEdit(index),
        }, t('update.sourceEditSave')));
        controls.push(createElement('button', {
          type: 'button',
          className: 'dshmu-refresh dshmu-source-edit-cancel',
          'data-dshmu-source-action': 'edit-cancel',
          'data-dshmu-source-index': String(index),
          onClick: () => { setEditing(''); setEditTarget(null); controller.cancelEditSource(); },
        }, t('update.sourceEditCancel')));
      } else {
        controls.push(createElement('button', {
          type: 'button',
          className: 'dshmu-refresh dshmu-source-edit',
          'data-dshmu-source-action': 'edit',
          'data-dshmu-source-index': String(index),
          'aria-label': t('update.sourceEditAria', { index: index + 1 }),
          disabled: writeBlocked,
          onClick: () => {
            setEditing(item);
            setEditTarget(item);
            setEditLost(false);
            controller.startEditSource(index);
          },
        }, t('update.sourceEdit')));
        controls.push(createElement('button', {
          type: 'button',
          className: 'dshmu-refresh dshmu-source-delete',
          'data-dshmu-source-action': 'delete',
          'data-dshmu-source-index': String(index),
          'aria-label': t('update.sourceDeleteAria', { index: index + 1 }),
          disabled: writeBlocked,
          onClick: () => {
            if (writeBlocked) return;
            // 0.2.21 修订：删除按 render 时的原地址校验当前清单 —— 行已重排/目标不在
            // 就不删、不自动重试（重新渲染后用户可对新位置显式再点）。这里不动编辑框：
            // 编辑目标的收起/草稿救回由「原地址绑定」的守卫与 effect 负责。
            if (controller.getState().sources.items[index] !== item) return;
            void controller.removeSource(index);
          },
        }, t('update.sourceDelete')));
      }
      // 0.2.20：行外壳两层 —— li 只当稳定两列 grid，边框画在 .dshmu-source-row-box
      // （地址/编辑输入/动作同一三列模板）；红「!」徽章移出显示框，落外层 rail 列。
      rows.push(createElement('li', {
        key: 'source:' + index + ':' + item,
        className: 'dshmu-source-row',
        'data-dshmu-source-row': String(index),
        'data-dshmu-source-kind': kind === null ? 'invalid' : kind,
        'data-dshmu-source-value': item,
        // 0.2.19：编辑态标记 —— 编辑输入占同一地址栏（盒第 1 列），地址盒由 CSS 隐藏，
        // 保存/取消按钮落在 Edit/Delete 固定列；保存/取消逻辑本身一字不动。
        'data-dshmu-source-editing': editingIndex === index ? 'true' : 'false',
      },
        createElement('div', { className: 'dshmu-source-row-box' },
          // 0.2.19：完整地址（SourceAddress）—— 单行不换行、超宽实测中间缩略，
          // 悬停/focus 在同宽盒内走马灯看全文；aria-label 始终是原文。
          createElement(SourceAddress, { value: item }),
          ...controls),
        ...(failure === null ? [] : [createElement(SourceFailBadge, {
          key: 'fail',
          t,
          reason: runFailureText(failure, t),
          code: failure.code,
          tipId: SOURCE_FAIL_TIP_PREFIX + String(index),
        })])));
    }
    body.push(createElement('ul', {
      className: 'dshmu-source-list',
      'data-dshmu-source-list': 'true',
      'data-dshmu-source-count': String(sources.items.length),
      'aria-label': t('update.sourcesListAria'),
    }, rows));
  } else if (syncBusy) {
    // 在读/在存：上面已有短状态行 —— 这里绝不渲染「0 条」假空。
  } else if (sources.ready === true) {
    // 读到过且真是空清单：这是真实的空，才显示空句。
    body.push(createElement('p', {
      className: 'dshmu-update-note dshmu-source-empty',
      'data-dshmu-source-count': '0',
    }, t('update.sourcesEmpty')));
  }
  // 其余（从未读到 / 读失败）：错误行已如实显示 —— 绝不假报「0 条」。

  // 0.2.21：计数行只在读到过（ready）时渲染 —— 没读到就绝不画「0 / 20 条」。
  if (sources.ready === true) {
    body.push(createElement('p', {
      className: 'dshmu-update-note dshmu-source-count',
      'data-dshmu-source-count': String(sources.items.length),
      'data-dshmu-source-max': String(SOURCE_MAX_ITEMS),
    }, t('update.sourcesCount', { count: sources.items.length, max: SOURCE_MAX_ITEMS })));
  }
  if (sources.truncated) {
    body.push(createElement('p', { className: 'dshmu-update-note', role: 'status' },
      t('update.sourcesTruncated', { max: SOURCE_MAX_ITEMS })));
  }
  if (sources.dropped > 0) {
    // 只报数量：被丢弃的存储原文绝不进 DOM。
    body.push(createElement('p', {
      className: 'dshmu-update-note',
      role: 'status',
      'data-dshmu-source-dropped': String(sources.dropped),
    }, t('update.sourcesDropped', { count: sources.dropped })));
  }
  if (sources.available !== true) {
    body.push(createElement('p', {
      className: 'dshmu-update-note',
      role: 'status',
      'data-dshmu-source-available': 'false',
    }, t('update.sourcesChannelUnavailable')));
  }
  body.push(createElement('div', { className: 'dshmu-update-actions' },
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-source-done',
      'data-dshmu-source-action': 'done',
      onClick: () => controller.closeSources(),
    }, t('update.sourcesDone'))));

  return createElement(SubDialogSurface, {
    t,
    modalClass: 'dshmu-source-manager',
    layer: 'sources',
    titleId: SOURCE_MANAGER_TITLE_ID,
    titleText: t('update.sourcesTitle'),
    // 0.2.13：顶部说明段落整块删除，这一层不再挂 aria-describedby（0.2.11 主弹窗同处理）。
    inactive: browseOpen,
    canClose: !busy,
    onClose: () => controller.closeSources(),
    children: body,
  });
}

/**
 * 0.2.13：「本地浏览」层 —— 在 DSH 宿主机上挑一条已经校验过的归档，
 * 然后**只回填**进来源管理那个输入框；添加仍然是用户自己的那一次点击。
 *
 * 这一层的边界（与 Host 的显式发现口径一字对齐，没留任何「方便」的口子）：
 * - 候选目录只来自不扫描的元数据 allowedRoots；界面上没有任意路径输入，也没有文件树；
 * - 打开这一层零请求：不列目录、不 stat、不预取；
 * - 只有对某一行点「列出」才发那一笔既有的 GET local-update/versions?dir=<该目录>；
 *   一次一笔、迟到丢弃、不重试、不排定时器；不在 allowedRoots 里的路径在本地就被拒掉；
 * - 列出的行是 Host 已经逐个校验过的本包归档（path/spec/name/version 全部来自 Host 回执）；
 * - 「选用」= 只写草稿；这里永不 addSource、永不 preview、永不安装，也永不上传任何文件；
 * - 关闭/Esc：草稿一字不改，焦点归还给打开它的「本地浏览」按钮。
 */
function SourceBrowseDialog(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const busy = state.phase === 'installing' || state.phase === 'cancelling';
  const browse = state.browse;
  const metaInfo = state.metadata === null || state.metadata === undefined
    ? null : state.metadata.info;
  const roots = metaInfo !== null && Array.isArray(metaInfo.allowedRoots)
    ? metaInfo.allowedRoots : [];

  const body: Array<ReturnType<typeof createElement> | null> = [];
  body.push(createElement('p', {
    id: SOURCE_BROWSE_DESC_ID,
    className: 'dshmu-update-hint',
  }, t('update.browseDesc')));

  if (roots.length === 0) {
    // 没有允许的目录可列：这是 Host 的事实，不是本页的错误，更不是「扫一次就有了」。
    const channel = state.metadata;
    const unavailable = channel !== null && channel !== undefined && channel.status === 'error';
    body.push(createElement('p', {
      className: 'dshmu-update-empty dshmu-browse-empty',
      role: 'status',
      'data-dshmu-browse-roots': '0',
      'data-dshmu-browse-metadata': unavailable ? 'error'
        : (channel === null || channel === undefined ? 'none' : channel.status),
    }, unavailable ? t('update.metadataUnavailable') : t('update.browseNoRoots')));
  } else {
    const items: Array<ReturnType<typeof createElement>> = [];
    for (let index = 0; index < roots.length; index += 1) {
      const root = roots[index];
      const active = browse.root === root.path;
      items.push(createElement('li', {
        key: 'root:' + root.path,
        className: 'dshmu-browse-row',
        'data-dshmu-browse-root': root.path,
        'data-dshmu-suggest-origin': root.origin,
        'data-dshmu-browse-active': active ? 'true' : 'false',
      },
        createElement('span', { className: 'dshmu-source-value', title: root.path }, root.path),
        createElement('span', { className: 'dshmu-suggest-origin' },
          t('update.suggestOrigin.' + root.origin)),
        createElement('button', {
          type: 'button',
          className: 'dshmu-refresh dshmu-browse-list',
          'data-dshmu-browse-action': 'list',
          'data-dshmu-browse-value': root.path,
          disabled: busy || browse.status === 'loading',
          'aria-label': t('update.browseListAria', { path: root.path }),
          onClick: () => { controller.listBrowseRoot(root.path); },
        }, t('update.browseList'))));
    }
    body.push(createElement('ul', {
      className: 'dshmu-browse-roots',
      'data-dshmu-browse-roots': String(roots.length),
      'aria-label': t('update.browseRootsAria'),
    }, items));
  }

  // 下面这一块只服务「刚点过列出的那一个目录」；没列过就彻底空着，不预先占任何数据。
  if (browse.status !== 'idle' && browse.root !== '') {
    body.push(createElement('p', {
      className: 'dshmu-browse-target',
      role: 'status',
      'data-dshmu-browse-status': browse.status,
      'data-dshmu-browse-dir': browse.root,
    }, browse.status === 'loading'
      ? t('update.browseLoading', { path: browse.root })
      : t('update.browseListed', { path: browse.root })));
    if (browse.status === 'error' && browse.error !== null) {
      body.push(createElement('p', {
        className: 'dshmu-update-error dshmu-browse-error',
        role: 'alert',
        'data-dshmu-browse-error': browse.error.code,
      }, versionsErrorText(browse.error, t)));
    }
    if (browse.reason === 'disabled') {
      body.push(createElement('p', {
        className: 'dshmu-update-note dshmu-browse-disabled',
        role: 'status',
        'data-dshmu-browse-reason': 'disabled',
      }, t('update.listFailedDisabled')));
    }
    if (browse.status === 'ready') {
      if (browse.rows.length === 0) {
        body.push(createElement('p', {
          className: 'dshmu-update-empty dshmu-browse-none',
          role: 'status',
          'data-dshmu-browse-rows': '0',
        }, t('update.browseNone')));
      } else {
        const rows: Array<ReturnType<typeof createElement>> = [];
        for (let index = 0; index < browse.rows.length; index += 1) {
          const row = browse.rows[index];
          rows.push(createElement('li', {
            key: 'archive:' + row.path,
            className: 'dshmu-browse-file',
            'data-dshmu-browse-file': row.path,
            'data-dshmu-browse-version': row.version,
          },
            createElement('span', { className: 'dshmu-browse-file-name', title: row.path },
              archiveBaseName(row.path)),
            createElement('button', {
              type: 'button',
              className: 'dshmu-refresh dshmu-browse-choose',
              'data-dshmu-browse-action': 'choose',
              'data-dshmu-browse-value': row.path,
              disabled: busy,
              'aria-label': t('update.browseChooseAria', { path: row.path }),
              onClick: () => { controller.useBrowseArchive(row.path); },
            }, t('update.browseChoose'))));
        }
        body.push(createElement('ul', {
          className: 'dshmu-browse-files',
          'data-dshmu-browse-rows': String(browse.rows.length),
          'aria-label': t('update.browseFilesAria'),
        }, rows));
      }
      if (browse.truncated === true) {
        body.push(createElement('p', {
          className: 'dshmu-update-note',
          role: 'status',
          'data-dshmu-browse-truncated': 'true',
        }, t('update.versionsTruncated')));
      }
      if (browse.dropped > 0) {
        // 只报数量：被丢掉的原始内容绝不进 DOM。
        body.push(createElement('p', {
          className: 'dshmu-update-note',
          role: 'status',
          'data-dshmu-browse-dropped': String(browse.dropped),
        }, t('update.versionsDropped', { count: browse.dropped })));
      }
      body.push(createElement('p', {
        className: 'dshmu-update-hint dshmu-browse-fillnote',
        role: 'status',
        'data-dshmu-browse-fill': 'draft-only',
      }, t('update.browseFillNote')));
    }
  }

  body.push(createElement('div', { className: 'dshmu-update-actions' },
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-browse-cancel',
      'data-dshmu-browse-action': 'cancel',
      onClick: () => controller.closeBrowse(),
    }, t('update.browseCancel'))));

  return createElement(SubDialogSurface, {
    t,
    modalClass: 'dshmu-source-browse',
    layer: 'browse',
    titleId: SOURCE_BROWSE_TITLE_ID,
    titleText: t('update.browseTitle'),
    descId: SOURCE_BROWSE_DESC_ID,
    canClose: !busy,
    onClose: () => controller.closeBrowse(),
    children: body,
  });
}

/**
 * 0.2.10：确认本地更新的独立子弹窗。内容仍是 0.2.2 起那份 Host 权威回执
 * （name/version/spec），绝不回显用户输入的地址原文；安装 RPC 只在
 * 「确认更新」之后收到那份经校验的本机 spec。关闭这一层 = 放弃这次确认。
 */
function UpdateConfirmDialog(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const preview = state.preview;
  if (preview === null) return null;
  const busy = state.phase === 'installing' || state.phase === 'cancelling';
  const body: Array<ReturnType<typeof createElement> | null> = [];
  // 0.2.13：仓库通道的确认区多两行身份（repo@tag 与校验和依据），仍然只显示 Host 的回执，
  // 绝不回显用户输入的原始串，也绝不因为「确认」两个字之外再多做一次请求。
  const repoSource = preview.origin === 'repo' && preview.repoSource !== undefined
    ? preview.repoSource : null;
  body.push(createElement('div', {
    className: 'dshmu-update-preview',
    'data-dshmu-origin': preview.origin === 'remote' ? 'remote'
      : (preview.origin === 'repo' ? 'repo' : 'local'),
    ...(repoSource === null ? {} : { 'data-dshmu-repo-preview': repoSource.repo + '@' + repoSource.tag }),
  },
    createElement('dl', null,
      createElement('dt', null, t('update.name')), createElement('dd', null, preview.name),
      createElement('dt', null, t('update.version')), createElement('dd', null, preview.version),
      createElement('dt', null, t('update.spec')), createElement('dd', { className: 'dshmu-update-spec' }, preview.spec),
      ...(repoSource === null ? [] : [
        createElement('dt', { key: 'repo' }, t('update.confirmRepo')),
        createElement('dd', { key: 'repoValue', className: 'dshmu-update-repo' },
          repoSource.repo + '@' + repoSource.tag),
        ...(preview.digest === undefined ? [] : [
          createElement('dt', { key: 'digest' }, t('update.confirmDigest')),
          createElement('dd', {
            key: 'digestValue',
            className: 'dshmu-update-digest',
            'data-dshmu-digest-basis': preview.digest.basis,
          }, preview.digest.computed + ' (' + preview.digest.basis + ')'),
        ]),
      ])),
    createElement('p', {
      id: SUBDIALOG_DESC_ID,
      className: 'dshmu-update-hint',
      'data-dshmu-confirm-target': preview.version,
    }, t('update.confirmHint')),
    createElement('p', { className: 'dshmu-update-note' }, t('update.specHint')),
    createElement('p', { className: 'dshmu-update-note' }, t('update.previewTOCTOU'))));
  if (preview.origin === 'remote') {
    body.push(createElement('p', { className: 'dshmu-update-note', role: 'status' }, t('update.rowOriginRemote')));
  }
  body.push(createElement('div', { className: 'dshmu-update-actions' },
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-update-confirm',
      'data-dshmu-confirm-action': 'install',
      disabled: busy,
      onClick: () => { void controller.confirm(); },
    }, t('update.confirm')),
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-update-decline',
      'data-dshmu-confirm-action': 'back',
      disabled: busy,
      onClick: () => controller.edit(),
    }, t('update.back'))));
  return createElement(SubDialogSurface, {
    t,
    modalClass: 'dshmu-update-confirm-dialog',
    layer: 'confirm',
    titleId: SUBDIALOG_TITLE_ID,
    titleText: t('update.confirmTitle'),
    descId: SUBDIALOG_DESC_ID,
    canClose: !busy,
    onClose: () => controller.edit(),
    children: body,
  });
}

/**
 * 0.2.10：官方回滚说明的独立子弹窗。纯文案 + 一个「知道了」：
 * 这里没有预览、没有 RPC、没有降级，也不填任何路径。
 */
function UpdateRollbackDialog(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const rollback = state.rollback;
  if (rollback === null) return null;
  const busy = state.phase === 'installing' || state.phase === 'cancelling';
  const body: Array<ReturnType<typeof createElement> | null> = [];
  body.push(createElement('div', {
    className: 'dshmu-update-rollback',
    role: 'status',
    'aria-live': 'polite',
    'data-dshmu-rollback-version': rollback.version,
  },
    createElement('p', { className: 'dshmu-update-rollback-body', id: SUBDIALOG_DESC_ID }, t('update.rollbackBody')),
    createElement('p', { className: 'dshmu-update-rollback-target' },
      t('update.rollbackTarget', { version: rollback.version })),
    createElement('p', { className: 'dshmu-update-rollback-path dshmu-update-file' }, rollback.path),
    createElement('p', { className: 'dshmu-update-rollback-step' }, t('update.rollbackStepRemove')),
    createElement('p', { className: 'dshmu-update-rollback-step' }, t('update.rollbackStepAdd', { path: rollback.path })),
    createElement('p', { className: 'dshmu-update-rollback-step' }, t('update.rollbackFlow'))));
  body.push(createElement('div', { className: 'dshmu-update-actions' },
    createElement('button', {
      type: 'button',
      className: 'dshmu-refresh dshmu-update-rollback-dismiss',
      'data-dshmu-rollback-action': 'dismiss',
      disabled: busy,
      onClick: () => controller.dismissRollback(),
    }, t('update.rollbackDismiss'))));
  return createElement(SubDialogSurface, {
    t,
    modalClass: 'dshmu-update-rollback-dialog',
    layer: 'rollback',
    titleId: SUBDIALOG_TITLE_ID,
    titleText: t('update.rollbackTitle'),
    descId: SUBDIALOG_DESC_ID,
    canClose: !busy,
    onClose: () => controller.dismissRollback(),
    children: body,
  });
}

/**
 * 0.2.7：真正的模态弹窗 —— DSH 官方 `shell.overlay` 槽里的一份条目。
 * role=dialog + aria-modal + aria-labelledby/aria-describedby + 遮罩 +
 * 打开时接管焦点、关闭时归还 + Tab 圈定 + Esc 关闭（安装/取消中不响应）。
 * 0.2.10：它同时是「背景层」—— 子弹窗打开期间自己 inert，
 * 键盘与遮罩点击都不再作用于这一层，主列表保持挂载（滚动位置与行不重建）。
 */
function LocalUpdateDialog(props: {
  t: Translate;
  state: LocalUpdateState;
  controller: LocalUpdateController;
}) {
  const { t, state, controller } = props;
  const dialogRef = useRef<DialogSurfaceLike | null>(null);
  const restoreRef = useRef<unknown>(null);
  const installing = state.phase === 'installing' || state.phase === 'cancelling';
  // 0.2.10：此刻是否有子弹窗叠在上面（来源管理 / 确认 / 回滚）。
  const layered = state.subdialog !== null || state.sourceManagerOpen === true;

  useEffect(() => {
    // 挂载即接管焦点，卸载（关闭弹窗）即归还给打开它的那个元素。
    const container = dialogRef.current;
    if (container && typeof container.focus === 'function') {
      try {
        container.focus();
      } catch (_error) {
        /* 没有布局的测试环境里 focus 可能是空的。 */
      }
    }
    // 0.2.11：挂载**不**读任何目录列表、**不**问 latest；只补一次不扫描的元数据。
    if (typeof controller.loadMetadata === 'function') void controller.loadMetadata();
    return () => {
      const previous = restoreRef.current as { focus?: () => void } | null;
      restoreRef.current = null;
      if (previous && typeof previous.focus === 'function') {
        try {
          previous.focus();
        } catch (_error) {
          /* 归还失败不影响任何数据。 */
        }
      }
    };
  }, []);

  const close = (): void => { controller.close(); };

  const body: Array<ReturnType<typeof createElement> | null> = [];

  // 0.2.11：弹窗顶部那段说明性大段落（update.dialogDesc）整块删除，
  // aria-describedby 随之去掉 —— 标题已经说明这是「本地更新」，剩下的都是可操作控件。
  // 确认区与回滚说明仍是叠在这一层之上的独立子弹窗；这里只剩版本表 + 面板与页脚。
  body.push(createElement(LocalVersionsList, { t, state, controller }));
  body.push(createElement(LocalUpdatePanel, { t, state, controller }));

  const nodes: Array<ReturnType<typeof createElement> | null> = [
    createElement('div', {
      key: 'main-dialog',
      className: 'dshmu-dialog-backdrop dshmu-dialog-backdrop--main',
      'data-dshmu-dialog-state': 'open',
      'data-dshmu-dialog-layered': layered ? 'true' : 'false',
      onMouseDown: (event: { target?: unknown } | null) => {
        // 只有点在遮罩本身（而不是弹窗内容）上才关闭；安装/取消中不响应；
        // 0.2.10：子弹窗在上面时背景那层的点击根本到这儿也不该生效。
        if (layered || installing) return;
        if (!event || event.target !== dialogRef.current) return;
        close();
      },
    }, createElement('div', {
      ref: (element: DialogSurfaceLike | null) => {
        dialogRef.current = element;
        if (element === null) return;
        const doc = typeof document !== 'undefined' ? document : null;
        const active = doc && Object.prototype.hasOwnProperty.call(doc, 'activeElement')
          ? doc.activeElement : null;
        if (restoreRef.current === null && active !== undefined) restoreRef.current = active;
      },
      className: 'dshmu-dialog',
      role: 'dialog',
      'aria-modal': true,
      'aria-labelledby': UPDATE_TITLE_ID,
      // 0.2.11：不再有 aria-describedby —— 指向的说明段落已随「重复解释块」一起删除。
      'data-dshmu-dialog-explanatory': 'false',
      tabIndex: -1,
      // 0.2.10：背景层在子弹窗期间不可交互（inert 也把它移出 Tab 顺序）。
      ...(layered ? { inert: '', 'data-dshmu-dialog-inactive': 'true' } : {}),
      onKeyDown: (event: DialogKeyDownLike) => {
        if (layered) return;
        dialogKeydown(event, dialogRef.current, !installing, close);
      },
    },
      createElement('div', { className: 'dshmu-update-head' },
        createElement('h3', { id: UPDATE_TITLE_ID, className: 'dshmu-update-title' }, t('update.title')),
        createElement('button', {
          type: 'button',
          className: 'dshmu-update-close',
          'aria-label': t('update.closeTip'),
          disabled: installing || layered,
          onClick: () => close(),
        }, '×')),
      body)),
  ];

  // 0.2.13：'browse' 是叠在来源管理**之上**的一层，所以来源管理保持挂载（草稿、
  // 已列出的那一页都在），只是随之 inert；其余三层各自独占顶层。
  if (state.subdialog === 'sources' || state.subdialog === 'browse') {
    nodes.push(createElement(SourceManagerDialog, { key: 'sources', t, state, controller }));
  }
  if (state.subdialog === 'browse') {
    nodes.push(createElement(SourceBrowseDialog, { key: 'browse', t, state, controller }));
  } else if (state.subdialog === 'confirm') {
    nodes.push(createElement(UpdateConfirmDialog, { key: 'confirm', t, state, controller }));
  } else if (state.subdialog === 'rollback') {
    nodes.push(createElement(UpdateRollbackDialog, { key: 'rollback', t, state, controller }));
  }

  // display:contents 的薄层：不生成盒子，所以既不影响滚动容器不变量，
  // 也让子弹窗与主弹窗成为同一覆盖层条目里的兄弟节点（子弹窗画在后面 = 在上层）。
  // 0.2.18 修复：scope class（namespace+'-updater-scope'）此前只存在于注入 CSS、从未挂上
  // DOM —— `.scope.dshmu-dialog-layer` 复合根选择器与 `.scope …` 后代限定全部落空，
  // 弹窗整层无样式。把它挂到这个主弹窗与来源/浏览/确认/回滚层共用的根上即修复；
  // scoped CSS、样式布局与全部 data-dshmu-* 标记保持不变。
  return createElement('div', {
    className: 'dshmu-dialog-layer ' + UPD_SCOPE_CLASS,
    'data-dshmu-dialog-layer': state.subdialog === null ? 'main' : state.subdialog,
    // 0.2.13：来源管理 + 选择层同时在场时，这一处说真话（层容器是 display:contents，无副作用）。
    'data-dshmu-dialog-stacked': state.subdialog === 'browse' ? 'true' : 'false',
  }, nodes);
}

interface LocalUpdateOverlayProps {
  t?: Translate;
  localUpdate?: LocalUpdateController;
  [key: string]: unknown;
}

/**
 * 0.2.7：`shell.overlay` 槽里的唯一入口。未打开时不渲染任何节点，
 * 因此既不影响统计页布局，也不给 Tab 顺序添砖；打开时它是模态弹窗。
 */
function LocalUpdateOverlay(props: LocalUpdateOverlayProps) {
  const t: Translate = props && props.t ? props.t : dictionaryTranslate;
  const controller = props ? props.localUpdate : undefined;
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!controller) return undefined;
    return controller.subscribe(() => setTick((value) => value + 1));
  }, [controller]);

  if (!controller) return null;
  const state = controller.getState();
  if (!state || !state.open) return null;
  return createElement(LocalUpdateDialog, { t, state, controller });
}

  /* ------------------------------------------------------------------ *
   * 样式：本实例的样式表。update CSS 组从原 STYLE_TEXT 机械迁入（字符串逐字节保留），
   * 注入时统一限定到本实例 scope class 之下 —— 各实例根/作用域相互隔离，不向全局泄漏；
   * DOM 类名与 data-dshmu-* 标记不变。弹层不在 .dshmu-shell 内，所以再带一份
   * 限定在本实例下的 .dshmu-refresh 控件样式拷贝（原 6989–6993 的 refresh 部分）。
   * ------------------------------------------------------------------ */

  /** 所有 updater 规则的限定前缀选择器；.dshmu-dialog-layer 挂在实例根上，用复合选择器。 */
  const UPD_SCOPE_SELF_SELECTORS: string[] = ['.dshmu-dialog-layer'];

  function scopeUpdaterStyleRules(rules: string[], scopeClass: string): string {
    const out: string[] = [];
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules[index];
      const brace = rule.indexOf('{');
      if (brace === -1) { out.push(rule); continue; }
      const selectors = rule.slice(0, brace).split(',');
      const body = rule.slice(brace);
      const parts: string[] = [];
      for (let selectorIndex = 0; selectorIndex < selectors.length; selectorIndex += 1) {
        const raw = selectors[selectorIndex].trim();
        if (raw === '') continue;
        if (UPD_SCOPE_SELF_SELECTORS.indexOf(raw) !== -1) {
          parts.push('.' + scopeClass + raw);
        } else {
          parts.push('.' + scopeClass + ' ' + raw);
        }
      }
      out.push(parts.join(', ') + body);
    }
    return out.join('\n');
  }

  interface StyleElement {
    id: string;
    setAttribute?(name: string, value: string): void;
    remove?(): void;
  }


  const UPD_STYLE_RULES: string[] = [
  '.dshmu-update-panel{margin:0 0 14px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,#d0d3d9);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-layer-1,transparent);}',
  '.dshmu-update-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;}',
  '.dshmu-update-title{margin:0;font-size:14px;font-weight:600;}',
  '.dshmu-update-close{border:0;background:transparent;color:inherit;font:inherit;font-size:18px;line-height:1;padding:2px 6px;border-radius:var(--dsw-radius-sm,6px);cursor:pointer;}',
  '.dshmu-update-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));}',
  '.dshmu-update-close:disabled{opacity:.55;cursor:default;}',
  '.dshmu-update-close:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px;}',
  '.dshmu-update-hint{margin:0 0 8px;color:var(--dsw-alias-label-secondary,#5c6166);font-size:12px;}',
  '.dshmu-update-label{display:block;margin-bottom:4px;color:var(--dsw-alias-label-secondary,#5c6166);font-size:12px;}',
  '.dshmu-update-path{display:block;width:100%;box-sizing:border-box;font:inherit;font-size:13px;padding:5px 9px;border:1px solid var(--dsw-alias-border-l2,#d0d3d9);border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;}',
  '.dshmu-update-path:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px;}',
  /* 0.2.6：新版检查的两处轻量提示。页眉徽章极小、不抢行；面板区块排在路径输入框之后。 */
  // 0.2.11：.dshmu-update-latest* 一族随 latest 通道删除（不再有第二处检查入口）。
  '.dshmu-update-empty{margin:6px 0 0;font-size:13px;color:var(--dsw-alias-label-secondary,#5c6166);}',
  /* 0.2.7：真弹窗（官方 shell.overlay 槽）+ 本机版本列表 + 折叠的路径设置。
   * 弹窗在 position:fixed 的覆盖层里，超高内容用简写 overflow:auto 兜住；
   * 尺寸一律用百分比（不用 vh/vw：0.2.5 的「无视口单位」不变量继续成立），
   * 页面的竖向滚动容器仍然只有 .dshmu-shell 一个（overflow-y:auto 只出现一次）。 */
  '.dshmu-dialog-backdrop{position:fixed;inset:0;z-index:60;box-sizing:border-box;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,18,25,.44);}',
  '.dshmu-dialog{box-sizing:border-box;width:100%;max-width:760px;max-height:100%;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:16px 18px;border:1px solid var(--dsw-alias-border-l2,#d0d3d9);border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2329);box-shadow:0 14px 34px rgba(0,0,0,.26);outline:none;}',
  '.dshmu-dialog:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:2px;}',
  '.dshmu-dialog .dshmu-update-head{margin-bottom:0;}',
  '.dshmu-dialog .dshmu-update-panel{display:flex;flex-direction:column;gap:2px;margin:0;padding:10px 0 0;border:0;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));border-radius:0;background:transparent;}',
  '.dshmu-update-versions-block{display:flex;flex-direction:column;gap:6px;}',
  '.dshmu-update-versions-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;}',
  '.dshmu-update-versions-title{margin:0;font-size:13px;font-weight:600;}',
  '.dshmu-update-current-version{margin:0;font-size:12px;color:var(--dsw-alias-label-caption,#8a9099);font-variant-numeric:tabular-nums;}',
  '.dshmu-update-versions-detail{margin:0;font-size:12px;color:var(--dsw-alias-label-danger,#b3261e);}',
  '.dshmu-update-versions{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums;}',
  '.dshmu-update-versions th{text-align:left;font-weight:500;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6166);padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l3,#b6bac1);white-space:nowrap;}',
  '.dshmu-update-versions td{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));vertical-align:top;}',
  '.dshmu-update-versions tbody tr:last-child td{border-bottom:none;}',
  '.dshmu-update-version-row.is-selected td{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));}',
  '.dshmu-update-version{font-weight:600;white-space:nowrap;}',
  '.dshmu-update-flag{white-space:nowrap;color:var(--dsw-alias-label-secondary,#5c6166);}',
  '.dshmu-update-flag[data-dshmu-status="newer"]{color:var(--dsw-alias-label-success,#1a7f37);}',
  '.dshmu-update-flag[data-dshmu-status="current"]{color:var(--dsw-alias-label-primary,#1f2329);}',
  '.dshmu-update-flag[data-dshmu-status="older"]{color:var(--dsw-alias-label-caption,#8a9099);}',
  '.dshmu-update-file{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--dsw-alias-label-caption,#8a9099);word-break:break-all;}',
  '.dshmu-update-versions th.dshmu-update-action,.dshmu-update-versions td.dshmu-update-action{text-align:right;white-space:nowrap;width:1%;}',
  '.dshmu-update-rollback{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px dashed var(--dsw-alias-border-l3,#b6bac1);border-radius:var(--dsw-radius-md,10px);}',
  '.dshmu-update-rollback-title{margin:0;font-size:13px;font-weight:600;}',
  '.dshmu-update-rollback-body{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6166);}',
  '.dshmu-update-rollback-target{margin:0;font-size:12px;}',
  '.dshmu-update-rollback-dismiss{align-self:flex-start;}',
  '.dshmu-update-status,.dshmu-update-success,.dshmu-update-note,.dshmu-update-error,.dshmu-update-log{margin:8px 0 0;font-size:13px;}',
  '.dshmu-update-success{color:var(--dsw-alias-label-success,#1a7f37);}',
  '.dshmu-update-error{color:var(--dsw-alias-label-danger,#b3261e);}',
  '.dshmu-update-note{color:var(--dsw-alias-label-secondary,#5c6166);font-size:12px;}',
  '.dshmu-update-log{color:var(--dsw-alias-label-caption,#8a9099);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all;}',
  '.dshmu-update-preview{margin-top:8px;}',
  '.dshmu-update-confirm-title{margin:0 0 6px;font-size:13px;font-weight:600;}',
  '.dshmu-update-preview dl{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:0;font-size:13px;}',
  '.dshmu-update-preview dt{color:var(--dsw-alias-label-secondary,#5c6166);}',
  '.dshmu-update-preview dd{margin:0;word-break:break-all;}',
  '.dshmu-update-spec{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;}',
  '.dshmu-update-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;}',
  /* 0.2.10：弹窗页脚（右侧相邻两按钮）+ 独立子弹窗层 + 来源管理列表。
   * 子弹窗仍然只用 overflow:auto 简写与百分比尺寸：0.2.5 的「.dshmu-shell 是页面唯一
   * 竖向滚动容器、无视口单位」两条不变量继续成立（这里没有第二个 overflow-y:auto）。 */
  '.dshmu-update-footer{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));padding-top:10px;margin-top:10px;}',
  '.dshmu-update-sources,.dshmu-update-run{flex:none;}',
  '.dshmu-update-run:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px;}',
  '.dshmu-update-run-block{display:flex;flex-direction:column;gap:2px;margin-top:8px;}',
  '.dshmu-dialog-layer{display:contents;}',
  '.dshmu-subdialog-backdrop{position:fixed;inset:0;z-index:70;box-sizing:border-box;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,18,25,.34);}',
  '.dshmu-subdialog{max-width:600px;gap:8px;padding:14px 16px;}',
  '.dshmu-update-run-progress,.dshmu-update-run-summary,.dshmu-update-run-merged,.dshmu-update-run-note{margin:6px 0 0;font-size:12px;}',
  '.dshmu-update-run-summary{font-size:13px;color:var(--dsw-alias-label-primary,#1f2329);}',
  '.dshmu-update-run-note{color:var(--dsw-alias-label-caption,#8a9099);}',
  '.dshmu-source-manager{max-width:640px;}',
  '.dshmu-source-add{display:flex;gap:6px;align-items:flex-end;flex-wrap:wrap;}',
  '.dshmu-source-add>.dshmu-update-label{flex:0 0 100%;margin-bottom:0;}',
  '.dshmu-source-input{flex:1 1 240px;min-width:0;}',
  '.dshmu-source-add-btn{flex:none;}',
  // 0.2.19：两组来源清单共用 scrollbar-gutter:stable —— 有无滚动条时内容宽一致，
  // 保存行与预置行的地址栏起止才真正同宽。
  '.dshmu-source-list{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:4px;max-height:44%;overflow:auto;scrollbar-gutter:stable;}',
  // 0.2.20：来源行外壳拆两层 —— li 不再画边框，只当稳定两列 grid（内框 1fr + 20px 框外
  // 徽章 rail，4px gap）；边框/圆角/内边距全部移到 .dshmu-source-row-box，盒内沿用同一组
  // 三列（地址 minmax(0,1fr) + 固定 Edit/Delete 列）。保存/编辑/预置/带「!」行全部同模板：
  // 缺按钮/缺徽章的格子留空（不渲染假按钮），地址栏起止同宽、窄屏只缩地址列；盒右 padding
  // 由 8px 收到 4px、徽章与盒的间隔由 8px 收到 4px，让出的宽度换 Edit/Remove 整体右移
  // （0.2.19 wide 实测 Edit x751 / Remove x825 → 各右移 8px），红「!」徽章从此在显示框外。
  // 行内按钮收窄 padding 以适配固定窄列（zh/en 都放得下）。
  '.dshmu-source-row{display:grid;grid-template-columns:minmax(0,1fr) 20px;gap:4px;align-items:center;}',
  '.dshmu-source-row-box{display:grid;grid-template-columns:minmax(0,1fr) 66px 66px;gap:8px;align-items:center;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));border-radius:var(--dsw-radius-sm,6px);padding:4px 4px 4px 8px;}',
  '.dshmu-source-row-box>.dshmu-refresh{padding:4px 6px;}',
  '.dshmu-source-value{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6166);word-break:break-all;flex:1 1 auto;}',
  // 0.2.17：来源行失败徽章（红「!」）与它的按需 tooltip。全部作用域在自家弹窗类名下，
  // 不触碰宿主或其他插件的全局样式。
  // 0.2.19：改用 .dshmu-refresh 复合选择器压过其后定义的同优先级基础规则（否则灰色
  // 26px 覆盖红色 18px），并 box-sizing:border-box 把 1px 边框计入 18×18（守住 20px 预留列）。
  '.dshmu-source-fail-wrap{display:flex;flex-direction:column;align-items:flex-end;flex:none;}',
  '.dshmu-refresh.dshmu-source-fail-badge{box-sizing:border-box;flex:none;width:18px;height:18px;padding:0;border:1px solid var(--dsw-alias-label-danger,#b3261e);border-radius:var(--dsw-radius-full,999px);background:transparent;color:var(--dsw-alias-label-danger,#b3261e);font:inherit;font-size:12px;line-height:1;cursor:pointer;}',
  '.dshmu-source-fail-badge:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px;}',
  '.dshmu-source-fail-tip{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-label-danger,#b3261e);word-break:break-word;text-align:right;}',
  '.dshmu-source-edit-input{flex:1 1 auto;min-width:0;}',
  '.dshmu-suggest-origin{flex:none;font-size:11px;color:var(--dsw-alias-label-caption,#8a9099);}',
  // 0.2.13：来源管理里那组内联「允许目录」清单已删除（.dshmu-source-suggest/-suggest-list/
  // -suggest-row 三条规则随之去掉）；目录改在「本地浏览」这一层按需列出，origin 标签沿用上一行。
  '.dshmu-subdialog-backdrop[data-dshmu-subdialog-layer="browse"]{z-index:80;}',
  '.dshmu-source-browse{max-width:620px;}',
  '.dshmu-browse-roots{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:4px;max-height:38%;overflow:auto;}',
  '.dshmu-browse-row{display:flex;gap:8px;align-items:center;justify-content:space-between;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));border-radius:var(--dsw-radius-sm,6px);padding:4px 8px;}',
  '.dshmu-browse-row[data-dshmu-browse-active="true"]{border-style:solid;border-color:var(--dsw-alias-border-brand,#4c8bf5);}',
  '.dshmu-browse-list,.dshmu-browse-choose{flex:none;}',
  '.dshmu-browse-target{margin:8px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6166);word-break:break-all;}',
  '.dshmu-browse-files{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column;gap:4px;max-height:38%;overflow:auto;}',
  '.dshmu-browse-file{display:flex;gap:8px;align-items:center;justify-content:space-between;border:1px dashed var(--dsw-alias-border-l1,rgba(127,127,127,.18));border-radius:var(--dsw-radius-sm,6px);padding:4px 8px;}',
  '.dshmu-browse-file-name{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6166);word-break:break-all;flex:1 1 auto;}',
  '.dshmu-browse-fillnote{margin:4px 0 0;}',
  // 0.2.13：仓库列表行的软标签与「不可安装」那格（表格四列本身一字未改）。
  '.dshmu-release-soft{font-size:11px;color:var(--dsw-alias-label-caption,#8a9099);}',
  '.dshmu-release-blocked{font-size:12px;color:var(--dsw-alias-label-danger,#b3261e);}',
  '.dshmu-release-reasons{display:block;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-caption,#8a9099);white-space:normal;}',
  '.dshmu-update-versions td.dshmu-update-action--text{white-space:normal;text-align:right;width:auto;max-width:38ch;}',
  '.dshmu-release-more{display:flex;flex-direction:column;gap:4px;margin-top:8px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));border-radius:var(--dsw-radius-sm,6px);}',
  '.dshmu-release-load-more{align-self:flex-start;}',
  '.dshmu-update-repo,.dshmu-update-digest{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all;}',
  '.dshmu-source-delete{flex:none;color:var(--dsw-alias-label-danger,#b3261e);}',
  '.dshmu-source-empty{margin:6px 0 0;}',
  /* 0.2.17：主弹窗的失败来源行（showSourceManager=false 时）与来源管理里的只读预置行。 */
  '.dshmu-source-fail-lines{display:flex;flex-direction:column;gap:4px;margin:6px 0 0;}',
  '.dshmu-source-fail-line{display:flex;gap:8px;align-items:center;font-size:12px;color:var(--dsw-alias-label-primary,#1f2329);}',
  '.dshmu-source-row.dshmu-source-row-configured{color:var(--dsw-alias-label-secondary,#5c6166);}',
  // 0.2.19：来源地址盒（SourceAddress）—— 保存/预置/失败行共用：单行严格 no-wrap、
  // 可视范围 clip。来源行 grid 下显式占第 1 列（minmax(0,1fr)，窄屏先缩、给动作列与
  // 20px 徽章列让位）；主弹窗失败行（.dshmu-source-fail-line 仍是 flex）按 flex-basis 0
  // 占满剩余宽度 —— 两条 flex 声明只在那里生效。
  // 滚动全文走 Web Animations API（不需要 @keyframes）；降级可滚动由组件内联样式
  // 承担 —— scopeUpdaterStyleRules 只吃扁平选择器，这里绝不能出现 @media/@keyframes。
  '.dshmu-source-address{flex:1 1 0;min-width:0;display:block;white-space:nowrap;overflow:hidden;word-break:normal;overflow-wrap:normal;text-overflow:clip;}',
  '.dshmu-source-address-text{display:inline-block;white-space:nowrap;}',
  '.dshmu-source-address:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px;}',
  // 来源行内框 grid 的显式入列（grid line 语法）；编辑输入与地址盒同占盒第 1 列，编辑态由
  // 行上的 data 标记驱动 CSS 隐藏地址盒（保存/取消逻辑不动）。
  '.dshmu-source-row-box>.dshmu-source-address{grid-column:1;grid-row:1;}',
  '.dshmu-source-row-box>.dshmu-source-edit-input{grid-column:1;grid-row:1;}',
  '.dshmu-source-row-box>.dshmu-source-edit,.dshmu-source-row-box>.dshmu-source-edit-save{grid-column:2;grid-row:1;}',
  '.dshmu-source-row-box>.dshmu-source-delete,.dshmu-source-row-box>.dshmu-source-edit-cancel{grid-column:3;grid-row:1;}',
  '.dshmu-source-row[data-dshmu-source-editing="true"]>.dshmu-source-row-box>.dshmu-source-address{display:none;}',
  // 徽章固定外层 rail 第 2 列、贴右；margin-right 4px 给 focus 描边（offset 1px + 2px 环）
  // 留位 —— 清单 overflow:auto 绝不裁到徽章本体或描边，也绝不占地址栏一分宽。
  // 短原因 tooltip 展开时另占外层整行（1/-1）——不推挤任何横向列。
  // wrap 在来源行 grid 下 display:contents（主弹窗失败行的 wrap 保持原 flex 盒子）。
  '.dshmu-source-row .dshmu-source-fail-wrap{display:contents;}',
  '.dshmu-source-row .dshmu-source-fail-badge{grid-column:2;grid-row:1;justify-self:end;margin-right:4px;}',
  '.dshmu-source-row .dshmu-source-fail-tip{grid-column:1/-1;grid-row:2;}',
  // 主弹窗失败行（flex）里动作按钮不被地址挤压；来源行 grid 忽略 flex 声明，无副作用。
  '.dshmu-source-row>button,.dshmu-source-fail-line>button{flex:none;}',
  '.dshmu-update-rollback-step{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6166);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all;}',

  /* 与统计页共用的按钮外观（.dshmu-refresh；源自原 STYLE_TEXT 6989–6993 的 refresh 部分）。 */
  '.dshmu-refresh{font:inherit;}',
  '.dshmu-refresh{border:1px solid var(--dsw-alias-border-l2,#d0d3d9);background:transparent;color:inherit;border-radius:var(--dsw-radius-sm,6px);padding:4px 12px;font-size:13px;cursor:pointer;}',
  '.dshmu-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));}',
  '.dshmu-refresh:disabled{opacity:.55;cursor:default;}',
  '.dshmu-refresh:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:1px;}',

  ];

  /** 注入用样式文本：每条规则已限定到本实例 scope（__test.styleText() 可断言）。 */
  const STYLE_TEXT: string = scopeUpdaterStyleRules(UPD_STYLE_RULES, UPD_SCOPE_CLASS);

/** 注入页面样式；幂等（按 id 判重），返回本次新建的元素或 null。 */
function injectStylesOnce(): StyleElement | null {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc || typeof doc.createElement !== 'function') return null;
  const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
  if (existing) return null;
  const el = doc.createElement('style') as StyleElement & { textContent?: string };
  el.id = STYLE_ID;
  if (typeof el.setAttribute === 'function') {
    el.setAttribute('data-plugin', PLUGIN_TAG);
    el.setAttribute('data-plugin-css', STYLE_ID + '.css');
  }
  el.textContent = STYLE_TEXT;
  const parent = doc.head || doc.documentElement;
  if (parent && typeof parent.appendChild === 'function') parent.appendChild(el);
  else if (typeof doc.appendChild === 'function') doc.appendChild(el);
  return el;
}

  /* ------------------------------------------------------------------ *
   * 挂载：注册官方 shell.overlay 条目 + 本实例样式 + 订阅/清理由本函数负责
   * （原 exports.apply 里 updater 部分的等价搬移，只把身份换成 config）。
   * ------------------------------------------------------------------ */

  interface UpdaterMountHandle {
    /** 完整控制器：消费方 adapter（用量页 LocalUpdateButton / 页面订阅）专用。 */
    controller: LocalUpdateController;
    /** 泛化消费面：只暴露 open / check / getSnapshot / subscribe / dispose。
     *  check 与 getSnapshot 来自 controller patch（.updater-v0217-lanes/check-controller，
     *  已合并）：后台检查 + stable frozen 快照。整份对象冻结（frozen public face）。 */
    public: {
      open(): void;
      check(): Promise<void>;
      getSnapshot(): UpdateSnapshot;
      subscribe(listener: () => void): () => void;
      dispose(): void;
    };
    /** dispose 本实例控制器（幂等；样式与 overlay 回收走 ctx.effect）。 */
    dispose(): void;
  }

  /** 消费方传入的 legacyValue（历史键的原始存储文本）→ 规范化行；模块不持有任何键名。 */
  function decodeLegacyValue(value: unknown): string[] {
    if (typeof value !== 'string' || value === '') return [];
    return decodeSourceStore(value).items;
  }

  const legacyItems: string[] = decodeLegacyValue(options && options.legacyValue);

  function mount(ctx: ClientContextLike): UpdaterMountHandle | null {
    const slots = ctx && ctx.slots;
    if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return null;
    const t = createTranslator(ctx);
    const face = createLocalUpdateFace(ctx);
    /* controller hook（已按 .updater-v0217-lanes/check-controller/controller.patch 接线）：
     * 三个只读配置进控制器；其余选项面保持缺省（存储/时钟/请求 id 均不在此覆写）。 */
    const controller = createLocalUpdateController(face, {
      checkOnOpen: config.check !== undefined && config.check !== null && config.check.onOpen === true,
      configuredSources: Array.isArray(config.sources) ? config.sources : [],
      currentVersion: config.manifest !== undefined && config.manifest !== null
        && typeof config.manifest.version === 'string' ? config.manifest.version : undefined,
      // 0.2.21：旧 seed 删除 —— legacy 行只读传给控制器；只在宿主文件缺席的首次迁移、
      // 且 v0220 namespaced 键没有原文时代替浏览器素材；生产绝不写回浏览器存储。
      legacyItems,
    });
    const styleEl = injectStylesOnce();
    if (styleEl && typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        try {
          if (typeof styleEl.remove === 'function') styleEl.remove();
        } catch {
          /* 元素已被模块系统按 data-plugin 回收。 */
        }
      }, ns + ': updater styles');
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => { controller.dispose(); }, ns + ': updater controller');
    }
    // 0.2.7 的 overlay 条目注册原样搬进通用函数：id/order/inject 形状不变，
    // 只有 id（OVERLAY_ID）与词典命名空间（NS）来自 config。
    slots.inject(OVERLAY_SLOT, () => slots.register({
      name: OVERLAY_SLOT,
      id: OVERLAY_ID,
      order: OVERLAY_ORDER,
      inject: () => ({ t, localUpdate: controller }),
    }, LocalUpdateOverlay));
    const publicFace = Object.freeze({
      open: (): void => { controller.open(); },
      check: (): Promise<void> => controller.check(),
      getSnapshot: (): UpdateSnapshot => controller.getSnapshot(),
      subscribe: (listener: () => void): (() => void) => controller.subscribe(listener),
      dispose: (): void => { controller.dispose(); },
    });
    return { controller, public: publicFace, dispose: (): void => { controller.dispose(); } };
  }


  /* ------------------------------------------------------------------ *
   * 返回结构与测试出口
   * ------------------------------------------------------------------ */

  const configView = Object.freeze({
    packageName,
    namespace: ns,
    apiBase,
    storageKey: SOURCE_STORAGE_KEY,
    overlayId: OVERLAY_ID,
    localePrefix: NS,
    stylesheetId: STYLE_ID,
    scopeClass: UPD_SCOPE_CLASS,
    /** 接线面：controller.patch 合并后由 mount 的 hook 消费（本冻结只透传）。 */
    checkOnOpen: config.check !== undefined && config.check !== null && config.check.onOpen === true,
    sources: Object.freeze(Array.isArray(config.sources) ? config.sources.slice() : []),
    manifestVersion: config.manifest !== undefined && config.manifest !== null
      && typeof config.manifest.version === 'string' ? config.manifest.version : '',
    /** 0.2.17：display.showSourceManager 的解析结果（mount hook 与 UI 都读这一个值）。 */
    showSourceManager: SHOW_SOURCE_MANAGER,
  });

  const __test: Record<string, unknown> = {
    config: configView,
    scopeClass: UPD_SCOPE_CLASS,
    styleText: (): string => STYLE_TEXT,
    styleRules: UPD_STYLE_RULES.slice(),
    ids: Object.freeze({
      overlayId: OVERLAY_ID,
      panelId: UPDATE_PANEL_ID,
      titleId: UPDATE_TITLE_ID,
      sourceManagerTitleId: SOURCE_MANAGER_TITLE_ID,
      sourceBrowseTitleId: SOURCE_BROWSE_TITLE_ID,
      sourceBrowseDescId: SOURCE_BROWSE_DESC_ID,
      sourceInputId: SOURCE_INPUT_ID,
      subdialogTitleId: SUBDIALOG_TITLE_ID,
      subdialogDescId: SUBDIALOG_DESC_ID,
      sourceFailTipPrefix: SOURCE_FAIL_TIP_PREFIX,
    }),
    endpoints: Object.freeze({
      preview: PREVIEW_ENDPOINT,
      metadata: METADATA_ENDPOINT,
      versions: VERSIONS_ENDPOINT,
      remotePreview: REMOTE_PREVIEW_ENDPOINT,
      releases: REMOTE_RELEASES_ENDPOINT,
      releasePreview: REMOTE_RELEASE_PREVIEW_ENDPOINT,
      sources: SOURCES_ENDPOINT,
    }),
    mount,
    localePrefix: NS,
    stylesheetId: STYLE_ID,
    pluginTag: PLUGIN_TAG,
    dicts: DICTS,
    detectLang,
    interpolate,
    dictionaryTranslate,
    RAW_KEY_SHAPE,
    looksLikeRawKey,
    safeTranslate,
    createTranslator,
    injectStylesOnce,
    // —— 原 v0217 exports.__test 的 updater 出口逐项保留（LocalUpdateButton 留在消费方） ——

  PREVIEW_ENDPOINT,
  // 0.2.11：LATEST_ENDPOINT 连同整条 latest 通道一起删除（Host 侧 410 retired）。
  METADATA_ENDPOINT,
  METADATA_ERROR_KEYS,
  metadataErrorText,
  fetchUpdateMetadata,
  emptyMetadataChannel,
  ALLOWED_ROOTS_MAX,
  ALLOWED_ORIGIN_SET,
  normalizeHostDirectory,
  UPDATE_PACKAGE,
  UPDATE_PANEL_ID,
  previewLocalUpdate,
  // ---- v0.2.9：单输入框识别 + 远程预检（测试出口） ----
  classifyUpdateSource,
  isStagedArchiveSpec,
  previewRemoteUpdate,
  REMOTE_PREVIEW_ENDPOINT,
  REMOTE_PREVIEW_FIELD,
  REMOTE_SOURCE_KIND,
  UPDATE_PATH_MAX_LENGTH,
  UPDATE_REMOTE_MAX_LENGTH,
  // ---- v0.2.10/0.2.11：多来源管理 + 串行检查 + 分层子弹窗（测试出口） ----
  SOURCE_STORAGE_KEY,
  SOURCE_STORE_VERSION,
  SOURCE_MAX_ITEMS,
  SOURCE_CHECK_MAX_CANDIDATES,
  SOURCE_CHECK_MAX_FAILURES,
  SOURCE_STORE_MAX_TEXT,
  SOURCE_INPUT_ID,
  SOURCE_MANAGER_TITLE_ID,
  // 0.2.13：来源管理的说明 id 随那段说明一起删除；新增选择层的两个 id。
  SOURCE_BROWSE_TITLE_ID,
  SOURCE_BROWSE_DESC_ID,
  SUBDIALOG_TITLE_ID,
  SUBDIALOG_DESC_ID,
  normalizeSourceLink,
  sourceKindOf,
  decodeSourceStore,
  encodeSourceStore,
  readSourceLinks,
  // 0.2.21（b14）：浏览器写回死码连同 __test 出口一并删除（bundle 不得出现
  // .setItem；浏览器存储只剩只读迁移素材）。
  bareArchivePath,
  mergedEntryFromPreview,
  mergedEntriesFromListing,
   dropSourceFromRun,
   buildDisplayRows,
   sourceCandidatesOf,
   // ---- 0.2.21：宿主来源文件通道 + 一次性迁移（纯函数出口；transport lane 另行接线） ----
   SOURCES_ENDPOINT,
   SOURCES_REVISION_MISSING,
   SOURCES_REVISION_RE,
   parseSourcesEnvelope,
   sourcesFailureCode,
   fetchSourcesList,
   saveSourcesList,
   mergeMigrationSources,
   pruneRunToActiveSources,
   runFailureText,
  SOURCE_ERROR_KEYS,
  sourceErrorText,
  emptySourceRun,
  emptyUpdateSources,
  DISPLAY_VERSION_STATUS_KEYS,
  // 0.2.17：行内失败徽章与它的两个纯函数助手（供最简失败来源行复用）。
  SOURCE_FAIL_TIP_PREFIX,
  sourceFailureOf,
  sourceShortName,
  // 0.2.19：来源地址显示组件与它的纯测量/分段助手（专项测试与行内复用出口）。
  SourceAddress,
  computeSourceAddressFit,
  SOURCE_ADDRESS_ELLIPSIS,
  SourceRunStatus,
  SourceManagerDialog,
  SourceFailBadge,
  // ---- v0.2.13：本地浏览选择层 + GitHub 仓库来源（测试出口） ----
  SourceBrowseDialog,
  emptyBrowseState,
  REMOTE_RELEASES_ENDPOINT,
  REMOTE_RELEASE_PREVIEW_ENDPOINT,
  REMOTE_RELEASES_REPO_FIELD,
  REMOTE_RELEASES_PAGE_FIELD,
  REMOTE_RELEASE_PREVIEW_TAG_FIELD,
  GITHUB_REPO_SLUG_RE,
  GITHUB_REPO_URL_RE,
  GITHUB_REPO_BARE_RE,
  REPO_SEGMENT_RE,
  RELEASE_TAG_RE,
  RELEASE_TAG_VERSION_RE,
  RELEASE_PAGE_HARD_MAX,
  RELEASE_ROWS_PER_SOURCE_MAX,
  RELEASE_REASONS_MAX,
  RELEASE_PAGINATION_SET,
  RELEASE_DIGEST_BASIS_SET,
  RELEASE_ASSET_NAME_RE,
  RELEASE_REPO_MAX_LENGTH,
  RELEASE_SOURCE_KIND,
  RELEASE_SOURCE_HOST,
  RELEASE_PREVIEW_HOST,
  RELEASE_HARD_REASONS,
  RELEASE_SOFT_REASONS,
  RELEASES_ERROR_KEYS,
  RELEASE_REASON_KEYS,
  normalizeRepoSlug,
  releaseTagVersionOf,
  releaseRowInstallable,
  releaseRowState,
  releaseRowLabel,
  releaseSoftLabels,
  releaseReasonText,
  releaseFailureText,
  releaseFailureCode,
  releaseFailure,
  releaseText,
  releaseCountOr,
  releaseDigestOr,
  parseReleaseAsset,
  parseReleaseRow,
  parseReleaseRate,
  parseReleaseNext,
  parseReleasesEnvelope,
  parseRepoPreview,
  fetchRemoteReleases,
  fetchReleasePreview,
  repoListingFromInfo,
  mergeRepoListing,
  findRepoListing,
  replaceRepoListing,
  repoListingCanLoadMore,
  releaseInstallTarget,
  archiveBaseName,
  displayRowBudget,
  UpdateConfirmDialog,
  UpdateRollbackDialog,
  SubDialogSurface,
  isHostAbsolutePath,
  isInstallSpec,
  createLocalUpdateFace,
  createLocalUpdateController,
  // ---- v0.2.17：后台检查 + INTEGRATION 快照（测试出口，controller lane 已合并） ----
  ingestConfiguredSources,
  deriveUpdateVerdict,
  emptyLocalUpdateState,
  makeRequestId,
  updateErrorText,
  localUpdateResultText,
  LocalUpdatePanel,
  // ---- v0.2.7/0.2.11：显式目录列表 + 真弹窗（测试出口） ----
  VERSIONS_ENDPOINT,
  VERSIONS_DIR_PARAM,
  VERSIONS_MAX_ROWS,
  UPDATE_SOURCE_KIND,
  UPDATE_TITLE_ID,
  OVERLAY_SLOT,
  OVERLAY_ID,
  OVERLAY_ORDER,
  FOCUSABLE_SELECTOR,
  STRICT_SEMVER_RE,
  isSemver,
  parseSemverParts,
  comparePreIdentifier,
  compareSemverText,
  classifyLocalVersion,
  parseVersionsEntry,
  parseVersionsEnvelope,
  fetchLocalVersions,
  VERSIONS_ERROR_KEYS,
  versionsErrorText,
  findLocalVersionEntry,
  LOCAL_VERSION_STATUS_KEYS,
  LocalVersionsList,
  LocalUpdateDialog,
  LocalUpdateOverlay,
  dialogKeydown,
  focusableElements,
  currentFocusElement,

  };

  return { config: configView, mount, __test };
}
