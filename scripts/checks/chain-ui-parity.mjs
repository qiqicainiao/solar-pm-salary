#!/usr/bin/env node
/**
 * X1.1 chain_ui_parity —— 链能力 ↔ 页面入口静态对账
 *
 * 单一源：qianduan/shared/agent-kit/scripts/chain-ui-parity.mjs
 * 判据口径：docs/frontend/EXPERIENCE-CONTRACT-BUILD-ORDER-2026-12-29.md §7.2 / §4.4
 *
 * 只回答一件事：后端声明了哪些能力，前端有没有对应入口。不发请求、不起浏览器。
 * 逐项断言（FAIL 时给出哪一条、缺什么）：
 *   1. 体验契约存在，journey.input/result/primary_next 齐全
 *   2. states 覆盖 §4.3 必需态（异步站必含 pending；在售站必含 paywall）
 *   3. §4.4 绑定：object / notify / deliver / recheck / paywall 按声明逐项要入口
 *   4. 入口选择器在前端源码里真实存在（不是写在契约里就算数）
 *   5. 在售站不出现"假入口"：paywall 入口必须走 entitlement.next_action（showPaywall）或 /pricing
 *
 * 用法：
 *   node shared/agent-kit/scripts/chain-ui-parity.mjs --site=<id> [--strict] [--json]
 *   node shared/agent-kit/scripts/chain-ui-parity.mjs --all [--json]
 * --strict：存量站告警（WARN）也算 FAIL；且「未声明 experience」由 SKIP 升为 FAIL（新站门禁用）。
 * --warn-only：存量站过渡期用（§11 先告警两个发布周期）。判定结论如实保留，只把退出码降为 0，
 *              绝不把 FAIL 改写成 PASS（产物里仍能看到真实 status + advisory=true）。
 * --brief：单行摘要，供站点 prebuild 输出用（缺省输出 JSON，供后端 runner 解析）。
 * 自包含：本文件不 import ../_lib.mjs —— 会被 kit.manifest 原样分发到九站 scripts/checks/，
 *         站点副本必须能独立跑（前端根按 cwd 上一级探测，找不到再回落到开发机绝对路径）。
 * 退出码：0 PASS / 1 FAIL / 2 SKIP / 4 SCRIPT_ERROR（--warn-only 时仅 SCRIPT_ERROR 为 1）
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_Q = 'D:\\phpstudy_pro\\WWW\\qianduan';
const DEFAULT_B = 'D:\\phpstudy_pro\\WWW\\vidrank-api';

function roots() {
  let Q = process.env.QIANDUAN_ROOT || '';
  if (!Q) {
    // 站点副本：站点目录的上一级就是前端根（shared/sites.meta.json 在那里）
    const up = path.resolve(process.cwd(), '..');
    Q = existsSync(path.join(up, 'shared', 'sites.meta.json')) ? up : DEFAULT_Q;
  }
  return { Q, B: process.env.VIDRANK_API_ROOT || DEFAULT_B };
}

/** 读 JSON；带 UTF-8 BOM 视为错误（Windows 写文件最易踩） */
function readJson(file) {
  const buf = readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    throw new Error(`BOM_NOT_ALLOWED: ${file}`);
  }
  return JSON.parse(buf.toString('utf8'));
}

/** 后端 config/sites/<id>/site.json 事实：站点身份、前端目录、售卖状态 */
function readSiteConfigs(B) {
  const dir = path.join(B, 'config', 'sites');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const file = path.join(dir, d.name, 'site.json');
      if (!existsSync(file)) return null;
      const j = readJson(file);
      return {
        config_dir: d.name,
        site_id: j.site_id,
        frontend_path: j.frontend_path,
        sale_status: j.sale_status || null,
      };
    })
    .filter(Boolean);
}

const EXIT = { PASS: 0, FAIL: 1, SKIP: 2, BLOCKED: 3, SCRIPT_ERROR: 4 };
const CHECK_ID = 'X1.1';
const argv = process.argv.slice(2);
const opt = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const hasFlag = (name) => argv.includes(`--${name}`);
const strict = hasFlag('strict');
const jsonOut = hasFlag('json');
const brief = hasFlag('brief');
const warnOnly = hasFlag('warn-only');

const { Q, B } = roots();
const startedAt = Date.now();

const ALL_STATES = ['idle', 'running', 'pending', 'result', 'partial', 'failed', 'blocked', 'quota', 'paywall', 'resumed', 'empty', 'rate_limit'];
const CORE_STATES = ['idle', 'running', 'result', 'failed', 'empty'];
// §4.4「任意 → 失败/限流/额度三态」：所有站都必须有失败、阻塞、额度三种可见态
const ERROR_STATES = ['failed', 'blocked', 'quota'];

function loadMeta() {
  return readJson(path.join(Q, 'shared', 'sites.meta.json'));
}

/** 前端源码可搜文本：只扫源码与 public 静态资源，不扫 dist / node_modules */
function frontendCorpus(dir) {
  const parts = [];
  const walk = (d, depth = 0) => {
    if (depth > 6) return;
    let items = [];
    try {
      items = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (['node_modules', 'dist', '.git', '.astro', '.wrangler'].includes(it.name)) continue;
      const p = path.join(d, it.name);
      if (it.isDirectory()) {
        walk(p, depth + 1);
        continue;
      }
      if (!/\.(astro|html|js|mjs|css|json|md)$/i.test(it.name)) continue;
      try {
        const size = statSync(p).size;
        if (size > 1_500_000) continue;
        parts.push(readFileSync(p, 'utf8'));
      } catch {
        /* 单个文件读不到不影响整体结论 */
      }
    }
  };
  walk(dir);
  return parts.join('\n');
}

function checkSite(siteId, siteMeta, cfg) {
  const assertions = [];
  const add = (name, ok, detail, level = 'fail') => assertions.push({ name, ok, detail, level });
  const exp = siteMeta?.experience || null;

  // 后端事实
  const cfgDir = path.join(B, 'config', 'sites', cfg?.config_dir || siteId);
  const hasBackend = existsSync(cfgDir);
  const chain = hasBackend && existsSync(path.join(cfgDir, 'chain.json')) ? readJson(path.join(cfgDir, 'chain.json')) : null;
  const caps = hasBackend && existsSync(path.join(cfgDir, 'capabilities.json')) ? readJson(path.join(cfgDir, 'capabilities.json')) : null;
  const siteJson = hasBackend && existsSync(path.join(cfgDir, 'site.json')) ? readJson(path.join(cfgDir, 'site.json')) : null;
  const saleStatus = siteJson?.sale_status || cfg?.sale_status || null;
  const sellable = saleStatus === 'on_sale';
  const chainEnabled = siteJson?.chain?.enabled === true || !!chain;

  if (!exp) {
    return {
      site_id: siteId,
      status: 'SKIP',
      skip_reason: 'no_experience',
      evidence: `${siteId}: sites.meta.json 未声明 experience`,
      assertions,
      chain: { has_chain: !!chain, sellable, sale_status: saleStatus },
    };
  }
  if (!hasBackend || !chain) {
    return {
      site_id: siteId,
      status: 'SKIP',
      skip_reason: 'no_backend_tree',
      evidence: `${siteId}: 后端声明树不可用（${path.relative(Q, cfgDir)}），无法对账`,
      assertions,
      chain: { has_chain: false, sellable, sale_status: saleStatus },
    };
  }
  if (!chainEnabled) {
    return {
      site_id: siteId,
      status: 'SKIP',
      skip_reason: 'chain_disabled',
      evidence: `${siteId}: site.json#chain.enabled=false，本站不宣称链能力`,
      assertions,
      chain: { has_chain: !!chain, sellable, sale_status: saleStatus },
    };
  }

  // 1) 契约骨架（tracker 型工具没有 submit→result 旅程，三项按 info 记，不算缺陷）
  const journey = exp.journey || {};
  const tracker = journey.type === 'tracker';
  const jLevel = tracker ? 'info' : 'fail';
  add('journey.input', tracker || !!journey.input, `input=${journey.input || (tracker ? 'tracker 型不适用' : '缺失')}`, jLevel);
  add('journey.result', tracker || !!journey.result, `result=${journey.result || (tracker ? 'tracker 型不适用' : '缺失')}`, jLevel);
  add(
    'journey.primary_next',
    tracker || ['recheck', 'deliver', 'notify', 'upgrade', 'none'].includes(journey.primary_next),
    `primary_next=${journey.primary_next || (tracker ? 'tracker 型不适用' : '缺失')}`,
    jLevel,
  );

  // 2) 状态矩阵
  const states = Array.isArray(exp.states) ? exp.states : [];
  const statesDetail = `声明=[${states.join(',')}]`;
  const missingCore = CORE_STATES.filter((s) => !states.includes(s));
  add('states.core', missingCore.length === 0, missingCore.length ? `缺 ${missingCore.join(',')}` : statesDetail);
  const missingErr = ERROR_STATES.filter((s) => !states.includes(s));
  add('states.error_three', missingErr.length === 0, missingErr.length ? `缺 ${missingErr.join(',')}` : '失败/阻塞/额度齐备');
  const asyncChain = chain?.async === true || (chain.steps || []).some((s) => s.executor === 'job' || s.async === true);
  if (asyncChain) add('states.pending', states.includes('pending'), states.includes('pending') ? 'pending 已声明' : '异步链缺 pending');
  if (sellable || (chain?.pricing?.sellable === true)) {
    add('states.paywall', states.includes('paywall'), states.includes('paywall') ? 'paywall 已声明' : '在售站缺 paywall 态');
  }
  add('states.known', states.every((s) => ALL_STATES.includes(s)), states.filter((s) => !ALL_STATES.includes(s)).join(',') || '无未知态', 'warn');

  // 3) §4.4 绑定
  const bindings = exp.bindings || {};
  const hasObject = (chain.steps || []).some((s) => !!s.object) || !!chain.object;
  const needs = [
    { key: 'object', need: hasObject, why: 'chain.steps[].object' },
    { key: 'notify', need: !!caps?.notify, why: 'capabilities.notify' },
    { key: 'deliver', need: !!caps?.deliver || (chain.deliverables || []).length > 0, why: 'capabilities.deliver / chain.deliverables' },
    { key: 'recheck', need: !!(chain.loop && chain.loop.recheck_step), why: 'chain.loop.recheck_step' },
    { key: 'paywall', need: sellable, why: 'site.json#sale_status=on_sale' },
  ];
  for (const n of needs) {
    const bound = bindings[n.key];
    if (!n.need) {
      add(`bindings.${n.key}`, true, '后端未声明该能力，不需要入口', 'info');
      continue;
    }
    add(`bindings.${n.key}`, !!(bound && bound.entry), `后端声明 ${n.why}，契约 ${bound && bound.entry ? 'entry=' + bound.entry : '缺入口'}`);
    if (n.key === 'object' && bound && bound.entry) add('bindings.object.resume', !!bound.resume, bound.resume ? 'resume 已声明' : 'object 出示历史/续跑，必须声明 resume');
    if (n.key === 'notify' && bound && bound.entry) add('bindings.notify.unsubscribe', !!bound.unsubscribe, bound.unsubscribe ? 'unsubscribe 已声明' : '通知能力必须能退订');
  }

  // 4) 入口在前端源码里真实存在
  const fdir = cfg?.frontend_path ? path.resolve(B, cfg.frontend_path) : null;
  const corpus = fdir && existsSync(fdir) ? frontendCorpus(fdir) : '';
  const selectorChecks = [
    ['journey.input', journey.input],
    ['journey.result', journey.result],
    ...Object.entries(bindings).flatMap(([k, v]) => [
      [`bindings.${k}.entry`, v?.entry],
      [`bindings.${k}.unsubscribe`, v?.unsubscribe],
    ]),
  ].filter(([, sel]) => typeof sel === 'string' && sel.trim() !== '');
  for (const [name, sel] of selectorChecks) {
    const bare = sel.replace(/^#/, '').replace(/^\./, '');
    const hit = corpus.includes(sel) || corpus.includes(`id="${bare}"`) || corpus.includes(`id='${bare}'`) || corpus.includes(`"${bare}"`);
    add(`source.${name}`, hit, hit ? `${sel} 在源码中可达` : `${sel} 在${fdir ? '前端源码' : '前端目录缺失'}里找不到`);
  }

  // 5) 在售站不留假入口：升级必须走 entitlement.next_action 或定价页
  if (sellable) {
    add(
      'paywall.real_entry',
      /showPaywall|next_action|\/pricing/.test(corpus),
      /showPaywall|next_action|\/pricing/.test(corpus) ? '升级入口接 entitlement.next_action / 定价页' : '升级入口没有任何真实落点',
    );
  }

  const failed = assertions.filter((a) => !a.ok && a.level === 'fail');
  const warned = assertions.filter((a) => !a.ok && a.level === 'warn');
  const status = failed.length === 0 && (!strict || warned.length === 0) ? 'PASS' : 'FAIL';
  const failedNames = failed.map((a) => a.name);
  const warnNames = warned.map((a) => a.name);
  return {
    site_id: siteId,
    status,
    evidence: `${siteId}: ${assertions.length} 条断言，FAIL=[${failedNames.join(',') || '无'}]${warnNames.length ? `，WARN=[${warnNames.join(',')}]` : ''}`,
    fix_hint: failed.length ? `按 §4.4 补入口或在契约里删除未声明能力：${failedNames.slice(0, 3).join('/')}` : '',
    assertions,
    chain: {
      has_chain: true,
      async: asyncChain,
      sellable,
      sale_status: saleStatus,
      steps: (chain.steps || []).length,
      mcp: !!(chain.entrypoints?.mcp?.tools || []).length,
    },
  };
}

function main() {
  let meta;
  try {
    meta = loadMeta();
  } catch (e) {
    // 构建机（Cloudflare Pages 等）没有前端根：无法对账 ≠ 站点缺陷。
    // prebuild 用 --warn-only/--brief 时按放行处理（exit 0），否则如实 SKIP(no_meta)。
    const msg = `${path.join(Q, 'shared', 'sites.meta.json')} 不可读（${e.message}），无法对账体验契约`;
    if (brief) console.log(`X1.1 - SKIP no_meta ${msg}`);
    else console.log(JSON.stringify({ check_id: CHECK_ID, status: 'SKIP', site_id: opt('site') || null, at: new Date().toISOString(), evidence: msg, fix_hint: '', duration_ms: Date.now() - startedAt, skip_reason: 'no_meta' }, null, 2));
    process.exit(warnOnly || strict ? EXIT.PASS : EXIT.SKIP);
  }
  let configs = [];
  try {
    configs = readSiteConfigs(B);
  } catch {
    configs = [];
  }
  const cfgById = new Map(configs.map((c) => [c.site_id, c]));

  const wantAll = hasFlag('all');
  const siteId = opt('site');
  if (!wantAll && !siteId) {
    console.error('用法: node chain-ui-parity.mjs --site=<id> [--strict] [--json] | --all [--json]');
    process.exit(EXIT.SKIP);
  }
  const targets = wantAll ? (meta.sites || []).map((s) => s.site_id) : [siteId];
  const unknown = targets.filter((id) => !(meta.sites || []).some((s) => s.site_id === id));
  if (unknown.length) {
    const msg = `站点未在 sites.meta.json 登记：${unknown.join(',')}`;
    if (jsonOut || !wantAll) {
      if (brief) console.log(`X1.1 ${unknown[0]} SKIP site_not_registered ${msg}`);
      else console.log(JSON.stringify({ check_id: CHECK_ID, status: 'SKIP', site_id: unknown[0], at: new Date().toISOString(), evidence: msg, fix_hint: '', duration_ms: Date.now() - startedAt, skip_reason: 'site_not_registered' }, null, 2));
      process.exit(warnOnly ? EXIT.PASS : EXIT.SKIP);
    }
    console.error(msg);
    process.exit(EXIT.SKIP);
  }

  const results = targets.map((id) => {
    const t0 = Date.now();
    let r;
    try {
      r = checkSite(id, (meta.sites || []).find((s) => s.site_id === id), cfgById.get(id));
    } catch (e) {
      r = { site_id: id, status: 'SCRIPT_ERROR', evidence: `X1.1 执行异常：${e.message}`, assertions: [] };
    }
    r.check_id = CHECK_ID;
    r.at = new Date().toISOString();
    r.fix_hint = r.fix_hint || '';
    r.duration_ms = Date.now() - t0;
    return r;
  });

  if (wantAll) {
    const counts = { PASS: 0, FAIL: 0, SKIP: 0, SCRIPT_ERROR: 0 };
    results.forEach((r) => {
      counts[r.status] = (counts[r.status] || 0) + 1;
    });
    console.log(JSON.stringify({ check_id: CHECK_ID, schema: 'x1.1-chain-ui-parity-v1', at: new Date().toISOString(), counts, results }, null, 2));
    const bad = counts.FAIL + counts.SCRIPT_ERROR;
    process.exit(bad ? EXIT.FAIL : counts.PASS ? EXIT.PASS : EXIT.SKIP);
  }

  const r = results[0];
  // 新站门禁（--strict）：无 experience 声明 = 不可构建（§9 P3），但后端树不可用不算站点问题
  if (strict && r.status === 'SKIP' && r.skip_reason === 'no_experience') {
    r.status = 'FAIL';
    r.evidence = `${r.evidence}；--strict：新站必须声明 experience（§4.2）`;
    r.fix_hint = '在 shared/sites.meta.json 给该站补 experience（journey/states/sample/metrics），见 §4.2 字段全集';
  }
  // 存量站过渡期：结论不改写，只把退出码降为 0（advisory 在产物里可查）
  const advisory = warnOnly && r.status !== 'SCRIPT_ERROR';
  if (advisory) r.advisory = true;

  if (brief) {
    const failTxt = r.status === 'FAIL' ? ` FAIL=${(r.assertions || []).filter((a) => !a.ok && a.level === 'fail').map((a) => a.name).join(',')}` : '';
    const reason = r.skip_reason ? ` ${r.skip_reason}` : '';
    const tag = advisory && r.status !== 'PASS' ? 'WARN' : r.status;
    console.log(`X1.1 ${r.site_id} ${tag}${reason} 断言=${(r.assertions || []).length}${failTxt}${advisory && failTxt ? '（存量过渡期不阻断，见 §11）' : ''}`);
  } else {
    console.log(JSON.stringify(r, null, 2));
  }
  if (advisory) process.exit(EXIT.PASS);
  // --strict 只把"缺契约"当缺陷；环境不可判定（no_meta / no_backend_tree / chain_disabled）放行，
  // 否则构建机上没有后端树就会把正常构建判死。
  if (strict && r.status === 'SKIP') process.exit(EXIT.PASS);
  process.exit(EXIT[r.status] ?? EXIT.SCRIPT_ERROR);
}

main();
