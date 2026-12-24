#!/usr/bin/env node
// telemetry-parity.mjs —— 埋点双向静态对账（闸 B，2026-12-24）
//
// 为什么需要它：契约漂移只有两种形状，都必须在上线前拦住，而不是等"埋点不够 / 后端接口对不上"才返工：
//   ① 契约里登记了事件，前端没人发   → 指标恒为 0，任何"契约齐全"的检查都发现不了（2026-11-21 六站 tool_failed 空转）；
//   ② 前端发了本站没登记的事件名     → 线上被拒收进死信，本地却全绿（旧流程只能靠 contract-check 打真实 API 才发现）。
// 本脚本把这两条做成**离线**对账：只读后端 config/sites 与前端源码树，不发任何网络请求、不碰数据库。
//
// 单一源：`shared/agent-kit/scripts/telemetry-parity.mjs`，由 `sync-agent-kit.mjs` 分发到九站
// `scripts/telemetry-parity.mjs`。禁止在站点里手改副本（C-5，verify-agent-kit 会红）。
//
// 用法（在站点仓库根）：
//   node scripts/telemetry-parity.mjs --site=solar-pm-salary            # 存量站：有漂移只告警，exit 0
//   node scripts/telemetry-parity.mjs --site=<new> --strict            # 新站：有漂移 exit 1（prebuild 阻断）
//   node scripts/telemetry-parity.mjs --all [--json]
//   node scripts/telemetry-parity.mjs --site=x --backend=D:\path\to\vidrank-api --frontend=D:\path\to\site
//
// 退出码：0 = 通过 / SKIP（存量告警也走 0）；1 = --strict 下有漂移；2 = 用法错误
//
// SKIP 理由码：
//   no_backend_tree —— 找不到 vidrank-api 配置树（Cloudflare Pages 构建机就是这种），无法对账，按设计放行；
//   no_site_config  —— 后端没有该站 site.json（站点未注册，先跑 site-onboard）。
//
// 判定口径（刻意保守，避免假红）：
//   · 自动事件（standard-events.json 里 auto_event=true，如 page_view / utm_capture）由 SDK 内部产生，不要求站点代码有字面量。
//   · 若站点代码里出现 `VR.init/VR.run/VR.setConsent/VR.blocked` → 判定为 **VR SDK 模型**（C-2：不许手写事件名），
//     正向只校验「载体函数是否接线」，不按事件名逐个找字面量（SDK 模型下本来就没有字面量）。
//   · 否则按 **字面量模型** 逐事件找 'event_name' / "event_name"（老站现状），找不到记「无生产者」。
//   · 反向只认"显然是事件名"的写法（event: 'x' / track('x') / data-event="x"），不在散文里捞词，避免误报。
import path from 'node:path';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 本文件会被 sync-agent-kit 逐字节复制到各站 scripts/，因此**不能 import ./_lib.mjs**
// （那支文件不在分发清单里，复制后一 import 就 ERR_MODULE_NOT_FOUND）。
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 工作区根：从脚本位置向上找含 `vidrank-api/config/sites` 或 `shared/agent-kit` 的目录 */
function findWorkspace() {
  if (process.env.QIANDUAN_ROOT) return path.resolve(process.env.QIANDUAN_ROOT);
  let cur = HERE;
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(path.join(cur, 'shared', 'agent-kit')) || existsSync(path.join(cur, 'vidrank-api', 'config', 'sites'))) {
      return cur;
    }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return path.resolve(HERE, '..');
}

const Q = findWorkspace();
// 后端树位置：显式 env > 工作区内 vidrank-api > 工作区的兄弟目录（本机布局：WWW/qianduan + WWW/vidrank-api）
const B =
  process.env.VIDRANK_API_ROOT
    ? path.resolve(process.env.VIDRANK_API_ROOT)
    : [path.join(Q, 'vidrank-api'), path.resolve(Q, '..', 'vidrank-api')].find((p) =>
        existsSync(path.join(p, 'config', 'sites')),
      ) || path.join(Q, 'vidrank-api');

/** 读 JSON；带 UTF-8 BOM 视为错误（Windows 写文件最易踩，与 _lib.readJson 同口径） */
function readJson(file) {
  const buf = readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error(`BOM_NOT_ALLOWED: ${file}`);
  }
  return JSON.parse(buf.toString('utf8'));
}

const SCAN_EXT = /\.(js|ts|mjs|astro|html)$/;
const SKIP_DIRS = new Set([
  'node_modules', 'dist', '.git', '.astro', '.wrangler', '.vercel', '.output',
  '.trae', '.screenshots', 'docs', 'coverage', 'vendor',
]);
// SDK 别名文件内含全部事件名，扫它会让反向对账永远"全命中"；构建产物同理。
const SKIP_FILE = /(?:^|[\\/])vr-[a-z0-9-]+\.js$|\.min\.js$|pricing-manifest\.json$/i;

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (name, def = '') => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};

let siteArg = opt('site');
const all = has('--all');
const strict = has('--strict');
const asJson = has('--json');
const backendArg = opt('backend') || process.env.VIDRANK_API_ROOT || B;
const frontendArg = opt('frontend');

function die(code, msg) {
  console.error(`telemetry-parity: ${msg}`);
  process.exit(code);
}

if (siteArg && all) die(2, '--site 与 --all 只能二选一（--all 会逐站跑）');

const sitesRoot = path.join(backendArg, 'config', 'sites');
const standardFile = path.join(backendArg, 'config', 'standard-events.json');

/** 后端配置树不在本机（CF Pages 构建机）：SKIP，不阻断构建 */
function skipAll(reason, detail) {
  const out = { mode: all ? 'all' : 'site', site: siteArg || null, skip: reason, detail, sites: [] };
  if (asJson) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`telemetry-parity: SKIP(${reason}) ${detail}`);
    console.log('  对账需要后端 config/sites 与前端源码同机；构建机上没有后端树属于预期，放行。');
  }
  process.exit(0);
}

if (!existsSync(sitesRoot)) {
  skipAll('no_backend_tree', `找不到 ${sitesRoot}（用 --backend= 或 VIDRANK_API_ROOT 指定）`);
}

const standard = (() => {
  if (!existsSync(standardFile)) return { events: {} };
  try {
    return readJson(standardFile);
  } catch (e) {
    die(2, `standard-events.json 解析失败: ${e.message}`);
  }
})();
const stdEvents = standard.events || {};

/** 全站事件名集合：反向对账的词表。只用来判断"这个字面量是不是事件名"，不是契约。 */
const vocabulary = new Set(Object.keys(stdEvents));
function siteIds() {
  if (siteArg) return [siteArg];
  return readdirSync(sitesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((id) => existsSync(path.join(sitesRoot, id, 'site.json')))
    .sort();
}
// prebuild 里不带任何参数跑：用当前工作目录反查自己是谁。
// 目录名与 site_id 不一定相同（daikuan-static ↔ daikuan、dqf-expiration-tracker ↔ dqf-tracker），所以查 frontend_path 而不是查目录名。
if (!siteArg && !all) {
  const cwd = path.resolve(process.cwd());
  const inferred = siteIds().find((id) => {
    const j = readJson(path.join(sitesRoot, id, 'site.json'));
    const dir = j.frontend_path ? path.resolve(backendArg, j.frontend_path) : '';
    return dir && dir.toLowerCase() === cwd.toLowerCase();
  });
  if (!inferred) skipAll('unmapped_cwd', `${cwd} 不在任何 config/sites/*/site.json#frontend_path 里`);
  siteArg = inferred;
}

const ids = siteIds();
for (const id of ids) {
  const f = path.join(sitesRoot, id, 'site.json');
  if (!existsSync(f)) continue;
  const j = readJson(f);
  for (const name of Object.keys(j.events || {})) vocabulary.add(name);
}

/** 递归读源码文本；返回 { text, files } */
function collectSources(dir) {
  const chunks = [];
  let files = 0;
  const walk = (cur) => {
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(cur, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(abs);
        continue;
      }
      if (!e.isFile() || !SCAN_EXT.test(e.name) || SKIP_FILE.test(abs)) continue;
      try {
        if (statSync(abs).size > 2 * 1024 * 1024) continue;
        chunks.push(readFileSync(abs, 'utf8'));
        files += 1;
      } catch {
        /* 读不动就跳过，不因单个文件阻断 */
      }
    }
  };
  walk(dir);
  return { text: chunks.join('\n'), files };
}

/** 反向：只认"明显是事件名"的三种写法 */
const EVENT_LITERAL_RE = [
  /\bevent\s*[:=]\s*['"]([a-z][a-z0-9_]{2,39})['"]/g,
  /\b(?:track|emit|send|enqueue|logEvent|reportEvent|sendEvent)\s*\(\s*['"]([a-z][a-z0-9_]{2,39})['"]/g,
  /data-event\s*=\s*['"]([a-z][a-z0-9_]{2,39})['"]/g,
];
function unregisteredLiterals(text, registered) {
  const hits = new Set();
  for (const re of EVENT_LITERAL_RE) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const name = m[1];
      if (!vocabulary.has(name)) continue; // 不在词表里 = 普通字符串，不是事件名
      if (registered.has(name)) continue; // 本站登记过
      if (stdEvents[name]?.auto_event) continue; // SDK 自动事件，站点登记与否都不影响
      hits.add(name);
    }
  }
  return [...hits].sort();
}

function checkSite(id) {
  const siteFile = path.join(sitesRoot, id, 'site.json');
  if (!existsSync(siteFile)) {
    return { site: id, skip: 'no_site_config', detail: siteFile, violations: 0 };
  }
  const site = readJson(siteFile);
  const manifestFile = path.join(backendArg, 'public', 'manifests', `${id}.json`);
  const manifest = existsSync(manifestFile) ? readJson(manifestFile) : site;
  const events = manifest.events || {};

  // 前端目录：显式参数 > site.json#frontend_path（相对后端根）> 同名目录（相对工作区）
  const candidates = [
    frontendArg,
    site.frontend_path ? path.resolve(backendArg, site.frontend_path) : '',
    path.join(Q, id),
  ].filter(Boolean);
  const frontend = candidates.find((p) => existsSync(p) && statSync(p).isDirectory());
  if (!frontend) {
    return { site: id, skip: 'no_frontend_tree', detail: candidates.join(' | '), violations: 0 };
  }

  const { text, files } = collectSources(frontend);
  const registered = new Set(Object.keys(events));

  // SDK v3 支持两种接线：`VR.init({site})` 或 <script src="/bff/js/vr-<id>.js" data-vr-site="<id>">自动初始化。
  // 只看 VR.init 会把全部存量站误判成"visit 无生产者"（2026-12-24 实测 9/9），故三种形态都算载体。
  const sdkTagRe = new RegExp(`/bff/js/vr-${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.js`);
  const carriers = {
    init: /(?:window\.)?VR\.init\s*\(/.test(text) || /data-vr-site\s*=/.test(text) || sdkTagRe.test(text),
    run: /(?:window\.)?VR\.run\s*\(/.test(text),
    consent: /(?:window\.)?VR\.setConsent\s*\(/.test(text),
    blocked: /(?:window\.)?VR\.blocked\s*\(/.test(text),
  };
  const sdkModel = carriers.init || carriers.run || carriers.consent || carriers.blocked;

  const missing = [];
  const legacyInSdk = [];
  if (sdkModel) {
    if (!carriers.init) missing.push('visit（未找到 VR.init 接线）');
    if (!carriers.run) missing.push('run_start/run_done（未找到 VR.run 接线）');
    // SDK 模型下契约里的老事件名不该再由前端产生；列出来是契约清理待办，不算漂移
    for (const name of registered) {
      if (stdEvents[name]?.auto_event) continue;
      if (['visit', 'run_start', 'run_done'].includes(name)) continue;
      legacyInSdk.push(name);
    }
  } else {
    for (const name of registered) {
      if (!name || stdEvents[name]?.auto_event) continue;
      if (!text.includes(`'${name}'`) && !text.includes(`"${name}"`)) missing.push(name);
    }
  }

  const unknown = unregisteredLiterals(text, registered);
  const violations = missing.length + unknown.length;

  return {
    site: id,
    frontend,
    files,
    model: sdkModel ? 'vr-sdk' : 'literal',
    event_count: registered.size,
    carriers: sdkModel ? carriers : undefined,
    missing,
    unknown,
    legacy_in_sdk: legacyInSdk,
    violations,
  };
}

const results = ids.map(checkSite);
const total = results.reduce((n, r) => n + (r.violations || 0), 0);
const failed = results.filter((r) => (r.violations || 0) > 0).length;

if (asJson) {
  console.log(JSON.stringify({ mode: all ? 'all' : 'site', strict, total_violations: total, sites: results }, null, 2));
} else {
  console.log('== 埋点双向静态对账（正向：登记→有生产者 / 反向：代码→已登记）==');
  for (const r of results) {
    if (r.skip) {
      console.log(`  SKIP ${r.site} :: ${r.skip}（${r.detail}）`);
      continue;
    }
    const head = `  ${r.violations ? 'FAIL' : 'PASS'} ${r.site} [${r.model}] 事件=${r.event_count} 扫描文件=${r.files}`;
    console.log(head);
    if (r.model === 'vr-sdk') {
      const c = r.carriers || {};
      console.log(`        载体: init=${c.init ? 'Y' : 'N'} run=${c.run ? 'Y' : 'N'} consent=${c.consent ? 'Y' : 'N'} blocked=${c.blocked ? 'Y' : 'N'}`);
    }
    if (r.missing.length) console.log(`        无生产者(${r.missing.length}): ${r.missing.join(', ')}`);
    if (r.unknown.length) console.log(`        未登记事件名(${r.unknown.length}): ${r.unknown.join(', ')}`);
    if (r.legacy_in_sdk?.length) {
      console.log(`        契约待清理(${r.legacy_in_sdk.length}, 不计失败): ${r.legacy_in_sdk.slice(0, 8).join(', ')}${r.legacy_in_sdk.length > 8 ? ' …' : ''}`);
    }
  }
  console.log(`\n合计：${results.length} 站，漂移 ${total} 项（${failed} 站）`);
  if (total > 0) {
    console.log(strict
      ? 'strict 模式：漂移即阻断（新站必须清干净再交付）'
      : '非 strict 模式：仅告警，exit 0（存量站先对齐；新站请用 --strict）');
    console.log('注意：字符串拼接构造的事件名会漏检；无反例时仍以 contract-check --events= 的线上实测为准。');
  }
}

process.exit(strict && total > 0 ? 1 : 0);
