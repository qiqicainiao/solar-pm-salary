---
description: 前端消费后端契约的硬规则（事件/路径/信封）
alwaysApply: true
---

# frontend / site-contract

> 契约权威在后端 `vidrank-api`。前端只消费，不定义。

## 入口唯一

- 业务：`POST /bff/<site_id>/check`
- 埋点：`POST /bff/<site_id>/track`
- SDK：`/bff/js/vr-<site_id>.js`（由后端 `scripts/emit-sdk-alias.php` 生成，前端不手写）
- 一律同源相对路径，禁止硬编码 API 域名，禁止依赖 CORS。

## 线格式（禁止改动）

批量信封 `site_id / consent / sess_ref / page_path / device_type / referrer_host` + `events[]`；
事件行 `{ event, ...业务字段平铺 }`。
禁止 `event_name`、`f_` 前缀、`{type,ts,global,data}` 嵌套信封（2026-11-12 因此丢两周数据）。

## 事件集合

- 前端只允许 `visit / run_start / run_done` + 6 个侧证（`context_reused / export_clicked / compliance_signed / official_synced / batch_started / notify_subscribed`）；`signup / pay_start / pay_ok / sub_end` 由服务端产生，前端上报会被拒收。
- 埋点调用只允许 `VR.init / VR.run / VR.blocked / VR.setConsent / VR.contextReused / VR.exported / VR.complianceSigned / VR.officialSynced / VR.batchStarted / VR.notifySubscribed`；不拼事件体。
- `props` 总量 ≤256 字节、单值 ≤32 字符；金额、原文、完整 URL、邮箱永不进事件。
- 判定站必须保留 `result_viewed / correction_submitted / correction_confirmed / false_negative_flagged` 四类反馈信号与判定六字段。

## 契约核对

```powershell
curl.exe -s https://<domain>/bff/<site_id>/manifests/<site_id>.json
```

契约里没有的事件/字段 = 不存在。要加，先走后端 `contracts/requests/` 需求单。
