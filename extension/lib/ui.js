/*
 * 齐取 · 界面公共工具（仅扩展页面使用）
 * 所有 DOM 内容通过 createElement / textContent 构建，不使用 innerHTML。
 */
(function (root) {
  'use strict';

  function appendChildren(parent, children) {
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        appendChildren(parent, child);
      } else if (child && child.nodeType) {
        parent.appendChild(child);
      } else {
        parent.appendChild(document.createTextNode(String(child)));
      }
    }
  }

  // 轻量 DOM 构造器：h('button', { class: 'btn', on: { click: fn }, props: { type: 'button' } }, '文字')
  function h(tag, options, children) {
    var node = document.createElement(tag);
    var opts = options || {};
    Object.keys(opts).forEach(function (key) {
      var val = opts[key];
      if (val === undefined || val === null || val === false) return;
      if (key === 'class') {
        node.className = val;
      } else if (key === 'text') {
        node.textContent = val;
      } else if (key === 'on') {
        Object.keys(val).forEach(function (evt) {
          node.addEventListener(evt, val[evt]);
        });
      } else if (key === 'props') {
        Object.keys(val).forEach(function (prop) {
          node[prop] = val[prop];
        });
      } else if (key === 'dataset') {
        Object.keys(val).forEach(function (dk) {
          node.dataset[dk] = val[dk];
        });
      } else if (key === 'aria') {
        Object.keys(val).forEach(function (ak) {
          if (val[ak] === true) node.setAttribute('aria-' + ak, 'true');
          else if (val[ak] === false) node.setAttribute('aria-' + ak, 'false');
          else if (val[ak] !== null && val[ak] !== undefined) node.setAttribute('aria-' + ak, String(val[ak]));
        });
      } else if (val === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(val));
      }
    });
    var rest = Array.prototype.slice.call(arguments, 2);
    appendChildren(node, rest);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function formatEventAt(value) {
    if (typeof value !== 'string' || value.length < 16) return '';
    return value.slice(0, 16);
  }

  function formatUpdatedAt(iso) {
    var core = root.QiquCore;
    if (!core || !iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return core.formatBeijingDateTime(d).slice(0, 16);
  }

  function formatCount(n) {
    return typeof n === 'number' ? String(n) : '0';
  }

  async function copyText(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 尝试 execCommand 兜底 */ }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.setAttribute('aria-hidden', 'true');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.left = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    } catch (e3) {
      return false;
    }
  }

  var toastTimer = null;

  function showToast(message, options) {
    var opts = options || {};
    var host = document.getElementById('toast');
    if (!host) return;
    clear(host);
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    var content = [h('span', { class: 'toast-text' }, String(message))];
    if (opts.action && opts.action.label && typeof opts.action.onClick === 'function') {
      content.push(h('button', {
        class: 'toast-action',
        type: 'button',
        on: { click: function () { opts.action.onClick(); } }
      }, opts.action.label));
    }
    var item = h('div', { class: 'toast-item' + (opts.error ? ' is-error' : '') }, content);
    host.appendChild(item);
    // 触发进入过渡
    window.requestAnimationFrame(function () { item.classList.add('is-visible'); });
    var duration = typeof opts.duration === 'number' ? opts.duration : 2600;
    toastTimer = setTimeout(function () {
      item.classList.remove('is-visible');
      setTimeout(function () {
        if (item.parentNode === host) host.removeChild(item);
      }, 220);
    }, duration);
  }

  async function openManager() {
    var url = root.chrome && root.chrome.runtime && typeof root.chrome.runtime.getURL === 'function'
      ? root.chrome.runtime.getURL('manage.html')
      : 'manage.html';
    try {
      if (root.chrome && root.chrome.tabs && typeof root.chrome.tabs.create === 'function') {
        await root.chrome.tabs.create({ url: url });
        return true;
      }
    } catch (e) { /* fallthrough */ }
    try {
      window.open(url, '_blank');
      return true;
    } catch (e2) {
      return false;
    }
  }

  function scrollToNode(node) {
    if (!node || typeof node.scrollIntoView !== 'function') return;
    try {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) {
      node.scrollIntoView();
    }
  }

  root.QiquUI = {
    h: h,
    clear: clear,
    appendChildren: appendChildren,
    formatEventAt: formatEventAt,
    formatUpdatedAt: formatUpdatedAt,
    formatCount: formatCount,
    copyText: copyText,
    showToast: showToast,
    openManager: openManager,
    scrollToNode: scrollToNode
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
