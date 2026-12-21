---
description: 前端站点发布与回滚规则（三种部署拓扑）
alwaysApply: true
---

# frontend / deploy

## 三种部署拓扑（按站区分，不得混用）

| 站点 | 托管 | 发布方式 |
|---|---|---|
| li-resume-check / audiogram-gen / chatgpt-seo-audit | Cloudflare Pages | GitHub push 自动构建 |
| dqf-tracker / solar-pm-salary / gdpr-dpa-saas | Cloudflare Pages | 直传（`ad_hoc`） |
| daikuan / takehome-pay | 阿里云 nginx | 服务器 `git pull` |
| youtube-tag | 香港 nginx | 服务器 `git pull` |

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
