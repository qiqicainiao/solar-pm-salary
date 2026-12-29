/*!
 * chain-ui — 前端链体验最小状态机
 * 单一源：shared/agent-kit/chain-ui/chain-ui.js
 * 分发：由 shared/agent-kit/kit.manifest.json 复制到各站 public/assets/js/chain-ui.js，
 *       站点不得手改副本（verify-agent-kit 校验 sha256）；引用时带版本号 ?v=<version>。
 *
 * 职责边界（不要越界）：
 *   - 只负责「状态 → 可见界面」与「状态迁移记录」；不发起请求、不判断额度、不改计费、不写后端。
 *   - 状态口径来自体验契约 shared/sites.meta.json#experience，站点只传文案覆盖。
 *   - 状态渲染失败必须降级：宿主不存在时静默返回，不抛错，不阻塞原有流程。
 *
 * 用法：
 *   var ui = VRChainUI.create({ host: "#vr-state-host", onAction: fn });
 *   ui.set("failed", { title: "...", text: "...", actions: [{ label: "Try again", action: "retry" }] });
 *   ui.set("result", { render: false });   // 只记录状态，不占位渲染
 *   ui.get(); ui.can("running"); ui.reset();
 */
(function (global) {
  'use strict';

  var STATES = [
    'idle', 'running', 'pending', 'result', 'partial',
    'failed', 'blocked', 'quota', 'paywall', 'resumed', 'empty', 'rate_limit'
  ];

  // 声明式迁移表：只用于 can() 与调试告警，不阻断既有业务流（历史站点的流程未必严格单调）。
  var TRANSITIONS = {
    idle: ['running', 'resumed', 'rate_limit'],
    resumed: ['running', 'idle', 'result'],
    running: ['result', 'failed', 'blocked', 'quota', 'empty', 'idle', 'rate_limit'],
    result: ['running', 'idle', 'resumed', 'paywall'],
    failed: ['running', 'idle', 'result'],
    blocked: ['idle', 'running'],
    quota: ['idle', 'paywall'],
    paywall: ['idle', 'result'],
    empty: ['running', 'idle'],
    pending: ['result', 'failed', 'idle'],
    partial: ['result', 'idle'],
    rate_limit: ['idle', 'running']
  };

  var COPY = {
    failed: {
      title: 'Request failed',
      text: 'The salary check could not be completed. Your selections are kept — retry when you are ready.'
    },
    empty: {
      title: 'No benchmark for this combination',
      text: 'No range matches this selection. Try the national benchmark or a different segment.'
    },
    quota: {
      title: 'Free lookups used',
      text: 'The daily free quota is used up. Upgrade to keep checking other states.'
    },
    blocked: {
      title: 'Sign-in required',
      text: 'This lookup needs a verified account before it can run.'
    },
    resumed: {
      title: 'Last result restored',
      text: 'Showing the result saved on this device. Run the check again for fresh numbers.'
    },
    rate_limit: {
      title: 'Too many requests',
      text: 'Slow down for a moment, then retry.'
    }
  };

  function normState(name) {
    return STATES.indexOf(name) >= 0 ? name : 'idle';
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function mergeCopy(base, override) {
    var out = {};
    Object.keys(base).forEach(function (key) { out[key] = base[key]; });
    Object.keys(override || {}).forEach(function (key) {
      out[key] = Object.assign({}, base[key] || {}, override[key] || {});
    });
    return out;
  }

  function create(options) {
    var opts = options || {};
    var copy = mergeCopy(COPY, opts.copy || {});
    var current = 'idle';
    var lastPayload = null;
    var mount = null;

    function host() {
      if (mount && mount.isConnected !== false) return mount;
      if (typeof opts.host === 'string') mount = document.querySelector(opts.host);
      else if (opts.host && opts.host.nodeType === 1) mount = opts.host;
      return mount;
    }

    function emit(prev, next) {
      try {
        document.dispatchEvent(new CustomEvent('vrchainstate', {
          detail: { from: prev, to: next, payload: lastPayload }
        }));
      } catch (_e) { /* 老浏览器无 CustomEvent，忽略 */ }
    }

    function clearHost(node) {
      if (!node) return;
      node.textContent = '';
      node.hidden = true;
      node.removeAttribute('data-vr-state');
    }

    function render(node, state, payload) {
      var preset = copy[state] || {};
      var title = payload.title || preset.title || '';
      var text = payload.text || preset.text || '';

      node.textContent = '';
      node.hidden = false;
      node.setAttribute('data-vr-state', state);
      node.setAttribute('aria-live', state === 'failed' || state === 'blocked' ? 'assertive' : 'polite');

      var card = el('div', 'vr-state-card vr-state-' + state);
      card.setAttribute('role', state === 'failed' || state === 'blocked' ? 'alert' : 'status');

      if (title) card.appendChild(el('p', 'vr-state-title', title));
      if (text) card.appendChild(el('p', 'vr-state-text', text));
      if (payload.ref) card.appendChild(el('p', 'vr-state-ref', 'Ref ' + payload.ref));

      var actions = Array.isArray(payload.actions) ? payload.actions : [];
      if (actions.length > 0) {
        var row = el('div', 'vr-state-actions');
        actions.forEach(function (item) {
          if (!item || !item.label) return;
          var btn = el('button', 'vr-state-btn' + (item.primary ? ' vr-state-btn-primary' : ''), item.label);
          btn.type = 'button';
          btn.setAttribute('data-vr-state-action', item.action || item.label);
          btn.addEventListener('click', function () {
            if (typeof opts.onAction === 'function') opts.onAction(item.action || item.label, api);
          });
          row.appendChild(btn);
        });
        card.appendChild(row);
      }

      node.appendChild(card);
    }

    var api = {
      states: STATES.slice(),
      get: function () { return current; },
      can: function (next) {
        var allowed = TRANSITIONS[current] || [];
        return next === current || allowed.indexOf(next) >= 0;
      },
      set: function (next, payload) {
        var target = normState(next);
        var prev = current;
        var data = payload || {};
        lastPayload = data;
        if (prev !== target && !api.can(target) && global.console && console.debug) {
          console.debug('[chain-ui] undeclared transition', prev, '→', target);
        }
        current = target;
        var node = host();
        if (!node) { emit(prev, target); return api; }
        if (data.render === false) clearHost(node);
        else render(node, target, data);
        emit(prev, target);
        return api;
      },
      reset: function () {
        var prev = current;
        current = 'idle';
        clearHost(host());
        emit(prev, 'idle');
        return api;
      }
    };

    return api;
  }

  global.VRChainUI = {
    version: '0.1.0',
    states: STATES.slice(),
    transitions: TRANSITIONS,
    create: create
  };
})(typeof window !== 'undefined' ? window : this);
