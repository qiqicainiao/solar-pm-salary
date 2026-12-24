---
description: 前端埋点调用规则（只调 SDK，不拼事件体）
alwaysApply: true
---

# frontend / telemetry

## 唯一写法

```js
VR.init({ siteId: '<site_id>' })
VR.run({ tool: '<site_id>', tool_step: 'submit' })   // run_start
VR.run({ tool: '<site_id>', outcome: 'ok', ms: 1200 }) // run_done
VR.blocked({ planGate: 'paywall' })                  // 额度/付费墙拦截
VR.setConsent(true)
```

- 禁止在站点内出现事件名字符串字面量（如 `'run_done'`）与手写字段名。
- 埋点失败一律静默，绝不阻塞主流程；网络请求只允许一个文件封装。

## 时机清单

| 信号 | 时机 | 调用 |
|---|---|---|
| 进入工具并开始输入 | 输入区获得首次输入 | `VR.run({tool_step:'input'})` |
| 点击执行 | 提交按钮 click，请求前 | `VR.run({tool_step:'submit'})` |
| 结果成功 | 渲染完成后 | `VR.run({outcome:'ok', ms})` |
| 结果失败 | 失败分支 | `VR.run({outcome:'fail'})` |
| 付费墙露出 | 付费墙 DOM 可见 | `VR.blocked({planGate:'paywall'})` |
| 额度拦截 | 403 QUOTA_BLOCKED | `VR.blocked({planGate:'anon_limit'\|'account_free'})` |

支付类信号（`pay_start / pay_ok`）只由服务端产生，前端**不得**上报。

## 隐私

用户输入原文（简历/音频/URL/标签/金额）永不进埋点；只允许长度、分桶、hostname、脱敏值。

## 双向静态对账（闸 B，prebuild 强制）

`npm run prebuild` 已接 `scripts/telemetry-parity.mjs`（单一源 `shared/agent-kit/scripts/`，禁止手改站点副本）：

- 正向：`site.json` 登记的事件必须有生产者（字面量模型查字面量；VR SDK 模型查 `VR.init/VR.run` 载体与 `/bff/js/vr-<site>.js` 引入）。
- 反向：代码里 `event: 'x'` / `track('x')` / `data-event="x"` 且不在本站清单 → 未登记事件名。
- 退出码：`--strict` 有漂移 = 1（**新站必须用 `--strict`**）；不带 = 仅告警（存量站过渡）。
- 后端树不在本机（Cloudflare Pages 构建机）→ `SKIP(no_backend_tree)` 放行，属预期。
- 对账全绿不等于埋点正确：最终以 `contract-check.php --events=` 线上实测为准。
