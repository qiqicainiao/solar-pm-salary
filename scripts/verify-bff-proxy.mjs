#!/usr/bin/env node
/**
 * prebuild 防漂移校验（站点内自包含版）。
 *
 * CF Pages 只 clone 单站仓库，上级 `../shared` 与 `../scripts` 都不存在，
 * 旧的 `node ../scripts/verify-bff-proxy.mjs` 在 CI 里会直接报找不到模块、构建立刻失败。
 * 因此这里改成：单一源可见时比对 sha256；独立构建时以站内 `_proxy.mjs` 为部署源并显式跳过。
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';

const siteDir = resolve(process.cwd());
const site = basename(siteDir);
const source = resolve(siteDir, '..', 'shared', 'bff-proxy.mjs');
const target = resolve(siteDir, 'functions', 'bff', '_proxy.mjs');

if (!existsSync(target)) {
  console.error(`[bff-proxy] ${site}: 缺 functions/bff/_proxy.mjs —— 无法部署`);
  process.exit(1);
}

if (!existsSync(source)) {
  console.log(`[bff-proxy] ${site}: 独立构建（无 shared/bff-proxy.mjs），以站内 _proxy.mjs 为部署源`);
  process.exit(0);
}

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const want = sha(source);
const got = sha(target);
if (want !== got) {
  console.error(
    `[bff-proxy] ${site}: functions/bff/_proxy.mjs 与单一源不一致（${got.slice(0, 12)} ≠ ${want.slice(0, 12)}）。\n` +
      `            改代理请只改 shared/bff-proxy.mjs，然后跑：node ../scripts/sync-bff-proxy.mjs`,
  );
  process.exit(1);
}
console.log(`[bff-proxy] ${site}: 代理副本与单一源一致（${want.slice(0, 12)}）`);
