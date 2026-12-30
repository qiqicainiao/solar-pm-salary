---
description: 前端埋点调用规则（只调 SDK，不拼事件体）
alwaysApply: true
---

# frontend / telemetry

## 唯一写法（SDK 3.4.0 三段式 + 6 个侧证动作，2026-12-30 校正）

```js
VR.init({ siteId: '<site_id>' })                 // 或用 <script src="/bff/js/vr-<site_id>.js" data-vr-site="<site_id>">
VR.setConsent(true)                              // 同意后才允许发事件

var h = VR.run('<site_id>', 'text_short')        // ① 进入输入：run_start（带 input_kind）
h.submit()                                       // ② 点执行：run_start 的 submit 步
h.ok()                                           // ③ 结果渲染完成：run_done（outcome=ok）
h.fail('quota')                                  // ③' 失败分支：run_done（outcome=fail + error_code）

VR.blocked('paywall')                            // 预检被拦：只发 run_start{plan_gate}，且**不要**再调 run()

// 6 个侧证动作（EventSpec 1.2 / 1.3）：只在**真实动作成功那一刻**调，没有该动作就不写
VR.contextReused('<site_id>')                    // 复用上次保存的对象/参数再运行
VR.exported('<site_id>')                         // 导出/分享成功（文件下载完成、复制成功）
VR.complianceSigned('<site_id>')                 // 签署/盖章完成
VR.officialSynced('<site_id>')                   // 官方/第三方系统同步成功
VR.batchStarted('<site_id>')                     // 批量任务真正启动（多对象/多文件）
VR.notifySubscribed('<site_id>')                 // 提醒/预约订阅**落库成功**（返回 created 或 reactivated）
```

- 第一参 = 工具 id，第二参 = 输入类型（`text_short` / `text_long` / `file` / `url` / `audio` / `image` / `number`），**只记类型、绝不记内容**；第三参可选，只放 `quotaLeft` / `planGate` 快照。
- `run()` 返回句柄：`submit()` 每次运行只允许调一次，`ok()` / `fail()` 二选一且只发一条。
- 旧写法 `VR.run({ tool, tool_step: 'submit' })` **已废止**：SDK 3.2.0 起对象会被当成工具 id，结果是"工具为空 + 永不发 run_done"。telemetry-parity 只查 `VR.init/VR.run` 载体，查不出这类漂移，所以必须按本文件写。
- 侧证动作**不接收任何内容字段**（只有 tool），参数可省略（缺省用 site_id）；SDK 内部已处理 consent，未同意时静默不发。同一动作只接一处，禁止为了凑数在没有该动作的站伪造调用——恒为 0 是设计口径。

- 禁止在站点内出现事件名字符串字面量（如 `'run_done'`）与手写字段名。
- 埋点失败一律静默，绝不阻塞主流程；网络请求只允许一个文件封装。

## 时机清单

| 信号 | 时机 | 调用 |
|---|---|---|
| `run_start`（tool_step=input） | 进入工具并开始输入 | `VR.run(tool, inputKind)` |
| `run_start`（tool_step=submit） | 提交按钮 click，请求前 | `h.submit()` |
| `run_done`（outcome=ok） | 结果成功，渲染完成后 | `h.ok()` |
| `run_done`（outcome=fail） | 失败分支 | `h.fail(code)` |
| `run_start`（plan_gate） | 预检被拦（额度/付费墙） | `VR.blocked(planGate)` |
| `context_reused` | 复用上次对象/参数再运行 | `VR.contextReused(tool)` |
| `export_clicked` | 导出/分享**成功** | `VR.exported(tool)` |
| `compliance_signed` | 签署/盖章完成 | `VR.complianceSigned(tool)` |
| `official_synced` | 官方系统同步成功 | `VR.officialSynced(tool)` |
| `batch_started` | 批量任务启动 | `VR.batchStarted(tool)` |
| `notify_subscribed` | 通知订阅落库成功（新建/重新激活） | `VR.notifySubscribed(tool)` |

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
