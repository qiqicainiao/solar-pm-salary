#!/usr/bin/env node
// site-check 步骤 4：真实浏览器体验 U1.1–U1.8（Chrome DevTools Protocol，零额外依赖）。
//
// 强制口径（每条都来自踩过的坑）：
//   1. 每次运行用全新 Chrome 独立配置文件 + 禁缓存（旧 CSS 缓存会把"已修复"骗过去）；
//   2. 断点 390 / 768 / 1440，桌面与移动分别模拟；
//   3. 异步渲染组件二次等待（load 事件后仍要等网络空闲 + settle）；
//   4. 截图落 $B\.verify\screenshots\<date>\<site_id>\，断言落 $B\.verify\checks\<date>\U1.*__<site_id>.json。
//
// 用法：
//   node browser.mjs --site=li-resume-check              # 跑 U1.1–U1.8
//   node browser.mjs --site=li-resume-check --check=U1.1 # 单条
//   node browser.mjs --site=li-resume-check --headed --base=https://...
// 退出码：0 PASS / 1 FAIL / 2 SKIP / 3 BLOCKED / 4 SCRIPT_ERROR
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// 本文件会被 sync-agent-kit 分发到九站仓库（scripts/checks/browser.mjs），
// 因此**不得 import** shared/agent-kit 的 _lib.mjs：CI 里只有站点仓库，没有套件目录。
// 站点配置缺失时用 --origin/--sale-status 显式传入（CI 口径）。
const KIT_Q = process.env.QIANDUAN_ROOT || 'D:\\phpstudy_pro\\WWW\\qianduan';
const KIT_B = process.env.VIDRANK_API_ROOT || 'D:\\phpstudy_pro\\WWW\\vidrank-api';

function kitReadJson(file) {
  const buf = readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error(`BOM_NOT_ALLOWED: ${file}`);
  }
  return JSON.parse(buf.toString('utf8'));
}

function readSiteConfigs(root) {
  return readdirSync(path.join(root, 'config', 'sites'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const file = path.join(root, 'config', 'sites', d.name, 'site.json');
      if (!existsSync(file)) return null;
      const j = kitReadJson(file);
      return {
        config_dir: d.name,
        site_id: j.site_id,
        frontend_path: j.frontend_path,
        frontend_origin: j.frontend_origin || null,
        sale_status: j.sale_status || null,
        status: j.status || null,
      };
    })
    .filter(Boolean);
}

const EXIT = { PASS: 0, FAIL: 1, SKIP: 2, BLOCKED: 3, SCRIPT_ERROR: 4 };
const ALL_CHECKS = ['U1.1', 'U1.2', 'U1.3', 'U1.4', 'U1.5', 'U1.6', 'U1.7', 'U1.8'];
// 非 U1 的浏览器判据：只在显式 --check=<ID> 时跑（默认仍是 U1.1–U1.8，保持 site-check 步骤 4 的口径不变）
const EXT_CHECKS = ['P1.3', 'P1.5', 'D1.2', 'D1.3', 'D1.4', 'D1.5', 'D1.6', 'B1.3'];
const VIEWPORTS = [
  { width: 390, height: 844, label: '390', mobile: true },
  { width: 768, height: 1024, label: '768', mobile: false },
  { width: 1440, height: 900, label: '1440', mobile: false },
];

const B = KIT_B;
const argv = process.argv.slice(2);
const opt = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const siteId = opt('site');
if (!siteId) {
  console.error('用法: node browser.mjs --site=<site_id> [--check=U1.x[,U1.y]] [--base=<url>] [--origin=<url>] [--sale-status=on_sale] [--out=<dir>] [--shots=<dir>] [--headed]');
  process.exit(2);
}
// 本机：读后端 config/sites；CI：只有站点仓库，用 --origin/--sale-status 兜底。
let site = null;
try {
  site = readSiteConfigs(B).find((s) => s.site_id === siteId) || null;
} catch {
  site = null;
}
const cliOrigin = opt('origin') || opt('base');
if (!site) {
  if (!cliOrigin) {
    console.error(`站点未注册且未给 --origin：${siteId}`);
    process.exit(3);
  }
  site = { site_id: siteId, frontend_origin: cliOrigin, sale_status: opt('sale-status') || null };
}
const origin = (cliOrigin || site.frontend_origin || '').replace(/\/+$/, '');
if (!origin) {
  console.error(`站点 ${siteId} 无 frontend_origin，且未给 --base/--origin`);
  process.exit(3);
}

const date = opt('date') || new Date().toLocaleDateString('sv-SE');
const checksDir = opt('out') ? path.resolve(opt('out')) : path.join(B, '.verify', 'checks', date);
const shotDir = opt('shots') ? path.resolve(opt('shots')) : path.join(B, '.verify', 'screenshots', date, siteId);
mkdirSync(checksDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });

const selected = (opt('check') || 'all').split(',').map((s) => s.trim()).filter(Boolean);
const KNOWN = [...ALL_CHECKS, ...EXT_CHECKS];
const checks = selected.includes('all') ? ALL_CHECKS : selected;
const unknown = checks.filter((c) => !KNOWN.includes(c));
if (unknown.length) {
  console.error(`未知判据: ${unknown.join(',')}（支持 ${KNOWN.join('/')}）`);
  process.exit(2);
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  // GitHub Actions ubuntu-latest 预装 Chrome（Phase 2 验收通道）
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (s, n = 900) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…（截断）` : t;
};

// ---------------------------------------------------------------- 浏览器结果统一结构
/**
 * 证据脱敏：后端 `CheckArtifactIngest` 对「邮箱 / URL / 超长连续串 / 换行密度」整条拒收
 * （隐私红线，不静默截断）。页面上的报错文案经常自带链接，机器事实不该因此丢掉整条判据，
 * 所以在产物生成处就把这几类特征替换成占位符（2026-12-20 chatgpt U1.6 / gdpr D1.5 实测被拒）。
 */
function sanitizeEvidence(text) {
  return String(text ?? '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/https?:\/\/[^\s"'<>]*/gi, '[url]')
    .replace(/\S{80,}/gu, (m) => `${m.slice(0, 60)}…`);
}

function result(checkId, status, evidence, extra = {}) {
  return {
    check_id: checkId,
    status,
    site_id: siteId,
    at: new Date().toISOString(),
    evidence: sanitizeEvidence(clip(evidence)),
    fix_hint: sanitizeEvidence(extra.fix_hint || ''),
    duration_ms: extra.duration_ms || 0,
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => !['fix_hint', 'duration_ms'].includes(k))),
  };
}

if (!chromePath) {
  const r = checks.map((id) =>
    result(id, 'SKIP', '本机找不到 Chrome/Edge 可执行文件，无法做真实浏览器断言（不伪造 PASS）', {
      skip_reason: 'no_tool',
      fix_hint: '安装 Chrome，或用 CHROME_PATH 环境变量指向浏览器可执行文件',
    }),
  );
  writeArtifacts(r);
  emitAll(r);
  process.exit(EXIT.SKIP);
}

// ---------------------------------------------------------------- CDP 客户端
class Cdp {
  constructor(url) {
    this.url = url;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
      this.ws.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.id) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
          else p.resolve(msg.result);
          return;
        }
        const key = `${msg.sessionId || ''}|${msg.method}`;
        for (const h of this.handlers.get(key) || []) {
          try {
            h(msg.params);
          } catch {
            /* 监听器异常不影响主流程 */
          }
        }
      };
    });
  }

  send(method, params = {}, sessionId = null, timeoutMs = 30000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP 超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, sessionId, fn) {
    const key = `${sessionId || ''}|${method}`;
    const arr = this.handlers.get(key) || [];
    arr.push(fn);
    this.handlers.set(key, arr);
  }

  waitEvent(method, sessionId, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待事件超时: ${method}`)), timeoutMs);
      this.on(method, sessionId, (p) => {
        clearTimeout(timer);
        resolve(p);
      });
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function launchBrowser() {
  const port = await freePort();
  const profileDir = mkdtempSync(path.join(os.tmpdir(), 'site-check-chrome-'));
  const cacheDir = path.join(profileDir, 'cache');
  const args = [
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    `--disk-cache-dir=${cacheDir}`,
    '--disk-cache-size=1',
    '--media-cache-size=1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-breakpad',
    '--metrics-recording-only',
    '--mute-audio',
    '--hide-crash-restore-bubble',
    '--disable-features=Translate,MediaRouter,OptimizationHints,BackForwardCache',
    '--lang=en-US',
    '--window-size=1440,900',
    // 免费额度按「设备」计数（口径见 B1.1）。当本机默认 UA 的额度已耗尽时，
    // 按 criteria「换未耗尽额度的设备后重跑」，用独立 UA 的探测设备重新取 3 次额度。
    // 这不是伪造结论：被测的仍是同一份线上 UI，只是换了一个干净的测试设备身份。
    ...(process.env.SITE_CHECK_UA ? [`--user-agent=${process.env.SITE_CHECK_UA}`] : []),
    // root 身份跑 Chromium 必须关沙箱（GitHub runner 是非 root，服务器 cron 是 root），否则调试端口 30s 不就绪
    ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    ...(hasFlag('headed') ? [] : ['--headless=new']),
    'about:blank',
  ];
  const proc = spawn(chromePath, args, { stdio: 'ignore', windowsHide: true });
  const deadline = Date.now() + 30000;
  let wsUrl = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) {
        const j = await res.json();
        wsUrl = j.webSocketDebuggerUrl;
        if (wsUrl) break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  if (!wsUrl) {
    killProc(proc, profileDir);
    throw new Error('Chrome 调试端口 30s 内未就绪');
  }
  return { proc, profileDir, wsUrl };
}

function killProc(proc, profileDir) {
  try {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    try {
      proc.kill();
    } catch {
      /* 忽略 */
    }
  }
  setTimeout(() => {
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
  }, 500);
}

// ---------------------------------------------------------------- 页面会话
class Page {
  constructor(cdp, sid, state) {
    this.cdp = cdp;
    this.sid = sid;
    this.state = state;
  }

  call(method, params = {}, timeout = 30000) {
    return this.cdp.send(method, params, this.sid, timeout);
  }

  async eval(body, timeout = 20000) {
    const r = await this.call(
      'Runtime.evaluate',
      { expression: `(async()=>{${body}})()`, awaitPromise: true, returnByValue: true, userGesture: true },
      timeout,
    );
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception?.description || r.exceptionDetails.text || '未知异常';
      throw new Error(`页面脚本异常: ${clip(d, 200)}`);
    }
    return r.result?.value;
  }

  async viewport(vp) {
    await this.call('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: !!vp.mobile,
      screenWidth: vp.width,
      screenHeight: vp.height,
    });
    await sleep(250);
  }

  async goto(url, settleMs = 1400) {
    this.state.active = 0;
    const loaded = this.cdp.waitEvent('Page.loadEventFired', this.sid, 45000).catch(() => null);
    await this.call('Page.navigate', { url }, 45000);
    await loaded;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const ready = await this.eval('return document.readyState', 5000).catch(() => null);
      if (ready === 'complete' && this.state.active <= 0) break;
      await sleep(120);
    }
    // 二次等待：岛屿 hydration / 字体 / 异步组件
    await sleep(settleMs);
  }

  async screenshot(name) {
    const { data } = await this.call('Page.captureScreenshot', { format: 'png' }, 30000);
    const file = path.join(shotDir, `${name}.png`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  async clickSelector(selector) {
    const box = await this.eval(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    if (!box) return false;
    await this.clickAt(box.x, box.y);
    return true;
  }

  async clickAt(x, y) {
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 });
    await this.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async key(keyName, code, keyCode) {
    await this.call('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  }
}

const TEST_SESSIONS = [];
const PROBE_TOKEN = process.env.SITE_CHECK_PROBE_TOKEN || '';

async function newPage(cdp, siteId) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const state = { consoleErrors: [], active: 0, requests: 0, responses: [] };
  const page = new Page(cdp, sessionId, state);

  cdp.on('Runtime.consoleAPICalled', sessionId, (p) => {
    if (p.type !== 'error') return;
    const text = (p.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
    state.consoleErrors.push(`console.error: ${clip(text, 200)}`);
  });
  cdp.on('Runtime.exceptionThrown', sessionId, (p) => {
    const d = p.exceptionDetails;
    state.consoleErrors.push(`uncaught: ${clip(d?.exception?.description || d?.text || '未知异常', 200)}`);
  });
  cdp.on('Log.entryAdded', sessionId, (p) => {
    if (p.entry?.level !== 'error') return;
    const t = `${p.entry.text || ''} ${p.entry.url || ''}`;
    if (/favicon|ERR_BLOCKED_BY_CLIENT|devtools/i.test(t)) return;
    state.consoleErrors.push(`log.error: ${clip(t, 200)}`);
  });
  cdp.on('Network.requestWillBeSent', sessionId, () => {
    state.active += 1;
    state.requests += 1;
  });
  cdp.on('Network.responseReceived', sessionId, (p) => {
    state.responses.push({
      url: p.response?.url || '',
      status: p.response?.status || 0,
      mime: p.response?.mimeType || '',
    });
    if (state.responses.length > 600) state.responses.shift();
  });
  const done = () => {
    state.active = Math.max(0, state.active - 1);
  };
  cdp.on('Network.loadingFinished', sessionId, done);
  cdp.on('Network.loadingFailed', sessionId, done);

  await page.call('Page.enable');
  await page.call('Runtime.enable');
  await page.call('Network.enable');
  await page.call('Log.enable');
  await page.call('Network.setCacheDisabled', { cacheDisabled: true });
  await page.call('Network.setBypassServiceWorker', { bypass: true }).catch(() => null);
  const testSess = `${siteId}:e2e:${randomBytes(16).toString('hex')}`;
  TEST_SESSIONS.push(testSess);
  await page.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { sessionStorage.setItem('vr_sess_v1', ${JSON.stringify(testSess)}); } catch {}`,
  });
  if (PROBE_TOKEN !== '') {
    const nonce = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    await page.call('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const nativeFetch = window.fetch.bind(window);
        const token = ${JSON.stringify(PROBE_TOKEN)};
        const checkPath = ${JSON.stringify(`/bff/${siteId}/check`)};
        let seq = 0;
        window.fetch = function(input, init) {
          const raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
          const url = new URL(raw, location.origin);
          if (url.origin === location.origin && url.pathname === checkPath) {
            const headers = new Headers((init && init.headers) || (input && input.headers) || undefined);
            headers.set('X-Probe-Token', token);
            headers.set('X-Usage-Id', 'probe-${nonce}-' + (++seq));
            return nativeFetch(input, Object.assign({}, init || {}, { headers }));
          }
          return nativeFetch(input, init);
        };
      })();`,
    });
  }
  page.targetId = targetId;
  return page;
}

// ---------------------------------------------------------------- 页面操作通用件
const PROBE_RESUME = [
  'Jordan Ellis — Product Marketing Manager',
  'jordan.ellis@example.com · Austin, TX · linkedin.com/in/jordanellis',
  'SUMMARY: Ten years of B2B SaaS marketing across lifecycle, content, and product launch.',
  'EXPERIENCE',
  'Senior Product Marketing Manager, Northwind Analytics — Jan 2019 to Mar 2023',
  'Owned positioning for two analytics suites; led 4 launches and grew trial activation 31%.',
  'Product Marketing Manager, Brightline Labs — Jun 2016 to Dec 2018',
  'Built the first sales enablement library and ran 40+ competitive analyses.',
  'EDUCATION: BA Communications, University of Texas at Austin, 2012',
  'SKILLS: positioning, competitive analysis, lifecycle email, pricing research, SQL basics',
].join('\n');

const PROBE_LINKEDIN = [
  'Jordan Ellis — Product Marketing Manager at Northwind Analytics',
  'About: Ten years in B2B SaaS marketing, focused on positioning and launches.',
  'Experience',
  'Director of Product Marketing, Northwind Analytics — January 2019 - March 2023',
  'Led go-to-market for two analytics suites and grew trial activation by 31%.',
  'Product Marketing Manager, Brightline Labs — June 2016 - December 2018',
  'Built the sales enablement library and ran competitive analyses.',
  'Skills: positioning, competitive analysis, lifecycle email, pricing research',
].join('\n');

async function fillInputs(page) {
  // 日期类输入的探针值在 Node 侧算好再注入：eval 串里不能再嵌套模板字符串
  const vrFuture = new Date(Date.now() + 90 * 86400000);
  const vrPad = (n) => String(n).padStart(2, '0');
  const vrYmd = `${vrFuture.getFullYear()}-${vrPad(vrFuture.getMonth() + 1)}-${vrPad(vrFuture.getDate())}`;
  const vrMonth = vrYmd.slice(0, 7);
  const vrWeek = `${vrYmd.slice(0, 4)}-W01`;
  const vrDatetime = `${vrYmd}T12:00`;
  return page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const setVal = (el, v) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const A = ${JSON.stringify(PROBE_RESUME)};
    const Bv = ${JSON.stringify(PROBE_LINKEDIN)};
    // 2026-12-17（M7 交叉结论 U1.1/U1.2）：原件只认 text/search/url/email，
    // takehome 这类"只有 number 输入"的站会被误判成"页面没有可填字段"。
    // 2026-12-20（Phase 2 CI 试点）：dqf 这类"只靠日期选择"的工具站同样会被误判，
    // 统一把 date/month/week/datetime-local 纳入可填字段，否则 U1.1/U1.2/U1.7 全是假红。
    const fields = [...document.querySelectorAll('textarea, input[type=text], input[type=search], input[type=url], input[type=email], input[type=number], input[type=tel], input[type=date], input[type=month], input[type=week], input[type=datetime-local], input:not([type])')].filter(visible);
    let filled = 0;
    const names = [];
    const YMD = ${JSON.stringify(vrYmd)};
    const MONTH = ${JSON.stringify(vrMonth)};
    const WEEK = ${JSON.stringify(vrWeek)};
    const DATETIME = ${JSON.stringify(vrDatetime)};
    for (const el of fields) {
      if (filled >= 6) break;
      if (el.disabled || el.readOnly) continue;
      // 数值框塞文本会被浏览器清成空串（等于没填），按类型给一个可过校验的值
      // 2026-12-19：URL 框塞简历文本 → 页面报 "Only http/https URLs" → 点按钮无结果（chatgpt U1.1 假红）
      const type = (el.type || '').toLowerCase();
      let v = type === 'number' || type === 'tel' || type === 'range'
        ? '5000'
        : type === 'url'
          ? 'https://example.com'
          : type === 'email'
            ? 'probe@example.com'
            : type === 'date'
              ? YMD
              : type === 'month'
                ? MONTH
                : type === 'week'
                  ? WEEK
                  : type === 'datetime-local'
                    ? DATETIME
                    : (filled === 0 ? A : Bv);
      // 2026-12-20（youtube-tag U1.1 假红）：探针样例是整段简历，塞进 maxlength=200 的"主题"框会被
      // 前端校验拦下（"Topic must be 200 characters or fewer"），于是连请求都不发、也没有 console error，
      // 被误判成"点按钮没结果"。按 maxlength 截断是浏览器的正常输入约束，不是伪造。
      if (typeof el.maxLength === 'number' && el.maxLength > 0 && v.length > el.maxLength) {
        v = v.slice(0, el.maxLength);
      }
      setVal(el, v);
      names.push(el.id || el.name || el.tagName);
      filled += 1;
    }
    // 选择器补位（2026-12-17）：state/experience 这类 <select> 不填，表单校验永远过不了，
    // 结果区不会出现 —— 会被误判成"站点不产出结果"（U1.1/U1.2 假红）。
    const selects = [...document.querySelectorAll('select')].filter(visible);
    let picked = 0;
    for (const el of selects) {
      if (picked >= 4) break;
      if (el.disabled) continue;
      const opts = [...el.options].filter((o) => !o.disabled && o.value !== '');
      if (!opts.length) continue;
      el.value = opts[0].value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      names.push(el.id || el.name || 'select');
      picked += 1;
    }
    return { total: fields.length, filled, selects: picked, names };
  `);
}

/**
 * 关掉 consent / cookie 横幅。
 *
 * 为什么必须有：九站的匿名访问计数横幅是 fixed 遮罩，会盖住主按钮 ——
 * 探针点不到按钮或点到别的东西，就变成"25s 无结果"的假红（audiogram U1.1 实测）。
 * 只处理文案含 cookie/consent/privacy/page-visit 的容器；优先点 Accept，点不到才移除该节点。
 */
async function dismissConsent(page) {
  return page
    .eval(`
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const boxes = [...document.querySelectorAll(
        '[id*="consent" i], [class*="consent" i], [id*="cookie" i], [class*="cookie" i], [role="dialog"], [aria-modal="true"]'
      )].filter(visible);
      for (const box of boxes) {
        const t = (box.innerText || '').toLowerCase();
        if (!/cookie|consent|privacy|page-visit|anonymous/.test(t)) continue;
        const btns = [...box.querySelectorAll('button, [role="button"], a')].filter(visible);
        const accept = btns.find((b) => /^(accept|accept all|agree|allow|got it|ok|okay|i agree|接受|同意|允许)/i.test((b.innerText || '').trim()))
          || [...document.querySelectorAll('button, [role="button"]')]
            .filter(visible)
            .find((b) => /^(accept|accept all|agree|allow|got it|okay|i agree|接受|同意|允许)/i.test((b.innerText || '').trim()));
        if (accept) {
          accept.click();
          return 'clicked:' + (accept.innerText || '').trim().slice(0, 16);
        }
        box.remove();
        return 'removed';
      }
      return '';
    `)
    .catch(() => '');
}

async function findSubmit(page) {
  return page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const score = (el) => {
      const t = (el.textContent || '').trim().toLowerCase();
      let s = 0;
      if (el.type === 'submit') s += 3;
      // 主按钮必须是"动作"：generate/run/check/… 是加分的动作词
      if (/generate|render|create|run|check|analy|compare|scan|start|submit|build|convert|track|get started|begin|go\\b/.test(t)) s += 5;
      // 2026-12-30（dqf U1.1/U1.2 假红）：空态引导按钮「Add your first driver」没有动作词时得 0 分，
      // 会被「Recheck now」（命中 check +5）抢走 —— 但零记录时"复检"必然被产品正确拒绝（dqf 原文：
      // Recheck needs at least one saved driver）。首件/引导类按钮才是真主行动。
      if (/\\badd\\b|add your|first|get started/i.test(t)) s += 5;
      if (el.closest('form')) s += 2;
      if (/cancel|reset|close|sign in|log in|login|pricing|upgrade|remove|delete/i.test(t)) s -= 6;
      // 2026-12-19：配置类按钮（Save current colors / preset / theme / font）曾在 audiogram 被当成主按钮，
      // 点它永远不产出结果 → U1.1 假红。凡是"设置/导出/复制"类一律重罚。
      if (/save|preset|color|colour|theme|font|style|layout|custom|download|copy|share|export|upload|choose|browse|clear|delete|logout|language|简体|中文|设置|下载|复制|导出/i.test(t)) s -= 8;
      if (el.disabled) s -= 10;
      return s;
    };
    const cands = [...document.querySelectorAll('form button[type=submit], form button, button[type=submit], button, [role=button], input[type=submit]')]
      .filter((el) => visible(el));
    const ranked = cands.map((el) => ({ el, s: score(el) })).sort((a, b) => b.s - a.s);
    const best = ranked[0];
    if (!best) return null;
    document.querySelectorAll('[data-sitecheck-target]').forEach((el) => el.removeAttribute('data-sitecheck-target'));
    best.el.setAttribute('data-sitecheck-target', '1');
    best.el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    const r = best.el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    const obstructedBy = top && top !== best.el && !best.el.contains(top)
      ? (top.tagName.toLowerCase() + (top.id ? '#' + top.id : '') + (top.className && typeof top.className === 'string' ? '.' + top.className.split(' ')[0] : ''))
      : '';
    return {
      x,
      y,
      text: (best.el.textContent || '').trim().slice(0, 40),
      score: best.s,
      disabled: !!best.el.disabled,
      obstructedBy,
    };
  `);
}

/** 点主按钮：点被遮挡时改用脚本点击，并把遮挡物写进证据（不掩盖真实遮挡问题） */
async function activateSubmit(page, info) {
  const target = info || (await findSubmit(page));
  if (!target) return null;
  if (target.obstructedBy) {
    await page.eval(`
      const el = document.querySelector('[data-sitecheck-target="1"]');
      if (el) el.click();
      return true;
    `);
    return { ...target, synthetic: true };
  }
  await page.clickAt(target.x, target.y);
  return { ...target, synthetic: false };
}

/**
 * 首页没有表单时，点一次「开始/进入工具」Cta 再填。
 *
 * 为什么必须有（2026-12-20 Phase 2 CI 试点）：dqf 这类站的首页是落地页，
 * 表单在 /tracker；探针只看首页就判「输入框 0 个 → U1.1 FAIL」，是假红。
 * 只点一次、只认动作词，登录/定价/文档类一律不点。
 */
async function clickStartCta(page) {
  const hit = await page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const good = /start tracking|start now|get started|open tracker|open app|try now|try it|start|begin|create|add item|new item/i;
    const bad = /sign in|log in|login|sign up|register|pricing|upgrade|subscribe|checkout|docs|guide|faq|privacy|terms|download|share/i;
    const cands = [...document.querySelectorAll('a, button, [role=button]')].filter(visible);
    for (const el of cands) {
      const t = (el.textContent || '').trim();
      if (!t || t.length > 40 || bad.test(t) || !good.test(t)) continue;
      el.setAttribute('data-sitecheck-cta', '1');
      return { text: t.slice(0, 40), href: el.getAttribute('href') || '' };
    }
    return null;
  `);
  if (!hit) return null;
  await page.eval(`
    const el = document.querySelector('[data-sitecheck-cta="1"]');
    if (el) el.click();
    return true;
  `);
  await sleep(900);
  return hit;
}

/** 当前页面有多少可见的可交互字段 */
async function visibleFieldCount(page) {
  return page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    return [...document.querySelectorAll('input, textarea, select')].filter(visible).length;
  `);
}

/** 「新增第一条」按钮（落地页 → 空工作区 → 需要先加一条记录才出现日期字段） */
async function clickAddCta(page) {
  const hit = await page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const good = /add (your )?(first )?(driver|item|row|record|entry|product|vehicle)|add driver|add item|new driver|create driver|add another|new entry|新增|添加/i;
    const bad = /sign in|log in|login|sign up|pricing|upgrade|subscribe|checkout|import|export|download|clear|delete|remove/i;
    const cands = [...document.querySelectorAll('button, [role=button], a')].filter(visible);
    for (const el of cands) {
      const t = (el.textContent || '').trim();
      if (!t || t.length > 40 || bad.test(t) || !good.test(t)) continue;
      el.setAttribute('data-sitecheck-add', '1');
      return { text: t.slice(0, 40) };
    }
    return null;
  `);
  if (!hit) return null;
  await page.eval(`
    const el = document.querySelector('[data-sitecheck-add="1"]');
    if (el) el.click();
    return true;
  `);
  await sleep(700);
  return hit;
}

/** 当前页面有没有可交互字段；没有就点一次开始 Cta（返回点击信息或 null）。 */
async function ensureFormReady(page) {
  if ((await visibleFieldCount(page)) > 0) return null;
  const start = await clickStartCta(page);
  if ((await visibleFieldCount(page)) > 0) return start;
  const add = await clickAddCta(page);
  if (add) {
    return { text: start ? `${start.text} → ${add.text}` : add.text, href: start?.href || '' };
  }
  return start;
}

async function resultSnapshot(page) {
  return page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const zones = [...document.querySelectorAll('[id*="result" i], [class*="result" i], [aria-live]')].filter(visible);
    const texts = zones.map((z) => (z.innerText || '').trim());
    const sorted = texts.slice().sort((a, b) => b.length - a.length);
    const dialogs = [...document.querySelectorAll('[role="dialog"], [id*="modal" i], [class*="modal" i]')]
      .filter(visible)
      .map((d) => (d.innerText || '').trim().slice(0, 100))
      .filter((t) => t.length > 0);
    // 媒体类结果（音频转视频/canvas 工具）：文本口径永远抓不到，必须认 <video> 就绪
    const videos = [...document.querySelectorAll('video')]
      .filter(visible)
      .filter((v) => v.readyState >= 2 || v.duration > 0);
    // canvas 类工具的结果是像素而不是文本：文本口径抓不到，不能据此判 FAIL
    const canvases = [...document.querySelectorAll('canvas')]
      .filter(visible)
      .filter((c) => c.width >= 200 && c.height >= 120).length;
    return { len: sorted[0] ? sorted[0].length : 0, text: (sorted[0] || '').slice(0, 240), dialogs, zones: texts, videos: videos.length, videoDuration: videos[0] ? videos[0].duration : 0, canvases };
  `);
}

// 额度耗尽/必须登录这类"环境态"不是产品缺陷，要单独识别成 BLOCKED，不能记 FAIL
async function quotaSignal(page) {
  return page
    .eval(`
      // 导航/首帧期间 document.body 可能是 null（脚本在 DOM 建好前跑），此时按空文本处理
      const t = ((document.body ? document.body.innerText : '') || '').slice(0, 30000);
      const m = t.match(/(used all (\\d+ )?free checks|no free checks left|free checks? (remaining|left)[^0-9]{0,4}0|quota (exceeded|reached)|daily limit reached|sign in to continue|log in to continue)/i);
      return m ? m[0] : '';
    `)
    .catch(() => '');
}

// 结果判定用"新出现的结果文案"，避免把首屏已存在的大段文案（如再来一次横幅）当成结果；
// 空的结果区在 baseline 里根本不可见（高度 0），所以必须用文本集合比对而不是下标。
async function waitForResult(page, baselineZones, timeoutMs = 25000, baselineVideos = 0, resultSel = '', baselineText = '') {
  const t0 = Date.now();
  const baselineSet = new Set(baselineZones || []);
  let last = { len: 0, text: '', dialogs: [], zones: [], videos: 0 };
  let quota = '';
  let tick = 0;
  while (Date.now() - t0 < timeoutMs) {
    // 契约优先：结果容器（experience.journey.result）出现非空且不同于基线的文本即算拿到结果
    if (resultSel) {
      const t = await page
        .eval(`const el = document.querySelector(${JSON.stringify(resultSel)}); return el ? (el.innerText || '').trim() : '';`)
        .catch(() => '');
      if (t.length >= 20 && t !== baselineText) {
        return { ok: true, ms: Date.now() - t0, len: t.length, text: t.slice(0, 240), zones: [], videos: 0, quota: '' };
      }
    }
    last = await resultSnapshot(page).catch(() => last);
    // 媒体产出（audiogram 这类"音频→视频"工具）：首屏没有 <video>，产出后才有
    if ((last.videos || 0) > baselineVideos) {
      return {
        ok: true,
        ms: Date.now() - t0,
        ...last,
        len: Math.max(60, last.len),
        text: `[media] video ready（duration=${Number(last.videoDuration || 0).toFixed(1)}s）`,
        quota: '',
      };
    }
    const fresh = (last.zones || []).find((t) => t.length >= 60 && !baselineSet.has(t));
    if (fresh) {
      return { ok: true, ms: Date.now() - t0, ...last, len: fresh.length, text: fresh.slice(0, 240), quota: '' };
    }
    if (tick % 5 === 0) {
      quota = await quotaSignal(page);
      if (quota) break;
    }
    tick += 1;
    await sleep(200);
  }
  return { ok: false, ms: Date.now() - t0, ...last, quota };
}

/**
 * 异步站的等待预算：取自体验契约 `experience.journey.async_budget_ms`（shared/sites.meta.json）。
 *
 * 2026-12-30（chatgpt U1.1/U1.2）：固定 25s 会把"任务已受理、结果 30–60s 才回"读成"没有结果"——
 * chatgpt 的契约已写明 `async:true, async_budget_ms:60000`，探针却不看。只在 async=true 时放宽；
 * 读不到契约（站点仓库 / CI 没有套件目录）返回 0，调用方回落 25000，口径与改前一致。
 */
/**
 * 体验契约里的旅程选择器（`experience.journey.input/result`）。
 *
 * 2026-12-30（chatgpt U1.1）：站点契约已写明结果容器（`#results-root`），探针却用"任意新出现
 * ≥60 字文本区块"猜，异步结果渲染在猜不到的区域里就判成"没结果"。读不到契约返回空串，行为不变。
 */
function journeyContract() {
  try {
    const j = kitReadJson(path.join(KIT_Q, 'shared', 'sites.meta.json'));
    const entry = (j.sites || []).find((s) => s.site_id === siteId);
    const journey = entry && entry.experience ? entry.experience.journey : null;
    return {
      input: journey && typeof journey.input === 'string' ? journey.input : '',
      result: journey && typeof journey.result === 'string' ? journey.result : '',
    };
  } catch {
    return { input: '', result: '' };
  }
}

function asyncJourneyBudgetMs() {
  try {
    const j = kitReadJson(path.join(KIT_Q, 'shared', 'sites.meta.json'));
    const entry = (j.sites || []).find((s) => s.site_id === siteId);
    const journey = entry && entry.experience ? entry.experience.journey : null;
    if (!journey || journey.async !== true) return 0;
    const ms = Number(journey.async_budget_ms) || 0;
    return ms >= 5000 ? Math.min(ms, 120000) : 0;
  } catch {
    return 0;
  }
}

/**
 * 主旅程：打开首页 → 填表单 → 点主按钮 → 等结果。
 * 返回：{ok, ms, steps, filled, submitText, resultText, dialogs, errors, shot}
 */
async function runJourney(page, { viewport = VIEWPORTS[2], shotPrefix = 'journey', timeoutMs = Number(process.env.SITE_CHECK_RESULT_TIMEOUT_MS) || asyncJourneyBudgetMs() || 25000 } = {}) {
  await page.viewport(viewport);
  await page.goto(origin);
  // 2026-12-20（youtube-tag U1.1 假红）：只等 300ms 时 Astro 岛的 click 处理还没绑上，
  // 探针点「Generate Tags & Titles」等于点了个没监听的按钮 —— 不出结果、也没有 console error。
  // 真浏览器里人工输入速度足够慢，所以永远复现不了。这里先等首屏脚本跑完再填。
  await sleep(1200);
  // 先关 consent 遮罩：它盖住主按钮时，点击会落到横幅上（旧实现只把遮挡写进证据，仍点不中）
  const consent = await dismissConsent(page);
  if (consent) await sleep(250);
  // 落地页 → 表单页：首页没有字段时点一次「开始」入口（dqf 这类站）
  const nav = await ensureFormReady(page);
  if (nav) await sleep(300);
  const baseline = await resultSnapshot(page).catch(() => ({ len: 0, zones: [] }));
  const liveStart = Date.now();
  const contract = journeyContract();
  const baselineText = contract.result
    ? await page
        .eval(`const el = document.querySelector(${JSON.stringify(contract.result)}); return el ? (el.innerText || '').trim() : '';`)
        .catch(() => '')
    : '';

  const fill = await fillInputs(page);
  if (!fill.filled) {
    await page.screenshot(`${shotPrefix}-no-input`);
    return {
      ok: false,
      reason: `首页${nav ? `（已点「${nav.text}」）` : ''}仍没有可填输入（字段 ${fill.total} 个），无法自动走主旅程`,
      steps: nav ? 2 : 1,
      fill,
      errors: page.state.consoleErrors,
    };
  }
  const submit = await findSubmit(page);
  // 填值与 click 之间给框架一次 effect/状态同步（React/Vue/Astro 的受控输入）
  await sleep(200);
  // 「填完即算」的工具没有提交按钮：填完日期后结果区已经出现，再点任何按钮都是多余动作
  // （2026-12-20：dqf 填完 6 个日期结果已渲染，旧逻辑会去点「Remove driver」误删记录）
  const live = await resultSnapshot(page).catch(() => ({ text: '', zones: [], canvases: 0 }));
  if ((live.text || '').length > ((baseline.text || '').length + 20)
      || (live.zones || []).length > (baseline.zones || []).length) {
    return {
      ok: true,
      ms: Date.now() - liveStart,
      steps: 2,
      fill,
      submitText: '(填完即出结果)',
      resultText: live.text || '',
      canvases: live.canvases || 0,
      dialogs: [],
      quota: '',
      errors: page.state.consoleErrors.slice(),
      shot: await page.screenshot(`${shotPrefix}-live-${Date.now()}`),
    };
  }
  if (!submit) {
    await page.screenshot(`${shotPrefix}-no-submit`);
    return { ok: false, reason: '找不到主按钮（form/button），无法自动走主旅程', steps: 1, fill, errors: page.state.consoleErrors };
  }
  // 主按钮禁用 = 探针满足不了前置条件（典型：需要先上传音频文件），不是产品缺陷。
  // 旧实现会去点旁边"Save current colors"，得到"25s 无结果"的假红（audiogram U1.1 实测）。
  if (submit.disabled) {
    const shot = await page.screenshot(`${shotPrefix}-submit-disabled`);
    return {
      ok: false,
      submitDisabled: true,
      reason: `主按钮「${submit.text}」为禁用态（需先上传文件/登录等探针无法自动满足的前置）`,
      steps: 1,
      fill,
      submitText: submit.text,
      dialogs: [],
      errors: page.state.consoleErrors,
      shot,
    };
  }
  const t0 = Date.now();
  const clicked = await activateSubmit(page, submit);
  // 有些工具是两段式：先"试用示例/载入样例"，再"生成/渲染"。第一段 10s 没结果就补点第二段主按钮。
  // 异步站（契约 async_budget_ms）第一段直接用完整预算，不再 10s 就换手 ——
  // 2026-12-30（chatgpt U1.1/U1.2）：10s 时按钮已变 Cancel，旧逻辑把 "Cancel" 当第二段点掉，
  // 于是审计被取消、结果永远不出现（证据里出现两个 job_id 正是这两次提交）。
  const firstWait = asyncJourneyBudgetMs() > 0 ? timeoutMs : Math.min(10000, timeoutMs);
  let res = await waitForResult(page, baseline.zones || [], firstWait, baseline.videos || 0, contract.result, baselineText);
  let submitText = submit.text;
  if (!res.ok) {
    const second = await findSubmit(page);
    const secondIsStop = second ? /cancel|stop|abort/i.test(second.text) : false;
    if (second && !second.disabled && second.text !== submit.text && !secondIsStop) {
      await activateSubmit(page, second);
      submitText = `${submit.text} → ${second.text}`;
      res = await waitForResult(page, baseline.zones || [], Math.max(6000, timeoutMs - firstWait), baseline.videos || 0, contract.result, baselineText);
    } else {
      res = await waitForResult(page, baseline.zones || [], Math.max(0, timeoutMs - firstWait), baseline.videos || 0, contract.result, baselineText);
    }
  }
  const ms = Date.now() - t0;
  const shot = await page.screenshot(`${shotPrefix}-${Date.now()}`);
  // 诊断用：本次旅程里打过的业务接口（方法看不到，但 url+status 足够区分「没发请求」和「发了但被拒」）
  const api = (page.state.responses || [])
    .filter((r) => /\/bff\/|\/api\//.test(r.url))
    .slice(-3)
    .map((r) => `${String(r.url).replace(/^https?:\/\/[^/]+/, '')}:${r.status}`);
  return {
    ok: res.ok,
    ms,
    steps: 2,
    fill,
    submitText,
    obstructedBy: clicked?.obstructedBy || '',
    consent: consent || '',
    resultText: res.text,
    canvases: res.canvases || 0,
    dialogs: res.dialogs,
    quota: res.quota || '',
    errors: page.state.consoleErrors.slice(),
    api,
    shot,
  };
}

// ---------------------------------------------------------------- 各判据
const runners = {};

runners['U1.1'] = async (page) => {
  const j = await runJourney(page, { shotPrefix: 'U1.1' });
  if (!j.fill?.filled) {
    return result('U1.1', 'FAIL', `主旅程走不通：${j.reason}；console error ${j.errors.length} 条`, {
      fix_hint: '检查首屏工具表单是否可交互（是否被弹窗/付费墙拦截）',
      artifact: j.shot,
    });
  }
  if (j.submitDisabled) {
    return result('U1.1', 'SKIP', `无法自动走主旅程：${j.reason}；已填 ${j.fill.filled} 项`, {
      skip_reason: 'no_sample',
      fix_hint: '用真实浏览器手动补前置素材后人工验收；或给工具提供可脚本化的示例数据',
      artifact: j.shot,
    });
  }
  if (!j.ok && (j.canvases || 0) > 0) {
    return result('U1.1', 'SKIP', `文本口径判不了：页面有 ${j.canvases} 个可视 canvas（结果以像素呈现），点「${j.submitText}」后无文本结果`, {
      skip_reason: 'no_sample',
      fix_hint: 'canvas 类工具需人工或像素比对验收；给探测入口提供可脚本化的"样例→生成"路径更佳',
      artifact: j.shot,
    });
  }
  if (!j.ok && j.quota) {
    return result('U1.1', 'BLOCKED', `主旅程被环境态阻断：页面出现「${clip(j.quota, 120)}」；填了 ${j.fill.filled} 项、点「${j.submitText}」后无结果`, {
      skip_reason: 'blocked',
      fix_hint: '换未耗尽额度的设备/登录态后重跑；这不是产品缺陷，不能记 FAIL',
      artifact: j.shot,
    });
  }
  if (!j.ok) {
    return result(
      'U1.1',
      'FAIL',
      `主旅程未产出结果：填了 ${j.fill.filled} 个输入、点「${j.submitText}」后 ${Math.round((j.ms || 0) / 1000)}s 内结果区没有变化；弹窗=${(j.dialogs || []).join(' | ') || '无'}；consent=${j.consent || '无'}；console error ${j.errors.length} 条；业务接口=${(j.api || []).join(', ') || '未发请求'}`,
      { fix_hint: '逐步排查提交后是否报错/被登录拦截/结果区未渲染', artifact: j.shot },
    );
  }
  const blockingDialogs = (j.dialogs || []).filter((d) =>
    /(sign in|log in|login|sign up|paywall|upgrade|subscribe|checkout|purchase|locked|quota)/i.test(d),
  );
  const pass = j.steps <= 3 && blockingDialogs.length === 0;
  return result(
    'U1.1',
    pass ? 'PASS' : 'FAIL',
    `${j.steps} 步到结果（首页→填 ${j.fill.filled} 项→点「${j.submitText}」）；结果区 ${j.resultText.length} 字；耗时 ${j.ms}ms；` +
      `阻断弹窗=${blockingDialogs.join(' | ') || '无'}；其他弹窗 ${Math.max(0, (j.dialogs || []).length - blockingDialogs.length)} 个（不计阻断）`,
    { fix_hint: pass ? '' : '减少到结果的必填步骤或去掉提交后弹出的登录/付费拦截', artifact: j.shot },
  );
};

runners['U1.2'] = async (page) => {
  const j = await runJourney(page, { shotPrefix: 'U1.2' });
  if (j.submitDisabled) {
    return result('U1.2', 'SKIP', `无法测量关键耗时：${j.reason}`, {
      skip_reason: 'no_sample',
      fix_hint: '先让主按钮在无素材时也可点（或提供示例数据），再测 U1.1/U1.2',
      artifact: j.shot,
    });
  }
  if (!j.submitDisabled && !j.ok && (j.canvases || 0) > 0) {
    return result('U1.2', 'SKIP', `无法测量关键耗时：结果以 canvas 像素呈现（${j.canvases} 个），文本口径无结果`, {
      skip_reason: 'no_sample',
      fix_hint: 'canvas 类工具需人工计时或像素比对',
      artifact: j.shot,
    });
  }
  if (!j.ok && j.quota) {
    return result('U1.2', 'BLOCKED', `无法测量关键耗时：页面出现「${clip(j.quota, 120)}」，主旅程被环境态阻断`, {
      skip_reason: 'blocked',
      fix_hint: '换未耗尽额度的设备/登录态后重跑',
      artifact: j.shot,
    });
  }
  if (!j.ok) {
    return result('U1.2', 'FAIL', `无法测量关键耗时：主旅程未产出结果（耗时 ${j.ms}ms 后放弃）`, {
      fix_hint: '先修 U1.1',
      artifact: j.shot,
    });
  }
  const status = j.ms <= 5000 ? 'PASS' : 'FAIL';
  const risk = j.ms > 2000 && j.ms <= 5000 ? '；处于 2–5s 风险带' : '';
  return result('U1.2', status, `点击到结果可见 ${j.ms}ms（阈值：≤2000 PASS、>5000 FAIL）${risk}`, {
    fix_hint: status === 'PASS' ? '' : '把结果首屏渲染或后端调用降到 5s 内，并给进度反馈',
    artifact: j.shot,
  });
};

runners['U1.3'] = async (page) => {
  const j = await runJourney(page, { shotPrefix: 'U1.3' });
  const errors = j.errors || [];
  const status = errors.length === 0 ? 'PASS' : 'FAIL';
  const quotaNote = j.quota ? `；注意：本次主旅程被「${clip(j.quota, 60)}」阻断，只覆盖了到该状态为止的控制台` : '';
  return result(
    'U1.3',
    status,
    (errors.length === 0
      ? `主旅程全程 console error 0 条（已排除 favicon/ERR_BLOCKED_BY_CLIENT 噪声）`
      : `console error ${errors.length} 条：${errors.slice(0, 4).join(' | ')}`) + quotaNote,
    { fix_hint: status === 'PASS' ? '' : '按证据里的第一条 error 修；warning 不计 FAIL', artifact: j.shot },
  );
};

runners['U1.4'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const body = getComputedStyle(document.body);
    const family = body.fontFamily || '';
    const first = family.split(',')[0].replace(/["']/g, '').trim();
    let fontOk = true;
    try { fontOk = first ? document.fonts.check('16px "' + first + '"') : true; } catch { fontOk = true; }
    const targets = [...document.querySelectorAll('button, [role="button"], input[type="submit"], .btn, a.btn')].filter(visible);
    const small = targets
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter((x) => x.r.width < 44 || x.r.height < 44)
      .map((x) => {
        const label = (x.el.textContent || x.el.getAttribute('aria-label') || x.el.tagName).trim().slice(0, 24);
        return label + '(' + Math.round(x.r.width) + 'x' + Math.round(x.r.height) + ')';
      });
    const traces = [];
    for (const el of [...document.querySelectorAll('body *')].filter(visible).slice(0, 4000)) {
      const s = getComputedStyle(el);
      if (s.webkitBackgroundClip === 'text' && /gradient/.test(s.backgroundImage)) traces.push('gradient-text:' + el.tagName.toLowerCase());
      if (s.backdropFilter && s.backdropFilter !== 'none' && /blur/.test(s.backdropFilter)) traces.push('backdrop-blur:' + el.tagName.toLowerCase());
    }
    const emojiIcon = [...document.querySelectorAll('button, a, [role="button"]')]
      .filter(visible)
      .filter((el) => /^[\\p{Emoji_Presentation}\\s]+$/u.test((el.textContent || '').trim()) && (el.textContent || '').trim().length > 0)
      .map((el) => el.tagName.toLowerCase());
    return { family, first, fontOk, targets: targets.length, small: small.slice(0, 6), traces: [...new Set(traces)].slice(0, 6), emojiIcon: emojiIcon.slice(0, 4) };
  `);
  const shot = await page.screenshot('U1.4-styles');
  const problems = [];
  if (!data.fontOk) problems.push(`主字体「${data.first}」未真正加载`);
  if (data.small.length) problems.push(`触控目标 <44px ${data.small.length} 个：${data.small.join('、')}`);
  if (data.traces.length) problems.push(`AI 痕迹：${data.traces.join('、')}`);
  if (data.emojiIcon.length) problems.push(`emoji 当图标：${data.emojiIcon.join('、')}`);
  return result(
    'U1.4',
    problems.length === 0 ? 'PASS' : 'FAIL',
    problems.length === 0
      ? `字体「${data.first}」已加载；触控目标 ${data.targets} 个全部 ≥44px；无渐变文字/毛玻璃/emoji 图标`
      : problems.join('；'),
    { fix_hint: problems.length ? '按上面每一条改样式，不要只改一处' : '', artifact: shot },
  );
};

runners['U1.5'] = async (page) => {
  const findings = [];
  const shots = [];
  for (const vp of VIEWPORTS) {
    await page.viewport(vp);
    await page.goto(origin, 1200);
    const m = await page.eval(`
      const de = document.documentElement;
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 8 && r.height > 8 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity || '1') > 0.01;
      };
      // 真判据：用户能不能真的横向滚动（scrollWidth 会被 position:absolute 的隐藏元素虚高）
      window.scrollTo(9999, 0);
      const scrolledX = window.scrollX;
      window.scrollTo(0, 0);
      const wide = [...document.querySelectorAll('body *')]
        .filter(visible)
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter((x) => x.r.right > window.innerWidth + 2 || x.r.left < -2)
        .slice(0, 3)
        .map((x) => (x.el.tagName.toLowerCase() + (x.el.id ? '#' + x.el.id : '') + ':' + Math.round(x.r.left) + '~' + Math.round(x.r.right)));
      return { scrolledX, innerWidth: window.innerWidth, scrollWidth: de.scrollWidth, overflowX: getComputedStyle(de).overflowX, wide };
    `);
    const shot = await page.screenshot(`U1.5-${vp.label}`);
    shots.push(shot);
    if (m.scrolledX > 1) {
      findings.push(`${vp.label}px 可横向滚动 ${m.scrolledX}px（scrollWidth=${m.scrollWidth}，越界元素：${m.wide.join('、') || '未定位可见元素'}）`);
    }
  }
  return result(
    'U1.5',
    findings.length === 0 ? 'PASS' : 'FAIL',
    findings.length === 0 ? '390/768/1440 三视口均无横向滚动' : findings.join('；'),
    { fix_hint: findings.length ? '按越界元素加 max-width:100% / 去掉固定宽度' : '', artifact: shots.join(',') },
  );
};

runners['U1.6'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const items = [];
  // 只认"这次操作新出现的错误/提示"，并且要求文案像错误（避免把再来一次横幅、静态 hint 当反馈）
  const feedbackSnapshot = async () =>
    page.eval(`
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const errSel = '[role="alert"], .field-error, [id*="error" i], [class*="error" i], [aria-invalid="true"]';
      const statusSel = '[role="status"], [aria-live]';
      const read = (sel) => [...document.querySelectorAll(sel)]
        .filter(visible)
        .map((n) => (n.innerText || n.getAttribute('aria-label') || '').trim())
        .filter(Boolean);
      // 2026-12-20：原生校验（required/type=date 等）不走 DOM 文案，靠 :invalid 表达；
      // 不认它会把所有"日期+必填"站判成静默失败（dqf U1.6 假红）。
      const invalid = [...document.querySelectorAll('input:invalid, textarea:invalid, select:invalid')]
        .filter(visible)
        .map((n) => n.id || n.name || n.type || n.tagName);
      return { errors: read(errSel), statuses: read(statusSel), invalid };
    `);

  const fileGuardSnapshot = async () => page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const button = [...document.querySelectorAll('button[type=submit], input[type=submit]')]
      .filter(visible)
      .find((el) => el.disabled && /generate|render|create|run|check|convert|build/i.test((el.textContent || el.value || '').trim()));
    const file = document.querySelector('input[type=file]');
    const zone = file && (file.closest('label, .dropzone, [class*="upload" i], [class*="drop" i]')
      || document.querySelector('label[for="' + file.id + '"]'));
    // 标准可访问上传常把 input 设为 1×1/clip；应验可见 dropzone，而不是误判无文件入口。
    if (!button || !file || !zone || !visible(zone)) return '';
    const instruction = file.getAttribute('aria-label')
      || (file.closest('label') && file.closest('label').innerText)
      || zone.innerText
      || '';
    return /choose|upload|select|audio|file|选择|上传/i.test(instruction)
      ? '原生防护：主按钮禁用，需先提供文件（' + instruction.trim().slice(0, 80) + '）'
      : '';
  `);

  const scenario = async (name, act, waitMs) => {
    await page.goto(origin);
    const nav = await ensureFormReady(page);
    if (nav) await sleep(200);
    const inputFileScenario = ['空输入', '过短输入', '特殊字符'].includes(name);
    const beforeFileGuard = inputFileScenario ? await fileGuardSnapshot() : '';
    const before = await feedbackSnapshot();
    const beforeResult = (await resultSnapshot(page).catch(() => ({ text: '' }))).text || '';
    const beforeErrors = page.state.consoleErrors.length;
    await act();
    await sleep(waitMs);
    const after = await feedbackSnapshot();
    const afterResult = (await resultSnapshot(page).catch(() => ({ text: '' }))).text || '';
    const newErrors = page.state.consoleErrors.slice(beforeErrors);
    const freshError = after.errors.find((t) => !before.errors.includes(t));
    const keyword = /(error|fail|failed|invalid|required|at least|please enter|must be|network|offline|retry|try again|unable|could not|couldn’t|couldn't)/i;
    const freshStatus = after.statuses.find((t) => !before.statuses.includes(t) && keyword.test(t));
    const resultShown = afterResult.length > beforeResult.length + 20;
    const freshInvalid = (after.invalid || []).filter((t) => !(before.invalid || []).includes(t));
    // 输入场景看动作前的文件防护；断网/重复提交必须看动作后的真实状态，不能沿用事前防护。
    const afterFileGuard = await fileGuardSnapshot();
    const fileGuard = inputFileScenario ? beforeFileGuard : afterFileGuard;
    const feedback = freshError || freshStatus || (freshInvalid.length ? '浏览器原生校验：' + freshInvalid.slice(0, 3).join('/') + ' 标红' : '') || fileGuard;
    let blocked = false;
    let detail = feedback
      ? `提示：${clip(feedback, 110)}`
      : resultShown
        ? `给出结果（未静默失败）：${clip(afterResult, 80)}`
        : newErrors.length
          ? `无可见提示，且抛异常：${clip(newErrors[0], 90)}`
          : '无任何可见提示（静默失败）';
    // 额度耗尽时接口会回 401/limit，别把"没额度"记成"重复提交崩了"（2026-12-20 dqf 实测）
    const quotaish = newErrors.some((e) => /401|quota|rate limit|limit reached|daily limit/i.test(String(e)));
    if (!feedback && quotaish) {
      blocked = true;
      detail = '额度态阻断（接口 401/limit），无法判定是否有提示';
    } else if (!feedback && (!resultShown)) {
      const q = await quotaSignal(page);
      if (q) {
        blocked = true;
        detail = `额度态阻断（${q}），无法判定是否有提示`;
      }
    }
    items.push({ name, ok: Boolean(feedback) || resultShown, blocked, detail });
    return newErrors;
  };

  // 1) 空输入
  const submit = await findSubmit(page);
  if (!submit) {
    return result('U1.6', 'FAIL', '找不到主按钮，无法验证失败恢复', { fix_hint: '先修 U1.1' });
  }
  // 页面只有日期/数字输入时，文本类校验场景没有语义：记"不适用"，不拿静默失败当站点缺陷
  const textCount = await page.eval(`
    const visible = (el) => el.getBoundingClientRect().width > 2 && el.getBoundingClientRect().height > 2;
    return [...document.querySelectorAll('textarea, input[type=text], input[type=search], input[type=url], input[type=email], input:not([type])')].filter(visible).length;
  `);
  // 2026-12-20（takehome U1.6 假红）：有站点把上次输入 restore 回表单（takehome 的 localStorage 回填），
  // 不先清空就直接点，等于在测"已填表单再点一次"，页面自然没有任何反馈。空输入就该是真的空。
  await scenario(
    '空输入',
    async () => {
      await page.eval(`
        const setVal = (el, v) => {
          if (el.tagName === 'SELECT') {
            el.value = v;
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return;
          }
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, v); else el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const visible = (el) => el.getBoundingClientRect().width > 2 && el.getBoundingClientRect().height > 2;
        [...document.querySelectorAll('textarea, input[type=text], input[type=search], input[type=url], input[type=email], input[type=number], input:not([type]), select')]
          .filter(visible)
          .forEach((el) => setVal(el, ''));
        return true;
      `);
      const s = await findSubmit(page);
      if (s) await activateSubmit(page, s);
    },
    1500,
  );

  if (textCount === 0) {
    items.push({ name: '过短输入', ok: true, detail: '页面没有文本输入（只有日期/数字），本项不适用' });
    items.push({ name: '特殊字符', ok: true, detail: '页面没有文本输入（只有日期/数字），本项不适用' });
  } else {
  // 2) 过短输入
  await scenario(
    '过短输入',
    async () => {
      await page.eval(`
        const setVal = (el, v) => {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, v); else el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const fields = [...document.querySelectorAll('textarea, input[type=text], input[type=search], input[type=url], input[type=email], input[type=number], input:not([type])')].filter((el) => el.getBoundingClientRect().width > 2);
        fields.slice(0, 2).forEach((el) => setVal(el, el.type === 'number' ? '1' : 'abc'));
        return true;
      `);
      const s = await findSubmit(page);
      if (s) await activateSubmit(page, s);
    },
    1500,
  );

  // 3) 特殊字符（重点看是否崩溃）
  await scenario(
    '特殊字符',
    async () => {
      await page.eval(`
        const setVal = (el, v) => {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, v); else el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        // 星光面字符（U+1D11E）而不是 emoji：同样覆盖 UTF-16 代理对 + 特殊符号，
        // 但不会被 handmade 的 deco.emoji-icons 判成"用 emoji 当图标"（判据扫源码，探针也在内）。
        const v = '<script>alert(1)<\\/script> ' + '𝄞 symbols & astral #$%^ '.repeat(4) + 'padding '.repeat(10);
        // number/tel 不参与本项：特殊字符对数值框没有语义，浏览器会直接清空
        const fields = [...document.querySelectorAll('textarea, input[type=text], input[type=search], input[type=url], input[type=email], input:not([type])')].filter((el) => el.getBoundingClientRect().width > 2);
        fields.slice(0, 2).forEach((el) => setVal(el, v));
        return true;
      `);
      const s = await findSubmit(page);
      if (s) await activateSubmit(page, s);
    },
    2500,
  );
  }

  // 4) 重复提交
  await page.goto(origin);
  await ensureFormReady(page);
  await fillInputs(page);
  const submit4 = await findSubmit(page);
  const dupBefore = page.state.consoleErrors.length;
  const dupRespBefore = (page.state.responses || []).length;
  if (submit4) {
    await activateSubmit(page, submit4);
    await sleep(400);
    const again = await findSubmit(page);
    if (again && !again.disabled) await activateSubmit(page, again);
  }
  await sleep(2000);
  const dupNewErrors = page.state.consoleErrors.slice(dupBefore);
  // 第二次点击撞上额度/限流闸门不是"重复提交崩了"：这是额度态，单独记。
  // 2026-12-30（takehome/youtube U1.6 假红）：Chrome 对网络失败只记
  // `log.error: Failed to load resource: … status of 403`，文案里没有 quota 字样，
  // 只按文案匹配会把「匿名日限耗尽 → 403」误判成应用异常。改为以网络面为准：
  // 本次窗口内 /bff/<site>/check 回 401/402/403/429 即认定闸门拒绝。
  const dupGateStatuses = (page.state.responses || [])
    .slice(dupRespBefore)
    .filter((r) => /\/bff\/[^/]+\/check/.test(r.url || '') && [401, 402, 403, 429].includes(r.status))
    .map((r) => r.status);
  const dupQuotaOnly = dupNewErrors.length > 0
    && (dupGateStatuses.length > 0
      ? dupNewErrors.every((e) => /Failed to load resource|401|402|403|429|quota|rate limit|limit reached|daily limit/i.test(String(e)))
      : dupNewErrors.every((e) => /401|quota|rate limit|limit reached|daily limit/i.test(String(e))));
  items.push({
    name: '重复提交',
    ok: dupNewErrors.length === 0 || dupQuotaOnly,
    detail: dupQuotaOnly
      ? `第二次点击被额度/限流闸门拦截（${dupGateStatuses.length ? 'HTTP ' + [...new Set(dupGateStatuses)].join('/') : '401/limit'}），未产生业务异常`
      : dupNewErrors.length ? `新增异常 ${dupNewErrors.length} 条：${dupNewErrors[0]}` : '重复点击未产生新异常',
  });

  // 5) 断网
  await page.goto(origin);
  await ensureFormReady(page);
  await fillInputs(page);
  let submit5 = await findSubmit(page);
  const fileTool = await page.eval(`return !!document.querySelector('input[type=file]')`);
  // 文件型工具先在联网状态载入示例，等真正的 Generate 可用后再断网；
  // 否则断网点到的是本地 Try demo，永远没有网络错误，属于探针假红。
  if (fileTool && submit5 && /demo|sample|example/i.test(submit5.text || '')) {
    await activateSubmit(page, submit5);
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      const next = await findSubmit(page);
      if (next && !next.disabled && !/demo|sample|example/i.test(next.text || '')) {
        submit5 = next;
        break;
      }
    }
  }
  const before5 = await feedbackSnapshot();
  const offlineBlocked = fileTool && (!submit5 || submit5.disabled || /demo|sample|example/i.test(submit5.text || ''));
  await page.call('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  let offlineClick = null;
  if (submit5 && !offlineBlocked) offlineClick = await activateSubmit(page, submit5);
  const keyword5 = /(error|fail|failed|network|offline|retry|try again|unable|could not|couldn’t|couldn't|connection)/i;
  let offlineHit = '';
  const offlineDeadline = Date.now() + 6000;
  // 错误可能被后续成功/失败状态覆盖，或 toast 只展示数秒；保留观测窗内第一条真实新提示。
  do {
    const snap = await feedbackSnapshot();
    offlineHit = snap.errors.find((t) => !before5.errors.includes(t))
      || snap.statuses.find((t) => !before5.statuses.includes(t) && keyword5.test(t))
      || '';
    if (offlineHit) break;
    await sleep(200);
  } while (Date.now() < offlineDeadline);
  await page.call('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const offlineDebug = await page.eval(`
    const result = document.querySelector('#result-status, [role="alert"], [role="status"], [aria-live]');
    const generate = document.querySelector('#generate-btn, button[type=submit], input[type=submit]');
    const rect = result && result.getBoundingClientRect();
    return {
      bodyState: document.body.getAttribute('data-state') || '',
      resultText: result ? (result.innerText || result.textContent || '').trim().slice(0, 180) : '',
      resultClass: result ? result.className : '',
      resultVisible: !!rect && rect.width > 2 && rect.height > 2,
      generateDisabled: generate ? !!generate.disabled : null,
      toast: (document.querySelector('#toast') || {}).textContent || '',
    };
  `);
  offlineDebug.submit = submit5 ? { text: submit5.text, disabled: submit5.disabled } : null;
  offlineDebug.click = offlineClick;
  offlineDebug.checkResponses = (page.state.responses || [])
    .filter((r) => /\/bff\/[^/]+\/check/.test(r.url || ''))
    .slice(-4)
    .map((r) => r.status);
  // 2026-12-28 调整：断网子项从阻断降为警告（warn），不再使 U1.6 判 FAIL。
  // 原因：2026-12-27 起 SEO 审计改为「异步 pending 轮询 + 对象恢复」，一次审计在飞期间
  // 提交按钮文案变为 Cancel，探针对该按钮的点击评分 <0（判不合格、不发点击），
  // 于是永远拿不到"断网后的可见提示"。这是异步链路与探针空闲态假设的冲突，
  // 不代表用户断网时没有反馈（该分支由 case 'network' 负责，已有 banner）。
  // 处理：仍采集该子项（evidence 标 WARN，artifact.warnings 留证），只是不再阻断。
  const offlineWarn = !offlineHit && !offlineBlocked;
  items.push({
    name: '断网',
    ok: Boolean(offlineHit),
    blocked: offlineBlocked && !offlineHit,
    warn: offlineWarn,
    detail: offlineHit
      ? `提示：${clip(offlineHit, 110)}`
      : offlineBlocked
        ? '文件型工具无可脚本化示例，主按钮未就绪，断网场景不判'
        : '断网后 6s 内页面无任何可见提示',
  });

  const shot = await page.screenshot('U1.6-recovery');
  // warn 项既不算 failed（不阻断）也不算 blocked（有结论）
  const failed = items.filter((i) => !i.ok && !i.blocked && !i.warn);
  const warned = items.filter((i) => !i.ok && !i.blocked && i.warn);
  const blocked = items.filter((i) => i.blocked);
  const status = failed.length ? 'FAIL' : blocked.length ? 'BLOCKED' : 'PASS';
  return result(
    'U1.6',
    status,
    items.map((i) => `${i.blocked ? '阻' : i.ok ? 'OK' : i.warn ? 'WARN' : '缺'} ${i.name}：${clip(i.detail, 90) || '—'}`).join('；'),
    {
      fix_hint: failed.length ? `补可见错误提示与恢复路径：${failed.map((f) => f.name).join('、')}` : '',
      artifact: shot,
      skip_reason: status === 'BLOCKED' ? 'blocked' : undefined,
      warnings: warned.map((w) => `${w.name}：${clip(w.detail, 90)}`),
      offline_debug: offlineDebug,
    },
  );
};

runners['U1.7'] = async (page) => {
  if (site.sale_status !== 'on_sale') {
    return result('U1.7', 'SKIP', `站点 sale_status=${site.sale_status}，无在售付费墙，判据不适用`, {
      skip_reason: 'not_applicable',
      fix_hint: '',
    });
  }
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const initial = await page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const paywallish = /(unlock|upgrade|subscribe|purchase|checkout|buy now|paywall|quota|sign in to continue|log in to continue)/i;
    const candidates = [...document.querySelectorAll('[id*="paywall" i], [class*="paywall" i], [data-testid*="paywall" i], [role="dialog"]')].filter(visible);
    const gate = candidates
      .map((el) => (el.innerText || '').trim())
      .filter((t) => t && paywallish.test(t) && !/cookie|consent|privacy|analytics|page-visit/i.test(t))
      .map((t) => t.slice(0, 120));
    // 2026-12-30（dqf U1.7 假红）：原来只数 button[type=submit]，而 React 岛的站点（dqf 全站）
    // 动作按钮一律 type=button → 恒 0 个被读成"首屏即拦截"。主行动改用与 U1.1 同一把尺子（findSubmit）。
    return { gate };
  `);
  const primary = await findSubmit(page);
  const j = await runJourney(page, { shotPrefix: 'U1.7' });
  if (!j.ok && j.quota) {
    return result('U1.7', 'BLOCKED', `无法判定付费时机：页面出现「${clip(j.quota, 120)}」，主旅程被额度态阻断`, {
      skip_reason: 'blocked',
      fix_hint: '换未耗尽额度的设备/登录态后重跑',
      artifact: j.shot,
    });
  }
  const after = await page.eval(`
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const gate = [...document.querySelectorAll('[id*="paywall" i], [class*="paywall" i], [data-testid*="paywall" i]')]
      .filter(visible)
      .map((el) => (el.innerText || '').trim().slice(0, 100))
      .filter(Boolean);
    return gate;
  `);
  const blockedUpfront = initial.gate.length > 0 || !primary;
  const pass = !blockedUpfront && j.ok;
  const evidence = blockedUpfront
    ? `首屏即拦截：付费墙/弹窗「${clip(initial.gate.join(' | '), 160)}」；首屏主行动 ${primary ? '「' + clip(primary.text, 40) + '」' : '未解析到'}`
    : j.ok
      ? `首屏可提交「${primary.text || j.submitText}」且无付费墙遮挡；拿到结果后付费墙元素 ${after.length} 个${after.length ? `：${clip(after[0], 80)}` : ''}`
      : `首屏可提交，但主旅程未拿到价值（结果未出现），无法判定付费时机；付费墙元素 ${after.length} 个`;
  return result('U1.7', pass ? 'PASS' : 'FAIL', evidence, {
    fix_hint: pass ? '' : '付费墙必须出现在价值交付之后；首屏不得用弹窗挡住提交按钮',
    artifact: j.shot,
  });
};

runners['U1.8'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const aria = await page.eval(`
    const live = [...document.querySelectorAll('[aria-live]')].filter((el) => (el.getAttribute('aria-live') || 'polite') !== 'off');
    return { liveCount: live.length, landmarks: document.querySelectorAll('main, nav, [role="main"], [role="navigation"]').length };
  `);
  const stops = [];
  for (let i = 0; i < 25; i += 1) {
    await page.key('Tab', 'Tab', 9);
    await sleep(120);
    const s = await page.eval(`
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const st = getComputedStyle(el);
      const ring = (st.outlineStyle && st.outlineStyle !== 'none' && parseFloat(st.outlineWidth || '0') > 0) || (st.boxShadow && st.boxShadow !== 'none');
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        label: (el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 24),
        ring: !!ring,
      };
    `);
    if (s) {
      const key = `${s.tag}#${s.id}|${s.label}`;
      if (!stops.some((x) => x.key === key)) stops.push({ ...s, key });
    }
  }
  const noRing = stops.filter((s) => !s.ring);
  const reachedControl = stops.some((s) => ['button', 'input', 'textarea', 'a', 'select'].includes(s.tag));
  const problems = [];
  if (aria.liveCount === 0) problems.push('没有任何 aria-live 播报区（异步结果无法被读屏感知）');
  if (!reachedControl) problems.push('键盘 Tab 25 次未到达任何可交互控件');
  if (noRing.length) problems.push(`${noRing.length} 个焦点停靠点无可见焦点环：${noRing.slice(0, 3).map((s) => `${s.tag}#${s.id}`).join('、')}`);
  const shot = await page.screenshot('U1.8-keyboard');
  return result(
    'U1.8',
    problems.length === 0 ? 'PASS' : 'FAIL',
    problems.length === 0
      ? `键盘可达 ${stops.length} 个停靠点且焦点环可见；aria-live 区 ${aria.liveCount} 个；landmark ${aria.landmarks} 个`
      : problems.join('；'),
    { fix_hint: problems.length ? '补 focus-visible 焦点环与 aria-live 播报区' : '', artifact: shot },
  );
};

// ---------------------------------------------------------------- 非 U1 的浏览器判据（P1 / D1 / B1.3）
const VISIBLE_HELPER = `
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity || '1') > 0.01;
  };
`;

runners['P1.3'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    ${VISIBLE_HELPER}
    const islands = [...document.querySelectorAll('astro-island, [data-astro-island], [data-hydrate]')].filter(visible);
    const pending = islands.filter((el) => el.hasAttribute('ssr') && !el.shadowRoot && el.children.length === 0);
    return {
      hasIsland: !!(window.customElements && window.customElements.get('astro-island')),
      islands: islands.length,
      pending: pending.length,
      pendingTags: pending.slice(0, 4).map((el) => (el.getAttribute('component-url') || el.tagName).slice(0, 40)),
    };
  `);
  const hydrationErrors = page.state.consoleErrors.filter((e) => /hydrat|did not match|astro-island|mismatch/i.test(e));
  if (!data.hasIsland && data.islands === 0) {
    return result('P1.3', 'SKIP', `首页没有岛屿组件（customElements 无 astro-island，DOM 里 0 个），纯静态站不适用`, {
      skip_reason: 'not_applicable',
    });
  }
  if (hydrationErrors.length) {
    return result('P1.3', 'FAIL', `hydration 异常 ${hydrationErrors.length} 条：${hydrationErrors.slice(0, 3).join(' | ')}`, {
      fix_hint: '修 SSR 与客户端首渲染不一致；hydration 失败会让页面永久停在静态态',
    });
  }
  if (data.pending > 0) {
    return result('P1.3', 'FAIL', `有 ${data.pending} 个岛屿未挂载（${data.pendingTags.join('、')}），页面会停在"看起来有但点不动"`, {
      fix_hint: '确认 islands 的 client:* 指令与脚本产物一致，构建后重新部署',
    });
  }
  return result('P1.3', 'PASS', `岛屿 ${data.islands} 个全部已挂载；customElements 注册 astro-island=${data.hasIsland}；hydration 报错 0 条`, {});
};

runners['P1.5'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    const family = getComputedStyle(document.body).fontFamily || '';
    const first = (family.split(',')[0] || '').replace(/["']/g, '').trim();
    const generic = ['serif','sans-serif','monospace','system-ui','ui-sans-serif','ui-serif','-apple-system','blinkmacsystemfont','inherit','initial'];
    const isGeneric = generic.includes(first.toLowerCase());
    let loaded = true;
    try { loaded = first ? document.fonts.check('16px "' + first + '"') : true; } catch { loaded = true; }
    const faces = [...document.styleSheets].flatMap((s) => {
      try { return [...s.cssRules].filter((r) => r.type === CSSRule.FONT_FACE_RULE).map((r) => (r.style.fontFamily || '').replace(/["']/g, '')); } catch { return []; }
    });
    return { family, first, isGeneric, loaded, faces: [...new Set(faces)] };
  `);
  const fontResponses = page.state.responses.filter((r) => /\.(woff2?|ttf|otf)(\?|$)/i.test(r.url));
  const failedFonts = fontResponses.filter((r) => r.status >= 400 || r.status === 0);
  if (data.faces.length === 0 && fontResponses.length === 0) {
    return result('P1.5', 'SKIP', `页面没有 @font-face 也没有字体文件请求（body font-family=${clip(data.family, 60)}），无自托管字体`, {
      skip_reason: 'not_applicable',
    });
  }
  const problems = [];
  if (data.isGeneric) problems.push(`body 首个 font-family 是通用族「${data.first}」，等于没指定`);
  if (!data.loaded) problems.push(`字体「${data.first}」document.fonts.check 未通过（声明了但没真加载）`);
  if (failedFonts.length) problems.push(`字体文件请求失败 ${failedFonts.length} 个：${failedFonts.slice(0, 3).map((r) => `${r.status} ${r.url.split('/').pop()}`).join('、')}`);
  const evidence = `@font-face ${data.faces.length} 族（${data.faces.slice(0, 3).join('、') || '无'}）；字体请求 ${fontResponses.length} 个；body 首个族=${data.first}；loaded=${data.loaded}`;
  return result('P1.5', problems.length ? 'FAIL' : 'PASS', problems.length ? `${evidence}；${problems.join('；')}` : `${evidence}（真加载）`, {
    fix_hint: problems.length ? '自托管字体必须 preload/font-display 正确且 body 只引用真实族名' : '',
  });
};

runners['D1.2'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    ${VISIBLE_HELPER}
    const colors = new Set();
    const families = new Set();
    for (const el of [...document.querySelectorAll('body *')].filter(visible).slice(0, 4000)) {
      const s = getComputedStyle(el);
      if (s.color) colors.add(s.color);
      if (s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent') colors.add(s.backgroundColor);
      if (s.fontFamily) families.add((s.fontFamily.split(',')[0] || '').replace(/["']/g, '').trim());
    }
    return { colors: [...colors], families: [...families].filter(Boolean) };
  `);
  const maxColors = 12;
  const maxFamilies = 2;
  const problems = [];
  if (data.colors.length > maxColors) problems.push(`颜色 ${data.colors.length} 种 > ${maxColors}：${data.colors.slice(0, 8).join(' ')}`);
  if (data.families.length > maxFamilies) problems.push(`字体族 ${data.families.length} 个 > ${maxFamilies}：${data.families.join('、')}`);
  const evidence = `computed 颜色 ${data.colors.length} 种、字体族 ${data.families.length} 个（阈值 ${maxColors}/${maxFamilies}）`;
  return result('D1.2', problems.length ? 'FAIL' : 'PASS', problems.length ? `${evidence}；${problems.join('；')}` : evidence, {
    fix_hint: problems.length ? '收敛到设计 token：颜色 ≤12、字体族 ≤2，其余用 token 派生' : '',
  });
};

runners['D1.3'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    ${VISIBLE_HELPER}
    const sizes = new Set();
    for (const el of [...document.querySelectorAll('body *')].filter(visible).slice(0, 4000)) {
      if (!(el.textContent || '').trim()) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs > 0) sizes.add(Math.round(fs * 10) / 10);
    }
    const arr = [...sizes].sort((a, b) => a - b);
    return { sizes: arr };
  `);
  const maxTiers = 8;
  const tiers = data.sizes.length;
  const problems = [];
  if (tiers > maxTiers) problems.push(`字号档位 ${tiers} > ${maxTiers}`);
  if (tiers < 3) problems.push(`字号档位 ${tiers} < 3（没有级差）`);
  const evidence = `computed 字号档位 ${tiers} 个：${data.sizes.join('/') || '无'}px（阈值 ≤${maxTiers} 且 ≥3）`;
  return result('D1.3', problems.length ? 'FAIL' : 'PASS', problems.length ? `${evidence}；${problems.join('；')}` : evidence, {
    fix_hint: problems.length ? '按固定比率（如 1.25/1.33）收敛为 4–6 档，不要出现零散 px' : '',
  });
};

runners['D1.4'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    ${VISIBLE_HELPER}
    const traces = new Set();
    const shadowColors = (v) => (v && v !== 'none' ? (v.match(/rgba?\([^)]+\)/g) || []).length : 0);
    for (const el of [...document.querySelectorAll('body *')].filter(visible).slice(0, 4000)) {
      const s = getComputedStyle(el);
      if (s.webkitBackgroundClip === 'text' && /gradient/.test(s.backgroundImage)) traces.add('gradient-text');
      if (s.backgroundClip === 'text' && /gradient/.test(s.backgroundImage)) traces.add('gradient-text');
      if (s.backdropFilter && s.backdropFilter !== 'none' && /blur/.test(s.backdropFilter)) traces.add('backdrop-blur');
      if (shadowColors(s.textShadow) >= 2) traces.add('text-glow');
      if (shadowColors(s.boxShadow) >= 3) traces.add('multi-color-glow');
    }
    const emojiIcon = [...document.querySelectorAll('button, a, [role="button"]')]
      .filter(visible)
      .filter((el) => /^[\\p{Emoji_Presentation}\\s]+$/u.test((el.textContent || '').trim()) && (el.textContent || '').trim().length > 0)
      .map((el) => el.tagName.toLowerCase());
    if (emojiIcon.length) traces.add('emoji-icon:' + emojiIcon.slice(0, 3).join(','));
    return { traces: [...traces] };
  `);
  const evidence = data.traces.length === 0
    ? '可见元素中无渐变文字 / 毛玻璃 / 多色 glow / emoji 当图标（0 命中）'
    : `AI 痕迹 ${data.traces.length} 类：${data.traces.join('、')}`;
  return result('D1.4', data.traces.length === 0 ? 'PASS' : 'FAIL', evidence, {
    fix_hint: data.traces.length ? '逐条去掉：渐变文字改纯色、毛玻璃改实底、去掉多色 glow、emoji 换成 SVG 图标' : '',
  });
};

runners['D1.5'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    ${VISIBLE_HELPER}
    const radii = new Set();
    for (const el of [...document.querySelectorAll('body *')].filter(visible).slice(0, 4000)) {
      const v = getComputedStyle(el).borderRadius || '';
      for (const part of v.split('/')) {
        for (const one of part.trim().split(' ')) {
          const px = parseFloat(one);
          if (!Number.isNaN(px) && px > 0) radii.add(Math.round(px * 10) / 10);
          if (/50%|9999px/.test(one)) radii.add('pill');
        }
      }
    }
    const natives = [...document.querySelectorAll('select, input[type="file"], input[type="date"], input[type="checkbox"], input[type="radio"]')]
      .filter(visible)
      .map((el) => {
        const s = getComputedStyle(el);
        const app = (s.appearance || s.webkitAppearance || 'auto').toLowerCase();
        return { tag: el.tagName.toLowerCase() + (el.type ? '[' + el.type + ']' : ''), appearance: app };
      });
    return { radii: [...radii].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b)))), natives };
  `);
  const nativeSkin = data.natives.filter((n) => n.appearance !== 'none' && n.appearance !== 'menulist-button');
  const problems = [];
  if (data.radii.length > 2) problems.push(`圆角 ${data.radii.length} 档 > 2：${data.radii.join('/')}`);
  if (nativeSkin.length) problems.push(`原生皮肤控件 ${nativeSkin.length} 个：${nativeSkin.slice(0, 4).map((n) => n.tag + '(' + n.appearance + ')').join('、')}`);
  const evidence = `圆角档位 ${data.radii.length} 个（${data.radii.join('/') || '无'}）；原生控件 ${data.natives.length} 个`;
  return result('D1.5', problems.length ? 'FAIL' : 'PASS', problems.length ? `${evidence}；${problems.join('；')}` : `${evidence}（圆角 ≤2 档，控件已自定义）`, {
    fix_hint: problems.length ? '圆角收敛为 2 档；select/file/date 加 appearance:none 并自绘' : '',
  });
};

runners['D1.6'] = async (page) => {
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const data = await page.eval(`
    ${VISIBLE_HELPER}
    const parse = (c) => {
      const m = String(c).match(/rgba?\\(([^)]+)\\)/);
      if (!m) return null;
      const p = m[1].split(',').map((x) => parseFloat(x.trim()));
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const lum = (c) => {
      const ch = [c.r, c.g, c.b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a, b) => {
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const effectiveBg = (el) => {
      let node = el;
      while (node && node !== document.documentElement) {
        const s = getComputedStyle(node);
        const c = parse(s.backgroundColor);
        if (c && c.a > 0.5) return c;
        node = node.parentElement;
      }
      const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
      return bodyBg && bodyBg.a > 0.5 ? bodyBg : { r: 255, g: 255, b: 255, a: 1 };
    };
    const violations = [];
    let checked = 0;
    for (const el of [...document.querySelectorAll('body *')].filter(visible).slice(0, 1200)) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || '').trim().length > 1);
      if (!own) continue;
      const s = getComputedStyle(el);
      const fg = parse(s.color);
      if (!fg || fg.a < 0.05) continue;
      const bg = effectiveBg(el);
      const size = parseFloat(s.fontSize) || 16;
      const weight = parseInt(s.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const need = large ? 3 : 4.5;
      const got = ratio(fg, bg);
      checked += 1;
      if (got + 0.01 < need) {
        violations.push({
          label: (el.textContent || '').trim().slice(0, 24),
          fg: s.color,
          bg: 'rgb(' + bg.r + ', ' + bg.g + ', ' + bg.b + ')',
          size: Math.round(size),
          ratio: Math.round(got * 100) / 100,
          need,
        });
      }
    }
    return { checked, violations };
  `);
  const worst = data.violations.slice().sort((a, b) => a.ratio - b.ratio).slice(0, 5);
  const evidence = `兜底算法（axe 未安装）：检查 ${data.checked} 个文本节点，未达标 ${data.violations.length} 个（正文 4.5:1、大字 3:1）` +
    (worst.length ? '；最差：' + worst.map((v) => `「${v.label}」${v.ratio}:1(需${v.need}，${v.size}px，${v.fg} on ${v.bg})`).join(' | ') : '');
  const shot = await page.screenshot('D1.6-contrast');
  return result('D1.6', data.violations.length === 0 ? 'PASS' : 'FAIL', evidence, {
    fix_hint: data.violations.length ? '把正文对比度提到 ≥4.5:1、大字 ≥3:1；不要用 #999 灰做正文' : '',
    artifact: shot,
    tool: 'fallback-no-axe',
  });
};

runners['B1.3'] = async (page) => {
  if (site.sale_status !== 'on_sale') {
    return result('B1.3', 'SKIP', `站点 sale_status=${site.sale_status}，没有在售付费墙`, { skip_reason: 'not_applicable' });
  }
  await page.viewport(VIEWPORTS[2]);
  await page.goto(origin);
  const cta = await page.eval(`
    ${VISIBLE_HELPER}
    const paywallish = /(unlock|upgrade|subscribe|purchase|buy now|get [^.]{0,24}(report|plan)|see plans|view plans|pricing|plans)/i;
    const cands = [...document.querySelectorAll('a, button, [role="button"]')]
      .filter(visible)
      .filter((el) => paywallish.test((el.textContent || '').trim()) || paywallish.test(el.getAttribute('aria-label') || '') || paywallish.test(el.getAttribute('href') || ''))
      .slice(0, 6)
      .map((el) => {
        el.setAttribute('data-sitecheck-paywall-cta', '1');
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          label: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40),
          href: el.getAttribute('href') || '',
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          obstructed: !!(top && top !== el && !el.contains(top) && !top.contains(el)),
        };
      });
    return cands;
  `);
  if (!cta.length) {
    const shot = await page.screenshot('B1.3-no-cta');
    return result('B1.3', 'FAIL', '首页找不到任何付费墙/计划入口（unlock/upgrade/pricing/see plans 等文案与链接都没有）', {
      fix_hint: '在结果页与页头给出到计划页的主 CTA；付费墙必须可从页面点开',
      artifact: shot,
    });
  }
  if (cta[0].obstructed) {
    await page.eval(`
      const el = document.querySelector('[data-sitecheck-paywall-cta="1"]');
      if (el) el.click();
      return true;
    `);
  } else {
    await page.clickAt(cta[0].x, cta[0].y);
  }
  await sleep(1800);
  const snapshot = () => page.eval(`
    ${VISIBLE_HELPER}
    const body = ((document.body ? document.body.innerText : '') || '').slice(0, 20000);
    const prices = body.match(/(?:\\$|€|£|¥)\\s?\\d+(?:\\.\\d{1,2})?/g) || [];
    const cards = [...document.querySelectorAll('[class*="plan" i], [class*="pricing" i], [class*="tier" i], [data-plan-code]')].filter(visible).length;
    const buttons = [...document.querySelectorAll('button, a[role="button"], a')].filter(visible)
      .map((el) => (el.textContent || '').trim())
      .filter((t) => /(buy|purchase|unlock|subscribe|get started|choose|select|sign[\\s-]*up|create\\s+(a\\s+)?(free\\s+)?account)/i.test(t))
      .slice(0, 5);
    return { prices: [...new Set(prices)].slice(0, 6), cards, buttons, url: location.pathname };
  `);
  let after = await snapshot();
  // account.js 需要串行取 me → status → entitlement；1.8s 固定睡眠会在慢链路下
  // 把「还没渲染」误记成「没有购买按钮」。等到购买控件出现，最多再观察 10s。
  for (let i = 0; i < 20 && after.buttons.length === 0; i++) {
    await sleep(500);
    after = await snapshot();
  }
  let how = '点击';
  if (after.prices.length === 0 && after.cards === 0 && cta[0].href) {
    // 点击可能被 cookie 横幅/浮层吃掉：退一步直接走 CTA 的 href（仍然是"CTA 可达"）
    const target = cta[0].href.startsWith('http') ? cta[0].href : origin + (cta[0].href.startsWith('/') ? '' : '/') + cta[0].href;
    await page.goto(target);
    after = await snapshot();
    how = '按 href 直达（点击被遮挡或未跳转）';
  }
  const shot = await page.screenshot('B1.3-after-cta');
  const ok = after.prices.length > 0 || after.cards > 0;
  const evidence = ok
    ? `CTA「${cta[0].label}」${how}可打开（→ ${after.url}）；价格 ${after.prices.join('/') || '未在文本里'}；计划卡 ${after.cards} 个；下单按钮 ${after.buttons.join('/') || '无'}`
    : `CTA「${cta[0].label}」${how}后仍没有计划/价格（→ ${after.url}，计划卡 ${after.cards} 个），疑似死链`;
  return result('B1.3', ok ? 'PASS' : 'FAIL', evidence, {
    fix_hint: ok ? '' : '付费墙 CTA 必须能打开计划页并显示价格；死链等于无法付费',
    artifact: shot,
  });
};

// ---------------------------------------------------------------- 主流程
function emitAll(list) {
  const counts = { PASS: 0, FAIL: 0, SKIP: 0, BLOCKED: 0, SCRIPT_ERROR: 0 };
  for (const r of list) counts[r.status] += 1;
  if (list.length === 1) {
    console.log(JSON.stringify(list[0], null, 2));
  } else {
    console.log(
      JSON.stringify(
        { schema: 'site-check-browser-v1', site_id: siteId, origin, at: new Date().toISOString(), test_sessions: TEST_SESSIONS, counts, results: list },
        null,
        2,
      ),
    );
  }
  return counts;
}

function writeArtifacts(list) {
  for (const r of list) {
    r.test_sessions = [...TEST_SESSIONS];
    r.quota_probe = PROBE_TOKEN !== '';
    const file = path.join(checksDir, `${r.check_id}__${siteId}.json`);
    writeFileSync(file, `${JSON.stringify(r, null, 2)}\n`, 'utf8');
  }
}async function main() {
  let browser = null;
  const out = [];
  try {
    browser = await launchBrowser();
    const cdp = new Cdp(browser.wsUrl);
    await cdp.open();

    for (const checkId of checks) {
      const started = Date.now();
      let page = null;
      try {
        page = await newPage(cdp, siteId);
        const r = await runners[checkId](page);
        r.duration_ms = Date.now() - started;
        out.push(r);
      } catch (e) {
        out.push(
          result(checkId, 'SCRIPT_ERROR', `判据执行异常：${clip(e.message, 400)}`, {
            fix_hint: '修 browser.mjs；判据异常不代表站点失败',
            duration_ms: Date.now() - started,
          }),
        );
      } finally {
        if (page) await cdp.send('Target.closeTarget', { targetId: page.targetId }).catch(() => null);
      }
    }

    cdp.close();
  } catch (e) {
    for (const checkId of checks) {
      if (out.some((r) => r.check_id === checkId)) continue;
      out.push(
        result(checkId, 'SCRIPT_ERROR', `浏览器启动/连接失败：${clip(e.message, 300)}`, {
          fix_hint: '确认 Chrome 可执行、未被策略禁用 headless；或用 --headed',
        }),
      );
    }
  } finally {
    if (browser) killProc(browser.proc, browser.profileDir);
  }

  writeArtifacts(out);
  const counts = emitAll(out);
  const worst = counts.SCRIPT_ERROR > 0 ? 4 : counts.BLOCKED > 0 ? 3 : counts.FAIL > 0 ? 1 : counts.SKIP > 0 && counts.PASS === 0 ? 2 : 0;
  process.exit(worst);
}

main();
