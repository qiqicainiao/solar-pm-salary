#!/usr/bin/env node
/**
 * 把站内 functions/ 合并进 dist/functions/。
 *
 * CF Pages 的 Functions 目录在**构建输出目录**下（dist/functions），不在仓库根。
 * 缺了这一步，GitHub 自动构建只会更新静态资源，线上 Functions 仍停在旧版 ——
 * 表现就是静态页已是新版、但代理还在按旧白名单丢头（X-Usage-Id 丢失 → 额度永远计 1 次）。
 */

import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(process.cwd());
const src = resolve(root, 'functions');
const out = resolve(root, 'dist', 'functions');

if (!existsSync(src)) {
  console.log('[functions] 站点没有 functions/，跳过');
  process.exit(0);
}
if (!existsSync(resolve(root, 'dist'))) {
  console.error('[functions] dist/ 不存在：请先跑 astro build');
  process.exit(1);
}

cpSync(src, out, { recursive: true });
console.log(`[functions] 已合并到 ${out}`);
