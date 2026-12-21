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
