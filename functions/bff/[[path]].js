/**
 * Cloudflare Pages Function — thin reverse proxy for /bff/*.
 *
 * Mirrors the production nginx rule:
 *   location ^~ /bff/ { rewrite ^/bff/(.*)$ /$1 break; proxy_pass https://api.guomeijiayu.com; }
 *
 * Forwarding contract (matches the multi-site BFF router in public/index.php):
 *   /bff/{site_id}/{action}  ->  https://api.guomeijiayu.com/{site_id}/{action}
 *
 * Why a same-origin proxy instead of calling the API domain directly:
 *   1) same origin: no CORS, no preflight, cookie semantics unchanged;
 *   2) new sites do not need to be added to VIDRANK_CORS_ORIGINS, so a missing
 *      whitelist entry cannot break a launch;
 *   3) CSP can stay at connect-src 'self'.
 *
 * Pages ignores .htaccess / nginx.htaccess; this file is the only proxy implementation.
 */

const DEFAULT_API_ORIGIN = 'https://api.guomeijiayu.com';

/* One deployment per site: only forward this site's own site_id, so nobody can call
   /bff/li-resume-check/check through another site's domain and drain its free quota. */
const ALLOWED_SITE_SLUG = 'solar-pm-salary';

/* Read-only endpoints (account session + billing status + key listing) must be GET.
   Everything else stays POST-only: a GET must never be able to spend quota.

   2026-11-27: `account/api-keys` was missing here and the Pro panel showed an empty
   key list forever (proxy answered 405 with an empty body, so the page looked merely
   "slow"). Listing keys is read-only — creating (POST) and revoking (POST) still pass
   through the generic POST path. */
/* 2026-11-28 (F5): `entitlement` is read-only and must be GET. Without it here the
   proxy answers 405 for the six CF sites only (nginx sites reverse-proxy the same
   path), which looks like "the Pro panel never updates" on exactly half the fleet. */
/* 2026-12-11: `health` is read-only but was missing from this set, so GET
   /bff/{site}/health was answered 405 by the method gate below -- deploy-status.php
   (the probe behind ops check `probe.deploy`) reported every CF Pages site as
   `not_live` for weeks while the sites were healthy. The probe also sends
   X-Health-Token, which this proxy must relay (see the header block below): the
   backend fail-closes with 404 without it, by design. */
const GET_PATHS = new Set(['account/me', 'billing/status', 'account/api-keys', 'entitlement', 'health']);

/* Cookie allowlist. Two reasons to filter instead of passing everything through:
   1) privacy — analytics/third-party cookies on this origin have no business reaching the API;
   2) safety — an upstream bug must not be able to set arbitrary cookies on this domain. */
const COOKIE_NAMES = ['vr_acct'];

/* Must exceed the slowest upstream path and stay below the browser timeout, otherwise
   visitors see a client-side timeout instead of a readable error. */
const TIMEOUT_MS = 25000;

/* v3 telemetry SDK — one static file per site, served same-origin from here.
   It gets its own branch instead of joining a generic GET allowlist: this proxy
   must stay POST-only for every other path, or it turns into an open read
   gateway for the whole API. The file name is a constant, so no user input ever
   reaches the upstream URL. */
const SDK_FILE = 'vr-solar-pm-salary.js';
const SDK_CACHE = 'public, max-age=31536000, immutable';

/* Account UI 统一层 —— 与 SDK 同模式：改 API 端 public/account/v3/ 一处，
   九站自动生效。走 /bff/account-ui.css 和 /bff/account.js，前端 HTML 写
   相对路径即可，与 SDK 的 /bff/js/vr-{site}.js 平级。 */
const ACCOUNT_FILES = {
  '/bff/account-ui.css': { upstream: '/account/v3/account-ui.css', mime: 'text/css; charset=utf-8' },
  '/bff/account.js':     { upstream: '/account/v3/account.js',     mime: 'application/javascript; charset=utf-8' }
};
const ACCOUNT_CACHE = 'public, max-age=2592000, immutable';  // 30 天；?v= 版本号失效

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
 * 只有**字节对所有人相同**的文件能进这里：SDK（/bff/js/vr-*.js）与 account 静态
 * 文件（account.js / account-ui.css）。它们都带 ?v= 版本号，改版靠版本号失效。
 *
 * 为什么必须缓存：这三个文件每次访问都要 边缘 → 香港 API 一个往返，实测
 * 1.0–1.5s（高峰 2.4s）；account-ui.css 还是 render-blocking 的 <link>，
 * 于是"页面白屏一两秒"。缓存后同一 colo 内同一版本只付一次。
 *
 * 缓存键用完整 URL（含 ?v=），所以版本一变就是新键，不会读到旧字节。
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
async function proxySdk(request, origin) {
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
    upstream = await fetch(origin + '/js/' + SDK_FILE + url.search, {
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
 * @param {Request} request
 * @param {string} [apiOrigin] upstream origin (override with the API_ORIGIN env var)
 * @returns {Promise<Response>}
 */
export async function proxyBff(request, apiOrigin) {
  const origin = (apiOrigin || DEFAULT_API_ORIGIN).replace(/\/+$/, '');
  const url = new URL(request.url);

  /* Static SDK lives under /bff/js/. Only the one exact file is served; every
     other name under that prefix is a 404, so this cannot turn into a read gateway. */
  if (url.pathname.indexOf('/bff/js/') === 0) {
    if (url.pathname !== '/bff/js/' + SDK_FILE) {
      return jsonError(404, 40001, 'endpoint not found');
    }
    return proxySdk(request, origin);
  }

  /* Account UI — two exact filenames, same-origin, same /bff/ prefix as SDK. */
  if (ACCOUNT_FILES[url.pathname]) {
    return proxyAccount(request, origin, ACCOUNT_FILES[url.pathname]);
  }

  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'bff' || parts[1] !== ALLOWED_SITE_SLUG) {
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

  const target = origin + '/' + upstreamPath + url.search;

  const headers = new Headers();
  const contentType = request.headers.get('Content-Type');
  if (contentType) headers.set('Content-Type', contentType);
  const accept = request.headers.get('Accept');
  if (accept) headers.set('Accept', accept);
  const ua = request.headers.get('User-Agent');
  if (ua) headers.set('User-Agent', ua);
  const originHeader = request.headers.get('Origin');
  if (originHeader) headers.set('Origin', originHeader);

  /* Provider signature headers (Creem `creem-signature`, legacy `x-signature`).
     MUST be forwarded verbatim next to the byte-identical body: the backend verifies
     HMAC over the raw body. Dropping them made every real webhook fail with 40103
     invalid_signature -- the card got charged but no credit was ever granted.
     Found 2026-12-09 by replaying a signed event through this proxy (the same
     request straight to the origin returns 200). */
  for (const sigName of ['creem-signature', 'x-signature']) {
    const sigValue = request.headers.get(sigName);
    if (sigValue) headers.set(sigName, sigValue);
  }

  /* Health probe token (deploy-status.php sends X-Health-Token). Relayed, never
     stored: the backend compares it with hash_equals and answers 404 when absent,
     which is why fixing only the method gate above would still read as `not_live`. */
  const healthToken = request.headers.get('X-Health-Token');
  if (healthToken) headers.set('X-Health-Token', healthToken);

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

export const onRequest = function (context) {
  return proxyBff(context.request, context.env && context.env.API_ORIGIN);
};
