(function () {
  const CFG = window.SITE_CONFIG;
  const API = window.SolarPMAPI;

  const $ = (id) => document.getElementById(id);

  /*
   * 功能锁（F5.4）：`data-cap` 的判据在 account.js 的 applyCapabilities()，而它只在
   * renderAll() 里跑一次。结果区的按钮是运行时造的，首帧之后新建的元素永远扫不到 ——
   * 于是"锁机制齐备、按钮上却一把锁都没有"。造完按钮挂标记，并当场补一次 apply()。
   *
   * 判据只认 window.VR_CAP（它读的是 entitlement.capabilities）；原先这里用
   * SolarAccount.isPro() 在点击时才拦，等于第二个真相源，且按钮看起来始终可用。
   */
  function markExport(ids) {
    ids.forEach((id) => {
      const b = $(id);
      if (b) b.setAttribute("data-cap", "export");
    });
  }
  function applyCaps() {
    try {
      if (window.VR_CAP && typeof window.VR_CAP.apply === "function") window.VR_CAP.apply();
    } catch (_) { /* 锁不上不影响导出本身 */ }
  }

  function initCustomSelect(selectId, containerId, label) {
    const native = $(selectId);
    const container = $(containerId);
    if (!native || !container) return;

    container.innerHTML = "";
    const cselect = document.createElement("div");
    cselect.className = "cselect";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = containerId + "-trigger";
    trigger.className = "cselect-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");

    const valueSpan = document.createElement("span");
    const hasValue = native.selectedIndex >= 0 && native.value !== "";
    valueSpan.className = "cselect-value" + (hasValue ? "" : " placeholder");
    valueSpan.textContent = hasValue ? native.options[native.selectedIndex].textContent : "Select…";
    trigger.appendChild(valueSpan);

    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    arrow.setAttribute("class", "cselect-arrow");
    arrow.setAttribute("viewBox", "0 0 24 24");
    arrow.setAttribute("fill", "none");
    arrow.setAttribute("stroke", "currentColor");
    arrow.setAttribute("stroke-width", "2");
    arrow.setAttribute("stroke-linecap", "round");
    arrow.setAttribute("stroke-linejoin", "round");
    arrow.innerHTML = '<polyline points="6 9 12 15 18 9"></polyline>';
    trigger.appendChild(arrow);
    cselect.appendChild(trigger);

    const panel = document.createElement("ul");
    panel.className = "cselect-panel";
    panel.setAttribute("role", "listbox");
    panel.setAttribute("aria-label", label);
    panel.hidden = true;

    const closePanel = (cs) => {
      cs.classList.remove("open");
      const csTrigger = cs.querySelector(".cselect-trigger");
      if (csTrigger) csTrigger.setAttribute("aria-expanded", "false");
      const csPanel = cs.querySelector(".cselect-panel");
      if (csPanel) csPanel.hidden = true;
    };
    const openPanel = () => {
      document.querySelectorAll(".cselect.open").forEach(closePanel);
      cselect.classList.add("open");
      trigger.setAttribute("aria-expanded", "true");
      panel.hidden = false;
    };

    native.querySelectorAll("option").forEach((opt, i) => {
      if (!opt.value && i > 0) return;
      const li = document.createElement("li");
      li.className = "cselect-option";
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(opt.value === native.value));
      li.tabIndex = -1;
      li.dataset.value = opt.value;
      li.textContent = opt.textContent;
      if (opt.value === native.value) li.classList.add("selected");

      const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      check.setAttribute("class", "cselect-check");
      check.setAttribute("viewBox", "0 0 24 24");
      check.setAttribute("fill", "none");
      check.setAttribute("stroke", "currentColor");
      check.setAttribute("stroke-width", "2.5");
      check.setAttribute("stroke-linecap", "round");
      check.setAttribute("stroke-linejoin", "round");
      check.innerHTML = '<polyline points="20 6 9 17 4 12"></polyline>';
      li.appendChild(check);

      li.addEventListener("click", (ev) => {
        ev.stopPropagation();
        native.value = opt.value;
        native.dispatchEvent(new Event("change", { bubbles: true }));
        closePanel(cselect);
        trigger.focus();
      });
      li.addEventListener("mouseenter", () => {
        panel.querySelectorAll(".cselect-option.active").forEach(x => x.classList.remove("active"));
        li.classList.add("active");
      });
      panel.appendChild(li);
    });

    cselect.appendChild(panel);
    container.appendChild(cselect);

    trigger.addEventListener("click", (ev) => {
      ev.stopPropagation();
      cselect.classList.contains("open") ? closePanel(cselect) : openPanel();
    });
    trigger.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " " || ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        openPanel();
        const lis = panel.querySelectorAll(".cselect-option");
        const selected = panel.querySelector(".cselect-option.selected");
        const index = selected ? Array.prototype.indexOf.call(lis, selected) : 0;
        setTimeout(() => focusOption(lis, Math.max(0, index)), 0);
      }
    });
    panel.addEventListener("keydown", (ev) => {
      const lis = panel.querySelectorAll(".cselect-option");
      if (ev.key === "ArrowDown") { ev.preventDefault(); moveActive(lis, 1); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); moveActive(lis, -1); }
      else if (ev.key === "Home") { ev.preventDefault(); focusOption(lis, 0); }
      else if (ev.key === "End") { ev.preventDefault(); focusOption(lis, lis.length - 1); }
      else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        const active = panel.querySelector(".cselect-option.active");
        if (active) active.click();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closePanel(cselect);
        trigger.focus();
      }
    });

    document.addEventListener("click", (ev) => {
      if (!cselect.contains(ev.target)) closePanel(cselect);
    });

    native.addEventListener("change", () => {
      const val = native.value;
      valueSpan.textContent = native.options[native.selectedIndex]?.textContent || "Select…";
      valueSpan.classList.toggle("placeholder", !val);
      panel.querySelectorAll(".cselect-option").forEach(li => {
        const selected = li.dataset.value === val;
        li.classList.toggle("selected", selected);
        li.setAttribute("aria-selected", String(selected));
      });
    });
  }

  function moveActive(lis, dir) {
    const cur = document.activeElement;
    let i = 0;
    lis.forEach((li, idx) => { if (li === cur) i = idx; });
    const n = (i + dir + lis.length) % lis.length;
    focusOption(lis, n);
  }
  function focusOption(lis, i) {
    if (!lis.length) return;
    lis.forEach(x => x.classList.remove("active"));
    lis[i].classList.add("active");
    lis[i].focus();
  }

  function fillFormOptions() {
    const OPT_LABELS = {
      state: {
        "US": "All U.S. (national benchmark)",
        "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas",
        "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware",
        "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho",
        "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
        "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
        "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
        "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada",
        "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York",
        "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
        "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina",
        "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah",
        "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia",
        "WI": "Wisconsin", "WY": "Wyoming", "DC": "Washington D.C."
      },
      metro: {
        "austin": "Austin, TX", "california-bay": "San Francisco Bay, CA", "los-angeles": "Los Angeles, CA",
        "san-diego": "San Diego, CA", "seattle": "Seattle, WA", "denver": "Denver, CO",
        "phoenix": "Phoenix, AZ", "houston": "Houston, TX", "dallas": "Dallas, TX",
        "chicago": "Chicago, IL", "new-york": "New York, NY", "boston": "Boston, MA",
        "miami": "Miami, FL", "atlanta": "Atlanta, GA", "raleigh": "Raleigh, NC",
      },
      experience_bucket: { "0-2": "0–2 years", "3-5": "3–5 years", "6plus": "6+ years" },
      certification: { "none": "No certification", "pmp": "PMP", "osha30": "OSHA 30", "electrical": "Electrical License", "nabcep": "NABCEP PVIP" },
      segment: { "all": "All segments", "utility": "Utility-scale", "commercial": "Commercial", "residential": "Residential", "storage": "Energy Storage", "wind": "Wind" }
    };

    const fill = (selectId, enumArr, labels, defaultVal) => {
      const sel = $(selectId);
      if (!sel) return;
      sel.innerHTML = "";
      enumArr.forEach(v => {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = labels[v] || v;
        if (v === defaultVal) opt.selected = true;
        sel.appendChild(opt);
      });
    };

    const stateArr = Object.keys(OPT_LABELS.state);
    fill("field-state", stateArr, OPT_LABELS.state, "US");
    fill("field-metro", ["", ...Object.keys(OPT_LABELS.metro)], { "": "—", ...OPT_LABELS.metro }, "");
    fill("field-experience", CFG.ENUMS.experience_bucket, OPT_LABELS.experience_bucket, "3-5");
    fill("field-certification", CFG.ENUMS.certification, OPT_LABELS.certification, "none");
    fill("field-segment", CFG.ENUMS.segment, OPT_LABELS.segment, "all");

    initCustomSelect("field-state", "cselect-state", "State");
    initCustomSelect("field-metro", "cselect-metro", "Metro (optional)");
    initCustomSelect("field-experience", "cselect-experience", "Experience");
    initCustomSelect("field-certification", "cselect-certification", "Primary Certification");
    initCustomSelect("field-segment", "cselect-segment", "Segment");
  }

  // F2-7: 预填只认白名单参数；未知参数静默忽略；绝不触发查询。
  function initPrefill() {
    const note = document.getElementById("solar-prefill-note");
    if (!note) return;

    const params = new URLSearchParams(window.location.search);
    /* V2：静态预填页（pathname）优先于 ?query */
    try {
      const dataEl = document.getElementById("vr-prefill-data");
      if (dataEl) {
        const pathPrefill = JSON.parse(dataEl.textContent || "{}");
        Object.keys(pathPrefill).forEach((key) => {
          if (pathPrefill[key] != null && pathPrefill[key] !== "") params.set(key, String(pathPrefill[key]));
        });
      }
    } catch (e) {}
    const applied = [];
    const context = [];

    const setSelect = (selectId, value) => {
      const sel = $(selectId);
      if (!sel) return false;
      const has = Array.prototype.some.call(sel.options, (opt) => opt.value === value);
      if (!has) return false;
      sel.value = value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    };

    // F2-7 白名单：city / yoe_band / role。长尾页 CTA 传的是蓝图的城市/年限/岗位标签，
    // 必须映射到本工具真实枚举（州/都市圈、experience_bucket、segment），否则 12 个
    // 长尾页的「Open calculator」点了等于没点，还会在提交时因默认 state=US 拿到 400。
    const CITY = {
      california: { state: "CA" },
      austin: { state: "TX", metro: "austin" },
    };
    const ROLE = {
      "project-manager": "all",
      "construction-manager": "commercial",
      "sales": "residential",
      "energy-analyst": "all",
    };
    const cityKey = params.get("city");
    if (cityKey && CITY[cityKey]) {
      const target = CITY[cityKey];
      if (setSelect("field-state", target.state)) applied.push("state set to " + target.state);
      else context.push('city "' + cityKey + '" (state option missing)');
      if (target.metro && setSelect("field-metro", target.metro)) applied.push("metro set to " + cityKey);
    } else if (cityKey) {
      context.push('city "' + cityKey + '" (not in whitelist)');
    }

    const yoe = params.get("yoe_band");
    if (yoe === "2-5") {
      if (setSelect("field-experience", "2-5")) applied.push("experience set to 2-5");
      else if (setSelect("field-experience", "3-5")) applied.push("experience set to 3-5 (nearest band to 2-5)");
      else context.push('years of experience "2-5" (no matching option)');
    } else if (yoe && CFG.ENUMS.experience_bucket.indexOf(yoe) >= 0) {
      if (setSelect("field-experience", yoe)) applied.push("experience set to " + yoe);
    }

    const role = params.get("role");
    if (role && ROLE[role]) {
      if (setSelect("field-segment", ROLE[role])) applied.push("segment set to " + ROLE[role] + ' (role "' + role + '")');
      else context.push('role "' + role + '" (no matching segment option)');
    } else if (role) {
      context.push('role "' + role + '" (not in whitelist)');
    }

    if (!applied.length && !context.length) return;

    const parts = applied.slice();
    if (context.length) parts.push(context.join(", ") + " — shown here only, not applied");
    note.textContent = "Prefilled from the link you opened: " + parts.join("; ") +
      '. You can change these selections, then click "Check Salary" to run the lookup — nothing runs automatically.';
    note.hidden = false;
  }

  function initCertChips() {
    document.querySelectorAll(".cert-chip").forEach(chip => {
      chip.setAttribute("aria-pressed", String(chip.classList.contains("active")));
      chip.addEventListener("click", () => {
        const active = chip.classList.toggle("active");
        chip.setAttribute("aria-pressed", String(active));
      });
    });
  }

  // 后端 STATES 白名单是 50 州 + DC（contract: 无 'US'）；引擎里 NC 系数 1.00 就是全国基线，
  // mock 权威样例也用 NC 表示 national。首屏默认项是 "All U.S. (national benchmark)"，
  // 若原样送 'US' 会被 SolarPmCheckController::enumParam 判 400，用户看到"完全不出结果"。
  // 只在发往 /check 的 payload 边界映射，UI/埋点仍保留 'US' 语义。
  const NATIONAL_STATE_CODE = "NC";

  function apiStateCode(f) {
    return f && f.state === "US" ? NATIONAL_STATE_CODE : (f ? f.state : null);
  }

  function collectForm() {
    const state  = $("field-state").value;
    const metro  = $("field-metro").value || null;
    const experience_bucket = $("field-experience").value;
    const certification = $("field-certification").value;
    const seg    = $("field-segment").value;
    const chips  = [...document.querySelectorAll(".cert-chip.active")].map(c => c.dataset.cert);
    if (certification !== "none" && !chips.includes(certification)) chips.unshift(certification);
    const cert_stack = chips.length ? chips.join(",") : null;

    return { state, metro, experience_bucket, certification, cert_stack, segment: seg };
  }

  function factPairAll(f) {
    return {
      state: f.state,
      metro: f.metro || "",
      experience_bucket: f.experience_bucket,
      certification: f.certification,
      cert_stack: f.cert_stack || "",
      segment: f.segment
    };
  }

  function factPairConfirm(f) {
    return {
      state: f.state,
      experience_bucket: f.experience_bucket,
      certification: f.certification,
      cert_stack: f.cert_stack || "",
      segment: f.segment
    };
  }

  function reportTrainingEvent(name, payload) {
    const debug = window.VR.debug();
    if (debug.isolated || debug.consentMode !== "granted") return;

    const userAgent = String(window.navigator.userAgent || "").toLowerCase();
    let deviceType = "unknown";
    if (userAgent) {
      deviceType = /ipad|tablet/.test(userAgent) || (/android/.test(userAgent) && !/mobile/.test(userAgent))
        ? "tablet"
        : (/mobile|iphone|ipod|android|phone/.test(userAgent) ? "mobile" : "desktop");
    }
    let referrerHost = "direct";
    if (document.referrer) {
      try {
        referrerHost = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, "") || "direct";
      } catch (e) {}
    }

    const event = Object.assign({
      event: name,
      event_id: API.genEventId(),
      ts: Date.now()
    }, payload || {});
    fetch(debug.endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        site_id: debug.siteId,
        consent: true,
        sess_ref: debug.sessRef,
        page_path: debug.path || location.pathname,
        device_type: deviceType,
        referrer_host: referrerHost,
        schema_v: 1,
        sdk_v: debug.version,
        events: [event]
      }),
      keepalive: true
    }).catch(function () {});
  }

  /** 复制与导出共用同一份事实，避免"屏幕上看到的"和"复制出去的"不一致。 */
  function resultLines(item, f) {
    const money = (v) => (v != null && Number.isFinite(Number(v)) ? "$" + Number(v).toLocaleString() : "—");
    const lines = [
      "Solar PM Salary Benchmark — estimate",
      "State: " + ((f && f.state) || "—") + " | Experience: " + ((f && f.experience_bucket) || "—"),
      "P25 " + money(item.p25) + " | Median " + money(item.median) + " | P75 " + money(item.p75)
    ];
    const premiums = Array.isArray(item.premiums) ? item.premiums : [];
    if (premiums.length) {
      lines.push("Certification impact:");
      premiums.forEach((p) => lines.push("  " + labelizeCert(p.cert) + ": " + p.amount));
    }
    lines.push("Source: BLS OEWS 2026.11 — estimates only.");
    return lines;
  }

  function copyResult(item, f) {
    const text = resultLines(item, f).join("\n");
    const done = () => toast("Copied to clipboard.", "success");
    const fail = () => toast("Copy blocked by your browser. Select the numbers above instead.", "error");
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(done).catch(fail);
      return;
    }
    // 非安全上下文（http）没有 clipboard API，退回 execCommand。
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand ? document.execCommand("copy") : false;
      document.body.removeChild(ta);
      if (ok) { done(); } else { fail(); }
    } catch (e) { fail(); }
  }

  function csvCell(v) {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportResultCsv(item, f) {
    const premiums = Array.isArray(item.premiums) ? item.premiums : [];
    const rows = [
      ["metric", "value"],
      ["state", (f && f.state) || ""],
      ["experience_bucket", (f && f.experience_bucket) || ""],
      ["p25", item.p25 != null ? item.p25 : ""],
      ["median", item.median != null ? item.median : ""],
      ["p75", item.p75 != null ? item.p75 : ""]
    ];
    premiums.forEach((p) => rows.push(["cert:" + p.cert, p.amount]));
    const csv = rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
    try {
      const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "solar-pm-salary-" + ((f && f.state) || "us").toLowerCase() + ".csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      if (window.VR && typeof window.VR.exported === 'function') { window.VR.exported("solar-pm-salary"); }
      toast("CSV downloaded.", "success");
    } catch (e) {
      toast("Export failed in this browser.", "error");
    }
  }

  function hasAttribution(item) {
    return !!(item && item.rule_id && item.rule_version !== null && item.rule_version !== undefined && item.rule_version !== "");
  }

  function correctionConfirmed(item, f) {
    reportTrainingEvent("correction_confirmed", Object.assign(
      {
        rule_id: item.rule_id,
        rule_version: item.rule_version,
        confidence: item.confidence,
        matched_terms: item.matched_terms,
        sample_source: item.sample_source,
        has_correction: false
      },
      factPairConfirm(f)
    ));
  }
  function correctionSubmitted(item, f, attemptCount, salaryBucket, reason) {
    reportTrainingEvent("correction_submitted", Object.assign(
      {
        rule_id: item.rule_id,
        rule_version: item.rule_version,
        confidence: item.confidence,
        matched_terms: item.matched_terms,
        diff_detail: item.diff_detail || "",
        sample_source: item.sample_source,
        attempt_count: attemptCount,
        salary_bucket: salaryBucket,
        expected_net_bucket: salaryBucket,
        system_amount_bucket: API.bucketizeSalary(item.median),
        correction_reason: reason,
        has_correction: true
      },
      factPairAll(f)
    ));
  }
  function falseNegativeFlagged(item, f, reason) {
    reportTrainingEvent("false_negative_flagged", Object.assign(
      {
        rule_id: null,
        rule_version: null,
        confidence: item.confidence ?? 0.5,
        matched_terms: item.matched_terms || [],
        diff_detail: item.diff_detail || "",
        sample_source: item.sample_source || "user",
        correction_reason: reason
      },
      factPairAll(f)
    ));
  }
  const consentBanner = document.getElementById("consent-banner");
  const consentBtnAccept = document.getElementById("consent-accept");
  const consentBtnReject = document.getElementById("consent-reject");

  function initConsent() {
    if (consentBanner) {
      consentBanner.style.display = window.VR.debug().consentMode === "unset" ? "" : "none";
    }
    if (consentBtnAccept) consentBtnAccept.addEventListener("click", () => {
      window.VR.setConsent(true);
      if (consentBanner) consentBanner.style.display = "none";
    });
    if (consentBtnReject) consentBtnReject.addEventListener("click", () => {
      window.VR.setConsent(false);
      if (consentBanner) consentBanner.style.display = "none";
    });

    // P1-7：页脚 Cookie 设置 = 撤回入口。撤回后横幅重新出现，人能立刻改主意；
    // 会话标识与缓冲由 SDK 的 setConsent(false) 一并清掉（P1-6）。
    const settings = document.getElementById("solar-consent-settings");
    if (settings) {
      settings.addEventListener("click", (e) => {
        if (e && e.preventDefault) e.preventDefault();
        window.VR.setConsent(false);
        if (consentBanner) consentBanner.style.display = "";
        toast("Cookie consent withdrawn. This site no longer collects usage data.");
      });
    }
  }

  const state = {
    view: "idle",
    currentItem: null,
    currentForm: null,
    requestId: 0,
    abortCtrl: null,
    activeRun: null,
    isMock: false,
    attemptCount: 0,
    rateLimitReset: null,
    rateLimitTimer: null,
    degradedCount: 0,
    currentSummary: null,
    currentRawData: null
  };

  // F3-4: 向专属组件暴露只读通道 + 历史读写。store 已由 store.js 挂 window.SolarStore，
  // 这里不再重复暴露 store。getResult 只传聚合摘要（不含 premiums 明细原文）；
  // cities / companies 原样透传（后端未来补字段即自动点亮，当前为空数组）。
  const resultSubscribers = new Set();
  const SOLAR_HISTORY_KEY = "solar-pm-salary_history";
  const SOLAR_HISTORY_MAX = 5;
  const SOLAR_HISTORY_SCHEMA = 1;

  function formToQuery(f) {
    if (!f) return null;
    return {
      state: f.state ? String(f.state) : null,
      metro: f.metro ? String(f.metro) : null,
      experience_bucket: f.experience_bucket ? String(f.experience_bucket) : null,
      certification: f.certification ? String(f.certification) : null,
      cert_stack: Array.isArray(f.cert_stack) ? f.cert_stack.map(String) : [],
      segment: f.segment ? String(f.segment) : null
    };
  }
  function solarResultSnapshot() {
    const item = state.currentItem;
    const f = state.currentForm;
    const data = state.currentRawData || {};
    const summary = state.currentSummary || data.summary || {};
    const query = formToQuery(f);
    if (!item) return { hasResult: false, query: query, cities: [], companies: [] };
    return {
      hasResult: true,
      item: {
        dimension: item.dimension ? String(item.dimension) : "",
        p25: typeof item.p25 === "number" ? item.p25 : null,
        median: typeof item.median === "number" ? item.median : null,
        p75: typeof item.p75 === "number" ? item.p75 : null,
        national_median: typeof item.national_median === "number" ? item.national_median : null,
        confidence: typeof item.confidence === "number" ? item.confidence : null
      },
      summary: {
        state_median: typeof summary.state_median === "number" ? summary.state_median : null,
        national_median: typeof summary.national_median === "number" ? summary.national_median : null,
        note: summary.note ? String(summary.note) : ""
      },
      cities: Array.isArray(data.cities) ? data.cities : [],
      companies: Array.isArray(data.companies) ? data.companies : [],
      query: query,
      isMock: state.isMock === true
    };
  }
  function notifyResultSubscribers() {
    const snap = solarResultSnapshot();
    resultSubscribers.forEach((cb) => { try { cb(snap); } catch (_) { /* 订阅者异常不影响主流程 */ } });
  }

  function loadSolarHistory() {
    const S = window.SolarStore;
    if (!S) return { schema_version: SOLAR_HISTORY_SCHEMA, entries: [] };
    try {
      const raw = S.get(SOLAR_HISTORY_KEY, null);
      if (raw && typeof raw === "object" && raw.schema_version === SOLAR_HISTORY_SCHEMA && Array.isArray(raw.entries)) {
        return raw;
      }
    } catch (_) { /* 降级空 */ }
    return { schema_version: SOLAR_HISTORY_SCHEMA, entries: [] };
  }
  function sameQuery(a, b) {
    if (!a || !b) return false;
    return a.state === b.state && a.metro === b.metro && a.experience_bucket === b.experience_bucket &&
      a.certification === b.certification && a.segment === b.segment &&
      JSON.stringify(a.cert_stack || []) === JSON.stringify(b.cert_stack || []);
  }
  function appendSolarHistory(f, item) {
    const S = window.SolarStore;
    if (!S || !f || !item) return;
    const query = formToQuery(f);
    const result = {
      p25: typeof item.p25 === "number" ? item.p25 : null,
      median: typeof item.median === "number" ? item.median : null,
      p75: typeof item.p75 === "number" ? item.p75 : null,
      national_median: typeof item.national_median === "number" ? item.national_median : null
    };
    const store = loadSolarHistory();
    const prev = store.entries[0];
    // 与最新一条 query + median 完全相同则跳过，避免重复查询刷屏。
    if (prev && sameQuery(prev.query, query) && prev.result && prev.result.median === result.median) return;
    store.entries.unshift({ timestamp: Date.now(), query: query, result: result, isMock: state.isMock === true });
    store.entries = store.entries.slice(0, SOLAR_HISTORY_MAX);
    try { S.set(SOLAR_HISTORY_KEY, store); } catch (_) { /* 存储失败不影响主流程 */ }
  }

  try {
    window.__solar = Object.freeze({
      getResult: () => solarResultSnapshot(),
      getCurrentItem: () => state.currentItem,
      onResult: (cb) => {
        if (typeof cb === "function") resultSubscribers.add(cb);
        return () => resultSubscribers.delete(cb);
      },
      getHistory: () => loadSolarHistory()
    });
  } catch (_) { /* 非 window 上下文（SSR / 测试）静默降级 */ }

  function setView(next) { state.view = next; }

  function validate(f) {
    if (!f.state) return "Select a state";
    if (!CFG.ENUMS.experience_bucket.includes(f.experience_bucket)) return "Select a valid experience band";
    if (!CFG.ENUMS.certification.includes(f.certification)) return "Select a valid certification";
    if (!CFG.ENUMS.segment.includes(f.segment)) return "Select a valid segment";
    return null;
  }

  function runErrorCode(resp) {
    const code = String(resp.code || "");
    if (resp.http === 401 || code === "UNAUTHORIZED") return "auth";
    if (resp.http === 429 || resp.http === 403 || code === "RATE_LIMITED" || code === "QUOTA_BLOCKED" || code === "ABUSE_CAPPED") return "quota";
    if (code === "NETWORK_TIMEOUT") return "timeout";
    if (resp.http === 400 || resp.http === 413 || code === "INVALID_PARAM" || code === "PAYLOAD_TOO_LARGE") return "input_invalid";
    return "upstream_5xx";
  }

  function quotaSnapshot(resp, errorCode) {
    const account = window.SolarAccount && window.SolarAccount.state;
    const q = (resp && (resp.quota_info || (resp.data && resp.data.quota_info)))
      || (account && account.ent && account.ent.meter)
      || (account && account.quota)
      || null;
    let quotaLeft = null;
    if (q && q.limit === null) quotaLeft = -1;
    else if (q && typeof q.remaining === "number") quotaLeft = q.remaining;
    let planGate = q ? "none" : null;
    if (errorCode === "quota" || (q && (q.is_blocked === true || q.remaining === 0))) planGate = "anon_limit";
    else if (errorCode === "auth") planGate = "account_free";
    return { quotaLeft: quotaLeft, planGate: planGate };
  }

  function finishRun(run, errorCode, resp) {
    if (state.activeRun !== run) return;
    state.activeRun = null;
    if (errorCode) run.fail(errorCode, quotaSnapshot(resp, errorCode));
    else run.ok();
  }

  function onSubmit(e) {
    e.preventDefault();
    // 禁用按钮挡不住 requestSubmit / 连按 Enter；同一份输入在途时不得再扣一次额度。
    if (state.activeRun) {
      toast("A salary check is already in progress.", "info");
      return;
    }
    if (state.rateLimitReset && state.rateLimitReset > Date.now()) {
      window.VR.blocked("anon_limit", quotaSnapshot(null, "quota").quotaLeft);
      toast("Rate limited. Retry in " + countdownText(state.rateLimitReset) + ".", "error");
      return;
    }

    state.requestId++;
    const myId = state.requestId;
    if (state.abortCtrl) state.abortCtrl.abort();
    state.abortCtrl = null;
    if (state.activeRun) finishRun(state.activeRun, "timeout");

    const quotaContext = quotaSnapshot(null, null);
    const run = window.VR.run("solar-pm-salary", "text_short", quotaContext);
    state.activeRun = run;
    // 信号 3：点击「Estimate」= 提交意图（SDK 3.1.0 起 input 与 submit 分开上报）
    run.submit(quotaContext);

    setView("validating");
    const f = collectForm();
    const err = validate(f);
    if (err) {
      finishRun(run, "input_invalid");
      setLoading(false);
      setView("param_error");
      toast(err, "error");
      return;
    }

    state.abortCtrl = new AbortController();

    state.currentForm = f;
    state.currentItem = null;
    state.isMock = false;
    state.attemptCount = 0;
    showFallback(false);
    hideRateLimit();
    hideResults();
    setView("loading");
    setLoading(true);
    setUIState("running", { render: false });

    API.postCheck({
      state: apiStateCode(f),
      metro: f.metro || undefined,
      experience: f.experience_bucket,
      certification: f.certification,
      cert_stack: f.cert_stack || undefined,
      segment: f.segment,
      dimensions: "salary,premium,comparison",
      detail_level: "full"
    }, { signal: state.abortCtrl.signal }).then(function (resp) {
      if (myId !== state.requestId) return;
      if (resp.code === "ABORTED") {
        finishRun(run, "timeout");
        return;
      }
      if (!resp.ok) {
        finishRun(run, runErrorCode(resp), resp);
        handleError(resp);
        return;
      }

      state.isMock = resp.isMock === true;
      showFallback(state.isMock);
      renderResults(resp, f);

      const data = resp.data || {};
      // 额度以服务端返回为准（含剩余次数与重置时刻）：本地加减会在多标签/多设备下错账
      if (window.SolarAccount && data.quota_info) {
        window.SolarAccount.onQuota(data.quota_info);
      }
      finishRun(run, state.isMock ? "upstream_5xx" : null);
    }).catch(function () {
      if (myId !== state.requestId) return;
      finishRun(run, "unknown");
      handleError({ ok: false, code: "RENDER_ERROR", http: 0 });
    }).finally(function () {
      if (myId !== state.requestId) return;
      setLoading(false);
    });
  }

  // F3-0: 一次查询 + 收藏基准即当前方案（不存任何个人信息）。
  function persistPlan(f, item) {
    const S = window.SolarStore;
    if (!S) return;
    const prev = S.getPlanCurrent();
    const favorites = prev && Array.isArray(prev.favorites) ? prev.favorites : [];
    S.savePlanCurrent({
      source: "salary_query",
      query: {
        state: f.state,
        metro: f.metro || null,
        experience_bucket: f.experience_bucket,
        certification: f.certification,
        cert_stack: f.cert_stack || null,
        segment: f.segment
      },
      result: {
        p25: item.p25,
        median: item.median,
        p75: item.p75,
        national_median: item.national_median
      },
      favorites: favorites
    });
    S.trackPlanEvent("plan_save", {
      site_id: "solar-pm-salary",
      segment: f.segment,
      experience_bucket: f.experience_bucket
    });
  }

  // ── 链体验状态机（shared/agent-kit/chain-ui）──────────────────────────────
  // 单一状态源：所有可见异常/空/额度/阻塞态都由它渲染；缺失时全部退回原实现。
  var chainUI = null;

  function initChainUI() {
    if (!window.VRChainUI || typeof window.VRChainUI.create !== "function") return;
    chainUI = window.VRChainUI.create({
      host: "#vr-state-host",
      onAction: function (action) {
        if (action === "retry") {
          var form = document.getElementById("salary-form");
          if (form) form.requestSubmit();
          return;
        }
        if (action === "upgrade") {
          openPaywall();
          return;
        }
        if (action === "signin") {
          window.location.href = "/account";
          return;
        }
        if (action === "change") {
          var trigger = document.getElementById("cselect-state-trigger");
          if (trigger) trigger.focus();
          return;
        }
        if (action === "national") {
          var trigger2 = document.getElementById("cselect-state-trigger");
          if (trigger2) trigger2.focus();
          toast("Pick the national benchmark in State.", "info");
        }
      }
    });
  }

  // 付费墙只走 entitlement.next_action：能挂就挂，挂不上才跳定价页。
  function openPaywall() {
    var box = document.getElementById("paywall");
    if (window.SolarAccount && typeof window.SolarAccount.showPaywall === "function" && box) {
      showPaywallMount();
      window.SolarAccount.showPaywall(box);
      if (box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    window.location.href = "/pricing";
  }

  function setUIState(next, payload) {
    if (!chainUI) return;
    chainUI.set(next, payload);
  }

  function errorStateActions(stateName, canRetry) {
    if (stateName === "quota") return [{ label: "Upgrade to Pro", action: "upgrade", primary: true }];
    if (stateName === "blocked") return [{ label: "Sign in", action: "signin", primary: true }];
    if (canRetry) return [{ label: "Try again", action: "retry" }];
    return [];
  }

  function renderResults(resp, f) {
    const data = resp.data || {};
    state.currentRawData = data;
    state.currentSummary = data.summary || null;
    const items = Array.isArray(data.items) ? data.items : [];
    const resultsEl = document.getElementById("results");
    resultsEl.innerHTML = "";

    if (!items.length) {
      state.currentItem = null;
      setView("empty");
      showEmptyState();
      notifyResultSubscribers();
      return;
    }

    state.currentItem = items[0];
    const item = items[0];
    persistPlan(f, item);
    appendSolarHistory(f, item);
    notifyResultSubscribers();
    setView("success");
    setUIState("result", { render: false });

    const rangeCard = document.createElement("section");
    rangeCard.className = "range-card";
    rangeCard.innerHTML =
      '<h3>Salary Range</h3>' +
      '<div class="range-percentiles">' +
        percentileBlock("P25", item.p25) +
        percentileBlock("Median", item.median) +
        percentileBlock("P75", item.p75) +
      '</div>' +
      renderRangeBar(item.p25, item.median, item.p75) +
      '<p class="data-source-note">Data source: BLS OEWS × experience coefficient × certification premium matrix. Version 2026.11. Estimates only.</p>';
    resultsEl.appendChild(rangeCard);

    const table = document.createElement("section");
    table.className = "cert-premium-table";
    table.innerHTML =
      '<h3 style="margin-top:40px">Certification Premiums</h3>' +
      renderPremiumTable(Array.isArray(item.premiums) ? item.premiums : []);
    resultsEl.appendChild(table);

    const compBar = document.createElement("section");
    compBar.className = "comparison-bar";
    compBar.innerHTML =
      '<h3>How Does This Compare?</h3>' +
      renderComparisonBars(item.median, data.summary && data.summary.national_median, f.state);
    resultsEl.appendChild(compBar);

    const actions = document.createElement("div");
    actions.className = "result-actions";
    const disabled = state.isMock ? ' disabled aria-disabled="true" title="Unavailable for local mock data"' : "";
    // 结果页只允许一个主行动：升级。反馈与导出降级为文字工具，不抢主路径。
    actions.innerHTML =
      '<div class="result-next">' +
        '<div class="result-next-copy">' +
          '<p class="result-next-title">Need another state?</p>' +
          '<p class="result-next-note">Pro adds every state, metro-level bands and CSV export.</p>' +
        '</div>' +
        '<button type="button" class="btn btn-primary" id="btn-upgrade">Upgrade to Pro</button>' +
      '</div>' +
      '<div class="result-tools">' +
        '<button type="button" class="tool-link" id="btn-copy-result">Copy result</button>' +
        '<button type="button" class="tool-link" id="btn-export-csv">Export CSV</button>' +
        '<button type="button" class="tool-link" id="btn-confirm"' + disabled + '>Looks right</button>' +
        '<button type="button" class="tool-link" id="btn-correct"' + disabled + '>Correct salary</button>' +
        '<button type="button" class="tool-link" id="btn-missing"' + disabled + '>Something missing</button>' +
      '</div>';
    resultsEl.appendChild(actions);
    markExport(["btn-copy-result", "btn-export-csv"]);
    applyCaps();

    const upgradeBtn = document.getElementById("btn-upgrade");
    if (upgradeBtn) upgradeBtn.addEventListener("click", () => openPaywall());

    // 复制/导出不依赖后端归因，mock 模式下也照常可用（方便本地验收）。
    const copyBtn = document.getElementById("btn-copy-result");
    if (copyBtn) copyBtn.addEventListener("click", () => copyResult(item, f));
    const exportBtn = document.getElementById("btn-export-csv");
    if (exportBtn) exportBtn.addEventListener("click", () => {
      // 定价页把 CSV 列为 Pro 权益（"Pro ... enables CSV export"）：承诺了就得真拦。
      // 不拦的后果不是"少赚"，是"卖一个本来免费的功能"——退款争议时这一条站不住。
      //
      // 拦法有两层，判据只有一个：按钮由 data-cap 直接置灰（点不到），
      // 这里再判一次只为覆盖"account.js 还没跑起来"的窗口；两处都问 VR_CAP，
      // 也就是 entitlement.capabilities 那一个真相源（不再用 isPro() 另算一遍）。
      if (window.VR_CAP && typeof window.VR_CAP.can === "function" && !window.VR_CAP.can("export")) {
        toast("CSV export is a Pro feature. Upgrade from the pricing page.", "error");
        return;
      }
      exportResultCsv(item, f);
    });

    document.getElementById("btn-confirm").addEventListener("click", (event) => {
      if (state.isMock) return;
      const it = state.currentItem;
      if (!hasAttribution(it)) {
        state.degradedCount++;
        toast("Feedback unavailable: result attribution is missing.", "error");
        return;
      }
      correctionConfirmed(it, state.currentForm);
      event.currentTarget.disabled = true;
      toast("Got it. Thanks!", "success");
    });
    document.getElementById("btn-correct").addEventListener("click", () => openCorrectionPanel("correct"));
    document.getElementById("btn-missing").addEventListener("click", () => openCorrectionPanel("missing"));

    showResults();
  }

  function percentileBlock(label, val) {
    return '<div class="percentile-block">' +
      '<div class="percentile-label">' + label + '</div>' +
      '<div class="percentile-value">$' + API.escapeHtml(val != null ? Number(val).toLocaleString() : "—") + '</div>' +
      '<div class="percentile-unit">per year</div>' +
    '</div>';
  }

  function renderRangeBar(p25, med, p75) {
    if (!p25 || !p75) return "";
    const min = p25 - (p75 - p25) * 0.2;
    const max = p75 + (p75 - p25) * 0.2;
    const pos = (v) => Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
    return '<div class="range-bar">' +
      '<div class="range-bar-fill" style="left:' + pos(p25) + '%;width:' + (pos(p75) - pos(p25)) + '%"></div>' +
      '<div class="range-bar-marker" style="left:' + pos(med) + '%"></div>' +
    '</div>';
  }

  function renderPremiumTable(premiums) {
    const rows = premiums.map(p => {
      const badge = p.type === "status"
        ? '<span class="status-badge ' + (p.amount === "Required" ? "status-required" : "status-preferred") + '">' + API.escapeHtml(p.amount) + '</span>'
        : '<strong style="color:var(--color-blue-700)">' + API.escapeHtml(p.amount) + '</strong>';
      return '<tr>' +
        '<td><button type="button" class="premium-toggle" data-cert="' + API.escapeHtml(p.cert) + '">' +
          API.escapeHtml(labelizeCert(p.cert)) + '</button></td>' +
        '<td>' + badge + '</td>' +
      '</tr>';
    }).join("");
    return '<table class="cert-premium-table">' +
      '<thead><tr><th>Certification</th><th>Impact</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table>';
  }

  function labelizeCert(cert) {
    const map = { pmp: "PMP", osha30: "OSHA 30", electrical: "Electrical License", nabcep: "NABCEP PVIP" };
    return map[cert] || cert;
  }

  function renderComparisonBars(median, nationalMedian, location) {
    const localValue = Number(median);
    const nationalValue = Number(nationalMedian);
    if (!Number.isFinite(localValue) || !Number.isFinite(nationalValue) || localValue <= 0 || nationalValue <= 0) return "";
    const max = Math.max(localValue, nationalValue);
    const locPct = Math.round(localValue / max * 100);
    const natPct = Math.round(nationalValue / max * 100);
    return '<div class="comparison-row">' +
        '<div class="comparison-label">' + API.escapeHtml((location || "US").toUpperCase()) + ' Median</div>' +
        '<div class="comparison-track"><div class="comparison-fill" style="width:' + locPct + '%"></div></div>' +
        '<div class="comparison-value">$' + localValue.toLocaleString() + '</div>' +
      '</div>' +
      '<div class="comparison-row">' +
        '<div class="comparison-label">National Median</div>' +
        '<div class="comparison-track"><div class="comparison-fill" style="width:' + natPct + '%"></div></div>' +
        '<div class="comparison-value">$' + nationalValue.toLocaleString() + '</div>' +
      '</div>';
  }

  function openCorrectionPanel(mode) {
    const it = state.currentItem;
    if (state.isMock) return;
    if (!it) { toast("Run a salary check first", "error"); return; }
    if (mode === "correct" && !hasAttribution(it)) {
      state.degradedCount++;
      toast("Feedback unavailable: result attribution is missing.", "error");
      return;
    }

    document.getElementById("correction-panel")?.remove();
    const panel = document.createElement("div");
    panel.id = "correction-panel";
    panel.className = "correction-panel";
    const reasonOptions = mode === "correct" ? CFG.ENUMS.correction_reason_correct : CFG.ENUMS.correction_reason_fn;
    const reasonLabels = {
      premium_wrong: "Certification premium off",
      baseline_wrong: "State baseline wrong",
      state_mismatch: "Wrong state picked",
      cert_impact_misjudged: "Cert impact misjudged",
      item_missing: "Something missing entirely",
      premium_missing: "A premium is missing",
      baseline_missing: "Baseline is missing",
      other: "Other",
      unspecified: "Prefer not to say"
    };

    const bucketHtml = CFG.SALARY_BUCKETS.map(b =>
      '<button type="button" class="bucket-chip" data-bucket="' + API.escapeHtml(b.key) + '" aria-pressed="false">' + API.escapeHtml(b.label) + '</button>'
    ).join("");
    const reasonHtml = reasonOptions.map(r =>
      '<option value="' + API.escapeHtml(r) + '"' + (r === "unspecified" ? " selected" : "") + '>' + API.escapeHtml(reasonLabels[r] || r) + '</option>'
    ).join("");
    const intro = mode === "correct"
      ? 'Which range should it fall into? (Original $' + Number(it.median).toLocaleString() + ')'
      : 'Choose the closest reason. Only categorical context is sent; no original salary is collected.';

    panel.innerHTML =
      '<h4>' + (mode === "correct" ? "Correct the Salary" : "Report Something Missing") + '</h4>' +
      '<p>' + intro + '</p>' +
      (mode === "correct" ? '<div class="bucket-options">' + bucketHtml + '</div>' : '') +
      '<label for="reason-select" style="font-weight:600;font-size:14px;color:var(--text-primary);display:block;margin-top:12px">Reason</label>' +
      '<div id="cselect-reason"></div>' +
      '<select class="reason-select cselect-native" id="reason-select" aria-hidden="true" tabindex="-1">' + reasonHtml + '</select>' +
      '<div style="margin-top:16px;display:flex;gap:12px">' +
        '<button type="button" class="btn btn-primary" id="btn-correction-submit">' + (mode === "correct" ? "Submit correction" : "Report missing item") + '</button>' +
        '<button type="button" class="btn btn-secondary" id="btn-correction-cancel">Cancel</button>' +
      '</div>';

    document.getElementById("results").appendChild(panel);
    initCustomSelect("reason-select", "cselect-reason", "Reason");

    let pickedBucket = null;
    panel.querySelectorAll(".bucket-chip").forEach(b => {
      b.addEventListener("click", () => {
        panel.querySelectorAll(".bucket-chip").forEach(x => {
          x.classList.remove("active");
          x.setAttribute("aria-pressed", "false");
        });
        b.classList.add("active");
        b.setAttribute("aria-pressed", "true");
        pickedBucket = b.dataset.bucket;
      });
    });

    panel.querySelector("#btn-correction-cancel").addEventListener("click", () => panel.remove());
    panel.querySelector("#btn-correction-submit").addEventListener("click", () => {
      const reason = panel.querySelector("#reason-select").value || "unspecified";
      if (mode === "correct") {
        if (!pickedBucket) { toast("Pick a salary bucket", "error"); return; }
        if (!hasAttribution(it)) {
          state.degradedCount++;
          toast("Feedback unavailable: result attribution is missing.", "error");
          return;
        }
        const nextAttempt = state.attemptCount + 1;
        correctionSubmitted(it, state.currentForm, nextAttempt, pickedBucket, reason);
        state.attemptCount = nextAttempt;
        toast("Thanks — we'll calibrate.", "success");
      } else {
        falseNegativeFlagged(it, state.currentForm, reason);
        toast("Got it — we'll investigate.", "success");
      }
      panel.remove();
    });
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".premium-toggle");
    if (!btn) return;
    const cert = btn.dataset.cert;
    toast("Opened " + labelizeCert(cert) + " details", "success");
  });

  function handleError(resp) {
    const errCode = String(resp.code || "INTERNAL");
    state.currentItem = null;
    state.isMock = false;
    notifyResultSubscribers();
    showFallback(false);
    hideResults();

    let title = "Something went wrong";
    let message = "The salary check could not be completed. Please try again.";
    let canRetry = true;
    let stateName = "failed";

    if (resp.http === 429 || errCode === "RATE_LIMITED") {
      setView("rate_limited");
      stateName = "rate_limit";
      title = "Too many requests";
      message = "You can retry when the countdown ends.";
      canRetry = false;
      const resetHeader = Number(resp.rateLimit && resp.rateLimit.reset);
      const retryAfter = Number(resp.rateLimit && resp.rateLimit.retryAfter);
      const reset = Number.isFinite(resetHeader) && resetHeader > 0
        ? resetHeader * 1000
        : Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60000);
      showRateLimit(reset);
    } else if (errCode === "INVALID_PARAM" || errCode === "PAYLOAD_TOO_LARGE" || resp.http === 400 || resp.http === 413) {
      setView("param_error");
      title = "Check your selections";
      message = "One or more parameters were rejected. Adjust your selections and submit again.";
      canRetry = false;
    } else if (errCode === "ABUSE_CAPPED") {
      // 与"额度用尽"分开：这里是**网络**被限（共享出口或有人在刷），登录即可继续。
      // 合并成一个付费墙就是骗人 —— 用户会以为自己用完了 3 次，其实一次都没用。
      setView("quota_blocked");
      stateName = "blocked";
      title = "Free checks from this network are paused";
      message = "Sign in to use your own free checks.";
      canRetry = false;
      if (window.SolarAccount && typeof window.SolarAccount.showNetworkCap === "function") {
        const box = document.getElementById("results");
        if (box) {
          showResults();
          window.SolarAccount.showNetworkCap(box, resp.data && resp.data.cap_info);
          setUIState("blocked", { render: false });
          toast("Network limit reached — sign in to keep going.", "error");
          return; // 不走通用错误卡
        }
      }
    } else if (resp.http === 403 || errCode === "QUOTA_BLOCKED") {
      setView("quota_blocked");
      stateName = "quota";
      // 额度用尽不是"故障"，是商业边界：给付费墙，不给"稍后重试"。
      // 重试按钮在这里是骗人的 —— 再点一百次也不会通过，只会让人更烦。
      const quota = resp.quota_info || (resp.data && resp.data.quota_info) || null;
      if (window.SolarAccount) {
        if (quota) window.SolarAccount.onQuota(quota);
        if (typeof window.SolarAccount.showPaywall === "function") {
          const box = document.getElementById("paywall");
          if (box) {
            showPaywallMount();
            window.SolarAccount.showPaywall(box);
            setUIState("paywall", { render: false });
            toast("Daily free limit reached.", "error");
            return; // 不走通用错误卡
          }
        }
      }
      title = "Free quota exhausted";
      message = "The server reports that the free quota is exhausted. Please try again later.";
      canRetry = false;
    } else if (errCode === "NETWORK_TIMEOUT") {
      setView("network_timeout");
      title = "Request timed out";
      message = "The server did not respond within 15 seconds. Please retry.";
    } else {
      setView("server_error");
      if (errCode === "NETWORK") message = "The salary service is unreachable. Check your connection and retry.";
      if (errCode === "RENDER_ERROR") message = "The response was received but could not be rendered. Please retry.";
    }

    showErrorState(title, message, canRetry, stateName);
    const trace = resp.trace_id ? " Ref " + String(resp.trace_id).slice(-6) : "";
    toast(message + trace, "error");
  }

  function showEmptyState() {
    const resultsEl = document.getElementById("results");
    resultsEl.innerHTML = "";
    if (chainUI) {
      setUIState("empty", {
        actions: [
          { label: "National benchmark", action: "national" },
          { label: "Change selections", action: "change" }
        ]
      });
      hideResults();
      return;
    }
    const card = document.createElement("div");
    card.className = "range-card";
    card.setAttribute("role", "status");
    const title = document.createElement("h3");
    title.textContent = "No benchmark found";
    const text = document.createElement("p");
    text.textContent = "No salary range matches this combination. Try the national benchmark or a different segment.";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-secondary";
    button.textContent = "Change selections";
    button.addEventListener("click", () => document.getElementById("cselect-state-trigger")?.focus());
    card.append(title, text, button);
    resultsEl.appendChild(card);
    showResults();
  }

  function showErrorState(titleText, messageText, canRetry, stateName) {
    if (chainUI && stateName) {
      setUIState(stateName, {
        title: titleText,
        text: messageText,
        actions: errorStateActions(stateName, canRetry),
        render: stateName !== "rate_limit"
      });
      hideResults();
      return;
    }
    const resultsEl = document.getElementById("results");
    const card = document.createElement("div");
    card.className = "range-card";
    card.setAttribute("role", "alert");
    const title = document.createElement("h3");
    title.textContent = titleText;
    const message = document.createElement("p");
    message.textContent = messageText;
    card.append(title, message);
    if (canRetry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn btn-secondary";
      retry.textContent = "Try again";
      retry.addEventListener("click", () => document.getElementById("salary-form").requestSubmit());
      card.appendChild(retry);
    }
    resultsEl.appendChild(card);
    showResults();
  }

  function countdownText(resetMs) {
    return Math.max(0, Math.ceil((resetMs - Date.now()) / 1000)) + "s";
  }

  function setLoading(on) {
    const el = document.getElementById("btn-submit");
    if (!el) return;
    el.disabled = on;
    if (on) { el.dataset.loading = "1"; el.textContent = "Calculating…"; }
    else { delete el.dataset.loading; el.textContent = "Check Salary"; }
  }
  function showResults() { document.getElementById("results").classList.add("show"); }
  function showPaywallMount() { document.getElementById("paywall")?.classList.add("show"); }
  function hidePaywallMount() {
    const box = document.getElementById("paywall");
    if (!box) return;
    box.classList.remove("show");
    box.innerHTML = "";
  }
  function hideResults() {
    document.getElementById("results").classList.remove("show");
    document.getElementById("results").innerHTML = "";
    hidePaywallMount();
  }
  function showRateLimit(reset) {
    const ban = document.getElementById("rate-limit-banner");
    if (!ban) return;
    if (state.rateLimitTimer) clearTimeout(state.rateLimitTimer);
    state.rateLimitReset = reset;
    ban.style.display = "";
    const countdown = ban.querySelector("[data-countdown]");
    if (!countdown) return;
    const update = () => {
      const left = Math.max(0, Math.ceil((reset - Date.now()) / 1000));
      countdown.textContent = left > 0 ? left + "s" : "0s";
      if (left > 0) {
        state.rateLimitTimer = setTimeout(update, 1000);
      } else {
        ban.style.display = "none";
        state.rateLimitReset = null;
        state.rateLimitTimer = null;
      }
    };
    update();
  }
  function hideRateLimit() {
    const ban = document.getElementById("rate-limit-banner");
    if (ban) ban.style.display = "none";
    if (state.rateLimitTimer) clearTimeout(state.rateLimitTimer);
    state.rateLimitTimer = null;
    state.rateLimitReset = null;
  }
  function showFallback(on) {
    const ban = document.getElementById("fallback-banner");
    if (!ban) return;
    ban.style.display = on ? "" : "none";
  }
  function toast(msg, kind) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "toast show" + (kind ? " " + kind : "");
    setTimeout(() => el.classList.remove("show"), 2800);
  }

  window.addEventListener("load", () => {
    initChainUI();
    fillFormOptions();
    initPrefill();
    initCertChips();
    initConsent();
    document.getElementById("salary-form").addEventListener("submit", onSubmit);
    window.addEventListener("pagehide", () => {
      if (state.activeRun) finishRun(state.activeRun, "timeout");
    });
  });
})();
