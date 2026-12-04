/**
 * store.js — F3-0 轻站存储适配器（solar-pm-salary）。
 *
 * 站点是 classic script 架构，因此以 window.SolarStore 暴露：
 * get/set/getRaw/list/clear、local_uuid/subject_ref、方案对象、plan 事件开关。
 * 约定同蓝图 F3-0：业务脚本不直接碰 localStorage；uuid 永不轮换；
 * PLAN_EVENTS_ENABLED=false，S1 批复后置 true。
 */
(function () {
  'use strict';

  var SITE_ID = 'solar-pm-salary';
  var PREFIX = SITE_ID + '_';
  var PLAN_KEY = PREFIX + 'plan_current';
  var UUID_KEY = PREFIX + 'local_uuid';
  var PLAN_SCHEMA_VERSION = 1;
  var PLAN_EVENTS_ENABLED = false;

  function ls() {
    try {
      return window.localStorage;
    } catch (error) {
      return null;
    }
  }

  function readRaw(key) {
    var storage = ls();
    if (!storage) return null;
    try {
      return storage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function writeRaw(key, raw) {
    var storage = ls();
    if (!storage) return false;
    try {
      storage.setItem(key, raw);
      return true;
    } catch (error) {
      return false;
    }
  }

  function get(key, fallback) {
    var raw = readRaw(key);
    if (raw === null || raw === '') return fallback === undefined ? null : fallback;
    try {
      return JSON.parse(raw);
    } catch (error) {
      return fallback === undefined ? null : fallback;
    }
  }

  function set(key, value) {
    try {
      return writeRaw(key, JSON.stringify(value));
    } catch (error) {
      return false;
    }
  }

  function remove(key) {
    var storage = ls();
    if (!storage) return false;
    try {
      storage.removeItem(key);
      return true;
    } catch (error) {
      return false;
    }
  }

  function list(prefix) {
    var storage = ls();
    var out = {};
    var ns = prefix || PREFIX;
    if (!storage) return out;
    try {
      for (var i = 0; i < storage.length; i += 1) {
        var key = storage.key(i);
        if (!key || key.indexOf(ns) !== 0) continue;
        var raw = storage.getItem(key);
        try {
          out[key] = raw === null ? null : JSON.parse(raw);
        } catch (error) {
          out[key] = raw;
        }
      }
    } catch (error) {
      /* 读取失败按空列表处理 */
    }
    return out;
  }

  function clear() {
    var storage = ls();
    if (!storage) return false;
    try {
      var keys = [];
      for (var i = 0; i < storage.length; i += 1) {
        var key = storage.key(i);
        if (key && key.indexOf(PREFIX) === 0) keys.push(key);
      }
      for (var j = 0; j < keys.length; j += 1) storage.removeItem(keys[j]);
      return true;
    } catch (error) {
      return false;
    }
  }

  function getLocalUuid() {
    var existing = readRaw(UUID_KEY);
    if (existing) return existing;
    var uuid = '';
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        uuid = window.crypto.randomUUID();
      }
    } catch (error) {
      uuid = '';
    }
    if (!uuid) {
      var hex = '0123456789abcdef';
      var s = '';
      for (var i = 0; i < 32; i += 1) s += hex[Math.floor(Math.random() * 16)];
      uuid = s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20);
    }
    writeRaw(UUID_KEY, uuid);
    return uuid;
  }

  function getSubjectRef() {
    var uuid = getLocalUuid();
    try {
      if (window.crypto && window.crypto.subtle && window.TextEncoder) {
        var bytes = new window.TextEncoder().encode(uuid);
        return window.crypto.subtle.digest('SHA-256', bytes).then(function (digest) {
          return Array.prototype.map
            .call(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, '0'); })
            .join('')
            .slice(0, 16);
        }).catch(function () { return ''; });
      }
    } catch (error) {
      /* 降级到下面 */
    }
    // 非安全上下文：宁可不上报，也不发送非 SHA-256 的值。
    return Promise.resolve('');
  }

  function getPlanCurrent() {
    return get(PLAN_KEY, null);
  }

  function savePlanCurrent(plan) {
    var record = {
      site_id: SITE_ID,
      schema_version: PLAN_SCHEMA_VERSION,
      updated_at: Date.now()
    };
    if (plan && typeof plan === 'object') {
      for (var key in plan) {
        if (Object.prototype.hasOwnProperty.call(plan, key)) record[key] = plan[key];
      }
    }
    return set(PLAN_KEY, record) ? record : null;
  }

  function updatePlanCurrent(patch) {
    var current = getPlanCurrent() || {};
    var merged = {};
    var key;
    for (key in current) {
      if (Object.prototype.hasOwnProperty.call(current, key)) merged[key] = current[key];
    }
    if (patch && typeof patch === 'object') {
      for (key in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key];
      }
    }
    return savePlanCurrent(merged);
  }

  function clearPlanCurrent() {
    return remove(PLAN_KEY);
  }

  function trackPlanEvent(name, props) {
    if (!PLAN_EVENTS_ENABLED) return false;
    try {
      if (typeof window.__vrTrackEvent === 'function') {
        window.__vrTrackEvent(name, props || {});
        return true;
      }
    } catch (error) {
      /* 埋点失败不影响业务 */
    }
    return false;
  }

  // 首次加载即生成，之后永不轮换。
  getLocalUuid();

  window.SolarStore = Object.freeze({
    SITE_ID: SITE_ID,
    PLAN_KEY: PLAN_KEY,
    UUID_KEY: UUID_KEY,
    PLAN_EVENTS_ENABLED: PLAN_EVENTS_ENABLED,
    get: get,
    set: set,
    getRaw: readRaw,
    remove: remove,
    list: list,
    clear: clear,
    getLocalUuid: getLocalUuid,
    getSubjectRef: getSubjectRef,
    getPlanCurrent: getPlanCurrent,
    savePlanCurrent: savePlanCurrent,
    updatePlanCurrent: updatePlanCurrent,
    clearPlanCurrent: clearPlanCurrent,
    trackPlanEvent: trackPlanEvent
  });
})();
