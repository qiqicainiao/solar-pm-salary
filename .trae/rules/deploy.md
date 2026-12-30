---
description: 前端站点发布与回滚规则（三种部署拓扑）
alwaysApply: true
---

# frontend / deploy

## 三种部署拓扑（按站区分，不得混用）

| 站点 | 托管 | 发布方式 |
|---|---|---|
| li-resume-check / audiogram-gen / chatgpt-seo-audit | Cloudflare Pages | GitHub push 自动构建 |
| dqf-tracker / solar-pm-salary / gdpr-dpa-saas | Cloudflare Pages | **Git 集成（GitHub `main`）**；GitHub App 未授权该仓库时用 **Deploy Hook** 触发同一套 Git 构建（`npm run build` → `dist`） |
| daikuan / takehome-pay | 阿里云 nginx | 服务器 `git pull` |
| youtube-tag | 香港 nginx | 服务器 `git pull` |

> 2026-12-30 校正：三个 CF Pages 项目的 `source.type` 一直是 `github`（owner `qiqicainiao`、`production_branch=main`、`build=npm run build`、`out=dist`），此前"直传"只是**最近一次部署的 trigger 类型**（`ad_hoc`），不是项目类型。push 不触发构建的真因是 Cloudflare Pages GitHub App 未授权这三个仓库；修复前用 Deploy Hook 触发同一 Git 构建，修复后 push 自动构建。

## 红线

- Agent 严禁向服务器直接上传/打包/推送；唯一通道 = git 仓库 → 服务器拉取。
- 回滚点 = **commit + 迁移版本**；回滚 = `git revert` + 服务器 `git fetch origin && git reset --hard FETCH_HEAD`。
- 不建 `releases/<ts>/` + 软链切换目录。

## 发布后验证（缺一不可）

1. `Resolve-DnsName` 确认域名指向目标服务器；
2. `curl.exe` 拉线上正文与本地构建产物比对（不用 `Invoke-WebRequest`）；
3. 真实浏览器无缓存复测目标断点并截图；
4. 只看到 200 或标题变化不算验证通过。

## 凭据

- Cloudflare 令牌等敏感配置只存后端仓库 `deploy/cf-token.env`，前端仓库不落盘。
