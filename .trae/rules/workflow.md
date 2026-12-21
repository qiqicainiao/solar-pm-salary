---
description: 前端站点规则的总入口（必读顺序与停止条件）
alwaysApply: true
---

# frontend / workflow

> 本文件由 `shared/agent-kit` 分发；改内容只改套件源文件，改完重跑 `sync-agent-kit.mjs --all`。

## 必读顺序（缺一步就停）

1. 本仓库 `AGENTS.md`
2. `.trae/rules/*.md`（含本文件）
3. `.trae/plans/ACTIVE.md` 及其列出的所有 `status: active` 计划
4. `req-ledger`：**九站共用一份**，路径是工作区根的 `.trae\memory\req-ledger.md`（不是本站目录下的 `.trae\memory\`；本站若没有该文件，说明你在站级会话里，必须回到工作区根读）
5. 对应 skill（站点检查走 `shared\agent-kit\skills\site-check\SKILL.md`；新需求走 `shared\agent-kit\skills\req-intake\SKILL.md`）

## 通用铁律（与后端同源，编号固定）

| 编号 | 铁律 |
|---|---|
| C-1 | 用户提交的原文一律不落库：不进埋点、不进日志、不进 `localStorage`/`sessionStorage` |
| C-2 | 前端不手写事件字段名，只调 `VR.init/run/blocked/setConsent` |
| C-3 | 未登记的事件/字段不得上报；新增必须走后端 `EventSpec` 升版流程 |
| C-4 | 检查输出统一 JSON + 规定退出码，禁止自由格式 |
| C-5 | 九站共享的规则/脚本/判据只存一份（`shared\agent-kit` + 后端 `config\checks`），由同步脚本分发 |
| C-6 | AI 只产出建议，不得自动修改线上行为 |
| C-7 | 每条建议必须附可复现查询与数值 |
| C-8 | 不写时间估算，只写阶段与验收 |

## 停止条件

- `verify-agent-kit.mjs` 非 0：先修规则分发。
- 契约与代码不一致（`contract-check` FAIL）：先修契约，不写新功能。
- 无 REQ-ID 要改线上行为：停下，先立 REQ。

## 命令

```powershell
. D:\phpstudy_pro\WWW\qianduan\shared\agent-kit\env.ps1
node $Q\shared\agent-kit\scripts\verify-agent-kit.mjs
node $Q\shared\agent-kit\scripts\gate.mjs --changed   # M4 起可用
```
