/**
 * Cloudflare Pages Function — /bff/* 反代的**入口壳**（T3，2026-12-16）。
 *
 * 这里的实现只有一行 import + 一行转发：真正的代理逻辑在**同目录** `_proxy.mjs`，
 * 它是 `qianduan/shared/bff-proxy.mjs` 的逐字节副本（由 scripts/sync-bff-proxy.mjs 生成，
 * prebuild 校验 sha256）。**不要改这个文件，也不要改 _proxy.mjs** ——
 * 要改代理请改单一源，然后 `node ../scripts/sync-bff-proxy.mjs`。
 *
 * 为什么是同目录副本而不是跨目录 import：本站独立部署，`wrangler pages deploy .` 只上传
 * `dist/`（部署脚本把 `functions/` 复制进 `dist/functions`），跨出部署树的相对路径在云上
 * 打包时无法保证解析，上线即 500。
 */
import { proxyBff } from './_proxy.mjs';

export const onRequest = (context) =>
  proxyBff(context.request, 'solar-pm-salary', context.env && context.env.API_ORIGIN);
