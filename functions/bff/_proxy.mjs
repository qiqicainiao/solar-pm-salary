/**
 * bff-proxy —— 六个 Cloudflare Pages 站共用的 /bff/* 反代**唯一实现**（T3，2026-12-16）。
 *
 * 这个文件**不能**被各站直接 import：站点是独立部署的，`wrangler pages deploy .` 只上传
 * `dist/`（部署脚本会把 `{站}/functions` 复制进 `dist/functions`），跨出部署树的相对路径
 * 在云上打包时无法保证解析 —— 上线即 500。所以：
 *   单一源（本文件） --scripts/sync-bff-proxy.mjs-->  每站 functions/bff/_proxy.mjs（同目录）
 *   prebuild 由 scripts/verify-bff-proxy.mjs 校验 6 份副本的 sha256 与本文件一致，漂移即构建失败。
 *
 * 为什么必须去掉"白名单逐头转发"：同一类事故已经发生 4 次，全部是这个形状 ——
 *   account/api-keys（Pro 面板密钥列表恒空）、X-Health-Token（部署探针误报 not_live）、
 *   creem-signature（已扣款未发权益）、X-Session-Id / X-Usage-Id（额度去重失效 →
 *   limit:3 永不可达 → 403 付费墙从未出现过）。白名单是"默认拒绝"，漏一个头的代价
 *   永远是线上静默失效、而所有配置判据全绿。
 *
 * 现在的语义是**默认透传 + 显式剥离**：只剥掉"不能透传"的（逐跳头、Host、Cookie、
 * CF-*、客户端可伪造的转发头、Accept-Encoding），其余一律原样带给上游。
 *
 * 保留的安全约束（一个都不能放宽）：
 *   ① `ALLOWED_SITE_SLUG`：一份部署只服务本站在 /bff/ 下的路径，跨站打别人的 slug → 404；
 *   ② `GET_PATHS` 只读白名单：GET 只能打这几个读端点，其它一律 405（GET 不许烧额度）；
 *   ③ Cookie 只放 `vr_acct`：第三方 cookie 不进上游，上游 Set-Cookie 也只回这一个；
 *   ④ SDK / account 静态文件走独立分支 + 边缘缓存，文件名是常量，用户输入进不了上游 URL。
 */

const DEFAULT_API_ORIGIN = 'https://api.guomeijiayu.com';

/* Read-only endpoints (account session + billing status + key listing) must be GET.
   Everything else stays POST-only: a GET must never be able to spend quota.

   2026-11-27: `account/api-keys` was missing here and the Pro panel showed an empty
   key list forever (proxy answered 405 with an empty body, so the page looked merely
   "slow").
   2026-11-28 (F5): `entitlement` is read-only and must be GET.
   2026-12-11: `health` is read-only but was missing from this set, so GET
   /bff/{site}/health was answered 405 -- deploy-status.php reported every CF Pages
   site as `not_live` for weeks while the sites were healthy. */
const GET_PATHS = new Set(['account/me', 'billing/status', 'account/api-keys', 'entitlement', 'health', 'object/get', 'job/status', 'mcp/manifest']);

/* Cookie allowlist. Two reasons to filter instead of passing everything through:
   1) privacy — analytics/third-party cookies on this origin have no business reaching the API;
   2) safety — an upstream bug must not be able to set arbitrary cookies on this domain. */
const COOKIE_NAMES = ['vr_acct'];

/* Must exceed the slowest upstream path and stay below the browser timeout, otherwise
   visitors see a client-side timeout instead of a readable error. */
const TIMEOUT_MS = 25000;

/* 逐跳头 + 由本代理重新生成的头。命中的一律**不透传**（RFC 7230 §6.1 的 hop-by-hop，
   加上我们自己要重写的 Host / Cookie / 转发来源头）。
   - `accept-encoding`：不透传时上游回明文；透传会让响应体变成 gzip 而我们在响应侧剥掉
     content-encoding，字节就对不上（这一条删掉 = 线上偶发乱码）。
   - `x-forwarded-*` / `forwarded` / `x-real-ip`：客户端可伪造，必须由 CF-Connecting-IP 重算，
     否则限流与身份指纹可被绕过。 */
const STRIP_HEADERS = new Set([
  'host', 'cookie', 'connection', 'keep-alive', 'transfer-encoding', 'content-length',
  'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate', 'expect',
  'accept-encoding',
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip',
]);

/* Account UI 统一层 —— 与 SDK 同模式：改 API 端 public/account/v3/ 一处，九站自动生效。
   走 /bff/account-ui.css 和 /bff/account.js，前端 HTML 写相对路径即可。 */
const ACCOUNT_FILES = {
  '/bff/account-ui.css': { upstream: '/account/v3/account-ui.css', mime: 'text/css; charset=utf-8' },
  '/bff/account.js':     { upstream: '/account/v3/account.js',     mime: 'application/javascript; charset=utf-8' }
};
const ACCOUNT_CACHE = 'public, max-age=2592000, immutable';  // 30 天；?v= 版本号失效

const SDK_CACHE = 'public, max-age=31536000, immutable';

function pickCookies(headerValue) {
  if (!headerValue) return '';
  const out = [];
  headerValue.split(';').forEach(function (pair) {
    const idx = pair.indexOf('=');
    if (idx <= 0) return;
    const name = pair.slice(0, idx).trim();
    if (COOKIE_NAMES.indexOf(name) !== -1) out.push(pair.trim());
  });
  return out.join('; ');
}

/* ---------------------------------------------------------------- 边缘微缓存
 *
 * 只有**字节对所有人相同**的文件能进这里：SDK（/bff/js/vr-*.js）与 account 静态文件。
 * 它们都带 ?v= 版本号，改版靠版本号失效。
 *
 * 为什么必须缓存：这三个文件每次访问都要 边缘 → 香港 API 一个往返，实测 1.0–1.5s
 * （高峰 2.4s）；account-ui.css 还是 render-blocking 的 <link>，于是"页面白屏一两秒"。
 *
 * 缓存键用完整 URL（含 ?v=），版本一变就是新键，不会读到旧字节。
 * 失败静默降级：缓存不可用时退回原路径，绝不因为缓存问题让页面打不开。
 */
function edgeKey(request) {
  return new Request(request.url, { method: 'GET' });
}

async function edgeHit(key) {
  if (typeof caches === 'undefined' || !caches.default) return null;
  try {
    return (await caches.default.match(key)) || null;
  } catch (e) {
    return null;
  }
}

async function edgeStore(key, response) {
  if (typeof caches === 'undefined' || !caches.default) return;
  try {
    const store = new Response(response.clone().body, {
      status: 200,
      headers: new Headers(response.headers)
    });
    /* Cache API 只接受 max-age>0 的响应，且不接受 Vary: Cookie 这类按人变化的头。 */
    store.headers.set('Cache-Control', 'public, max-age=2592000');
    store.headers.delete('Vary');
    await caches.default.put(key, store);
  } catch (e) {
    /* ignore */
  }
}

function upstreamSetCookies(headers) {
  /* Workers: getSetCookie() keeps multiple Set-Cookie values separate; getAll() is the
     older spelling. Never use headers.get('set-cookie') — it comma-joins, and expires
     attributes contain commas, so the cookie would silently break. */
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  if (typeof headers.getAll === 'function') return headers.getAll('set-cookie');
  return [];
}

function jsonError(status, code, msg) {
  return new Response(JSON.stringify({ code: code, msg: msg, trace_id: '', data: null }), {
    status: status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

/* Same-origin static SDK. Kept separate from proxyBff so the method gate above
   cannot be widened by accident: this is the only GET this proxy will ever serve. */
async function proxySdk(request, origin, sdkFile) {
  if (request.method !== 'GET') {
    return new Response(null, {
      status: 405,
      headers: { Allow: 'GET', 'Cache-Control': 'no-store' }
    });
  }

  const key = edgeKey(request);
  const cached = await edgeHit(key);
  if (cached) return cached;

  const url = new URL(request.url);
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);

  let upstream;
  try {
    /* Host is derived from the URL, so the API sees its own hostname. */
    upstream = await fetch(origin + '/js/' + sdkFile + url.search, {
      method: 'GET',
      headers: { 'X-Forwarded-Proto': 'https' },
      redirect: 'manual',
      signal: controller.signal
    });
  } catch (e) {
    return new Response(null, { status: 504, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    clearTimeout(timer);
  }

  /* A miss here means the API deployment does not carry this alias yet. Never
     cache the miss — the next API deploy must become visible immediately. */
  if (upstream.status !== 200) {
    return new Response(null, {
      status: upstream.status,
      headers: { 'Cache-Control': 'no-store' }
    });
  }

  const out = new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': SDK_CACHE,
      'X-Content-Type-Options': 'nosniff'
    }
  });
  await edgeStore(key, out);
  return out;
}

/* Same-origin static Account UI assets. Mirrors proxySdk — two exact filenames,
   no user input reaches the upstream URL. */
async function proxyAccount(request, origin, fileConfig) {
  if (request.method !== 'GET') {
    return new Response(null, {
      status: 405,
      headers: { Allow: 'GET', 'Cache-Control': 'no-store' }
    });
  }

  const key = edgeKey(request);
  const cached = await edgeHit(key);
  if (cached) return cached;

  const url = new URL(request.url);
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);

  let upstream;
  try {
    upstream = await fetch(origin + fileConfig.upstream + url.search, {
      method: 'GET',
      headers: { 'X-Forwarded-Proto': 'https' },
      redirect: 'manual',
      signal: controller.signal
    });
  } catch (e) {
    return new Response(null, { status: 504, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    clearTimeout(timer);
  }

  if (upstream.status !== 200) {
    return new Response(null, {
      status: upstream.status,
      headers: { 'Cache-Control': 'no-store' }
    });
  }

  const out = new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': fileConfig.mime,
      'Cache-Control': ACCOUNT_CACHE,
      'X-Content-Type-Options': 'nosniff'
    }
  });
  await edgeStore(key, out);
  return out;
}

/**
 * 请求头：**默认透传 + 显式剥离**（T3）。
 *
 * 白名单时代的清单在下面这几行里被一份一份补过四次，每次都是线上先坏、事后补头。
 * 现在只有"不能透传的"才被剥掉，新头（X-Usage-Id、下一把签名密钥、下一次探针令牌）
 * 天然就能到上游 —— 不再需要有人记得来改这份文件。
 */
function forwardHeaders(request, origin) {
  const headers = new Headers();
  request.headers.forEach(function (value, key) {
    const k = key.toLowerCase();
    /* CF-* 是边缘自己的元数据（CF-Connecting-IP / CF-Ray / CF-Visitor…），
       上游看到的是自己的 host，带着它们只会让后端把 CF 的头当成客户端事实。 */
    if (STRIP_HEADERS.has(k) || k.indexOf('cf-') === 0) return;
    headers.set(key, value);
  });

  /* Session cookie only (see COOKIE_NAMES). Without this the account endpoints always
     answer "not logged in" — the browser sends the cookie to this origin, and we are the
     only party that can hand it to the API. */
  const cookie = pickCookies(request.headers.get('Cookie'));
  if (cookie) headers.set('Cookie', cookie);

  /* Host must be the upstream host, otherwise PHP sees the Pages hostname. */
  headers.set('Host', new URL(origin).host);
  headers.set('X-Forwarded-Proto', 'https');

  const clientIp = request.headers.get('CF-Connecting-IP');
  if (clientIp) {
    /* The backend reads X-Real-IP first (enabled unless VIDRANK_TRUST_PROXY=0).
       Without it every visitor would share Cloudflare egress IPs and the
       10 requests/minute check limit would be exhausted by normal traffic. */
    headers.set('X-Real-IP', clientIp);
    headers.set('X-Forwarded-For', clientIp);
  }

  return headers;
}

/**
 * @param {Request} request
 * @param {string} siteSlug 本站在后端的注册名（一份部署只服务它自己）
 * @param {string} [apiOrigin] upstream origin (override with the API_ORIGIN env var)
 * @returns {Promise<Response>}
 */
export async function proxyBff(request, siteSlug, apiOrigin) {
  const origin = (apiOrigin || DEFAULT_API_ORIGIN).replace(/\/+$/, '');
  const url = new URL(request.url);
  /* SDK alias 与站点 slug 一一对应（docs/ops：vr-{site}.js），不需要第二个参数。 */
  const sdkFile = 'vr-' + siteSlug + '.js';

  /* Static SDK lives under /bff/js/. Only the one exact file is served; every
     other name under that prefix is a 404, so this cannot turn into a read gateway. */
  if (url.pathname.indexOf('/bff/js/') === 0) {
    if (url.pathname !== '/bff/js/' + sdkFile) {
      return jsonError(404, 40001, 'endpoint not found');
    }
    return proxySdk(request, origin, sdkFile);
  }

  /* Account UI — two exact filenames, same-origin, same /bff/ prefix as SDK. */
  if (ACCOUNT_FILES[url.pathname]) {
    return proxyAccount(request, origin, ACCOUNT_FILES[url.pathname]);
  }

  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'bff' || parts[1] !== siteSlug) {
    return jsonError(404, 40001, 'endpoint not found');
  }

  /* Method gate lives here (after the path is known): a GET is only allowed on the
     read-only endpoints. A GET must never be able to spend quota or write data. */
  const method = request.method;
  const isReadOnly = method === 'GET';
  if (method !== 'GET' && method !== 'POST' && method !== 'OPTIONS') {
    return new Response(null, {
      status: 405,
      headers: { Allow: 'GET, POST, OPTIONS', 'Cache-Control': 'no-store' }
    });
  }

  /* Strip /bff only; keep /{site_id}/{action} so it matches the backend route regex. */
  const upstreamPath = parts.slice(1).join('/');
  const actionPath = parts.slice(2).join('/');

  if (isReadOnly && !GET_PATHS.has(actionPath)) {
    return new Response(null, {
      status: 405,
      headers: { Allow: 'POST, OPTIONS', 'Cache-Control': 'no-store' }
    });
  }

  const routedPath = actionPath === 'object/get' ? parts[1] + '/object' : upstreamPath;
  const target = origin + '/' + routedPath + url.search;
  const headers = forwardHeaders(request, origin);

  let body;
  if (request.method === 'POST') {
    /* Backend limits: check 256KB, track 32KB. Buffering is cheap and avoids
       streaming-body compatibility issues across runtimes. */
    body = await request.arrayBuffer();
  }

  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
  let upstream;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers: headers,
      body: body,
      redirect: 'manual',
      signal: controller.signal
    });
  } catch (e) {
    return jsonError(504, 'UPSTREAM_TIMEOUT', 'upstream timeout');
  } finally {
    clearTimeout(timer);
  }

  /* Pass the status and headers through byte for byte: the UI depends on
     X-RateLimit-Reset / Retry-After for countdowns and on the business code
     (40001 / 40901 / 42901 / 42201) to pick the right message. */
  const out = new Headers();
  upstream.headers.forEach(function (value, key) {
    const k = key.toLowerCase();
    if (k === 'content-encoding' || k === 'content-length' || k === 'transfer-encoding' ||
        k === 'connection' || k === 'keep-alive' || k === 'set-cookie') {
      return;
    }
    out.set(key, value);
  });
  out.set('Cache-Control', 'no-store');

  /* Session cookie must reach the browser, otherwise login "succeeds" and the very next
     request is anonymous again — the classic silent session bug. Only allowlisted names. */
  upstreamSetCookies(upstream.headers).forEach(function (raw) {
    const eq = raw.indexOf('=');
    const name = (eq > 0 ? raw.slice(0, eq) : '').trim().toLowerCase();
    if (COOKIE_NAMES.indexOf(name) !== -1) out.append('set-cookie', raw);
  });

  /* 204/304 must not carry a body; constructing a Response with one throws.
     The track endpoint always returns 204, so this branch is on the hot path. */
  if (upstream.status === 204 || upstream.status === 304) {
    return new Response(null, { status: upstream.status, headers: out });
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
