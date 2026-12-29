---
description: 前端体验契约与链能力对账规则
alwaysApply: true
---

# frontend / experience

> 选型与分级标准（门 0 封装抗复刻 + 门 1–4 留存准入、五层漏斗 L0–L4、`product/candidate/exempt` 分级）见同目录 `site-selection.md`。`experience.metrics` 必须按该文件的五层漏斗填写：`exempt` 站可以不改功能，但**同样不得省略 L2 回访与 L3 沉淀指标**。

## 唯一来源

- 体验声明只写 `shared/sites.meta.json#experience`，禁止站点内新增 `experience*.json`。
- `journey.*` / `bindings.*` 的选择器一律写**纯 id**（`#foo`），不要写 `form#foo` 这类组合选择器：源码可达断言按 `id="foo"` 文本匹配，组合写法会假红（2026-12-29 实测 audiogram/youtube）。
- 链能力（`object/notify/deliver/recheck/paywall`）只从后端 `chain.json` / `capabilities.json` / `pricing` 读，**不复制** channel、formats、step 等事实。
- 站点差异只允许覆盖文案包与 CSS 变量，不许再写第二份能力清单。

## 必须覆盖的状态

`idle / running / pending / result / partial / failed / blocked / quota / paywall / resumed / empty`。

- 异步链必须有 `pending` + 自动轮询 + 刷新续跑；恢复只允许服务端安全快照或 localStorage 白名单键（`job_id / scope_key / site_id`）。
- 结果页只允许一个主行动（复检 / 导出 / 订阅 / 升级 / none），按链声明排序。
- 未 `sellable` 不显示价格、不拦请求；失败、限流、额度三态必须有文案与可执行动作。

## 链能力 ↔ 页面入口（缺一即红）

| 声明 | 页面必须有 |
|---|---|
| `isAsync` | pending 三件套 |
| `step.object` | 历史 / 继续上次（按 `scope_key`） |
| `capabilities.notify` | 订阅 + 退订 |
| `capabilities.deliver` | 按 `formats` 导出 |
| `loop.recheck_step` | 复检入口且请求带同一 `scope_key` |
| `pricing.sellable=true` | 唯一升级路径 |

## 对外能力的判据

- 只有**可复算、可审计、可计费**的能力才允许 API/MCP。三者缺一，只能内部或存证。
- 前端实现不适合封装时，按序选择：① 抽最小可复算核心下沉服务端（golden vectors 对账）→ ② 服务端 headless 渲染/转码（异步）→ ③ 客户端执行 + 服务端存证（`result_unverifiable`，不开放计算 API/MCP）。
- 禁止：用 LLM 做算术/查表；造假 `/verify`；把 Canvas 像素当 MCP 结果；声明 `entrypoints.mcp` 而无 `runForMcp()`。

## 性能

- 同步链只跑轻计算（目标 p95 ≤800ms，纯内核 ≤20ms）；超过 200ms 下沉 worker 走 `pending`。
- 规则表按版本缓存，entitlement 短 TTL + ETag，静态资源走边缘缓存。
- 前端只允许即时预览；保存、交付、对外一律以服务端结果为准，`parity_mismatch` 必须记录。

## 检查

- 静态对账（X1.1）：`node shared/agent-kit/scripts/chain-ui-parity.mjs --site=<id> [--strict] [--json]`——含状态矩阵、§4.4 能力绑定、入口在前端源码可达、在售站无假升级入口。自包含（不 import `_lib.mjs`），因此同一份文件既能在工作区/后端执行壳（`vidrank-api/scripts/checks/x1_1_chain_ui_parity.php`）里跑，也作为站内副本 `scripts/checks/chain-ui-parity.mjs` 由 prebuild 调用（禁止手改副本）。
- prebuild 口径：**新站** `--strict`（未声明 `experience` 直接阻断构建）；**存量站**过渡期 `--brief --warn-only`（结论如实保留，只把退出码降为 0，§11 先告警两个发布周期）。
- 浏览器验收（X1.2）：`node shared/agent-kit/scripts/tool-journey.mjs --site=<id> [--base=<url>]`，每个工具页在 390/768/1440 截 `initial / filled / result / next-action`，断言结果可见、主行动可见且可点、无横向溢出、无 pageerror、3G 下首屏到结果 ≤6s。
- 状态矩阵（X1.3）：`node shared/agent-kit/scripts/experience-states.mjs --site=<id>`——逐状态给 verdict：`observed`（真实触发：只阻断 `/bff/<site>/check*` 造 failed、把同一测试设备桶的额度用尽造 quota）/ `covered_by`（result·running→X1.2、paywall→X1.4）/ `ui_contract`（服务端不可安全触发时只在页面内驱动 `VRChainUI` 验渲染契约）/ `not_forcible`（连渲染契约都没有）。存在 `not_forcible` → `SKIP(not_forcible:<states>)`，不得报 PASS。
- 付费墙可达（X1.4）：`node shared/agent-kit/scripts/paywall-reachability.mjs --site=<id>`——接口面读 `/bff/<site>/billing/status`，浏览器面要求入口初始不报价、结果页主行动点下去要么挂载付费墙、要么跳定价页（HTTP 200 且有计划价格文案）；点了没反应＝`dead_end`＝FAIL。未售站 `SKIP(not_on_sale)`。
- 指标口径（X1.5，非阻断）：`node shared/agent-kit/scripts/funnel-metrics.mjs --site=<id>`——`experience.metrics` × `config/standard-events.json`：未知指标键 FAIL；缺来源事件记 `source_missing(needs_event:…)` 只告警，需新事件另立 REQ。
- 运行时状态机：只能引用分发副本 `public/assets/js/chain-ui.js`（`VRChainUI`），带版本号 `?v=`；站点禁手改。
- `n=0` 记 `SKIP(no_tool)` / `SKIP(no_sample)`，不得 PASS；截图落 `.verify/screenshots/<date>/<site>/<tool>/`。
