---
description: 前端站点哪些改动必须先做站点检查
alwaysApply: true
---

# frontend / check-trigger

## 触发条件（任一命中：先检查，再发布）

- 准备发布：改了 `src/**`、`public/**`、`astro.config.*`、`functions/**`、`package.json` 构建脚本；
- 改了共享样式/脚本（另一站也引用）：必须同步升引用版本号并清 CDN；
- 线上表现与本地不一致（缓存、CSP、代理）；
- 用户要求检查/审计/验收。

## 统一入口（禁止自创检查流程）

```powershell
& 'D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe' D:\phpstudy_pro\WWW\vidrank-api\scripts\checks\run.php --all --site=<site_id> --report
```

- 产物只落 `vidrank-api\.verify\checks\<YYYY-MM-DD>\`；
- 截图只落 `vidrank-api\.verify\screenshots\<YYYY-MM-DD>\<site_id>\`。

## 必须包含浏览器真实交互验证（不可跳过）

- 全新 Chrome 独立配置文件 + 禁用缓存；
- 断点至少 `390 / 768 / 1440`；登录态与未登录态各一遍；
- 异步渲染组件二次等待后再断言与截图；
- 结论必须 PASS / FAIL / SKIP 三态，SKIP 带理由码；`n=0` 判 SKIP（`no_sample`），不得 PASS。
