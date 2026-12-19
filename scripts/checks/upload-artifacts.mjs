#!/usr/bin/env node
// site-check 步骤 5：把浏览器/源码判据产物回传后端（三层协同 Phase 1/2）。
//
// 分工：
//   · 真相落点仍由后端 `CheckArtifactIngest` 写 `.verify/checks/<date>/`；
//   · 本脚本只负责把 CI 产物装进 `check-artifact-v1` 信封并 POST /ops/api/check-artifacts；
//   · 上传失败不伪造结论：产物写 outbox（`<dir>/_outbox/`），退出码 1，等下一次重试。
//
// 用法（一般由站点仓库 workflow 调用）：
//   node scripts/checks/upload-artifacts.mjs --dir=<产物目录> --site=dqf-tracker \
//     --runner=gh-actions/dqf-tracker --backend=https://api.guomeijiayu.com \
//     [--repo=org/repo] [--commit=<sha>] [--build-id=<id>] [--target-url=<url>] \
//     [--outbox=<dir>] [--run-id=<id>] [--dry-run]
// 环境变量：CHECK_ARTIFACTS_TOKEN（必填；缺失→BLOCKED，不假装成功）
// 退出码：0 全部受理 / 1 有拒收或网络失败 / 2 参数错 / 3 缺 token
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const STATUSES = ['PASS', 'FAIL', 'SKIP', 'BLOCKED', 'SCRIPT_ERROR'];
const SCHEMA = 'check-artifact-v1';

const argv = process.argv.slice(2);
const opt = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const dir = opt('dir');
const site = opt('site');
const runner = opt('runner');
const backend = (opt('backend') || 'https://api.guomeijiayu.com').replace(/\/+$/, '');
if (!dir || !site || !runner) {
  console.error('用法: node upload-artifacts.mjs --dir=<dir> --site=<site_id> --runner=<runner_id> [--backend=<url>]');
  process.exit(2);
}
if (!existsSync(dir)) {
  // 构建/检查步骤已失败时目录不会存在；真正的失败在上一步，这里不叠加一层误导性的红
  console.error(`SKIP 产物目录不存在（上一步未产出）：${dir}`);
  process.exit(0);
}

const token = process.env.CHECK_ARTIFACTS_TOKEN || '';
if (!token) {
  console.error('BLOCKED 缺 CHECK_ARTIFACTS_TOKEN：不伪造上传成功，产物保留在本地 outbox');
  process.exit(3);
}

const outbox = opt('outbox') || path.join(dir, '_outbox');
const envelope = {
  schema: SCHEMA,
  runner_id: runner,
  repo: opt('repo') || '',
  commit: opt('commit') || '',
  build_id: opt('build-id') || '',
  target_url: opt('target-url') || '',
};
const runId = opt('run-id');
if (runId) envelope.run_id = runId;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const artifacts = [];
for (const f of readdirSync(dir).sort()) {
  if (!f.endsWith('.json')) continue;
  let raw;
  try {
    raw = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  } catch (e) {
    console.error(`SKIP 非法 JSON：${f}（${e.message}）`);
    continue;
  }
  // 聚合文件（site-check-browser-v1）不是单条产物，跳过
  if (!raw || typeof raw !== 'object' || !raw.check_id) continue;
  if (!STATUSES.includes(raw.status)) {
    console.error(`SKIP 非法 status：${f}（${raw.status}）`);
    continue;
  }
  const evidence = String(raw.evidence ?? '');
  artifacts.push({
    ...raw,
    site_id: raw.site_id || site,
    at: raw.at || new Date().toISOString(),
    evidence,
    evidence_sha256: raw.evidence_sha256 || sha256(evidence),
    duration_ms: Number(raw.duration_ms) || 0,
  });
}

if (artifacts.length === 0) {
  console.error(`FAIL 目录里没有可上传的判据产物：${dir}`);
  process.exit(1);
}
envelope.artifacts = artifacts;

const body = JSON.stringify(envelope);
if (hasFlag('dry-run')) {
  console.log(JSON.stringify({ dry_run: true, count: artifacts.length, envelope: { ...envelope, artifacts: undefined } }, null, 2));
  process.exit(0);
}

const saveOutbox = (reason) => {
  mkdirSync(outbox, { recursive: true });
  const file = path.join(outbox, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, `${body}\n`, 'utf8');
  console.error(`FAIL ${reason}；请求体已留 outbox：${file}`);
};

try {
  const res = await fetch(`${backend}/ops/api/check-artifacts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body,
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON 响应按失败处理 */
  }
  if (!res.ok) {
    saveOutbox(`HTTP ${res.status} ${parsed?.error || text.slice(0, 200)}`);
    process.exit(1);
  }
  console.log(JSON.stringify(parsed, null, 2));
  if ((parsed?.rejected || 0) > 0) {
    console.error(`FAIL 有 ${parsed.rejected} 条被后端拒收（原因见上）`);
    process.exit(1);
  }
  process.exit(0);
} catch (e) {
  saveOutbox(`网络/超时：${e.message}`);
  process.exit(1);
}
