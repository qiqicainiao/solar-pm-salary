# AGENTS.md —— 本仓库 AI 开发规则（强制，先读再写代码）

> 本站是 VidRank 生态前端站点：`site_id = solar-pm-salary`，线上域名 `solarpmlab.com`。
> **后端是契约权威，前端只消费契约。** 任何字段/事件/路径不一致 → 联调必失败。
> 构建：Astro `build.format = file`（无后缀 URL）；产物 `dist\`；托管 Cloudflare Pages，**Git 集成（GitHub `main`）**：`npm run build` → `dist`。GitHub App 未授权本仓库时用 Deploy Hook 触发同一 Git 构建（2026-12-30 校正：此前"直传"仅是部署 trigger 类型）。

## 一、开工前读三份文件（按顺序）

1. 后端仓库 `vidrank-api` 根目录 `AGENTS.md`（一页规则）
2. `..\..\vidrank-api\contracts\solar-pm-salary\contract.md`（本站事件清单 + 字段类型 + 信封示例）
3. 线上机器可读契约：
   ```bash
   curl -s https://solarpmlab.com/manifests/solar-pm-salary.json | head -c 2000
   ```

契约里没有的事件/字段 = **不存在**，禁止自创。

## 二、铁律（违反 = 返工）

1. **入口唯一**：业务 `POST /bff/solar-pm-salary/check`；埋点 `POST /bff/solar-pm-salary/track`；SDK `/bff/js/vr-solar-pm-salary.js`。禁止新路径。
2. **同源相对路径**：一律 `/bff/...`，禁止硬编码 API 域名、禁止依赖 CORS。
3. **线格式扁平**：顶层信封 `site_id/consent/sess_ref/page_path/device_type/referrer_host` + `events[]`；事件行 `{event, ...业务字段平铺}`。禁止 `event_name`、`f_` 前缀、嵌套信封（历史事故：丢两周数据）。
4. **只报清单内事件**，上线前用后端 `contract-check.php --events=` 比对。
5. **枚举逗号分隔**（`enum:5,7,10,12` 传 int 或逗号串，用 `|` 会静默丢弃）。
6. **每次上报带 `event_id`**（16 hex，`crypto.getRandomValues`，服务端去重）。
7. **consent=false 只发 `{event,total}` 聚合**，不带业务字段。
8. **隐私红线**：用户输入原文（薪资/工时/邮箱/topic）禁止进埋点，只允许 hash/长度/hostname/脱敏/分桶。
9. **有判定面必须实现**：`result_viewed`、`correction_submitted`（带六字段 rule_id/rule_version/confidence/matched_terms/diff_detail/sample_source + 业务事实对）、`correction_confirmed`、`false_negative_flagged`；`check_completed` 带 `check_duration_ms`+`render_ms` 双计时。
10. **网络单点**：`functions/bff/_proxy.mjs` 是唯一请求封装；埋点失败静默，绝不阻塞主流程。

## 三、交付前自检（复制执行）

```powershell
# 1) manifest 可达
curl.exe -s -o NUL -w "%{http_code}`n" https://solarpmlab.com/manifests/solar-pm-salary.json    # 期望 200

# 2) 构建（含 functions 复制与 CSP 哈希注入）
npm run build      # astro build && copy-functions && emit-csp-hashes

# 3) 契约自检（在 vidrank-api 仓库跑）
& 'D:\phpstudy_pro\Extensions\php\php8.2.9nts\php.exe' ..\..\vidrank-api\scripts\contract-check.php --site=solar-pm-salary --base=https://solarpmlab.com --events=page_view,check_started
```

产物 `dist\` 由 Cloudflare Pages Git 构建（`npm run build`）产出；发布后必须 `curl.exe` 比对线上正文并做真实浏览器复测。

## 四、禁止

- ❌ 复制其他站的旧版 SDK（必须用 `/bff/js/vr-solar-pm-salary.js`，由后端 `emit-sdk-alias.php` 生成）
- ❌ 只验证 204 就收工（必须确认落盘字段非空）
- ❌ 修改后端 `config/sites/*`、`public/manifests/*`（契约源头，前端无权限）
- ❌ 在埋点里塞自由文本、原始金额、完整 URL、邮箱
- ❌ 手改 `dist\` 产物或跳过 `emit-csp-hashes`（CSP 会拦截内联脚本，表现为页面正常但功能全失效）
- ❌ 各页面 SDK 版本号不一致（`?v=` 必须同批发布、同版本；混用会导致部分页面跑旧 SDK）

## 五、AGENT-FLYWHEEL 必读顺序、铁律与门禁（2026-12-17 增补）

> 本节由执行计划 AGENT-FLYWHEEL 引入：`D:\phpstudy_pro\WWW\qianduan\docs\ops\AGENT-FLYWHEEL-EXEC-PLAN-2026-12-17.md`。
> 与上文冲突时：事件/契约条款以上文为准，流程条款以本节为准。

### 5.1 必读顺序（缺一步就停）

1. 本文件 → 2. `.trae/rules/*.md` → 3. `.trae/plans/ACTIVE.md` 及其列出的所有 active 计划 → 4. `.trae/memory/req-ledger.md` → 5. 对应 skill

换会话开场三步：读 `.trae/plans/ACTIVE.md` → 读 `.trae/handoff.md` → 跑
`node D:\phpstudy_pro\WWW\qianduan\shared\agent-kit\scripts\verify-agent-kit.mjs`。

### 5.2 铁律 C-1..C-8

| 编号 | 铁律 |
|---|---|
| C-1 | 用户提交原文一律不落库（不进埋点 / 日志 / localStorage / DB） |
| C-2 | 前端不手写事件字段名，只调 `VR.init / VR.run / VR.blocked / VR.setConsent` |
| C-3 | 未登记事件/字段不得上报；新增必须走后端 `EventSpec` 升版流程 |
| C-4 | 检查输出统一 JSON + 规定退出码，禁止自由格式 |
| C-5 | 九站共享规则/脚本只存一份，由 `sync-agent-kit.mjs` 分发，hash 必须一致 |
| C-6 | AI 只产出建议，不得自动修改线上行为 |
| C-7 | 每条建议必须附可复现查询与数值 |
| C-8 | 不写时间估算，只写阶段与验收 |

### 5.3 门禁与命令

```powershell
. D:\phpstudy_pro\WWW\qianduan\shared\agent-kit\env.ps1
node $Q\shared\agent-kit\scripts\verify-agent-kit.mjs
node $Q\shared\agent-kit\accept\accept-m0.mjs
& $PHP $B\scripts\checks\run.php --all --site=solar-pm-salary --report
```

push 前 `.githooks/pre-push` 自动跑 `gate.mjs`；绕过（`--no-verify`）必须写进 `.trae/memory/incidents.md`。

### 5.4 禁止

- ❌ 直接改 `.trae/rules/*`（由套件分发覆盖）：改 `qianduan\shared\agent-kit\rules\frontend\*` 后重跑 `sync-agent-kit.mjs --all`。
- ❌ 无 REQ-ID 就改线上行为（M0–M2 期间只允许加工具）。
- ❌ 把检查产物写进本站目录：产物只落 `vidrank-api\.verify\`。
