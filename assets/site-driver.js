/*
 * 齐取 v2 · 受权购物页面的只读页面驱动
 * 由扩展在用户已授权的非活动标签页中注入执行；只读可见 DOM，只点击：
 *   - 精确“待收货/待确认收货”筛选标签
 *   - 精确“查看物流/物流详情”等安全只读详情控件
 *   - 分页“下一页”、安全“加载更多”、详情内安全“关闭/返回”、包裹切换标签
 * 绝不点击确认收货、付款、取消、删除、退款、售后、修改订单等控件；不访问网络接口、Cookie、localStorage。
 * 只在页面隔离内存中保存卡片元素与原链接，不向页面/存储写入任何 URL 参数、订单号或原文。
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquSiteDriver = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var STATE_KEY = '__qiquSyncDriverState__';
  var MAX_ELEMENTS = 30000;
  var MAX_PAGE_TEXT = 16000;
  var MAX_CARD_TEXT = 5000;

  function sc() { return root.QiquSyncCore; }
  function win() { return root.window || (typeof window !== 'undefined' ? window : null); }
  function doc() { return root.document || (typeof document !== 'undefined' ? document : null); }
  function driverState() {
    if (!root[STATE_KEY]) root[STATE_KEY] = { prepared: false };
    return root[STATE_KEY];
  }
  function resetState(platform) {
    invalidateJdPendingNavigation();
    var state = {
      prepared: true,
      platform: platform || '',
      filterApplied: false,
      filterFound: false,
      pageIndex: 0,
      seen: {},
      cards: {},
      nextToken: 1,
      lastPageSignature: '',
      filterDeclaredCount: 0,
      spaProcessed: {},
      historyMode: false
    };
    root[STATE_KEY] = state;
    return state;
  }
  function getState() {
    var st = root[STATE_KEY];
    return st && st.prepared ? st : null;
  }
  function sleep(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function num(value, fallback) {
    return typeof value === 'number' && isFinite(value) ? value : fallback;
  }
  function clip(text, max) {
    var s = String(text || '');
    return s.length > max ? s.slice(0, max) : s;
  }
  function hashText(text) {
    var s = String(text || '');
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul ? Math.imul(h, 16777619) : ((h * 16777619) | 0);
    }
    return (h >>> 0).toString(36) + ':' + s.length;
  }

  var _domPass = null;
  var _domPassDepth = 0;

  function beginDomPass() {
    _domPassDepth++;
    if (!_domPass) {
      _domPass = {
        visible: typeof WeakMap === 'function' ? new WeakMap() : null,
        hiddenAnc: typeof WeakMap === 'function' ? new WeakMap() : null,
        text: typeof WeakMap === 'function' ? new WeakMap() : null,
        allDoc: null,
        orderMap: null,
        navNodes: null
      };
    }
  }

  function endDomPass() {
    if (_domPassDepth > 0) _domPassDepth--;
    if (_domPassDepth === 0) _domPass = null;
  }

  function withDomPass(fn) {
    beginDomPass();
    try {
      return fn();
    } finally {
      endDomPass();
    }
  }

  function toLookupSet(arr) {
    if (typeof Set !== 'function') return arr;
    var s = new Set();
    if (Array.isArray(arr)) {
      for (var i = 0; i < arr.length; i++) s.add(arr[i]);
    }
    return s;
  }

  function lookupHas(setOrArr, item) {
    if (!setOrArr) return false;
    if (typeof setOrArr.has === 'function') return setOrArr.has(item);
    return setOrArr.indexOf(item) !== -1;
  }

  function getDocOrderMap(scopeRoot) {
    var d = doc();
    var useDoc = !scopeRoot || scopeRoot === d || (d && scopeRoot === d.body);
    if (useDoc && _domPass && _domPass.orderMap) return _domPass.orderMap;
    if (typeof Map !== 'function') return null;
    var list = allElements(useDoc ? d : scopeRoot);
    var map = new Map();
    for (var i = 0; i < list.length; i++) map.set(list[i], i);
    if (useDoc && _domPass) _domPass.orderMap = map;
    return map;
  }

  function sortByDomOrder(list, getEl, scopeRoot) {
    if (!Array.isArray(list) || list.length <= 1) return list;
    var map = getDocOrderMap(scopeRoot);
    if (map) {
      list.sort(function (a, b) {
        var ea = getEl ? getEl(a) : a;
        var eb = getEl ? getEl(b) : b;
        var ia = map.has(ea) ? map.get(ea) : -1;
        var ib = map.has(eb) ? map.get(eb) : -1;
        return ia - ib;
      });
      return list;
    }
    var order = allElements(scopeRoot || doc());
    list.sort(function (a, b) {
      var ea = getEl ? getEl(a) : a;
      var eb = getEl ? getEl(b) : b;
      return order.indexOf(ea) - order.indexOf(eb);
    });
    return list;
  }

  function allElements(fromRoot) {
    var d = doc();
    var base = fromRoot || d;
    var isDocRoot = !!(d && base === d);
    if (isDocRoot && _domPass && _domPass.allDoc) return _domPass.allDoc;
    var list;
    try { list = base.getElementsByTagName('*'); } catch (e) { return []; }
    var out = [];
    var limit = Math.min(list.length, MAX_ELEMENTS);
    for (var i = 0; i < limit; i++) out.push(list[i]);
    if (isDocRoot && _domPass) _domPass.allDoc = out;
    return out;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isConnected === false) return false;
    var visCache = _domPass && _domPass.visible;
    if (visCache && visCache.has(el)) return visCache.get(el);
    var ancCache = _domPass && _domPass.hiddenAnc;
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 80) {
      if (ancCache && ancCache.has(cur) && ancCache.get(cur) === true) {
        if (visCache) visCache.set(el, false);
        return false;
      }
      var hiddenHere = false;
      if (cur.hidden) hiddenHere = true;
      else if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') hiddenHere = true;
      else {
        var st = cur.style || {};
        if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') hiddenHere = true;
        else if (st.opacity !== undefined && String(st.opacity) === '0') hiddenHere = true;
      }
      if (hiddenHere) {
        if (ancCache) ancCache.set(cur, true);
        if (visCache) visCache.set(el, false);
        return false;
      }
      cur = cur.parentElement;
    }
    try {
      var w = win();
      if (w && typeof w.getComputedStyle === 'function') {
        var cs = w.getComputedStyle(el);
        if (cs) {
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
            if (visCache) visCache.set(el, false);
            return false;
          }
          if (cs.opacity !== '' && cs.opacity !== undefined && parseFloat(cs.opacity) === 0) {
            if (visCache) visCache.set(el, false);
            return false;
          }
        }
      }
    } catch (e) { /* 忽略样式异常 */ }
    try {
      if (typeof el.getBoundingClientRect === 'function') {
        var rect = el.getBoundingClientRect();
        if (rect && (rect.width < 1 || rect.height < 1)) {
          if (visCache) visCache.set(el, false);
          return false;
        }
      }
    } catch (e2) { /* 忽略布局异常 */ }
    if (visCache) visCache.set(el, true);
    return true;
  }

  function textOf(el) {
    if (!el || el.nodeType !== 1) return '';
    var textCache = _domPass && _domPass.text;
    if (textCache && textCache.has(el)) return textCache.get(el);
    var tc = '';
    try { tc = el.textContent || ''; } catch (e0) { tc = ''; }
    var raw = '';
    if (!tc.trim() && !Object.prototype.hasOwnProperty.call(el, 'innerText')) {
      raw = '';
    } else {
      try { raw = (typeof el.innerText === 'string' && el.innerText) ? el.innerText : tc; }
      catch (e) { raw = tc; }
    }
    var cleaned = sc().cleanText(raw);
    if (textCache) textCache.set(el, cleaned);
    return cleaned;
  }

  function isDisabled(el) {
    if (!el || el.nodeType !== 1) return true;
    var cur = el;
    for (var i = 0; i < 5 && cur && cur.nodeType === 1; i++) {
      if (cur.disabled) return true;
      if (cur.getAttribute) {
        if (cur.getAttribute('aria-disabled') === 'true') return true;
        if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('disabled')) return true;
      }
      var cls = (cur.className || '') + ' ' + (cur.getAttribute ? (cur.getAttribute('class') || '') : '');
      if (/(?:^|[\s_-])disabled(?:$|[\s_-])/i.test(cls) || /disabled/i.test(cls)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isSkippedRegion(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName;
    if (/^(?:HTML|HEAD|BODY|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|OPTION|META|LINK|BR|HR|TEXTAREA|INPUT|SELECT)$/.test(tag)) return true;
    try {
      if (el.closest && el.closest('nav,header,footer')) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function bodyText() {
    var d = doc();
    if (!d || !d.body) return '';
    try {
      return sc().cleanText(d.body.innerText || d.body.textContent || '');
    } catch (e) {
      return '';
    }
  }
  function rootText(el) {
    if (!el) return '';
    if (el === doc().body) return bodyText();
    try { return sc().cleanText(el.innerText || el.textContent || ''); }
    catch (e) { return sc().cleanText(el.textContent || ''); }
  }

  function authState(platform) {
    var location = win().location || root.location || {};
    var href = location.href || '';
    var kind = sc().urlKind(platform, href);
    // 外部站点/无关页面不是本平台登录校验页，避免把“登录”文案误判为交还平台登录页。
    if (kind === 'unsupported' && !sc().isPlatformHost(platform, href)) return 'unexpected_page';
    return sc().detectPageState(platform, href, bodyText().slice(0, 60000));
  }
  function listUrlKind(platform) {
    var location = win().location || root.location || {};
    return sc().urlKind(platform, location.href || '');
  }

  function controlLabel(el) {
    if (!el || el.nodeType !== 1) return '';
    var parts = [];
    if (el.getAttribute) {
      var aria = el.getAttribute('aria-label') || '';
      var title = el.getAttribute('title') || '';
      if (aria) parts.push(aria);
      if (title) parts.push(title);
    }
    var txt = textOf(el);
    if (txt && txt.length <= 80) parts.push(txt);
    return parts.join(' ');
  }

  function hasPaginationContext(el) {
    var cur = el;
    for (var i = 0; i < 5 && cur && cur.nodeType === 1; i++) {
      var cls = (cur.className || '') + ' ' + (cur.id || '') + ' ' +
        (cur.getAttribute ? ((cur.getAttribute('class') || '') + ' ' + (cur.getAttribute('aria-label') || '') + ' ' + (cur.getAttribute('role') || '')) : '');
      if (/(?:pagination|pager|paging|page-nav|pageNum|page-next|分页|翻页|页码)/i.test(cls)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isSubmitLikeControl(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName;
    if (!tag || tag === 'FORM' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'OPTION') return true;
    if (el.getAttribute && (el.getAttribute('formaction') || el.getAttribute('form'))) return true;
    var type = el.getAttribute ? String(el.getAttribute('type') || '').toLowerCase() : '';
    if (tag === 'BUTTON') {
      if (type === 'submit' || type === 'reset' || type === 'image') return true;
      if (!type) {
        try { if (el.closest && el.closest('form')) return true; } catch (e) { /* ignore */ }
      }
    }
    return false;
  }

  function isSafeClickTarget(el, platform, kind) {
    if (!el || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    if (el.tagName === 'A') {
      var href = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (href && href.charAt(0) !== '#') {
        if (kind === 'next' || kind === 'filter' || kind === 'loadMore') {
          return !!sc().resolveTrustedListUrl(platform, href, (win().location || root.location || {}).href || '');
        }
        // 指向可信详情的链接作为 URL 导航条目处理，不在列表页直接点击；
        // 其它非空外链/未知链接不点击。
        return false;
      }
    }
    return true;
  }

  function clickElement(el) {
    if (!el || isDisabled(el) || !isVisible(el) || isSubmitLikeControl(el)) return false;
    var cx = 0;
    var cy = 0;
    try {
      if (typeof el.getBoundingClientRect === 'function') {
        var rect = el.getBoundingClientRect();
        if (rect && isFinite(rect.left) && isFinite(rect.top) && isFinite(rect.width) && isFinite(rect.height)) {
          cx = Math.round(rect.left + rect.width / 2);
          cy = Math.round(rect.top + rect.height / 2);
        }
      }
    } catch (eRect) { /* ignore */ }
    var w = win() || undefined;
    try {
      if (el.tagName !== 'INPUT' && el.tagName !== 'SELECT' && typeof el.dispatchEvent === 'function') {
        var pointerEvtNames = ['pointerdown', 'mousedown', 'pointerup', 'mouseup'];
        for (var i = 0; i < pointerEvtNames.length; i++) {
          var ename = pointerEvtNames[i];
          var Ctor = ename.indexOf('pointer') === 0
            ? (typeof PointerEvent === 'function' ? PointerEvent : null)
            : (typeof MouseEvent === 'function' ? MouseEvent : null);
          if (!Ctor) continue;
          var evtInit = {
            bubbles: true,
            cancelable: true,
            view: w,
            button: 0,
            buttons: (ename === 'pointerdown' || ename === 'mousedown') ? 1 : 0,
            clientX: cx,
            clientY: cy,
            detail: 1
          };
          try {
            el.dispatchEvent(new Ctor(ename, evtInit));
          } catch (e0) {
            try { el.dispatchEvent(new Ctor(ename, { bubbles: true, cancelable: true })); } catch (e0b) { /* ignore */ }
          }
        }
      }
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
      if (typeof el.dispatchEvent === 'function' && typeof MouseEvent === 'function') {
        try {
          el.dispatchEvent(new MouseEvent('click', {
            bubbles: true, cancelable: true, view: w, button: 0, buttons: 0,
            clientX: cx, clientY: cy, detail: 1
          }));
        } catch (e1) {
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function anchorDetailUrl(anchor, platform) {
    if (!anchor || !anchor.getAttribute) return '';
    var href = anchor.getAttribute('href');
    if (!href) return '';
    var location = win().location || root.location || {};
    return sc().resolveTrustedDetailUrl(platform, href, location.href || '');
  }

  function safeDetailControlLabelOf(el) {
    if (!el || el.nodeType !== 1 || !isVisible(el)) return '';
    var txt = textOf(el);
    var label = sc().isSafeDetailControlLabel(txt);
    if (!label && el.getAttribute) {
      var aria = el.getAttribute('aria-label') || el.getAttribute('title') || '';
      if (aria) label = sc().isSafeDetailControlLabel(aria);
    }
    return label;
  }

  function inlineLocationTargets(el, baseHref) {
    if (!el || !el.getAttribute) return [];
    var raw = String(el.getAttribute('onclick') || '');
    if (!raw) return [];
    var out = [];
    var patterns = [
      /(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?location(?:\s*\.\s*href)?\s*=\s*(['"])([^'"]*)\1/g,
      /(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?location\s*\.\s*(?:assign|replace)\s*\(\s*(['"])([^'"]*)\1\s*\)/g,
      /(?:^|[^A-Za-z0-9_$])(?:window\s*\.\s*)?open\s*\(\s*(['"])([^'"]*)\1/g
    ];
    for (var p = 0; p < patterns.length; p++) {
      var m;
      patterns[p].lastIndex = 0;
      while ((m = patterns[p].exec(raw)) !== null) {
        try { out.push(new URL(m[2], baseHref || '').href); }
        catch (e) { out.push(''); }
        if (m.index === patterns[p].lastIndex) patterns[p].lastIndex++;
      }
    }
    return out;
  }

  var DECORATIVE_ARROW_CHARS = '>＞›»→〉⟩❯❮‹«←<＜▶▷▸►▻◀◁◂◄⇨⇒➜➤➔➣➥➦⟶⟹↗↘➡▾▿▼▽▲△';
  var DECORATIVE_GLYPH_RE = /^[\uE000-\uF8FF\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]+$/;

  function isDecorativeGlyphText(text) {
    var s = sc().oneLine(text);
    if (!s) return true;
    var compact = s.replace(/\s+/g, '');
    if (compact.length <= 4) {
      var onlyArrow = true;
      for (var i = 0; i < compact.length; i++) {
        if (DECORATIVE_ARROW_CHARS.indexOf(compact.charAt(i)) === -1) { onlyArrow = false; break; }
      }
      if (onlyArrow) return true;
    }
    return compact.length <= 2 && DECORATIVE_GLYPH_RE.test(compact);
  }

  function hasNonDecorativeTextChild(el) {
    if (!el || !el.children) return false;
    for (var i = 0; i < el.children.length; i++) {
      var t = textOf(el.children[i]);
      if (t && !isDecorativeGlyphText(t)) return true;
    }
    return false;
  }

  function onclickNavigationUnsafe(raw, targets) {
    var s = String(raw || '');
    if (!s.trim()) return false;
    return /(?:^|[^A-Za-z0-9_$])(?:location\s*(?:\.|\[|=)|(?:window\s*\.\s*)?open\s*\(|fetch\s*\(|https?\s*:|\/\/|javascript\s*:|data\s*:|blob\s*:|formaction)/i.test(s) &&
      !(targets && targets.length);
  }

  function isBenignNoOpHref(href) {
    if (sc() && typeof sc().isBenignNoOpHref === 'function') return sc().isBenignNoOpHref(href);
    var s = String(href == null ? '' : href).trim();
    if (!s || s.charAt(0) === '#') return true;
    return /^javascript:\s*(?:(?:void\s*(?:\(\s*0\s*\)|0))|(?:return\s+false)|;)?\s*;?$/i.test(s);
  }

  function isSafeSpaAncestorChain(el, platform) {
    if (!el || el.nodeType !== 1) return false;
    var cur = el.parentElement;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 16) {
      if (/^(?:BODY|HTML)$/.test(cur.tagName)) break;
      if (cur.tagName === 'FORM') return false;
      if (isSubmitLikeControl(cur)) return false;
      if (cur.tagName === 'A') {
        var href = cur.getAttribute ? String(cur.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(cur, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      // 只对原生/显式按钮链接祖先检查整段文本是否含危险动作；
      // 对仅挂事件委托 onclick 的菜单/弹层容器，不因兄弟菜单项“删除订单”误杀安全子项。
      var nativeInteractive = cur.tagName === 'BUTTON' || cur.tagName === 'A' ||
        role === 'button' || role === 'link';
      if (nativeInteractive && sc().isDangerousControlText(textOf(cur))) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  function isSpaClickable(el, platform) {
    if (!el || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    var selfOnclick = el.getAttribute ? String(el.getAttribute('onclick') || '') : '';
    var inlineTargets = inlineLocationTargets(el, pageHref());
    if (selfOnclick) {
      if (scriptHasDangerousAction(selfOnclick)) return false;
      for (var it = 0; it < inlineTargets.length; it++) {
        // 内联 onclick 若明确跳转，只允许跳到同平台可信只读详情页；跨域/未知/危险目标不点。
        if (!sc().resolveTrustedDetailUrl(platform, inlineTargets[it], pageHref())) return false;
      }
      if (onclickNavigationUnsafe(selfOnclick, inlineTargets)) return false;
    }
    if (!isSafeSpaAncestorChain(el, platform)) return false;
    var tag = el.tagName;
    if (tag === 'A') {
      var href = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (!href || href.charAt(0) === '#' || isBenignNoOpHref(href)) return true;
      // 指向可信详情的链接走 URL 导航，不在列表页直接点击；其余链接不点。
      return false;
    }
    if (tag === 'BUTTON') return true;
    if (el.getAttribute && (el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link')) return true;
    var cls = (el.className || '') + ' ' + (el.getAttribute ? (el.getAttribute('class') || '') : '');
    if (/(?:btn|button|link|action|operate|detail)/i.test(cls)) return true;
    // 调用方已用 safeDetailControlLabelOf 做过精确文案白名单校验；对无 href 的
    // div/span 等动态站内 SPA 控件，只有精确安全文案才允许点击。
    return /^(?:DIV|SPAN|LI|I|EM|STRONG|P|LABEL)$/.test(tag);
  }

  function depthOf(el) {
    var d = 0;
    var cur = el;
    while (cur && cur.parentElement && d < 80) {
      d++;
      cur = cur.parentElement;
    }
    return d;
  }

  function findSafeSpaControlsIn(el, platform) {
    if (!el) return [];
    var quickText = '';
    try { quickText = (el.innerText || el.textContent || ''); } catch (e) { quickText = ''; }
    if (!hasDetailLabelText(quickText) && !/物流|跟踪/.test(quickText)) {
      var attrNodes = [];
      try { attrNodes = el.querySelectorAll ? el.querySelectorAll('[aria-label],[title]') : []; } catch (eAttr) { attrNodes = []; }
      if (!attrNodes.length) return [];
    }
    var candidates = [];
    if (el.nodeType === 1) candidates.push(el);
    var descendants = allElements(el);
    for (var i = 0; i < descendants.length; i++) candidates.push(descendants[i]);
    var matches = [];
    for (var j = 0; j < candidates.length; j++) {
      var node = candidates[j];
      var label = safeDetailControlLabelOf(node);
      if (!label) continue;
      if (hasNonDecorativeTextChild(node)) continue;
      if (!isSpaClickable(node, platform)) continue;
      if (matches.indexOf(node) === -1) matches.push(node);
    }
    // 同一控件可能嵌套多个同文案节点（button > span）：只保留最内层，点击会冒泡。
    var leaf = matches.filter(function (node) {
      return !matches.some(function (other) {
        return other !== node && typeof node.contains === 'function' && node.contains(other);
      });
    });
    sortByDomOrder(leaf, null, doc());
    return leaf.map(function (node) {
      return { el: node, label: safeDetailControlLabelOf(node) };
    });
  }

  function findSafeSpaControlIn(el, platform) {
    var list = findSafeSpaControlsIn(el, platform);
    return list.length ? list[0] : null;
  }

  function leafOnlyElements(matches) {
    return matches.filter(function (node) {
      return !matches.some(function (other) {
        return other !== node && typeof node.contains === 'function' && node.contains(other);
      });
    });
  }

  function cleanControlText(el) {
    return sc().oneLine(textOf(el));
  }

  function hasTextualElementChild(el) {
    if (!el || !el.children) return false;
    for (var i = 0; i < el.children.length; i++) {
      if (textOf(el.children[i])) return true;
    }
    return false;
  }

  function isInsideForm(el) {
    try { return !!(el && el.closest && el.closest('form')); } catch (e) { return false; }
  }

  function scriptHasDangerousAction(raw) {
    var s = String(raw || '');
    if (!s.trim()) return false;
    if (sc().isDangerousControlText(s)) return true;
    if (/(?:删除|移除|退款|退货|售后|评价|晒单|拼单|购买|下单|提交|支付|付款|取消|确认收货|收货地址|修改地址|手机号|验证码|客服)/.test(s)) return true;
    if (/(?:delete|remove|refund|cancel|submit|purchase|checkout|logout|login|confirm|pay\b|address|password)/i.test(s)) return true;
    return false;
  }

  function scriptHasNavigation(raw) {
    var s = String(raw || '');
    if (!s.trim()) return false;
    return /(?:https?\s*:|\/\/|location|window\s*\.\s*open|\bopen\s*\(|fetch\s*\(|\.submit\s*\(|eval\s*\(|document\.cookie|javascript\s*:|data\s*:|blob\s*:|formaction)/i.test(s);
  }

  function activeSecondaryMenuLabel(text) {
    if (typeof sc().isSafeSecondaryMenuLabel === 'function') return sc().isSafeSecondaryMenuLabel(text, 'pdd');
    var raw = sc().oneLine(text);
    if (!raw || sc().isDangerousControlText(raw)) return '';
    return sc().compactLabel(sc().normalizeControlLabel(raw)) === '更多' ? '更多' : '';
  }

  function isExactPddMoreLabel(text) {
    return !!activeSecondaryMenuLabel(text);
  }

  function pddMoreLabelOf(el) {
    if (!el || el.nodeType !== 1) return '';
    var rawText = sc().oneLine(textOf(el));
    if (rawText && sc().isDangerousControlText(rawText)) return '';
    var direct = activeSecondaryMenuLabel(rawText);
    if (direct) return direct;
    var textNorm = sc().compactLabel(sc().normalizeControlLabel(rawText));
    if (textNorm && !isDecorativeGlyphText(rawText)) return '';
    // 真实“更多”可能只有图标字形，可访问性文案（aria-label/title）才是模块允许的二级菜单标签。
    var attrs = [];
    if (el.getAttribute) {
      var aria = el.getAttribute('aria-label') || '';
      var title = el.getAttribute('title') || '';
      if (aria) attrs.push(aria);
      if (title) attrs.push(title);
    }
    for (var i = 0; i < attrs.length; i++) {
      var attrRaw = sc().oneLine(attrs[i]);
      if (!attrRaw || sc().isDangerousControlText(attrRaw)) continue;
      var attrLabel = activeSecondaryMenuLabel(attrRaw);
      if (attrLabel) return attrLabel;
    }
    return '';
  }

  function isPddMoreControl(el, rootEl) {
    if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    if (isInsideForm(el)) return false;
    if (hasNonDecorativeTextChild(el)) return false;
    if (!pddMoreLabelOf(el)) return false;
    var label = controlLabel(el);
    if (label && sc().isDangerousControlText(label)) return false;
    if (el.tagName === 'A') {
      var ahref = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (ahref && ahref.charAt(0) !== '#' && !isBenignNoOpHref(ahref)) return false;
    }
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 14) {
      if (cur.tagName === 'FORM') return false;
      if (cur !== el) {
        if (isSubmitLikeControl(cur) || isDisabled(cur)) return false;
        if (cur.tagName === 'A') {
          var href = cur.getAttribute ? String(cur.getAttribute('href') || '').trim() : '';
          if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href)) return false;
        }
      }
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      var nativeInteractive = cur === el || cur.tagName === 'BUTTON' || cur.tagName === 'A' ||
        role === 'button' || role === 'link';
      if (nativeInteractive && sc().isDangerousControlText(textOf(cur))) return false;
      if (onclick && (scriptHasDangerousAction(onclick) || scriptHasNavigation(onclick))) return false;
      if (rootEl && cur === rootEl) break;
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return true;
  }

  function findPddMoreControlsIn(scope, platform, rootEl) {
    if (platform !== 'pdd' || !scope) return [];
    var candidates = [];
    if (scope.nodeType === 1) candidates.push(scope);
    var descendants = allElements(scope);
    for (var i = 0; i < descendants.length; i++) candidates.push(descendants[i]);
    var matches = [];
    for (var j = 0; j < candidates.length; j++) {
      var el = candidates[j];
      if (matches.indexOf(el) !== -1) continue;
      if (!pddMoreLabelOf(el)) continue;
      if (!isPddMoreControl(el, rootEl)) continue;
      matches.push(el);
    }
    return leafOnlyElements(matches);
  }

  function isPddExactMoreText(text) {
    return !!activeSecondaryMenuLabel(text);
  }

  function pddAnchorHasEmptyTarget(anchor) {
    if (!anchor || anchor.nodeType !== 1 || anchor.tagName !== 'A') return false;
    if (!isVisible(anchor) || isDisabled(anchor) || isSubmitLikeControl(anchor)) return false;
    if (isInsideForm(anchor)) return false;
    var href = anchor.getAttribute ? String(anchor.getAttribute('href') || '').trim() : '';
    if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href)) return false;
    var onclick = anchor.getAttribute ? String(anchor.getAttribute('onclick') || '') : '';
    if (onclick) {
      if (scriptHasDangerousAction(onclick)) return false;
      if (scriptHasNavigation(onclick)) return false;
      var targets = inlineLocationTargets(anchor, pageHref());
      if (targets.length) return false;
    }
    return true;
  }

  function visibleTextExcluding(el, excluded) {
    function walk(node) {
      if (!node || node === excluded) return '';
      if (node.nodeType === 3) return node.data || '';
      if (node.nodeType !== 1) return '';
      if (node.hidden) return '';
      if (node.getAttribute && (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute && node.hasAttribute('hidden'))) return '';
      var st = node.style || {};
      if (st.display === 'none' || st.visibility === 'hidden' || String(st.opacity) === '0') return '';
      if (/^(?:SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(node.tagName)) return '';
      var out = '';
      var kids = node.childNodes || [];
      for (var i = 0; i < kids.length; i++) out += walk(kids[i]);
      return out;
    }
    return sc().oneLine(walk(el));
  }

  function resolvePddNestedMoreAnchor(moreControl, cardEl, platform, state) {
    if (platform !== 'pdd' || !moreControl || moreControl.nodeType !== 1) return null;
    if (!isVisible(moreControl) || isDisabled(moreControl) || isSubmitLikeControl(moreControl)) return null;
    if (isInsideForm(moreControl) || !pddMoreLabelOf(moreControl)) return null;
    if (cardEl && (!cardEl.contains || !cardEl.contains(moreControl))) return null;
    var anchor = null;
    var cur = moreControl;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 18) {
      if (cur.tagName === 'A') { anchor = cur; break; }
      if (cur === cardEl || cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    if (!anchor) return null;
    if (cardEl && (!cardEl.contains || !cardEl.contains(anchor))) return null;
    if (state && isInsideOtherPddCard(anchor, cardEl, state)) return null;
    if (!pddAnchorHasEmptyTarget(anchor)) return null;
    if (anchor !== moreControl && (!anchor.contains || !anchor.contains(moreControl))) return null;
    var anchorText = textOf(anchor);
    if (!isPddExactMoreText(anchorText)) return null;
    // 原更多必须是本卡唯一可见、空目标、同文案“更多”A，防止串单或误选全局更多。
    var anchors = [];
    var anchorsInCard = [];
    if (cardEl && cardEl.tagName === 'A') anchorsInCard.push(cardEl);
    var allInCard = allElements(cardEl || anchor);
    for (var i = 0; i < allInCard.length; i++) anchorsInCard.push(allInCard[i]);
    for (var j = 0; j < anchorsInCard.length; j++) {
      var cand = anchorsInCard[j];
      if (!cand || cand.nodeType !== 1 || cand.tagName !== 'A') continue;
      if (anchors.indexOf(cand) !== -1) continue;
      if (!isVisible(cand)) continue;
      if (!isPddExactMoreText(textOf(cand))) continue;
      if (!pddAnchorHasEmptyTarget(cand)) continue;
      anchors.push(cand);
    }
    if (anchors.length !== 1 || anchors[0] !== anchor) return null;
    // 点前核验原更多到卡片的祖先链；只跳过已核验的同一空目标 A 的整段文本。
    var chainCur = moreControl;
    var chainGuard = 0;
    while (chainCur && chainCur.nodeType === 1 && chainGuard++ < 18) {
      if (chainCur.tagName === 'FORM') return null;
      if (chainCur !== moreControl && (isSubmitLikeControl(chainCur) || isDisabled(chainCur))) return null;
      if (chainCur !== moreControl && chainCur.tagName === 'A') {
        var chainHref = chainCur.getAttribute ? String(chainCur.getAttribute('href') || '').trim() : '';
        if (chainHref && chainHref.charAt(0) !== '#' && !isBenignNoOpHref(chainHref)) return null;
      }
      var chainOnclick = chainCur.getAttribute ? String(chainCur.getAttribute('onclick') || '') : '';
      if (chainOnclick) {
        if (scriptHasDangerousAction(chainOnclick)) return null;
        var chainTargets = inlineLocationTargets(chainCur, pageHref());
        for (var ct = 0; ct < chainTargets.length; ct++) {
          if (!sc().resolveTrustedDetailUrl(platform, chainTargets[ct], pageHref())) return null;
        }
        if (onclickNavigationUnsafe(chainOnclick, chainTargets)) return null;
      }
      var chainRole = chainCur.getAttribute ? (chainCur.getAttribute('role') || '') : '';
      var chainInteractive = chainCur === moreControl || chainCur.tagName === 'BUTTON' || chainCur.tagName === 'A' ||
        chainRole === 'button' || chainRole === 'link';
      if (chainInteractive && chainCur !== anchor && sc().isDangerousControlText(textOf(chainCur))) return null;
      if (chainCur === anchor) break;
      if (chainCur === cardEl || chainCur.tagName === 'BODY' || chainCur.tagName === 'HTML') break;
      chainCur = chainCur.parentElement;
    }
    var beforeVisibleUls = [];
    var anchorDesc = allElements(anchor);
    for (var u = 0; u < anchorDesc.length; u++) {
      if (anchorDesc[u].tagName === 'UL' && isVisible(anchorDesc[u])) beforeVisibleUls.push(anchorDesc[u]);
    }
    return { anchor: anchor, clickTarget: moreControl, beforeVisibleUls: beforeVisibleUls };
  }

  function isPddNestedChainSafe(startEl, cardEl, platform, allowedAnchor, allowedTargetLi) {
    var cur = startEl;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 22) {
      if (!isVisible(cur)) return false;
      if (cur.tagName === 'FORM' || isSubmitLikeControl(cur) || isDisabled(cur)) return false;
      if (cur.tagName === 'A' && cur !== allowedAnchor) {
        var href = cur.getAttribute ? String(cur.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(cur, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      var nativeInteractive = cur.tagName === 'BUTTON' || cur.tagName === 'A' ||
        role === 'button' || role === 'link' ||
        (cur === startEl && cur.tagName === 'LI' && role);
      if (nativeInteractive && cur !== allowedAnchor && cur !== allowedTargetLi &&
        sc().isDangerousControlText(textOf(cur))) return false;
      if (cur === cardEl || cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return true;
  }

  function validatePddNestedTargetLi(li, platform, anchor) {
    if (!li || li.nodeType !== 1 || li.tagName !== 'LI') return false;
    if (!isVisible(li) || isDisabled(li) || isSubmitLikeControl(li)) return false;
    if (isInsideForm(li)) return false;
    if (sc().isSafeDetailControlLabel(textOf(li)) !== '查看物流') return false;
    if (anchor && (!anchor.contains || !anchor.contains(li))) return false;
    var nodes = [li].concat(allElements(li));
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!node || node.nodeType !== 1 || !isVisible(node)) continue;
      if (node.tagName === 'FORM' || isSubmitLikeControl(node) || isDisabled(node)) return false;
      if (node.tagName === 'A') {
        var href = node.getAttribute ? String(node.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = node.getAttribute ? String(node.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(node, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = node.getAttribute ? (node.getAttribute('role') || '') : '';
      var interactive = node.tagName === 'BUTTON' || node.tagName === 'A' || role === 'button' || role === 'link';
      if (interactive && node !== li && sc().isDangerousControlText(textOf(node))) return false;
    }
    return true;
  }

  function choosePddNestedViewClickTarget(li) {
    var matches = [];
    if (safeDetailControlLabelOf(li) === '查看物流') matches.push(li);
    var desc = allElements(li);
    for (var i = 0; i < desc.length; i++) {
      if (desc[i].tagName === 'A' || desc[i].tagName === 'UL') continue;
      if (safeDetailControlLabelOf(desc[i]) === '查看物流') matches.push(desc[i]);
    }
    var leaves = matches.filter(function (node) {
      return !matches.some(function (other) {
        return other !== node && typeof node.contains === 'function' && node.contains(other);
      });
    });
    for (var j = leaves.length - 1; j >= 0; j--) {
      var leaf = leaves[j];
      if (leaf && leaf.tagName !== 'A' && leaf.tagName !== 'UL' &&
        !isDisabled(leaf) && !isSubmitLikeControl(leaf)) return leaf;
    }
    return li;
  }

  function resolvePddNestedSubmenuTarget(ctx, platform, cardEl, state) {
    var anchor = ctx && ctx.anchor;
    if (!anchor || anchor.nodeType !== 1 || anchor.isConnected === false || !isVisible(anchor)) {
      return { status: 'unsafe' };
    }
    if (cardEl && (!cardEl.contains || !cardEl.contains(anchor))) return { status: 'unsafe' };
    if (state && isInsideOtherPddCard(anchor, cardEl, state)) return { status: 'unsafe' };
    if (!pddAnchorHasEmptyTarget(anchor)) return { status: 'unsafe' };
    var newUls = [];
    var desc = allElements(anchor);
    for (var i = 0; i < desc.length; i++) {
      var node = desc[i];
      if (node.tagName !== 'UL' || !isVisible(node)) continue;
      if (ctx.beforeVisibleUls.indexOf(node) !== -1) continue;
      newUls.push(node);
    }
    if (!newUls.length) return { status: 'none' };
    if (newUls.length > 1) return { status: 'ambiguous' };
    var ul = newUls[0];
    var outsideText = visibleTextExcluding(anchor, ul);
    if (!outsideText || !isPddExactMoreText(outsideText)) return { status: 'unsafe' };
    if (!isPddNestedChainSafe(ul, cardEl, platform, anchor, null)) return { status: 'unsafe' };
    if (!isPddNestedChainSafe(anchor, cardEl, platform, anchor, null)) return { status: 'unsafe' };
    var kids = ul.children || [];
    var exactLis = [];
    var mixedView = false;
    for (var k = 0; k < kids.length; k++) {
      var kid = kids[k];
      if (!kid || kid.nodeType !== 1 || kid.tagName !== 'LI' || !isVisible(kid)) continue;
      var line = textOf(kid);
      if (sc().isSafeDetailControlLabel(line) === '查看物流') exactLis.push(kid);
      else if (line.indexOf('查看物流') !== -1) mixedView = true;
    }
    if (mixedView) return { status: 'unsafe' };
    if (exactLis.length > 1) return { status: 'ambiguous' };
    if (exactLis.length === 1) {
      var li = exactLis[0];
      if (!li.parentElement || li.parentElement !== ul) return { status: 'unsafe' };
      if (cardEl && (!cardEl.contains || !cardEl.contains(li))) return { status: 'unsafe' };
      if (state && isInsideOtherPddCard(li, cardEl, state)) return { status: 'unsafe' };
      if (!validatePddNestedTargetLi(li, platform, anchor)) return { status: 'unsafe' };
      if (!isPddNestedChainSafe(li, cardEl, platform, anchor, li)) return { status: 'unsafe' };
      var extraExact = allElements(ul);
      for (var e = 0; e < extraExact.length; e++) {
        var extra = extraExact[e];
        if (!isVisible(extra)) continue;
        if (extra === li || (typeof li.contains === 'function' && li.contains(extra))) continue;
        if (safeDetailControlLabelOf(extra) === '查看物流') return { status: 'ambiguous' };
      }
      var clickTarget = choosePddNestedViewClickTarget(li);
      if (!clickTarget || clickTarget === anchor || clickTarget === ul) return { status: 'unsafe' };
      return { status: 'target', control: clickTarget, li: li, ul: ul };
    }
    if (textOf(ul).indexOf('查看物流') !== -1) return { status: 'unsafe' };
    return { status: 'waiting', sawMenu: true };
  }

  var HISTORY_FILTER_LABEL_RE = /(?:筛选条件?|订单筛选)\s*[:：]?\s*(?:(?:全部订单|全部|待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)[\s|\/·,，;；]*[（(]?\d*[）)]?\s*){1,}/g;
  var HISTORY_FILTER_BAR_RE = /(?:全部订单|全部)(?:[\s|\/·,，;；]*[（(]\d+[）)]|[\s|\/·,，;；]*\d+)?(?:[\s|\/·,，;；]*(?:待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)(?:[\s|\/·,，;；]*[（(]\d+[）)]|[\s|\/·,，;；]*\d+)?){2,}/g;
  var HISTORY_FILTER_NAV_CLUSTER_RE = /(?:(?:待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)[\s|\/·,，;；]*(?:[（(]\d+[）)]|\d+)?[\s|\/·,，;；]*){3,}/g;
  var HISTORY_AFTER_SALES_NOISE_RE = /(?:(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?(?:售后服务|售后申请|售后进度|售后记录|售后详情|售后)(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?|(?:申请|已关闭|关闭|已取消|取消|已完成|完成|成功|处理中|中)?(?:退款申请|退货申请|退款|退货|运费险|价保)(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?)/g;
  var HISTORY_ACTION_STATUS_NOISE_RE = /(?:取消订单|关闭订单|申请取消|取消申请|申请售后|删除订单|再次购买)/g;
  var HISTORY_REFUND_TERMINAL_RE = /(?:退款成功|退款完成|退款已成功|已退款成功|已退款)/;

  function stripHistoryStatusNoise(text) {
    return String(text || '')
      .replace(HISTORY_FILTER_LABEL_RE, ' ')
      .replace(HISTORY_FILTER_BAR_RE, ' ')
      .replace(HISTORY_FILTER_NAV_CLUSTER_RE, ' ')
      .replace(HISTORY_AFTER_SALES_NOISE_RE, ' ')
      .replace(HISTORY_ACTION_STATUS_NOISE_RE, ' ');
  }

  var PDD_EXCLUDED_HISTORY_RE = /(?:退款成功|退款完成|退款已成功|已退款成功|已退款|待收货|待确认收货|等待收货|待签收|待发货|等待发货|未发货|待出库|待付款|等待付款|待支付|未付款|等待支付|交易关闭|订单关闭|已关闭|关闭交易|已取消|交易取消|订单取消|取消成功)/;

  function isPddReviewHistoryText(text) {
    var raw = String(text || '');
    if (HISTORY_REFUND_TERMINAL_RE.test(raw)) return false;
    var s = stripHistoryStatusNoise(raw);
    // 真实拼多多卡片常见“已评价/待评价 实付 更多 申请退款 再次拼单”，
    // 不一定带“×1/1件”数量标记；精确“更多”入口仍由 isPddMoreControl 严格校验。
    if (PDD_EXCLUDED_HISTORY_RE.test(s)) return false;
    if (!/(?:待评价|已评价|已拼单|已拼成|拼单成功|拼成成功|交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已签收成功|已收货|已确认收货|确认收货成功)/.test(s)) return false;
    if (!/实付/.test(raw) && !hasProductOrAmountEvidence(raw)) return false;
    return true;
  }

  var JD_DELIVERED_PHRASE_RE = /(?:您的)?订单已送达(?:至\s*【)?/g;
  var JD_SUMMARY_PHRASE_RE = /(?:您的)?订单(?:已送达至\s*【|已送达|已运输至|(?:已|正在)?(?:运输中|配送中|派送中))|(?:^|[\s:：,，。;；])(?:(?:正在)?(?:运输中|配送中|派送中)|已送达至\s*【)/;
  var JD_SUMMARY_OTHER_FIELD_RE = /(?:订单编号|订单号|交易号|实付|应付|合计|总计|店铺|商品|下单时间|收货人|收件人|收货地址|联系电话|手机号)/;
  // 京东拆单子单：仅接受“子单号：”+15 或 16 位数字，用于把父单拆出的两行分别识别为独立子单。
  var JD_SUBORDER_ID_RE = /(?:子单号|子订单号|子订单编号)\s*[:：#：]?\s*(\d{15,16})(?!\d)/g;
  // “取消订单”可能是已完成/待收货卡片上的正常操作按钮，不能凭按钮文案排除整卡；
  // 只有卡片状态本身（已取消/订单取消/交易取消/交易关闭等）才排除。
  var JD_EXCLUDED_HISTORY_RE = /(?:已取消|订单取消|交易取消|取消成功|交易关闭|订单关闭|已关闭|关闭交易|待付款|等待付款|待支付|未付款|等待支付|待发货|等待发货|未发货|待出库|待收货|待确认收货|等待收货|待签收|退款成功|退款完成|已退款成功|已退款)/;
  var JD_CANCEL_STATUS_RE = /(?:已取消|订单取消|交易取消|取消成功|交易关闭|订单关闭|已关闭|关闭交易|退款成功|退款完成|已退款成功|已退款)/;

  function isJdCancelledCardText(text) {
    var raw = String(text || '');
    if (HISTORY_REFUND_TERMINAL_RE.test(raw)) return true;
    var s = stripHistoryStatusNoise(raw);
    return JD_CANCEL_STATUS_RE.test(s);
  }

  function isJdSummaryCardText(text) {
    var s = String(text || '');
    if (!s || !JD_SUMMARY_PHRASE_RE.test(s)) return false;
    if (isJdCancelledCardText(s)) return false;
    return /(?:订单|收货人|收件人|货号|物流|快递|配送)/.test(s);
  }

  function isJdDeliveredHistoryText(text) {
    var s = String(text || '');
    if (!s) return false;
    if (isJdCancelledCardText(s)) return false;
    if (JD_EXCLUDED_HISTORY_RE.test(stripHistoryStatusNoise(s))) return false;
    if (!/(?:您的订单已送达至\s*【|订单已送达|已送达至\s*【)/.test(s)) return false;
    return /(?:订单|收货人|收件人|货号)/.test(s);
  }

  function countTextMatches(text, re) {
    var m;
    var n = 0;
    re.lastIndex = 0;
    while ((m = re.exec(String(text || ''))) !== null) {
      n++;
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return n;
  }

  function isJdDeliveredRowElement(el) {
    if (!el || el.nodeType !== 1) return false;
    var text = textOf(el);
    if (!isJdDeliveredHistoryText(text) || text.length > MAX_CARD_TEXT) return false;
    return countTextMatches(text, JD_DELIVERED_PHRASE_RE) === 1;
  }

  function findJdDeliveredRowForControl(el) {
    var cur = el && el.parentElement ? el.parentElement : null;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 14) {
      if (isJdDeliveredRowElement(cur)) return cur;
      if (/^(?:BODY|MAIN|HTML)$/.test(cur.tagName)) break;
      cur = cur.parentElement;
    }
    return null;
  }

  function jdOrderDetailLabel(text) {
    var raw = sc().oneLine(text);
    if (!raw || sc().isDangerousControlText(raw)) return '';
    if (/发票|退款|售后|物流|快递|运单|评价|晒单|打印|提交|删除|取消|支付|付款|确认收货|再次购买/.test(raw)) return '';
    var normalized = sc().compactLabel(sc().normalizeControlLabel(raw));
    if (normalized !== '订单详情') return '';
    return '订单详情';
  }

  function jdOrderDetailLabelOf(el) {
    if (!el || el.nodeType !== 1) return '';
    var raw = textOf(el);
    if (raw) {
      var lbl = jdOrderDetailLabel(raw);
      if (lbl) return lbl;
      if (!isDecorativeGlyphText(raw)) return '';
    }
    if (el.getAttribute) {
      var aria = sc().oneLine(el.getAttribute('aria-label') || '');
      var title = sc().oneLine(el.getAttribute('title') || '');
      if (aria && jdOrderDetailLabel(aria)) return '订单详情';
      if (title && jdOrderDetailLabel(title)) return '订单详情';
    }
    return '';
  }

  function isJdTargetDescendantsSafe(el, platform) {
    var descendants = allElements(el);
    for (var i = 0; i < descendants.length; i++) {
      var node = descendants[i];
      if (!isVisible(node)) continue;
      if (node.tagName === 'FORM' || isSubmitLikeControl(node)) return false;
      if (node.tagName === 'A') {
        var href = node.getAttribute ? String(node.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = node.getAttribute ? String(node.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(node, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = node.getAttribute ? (node.getAttribute('role') || '') : '';
      var nativeInteractive = node.tagName === 'BUTTON' || node.tagName === 'A' || role === 'button' || role === 'link';
      if (nativeInteractive && sc().isDangerousControlText(textOf(node))) return false;
    }
    return true;
  }

  function isJdOrderDetailControl(el, platform, cardEl, options) {
    var opts = options || {};
    if (platform !== 'jd' || !el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    if (isInsideForm(el)) return false;
    if (!jdOrderDetailLabelOf(el)) return false;
    var ownLabel = controlLabel(el);
    if (ownLabel && sc().isDangerousControlText(ownLabel)) return false;
    if (el.tagName === 'A') {
      var selfHref = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (!selfHref || selfHref.charAt(0) === '#' || isBenignNoOpHref(selfHref)) {
        if (!isSpaClickable(el, platform)) return false;
      } else if (!sc().resolveTrustedDetailUrl(platform, selfHref, pageHref())) {
        return false;
      }
    } else if (!isSpaClickable(el, platform)) {
      return false;
    }
    if (!isJdTargetDescendantsSafe(el, platform)) return false;
    if (cardEl) {
      if (!cardEl.contains || !cardEl.contains(el)) return false;
      var cardText = textOf(cardEl);
      if (opts.summaryContext) {
        if (!isJdSummaryCardText(cardText) || isJdCancelledCardText(cardText)) return false;
      } else if (!isJdDeliveredHistoryText(cardText)) {
        return false;
      }
    } else if (opts.summaryContext) {
      if (!findJdDeliveredRowForControl(el)) return false;
    } else if (!findJdDeliveredRowForControl(el)) {
      return false;
    }
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 14) {
      if (cur.tagName === 'FORM') return false;
      if (cur !== el && (isSubmitLikeControl(cur) || isDisabled(cur))) return false;
      if (cur !== el && cur.tagName === 'A') {
        var href = cur.getAttribute ? String(cur.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(cur, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      var interactive = cur === el || cur.tagName === 'BUTTON' || cur.tagName === 'A' ||
        role === 'button' || role === 'link';
      if (interactive && sc().isDangerousControlText(textOf(cur))) return false;
      if (cardEl && cur === cardEl) break;
      if (!cardEl && cur.tagName === 'BODY') break;
      if (cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return true;
  }

  function findJdOrderDetailSpaControlsIn(scope, platform, options) {
    if (platform !== 'jd' || !scope) return [];
    var opts = options || {};
    var cardEl = opts.cardEl || null;
    var controlOptions = { summaryContext: opts.summaryContext === true };
    var nodes = [];
    if (scope.nodeType === 1) nodes.push(scope);
    var descendants = allElements(scope);
    for (var i = 0; i < descendants.length; i++) nodes.push(descendants[i]);
    var matches = [];
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (!isVisible(node)) continue;
      if (!jdOrderDetailLabelOf(node)) continue;
      if (cardEl && (!cardEl.contains || !cardEl.contains(node))) continue;
      // 真实“订单详情”文案位于可点击父 group/button 内并伴随图标字形：
      // 只要父级可见文案仍精确等价于“订单详情”，优先点击该可点击父级。
      var target = node;
      var parent = node.parentElement;
      var climb = 0;
      while (parent && parent.nodeType === 1 && climb++ < 6) {
        if (cardEl && parent === cardEl) break;
        if (!cardEl && /^(?:BODY|HTML)$/.test(parent.tagName)) break;
        if (/^(?:HTML|HEAD|BODY|MAIN|FORM|TABLE|TBODY|TR|TD|TH)$/.test(parent.tagName)) break;
        if (isSubmitLikeControl(parent) || isDisabled(parent) || !isVisible(parent)) break;
        if (!jdOrderDetailLabelOf(parent)) break;
        target = parent;
        parent = parent.parentElement;
      }
      if (cardEl && (!cardEl.contains || !cardEl.contains(target))) continue;
      if (matches.indexOf(target) !== -1) continue;
      if (!isJdOrderDetailControl(target, platform, cardEl, controlOptions)) continue;
      matches.push(target);
    }
    return matches.map(function (el) { return { el: el, label: '订单详情' }; });
  }

  function extractJdSuborderIds(text) {
    var s = String(text || '');
    var seen = {};
    var out = [];
    var m;
    JD_SUBORDER_ID_RE.lastIndex = 0;
    while ((m = JD_SUBORDER_ID_RE.exec(s)) !== null) {
      var id = String(m[1] || '');
      if (id && !seen[id]) {
        seen[id] = true;
        out.push(id);
      }
      if (m.index === JD_SUBORDER_ID_RE.lastIndex) JD_SUBORDER_ID_RE.lastIndex++;
    }
    return out;
  }

  function isJdTableHeaderElement(el, stopEl) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 16) {
      if (/^(?:THEAD|TH)$/.test(cur.tagName)) return true;
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      if (/^(?:columnheader|rowheader)$/i.test(role)) return true;
      var info = elementIdentityText(cur);
      if (/(?:^|[\s_-])(?:thead|table-head|table-header|table_header|list-head|list-header|list_header|col-head|column-head|header-row|row-header)(?:$|[\s_-])/i.test(info.all)) return true;
      if (cur.tagName === 'TR') {
        var cells = cur.children || [];
        var hasTh = false;
        var hasTd = false;
        for (var ci = 0; ci < cells.length; ci++) {
          if (!isVisible(cells[ci])) continue;
          if (cells[ci].tagName === 'TH') hasTh = true;
          else if (cells[ci].tagName === 'TD') hasTd = true;
        }
        if (hasTh && !hasTd) return true;
      }
      if (stopEl && cur === stopEl) break;
      if (/^(?:TABLE|BODY|HTML)$/.test(cur.tagName)) break;
      cur = cur.parentElement;
    }
    return false;
  }

  // 拆单子单行：包含且仅包含一个“子单号：”+15 或 16 位数字，带已完成/送达摘要等子单完整信息。
  // 父单容器含两个子单号（或含“拆单详情”），因此不会被子单识别命中。
  function isJdSplitSuborderRowElement(el) {
    if (!el || el.nodeType !== 1 || !isVisible(el)) return false;
    if (isSkippedRegion(el) || isNavigationOrFilterNode(el) || isActionBarLikeElement(el)) return false;
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|THEAD|UL|OL|NAV|HEADER|FOOTER)$/.test(el.tagName)) return false;
    var text = textOf(el);
    if (!text || text.length > MAX_CARD_TEXT) return false;
    var ids = extractJdSuborderIds(text);
    if (ids.length !== 1) return false;
    if (/拆单详情/.test(text)) return false;
    if (isJdCancelledCardText(text)) return false;
    if (!isJdDeliveredHistoryText(text)) return false;
    return true;
  }

  function collectJdSplitSuborderCards(platform) {
    if (platform !== 'jd') return [];
    var all = allElements(doc());
    var candidates = [];
    for (var i = 0; i < all.length; i++) {
      if (!isJdSplitSuborderRowElement(all[i])) continue;
      candidates.push(all[i]);
    }
    if (!candidates.length) return [];
    var outer = [];
    for (var j = 0; j < candidates.length; j++) {
      var cand = candidates[j];
      var containedByOther = false;
      for (var k = 0; k < candidates.length; k++) {
        if (k === j) continue;
        var other = candidates[k];
        if (other !== cand && typeof other.contains === 'function' && other.contains(cand)) {
          containedByOther = true;
          break;
        }
      }
      if (!containedByOther) outer.push({ el: cand, text: textOf(cand), source: 'control' });
    }
    return sortByDomOrder(outer, function (x) { return x.el; }, doc());
  }

  function isJdSplitParentOrHeaderCard(el, text) {
    if (!el || el.nodeType !== 1) return true;
    var s = String(text || '');
    if (isJdTableHeaderElement(el, null)) return true;
    var ids = extractJdSuborderIds(s);
    if (ids.length >= 2) return true;
    if (!ids.length) {
      if (/拆单详情/.test(s)) return true;
      var info = elementIdentityText(el);
      if (/(?:^|[\s_-])(?:header|thead|table-head|table-header|table_header|list-head|list-header|list_header|col-head|column-head)(?:$|[\s_-])/i.test(info.all) &&
        !isJdDeliveredHistoryText(s) && !isJdSummaryCardText(s)) return true;
      var realSignal = hasHistoryStatusEvidence(s) || hasOrderIdentityEvidence(s) ||
        isJdDeliveredHistoryText(s) || isJdSummaryCardText(s) || hasStrongLogisticsText(s) ||
        /(?:实付款?|应付(?:款)?|合计|总计|收货人|收件人|收货地址|收件信息)/.test(s);
      if (!realSignal && /订单详情/.test(s)) return true;
    }
    return false;
  }

  function reconcileJdSplitCards(platform, rawCards) {
    if (platform !== 'jd') return rawCards;
    var splitCards = collectJdSplitSuborderCards(platform);
    if (!splitCards.length) return rawCards;
    var splitEls = [];
    for (var si = 0; si < splitCards.length; si++) splitEls.push(splitCards[si].el);
    var kept = [];
    var raw = Array.isArray(rawCards) ? rawCards : [];
    for (var i = 0; i < raw.length; i++) {
      var card = raw[i];
      if (!card || !card.el) continue;
      var el = card.el;
      if (splitEls.indexOf(el) !== -1) continue;
      var drop = false;
      for (var s = 0; s < splitEls.length; s++) {
        var splitEl = splitEls[s];
        if (typeof el.contains === 'function' && el.contains(splitEl)) { drop = true; break; }
        if (typeof splitEl.contains === 'function' && splitEl.contains(el)) { drop = true; break; }
      }
      if (drop) continue;
      var text = typeof card.text === 'string' ? card.text : textOf(el);
      if (isJdSplitParentOrHeaderCard(el, text)) continue;
      // 拆单表头也有“订单详情”。只保留有订单身份或真实物流信息的独立行。
      if (!extractJdSuborderIds(text).length && !isJdSummaryCardText(text) &&
          !isJdDeliveredHistoryText(text) && !findTrustedDetailAnchorsIn(el, platform).length &&
          (!/(?:订单号|订单编号)\s*[:：]?\s*[A-Za-z0-9-]{6,}/.test(text) ||
           /物流信息[\s\S]{0,24}操作|近\s*\d+\s*个?月订单/.test(text))) continue;
      if (!kept.some(function (x) { return x.el === el; })) kept.push(card);
    }
    var merged = splitCards.concat(kept);
    return sortByDomOrder(merged, function (x) { return x.el; }, doc());
  }

  function jdOrderDetailButtonRoot(leaf, rowEl) {
    var cur = leaf;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 8) {
      var parent = cur.parentElement;
      if (!parent || parent === rowEl || !isVisible(parent)) break;
      if (!jdOrderDetailLabelOf(parent)) break;
      if (isJdTableHeaderElement(parent, rowEl)) break;
      cur = parent;
    }
    return cur;
  }

  function isJdIndependentDetailLeaf(leaf, rowEl, platform) {
    if (!leaf || !rowEl || !rowEl.contains || !rowEl.contains(leaf)) return false;
    var root = jdOrderDetailButtonRoot(leaf, rowEl);
    if (!root) return false;
    var rootText = textOf(root);
    if (!rootText || JD_SUMMARY_PHRASE_RE.test(rootText)) return false;
    if (/拆单详情|立即购买/.test(rootText)) return false;
    var desc = allElements(root);
    for (var i = 0; i < desc.length; i++) {
      if (isJdLogisticsImage(desc[i])) return false;
    }
    return true;
  }

  // 拆单子单内唯一天然文字“订单详情”按钮：返回最内层文字节点，真实点击由文字冒泡到外层 group。
  function findJdSplitOrderDetailControl(rowEl, platform) {
    if (!rowEl || rowEl.nodeType !== 1) return { status: 'none' };
    var nodes = [];
    var descendants = allElements(rowEl);
    for (var i = 0; i < descendants.length; i++) nodes.push(descendants[i]);
    var matches = [];
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (!isVisible(node)) continue;
      if (isJdTableHeaderElement(node, rowEl)) continue;
      var raw = textOf(node);
      if (raw && /拆单/.test(raw)) continue;
      if (!jdOrderDetailLabelOf(node)) continue;
      matches.push(node);
    }
    if (!matches.length) return { status: 'none' };
    var leaves = leafOnlyElements(matches);
    var valid = [];
    for (var k = 0; k < leaves.length; k++) {
      var leaf = leaves[k];
      if (!isJdOrderDetailControl(leaf, platform, rowEl, {})) continue;
      if (!isJdIndependentDetailLeaf(leaf, rowEl, platform)) continue;
      if (valid.indexOf(leaf) === -1) valid.push(leaf);
    }
    if (!valid.length) return { status: 'none' };
    if (valid.length > 1) return { status: 'ambiguous' };
    return { status: 'target', el: valid[0] };
  }

  function buildJdSplitCardDescriptors(cardEl, jdSummaryInfo, platform) {
    var out = [];
    // 可信直链始终优先：不因拆单而退化为模拟点击。
    if (jdSummaryInfo && jdSummaryInfo.valid && jdSummaryInfo.detailUrl) {
      out.push({
        detail: { kind: 'href', url: jdSummaryInfo.detailUrl },
        anchorKey: jdSummaryInfo.detailUrl,
        entryMode: 'jdSummary'
      });
      return out;
    }
    var anchors = findTrustedDetailAnchorsIn(cardEl, platform);
    if (anchors.length) {
      for (var ai = 0; ai < anchors.length; ai++) {
        out.push({ detail: { kind: 'href', url: anchors[ai].url }, anchorKey: anchors[ai].url });
      }
      return out;
    }
    var detailInfo = findJdSplitOrderDetailControl(cardEl, platform);
    if (detailInfo.status === 'target') {
      out.push({
        detail: { kind: 'spa', label: '订单详情' },
        spaControl: detailInfo.el,
        spaControlIndex: 0,
        spaLabel: '订单详情',
        entryMode: 'jdOrderDetail'
      });
      return out;
    }
    if (detailInfo.status === 'ambiguous') return out;
    if (jdSummaryInfo && jdSummaryInfo.valid) {
      out.push({
        detail: { kind: 'spa', label: '物流摘要' },
        spaControl: jdSummaryInfo.control,
        spaTextHost: jdSummaryInfo.textHost || null,
        spaImage: jdSummaryInfo.image || null,
        spaControlIndex: 0,
        spaLabel: '物流摘要',
        entryMode: 'jdSummary'
      });
    }
    return out;
  }

  function jdAccessibleNameOf(el) {
    if (!el || !el.getAttribute) return '';
    var parts = [];
    var aria = el.getAttribute('aria-label') || '';
    var title = el.getAttribute('title') || '';
    var alt = el.getAttribute('alt') || '';
    if (aria) parts.push(aria);
    if (title) parts.push(title);
    if (alt) parts.push(alt);
    return sc().oneLine(parts.join(' '));
  }

  function isJdImageElement(el) {
    if (!el || el.nodeType !== 1 || !isVisible(el)) return false;
    var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    return el.tagName === 'IMG' || role.toLowerCase() === 'img';
  }

  function isJdLogisticsImage(el) {
    if (!isJdImageElement(el)) return false;
    return /物流/.test(jdAccessibleNameOf(el));
  }

  function isInsideJdSummarySkippedRegion(el, cardEl) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 12) {
      if (/^(?:NAV|HEADER|FOOTER|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|OPTION)$/.test(cur.tagName)) return true;
      if (cur === cardEl) break;
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      if (/^(?:navigation|menubar|menu|tablist|tab|toolbar)$/i.test(role)) return true;
      var cls = (cur.className || '') + ' ' + (cur.id || '') + ' ' +
        (cur.getAttribute ? ((cur.getAttribute('class') || '') + ' ' + (cur.getAttribute('id') || '')) : '');
      if (/(?:^|[\s_-])(?:nav|navbar|menu|tab|tabs|filter|filters|sort|pagination|pager|breadcrumb|toolbar|actions?|operate)(?:$|[\s_-])/i.test(cls)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function nearestCommonAncestor(a, b) {
    if (!a || !b) return null;
    var seen = [];
    var cur = a;
    var guard = 0;
    while (cur && guard++ < 100) { seen.push(cur); cur = cur.parentElement; }
    cur = b;
    guard = 0;
    while (cur && guard++ < 100) {
      if (seen.indexOf(cur) !== -1) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function hasComputedPointerCursor(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.style && el.style.cursor === 'pointer') return true;
    try {
      var w = win();
      if (w && typeof w.getComputedStyle === 'function') {
        var cs = w.getComputedStyle(el);
        if (cs && cs.cursor === 'pointer') return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function isJdSummaryGroupUnsafe(group, platform) {
    if (!group || group.nodeType !== 1) return true;
    if (isInsideForm(group) || isSubmitLikeControl(group)) return true;
    if (!isJdTargetDescendantsSafe(group, platform)) return true;
    if (sc().isDangerousControlText(textOf(group))) return true;
    var selfOnclick = group.getAttribute ? String(group.getAttribute('onclick') || '') : '';
    if (selfOnclick) {
      if (scriptHasDangerousAction(selfOnclick)) return true;
      var targets = inlineLocationTargets(group, pageHref());
      for (var it = 0; it < targets.length; it++) {
        if (!sc().resolveTrustedDetailUrl(platform, targets[it], pageHref())) return true;
      }
      if (onclickNavigationUnsafe(selfOnclick, targets)) return true;
    }
    if (!isSafeSpaAncestorChain(group, platform)) return true;
    return false;
  }

  function hasVisibleDescendantElement(el) {
    if (!el || el.nodeType !== 1) return false;
    var desc = allElements(el);
    for (var i = 0; i < desc.length; i++) {
      if (isVisible(desc[i])) return true;
    }
    return false;
  }

  function findJdSummaryTrustedHref(groupEl, cardEl, platform) {
    if (platform !== 'jd' || !groupEl || groupEl.nodeType !== 1) return '';
    var hrefBase = pageHref();
    function resolveFromEl(el) {
      if (!el || el.nodeType !== 1) return '';
      if (el.tagName === 'A' && el.getAttribute) {
        var rawHref = String(el.getAttribute('href') || '').trim();
        if (rawHref && rawHref.charAt(0) !== '#' && !isBenignNoOpHref(rawHref)) {
          var resolved = sc().resolveTrustedDetailUrl(platform, rawHref, hrefBase);
          if (resolved) return resolved;
        }
      }
      var targets = inlineLocationTargets(el, hrefBase);
      if (targets.length === 1) {
        var r2 = sc().resolveTrustedDetailUrl(platform, targets[0], hrefBase);
        if (r2) return r2;
      }
      return '';
    }
    var selfUrl = resolveFromEl(groupEl);
    if (selfUrl) return selfUrl;
    var anc = groupEl.parentElement;
    var guard = 0;
    while (anc && anc.nodeType === 1 && anc !== cardEl && guard++ < 12) {
      if (/^(?:BODY|HTML|MAIN|TABLE|TBODY|UL|OL|NAV|HEADER|FOOTER)$/.test(anc.tagName)) break;
      var ancUrl = resolveFromEl(anc);
      if (ancUrl) return ancUrl;
      anc = anc.parentElement;
    }
    var desc = allElements(groupEl);
    var urls = [];
    for (var i = 0; i < desc.length; i++) {
      var node = desc[i];
      if (!isVisible(node) && !(node.tagName === 'A' && hasVisibleDescendantElement(node))) continue;
      var u = resolveFromEl(node);
      if (u && urls.indexOf(u) === -1) urls.push(u);
    }
    return urls.length === 1 ? urls[0] : '';
  }

  function isJdSummaryGroupClickable(el, platform, options) {
    var opts = options || {};
    if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    if (isInsideForm(el)) return false;
    if (/^(?:BODY|HTML|MAIN|TABLE|TBODY|UL|OL|NAV|HEADER|FOOTER)$/.test(el.tagName)) return false;
    if (el.tagName === 'A') {
      var aHref = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (aHref && aHref.charAt(0) !== '#' && !isBenignNoOpHref(aHref)) {
        return !!sc().resolveTrustedDetailUrl(platform, aHref, pageHref()) && !isJdSummaryGroupUnsafe(el, platform);
      }
    }
    var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    var cls = (el.className || '') + ' ' + (el.id || '') + ' ' +
      (el.getAttribute ? ((el.getAttribute('class') || '') + ' ' + (el.getAttribute('id') || '')) : '');
    var onclick = el.getAttribute ? (el.getAttribute('onclick') || '') : '';
    var tabindex = el.getAttribute ? el.getAttribute('tabindex') : null;
    var clickable = el.tagName === 'BUTTON' || el.tagName === 'A' ||
      role === 'button' || role === 'link' || !!onclick || tabindex !== null ||
      /(?:clickable|btn|button|link|action|operate|detail|summary|logistics|track|delivery|pointer)/i.test(cls) ||
      hasComputedPointerCursor(el);
    if (!clickable && opts.allowAnonymousGroup === true && /^(?:DIV|SPAN|LI|P|SECTION|ARTICLE)$/.test(el.tagName)) {
      clickable = true;
    }
    if (!clickable) return false;
    return isSpaClickable(el, platform);
  }

  // 京东列表“物流图标 + 送达/运输文案”摘要入口的安全定位与核验。
  // 只返回通过全部条件且全卡唯一的真实 Group；不在卡片外/导航/取消卡/操作栏中启用。
  function inspectJdSummaryCard(cardEl, platform) {
    var empty = { valid: false, control: null, textFound: false, iconFound: false, newStyle: false, cardEl: cardEl || null, rejectReason: '' };
    if (platform !== 'jd' || !cardEl || cardEl.nodeType !== 1 || !isVisible(cardEl)) return empty;
    if (isSkippedRegion(cardEl) || isNavigationOrFilterNode(cardEl)) return empty;
    if (/^(?:HTML|BODY|MAIN|NAV|HEADER|FOOTER|TABLE|UL|OL)$/.test(cardEl.tagName)) return empty;
    var cardInfo = elementIdentityText(cardEl);
    if (/(?:^|[\s_-])(?:actions?|operations?|toolbar|footer|buttons?)(?:$|[\s_-])/i.test(cardInfo.all) &&
      !isOrderLevelContainer(cardEl) && !isHistoryOrderContainer(cardEl)) return empty;
    var cardText = textOf(cardEl);
    if (!cardText || cardText.length > MAX_CARD_TEXT) return empty;
    var summaryPhrase = JD_SUMMARY_PHRASE_RE.test(cardText);
    if (!summaryPhrase) return empty;
    if (!isJdSummaryCardText(cardText) || isJdCancelledCardText(cardText)) return empty;

    var descendants = allElements(cardEl);
    var hosts = [];
    for (var i = 0; i < descendants.length; i++) {
      var node = descendants[i];
      if (!node || node.nodeType !== 1 || !isVisible(node)) continue;
      if (/^(?:IMG|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|OPTION|INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) continue;
      if (isInsideJdSummarySkippedRegion(node, cardEl)) continue;
      var t = textOf(node);
      if (!t || t.length > 400 || !JD_SUMMARY_PHRASE_RE.test(t)) continue;
      if (t.indexOf('订单详情') !== -1 || JD_SUMMARY_OTHER_FIELD_RE.test(t)) continue;
      // 只保留最内层匹配节点，避免“Group > Text”同时成为两个候选。
      var hasInner = false;
      for (var h = 0; h < descendants.length; h++) {
        if (h === i) continue;
        var inner = descendants[h];
        if (!inner || inner.nodeType !== 1 || !isVisible(inner)) continue;
        if (typeof node.contains === 'function' && node.contains(inner)) {
          var it = textOf(inner);
          if (it && it.length <= 400 && JD_SUMMARY_PHRASE_RE.test(it) && it.indexOf('订单详情') === -1 &&
            !JD_SUMMARY_OTHER_FIELD_RE.test(it) && !isInsideJdSummarySkippedRegion(inner, cardEl)) { hasInner = true; break; }
        }
      }
      if (!hasInner) hosts.push(node);
    }
    var cardLogImages = [];
    var hasAnyImage = false;
    for (var im = 0; im < descendants.length; im++) {
      var imgCand = descendants[im];
      if (!isJdImageElement(imgCand)) continue;
      hasAnyImage = true;
      if (!isJdLogisticsImage(imgCand)) continue;
      if (isInsideJdSummarySkippedRegion(imgCand, cardEl)) continue;
      cardLogImages.push(imgCand);
    }
    var textFound = hosts.length > 0;
    var iconFound = cardLogImages.length > 0;
    var hasClickableSummaryHost = false;
    var hasStyledSummaryHost = false;
    for (var ch = 0; ch < hosts.length && !hasClickableSummaryHost && !hasStyledSummaryHost; ch++) {
      var hcur = hosts[ch];
      var hguard = 0;
      while (hcur && hcur.nodeType === 1 && hcur !== cardEl && hguard++ < 8) {
        if (isJdSummaryGroupClickable(hcur, platform, { allowAnonymousGroup: false })) { hasClickableSummaryHost = true; break; }
        var hcls = (hcur.className || '') + ' ' + (hcur.id || '') + ' ' +
          (hcur.getAttribute ? ((hcur.getAttribute('class') || '') + ' ' + (hcur.getAttribute('id') || '') + ' ' +
            (hcur.getAttribute('aria-label') || '')) : '');
        if (/(?:summary|logistics|express|delivery|track|送达|物流)/i.test(hcls)) { hasStyledSummaryHost = true; break; }
        hcur = hcur.parentElement;
      }
    }
    var newStyle = textFound && (hasAnyImage || hasClickableSummaryHost || hasStyledSummaryHost || hosts.length > 1 || iconFound);
    if (!textFound) {
      return { valid: false, control: null, textFound: false, iconFound: iconFound, newStyle: newStyle, cardEl: cardEl, rejectReason: '' };
    }
    if (cardLogImages.length === 0) {
      return { valid: false, control: null, textFound: true, iconFound: false, newStyle: newStyle, cardEl: cardEl, rejectReason: 'noIcon' };
    }

    var orderDetails = findJdOrderDetailSpaControlsIn(cardEl, platform, {
      cardEl: cardEl,
      summaryContext: true
    });
    var candidates = [];
    var sawMultiImage = false;
    var sawUnsafe = false;
    var sawNoOrderDetail = false;
    var sawNotClickable = false;

    for (var hi = 0; hi < hosts.length; hi++) {
      var host = hosts[hi];
      for (var li = 0; li < cardLogImages.length; li++) {
        var img = cardLogImages[li];
        if (typeof img.contains === 'function' && img.contains(host)) continue;
        var lca = (typeof host.contains === 'function' && host.contains(img))
          ? host
          : nearestCommonAncestor(img, host);
        if (!lca || lca === cardEl || typeof cardEl.contains !== 'function' || !cardEl.contains(lca)) continue;
        if (isInsideJdSummarySkippedRegion(lca, cardEl)) continue;
        var lcaText = textOf(lca);
        if (!lcaText || lcaText.length > 400 || !JD_SUMMARY_PHRASE_RE.test(lcaText) ||
          lcaText.indexOf('订单详情') !== -1 || JD_SUMMARY_OTHER_FIELD_RE.test(lcaText)) continue;
        var lcaNorm = sc().oneLine(lcaText);
        var cur = lca;
        var climb = 0;
        var explicitMatch = null;
        var anonMatch = null;
        while (cur && cur.nodeType === 1 && cur !== cardEl && climb++ < 6) {
          if (/^(?:BODY|HTML|MAIN|TABLE|TBODY|UL|OL|NAV|HEADER|FOOTER)$/.test(cur.tagName)) break;
          if (isInsideJdSummarySkippedRegion(cur, cardEl)) break;
          var curText = textOf(cur);
          if (!curText || curText.length > 400 || !JD_SUMMARY_PHRASE_RE.test(curText) ||
            curText.indexOf('订单详情') !== -1 || JD_SUMMARY_OTHER_FIELD_RE.test(curText)) break;
          if (cur !== lca && sc().oneLine(curText) !== lcaNorm) break;
          var groupNodes = allElements(cur);
          var images = [];
          var logisticImages = [];
          for (var gi = 0; gi < groupNodes.length; gi++) {
            var imgNode = groupNodes[gi];
            if (!isJdImageElement(imgNode)) continue;
            images.push(imgNode);
            if (isJdLogisticsImage(imgNode)) logisticImages.push(imgNode);
          }
          // 明确“唯一 Image（可访问性名称含物流）”；多图、无图或错误图标都不启用。
          if (images.length !== 1 || logisticImages.length !== 1) {
            if (images.length > 1 || logisticImages.length > 1) sawMultiImage = true;
            break;
          }
          if (isJdSummaryGroupUnsafe(cur, platform)) {
            sawUnsafe = true;
            break;
          }
          // 同卡必须有独立、安全可用的“订单详情”控件。
          var hasSeparateOrderDetail = false;
          for (var od = 0; od < orderDetails.length; od++) {
            var detailEl = orderDetails[od].el;
            if (detailEl === cur || (typeof cur.contains === 'function' && cur.contains(detailEl)) ||
              (typeof detailEl.contains === 'function' && detailEl.contains(cur))) continue;
            hasSeparateOrderDetail = true;
            break;
          }
          if (!hasSeparateOrderDetail) {
            sawNoOrderDetail = true;
            cur = cur.parentElement;
            continue;
          }
          if (isJdSummaryGroupClickable(cur, platform, { allowAnonymousGroup: false })) {
            explicitMatch = { el: cur, image: logisticImages[0], textHost: host, explicit: true };
            break;
          }
          if (isJdSummaryGroupClickable(cur, platform, { allowAnonymousGroup: true })) {
            if (!anonMatch) anonMatch = { el: cur, image: logisticImages[0], textHost: host, explicit: false };
          } else {
            sawNotClickable = true;
          }
          cur = cur.parentElement;
        }
        var chosen = explicitMatch || anonMatch;
        if (chosen && !candidates.some(function (c) { return c.el === chosen.el; })) {
          candidates.push(chosen);
        }
      }
    }
    var multiDelivered = countTextMatches(cardText, JD_DELIVERED_PHRASE_RE) > 1;
    var valid = textFound && hosts.length === 1 && !multiDelivered && cardLogImages.length === 1 && candidates.length === 1;
    var rejectReason = '';
    if (!valid && textFound) {
      if (hosts.length > 1 || multiDelivered || candidates.length > 1) rejectReason = 'ambiguous';
      else if (sawMultiImage || cardLogImages.length > 1) rejectReason = 'multiImage';
      else if (sawUnsafe) rejectReason = 'unsafe';
      else if (sawNoOrderDetail) rejectReason = 'noSeparateOrderDetail';
      else if (sawNotClickable) rejectReason = 'notClickable';
      else if (cardLogImages.length === 0) rejectReason = 'noIcon';
      else rejectReason = 'notClickable';
    }
    var detailUrl = valid ? findJdSummaryTrustedHref(candidates[0].el, cardEl, platform) : '';
    var cardHasTrustedAnchor = valid
      ? findTrustedDetailAnchorsIn(cardEl, platform).some(function (a) { return /details\.jd\.com\/normal\/item\.action/i.test(a.url || ''); })
      : false;
    var cardAnyDetailsAnchor = false;
    var orderDetailHasAnchor = false;
    if (valid) {
      var allAnchors = [];
      if (cardEl.tagName === 'A') allAnchors.push(cardEl);
      try {
        var queried = cardEl.querySelectorAll ? cardEl.querySelectorAll('a') : [];
        for (var ai = 0; ai < queried.length; ai++) allAnchors.push(queried[ai]);
      } catch (eAllA) { /* ignore */ }
      for (var aj = 0; aj < allAnchors.length; aj++) {
        var aEl = allAnchors[aj];
        var rawA = aEl && aEl.getAttribute ? String(aEl.getAttribute('href') || '').trim() : '';
        if (rawA && /details\.jd\.com/i.test(rawA)) {
          cardAnyDetailsAnchor = true;
          break;
        }
      }
      function isNonEmptyActionHref(node) {
        if (!node || node.tagName !== 'A' || !node.getAttribute) return false;
        var h = String(node.getAttribute('href') || '').trim();
        return !!(h && h.charAt(0) !== '#' && !isBenignNoOpHref(h));
      }
      for (var odIdx = 0; odIdx < orderDetails.length && !orderDetailHasAnchor; odIdx++) {
        var odEl = orderDetails[odIdx].el;
        if (!odEl) continue;
        if (isNonEmptyActionHref(odEl)) { orderDetailHasAnchor = true; break; }
        var pAnc = odEl.parentElement;
        var pGuard = 0;
        while (pAnc && pAnc.nodeType === 1 && pAnc !== cardEl && pGuard++ < 3) {
          if (isNonEmptyActionHref(pAnc)) { orderDetailHasAnchor = true; break; }
          pAnc = pAnc.parentElement;
        }
        if (orderDetailHasAnchor) break;
        try {
          var odAnchors = odEl.querySelectorAll ? odEl.querySelectorAll('a') : [];
          for (var oa = 0; oa < odAnchors.length; oa++) {
            if (isNonEmptyActionHref(odAnchors[oa])) { orderDetailHasAnchor = true; break; }
          }
        } catch (eOdA) { /* ignore */ }
      }
    }
    return {
      valid: valid,
      control: valid ? candidates[0].el : null,
      textFound: textFound,
      iconFound: iconFound,
      newStyle: newStyle,
      cardEl: cardEl,
      rejectReason: rejectReason,
      detailUrl: detailUrl,
      explicit: valid ? !!candidates[0].explicit : false,
      textHost: valid ? (candidates[0].textHost || null) : null,
      image: valid ? (candidates[0].image || null) : null,
      cardHasTrustedAnchor: cardHasTrustedAnchor,
      cardAnyDetailsAnchor: cardAnyDetailsAnchor,
      orderDetailHasAnchor: orderDetailHasAnchor
    };
  }

  function findJdLogisticsSummaryControlsIn(scope, platform, options) {
    if (platform !== 'jd' || !scope) return [];
    var opts = options || {};
    var cardEl = opts.cardEl || null;
    if (cardEl) {
      var info = inspectJdSummaryCard(cardEl, platform);
      return info.valid ? [{ el: info.control, label: '物流摘要' }] : [];
    }
    var nodes = [];
    if (scope.nodeType === 1) nodes.push(scope);
    var descendants = allElements(scope);
    for (var i = 0; i < descendants.length; i++) nodes.push(descendants[i]);
    var checked = [];
    var out = [];

    function climbFromSeed(seed) {
      var cur = seed;
      var climb = 0;
      while (cur && cur.nodeType === 1 && climb++ < 16) {
        if (/^(?:HTML|BODY|MAIN|NAV|HEADER|FOOTER|TABLE|UL|OL)$/.test(cur.tagName)) break;
        if (isSkippedRegion(cur) || isActionBarLikeElement(cur) || isNavigationOrFilterNode(cur)) break;
        var curText = textOf(cur);
        if (curText) {
          if (countTextMatches(curText, JD_DELIVERED_PHRASE_RE) > 1 || countUniqueOrderIds(curText) > 1) break;
          if (curText.length <= MAX_CARD_TEXT && JD_SUMMARY_PHRASE_RE.test(curText) && /订单详情/.test(curText)) {
            if (checked.indexOf(cur) === -1) {
              checked.push(cur);
              var cardInfo = inspectJdSummaryCard(cur, platform);
              if (cardInfo.valid) {
                if (!out.some(function (x) { return x.el === cardInfo.control; })) {
                  out.push({ el: cardInfo.control, label: '物流摘要' });
                }
                break;
              }
            }
          }
        }
        cur = cur.parentElement;
      }
    }

    // 先从可见“物流”图标向上定位（支持匿名深层包装与 tr/tbody 单卡结构）。
    for (var imgIdx = 0; imgIdx < nodes.length; imgIdx++) {
      var imgNode = nodes[imgIdx];
      if (!isJdLogisticsImage(imgNode)) continue;
      if (isSkippedRegion(imgNode) || isInsideJdSummarySkippedRegion(imgNode, scope)) continue;
      climbFromSeed(imgNode);
    }
    // 次级回退：从命中送达/运输文案的节点向上寻找最近的真实订单卡。
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (!node || node.nodeType !== 1 || !isVisible(node) || isSkippedRegion(node)) continue;
      var t = '';
      try { t = node.innerText || node.textContent || ''; } catch (e) { t = ''; }
      if (!t || !JD_SUMMARY_PHRASE_RE.test(t)) continue;
      climbFromSeed(node);
    }
    return out;
  }

  function findJdLogisticsSummaryControl(cardEl, platform) {
    var list = findJdLogisticsSummaryControlsIn(cardEl, platform, { cardEl: cardEl });
    return list.length ? list[0].el : null;
  }

  // 轻量预判，供列表发现阶段使用，避免在大页面上对每个祖先做完整摘要子树核验。
  function isActionBarLikeElement(el) {
    if (!el || el.nodeType !== 1) return false;
    var cls = (el.className || '') + ' ' + (el.id || '') + ' ' +
      (el.getAttribute ? ((el.getAttribute('class') || '') + ' ' + (el.getAttribute('id') || '')) : '');
    if (!/(?:^|[\s_-])(?:actions?|operations?|operate|toolbar|buttons?|btn-group|control-bar|operation-bar)(?:$|[\s_-])/i.test(cls)) return false;
    return !/(?:order-item|order_item|order-card|order_card|trade-order-card|trade-order-main|package-item|package_card)/i.test(cls);
  }

  function hasJdSummarySurfaceHint(el, platform) {
    if (platform !== 'jd' || !el || el.nodeType !== 1 || !isVisible(el) || isSkippedRegion(el)) return false;
    if (isActionBarLikeElement(el) || isNavigationOrFilterNode(el)) return false;
    var text = textOf(el);
    if (!text || !JD_SUMMARY_PHRASE_RE.test(text) || !/订单详情/.test(text)) return false;
    if (isJdCancelledCardText(text)) return false;
    var found = false;
    var nodes = allElements(el);
    for (var i = 0; i < nodes.length; i++) {
      if (isJdLogisticsImage(nodes[i])) { found = true; break; }
    }
    return found;
  }

  function detailAnchorPriority(platform, url, label, rawText) {
    if (label) return 2;
    if (/(?:物流|跟踪|运单|快递|配送|快递单|物流单)/.test(rawText)) return 2;
    var parsed = sc().parseHttpsUrl(url);
    if (!parsed) return 1;
    if (platform === 'taobao' && (parsed.hostname === 'wuliu.taobao.com' ||
      parsed.hostname === 'market.m.taobao.com' ||
      /^\/(?:user\/logistics|\/?logistics\/|trace\/trace_detail\.htm$)/i.test(parsed.pathname))) return 2;
    if (platform === 'jd' && (parsed.hostname === 'wl.jd.com' || parsed.hostname === 'track.jd.com')) return 2;
    if (platform === 'pdd' && /^\/(?:goods_express|logistics)\.html$/i.test(parsed.pathname)) return 2;
    return 1;
  }

  function findTrustedDetailAnchorsIn(el, platform) {
    if (!el) return [];
    var anchors = [];
    if (el.tagName === 'A') anchors.push(el);
    try {
      var list = el.querySelectorAll ? el.querySelectorAll('a') : [];
      for (var i = 0; i < list.length; i++) anchors.push(list[i]);
    } catch (e) { /* ignore */ }
    var found = [];
    var seenUrl = {};
    for (var j = 0; j < anchors.length; j++) {
      var a = anchors[j];
      if (!isVisible(a)) continue;
      var label = safeDetailControlLabelOf(a);
      var rawText = textOf(a);
      if (rawText && sc().isDangerousControlText(rawText)) continue;
      if (platform === 'jd' && rawText && /发票/.test(rawText)) continue;
      var url = anchorDetailUrl(a, platform);
      if (!url || seenUrl[url]) continue;
      // URL 已通过同平台可信只读详情主机+路径校验；排除危险/支付/删除文案后，
      // 其余可信订单详情链接（含“订单详情/查看订单/…/跟踪/物流信息”）均可作为入口。
      seenUrl[url] = true;
      found.push({
        anchor: a, url: url, label: label || rawText || '物流详情',
        priority: detailAnchorPriority(platform, url, label, rawText)
      });
    }
    // 同一卡片同时有直达物流入口与仅订单详情入口时，优先直达物流，不重复绕行。
    var hasDirect = found.some(function (x) { return x.priority >= 2; });
    if (hasDirect) found = found.filter(function (x) { return x.priority >= 2; });
    return found.map(function (x) { return { anchor: x.anchor, url: x.url, label: x.label }; });
  }

  function findTrustedDetailAnchorIn(el, platform) {
    var list = findTrustedDetailAnchorsIn(el, platform);
    return list.length ? list[0] : null;
  }

  function hasDetailAccess(el, platform) {
    if (!el) return false;
    if (platform === 'taobao' && findTaobaoOfficialLogisticsEntry(el, platform)) return true;
    if (findTrustedDetailAnchorIn(el, platform)) return true;
    if (findSafeSpaControlIn(el, platform)) return true;
    if (platform === 'jd' && hasJdSummarySurfaceHint(el, platform)) return true;
    var st = getState();
    if (st && st.historyMode) {
      var txt = textOf(el);
      if (platform === 'pdd' && isPddReviewHistoryText(txt) && findPddMoreControlsIn(el, platform, el).length === 1) return true;
      if (platform === 'jd' && isJdDeliveredHistoryText(txt) && findJdOrderDetailSpaControlsIn(el, platform, { cardEl: el }).length > 0) return true;
    }
    return false;
  }

  function hasOrderContext(text) {
    return /(?:订单|商品|店铺|商家|合计|实付|待收货|待确认收货|收货人|包裹|运单|快递|物流|件数|数量|共\s*\d+\s*件|×\s*\d+|\d+\s*件)/.test(text);
  }
  function hasStrongLogisticsText(text) {
    return /(?:取件码|取货码|取件号|提货码|运单号|快递单号|物流单号|京东物流|配送|签收|驿站|快递柜|丰巢|待取件)/.test(text);
  }
  function hasDetailLabelText(text) {
    var scApi = sc();
    for (var i = 0; i < scApi.SAFE_DETAIL_LABELS.length; i++) {
      if (text.indexOf(scApi.SAFE_DETAIL_LABELS[i]) !== -1) return true;
    }
    return false;
  }

  function moduleExtractLabels(platform, field) {
    var scApi = sc();
    if (!scApi || typeof scApi.getModuleExtractLabels !== 'function') return [];
    try {
      var labels = scApi.getModuleExtractLabels(platform, field);
      return Array.isArray(labels) ? labels : [];
    } catch (e) { return []; }
  }

  function moduleExtractSelectors(platform, field) {
    var scApi = sc();
    if (!scApi || typeof scApi.getModuleExtractSelectors !== 'function') return [];
    var raw;
    try { raw = scApi.getModuleExtractSelectors(platform, field); } catch (e) { return []; }
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length && out.length < 12; i++) {
      var sel = raw[i];
      if (typeof sel !== 'string' || sel.length < 2 || sel.length > 64) continue;
      if (!/^[.#][A-Za-z][A-Za-z0-9_-]*$/.test(sel)) continue;
      if (out.indexOf(sel) === -1) out.push(sel);
    }
    return out;
  }

  function moduleDetailLabels(platform) {
    var out = [];
    var fields = ['pickupCodeLabels', 'pickupPlaceLabels'];
    for (var f = 0; f < fields.length; f++) {
      var labels = moduleExtractLabels(platform, fields[f]);
      for (var i = 0; i < labels.length; i++) {
        if (out.indexOf(labels[i]) === -1) out.push(labels[i]);
      }
    }
    return out;
  }

  function moduleAllDetailLabels(platform) {
    var out = [];
    var fields = ['pickupCodeLabels', 'pickupPlaceLabels', 'waybillLabels', 'carrierLabels'];
    for (var f = 0; f < fields.length; f++) {
      var labels = moduleExtractLabels(platform, fields[f]);
      for (var i = 0; i < labels.length; i++) {
        if (out.indexOf(labels[i]) === -1) out.push(labels[i]);
      }
    }
    return out;
  }

  function moduleLineHasAnyDetailLabel(platform, line) {
    var scApi = sc();
    var labels = moduleAllDetailLabels(platform);
    if (!labels.length || !scApi || typeof scApi.findModuleSuffixLabelMatches !== 'function') return false;
    try {
      return scApi.findModuleSuffixLabelMatches(String(line || ''), labels).length > 0;
    } catch (e) { return false; }
  }

  function isModuleLabelOnlyLine(platform, field, line) {
    var scApi = sc();
    var labels = moduleExtractLabels(platform, field);
    if (!labels.length || !scApi || typeof scApi.findModuleSuffixLabelMatches !== 'function') return false;
    try {
      var matches = scApi.findModuleSuffixLabelMatches(String(line || ''), labels);
      for (var i = 0; i < matches.length; i++) {
        if (matches[i] && matches[i].valueText === '') return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function collectModuleWaybillsFromText(text, platform, orderIds) {
    var scApi = sc();
    var labels = moduleExtractLabels(platform, 'waybillLabels');
    var out = [];
    if (!labels.length || !scApi || typeof scApi.findModuleSuffixLabelMatches !== 'function') return out;
    var matches;
    try { matches = scApi.findModuleSuffixLabelMatches(String(text || ''), labels); } catch (e) { matches = []; }
    if (!matches.length) return out;
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      if (!m) continue;
      var rawToken = '';
      var valueText = String(m.valueText || '').replace(/\s*复制(?:单号|运单号|取件码)?$/, '').trim();
      var vm = /^([A-Za-z0-9](?:[A-Za-z0-9 \t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])/.exec(valueText);
      if (vm) rawToken = vm[1];
      if (!rawToken && m.standalone) {
        for (var li = m.lineIndex + 1; li < lines.length; li++) {
          var next = scApi.oneLine(lines[li]).replace(/\s*复制(?:单号|运单号|取件码)?$/, '').trim();
          if (!next) continue;
          var nm = /^([A-Za-z0-9](?:[A-Za-z0-9 \t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])/.exec(next);
          if (nm) rawToken = nm[1];
          break;
        }
      }
      if (!rawToken) continue;
      var compact = rawToken.replace(/[ \t-]+/g, '').toUpperCase();
      var candidate = (compact && (!orderIds || !orderIds[compact]) && isValidCarrierWaybillToken(compact)) ? compact : '';
      if (!candidate) {
        var first = (rawToken.split(/[ \t]+/)[0] || '').replace(/[ \t-]+/g, '').toUpperCase();
        if (first && (!orderIds || !orderIds[first]) && isValidCarrierWaybillToken(first)) candidate = first;
      }
      if (candidate && out.indexOf(candidate) === -1) out.push(candidate);
    }
    return out;
  }

  function collectTextOrderIds(text) {
    var ids = {};
    var s = String(text || '');
    var m;
    HISTORY_ORDER_ID_RE.lastIndex = 0;
    while ((m = HISTORY_ORDER_ID_RE.exec(s)) !== null) {
      var id = String(m[1] || '').toUpperCase();
      if (id) ids[id] = true;
      if (m.index === HISTORY_ORDER_ID_RE.lastIndex) HISTORY_ORDER_ID_RE.lastIndex++;
    }
    return ids;
  }

  function queryModuleSectionElements(fromRoot, platform, field) {
    var selectors = moduleExtractSelectors(platform, field);
    if (!selectors.length) return [];
    var base = fromRoot || (doc() && doc().body) || doc();
    if (!base) return [];
    var seen = [];
    var cands = [];
    function consider(el) {
      if (!el || el.nodeType !== 1 || seen.indexOf(el) !== -1) return;
      seen.push(el);
      if (/^(?:HTML|HEAD|BODY)$/.test(el.tagName)) return;
      if (!isVisible(el) || isSkippedRegion(el)) return;
      if (isRecommendationLikeElement(el) || isNavigationOrFilterNode(el)) return;
      var text = rootText(el);
      if (!text || text.length < 6 || text.length > MAX_PAGE_TEXT) return;
      cands.push({ el: el, text: text });
    }
    if (base.nodeType === 1 && base.matches) {
      for (var s0 = 0; s0 < selectors.length; s0++) {
        try { if (base.matches(selectors[s0])) { consider(base); break; } } catch (e0) { /* ignore */ }
      }
    }
    for (var s = 0; s < selectors.length; s++) {
      var list;
      try { list = base.querySelectorAll(selectors[s]); } catch (e) { list = []; }
      for (var i = 0; i < list.length; i++) consider(list[i]);
    }
    if (!cands.length) return [];
    var sorted = cands.slice().sort(function (a, b) { return a.text.length - b.text.length; });
    var kept = [];
    for (var k = 0; k < sorted.length; k++) {
      var containsSmaller = false;
      for (var j = 0; j < k; j++) {
        if (typeof sorted[k].el.contains === 'function' && sorted[k].el.contains(sorted[j].el)) {
          containsSmaller = true;
          break;
        }
      }
      if (!containsSmaller) kept.push(sorted[k]);
    }
    return sortByDomOrder(kept, function (x) { return x.el; }, base);
  }

  function sanitizeScopedTraceText(rawText) {
    var src = normalizeHistoryTraceLineBreaks(String(rawText || '').replace(/\r\n?/g, '\n'));
    if (!src.trim()) return '';
    var lines = src.split('\n');
    var kept = [];
    for (var i = 0; i < lines.length; i++) {
      var line = sc().oneLine(lines[i]);
      if (!line) continue;
      if (TAOBAO_MARKET_RECIPIENT_LINE_RE.test(line)) continue;
      var isNoise = false;
      for (var n = 0; n < HISTORY_TRACE_TAIL_NOISE_RES.length; n++) {
        if (HISTORY_TRACE_TAIL_NOISE_RES[n].test(line)) { isNoise = true; break; }
      }
      if (isNoise) continue;
      line = line.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
      line = line.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d[*＊•·]{4,}\d{2,4}(?![A-Za-z0-9])/g, '$1 ');
      line = sc().oneLine(line);
      if (line) kept.push(line);
    }
    var cleaned = kept.join('\n').trim();
    if (!cleaned) return '';
    if (/(?:实付|实付款|应付|下单时间|店铺|商品|合计|总计|交易成功|确认收货|加入购物车|订单编号|订单号|交易号|全部订单|订单列表|我的订单|订单金额)/.test(cleaned)) return '';
    if (countTraceEvents(cleaned) < 1) return '';
    if (!HISTORY_TRACE_HEADER_RE.test(cleaned)) cleaned = '物流轨迹\n' + cleaned;
    return cleaned;
  }

  function combineDetailAndTraceTexts(detailEl, detailText, traceEls) {
    var out = String(detailText || '').trim();
    if (!Array.isArray(traceEls) || !traceEls.length) return out;
    for (var i = 0; i < traceEls.length; i++) {
      var tr = traceEls[i];
      if (!tr || !tr.el || !tr.text) continue;
      if (detailEl && (tr.el === detailEl ||
        (typeof detailEl.contains === 'function' && detailEl.contains(tr.el)) ||
        (typeof tr.el.contains === 'function' && tr.el.contains(detailEl)))) continue;
      var t = String(tr.text).trim();
      if (!t || (out && out.indexOf(t) !== -1)) continue;
      out = out ? (out + '\n' + t) : t;
    }
    return out;
  }

  function moduleLineHasPickupLabel(platform, line) {
    var scApi = sc();
    var labels = moduleDetailLabels(platform);
    if (!labels.length || !scApi || typeof scApi.findModuleSuffixLabelMatches !== 'function') return false;
    try {
      return scApi.findModuleSuffixLabelMatches(String(line || ''), labels).length > 0;
    } catch (e) { return false; }
  }

  function isModulePickupLabelOnlyLine(platform, line) {
    var scApi = sc();
    var labels = moduleDetailLabels(platform);
    if (!labels.length || !scApi || typeof scApi.findModuleSuffixLabelMatches !== 'function') return false;
    try {
      var matches = scApi.findModuleSuffixLabelMatches(String(line || ''), labels);
      for (var i = 0; i < matches.length; i++) {
        if (matches[i] && matches[i].valueText === '') return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function isModuleLogisticsTextContext(platform, text) {
    var scApi = sc();
    if (!scApi || typeof scApi.isModuleLogisticsContext !== 'function') return false;
    try { return scApi.isModuleLogisticsContext(platform, String(text || '')); } catch (e) { return false; }
  }

  function collectModulePickupCodesFromText(text, platform) {
    var scApi = sc();
    var labels = moduleExtractLabels(platform, 'pickupCodeLabels');
    var out = [];
    if (!labels.length || !scApi || typeof scApi.findModuleSuffixLabelMatches !== 'function') return out;
    var matches;
    try { matches = scApi.findModuleSuffixLabelMatches(String(text || ''), labels); } catch (e) { matches = []; }
    if (!matches.length) return out;
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      if (!m) continue;
      var token = '';
      var vm = /^([A-Za-z0-9][A-Za-z0-9-]{2,17})/.exec(String(m.valueText || ''));
      if (vm) token = vm[1];
      if (!token && m.standalone) {
        for (var li = m.lineIndex + 1; li < lines.length; li++) {
          var next = sc().oneLine(lines[li]).replace(/\s*复制(?:单号|运单号|取件码)?$/, '').trim();
          if (!next) continue;
          var nm = /^([A-Za-z0-9][A-Za-z0-9-]{2,17})/.exec(next);
          if (nm) token = nm[1];
          break;
        }
      }
      if (!token) continue;
      var valid = isValidDriverPickupCode(token);
      if (valid && out.indexOf(valid) === -1) out.push(valid);
    }
    return out;
  }

  function moduleHintSelectors(platform) {
    var scApi = sc();
    if (!scApi || typeof scApi.getModuleExtraSelectorHints !== 'function') return [];
    var raw;
    try { raw = scApi.getModuleExtraSelectorHints(platform); } catch (e) { raw = []; }
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var sel = raw[i];
      if (typeof sel !== 'string' || sel.length < 2 || sel.length > 64) continue;
      if (!/^[.#][A-Za-z][A-Za-z0-9_-]*$/.test(sel)) continue;
      if (out.indexOf(sel) === -1) out.push(sel);
    }
    return out;
  }

  function looksLikeCard(el, text) {
    if (!el || !isVisible(el) || isSkippedRegion(el)) return false;
    if (isActionBarLikeElement(el)) return false;
    if (text.length < 5 || text.length > 6000) return false;
    if (sc().isSafeDetailControlLabel(text) || sc().isSafeCloseControlLabel(text, '')) return false;
    return hasOrderContext(text) || hasStrongLogisticsText(text) || hasDetailLabelText(text);
  }

  function filterNestedCards(cards) {
    // 保留粒度更细、仍带有详情入口/有效信息的卡片，避免把整个列表容器当成一张订单卡。
    var sorted = cards.slice().sort(function (a, b) { return a.text.length - b.text.length; });
    var kept = [];
    for (var i = 0; i < sorted.length; i++) {
      var c = sorted[i];
      var containsKept = false;
      for (var j = 0; j < kept.length; j++) {
        if (c.el !== kept[j].el && typeof c.el.contains === 'function' && c.el.contains(kept[j].el)) {
          containsKept = true;
          break;
        }
      }
      if (!containsKept) kept.push(c);
    }
    // 按文档顺序返回
    return sortByDomOrder(kept, function (x) { return x.el; }, doc());
  }

  var EXPLICIT_CARD_SELECTORS = [
    '.trade-order-main', '.order-item', '.order_card', '.order-card', '.package-item',
    '[data-order-id]', '[data-order-index]', '[data-trade-id]',
    '[class*="trade-order"]', '[class*="order-item"]', '[class*="order_item"]',
    '[class*="order-card"]', '[class*="order_card"]', '[class*="package-item"]', '[class*="package_card"]'
  ];

  function isOrderLevelContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    var cls = (el.className || '') + ' ' + (el.getAttribute ? (el.getAttribute('class') || '') : '');
    if (el.getAttribute && (el.getAttribute('data-order-id') || el.getAttribute('data-trade-id') || el.getAttribute('data-order-index'))) return true;
    if (/(?:order-item|order_item|order-card|order_card|trade-order-main)/i.test(cls)) return true;
    if (/(?:list|container|wrapper|wrap|content|pagination)/i.test(cls)) return false;
    return /(?:^|[\s_-])order(?:$|[\s_-])/i.test(cls);
  }

  // 历史模式：订单卡内可能嵌套“包裹”子块；按订单卡计数，不按包裹/物流入口拆分计数。
  function preferHistoryOrderCards(all, kept) {
    var out = [];
    for (var k = 0; k < kept.length; k++) {
      var leaf = kept[k];
      var best = leaf;
      for (var i = 0; i < all.length; i++) {
        var cand = all[i];
        if (cand.el !== leaf.el && !(cand.el.contains && cand.el.contains(leaf.el))) continue;
        if (!isOrderLevelContainer(cand.el) || !hasOrderContext(cand.text)) continue;
        if (best === leaf || cand.text.length < best.text.length) best = cand;
      }
      if (!out.some(function (x) { return x.el === best.el; })) out.push(best);
    }
    return sortByDomOrder(out, function (x) { return x.el; }, doc());
  }

  function collectExplicitCards(platform) {
    var st = getState();
    if (st && st.historyMode) return collectHistoryExplicitCards(platform);
    var d = doc();
    var seen = [];
    var cards = [];
    for (var s = 0; s < EXPLICIT_CARD_SELECTORS.length; s++) {
      var list;
      try { list = d.querySelectorAll(EXPLICIT_CARD_SELECTORS[s]); } catch (e) { list = []; }
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (seen.indexOf(el) !== -1) continue;
        seen.push(el);
        if (!isVisible(el)) continue;
        var text = textOf(el);
        if (!looksLikeCard(el, text)) continue;
        if (!hasDetailAccess(el, platform) && !hasOrderContext(text)) continue;
        cards.push({ el: el, text: text });
      }
    }
    return filterNestedCards(cards);
  }

  function collectGenericCards(platform, state) {
    if (state && state.historyMode) return collectHistoryGenericCards(platform);
    var all = allElements(doc());
    var candidates = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isSkippedRegion(el)) continue;
      var text = textOf(el);
      if (text.length < 5 || text.length > 3200) continue;
      if (!looksLikeCard(el, text)) continue;
      var detailAccess = hasDetailAccess(el, platform);
      var pending = sc().hasPendingCardSignal(text);
      var historyMode = !!(state && state.historyMode);
      if (!detailAccess && !(historyMode && hasOrderContext(text)) && !(pending && hasStrongLogisticsText(text))) continue;
      candidates.push({ el: el, text: text, detailAccess: detailAccess, pending: pending });
    }
    if (!candidates.length) return [];

    // 先按父节点分组，重复同级候选最可能是订单卡片。
    var groups = [];
    var byParent = [];
    for (var c = 0; c < candidates.length; c++) {
      var parent = candidates[c].el.parentElement || doc().body;
      var idx = byParent.indexOf(parent);
      if (idx === -1) {
        byParent.push(parent);
        groups.push({ parent: parent, items: [] });
        idx = groups.length - 1;
      }
      groups[idx].items.push(candidates[c]);
    }
    var multi = groups.filter(function (g) { return g.items.length >= 2; });
    if (multi.length) {
      multi.sort(function (a, b) { return b.items.length - a.items.length; });
      // 只取每组中不带子候选的“叶子卡片”，避免一张卡套多层。
      var chosen = multi[0].items.slice();
      var leaf = chosen.filter(function (item) {
        return !chosen.some(function (other) {
          return other !== item && typeof item.el.contains === 'function' && item.el.contains(other.el);
        });
      });
      var historyMode = !!(state && state.historyMode);
      return filterNestedCards((leaf.length ? leaf : chosen).filter(function (x) {
        return x.detailAccess || x.pending || (historyMode && hasOrderContext(x.text));
      }));
    }

    // 单张卡片/单订单页：取具备详情入口、且内部不再包含其他详情候选的最内层整卡。
    var withAccess = candidates.filter(function (x) { return x.detailAccess; });
    if (!withAccess.length) withAccess = candidates;
    var leafAccess = withAccess.filter(function (item) {
      return !withAccess.some(function (other) {
        return other !== item && typeof item.el.contains === 'function' && item.el.contains(other.el);
      });
    });
    if (!leafAccess.length) leafAccess = withAccess;
    leafAccess.sort(function (a, b) { return b.text.length - a.text.length; });
    return leafAccess.slice(0, 1);
  }

  var HISTORY_STATUS_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已收货|已确认收货|确认收货成功|已拼单|已拼成|拼单成功|拼成成功|已评价|交易关闭|订单关闭|已关闭|关闭交易|已取消|交易取消|订单取消|取消成功|待付款|等待付款|待支付|未付款|等待支付|待发货|等待发货|未发货|待出库|待收货|待确认收货|等待收货|待签收)/;
  var PRODUCT_OR_AMOUNT_RE = /(?:商品|宝贝|店铺|商家|货品|品名|套餐|规格|实付款?|应付(?:款)?|订单金额|合计|总计|总价|金额|件数|数量|共\s*\d+\s*件|\d+\s*件|[×xX]\s*\d+|[¥￥]\s*\d+(?:\.\d+)?)/;
  var ORDER_IDENTITY_RE = /(?:订单编号|订单号|交易号|交易编号|订单ID|下单时间|订单时间|创建时间|成交时间|付款时间|支付时间|实付款?|应付(?:款)?|订单金额|合计|总计|总价|收货人|收件人|收货地址)/i;
  var ORDER_ID_CAPTURE_RE = /(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,})/gi;

  function hasHistoryStatusEvidence(text) {
    return HISTORY_STATUS_RE.test(String(text || ''));
  }

  function hasProductOrAmountEvidence(text) {
    return PRODUCT_OR_AMOUNT_RE.test(String(text || ''));
  }

  function hasOrderIdentityEvidence(text) {
    return ORDER_IDENTITY_RE.test(String(text || ''));
  }

  function countUniqueOrderIds(text) {
    var s = String(text || '');
    var seen = {};
    var count = 0;
    var m;
    ORDER_ID_CAPTURE_RE.lastIndex = 0;
    while ((m = ORDER_ID_CAPTURE_RE.exec(s)) !== null) {
      var key = String(m[1] || '').toLowerCase();
      if (key && !seen[key]) {
        seen[key] = true;
        count++;
      }
      if (m.index === ORDER_ID_CAPTURE_RE.lastIndex) ORDER_ID_CAPTURE_RE.lastIndex++;
    }
    var subIds = extractJdSuborderIds(s);
    for (var i = 0; i < subIds.length; i++) {
      var subKey = 'sub:' + subIds[i];
      if (!seen[subKey]) {
        seen[subKey] = true;
        count++;
      }
    }
    return count;
  }

  function elementIdentityText(el) {
    if (!el) return '';
    var cls = (el.className || '') + ' ' + (el.getAttribute ? (el.getAttribute('class') || '') : '');
    var id = (el.id || '') + ' ' + (el.getAttribute ? (el.getAttribute('id') || '') : '');
    var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    var aria = el.getAttribute ? (el.getAttribute('aria-label') || '') : '';
    return { cls: cls, id: id, role: role, all: cls + ' ' + id + ' ' + role + ' ' + aria };
  }

  function extractOrderIdentityKeys(text) {
    var s = String(text || '');
    var seen = {};
    var out = [];
    var m;
    ORDER_ID_CAPTURE_RE.lastIndex = 0;
    while ((m = ORDER_ID_CAPTURE_RE.exec(s)) !== null) {
      var key = String(m[1] || '').toLowerCase();
      if (key && !seen[key]) { seen[key] = true; out.push(key); }
      if (m.index === ORDER_ID_CAPTURE_RE.lastIndex) ORDER_ID_CAPTURE_RE.lastIndex++;
    }
    var subIds = extractJdSuborderIds(s);
    for (var i = 0; i < subIds.length; i++) {
      var subKey = 'sub:' + subIds[i];
      if (!seen[subKey]) { seen[subKey] = true; out.push(subKey); }
    }
    out.sort();
    return out;
  }

  // 目标身份重查：优先以文本中的订单号确认同一订单；无订单号时必须原文摘要一致，避免动态重排/复用节点时跨订单误点。
  function cardIdentityMatches(recordedText, currentText) {
    var a = clip(recordedText, MAX_CARD_TEXT);
    var b = clip(currentText, MAX_CARD_TEXT);
    if (hashText(a) === hashText(b)) return true;
    var idsA = extractOrderIdentityKeys(a);
    var idsB = extractOrderIdentityKeys(b);
    if (!idsA.length || idsA.length !== idsB.length) return false;
    for (var i = 0; i < idsA.length; i++) {
      if (idsA[i] !== idsB[i]) return false;
    }
    return true;
  }

  function isNavigationOrFilterNode(el) {
    if (!el || el.nodeType !== 1) return false;
    if (/^(?:NAV|HEADER|FOOTER)$/.test(el.tagName)) return true;
    var info = elementIdentityText(el);
    if (/(?:^|\s)(?:navigation|menubar|menu|tablist|tab|pagination|search|form)\b/i.test(info.role)) return true;
    return /(?:^|[\s_-])(?:tabs?|tab-list|tab-nav|filter|filters|filter-bar|sort|sorter|nav|navbar|menu|pagination|pager|page-nav|breadcrumb)(?:$|[\s_-])/i.test(info.all);
  }

  function isHistoryOrderContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.getAttribute && (el.getAttribute('data-order-id') || el.getAttribute('data-trade-id') || el.getAttribute('data-order-index'))) return true;
    var info = elementIdentityText(el);
    return /(?:order-item|order_item|order-card|order_card|package-item|package_card|trade-order-main)/i.test(info.cls);
  }

  function isContainerLikeNode(el) {
    if (!el || el.nodeType !== 1) return true;
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|UL|OL|NAV|HEADER|FOOTER)$/.test(el.tagName)) return true;
    if (isNavigationOrFilterNode(el)) return true;
    var info = elementIdentityText(el);
    if (/(?:^|\s)(?:navigation|menu|menubar|tablist|pagination|search|form)\b/i.test(info.role)) return true;
    if (isHistoryOrderContainer(el)) return false;
    if (/(?:^|[\s_-])(?:list|order-list|orders|order_list|list-wrap|list-wrapper|list-container|container|wrapper|wrap|main|page|app|layout|grid|tabs?|filter|filters|sort|sorter|nav|navbar|menu|pagination|pager|breadcrumb)(?:$|[\s_-])/i.test(info.all)) return true;
    if (/(?:^|[\s_-])content(?:$|[\s_-])/i.test(info.all) && !/(?:order|trade|package)/i.test(info.cls)) return true;
    return false;
  }

  function containsNavigationOrFilter(el) {
    if (!el) return false;
    if (_domPass && isInCurrentBody(el)) {
      if (!_domPass.navNodes) {
        var navs = [];
        var docAll = allElements(doc());
        for (var k = 0; k < docAll.length; k++) {
          var n = docAll[k];
          if (isNavigationOrFilterNode(n) && isVisible(n)) navs.push(n);
        }
        _domPass.navNodes = navs;
      }
      var navNodes = _domPass.navNodes;
      for (var m = 0; m < navNodes.length; m++) {
        var nav = navNodes[m];
        if (nav !== el && typeof el.contains === 'function' && el.contains(nav)) return true;
      }
      return false;
    }
    var descendants = allElements(el);
    for (var i = 0; i < descendants.length; i++) {
      if (!isNavigationOrFilterNode(descendants[i])) continue;
      if (!isVisible(descendants[i])) continue;
      return true;
    }
    return false;
  }

  function hasMultipleOrderBlocks(el, platform, depth, parentUniqueIds) {
    if (!el || depth > 4) return false;
    var kids = el.children || [];
    var completeKids = 0;
    for (var i = 0; i < kids.length; i++) {
      var kid = kids[i];
      if (!isVisible(kid)) continue;
      var kidText = textOf(kid);
      if (!kidText) continue;
      var kidIds = countUniqueOrderIds(kidText);
      if (kidIds >= 2) return true;
      if (hasMultipleOrderBlocks(kid, platform, depth + 1, kidIds || parentUniqueIds)) return true;
      if (isNavigationOrFilterNode(kid) || isContainerLikeNode(kid)) continue;
      if (hasProductOrAmountEvidence(kidText) &&
        (hasHistoryStatusEvidence(kidText) || hasDetailLabelText(kidText) || hasDetailAccess(kid, platform))) {
        if (parentUniqueIds === 0 || kidIds >= 1) {
          completeKids++;
          if (completeKids >= 2) return true;
        }
      }
      if (platform === 'jd' && isJdDeliveredHistoryText(kidText) &&
        (/(?:订单详情|查看物流)/.test(kidText) ||
          (hasOrderIdentityEvidence(kidText) && hasProductOrAmountEvidence(kidText)))) {
        completeKids++;
        if (completeKids >= 2) return true;
      }
      if (platform === 'pdd' && isPddReviewHistoryText(kidText) && hasDetailAccess(kid, platform)) {
        completeKids++;
        if (completeKids >= 2) return true;
      }
    }
    return false;
  }

  function isMultiOrderContainer(el, text, platform) {
    if (!el || el.nodeType !== 1) return true;
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|UL|OL|NAV|HEADER|FOOTER)$/.test(el.tagName)) return true;
    if (isNavigationOrFilterNode(el) || isContainerLikeNode(el)) return true;
    if (!text || text.length > MAX_CARD_TEXT) return true;
    var uniqueIds = countUniqueOrderIds(text);
    if (uniqueIds >= 2) return true;
    if (hasMultipleOrderBlocks(el, platform, 0, uniqueIds)) return true;
    return false;
  }

  function isCompleteHistoryOrderText(text, opts, platform) {
    var s = String(text || '');
    if (!s || s.length < 5 || s.length > MAX_CARD_TEXT) return false;
    var hasStatus = hasHistoryStatusEvidence(s);
    var hasProductAmount = hasProductOrAmountEvidence(s);
    var hasIdentity = hasOrderIdentityEvidence(s);
    var hasControl = !!(opts && opts.hasControl);
    if (hasControl && platform === 'jd' && isJdDeliveredHistoryText(s)) return true;
    if (hasControl && platform === 'jd' && isJdSummaryCardText(s) && !isJdCancelledCardText(s)) return true;
    if (hasControl && platform === 'pdd' && isPddReviewHistoryText(s)) return true;
    if (hasStatus && hasProductAmount) return true;
    if (hasStatus && hasControl && hasOrderContext(s)) return true;
    if (!hasStatus && hasControl && (hasProductAmount || (hasOrderContext(s) && hasIdentity))) return true;
    return false;
  }

  // 历史模式下允许跨过仅承载“同一笔订单”的容器包装层（例如订单卡 + 同卡操作区），
  // 但必须仍只包含一笔完整订单、单笔订单号且不含导航/筛选；多单容器绝不跨越。
  function isSingleOrderHistoryScope(el, text, platform, anchorText) {
    if (!el || el.nodeType !== 1) return false;
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|UL|OL|NAV|HEADER|FOOTER)$/.test(el.tagName)) return false;
    if (isSkippedRegion(el) || isNavigationOrFilterNode(el)) return false;
    if (!text || text.length < 5 || text.length > MAX_CARD_TEXT) return false;
    if (anchorText) {
      var compactText = text.replace(/\s+/g, '');
      var compactAnchor = String(anchorText).replace(/\s+/g, '');
      if (compactAnchor && compactText.indexOf(compactAnchor) === -1) return false;
    }
    var ids = countUniqueOrderIds(text);
    if (ids >= 2) return false;
    if (hasMultipleOrderBlocks(el, platform || '', 0, ids)) return false;
    if (containsNavigationOrFilter(el)) return false;
    return true;
  }

  function isStrictListLevelContainer(el) {
    if (!el || el.nodeType !== 1) return true;
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|UL|OL|NAV|HEADER|FOOTER)$/.test(el.tagName)) return true;
    if (isNavigationOrFilterNode(el)) return true;
    var info = elementIdentityText(el);
    if (/(?:^|\s)(?:navigation|menu|menubar|tablist|pagination|search|form)\b/i.test(info.role)) return true;
    if (/(?:^|[\s_-])(?:list|order-list|orders|order_list|list-wrap|list-wrapper|list-container|main|page|app|layout|grid|tabs?|filter|filters|sort|sorter|nav|navbar|menu|pagination|pager|breadcrumb)(?:$|[\s_-])/i.test(info.all)) return true;
    return false;
  }

  function expandHistoryOrderCard(startEl, platform, opts) {
    var options = opts || {};
    var completeOpts = { hasControl: options.hasControl === true, explicit: options.explicit === true };
    var cur = startEl;
    var best = null;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 16) {
      if (isSkippedRegion(cur) || isNavigationOrFilterNode(cur)) break;
      var containerLike = isContainerLikeNode(cur) && !isHistoryOrderContainer(cur);
      var text = textOf(cur);
      if (containerLike) {
        if (!best) {
          if (completeOpts.hasControl && !isStrictListLevelContainer(cur) &&
            isSingleOrderHistoryScope(cur, text, platform, '') &&
            looksLikeCard(cur, text) && isCompleteHistoryOrderText(text, completeOpts, platform)) {
            best = { el: cur, text: text };
          } else {
            break;
          }
        } else {
          if (!isSingleOrderHistoryScope(cur, text, platform, best.text)) break;
          if (!looksLikeCard(cur, text) || !isCompleteHistoryOrderText(text, completeOpts, platform)) break;
          best = { el: cur, text: text };
        }
      } else if (text && text.length >= 5 && text.length <= MAX_CARD_TEXT) {
        if (isMultiOrderContainer(cur, text, platform)) break;
        if (looksLikeCard(cur, text) &&
          isCompleteHistoryOrderText(text, completeOpts, platform) &&
          !containsNavigationOrFilter(cur)) {
          best = { el: cur, text: text };
        }
      }
      if (best) {
        var parent = cur.parentElement;
        if (!parent || parent.nodeType !== 1) break;
        if (isSkippedRegion(parent) || isNavigationOrFilterNode(parent)) break;
        var parentText = textOf(parent);
        if (!parentText || parentText.length > MAX_CARD_TEXT) break;
        var parentContainerLike = isContainerLikeNode(parent) && !isHistoryOrderContainer(parent);
        if (parentContainerLike) {
          if (!isSingleOrderHistoryScope(parent, parentText, platform, best.text)) break;
        } else if (isMultiOrderContainer(parent, parentText, platform)) break;
        if (!looksLikeCard(parent, parentText) ||
          !isCompleteHistoryOrderText(parentText, completeOpts, platform)) break;
        if (containsNavigationOrFilter(parent)) break;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function collectHistoryControlCards(platform) {
    var controls = [];
    var all = allElements(doc());
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isSkippedRegion(el)) continue;
      if (el.tagName !== 'A') continue;
      var url = anchorDetailUrl(el, platform);
      if (!url) continue;
      var raw = textOf(el);
      if (raw && sc().isDangerousControlText(raw)) continue;
      if (platform === 'jd' && raw && /发票/.test(raw)) continue;
      if (controls.indexOf(el) === -1) controls.push(el);
    }
    var body = doc() && doc().body ? doc().body : doc();
    var spaControls = [];
    try { spaControls = findSafeSpaControlsIn(body, platform); } catch (e) { spaControls = []; }
    for (var j = 0; j < spaControls.length; j++) {
      var spaEl = spaControls[j].el;
      if (spaEl && controls.indexOf(spaEl) === -1) controls.push(spaEl);
    }
    if (platform === 'jd') {
      var jdControls = [];
      try { jdControls = findJdOrderDetailSpaControlsIn(body, platform); } catch (eJd) { jdControls = []; }
      for (var jdIdx = 0; jdIdx < jdControls.length; jdIdx++) {
        var jdEl = jdControls[jdIdx].el;
        if (jdEl && controls.indexOf(jdEl) === -1) controls.push(jdEl);
      }
      var jdSummaryControls = [];
      try { jdSummaryControls = findJdLogisticsSummaryControlsIn(body, platform); } catch (eJdSummary) { jdSummaryControls = []; }
      for (var jdSumIdx = 0; jdSumIdx < jdSummaryControls.length; jdSumIdx++) {
        var jdSumEl = jdSummaryControls[jdSumIdx].el;
        if (jdSumEl && controls.indexOf(jdSumEl) === -1) controls.push(jdSumEl);
      }
      // 摘要控件自身作为 owner 起点时，卡片向上还原仍只取单笔完整订单；不把操作栏/多单容器当卡。
    }
    if (platform === 'pdd') {
      var pddControls = [];
      try { pddControls = findPddMoreControlsIn(body, platform, null); } catch (ePdd) { pddControls = []; }
      for (var pddIdx = 0; pddIdx < pddControls.length; pddIdx++) {
        var pddEl = pddControls[pddIdx];
        if (pddEl && controls.indexOf(pddEl) === -1) controls.push(pddEl);
      }
    }
    if (platform === 'taobao') {
      var taobaoControls = [];
      try { taobaoControls = findTaobaoLogisticsControlsIn(body, platform); } catch (eTb) { taobaoControls = []; }
      for (var tbIdx = 0; tbIdx < taobaoControls.length; tbIdx++) {
        var tbEl = taobaoControls[tbIdx];
        if (tbEl && controls.indexOf(tbEl) === -1) controls.push(tbEl);
      }
    }
    var cards = [];
    for (var c = 0; c < controls.length; c++) {
      var control = controls[c];
      var owner = null;
      if (platform === 'taobao') {
        owner = expandTaobaoOrderCardFromControl(control, platform);
      }
      if (!owner) {
        owner = expandHistoryOrderCard(control.parentElement || control, platform, {
          hasControl: true,
          explicit: false
        });
      }
      if (owner && !cards.some(function (x) { return x.el === owner.el; })) {
        cards.push({ el: owner.el, text: owner.text });
      }
    }
    return cards;
  }

  function collectHistoryExplicitCards(platform) {
    var d = doc();
    var seen = [];
    var cards = [];
    for (var s = 0; s < EXPLICIT_CARD_SELECTORS.length; s++) {
      var list;
      try { list = d.querySelectorAll(EXPLICIT_CARD_SELECTORS[s]); } catch (e) { list = []; }
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (seen.indexOf(el) !== -1) continue;
        seen.push(el);
        if (!isVisible(el) || isSkippedRegion(el)) continue;
        if (isActionBarLikeElement(el)) continue;
        var text = textOf(el);
        if (!text || text.length < 5 || text.length > MAX_CARD_TEXT * 2) continue;
        if (!looksLikeCard(el, text) && !hasOrderContext(text)) continue;
        if (platform === 'taobao' && findTaobaoOfficialLogisticsEntry(el, platform)) {
          cards.push({ el: el, text: text });
          continue;
        }
        var owner = expandHistoryOrderCard(el, platform, {
          hasControl: hasDetailAccess(el, platform),
          explicit: true
        });
        if (owner) cards.push({ el: owner.el, text: owner.text });
      }
    }
    return cards;
  }

  function collectHistoryGenericCards(platform) {
    var all = allElements(doc());
    var cards = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isSkippedRegion(el)) continue;
      if (isActionBarLikeElement(el)) continue;
      if (isNavigationOrFilterNode(el) || isContainerLikeNode(el)) continue;
      var text = textOf(el);
      if (!text || text.length < 5 || text.length > MAX_CARD_TEXT) continue;
      if (!looksLikeCard(el, text)) continue;
      if (!hasHistoryStatusEvidence(text) || !hasProductOrAmountEvidence(text)) continue;
      if (isMultiOrderContainer(el, text, platform)) continue;
      if (containsNavigationOrFilter(el)) continue;
      cards.push({ el: el, text: text });
    }
    return cards;
  }

  function sourcePriority(source) {
    if (source === 'control') return 3;
    if (source === 'explicit') return 2;
    if (source === 'generic') return 1;
    return 0;
  }

  function mergeHistoryCards(entries, platform) {
    var merged = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e || !e.el) continue;
      var found = null;
      for (var m = 0; m < merged.length; m++) {
        if (merged[m].el === e.el) { found = merged[m]; break; }
      }
      if (!found) {
        merged.push({ el: e.el, text: textOf(e.el), source: e.source || 'unknown' });
      } else {
        if (sourcePriority(e.source) > sourcePriority(found.source)) found.source = e.source;
        found.text = textOf(found.el);
      }
    }
    // 先移除把多笔订单合并在一起的容器，避免其包含多个真实卡片时把子卡全部吞掉。
    var singles = [];
    for (var s = 0; s < merged.length; s++) {
      var item = merged[s];
      item.text = textOf(item.el);
      if (!item.text) continue;
      var itemUniqueIds = countUniqueOrderIds(item.text);
      var innerCardCount = 0;
      for (var t = 0; t < merged.length; t++) {
        var inner = merged[t];
        if (inner === item) continue;
        if (inner.el !== item.el && typeof item.el.contains === 'function' && item.el.contains(inner.el)) {
          var innerText = textOf(inner.el);
          if ((hasHistoryStatusEvidence(innerText) || hasDetailLabelText(innerText) || hasDetailAccess(inner.el, '')) &&
            hasProductOrAmountEvidence(innerText)) {
            if (itemUniqueIds === 0 || countUniqueOrderIds(innerText) >= 1) {
              innerCardCount++;
            }
          }
        }
      }
      if (innerCardCount >= 2) continue;
      var taobaoOfficialCard = platform === 'taobao' && !!findTaobaoOfficialLogisticsEntry(item.el, platform);
      if (!taobaoOfficialCard &&
        (countUniqueOrderIds(item.text) >= 2 || hasMultipleOrderBlocks(item.el, platform || '', 0, countUniqueOrderIds(item.text))) &&
        item.text.length <= MAX_CARD_TEXT) continue;
      singles.push(item);
    }
    var out = [];
    for (var a = 0; a < singles.length; a++) {
      var card = singles[a];
      var contained = false;
      for (var b = 0; b < singles.length; b++) {
        var other = singles[b];
        if (other === card) continue;
        if (other.el !== card.el && typeof other.el.contains === 'function' && other.el.contains(card.el)) {
          contained = true;
          if (sourcePriority(card.source) > sourcePriority(other.source)) other.source = card.source;
          break;
        }
      }
      if (!contained) out.push(card);
    }
    return sortByDomOrder(out, function (x) { return x.el; }, doc());
  }

  function collectModuleHintCards(platform) {
    var selectors = moduleHintSelectors(platform);
    if (!selectors.length) return [];
    var d = doc();
    if (!d) return [];
    var seen = [];
    var cards = [];
    for (var s = 0; s < selectors.length; s++) {
      var list;
      try { list = d.querySelectorAll(selectors[s]); } catch (e) { list = []; }
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (seen.indexOf(el) !== -1) continue;
        seen.push(el);
        if (!isVisible(el) || isSkippedRegion(el) || isActionBarLikeElement(el)) continue;
        if (isNavigationOrFilterNode(el)) continue;
        var text = textOf(el);
        if (!text || text.length < 5 || text.length > MAX_CARD_TEXT * 2) continue;
        if (!looksLikeCard(el, text)) continue;
        if (!hasOrderContext(text) && !hasStrongLogisticsText(text)) continue;
        if (containsNavigationOrFilter(el)) continue;
        if (isMultiOrderContainer(el, text, platform)) continue;
        var owner = expandHistoryOrderCard(el, platform, {
          hasControl: hasDetailAccess(el, platform),
          explicit: true
        });
        var chosen = owner || { el: el, text: text };
        if (!chosen || !chosen.el) continue;
        if (!looksLikeCard(chosen.el, chosen.text)) continue;
        if (isMultiOrderContainer(chosen.el, chosen.text, platform)) continue;
        if (containsNavigationOrFilter(chosen.el)) continue;
        cards.push({ el: chosen.el, text: chosen.text });
      }
    }
    return filterNestedCards(cards);
  }

  function collectHistoryCards(platform, state) {
    var entries = [];
    var i;
    var controlCards = collectHistoryControlCards(platform);
    for (i = 0; i < controlCards.length; i++) entries.push({ el: controlCards[i].el, source: 'control' });
    var explicitCards = collectHistoryExplicitCards(platform);
    for (i = 0; i < explicitCards.length; i++) entries.push({ el: explicitCards[i].el, source: 'explicit' });
    var hintCards = collectModuleHintCards(platform);
    for (i = 0; i < hintCards.length; i++) entries.push({ el: hintCards[i].el, source: 'explicit' });
    var genericCards = collectHistoryGenericCards(platform);
    for (i = 0; i < genericCards.length; i++) entries.push({ el: genericCards[i].el, source: 'generic' });
    return mergeHistoryCards(entries, platform);
  }

  /* ---------------------- v6 外卖订单卡片过滤（仅淘宝/京东正式模式） ---------------------- */
  function isTakeoutFilterPlatform(platform) {
    return platform === 'taobao' || platform === 'jd';
  }

  function takeoutAttributePairs(el) {
    var out = [];
    if (!el) return out;
    try {
      var attrs = el.attributes;
      if (attrs && typeof attrs.length === 'number') {
        for (var i = 0; i < attrs.length; i++) {
          var a = attrs[i];
          if (a && a.name) out.push([String(a.name).toLowerCase(), a.value == null ? '' : String(a.value)]);
        }
      }
    } catch (e) { out = []; }
    if (!out.length) {
      try {
        if (el._attrs && typeof el._attrs === 'object') {
          var keys = Object.keys(el._attrs);
          for (var k = 0; k < keys.length; k++) {
            var val = el._attrs[keys[k]];
            out.push([String(keys[k]).toLowerCase(), val == null ? '' : String(val)]);
          }
        }
      } catch (e2) { /* ignore */ }
    }
    return out;
  }

  // 只在当前卡片 DOM 子树内读取结构化类型/服务标签；绝不向上跨卡或读取全局正文。
  function collectTakeoutCardHints(cardEl) {
    var hints = { typeTokens: [], labels: [] };
    if (!cardEl || cardEl.nodeType !== 1) return hints;
    var nodes = [cardEl].concat(allElements(cardEl));
    var limit = Math.min(nodes.length, 800);
    for (var i = 0; i < limit; i++) {
      var el = nodes[i];
      if (!el || el.nodeType !== 1) continue;
      if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH)$/.test(el.tagName)) continue;
      if (!isVisible(el)) continue;
      var cls = (el.className || '') + ' ' + (el.getAttribute ? (el.getAttribute('class') || '') : '');
      var id = (el.id || '') + ' ' + (el.getAttribute ? (el.getAttribute('id') || '') : '');
      if (cls.trim() || id.trim()) hints.typeTokens.push(cls + ' ' + id);
      var pairs = takeoutAttributePairs(el);
      for (var p = 0; p < pairs.length; p++) {
        var name = pairs[p][0];
        var value = pairs[p][1];
        if (!value) continue;
        if (name === 'class' || name === 'id' || name === 'style') continue;
        if (name === 'aria-label' || name === 'title' || name.indexOf('data-') === 0) {
          hints.labels.push(value);
        }
      }
      if (!el.children || el.children.length <= 2) {
        if (!hasNonDecorativeTextChild(el)) {
          var shortText = sc().normalizeControlLabel(textOf(el));
          if (shortText && shortText.length <= 40) hints.labels.push(shortText);
        }
      }
    }
    return hints;
  }

  function isTakeoutCardElement(cardEl, platform, text) {
    if (!isTakeoutFilterPlatform(platform) || !cardEl) return false;
    var coreApi = sc();
    if (!coreApi || typeof coreApi.isTakeoutOrder !== 'function') return false;
    var cardText = typeof text === 'string' ? text : textOf(cardEl);
    if (!cardText) return false;
    var hints = collectTakeoutCardHints(cardEl);
    return coreApi.isTakeoutOrder(platform, cardText, hints);
  }

  function isCardEligibleForPendingScan(state, historyMode, text) {
    if (historyMode) return true;
    if (state && state.filterApplied) return true;
    return sc().hasPendingCardSignal(text);
  }

  function collectFormalControlCards(platform) {
    var controls = [];
    var all = allElements(doc());
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isSkippedRegion(el)) continue;
      if (el.tagName !== 'A') continue;
      var url = anchorDetailUrl(el, platform);
      if (!url) continue;
      var raw = textOf(el);
      if (raw && sc().isDangerousControlText(raw)) continue;
      if (platform === 'jd' && raw && /发票/.test(raw)) continue;
      if (controls.indexOf(el) === -1) controls.push(el);
    }
    var body = doc() && doc().body ? doc().body : doc();
    var spaControls = [];
    try { spaControls = findSafeSpaControlsIn(body, platform); } catch (e) { spaControls = []; }
    for (var j = 0; j < spaControls.length; j++) {
      var spaEl = spaControls[j].el;
      if (spaEl && controls.indexOf(spaEl) === -1) controls.push(spaEl);
    }
    if (platform === 'jd') {
      var jdSummaryControls = [];
      try { jdSummaryControls = findJdLogisticsSummaryControlsIn(body, platform); } catch (eJdSummary) { jdSummaryControls = []; }
      for (var js = 0; js < jdSummaryControls.length; js++) {
        var jsEl = jdSummaryControls[js].el;
        if (jsEl && controls.indexOf(jsEl) === -1) controls.push(jsEl);
      }
      var jdOrderControls = [];
      try { jdOrderControls = findJdOrderDetailSpaControlsIn(body, platform); } catch (eJdOrder) { jdOrderControls = []; }
      for (var jo = 0; jo < jdOrderControls.length; jo++) {
        var joEl = jdOrderControls[jo].el;
        if (joEl && controls.indexOf(joEl) === -1) controls.push(joEl);
      }
    }
    if (!controls.length) return [];
    var cards = [];
    for (var c = 0; c < controls.length; c++) {
      var control = controls[c];
      var cur = control.parentElement || control;
      var best = null;
      var guard = 0;
      while (cur && cur.nodeType === 1 && guard++ < 14) {
        if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|UL|OL|NAV|HEADER|FOOTER)$/.test(cur.tagName)) break;
        if (isSkippedRegion(cur) || isNavigationOrFilterNode(cur) || isActionBarLikeElement(cur)) break;
        var t = textOf(cur);
        if (!t || t.length > MAX_CARD_TEXT) break;
        var uids = countUniqueOrderIds(t);
        if (uids >= 2 || hasMultipleOrderBlocks(cur, platform, 0, uids)) break;
        if (t.length >= 5 && looksLikeCard(cur, t) &&
          (hasOrderContext(t) || sc().hasPendingCardSignal(t) || hasStrongLogisticsText(t)) &&
          !containsNavigationOrFilter(cur)) {
          best = { el: cur, text: t };
        }
        cur = cur.parentElement;
      }
      if (best && !cards.some(function (x) { return x.el === best.el; })) {
        cards.push(best);
      }
    }
    var kept = filterNestedCards(cards);
    return sortByDomOrder(kept, function (x) { return x.el; }, doc());
  }

  function discoverCardsRaw(platform, state) {
    var st = state || getState();
    if (st && st.historyMode) return reconcileJdSplitCards(platform, collectHistoryCards(platform, st));
    var base;
    var explicit = collectExplicitCards(platform);
    if (explicit.length) base = explicit;
    else {
      var controlCards = collectFormalControlCards(platform);
      if (controlCards.length) base = controlCards;
      else base = collectGenericCards(platform, st);
    }
    var hintCards = collectModuleHintCards(platform);
    if (!hintCards.length) return reconcileJdSplitCards(platform, base);
    var merged = [];
    var seenEls = [];
    for (var i = 0; i < base.length; i++) {
      if (base[i] && base[i].el && seenEls.indexOf(base[i].el) === -1) {
        seenEls.push(base[i].el);
        merged.push(base[i]);
      }
    }
    for (var j = 0; j < hintCards.length; j++) {
      if (hintCards[j] && hintCards[j].el && seenEls.indexOf(hintCards[j].el) === -1) {
        seenEls.push(hintCards[j].el);
        merged.push(hintCards[j]);
      }
    }
    return reconcileJdSplitCards(platform, filterNestedCards(merged));
  }

  function isJdHeaderOnlyCardElement(el, text) {
    if (!el || el.nodeType !== 1) return false;
    var s = String(text == null ? textOf(el) : text);
    if (!s) return false;
    if (collectJdCaptureIds(s).ok) return false;
    // 多订单号/子单号/全零等异常订单号也必须保留给后续严格拦截，不能当表头丢掉。
    if (countUniqueOrderIds(s) > 0) return false;
    if (isJdDeliveredHistoryText(s)) return false;
    if (isJdTableHeaderElement(el, null)) return true;
    var info = elementIdentityText(el);
    var headerLike = /^(?:THEAD|TFOOT|TH|TR)$/.test(el.tagName) ||
      /(?:^|[\s_-])(?:header|thead|table-head|table-header|table_header|list-head|list-header|list_header|col-head|column-head|header-row|row-header)(?:$|[\s_-])/i.test(info.all) ||
      /^(?:columnheader|rowheader)$/i.test(info.role || '');
    var hasOrderData = /(?:[¥￥]\s*\d|\d+\.\d{2}|(?:实付款?|应付(?:款)?|订单金额|合计|总计)\s*[:：]?\s*[¥￥]?\s*\d|20\d{2}\s*[-/.年]\s*\d{1,2}|\d{2,4}-\d{2,4}-\d{2,4}|1[3-9]\d{9}|\d+\s*件)/.test(s);
    if (headerLike && !hasOrderData) return true;
    var columns = 0;
    if (/商品信息/.test(s)) columns++;
    if (/订单信息/.test(s)) columns++;
    if (/订单详情/.test(s)) columns++;
    if (/金额/.test(s)) columns++;
    if (/操作/.test(s)) columns++;
    if (/数量/.test(s)) columns++;
    if (/单价/.test(s)) columns++;
    if (/状态/.test(s)) columns++;
    if (/收货人|收件人/.test(s)) columns++;
    return columns >= 2 && /订单详情/.test(s) && !hasOrderData;
  }

  function discoverCardsInfo(platform, state) {
    return withDomPass(function () {
      var st = state || getState();
      var historyMode = !!(st && st.historyMode);
      var raw = discoverCardsRaw(platform, st);
      if (platform === 'jd' && historyMode) {
        raw = raw.filter(function(card){return !isJdHeaderOnlyCardElement(card.el,card.text);});
      }
      var info = {
        cards: raw,
        rawCount: raw.length,
        excludedCount: 0,
        excludedEligibleCount: 0,
        eligibleKeptCount: 0
      };
      for (var r = 0; r < raw.length; r++) {
        if (isCardEligibleForPendingScan(st, historyMode, raw[r].text)) info.eligibleKeptCount++;
      }
      if (!isTakeoutFilterPlatform(platform)) return info;
      var kept = [];
      var excludedCount = 0;
      for (var i = 0; i < raw.length; i++) {
        var card = raw[i];
        var jdMeal = historyMode && platform === 'jd' && /外卖[\s\S]*外卖/.test(card.text) &&
          /订单已送达/.test(card.text) && !/快递|运单号|取件码|自提点|驿站|已送达至/.test(card.text);
        if (jdMeal || isTakeoutCardElement(card.el, platform, card.text)) {
          excludedCount++;
          if (isCardEligibleForPendingScan(st, historyMode, card.text)) info.excludedEligibleCount++;
        } else {
          kept.push(card);
        }
      }
      if (!excludedCount) return info;
      info.cards = kept;
      info.excludedCount = excludedCount;
      info.eligibleKeptCount = 0;
      for (var k = 0; k < kept.length; k++) {
        if (isCardEligibleForPendingScan(st, historyMode, kept[k].text)) info.eligibleKeptCount++;
      }
      return info;
    });
  }

  function discoverCards(platform, state) {
    return discoverCardsInfo(platform, state).cards;
  }

  // 筛选标签“待收货(N)”的 N 包含外卖卡；在进引擎前折算为可同步的非外卖声明数，
  // 避免 N 与过滤后卡片数不一致被误报缺失；原始 N 与排除数保留为独立统计字段。
  function applyTakeoutDeclaredCountAdjustment(platform, state) {
    if (!state) return;
    var rawDeclared = state.filterDeclaredCount || 0;
    state.filterDeclaredCountRaw = rawDeclared;
    state.takeoutExcludedCount = 0;
    if (!rawDeclared || !isTakeoutFilterPlatform(platform) || state.historyMode) return;
    var rawCards = discoverCardsRaw(platform, state);
    var excluded = 0;
    for (var i = 0; i < rawCards.length; i++) {
      var card = rawCards[i];
      if (!isCardEligibleForPendingScan(state, false, card.text)) continue;
      if (isTakeoutCardElement(card.el, platform, card.text)) excluded++;
    }
    state.takeoutExcludedCount = excluded;
    if (excluded > 0) state.filterDeclaredCount = Math.max(0, rawDeclared - excluded);
  }

  function isControlActive(el) {
    var cur = el;
    for (var i = 0; i < 3 && cur && cur.nodeType === 1; i++) {
      var cls = (cur.className || '') + ' ' + (cur.getAttribute ? (cur.getAttribute('class') || '') : '');
      if (/(?:^|[\s_-])(?:active|selected|current|on)(?:$|[\s_-])/i.test(cls)) return true;
      if (cur.getAttribute && cur.getAttribute('aria-selected') === 'true') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isFilterLikeControl(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    if (tag === 'A' || tag === 'BUTTON' || tag === 'LI' || role === 'tab' || role === 'button') return true;
    var cur = el;
    for (var i = 0; i < 3 && cur && cur.nodeType === 1; i++) {
      var cls = (cur.className || '') + ' ' + (cur.id || '') + ' ' + (cur.getAttribute ? (cur.getAttribute('class') || '') : '');
      if (/(?:tab|filter|nav|menu|sort|status-tab|order-tab)/i.test(cls)) return true;
      cur = cur.parentElement;
    }
    if ((tag === 'DIV' || tag === 'SPAN') && !insideOrderCard(el)) {
      var p = el.parentElement;
      for (var k = 0; k < 2 && p && p.nodeType === 1; k++) {
        if (/^(?:BODY|HTML|MAIN)$/.test(p.tagName)) break;
        var pt = textOf(p);
        if (pt && pt.length <= 120 &&
          !/(?:查看物流|实付|订单编号|订单号|确认收货)/.test(pt) &&
          /(?:全部订单|全部|待付款|待支付|待发货|待评价|已完成)/.test(pt)) {
          return true;
        }
        p = p.parentElement;
      }
    }
    return false;
  }

  function insideOrderCard(el) {
    try {
      if (!el || !el.closest) return false;
      return !!el.closest('.order-item,.trade-order-main,.order-card,.order_card,.package-item,[data-order-id],[class*="order-item"],[class*="order-card"],[class*="trade-order"]');
    } catch (e) {
      return false;
    }
  }

  function pageHref() {
    var location = win().location || root.location || {};
    return location.href || '';
  }

  /* ------------------- 淘宝同卡官方物流入口（纯字符串订单号） ------------------- */
  var TAOBAO_LABELED_ORDER_RE = /(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*(\d{18,19})(?!\d)/gi;

  function extractTaobaoLabeledOrderIds(text) {
    var s = String(text || '');
    var seen = {};
    var out = [];
    var m;
    TAOBAO_LABELED_ORDER_RE.lastIndex = 0;
    while ((m = TAOBAO_LABELED_ORDER_RE.exec(s)) !== null) {
      var id = String(m[1] || '');
      if (id && !seen[id]) {
        seen[id] = true;
        out.push(id);
      }
      if (m.index === TAOBAO_LABELED_ORDER_RE.lastIndex) TAOBAO_LABELED_ORDER_RE.lastIndex++;
    }
    return out;
  }

  function isTaobaoSafeLogisticsControl(el, platform) {
    if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    if (isInsideForm(el)) return false;
    if (hasNonDecorativeTextChild(el)) return false;
    if (safeDetailControlLabelOf(el) !== '查看物流') return false;
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 14) {
      if (cur.tagName === 'FORM') return false;
      if (cur !== el && (isSubmitLikeControl(cur) || isDisabled(cur))) return false;
      if (cur.tagName === 'A') {
        var href = cur.getAttribute ? String(cur.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(cur, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      var nativeInteractive = cur === el || cur.tagName === 'BUTTON' || cur.tagName === 'A' ||
        role === 'button' || role === 'link';
      if (nativeInteractive && sc().isDangerousControlText(textOf(cur))) return false;
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return true;
  }

  function findTaobaoLogisticsControlsIn(scope, platform) {
    if (platform !== 'taobao' || !scope) return [];
    var nodes = [];
    if (scope.nodeType === 1) nodes.push(scope);
    var descendants = allElements(scope);
    for (var i = 0; i < descendants.length; i++) nodes.push(descendants[i]);
    var matches = [];
    for (var j = 0; j < nodes.length; j++) {
      var el = nodes[j];
      if (matches.indexOf(el) !== -1) continue;
      if (!isVisible(el) || isDisabled(el)) continue;
      var quick = '';
      try { quick = (typeof el.innerText === 'string' ? el.innerText : '') + ' ' + (el.textContent || ''); }
      catch (e) { quick = ''; }
      if (quick.indexOf('查看物流') === -1) {
        var qa = el.getAttribute ? ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')) : '';
        if (qa.indexOf('查看物流') === -1) continue;
      }
      if (!isTaobaoSafeLogisticsControl(el, platform)) continue;
      matches.push(el);
    }
    return leafOnlyElements(matches);
  }

  function findTaobaoOfficialLogisticsEntry(cardEl, platform) {
    if (platform !== 'taobao' || !cardEl || cardEl.nodeType !== 1) return null;
    if (!isVisible(cardEl) || isSkippedRegion(cardEl)) return null;
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|UL|OL|NAV|HEADER|FOOTER)$/.test(cardEl.tagName)) return null;
    var cardRole = cardEl.getAttribute ? (cardEl.getAttribute('role') || '') : '';
    if (/^(?:navigation|menubar|menu|tablist|tab)$/i.test(cardRole)) return null;
    var text = clip(textOf(cardEl), MAX_CARD_TEXT);
    if (!text || text.indexOf('查看物流') === -1) return null;
    if (!/(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*\d{18,19}(?!\d)/.test(text)) return null;
    var ids = extractTaobaoLabeledOrderIds(text);
    if (ids.length !== 1) return null;
    var orderId = ids[0];
    if (!sc().isValidTaobaoOrderId(orderId)) return null;
    if (countUniqueOrderIds(text) !== 1) return null;
    if (!hasOrderContext(text) || !hasProductOrAmountEvidence(text)) return null;
    var controls = findTaobaoLogisticsControlsIn(cardEl, platform);
    if (!controls.length) return null;
    var url = sc().buildTaobaoOrderLogisticsUrl(orderId);
    if (!url) return null;
    if (!sc().resolveTrustedDetailUrl('taobao', url, pageHref())) return null;
    return { url: url, orderId: orderId };
  }

  function expandTaobaoOrderCardFromControl(control, platform) {
    if (platform !== 'taobao' || !control) return null;
    var cur = control;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 18) {
      if (/^(?:HTML|HEAD|BODY|MAIN|NAV|HEADER|FOOTER)$/.test(cur.tagName)) break;
      if (isSkippedRegion(cur)) break;
      var text = textOf(cur);
      if (text && text.length <= MAX_CARD_TEXT) {
        var ids = extractTaobaoLabeledOrderIds(text);
        if (ids.length > 1 || countUniqueOrderIds(text) > 1) break;
        if (ids.length === 1 && hasOrderContext(text) && hasProductOrAmountEvidence(text)) {
          var entry = findTaobaoOfficialLogisticsEntry(cur, platform);
          if (entry) return { el: cur, text: text };
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function inspectClickNavigation(el, platform, kind) {
    if (!el || !isVisible(el) || isDisabled(el)) return { exists: false, el: null };
    if (isSubmitLikeControl(el)) {
      return { exists: true, safe: false, el: el, reasonCode: 'UNSAFE_FORM_SUBMIT' };
    }
    if (el.tagName === 'A') {
      var href = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (href && href.charAt(0) !== '#') {
        if (kind === 'spa') return { exists: true, safe: false, el: el, reasonCode: 'NON_SPA_ANCHOR' };
        var resolved = sc().resolveTrustedListUrl(platform, href, pageHref());
        if (!resolved) return { exists: true, safe: false, el: el, reasonCode: 'UNTRUSTED_LIST_URL' };
        return { exists: true, safe: true, kind: 'anchor-list', el: el, navigationUrl: resolved };
      }
    }
    if (kind !== 'spa') {
      var targets = inlineLocationTargets(el, pageHref());
      for (var i = 0; i < targets.length; i++) {
        if (!sc().resolveTrustedListUrl(platform, targets[i], pageHref())) {
          return { exists: true, safe: false, el: el, reasonCode: 'UNTRUSTED_NAVIGATION' };
        }
      }
    }
    return { exists: true, safe: true, kind: 'click', el: el };
  }

  function detectDeclaredPendingCount() {
    var all = allElements(doc());
    var max = 0;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || insideOrderCard(el)) continue;
      var text = textOf(el);
      if (!text || text.length > 40) continue;
      if (!sc().isPendingReceiptFilterLabel(text)) continue;
      var n = sc().pendingReceiptFilterCount(text);
      if (n > max) max = n;
    }
    return max;
  }

  function findPendingFilterControlInfo(platform) {
    return withDomPass(function () {
      var all = allElements(doc());
      var matches = [];
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (!isVisible(el)) continue;
        if (insideOrderCard(el)) continue;
        var text = textOf(el);
        if (!text || text.length > 40) continue;
        if (!sc().isPendingReceiptFilterLabel(text)) continue;
        var clickable = el;
        try {
          if (el.closest) {
            var anc = el.closest('a,button,li,[role="tab"],[role="button"]');
            if (anc && sc().isPendingReceiptFilterLabel(textOf(anc))) clickable = anc;
          }
        } catch (e) { /* ignore */ }
        if (!isVisible(clickable) || isDisabled(clickable)) continue;
        if (!isFilterLikeControl(clickable)) continue;
        if (sc().isDangerousControlText(textOf(clickable)) && !sc().isPendingReceiptFilterLabel(textOf(clickable))) continue;
        if (matches.indexOf(clickable) === -1) matches.push(clickable);
      }
      if (!matches.length) return { exists: false, el: null };
      matches.sort(function (a, b) {
        function score(x) {
          var tag = x.tagName;
          var role = x.getAttribute ? (x.getAttribute('role') || '') : '';
          if (tag === 'A' || tag === 'BUTTON') return 3;
          if (tag === 'LI' || role === 'tab') return 2;
          return 1;
        }
        var diff = score(b) - score(a);
        if (diff) return diff;
        return textOf(a).length - textOf(b).length;
      });
      var chosen = matches[0];
      var info = inspectClickNavigation(chosen, platform, 'filter');
      info.text = textOf(chosen);
      info.count = sc().pendingReceiptFilterCount(textOf(chosen));
      return info;
    });
  }

  function findPendingFilterControl(platform) {
    var p = platform || (getState() && getState().platform) || '';
    var info = findPendingFilterControlInfo(p);
    return info && info.exists ? info.el : null;
  }

  function findNextPageControlInfo(platform) {
    return withDomPass(function () {
      var all = allElements(doc());
      var found = [];
      var disabledFound = null;
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (!isVisible(el)) continue;
        var text = textOf(el);
        if (!text || text.length > 16) continue;
        if (!sc().isSafeNextPageLabel(text)) continue;
        var compact = sc().compactLabel(sc().normalizeControlLabel(text));
        var needsContext = compact === 'next' || compact === 'nextpage' || compact === '>' || compact === '›' || compact === '»';
        if (needsContext && !hasPaginationContext(el)) continue;
        var clickable = el;
        try {
          if (el.closest) {
            var anc = el.closest('a,button,li');
            if (anc && isVisible(anc) && sc().isSafeNextPageLabel(textOf(anc))) clickable = anc;
          }
        } catch (e) { /* ignore */ }
        if (isDisabled(el) || isDisabled(clickable)) {
          if (!disabledFound) disabledFound = clickable;
          continue;
        }
        if (found.indexOf(clickable) === -1) found.push(clickable);
      }
      if (!found.length) {
        return disabledFound ? { exists: false, disabled: true, el: disabledFound } : { exists: false, disabled: false, el: null };
      }
      var info = inspectClickNavigation(found[0], platform, 'next');
      info.disabled = false;
      return info;
    });
  }

  function findNextPageControl(platform) {
    var p = platform || (getState() && getState().platform) || '';
    var info = findNextPageControlInfo(p);
    return info && info.exists && info.safe ? info.el : null;
  }

  function findLoadMoreControlInfo(platform) {
    return withDomPass(function () {
      var all = allElements(doc());
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (!isVisible(el) || isDisabled(el)) continue;
        var text = textOf(el);
        if (!text || text.length > 20) continue;
        if (!sc().isSafeLoadMoreLabel(text)) continue;
        var clickable = el;
        try {
          if (el.closest) {
            var anc = el.closest('a,button');
            if (anc && isVisible(anc) && !isDisabled(anc) && sc().isSafeLoadMoreLabel(textOf(anc))) clickable = anc;
          }
        } catch (e) { /* ignore */ }
        var info = inspectClickNavigation(clickable, platform, 'loadMore');
        if (info.safe && info.kind === 'anchor-list' && info.navigationUrl) {
          // 分页/加载更多直链同样仅允许可信列表地址，由引擎在文档间导航。
        }
        return info;
      }
      return { exists: false, el: null };
    });
  }

  function findLoadMoreControl(platform) {
    var p = platform || (getState() && getState().platform) || '';
    var info = findLoadMoreControlInfo(p);
    return info && info.exists && info.safe ? info.el : null;
  }

  function pageSignature() {
    var cards = discoverCards('', null);
    // discoverCards 需要 platform 判断 href；这里用简单可见卡片文本摘要，不涉及 URL 输出。
    var parts = [];
    for (var i = 0; i < cards.length && i < 4; i++) parts.push(hashText(cards[i].text));
    parts.push('n=' + cards.length);
    return hashText(parts.join('|'));
  }

  function signatureFromCards(cards) {
    var list = Array.isArray(cards) ? cards : [];
    var parts = [];
    for (var i = 0; i < list.length && i < 5; i++) parts.push(hashText(list[i].text));
    parts.push('n=' + list.length);
    return hashText(parts.join('|'));
  }

  function cardPageSignature(platform) {
    return withDomPass(function () {
      var cards = [];
      var st = getState();
      if (st && st.historyMode) {
        try { cards = collectHistoryCards(platform, st); } catch (e0) { cards = []; }
        cards = reconcileJdSplitCards(platform, cards);
      } else {
        try { cards = collectExplicitCards(platform); } catch (e) { cards = []; }
        if (!cards.length) {
          try { cards = collectFormalControlCards(platform); } catch (eFc) { cards = []; }
        }
        if (!cards.length) {
          try { cards = collectGenericCards(platform, st); } catch (e2) { cards = []; }
        }
        cards = reconcileJdSplitCards(platform, cards);
      }
      return signatureFromCards(cards);
    });
  }

  var CARRIER_WAYBILL_LABELS = [
    '顺丰速运', '顺丰快递', '顺丰速递', '顺丰',
    '京东物流', '京东快递', '京东快运', '京东',
    '韵达快递', '韵达速递', '韵达快运', '韵达',
    '中通快递', '中通速递', '中通快运', '中通',
    '圆通速递', '圆通快递', '圆通',
    '申通快递', '申通速递', '申通',
    '极兔速递', '极兔快递', '极兔',
    '中国邮政EMS', 'EMS特快专递', '邮政特快专递', '邮政标准快递', '邮政EMS', 'EMS', '邮政快递包裹', '邮政包裹', '中国邮政', '邮政',
    '德邦快递', '德邦物流', '德邦',
    '菜鸟速递', '菜鸟直送', '丹鸟',
    '丰网速运', '丰网',
    '百世快递', '百世快运', '百世汇通', '百世',
    '宅急送',
    '跨越速运', '跨越',
    '安能物流', '安能',
    '优速快递', '优速物流', '优速',
    '天天快递', '天天',
    '递四方', '4PX',
    '顺心捷达',
    '信丰物流', '信丰',
    '壹米滴答',
    '中铁快运'
  ].sort(function (a, b) { return b.length - a.length; });

  function isValidCarrierWaybillToken(raw) {
    var t = String(raw || '').toUpperCase();
    if (!/^[A-Z0-9]{8,24}$/.test(t)) return false;
    if (/^0+$/.test(t)) return false;
    var digits = t.replace(/[^0-9]/g, '');
    if (digits.length < 6) return false;
    if (/^(?:86)?1[3-9]\d{9}$/.test(t)) return false;
    if (/^(?:400|800)\d{7}$/.test(t)) return false;
    if (/^[0-9]+$/.test(t)) {
      if (t.length < 10 || t.length > 20) return false;
      if (t.charAt(0) === '0') return false;
      return true;
    }
    return digits.length >= 8;
  }

  var HISTORY_WAYBILL_LABEL_SOURCE = '快递运单号|物流运单号|运单号码|运单编号|快递单号|物流单号|包裹单号|货运单号|快递编号|物流编号|运单号|物流号码|包裹编号|快递号码|运单编码|物流编码|快递编码|货运编号';
  var HISTORY_TRACE_HEADER_RE = /(?:物流详情|物流信息|物流跟踪|物流状态|物流轨迹|运单详情|包裹物流|配送信息)/;
  var HISTORY_TRACE_STATUS_RE = /(?:已签收|签收成功|已妥投|运输中|正在运输|派送中|正在派送|派件中|待签收|已揽收|已揽件|已发货|已发出|已出库|已到达|到达|已抵达|抵达|已发往|发往|已离开|离开|已中转|中转|转运|分拣|装车|封车|发车|送往|运往|发出|发货完成|验货完成|运送|已投递|已代收|已入库|已上架|已入柜|已投柜|待取件|已取件|已取走|投递|派送|揽收)/;
  var HISTORY_TS_RE = /20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?(?:[T\s]+)\d{1,2}\s*[:时]\s*\d{1,2}(?:\s*[:分]\s*\d{1,2})?\s*秒?/;
  var HISTORY_ORDER_ID_RE = /(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,})/gi;
  var HISTORY_PICKUP_LABEL_RE = /(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令)/g;
  var HISTORY_WAYBILL_LABEL_RE = /(?:快递运单号|物流运单号|运单号码|运单编号|快递单号|物流单号|包裹单号|货运单号|快递编号|物流编号|运单号|物流号码|包裹编号|快递号码|运单编码|物流编码|快递编码|货运编号)/g;

  function escapeHistoryRegex(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function stripHistoryOrderIds(text, orderIds) {
    var out = String(text || '');
    Object.keys(orderIds).forEach(function (oid) {
      if (!oid) return;
      var re = new RegExp('(^|[^A-Za-z0-9])' + escapeHistoryRegex(oid) + '(?![A-Za-z0-9])', 'gi');
      out = out.replace(re, '$1 ');
    });
    return out;
  }

  function historyNormalizeLogisticsText(text) {
    var s = String(text || '').replace(/\r\n?/g, '\n');
    if (!s) return '';
    var orderIds = {};
    var om;
    HISTORY_ORDER_ID_RE.lastIndex = 0;
    while ((om = HISTORY_ORDER_ID_RE.exec(s)) !== null) {
      orderIds[String(om[1] || '').toUpperCase()] = true;
      if (om.index === HISTORY_ORDER_ID_RE.lastIndex) HISTORY_ORDER_ID_RE.lastIndex++;
    }
    var base = Object.keys(orderIds).length ? stripHistoryOrderIds(s, orderIds) : s;
    var additions = [];
    var seen = {};
    function addCanonical(prefix, rawToken) {
      var raw = String(rawToken || '').trim();
      if (/^20\d{2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}(?:[T\s]+\d{1,2})?$/.test(raw)) return;
      var value = raw.replace(/[ \t-]+/g, '').toUpperCase();
      if (!isValidCarrierWaybillToken(value) || orderIds[value]) {
        var first = (raw.split(/[ \t]+/)[0] || '').replace(/[ \t-]+/g, '').toUpperCase();
        value = first;
      }
      if (!isValidCarrierWaybillToken(value) || orderIds[value]) return;
      var key = prefix + '|' + value;
      if (seen[key]) return;
      seen[key] = true;
      additions.push(prefix + '：' + value);
    }
    var aliasSource = CARRIER_WAYBILL_LABELS.join('|');
    var carrierRe = new RegExp('(' + aliasSource + ')(?:[ \\t\\u3000\\u00a0]*\\n?[ \\t\\u3000\\u00a0]*(?:(?:快递单号|物流单号|运单号|运单编号|单号)[ \\t\\u3000\\u00a0]*)?\\n?[ \\t\\u3000\\u00a0]*[:：=]?[ \\t\\u3000\\u00a0]*\\n?[ \\t\\u3000\\u00a0]*)([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'gi');
    var m;
    while ((m = carrierRe.exec(base)) !== null) {
      if (m.index > 0 && /[A-Za-z0-9]/.test(base.charAt(m.index - 1))) {
        if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
        continue;
      }
      addCanonical(m[1], m[2]);
      if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
    }
    var labelRe = new RegExp('(?:' + HISTORY_WAYBILL_LABEL_SOURCE + ')[ \\t\\u3000\\u00a0]*(?:(?:为|是)[ \\t\\u3000\\u00a0]*)?\\n?[ \\t\\u3000\\u00a0]*[:：=]?[ \\t\\u3000\\u00a0]*(?:\\n[ \\t\\u3000\\u00a0]*)?([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'gi');
    while ((m = labelRe.exec(base)) !== null) {
      addCanonical('运单号', m[1]);
      if (m.index === labelRe.lastIndex) labelRe.lastIndex++;
    }
    return additions.length ? (base + '\n' + additions.join('\n')) : base;
  }

  function normalizeJdWeekdayTimes(text) {
    return String(text || '').replace(
      /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*(?:[\/／]\s*|[（(]\s*)?(?:周|星期)[一二三四五六日天]\s*[)）]?\s*/g,
      function (all, y, mo, d) { return y + '-' + mo + '-' + d + ' '; }
    );
  }

  function isSafeTaobaoUnlabeledRackCode(token) {
    var t = String(token || '').replace(/[\s\u3000]+/g, '').toUpperCase();
    if (!t) return false;
    if (t.indexOf('-') !== -1) {
      var parts = t.split('-');
      if (parts.length !== 2 && parts.length !== 3) return false;
      for (var i = 0; i < parts.length; i++) {
        if (!/^[A-Z0-9]{1,4}$/.test(parts[i])) return false;
      }
      var joined = parts.join('');
      var digitsOnly = joined.replace(/[^0-9]/g, '');
      if (digitsOnly.length < 3 || /^0+$/.test(digitsOnly)) return false;
      if (/^\d+$/.test(joined)) {
        if (parts.length === 2) {
          return parts[1].length >= 3;
        }
        if (parts[0].length < 1 || parts[0].length > 2 || parts[1].length < 1 || parts[1].length > 3 ||
          parts[2].length < 2 || parts[2].length > 4) return false;
        var a = +parts[0];
        var b = +parts[1];
        var c = +parts[2];
        if (parts[0].length === 2 && parts[1].length === 2 && parts[2].length === 2 &&
          a >= 1 && a <= 31 && b >= 1 && b <= 12 && c >= 1 && c <= 31) return false;
        if (parts[2].length === 4 && c >= 1900 && c <= 2099) return false;
      }
      return true;
    }
    if (!/^[A-Z0-9]{4,8}$/.test(t)) return false;
    if (/^\d{4,8}$/.test(t)) {
      if (/^0+$/.test(t)) return false;
      if (t.length === 4 && +t >= 1900 && +t <= 2099) return false;
      if (/^20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(t)) return false;
      return true;
    }
    var alphaDigits = t.replace(/[^0-9]/g, '');
    return alphaDigits.length >= 3 && !/^0+$/.test(alphaDigits);
  }

  var TAOBAO_UNLABELED_LINE_RE = /^\s*(?:待取件|待取|等待取件|可取件|请取件|已到站|到站待取|已上架|已入柜|已投柜)\s*[:：]?\s*([A-Za-z0-9]{1,4}(?:-[A-Za-z0-9]{1,4}){1,2}|[A-Za-z0-9]{4,8})(?:\s*复制(?:取件码)?)?\s*$/;

  function findTaobaoUnlabeledRackCodes(text) {
    var out = [];
    var lines = String(text || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var m = TAOBAO_UNLABELED_LINE_RE.exec(lines[i]);
      if (!m) continue;
      var token = m[1].toUpperCase();
      if (!isSafeTaobaoUnlabeledRackCode(token)) continue;
      if (out.indexOf(token) === -1) out.push(token);
    }
    return out;
  }

  function isTrustedTaobaoLogisticsContext(text) {
    var kind = '';
    if (typeof sc().classifyDetailPage === 'function') {
      kind = sc().classifyDetailPage('taobao', pageHref());
      if (kind === 'logistics') return true;
      if (kind !== 'order') return false;
    } else if (listUrlKind('taobao') !== 'detail') {
      return false;
    }
    return /(?:物流详情|物流信息|物流跟踪|物流轨迹|运单详情)/.test(text) &&
      /(?:待取件|待取|驿站|快递柜|代收点|自提)/.test(text) &&
      /(?:极兔|韵达|中通|圆通|申通|顺丰|京东物流|邮政|EMS|运单|快递单号)/.test(text);
  }

  function isTaobaoMarketLogisticsPage() {
    if (typeof sc().classifyDetailPage !== 'function') return false;
    var href = pageHref();
    if (sc().classifyDetailPage('taobao', href) !== 'logistics') return false;
    var parsed = sc().parseHttpsUrl(href);
    return !!(parsed && parsed.hostname === 'market.m.taobao.com' &&
      parsed.pathname === '/app/dinamic/pc-trade-logistics/home.html');
  }

  var TAOBAO_MARKET_HEADER_RE = /(?:物流详情|物流信息|物流跟踪|物流状态|物流轨迹|运单详情|包裹物流|配送信息)/;
  var TAOBAO_MARKET_STATUS_RE = /(?:待取件|待取|等待取件|可取件|请取件|已到站|到站待取|已上架|已入柜|已投柜|已签收|签收成功|已妥投|派送中|正在派送|派件中|待签收|已揽收|已揽件|已发货|已发出|已出库|已到达|到达|已发往|已离开|已中转|已投递|已代收|已入库|已取件|已取走|投递|派送|揽收|离开|发往|运输中|正在运输)/;
  var TAOBAO_MARKET_CARRIER_RE = /(?:极兔|韵达|中通|圆通|申通|顺丰|京东物流|京东快递|邮政|EMS|德邦|菜鸟|丰巢|兔喜)/;
  var TAOBAO_MARKET_RECOMMEND_RE = /(?:猜你喜欢|为你推荐|推荐商品|精选推荐|热卖推荐|好物推荐|相关推荐|更多推荐|猜你|你可能喜欢|看了又看|购买过|店铺推荐|大家都在买|相似推荐)/;
  var TAOBAO_MARKET_RECIPIENT_LINE_RE = /^(?:收(?:\s|[:：]|$)|收货人\s*[:：\s]|收件人\s*[:：\s]|收货地址\s*[:：\s]|收件地址\s*[:：\s]|联系电话\s*[:：]?\s*\+?(?:86[-\s]?)?1[3-9](?:\d|\*){9}|电话\s*[:：]?\s*\+?(?:86[-\s]?)?1[3-9](?:\d|\*){9}|手机号码?\s*[:：]?\s*\+?(?:86[-\s]?)?1[3-9](?:\d|\*){9})/;

  function padMarketPart(value) {
    var s = String(value);
    return s.length < 2 ? ('0' + s) : s;
  }

  // 可信淘宝物流页只展示“今天/昨天/前天 时:分”或“月-日 时:分”时，仅在该页把可见时间补全为完整日期供现有核心解析。
  function normalizeTaobaoMarketMonthDayTimes(text) {
    var s = String(text || '');
    if (!s) return s;
    s = s.replace(/(今天|昨天|前天)[ \t]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)/g,
      function (all, dayWord, hourRaw, minRaw, secRaw) {
        var hour = parseInt(hourRaw, 10);
        var min = parseInt(minRaw, 10);
        var sec = secRaw ? parseInt(secRaw, 10) : 0;
        if (!(hour >= 0 && hour <= 23 && min >= 0 && min <= 59 && sec >= 0 && sec <= 59)) return all;
        var offset = dayWord === '今天' ? 0 : (dayWord === '昨天' ? -1 : -2);
        var dt = new Date();
        dt.setHours(12, 0, 0, 0);
        dt.setDate(dt.getDate() + offset);
        return dt.getFullYear() + '-' + padMarketPart(dt.getMonth() + 1) + '-' + padMarketPart(dt.getDate()) + ' ' +
          padMarketPart(hour) + ':' + padMarketPart(min) +
          (secRaw ? (':' + padMarketPart(sec)) : '');
      });
    var year = String(new Date().getFullYear());
    return s.replace(/(^|[^\d])(?:20(\d{2})[-/.])?(\d{1,2})-(\d{1,2})[ \t]+(\d{1,2}):(\d{2})(?::(\d{2}))?/g,
      function (all, prefix, existingYear, moRaw, dayRaw, hourRaw, minRaw, secRaw) {
        if (existingYear) return all;
        var mo = parseInt(moRaw, 10);
        var day = parseInt(dayRaw, 10);
        var hour = parseInt(hourRaw, 10);
        var min = parseInt(minRaw, 10);
        var sec = secRaw ? parseInt(secRaw, 10) : 0;
        if (!(mo >= 1 && mo <= 12 && day >= 1 && day <= 31 && hour <= 23 && min <= 59 && sec <= 59)) return all;
        var check = new Date(Date.UTC(parseInt(year, 10), mo - 1, day));
        if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== day) return all;
        return prefix + year + '-' + padMarketPart(mo) + '-' + padMarketPart(day) + ' ' +
          padMarketPart(hour) + ':' + padMarketPart(min) +
          (secRaw ? (':' + padMarketPart(sec)) : '');
      });
  }

  function taobaoMarketLineHasSignal(line) {
    var s = String(line || '');
    if (!s) return false;
    if (TAOBAO_MARKET_HEADER_RE.test(s) || TAOBAO_MARKET_STATUS_RE.test(s)) return true;
    if (TAOBAO_MARKET_CARRIER_RE.test(s) && /(?:运单|快递|物流|复制|[A-Z]{2}\d{8,})/i.test(s)) return true;
    if (/(?:取件码|取货码|取件号|提货码|领取码|自提码|运单号|快递单号|物流单号)/.test(s)) return true;
    if (moduleLineHasAnyDetailLabel('taobao', s)) return true;
    if (HISTORY_TS_RE.test(s)) return true;
    if (/(?:今天|昨天|前天)[ \t]+\d{1,2}:\d{2}/.test(s)) return true;
    if (isSafeTaobaoUnlabeledRackCode(s.replace(/\s*复制(?:取件码)?$/, '').trim())) return true;
    return false;
  }

  // 只在可信 market 物流页使用：从页面可见文字中截取上部物流区段，排除收件人区域与底部推荐。
  function taobaoMarketWindowText(rawText) {
    var source = String(rawText || '').replace(/\r\n?/g, '\n');
    if (!source.trim()) return '';
    var lines = source.split('\n').map(function (x) { return sc().oneLine(x); }).filter(Boolean);
    if (!lines.length) return '';
    var start = -1;
    for (var i = 0; i < lines.length; i++) {
      if (TAOBAO_MARKET_HEADER_RE.test(lines[i])) { start = i; break; }
    }
    if (start === -1) {
      for (var j = 0; j < lines.length; j++) {
        if (taobaoMarketLineHasSignal(lines[j])) { start = j; break; }
      }
    }
    if (start === -1) start = 0;
    var kept = [];
    for (var k = start; k < lines.length; k++) {
      var line = lines[k];
      var recIdx = line.search(TAOBAO_MARKET_RECOMMEND_RE);
      var moduleRecIdx = typeof sc().findModuleRecommendCut === 'function'
        ? sc().findModuleRecommendCut('taobao', line) : -1;
      if (moduleRecIdx >= 0 && (recIdx === -1 || moduleRecIdx < recIdx)) recIdx = moduleRecIdx;
      var cutByRecommend = false;
      if (recIdx !== -1) {
        line = line.slice(0, recIdx).trim();
        cutByRecommend = true;
      }
      if (!line) {
        if (cutByRecommend) break;
        continue;
      }
      if (TAOBAO_MARKET_RECIPIENT_LINE_RE.test(line)) break;
      var inlineRecipientIdx = line.search(/\s收\s+(?=[^，,。;；\s]{0,24}(?:[，,]|[0-9*]{4}))/);
      if (inlineRecipientIdx > 0) line = line.slice(0, inlineRecipientIdx).trim();
      if (!line) {
        if (cutByRecommend) break;
        continue;
      }
      kept.push(line);
      if (cutByRecommend) break;
    }
    // “待取件”与无标签货架码/自提柜码分处相邻两个节点时，仅在已截取的物流区段内合并为一行。
    for (var m = 0; m < kept.length - 1; m++) {
      var nextCandidate = kept[m + 1].replace(/\s*复制(?:取件码)?$/, '').trim();
      if (/^(?:待取件|待取|等待取件|可取件|请取件|已到站|到站待取|已上架|已入柜|已投柜)\s*[:：]?$/.test(kept[m]) &&
        isSafeTaobaoUnlabeledRackCode(nextCandidate)) {
        kept[m] = kept[m] + ' ' + nextCandidate;
        kept.splice(m + 1, 1);
        m--;
      }
    }
    var normalizedText = normalizeTaobaoMarketMonthDayTimes(kept.join('\n'));
    var statusTimeSplitRe = new RegExp('\\s+(?=(?:' + TAOBAO_MARKET_STATUS_RE.source +
      ')\\s*20\\d{2}-\\d{1,2}-\\d{1,2}\\s+\\d{1,2}:\\d{2})', 'g');
    return normalizedText.replace(statusTimeSplitRe, '\n');
  }

  function taobaoMarketTraceOnlyText(text) {
    var windowText = String(text || '');
    if (!windowText) return '';
    if (isHistoryTraceOnlyText(windowText)) return windowText;
    var lines = windowText.split('\n');
    var kept = [];
    var blockers = /(?:商品|店铺|实付|实付款|应付|下单时间|合计|总计|交易成功|成交成功|确认收货|加入购物车|订单编号|订单号|交易号|交易编号|全部订单|订单列表|我的订单|订单金额|交易记录|交易明细|订单详情|订单信息|售后|退款|退货|评价|[¥￥]\s*\d+|\d+\s*件)/;
    for (var i = 0; i < lines.length; i++) {
      var line = String(lines[i] || '').trim();
      if (!line) continue;
      if (blockers.test(line)) continue;
      if (/^(?:城市|联系商家|复制|联系电话\s*[:：]?$|展开更多物流明细|收\s|猜你喜欢)/.test(line)) continue;
      if (typeof sc().isModuleRecommendHeading === 'function' && sc().isModuleRecommendHeading('taobao', line)) continue;
      if (TAOBAO_MARKET_HEADER_RE.test(line) || HISTORY_TS_RE.test(line) ||
        TAOBAO_MARKET_STATUS_RE.test(line) || TAOBAO_MARKET_CARRIER_RE.test(line) ||
        moduleLineHasAnyDetailLabel('taobao', line) ||
        /(?:驿站|快递柜|代收点|取件点|取件码|取货码|运单|物流|快递)/.test(line)) {
        kept.push(line);
      }
    }
    var filtered = kept.join('\n');
    return filtered && isHistoryTraceOnlyText(filtered) ? filtered : '';
  }

  function taobaoMarketTextReady(text) {
    var s = String(text || '');
    if (!s.trim()) return false;
    var normalized = normalizeSiteDetailText('taobao', s);
    var ids = identifiersInText(normalized, { historyMode: true, platform: 'taobao', logisticsContext: true });
    if (ids.waybills.length || ids.codes.length) return true;
    var events = countTraceEvents(s);
    if (events > 0 && (TAOBAO_MARKET_HEADER_RE.test(s) || TAOBAO_MARKET_STATUS_RE.test(s))) return true;
    if (events > 0 && /(?:运单|物流单|快递单|包裹单)[^\n]{0,18}(?:[*＊•·]{2,}|[A-Za-z0-9]{2,}[*＊•·]{2,})/.test(s)) return true;
    return false;
  }

  function isRecommendationLikeElement(el) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 14) {
      var cls = (cur.className || '') + ' ' + (cur.id || '') + ' ' +
        (cur.getAttribute ? ((cur.getAttribute('class') || '') + ' ' + (cur.getAttribute('id') || '')) : '');
      if (/(?:^|[\s_-])(?:recommend|recommendation|rcmd|guess|feed|similar|guess-like|like-list)(?:$|[\s_-])/i.test(cls)) return true;
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return false;
  }

  var TAOBAO_MARKET_PICKUP_INFO_RE = /(?:驿站|快递柜|丰巢|自提柜|代收点|取件点|取件码|取货码)/;

  function taobaoMarketTextForRoot(rootEl, cachedBody) {
    var body = doc() && doc().body ? doc().body : null;
    var bodyWin = '';
    var bodyIds = null;
    var bodyEvents = 0;
    var bodyHasStatus = false;
    var bodyHasPickup = false;
    var inBody = !!(body && (!rootEl || rootEl === body || (body.contains && body.contains(rootEl))));
    if (inBody) {
      if (cachedBody && typeof cachedBody.bodyWin === 'string' && cachedBody.bodyIds) {
        bodyWin = cachedBody.bodyWin;
        bodyIds = cachedBody.bodyIds;
        bodyEvents = typeof cachedBody.bodyEvents === 'number' ? cachedBody.bodyEvents : countTraceEvents(bodyWin);
        bodyHasStatus = typeof cachedBody.bodyHasStatus === 'boolean' ? cachedBody.bodyHasStatus : TAOBAO_MARKET_STATUS_RE.test(bodyWin);
        bodyHasPickup = typeof cachedBody.bodyHasPickup === 'boolean' ? cachedBody.bodyHasPickup : TAOBAO_MARKET_PICKUP_INFO_RE.test(bodyWin);
      } else {
        bodyWin = taobaoMarketWindowText(rootText(body));
        bodyIds = identifiersInText(normalizeSiteDetailText('taobao', bodyWin), { historyMode: true, platform: 'taobao', logisticsContext: true });
        bodyEvents = countTraceEvents(bodyWin);
        bodyHasStatus = TAOBAO_MARKET_STATUS_RE.test(bodyWin);
        bodyHasPickup = TAOBAO_MARKET_PICKUP_INFO_RE.test(bodyWin);
      }
    }
    if (rootEl && rootEl !== body) {
      var compact = taobaoMarketWindowText(rootText(rootEl));
      if (taobaoMarketTextReady(compact)) {
        if (!inBody) return compact;
        var compactIds = identifiersInText(normalizeSiteDetailText('taobao', compact), { historyMode: true, platform: 'taobao', logisticsContext: true });
        if (bodyIds.waybills.length > 1 || bodyIds.codes.length > 1) {
          return compact;
        }
        if (compactIds.waybills.length >= bodyIds.waybills.length &&
          compactIds.codes.length >= bodyIds.codes.length &&
          (bodyEvents === 0 || countTraceEvents(compact) >= bodyEvents) &&
          (!bodyHasStatus || TAOBAO_MARKET_STATUS_RE.test(compact)) &&
          (!bodyHasPickup || TAOBAO_MARKET_PICKUP_INFO_RE.test(compact))) {
          return compact;
        }
      }
    }
    if (inBody) return bodyWin;
    return taobaoMarketWindowText(rootText(rootEl || body || doc()));
  }

  // 定位上部物流区段的最小/完整安全容器；推荐区不参与，收件人区域由文本窗口截断。
  function locateTaobaoMarketSection(fromRoot) {
    return withDomPass(function () {
      var base = fromRoot || (doc() && doc().body) || doc();
      var body = doc() && doc().body ? doc().body : base;
      var bodyWin = body ? taobaoMarketWindowText(rootText(body)) : '';
      var bodyIds = identifiersInText(normalizeSiteDetailText('taobao', bodyWin), { historyMode: true, platform: 'taobao', logisticsContext: true });
      var cachedBody = body ? {
        bodyWin: bodyWin,
        bodyIds: bodyIds,
        bodyEvents: countTraceEvents(bodyWin),
        bodyHasStatus: TAOBAO_MARKET_STATUS_RE.test(bodyWin),
        bodyHasPickup: TAOBAO_MARKET_PICKUP_INFO_RE.test(bodyWin)
      } : null;
      var moduleDetailEls = queryModuleSectionElements(base, 'taobao', 'detailSectionSelectors');
      if (moduleDetailEls.length === 1) {
        var modEl = moduleDetailEls[0];
        if (!TAOBAO_MARKET_RECOMMEND_RE.test(modEl.text) &&
          !(typeof sc().findModuleRecommendCut === 'function' && sc().findModuleRecommendCut('taobao', modEl.text) >= 0)) {
          var modTraceEls = queryModuleSectionElements(body || base, 'taobao', 'traceSectionSelectors');
          var modMerged = combineDetailAndTraceTexts(modEl.el, modEl.text, modTraceEls);
          var modWin = taobaoMarketWindowText(modMerged);
          if (taobaoMarketTextReady(modWin)) {
            return { root: modEl.el, text: modWin };
          }
        }
      }
      var candidates = [];
      var candSet = typeof Set === 'function' ? new Set() : null;
      function addCandidate(el) {
        if (!el || el.nodeType !== 1 || isSkippedRegion(el) || !isVisible(el)) return;
        if (candSet) {
          if (candSet.has(el)) return;
          candSet.add(el);
        } else if (candidates.indexOf(el) !== -1) {
          return;
        }
        candidates.push(el);
      }
      if (base && base.nodeType === 1) addCandidate(base);
      var all = allElements(base);
      var quickSignalRe = /(?:取件|驿站|代收|签收|快递|物流|运单|单号|20\d{2}-|\d{1,2}-\d{1,3}-\d{2,4})/;
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (isSkippedRegion(el)) continue;
        var rawTc = '';
        try { rawTc = el.textContent || ''; } catch (e0) { rawTc = ''; }
        var hasOwnInner = Object.prototype.hasOwnProperty.call(el, 'innerText');
        if (!hasOwnInner) {
          if (!rawTc || rawTc.length > 500) continue;
          if (!quickSignalRe.test(rawTc) && !TAOBAO_MARKET_HEADER_RE.test(rawTc) &&
            !TAOBAO_MARKET_STATUS_RE.test(rawTc) && !TAOBAO_MARKET_CARRIER_RE.test(rawTc) &&
            !moduleLineHasAnyDetailLabel('taobao', rawTc)) continue;
        }
        if (!isVisible(el)) continue;
        var quickRaw = '';
        if (!hasOwnInner && rawTc) {
          try { quickRaw = (typeof el.innerText === 'string' && el.innerText) ? el.innerText : rawTc; }
          catch (e) { quickRaw = rawTc; }
        } else {
          try { quickRaw = (typeof el.innerText === 'string' && el.innerText) ? el.innerText : rawTc; }
          catch (e2) { quickRaw = rawTc; }
        }
        var quick = sc().oneLine(quickRaw);
        if (!quick || quick.length > 260) continue;
        if (!taobaoMarketLineHasSignal(quick) && !/(?:取件|驿站|代收|签收|快递|物流)/.test(quick)) continue;
        var cur = el;
        var guard = 0;
        while (cur && cur.nodeType === 1 && guard++ < 30) {
          addCandidate(cur);
          if (cur === base || cur === body || cur === doc().documentElement || cur.tagName === 'HTML') break;
          cur = cur.parentElement;
        }
      }
      var best = null;
      var bestLen = -1;
      for (var c = 0; c < candidates.length; c++) {
        var cand = candidates[c];
        if (isRecommendationLikeElement(cand)) continue;
        var raw = rootText(cand);
        if (!raw || raw.length < 8 || raw.length > MAX_CARD_TEXT * 3) continue;
        if (TAOBAO_MARKET_RECOMMEND_RE.test(raw)) continue;
        if (typeof sc().findModuleRecommendCut === 'function' && sc().findModuleRecommendCut('taobao', raw) >= 0) continue;
        var wt = taobaoMarketWindowText(raw);
        if (!taobaoMarketTextReady(wt)) continue;
        if (raw.length > bestLen) { best = cand; bestLen = raw.length; }
      }
      var root = best || base;
      var text = taobaoMarketTextForRoot(root, cachedBody);
      if (!text) {
        var fallback = base === body ? bodyWin : taobaoMarketTextForRoot(base, cachedBody);
        text = fallback;
      }
      return { root: root, text: text };
    });
  }

  var PDD_ORDER_FIELD_PREFIX_RE = /^(?:订单编号|订单号|交易号|交易编号|订单ID|收货地址|收件地址|收货人|收件人|联系人|联系电话|手机号码?|电话|姓名|地址|商品|店铺|实付款?|应付|下单时间|订单金额|合计|总计|申请退款|再次拼单|评价)/;
  var PDD_LOGISTICS_LINE_RE = /(?:物流详情|物流信息|物流跟踪|物流状态|物流轨迹|取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令|取件点|取货点|取件位置|取件地址|自提点|自提地址|代收点|运单号|快递单号|物流单号|快递运单号|物流运单号|运单编号|待取件|待取|已签收|签收成功|已揽收|已揽件|运输中|派送中|派件中|已发货|已发出|已出库|已到达|已离开|已发往|已投递|已代收|已入库|已上架|已入柜|已投柜|已取件|已取走|驿站|快递柜|丰巢|自提柜|快件|包裹|暂无物流)/;
  var PDD_LOGISTICS_START_RE = /^(?:物流公司|物流|承运商|单号|快递(?!员)|取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令|取件点|取货点|取件位置|取件地址|自提点|自提地址|代收点|运单号|快递单号|物流单号|快递运单号|物流运单号|运单编号|待取件|待取|已签收|签收成功|已揽收|已揽件|运输中|派送中|派件中|已发货|已发出|已出库|已到达|已离开|已发往|已投递|已代收|已入库|已上架|已入柜|已投柜|已取件|已取走|驿站|快递柜|丰巢|自提柜|[\[【]|20\d{2}[-/.])/;
  var PDD_ORDER_ID_ANY_RE = /(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,})/gi;
  var PDD_PICKUP_LABEL_ONLY_RE = /^(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令)\s*[:：]?\s*$/;
  var PDD_WAYBILL_LABEL_ONLY_RE = /^(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|快递编号|物流编号|运单号)\s*[:：]?\s*$/;
  var PDD_RECOMMEND_HEADER_RE = /^(?:猜你喜欢|为你推荐|为您推荐|推荐商品|精选推荐|热卖推荐|好物推荐|相关推荐|更多推荐|你可能喜欢|看了又看|大家都在买|相似推荐|更多好货|精选好物)$/;
  var PDD_CARRIER_PROMO_NOISE_RE = /(?:顺丰|京东|韵达|中通|圆通|申通|极兔|邮政|德邦|菜鸟|丰网|百世|跨越|安能|优速|天天|EMS)(?:包邮|免邮|直发|秒发|发货|次日达|隔日达|同款|专享|特惠|补贴|特卖|低价|领现金|立减|满减|券后|拼单|团购)/gi;

  function pddLineHasCarrierLogisticsToken(line, atStart) {
    var base = String(line || '').replace(PDD_CARRIER_PROMO_NOISE_RE, ' ');
    var s = (typeof sc().stripModuleCarrierPromoNoise === 'function'
      ? sc().stripModuleCarrierPromoNoise('pdd', base) : base).trim();
    if (!s) return false;
    for (var i = 0; i < CARRIER_WAYBILL_LABELS.length; i++) {
      var label = CARRIER_WAYBILL_LABELS[i];
      var idx = atStart ? (s.indexOf(label) === 0 ? 0 : -1) : s.indexOf(label);
      if (idx < 0) continue;
      if (label.length >= 3 || label === 'EMS' || label === '4PX') return true;
      var after = s.slice(idx + label.length);
      if (!after || /^(?:[\s:：=]|(?:快递|速运|速递|物流|快运|单号|运单|包裹|[A-Za-z0-9]))/.test(after)) {
        return true;
      }
    }
    return false;
  }

  function pddCollectOrderIds(text) {
    var ids = {};
    var s = String(text || '');
    var m;
    PDD_ORDER_ID_ANY_RE.lastIndex = 0;
    while ((m = PDD_ORDER_ID_ANY_RE.exec(s)) !== null) {
      var id = String(m[1] || '').toUpperCase();
      if (id) ids[id] = true;
      if (m.index === PDD_ORDER_ID_ANY_RE.lastIndex) PDD_ORDER_ID_ANY_RE.lastIndex++;
    }
    return ids;
  }

  function pddIsOrderInfoLine(line) {
    var s = String(line || '').trim();
    if (!s) return false;
    if (PDD_ORDER_FIELD_PREFIX_RE.test(s)) return true;
    if (/^(?:快递员|配送员|派送员)/.test(s)) {
      var afterActor = s.replace(/^(?:快递员|配送员|派送员)\s*/, '');
      if (!afterActor || !/(?:已|正在|揽收|取件|派送|派件|投递|送达)/.test(afterActor)) return true;
    }
    return false;
  }

  function pddLineStartsLogistics(line) {
    var s = String(line || '').trim();
    if (!s) return false;
    if (PDD_LOGISTICS_START_RE.test(s)) return true;
    if (moduleLineHasAnyDetailLabel('pdd', s)) return true;
    return pddLineHasCarrierLogisticsToken(s, true);
  }

  function pddLineStrongSignal(line) {
    var s = String(line || '');
    if (!s) return false;
    if (PDD_LOGISTICS_LINE_RE.test(s)) return true;
    if (moduleLineHasAnyDetailLabel('pdd', s)) return true;
    if (pddLineHasCarrierLogisticsToken(s, false)) return true;
    if (HISTORY_TS_RE.test(s) && HISTORY_TRACE_STATUS_RE.test(s)) return true;
    return false;
  }

  function pddStripSensitiveTokens(text, orderIds) {
    var out = String(text || '');
    Object.keys(orderIds || {}).forEach(function (id) {
      if (!id) return;
      var esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp('(^|[^A-Za-z0-9])' + esc + '(?![A-Za-z0-9])', 'gi'), '$1 ');
    });
    out = out.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
    out = out.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d[*＊•·]{4,}\d{2,4}(?![A-Za-z0-9])/g, '$1 ');
    out = out.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return out;
  }

  function isValidPddWaybillCandidate(rawToken, orderIds) {
    var raw = String(rawToken || '').trim();
    if (!raw) return '';
    var compact = raw.replace(/[ \t-]+/g, '').toUpperCase();
    if (compact && !(orderIds && orderIds[compact]) &&
      typeof isValidCarrierWaybillToken === 'function' && isValidCarrierWaybillToken(compact)) {
      return compact;
    }
    var first = (raw.split(/[ \t]+/)[0] || '').replace(/[ \t-]+/g, '').toUpperCase();
    if (first && !(orderIds && orderIds[first]) &&
      typeof isValidCarrierWaybillToken === 'function' && isValidCarrierWaybillToken(first)) {
      return first;
    }
    return '';
  }

  function pddHasLogisticsEvidence(rawText) {
    var s = String(rawText || '');
    if (!s.trim()) return false;
    var orderIds = pddCollectOrderIds(s);
    var codeRe = /(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,17})/g;
    var m;
    while ((m = codeRe.exec(s)) !== null) {
      var code = String(m[1] || '').toUpperCase();
      if (code.length >= 4 && code.length <= 16 && /\d{3,}/.test(code) &&
        !/^1[3-9]\d{9}$/.test(code.replace(/-/g, ''))) return true;
      if (m.index === codeRe.lastIndex) codeRe.lastIndex++;
    }
    if (collectModulePickupCodesFromText(s, 'pdd').length) return true;
    if (collectModuleWaybillsFromText(s, 'pdd', orderIds).length) return true;
    var carrierRe = new RegExp('(?:' + CARRIER_WAYBILL_LABELS.join('|') + ')(?:[ \\t\\u3000\\n]*(?:快递单号|物流单号|运单号|运单编号|单号))?[ \\t\\u3000\\n]*[:：=]?[ \\t\\u3000\\n]*([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'g');
    while ((m = carrierRe.exec(s)) !== null) {
      if (isValidPddWaybillCandidate(m[1], orderIds)) return true;
      if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
    }
    var labelRe = /(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号)[ \t\u3000\n]*[:：=]?[ \t\u3000\n]*([A-Za-z0-9](?:[A-Za-z0-9 \t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])/g;
    while ((m = labelRe.exec(s)) !== null) {
      if (isValidPddWaybillCandidate(m[1], orderIds)) return true;
      if (m.index === labelRe.lastIndex) labelRe.lastIndex++;
    }
    return false;
  }

  // 拼多多详情只保留物流区：取件码/取件点/快递公司/运单号/状态轨迹；
  // 订单编号、收货地址、联系人、电话、商品与金额等订单区字段不进入解析文本。
  // 仅轨迹/无有效标识页保持原文本交给历史页尾裁剪/负例判定，避免把噪声裁剪成“仅轨迹”。
  function pddLogisticsWindowText(rawText) {
    var source = String(rawText || '').replace(/\r\n?/g, '\n');
    if (!source.trim()) return '';
    if (!pddHasLogisticsEvidence(source)) return source;
    var orderIds = pddCollectOrderIds(source);
    // 真实页面/离线 DOM 可能把多个字段拼在同一行；在敏感字段与物流标记前切行。
    var markerParts = [
      '订单编号', '订单号', '交易号', '交易编号', '订单ID', '收货地址', '收件地址',
      '收货人', '收件人', '联系人', '联系电话', '手机号码?', '电话', '快递员', '配送员', '派送员',
      '取件码', '取货码', '取件号', '提货码', '领取码', '自提码', '取件密码', '开柜码', '取件口令',
      '取件点', '取货点', '取件位置', '取件地址', '自提点', '自提地址',
      '快递运单号', '物流运单号', '运单编号', '快递单号', '物流单号', '包裹单号', '货运单号', '运单号',
      '物流详情', '物流信息', '物流跟踪', '物流状态', '物流轨迹', '暂无物流信息', '暂无物流详情', '暂无物流记录', '暂无物流轨迹',
      '已签收', '签收成功', '已揽收', '已揽件', '运输中', '派送中', '派件中', '已发货', '已发出', '已出库',
      '已到达', '已离开', '已发往', '已投递', '已代收', '已入库', '已上架', '已入柜', '已投柜', '已取件', '已取走',
      '待取件', '待取', '丰巢', '菜鸟驿站', '驿站', '快递柜', '自提柜', '代收点'
    ].concat(CARRIER_WAYBILL_LABELS);
    var moduleLabels = moduleAllDetailLabels('pdd');
    for (var ml = 0; ml < moduleLabels.length; ml++) {
      markerParts.push(escapeHistoryRegex(moduleLabels[ml]));
    }
    var markerAlt = markerParts.join('|');
    // 只在明确的拼接边界切行：复制按钮后，或纯数字/】后紧跟下一字段；
    // 不把“丰巢快递柜”“【代收点】...取件码”等自然短语切碎。
    source = source.replace(new RegExp('(复制)(?=(?:' + markerAlt + '))', 'g'), '$1\n');
    source = source.replace(new RegExp('([ \\t]+)(?=(?:' + markerAlt + '))', 'g'), '$1\n');
    source = source.replace(new RegExp('([0-9】\\]])\\s*(?=(?:' + markerAlt + '))', 'g'), '$1\n');
    // 状态/轨迹行与地址等同句拼接时，至少在状态词前断开，避免地址整行被丢弃时丢掉物流状态。
    var statusAlt = '已签收|签收成功|已揽收|已揽件|运输中|派送中|派件中|已发货|已发出|已出库|已到达|已离开|已发往|已投递|已代收|已入库|已上架|已入柜|已投柜|已取件|已取走|待取件|待取';
    source = source.replace(new RegExp('([^\\n])(?=(?:' + statusAlt + '))', 'g'), '$1\n');
    // 订单字段可能是“标签\n值”两行；补收下一行纯 token 订单号。
    var rawLines = source.split('\n').map(function (x) { return sc().oneLine(x); });
    for (var oi = 0; oi < rawLines.length - 1; oi++) {
      if (/^(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*$/.test(rawLines[oi]) &&
        /^[A-Za-z0-9_-]{4,}$/.test(rawLines[oi + 1])) {
        orderIds[rawLines[oi + 1].toUpperCase()] = true;
      }
    }
    var kept = [];
    var pendingKind = '';
    var skipNonStrong = false;
    for (var i = 0; i < rawLines.length; i++) {
      var line = rawLines[i];
      if (!line) continue;
      if (kept.length > 0 && (PDD_RECOMMEND_HEADER_RE.test(line) ||
        (typeof sc().isModuleRecommendHeading === 'function' && sc().isModuleRecommendHeading('pdd', line)))) break;
      if (pddIsOrderInfoLine(line)) {
        pendingKind = '';
        skipNonStrong = true;
        continue;
      }
      if (skipNonStrong) {
        if (!pddLineStartsLogistics(line)) continue;
        skipNonStrong = false;
      }
      if (/^复制(?:单号|运单号|取件码)?$/.test(line)) continue;
      if ((pendingKind === 'pickup' || pendingKind === 'waybill') && /^[:：=]+$/.test(line)) {
        if (kept.length && !/[:：=]\s*$/.test(kept[kept.length - 1])) kept[kept.length - 1] += '：';
        continue;
      }
      if (PDD_PICKUP_LABEL_ONLY_RE.test(line) || isModulePickupLabelOnlyLine('pdd', line)) {
        pendingKind = 'pickup';
        kept.push(line);
        continue;
      }
      if (PDD_WAYBILL_LABEL_ONLY_RE.test(line) || isModuleLabelOnlyLine('pdd', 'waybillLabels', line) || (pendingKind === 'waybill' && /^单号\s*[:：=]?\s*$/.test(line))) {
        pendingKind = 'waybill';
        kept.push(line);
        continue;
      }
      if (isModuleLabelOnlyLine('pdd', 'carrierLabels', line)) {
        pendingKind = 'carrier';
        kept.push(line);
        continue;
      }
      var carrierOnly = false;
      for (var c = 0; c < CARRIER_WAYBILL_LABELS.length; c++) {
        if (new RegExp('^' + CARRIER_WAYBILL_LABELS[c] + '\\s*[:：]?\\s*$').test(line)) {
          carrierOnly = true;
          break;
        }
      }
      if (carrierOnly) {
        pendingKind = 'waybill';
        kept.push(line);
        continue;
      }
      if (pendingKind === 'pickup' || pendingKind === 'waybill' || pendingKind === 'carrier') {
        var strippedLine = line;
        var hasLeadColon = /^[:：=]+\s*/.test(strippedLine);
        if (hasLeadColon) {
          strippedLine = strippedLine.replace(/^[:：=]+\s*/, '');
          if (kept.length && !/[:：=]\s*$/.test(kept[kept.length - 1])) kept[kept.length - 1] += '：';
        }
        strippedLine = strippedLine.replace(/\s*复制(?:单号|运单号|取件码)?$/, '').trim();
        if (pendingKind === 'pickup' && /^[A-Za-z0-9][A-Za-z0-9-]{2,20}$/.test(strippedLine)) {
          kept.push(strippedLine);
          pendingKind = '';
          continue;
        }
        if (pendingKind === 'waybill' && /^[A-Za-z0-9][A-Za-z0-9 \t-]{5,32}$/.test(strippedLine)) {
          kept.push(strippedLine);
          pendingKind = '';
          continue;
        }
        if (pendingKind === 'carrier' && strippedLine && strippedLine.length <= 40 && !pddIsOrderInfoLine(strippedLine)) {
          kept.push(strippedLine);
          pendingKind = '';
          continue;
        }
      }
      pendingKind = '';
      var cleanedLine = line.replace(/\s*复制(?:单号|运单号|取件码)?$/, '').trim();
      if (pddLineStrongSignal(cleanedLine)) {
        kept.push(cleanedLine);
        continue;
      }
      if (HISTORY_TS_RE.test(cleanedLine) && kept.length && pddLineStrongSignal(kept[kept.length - 1])) {
        kept.push(cleanedLine);
      }
    }
    if (!kept.length) return '';
    var out = pddStripSensitiveTokens(kept.join('\n'), orderIds);
    if (!out.trim()) return '';
    return sc().cleanText(out);
  }

  function normalizePddDetailText(rawText) {
    var text = String(rawText || '');
    if (!text.trim()) return text;
    var orderIds = pddCollectOrderIds(text);
    var additions = [];
    var seen = {};
    var aliasSource = CARRIER_WAYBILL_LABELS.join('|');
    function addToken(prefix, rawToken) {
      var raw = String(rawToken || '').trim();
      var token = raw.replace(/[ \t-]+/g, '').toUpperCase();
      var valid = function (value) {
        return !!(value && !orderIds[value] && !seen[value] &&
          (typeof isValidCarrierWaybillToken !== 'function' || isValidCarrierWaybillToken(value)));
      };
      if (!valid(token)) {
        var first = (raw.split(/[ \t]+/)[0] || '').replace(/[ \t-]+/g, '').toUpperCase();
        token = valid(first) ? first : '';
      }
      if (!valid(token)) return;
      seen[token] = true;
      var outLabel = (prefix && prefix !== '运单号') ? prefix : '运单号';
      additions.push(outLabel + '：' + token);
    }
    // 只有明确冒号/等号（允许冒号前后换行或数字间空格）才补规范单号；
    // 不把正式模式无冒号的“快递公司\n数字”扩宽解析，保留原安全边界。
    var carrierRe = new RegExp('(' + aliasSource + ')[ \\t\\u3000]*\\n?[ \\t\\u3000]*(?:(?:快递单号|物流单号|运单号|运单编号|单号)[ \\t\\u3000]*)?\\n?[ \\t\\u3000]*(?:[:：=])[ \\t\\u3000]*\\n?[ \\t\\u3000]*([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'gi');
    var m;
    while ((m = carrierRe.exec(text)) !== null) {
      addToken(m[1], m[2]);
      if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
    }
    var labelRe = /(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号)[ \t\u3000]*\n?[ \t\u3000]*(?:[:：=])[ \t\u3000]*\n?[ \t\u3000]*([A-Za-z0-9](?:[A-Za-z0-9 \t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])/g;
    while ((m = labelRe.exec(text)) !== null) {
      addToken('运单号', m[1]);
      if (m.index === labelRe.lastIndex) labelRe.lastIndex++;
    }
    if (!additions.length) return text;
    return text + '\n' + additions.join('\n');
  }

  function normalizeSiteDetailText(platform, rawText) {
    var text = String(rawText || '');
    if (!text) return text;
    if (platform === 'jd') {
      return normalizeJdWeekdayTimes(text);
    }
    if (platform === 'pdd') {
      return normalizePddDetailText(text);
    }
    if (platform === 'taobao') {
      var codes = findTaobaoUnlabeledRackCodes(text);
      if (!codes.length) return text;
      if (isTrustedTaobaoLogisticsContext(text)) {
        var existing = {};
        var labelRe = /(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令)\s*(?:(?:为|是)\s*)?[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,17})/g;
        var lm;
        while ((lm = labelRe.exec(text)) !== null) {
          existing[String(lm[1] || '').toUpperCase()] = true;
          if (lm.index === labelRe.lastIndex) labelRe.lastIndex++;
        }
        var additions = [];
        for (var i = 0; i < codes.length; i++) {
          if (!existing[codes[i].toUpperCase()]) additions.push('取件码：' + codes[i]);
        }
        return additions.length ? (text + '\n' + additions.join('\n')) : text;
      }
      var lines = text.split('\n');
      var changed = false;
      for (var j = 0; j < lines.length; j++) {
        var m = TAOBAO_UNLABELED_LINE_RE.exec(lines[j]);
        if (!m) continue;
        if (!isSafeTaobaoUnlabeledRackCode(m[1])) continue;
        lines[j] = lines[j].replace(m[1], '');
        changed = true;
      }
      return changed ? lines.join('\n') : text;
    }
    return text;
  }

  function normalizeExtractionText(platform, rawText, historyMode) {
    var t = historyMode ? historyNormalizeLogisticsText(rawText) : String(rawText || '');
    var out = normalizeSiteDetailText(platform, t);
    if (platform && moduleExtractLabels(platform, 'waybillLabels').length) {
      var orderIds = collectTextOrderIds(out);
      var modWaybills = collectModuleWaybillsFromText(out, platform, orderIds);
      if (modWaybills.length) {
        var existing = {};
        var legacyWbRe = /(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号)\s*(?:(?:为|是)\s*)?[:：]?\s*([A-Za-z0-9]{6,24})(?![A-Za-z0-9])/g;
        var em;
        while ((em = legacyWbRe.exec(out)) !== null) {
          existing[String(em[1] || '').toUpperCase()] = true;
          if (em.index === legacyWbRe.lastIndex) legacyWbRe.lastIndex++;
        }
        var extra = [];
        for (var mw = 0; mw < modWaybills.length; mw++) {
          if (!existing[modWaybills[mw]]) extra.push('运单号：' + modWaybills[mw]);
        }
        if (extra.length) out = out + '\n' + extra.join('\n');
      }
    }
    return out;
  }

  function countTraceEvents(text) {
    var lines = normalizeHistoryTraceLineBreaks(text).split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    var count = 0;
    var used = {};
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var hasTs = HISTORY_TS_RE.test(line);
      var hasStatus = HISTORY_TRACE_STATUS_RE.test(line);
      if (hasTs && hasStatus) {
        count++;
        used[i] = true;
      }
    }
    for (var j = 0; j < lines.length; j++) {
      if (used[j] || !HISTORY_TS_RE.test(lines[j]) || HISTORY_TRACE_STATUS_RE.test(lines[j])) continue;
      var rest = lines[j].replace(HISTORY_TS_RE, '').replace(/[\s【】\[\]()（）|·,，。:：\-—~～]/g, '');
      if (rest.length > 8) continue;
      var neighbor = '';
      if (j > 0 && !used[j - 1] && HISTORY_TRACE_STATUS_RE.test(lines[j - 1]) && !HISTORY_TS_RE.test(lines[j - 1])) neighbor = lines[j - 1];
      else if (j + 1 < lines.length && !used[j + 1] && HISTORY_TRACE_STATUS_RE.test(lines[j + 1]) && !HISTORY_TS_RE.test(lines[j + 1])) neighbor = lines[j + 1];
      if (neighbor) { count++; used[j] = true; }
    }
    return count;
  }

  function isHistoryTraceOnlyText(text) {
    var s = String(text || '');
    if (!s.trim()) return false;
    if (/(?:实付|实付款|应付|下单时间|店铺|商品|合计|总计|交易成功|确认收货|加入购物车|订单编号|订单号|交易号|全部订单|订单列表|我的订单|订单金额)/.test(s)) return false;
    var events = countTraceEvents(s);
    if (!events) return false;
    var hasHeader = HISTORY_TRACE_HEADER_RE.test(s);
    var hasMasked = /(?:运单|物流单|快递单|包裹单)[^\n]{0,18}(?:[*＊•·]{2,}|[A-Za-z0-9]{2,}[*＊•·]{2,})/.test(s);
    return hasHeader || hasMasked || events >= 2;
  }

  var HISTORY_TRACE_TITLE_LINE_RE = /^(?:物流详情|物流信息|物流跟踪|物流状态|物流轨迹|运单详情|包裹物流|配送信息)\s*[:：]?$/;
  var HISTORY_TRACE_TAIL_ORDER_RE = /^(?:订单编号|订单号)\s*[:：#]?\s*[A-Za-z0-9_-]{4,}$/;
  var HISTORY_TRACE_TAIL_NOISE_RES = [
    /^(?:收货地址|收件地址|地址)\s*[:：]?\s*\S.*$/,
    /^(?:收货人|收件人|联系人|姓名)\s*[:：]\s*\S.*$/,
    /^(?:联系电话|电话|手机号码?)\s*[:：]?\s*[0-9+\-*＊•·\s]{7,}$/
  ];
  var HISTORY_TRACE_TAIL_BLOCKER_RE = /(?:实付|实付款|应付|下单时间|店铺|商品|合计|总计|交易成功|成交成功|确认收货|加入购物车|订单编号|订单号|交易号|交易编号|全部订单|订单列表|我的订单|订单金额|交易记录|交易明细|订单详情|订单信息|售后|退款|退货|评价|[¥￥]\s*\d+|\d+\s*件)/;
  var HISTORY_TRACE_PREFIX_BLOCKER_RE = /(?:实付|实付款|应付|下单时间|店铺|商品|合计|总计|交易成功|成交成功|确认收货|加入购物车|订单编号|订单号|交易号|交易编号|全部订单|订单列表|我的订单|订单金额|交易记录|交易明细|订单详情|订单信息|售后|退款|退货|评价|[¥￥]\s*\d+|\d+\s*件)/;
  var HISTORY_TRACE_MASKED_RE = /(?:运单|物流单|快递单|包裹单)[^\n]{0,18}(?:[*＊•·]{2,}|[A-Za-z0-9]{2,}[*＊•·]{2,})/;
  var HISTORY_TRACE_HEADER_COUNT_RE = new RegExp(HISTORY_TRACE_HEADER_RE.source, 'g');
  var HISTORY_TRACE_BREAK_LABEL_RE = new RegExp('(?:' + HISTORY_WAYBILL_LABEL_SOURCE + '|订单编号|订单号|交易编号|交易号|订单ID|收货地址|收件地址|地址|收货人|收件人|联系人|姓名|联系电话|电话|手机号码?)', 'g');
  var HISTORY_TRACE_STATUS_START_RE = new RegExp('^' + HISTORY_TRACE_STATUS_RE.source);

  // 离线 DOM 的 innerText 可能不把 <br> 转成换行；仅在轨迹文本内部补回逻辑换行，不改变内容与顺序。
  function normalizeHistoryTraceLineBreaks(text) {
    var s = String(text || '').replace(/\r\n?/g, '\n');
    if (!s) return '';
    var splitLines = s.split('\n');
    var outLines = [];
    for (var i = 0; i < splitLines.length; i++) {
      var line = splitLines[i];
      var tsRe = new RegExp(HISTORY_TS_RE.source, 'g');
      var matches = [];
      var tm;
      while ((tm = tsRe.exec(line)) !== null) {
        matches.push({ start: tm.index, end: tsRe.lastIndex });
        if (tsRe.lastIndex === tm.index) tsRe.lastIndex++;
      }
      if (matches.length >= 2) {
        var rebuilt = '';
        var pos = 0;
        for (var m = 0; m < matches.length - 1; m++) {
          var after = line.slice(matches[m].end);
          var nextNonSpace = after.replace(/^\s+/, '');
          if (!HISTORY_TRACE_STATUS_START_RE.test(nextNonSpace)) continue;
          if (matches[m + 1].start < matches[m].end) continue;
          var skipTo = matches[m].end + (after.length - nextNonSpace.length);
          rebuilt += line.slice(pos, matches[m].end) + '\n';
          pos = skipTo;
        }
        rebuilt += line.slice(pos);
        line = rebuilt;
      }
      var pieces = line.split('\n');
      for (var p = 0; p < pieces.length; p++) {
        var piece = pieces[p];
        var rebuiltPiece = '';
        var last = 0;
        HISTORY_TRACE_BREAK_LABEL_RE.lastIndex = 0;
        var lm;
        while ((lm = HISTORY_TRACE_BREAK_LABEL_RE.exec(piece)) !== null) {
          if (lm.index > last && lm.index > 0) {
            rebuiltPiece += piece.slice(last, lm.index) + '\n';
            last = lm.index;
          }
          if (lm.index === HISTORY_TRACE_BREAK_LABEL_RE.lastIndex) HISTORY_TRACE_BREAK_LABEL_RE.lastIndex++;
        }
        rebuiltPiece += piece.slice(last);
        outLines.push(rebuiltPiece);
      }
    }
    return outLines.join('\n');
  }

  // 仅在历史模式且页尾只有单笔订单号与地址/电话等噪声时裁剪页尾，保留轨迹正文供现有仅轨迹判定。
  function stripHistoryTraceTail(text) {
    var raw = normalizeHistoryTraceLineBreaks(text);
    if (!raw.trim()) return '';
    var lines = raw.split('\n');
    var headerMatches = raw.match(HISTORY_TRACE_HEADER_COUNT_RE);
    if (!headerMatches || headerMatches.length !== 1) return '';
    var orderCount = 0;
    var tailStart = lines.length;
    for (var i = lines.length - 1; i >= 0; i--) {
      var line = String(lines[i] || '').trim();
      if (!line) { tailStart = i; continue; }
      if (HISTORY_TRACE_TAIL_ORDER_RE.test(line)) {
        orderCount++;
        if (orderCount > 1) return '';
        tailStart = i;
        continue;
      }
      var noise = false;
      for (var n = 0; n < HISTORY_TRACE_TAIL_NOISE_RES.length; n++) {
        if (HISTORY_TRACE_TAIL_NOISE_RES[n].test(line)) { noise = true; break; }
      }
      if (!noise) break;
      if (HISTORY_TRACE_TAIL_BLOCKER_RE.test(line)) return '';
      tailStart = i;
    }
    if (orderCount !== 1 || tailStart <= 0 || tailStart >= lines.length) return '';
    var prefix = lines.slice(0, tailStart).join('\n').replace(/\s+$/, '');
    if (!prefix.trim()) return '';
    var prefixHeaders = prefix.match(HISTORY_TRACE_HEADER_COUNT_RE);
    if (!prefixHeaders || prefixHeaders.length !== 1) return '';
    var prefixLines = prefix.split('\n');
    var titleLines = 0;
    for (var p = 0; p < prefixLines.length; p++) {
      var pl = String(prefixLines[p] || '').trim();
      if (!pl) continue;
      if (HISTORY_TRACE_TITLE_LINE_RE.test(pl)) titleLines++;
      if (HISTORY_TRACE_TAIL_ORDER_RE.test(pl)) return '';
      for (var q = 0; q < HISTORY_TRACE_TAIL_NOISE_RES.length; q++) {
        if (HISTORY_TRACE_TAIL_NOISE_RES[q].test(pl)) return '';
      }
    }
    if (titleLines !== 1) return '';
    if (HISTORY_TRACE_PREFIX_BLOCKER_RE.test(prefix)) return '';
    if (/(?:\+?86[-\s]?)?1[3-9]\d{9}/.test(prefix)) return '';
    if (!HISTORY_TRACE_MASKED_RE.test(prefix)) return '';
    if (countTraceEvents(prefix) < 2) return '';
    if (!isHistoryTraceOnlyText(prefix)) return '';
    return prefix;
  }

  function historyTraceOnlySourceText(text) {
    var trimmed = stripHistoryTraceTail(text);
    return trimmed || String(text || '');
  }

  function hasLoadingShellText(text) {
    return /(?:加载中|正在加载|载入中|请稍候|数据加载|loading)/i.test(String(text || ''));
  }

  function countVisibleIframes(rootEl) {
    var all = allElements(rootEl || doc());
    var count = 0;
    for (var i = 0; i < all.length; i++) {
      if (all[i].tagName === 'IFRAME' && isVisible(all[i])) count++;
    }
    return count;
  }

  function countRegexHits(text, re) {
    var s = String(text || '');
    var m;
    var count = 0;
    re.lastIndex = 0;
    while ((m = re.exec(s)) !== null) {
      count++;
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return count;
  }

  function isValidDriverPickupCode(rawToken) {
    var t = String(rawToken || '').replace(/[\s\u3000]+/g, '').toUpperCase();
    t = t.replace(/^[【\[（(]+/, '').replace(/[】\]）)]+$/, '').trim();
    if (!t || t.length < 4 || t.length > 16) return '';
    if (!/^[A-Z0-9][A-Z0-9-]*$/.test(t)) return '';
    if (t.charAt(0) === '-' || t.charAt(t.length - 1) === '-' || t.indexOf('--') !== -1) return '';
    var digits = t.replace(/[^0-9]/g, '');
    if (digits.length < 3 || /^0+$/.test(digits)) return '';
    if (/^[0-9-]+$/.test(t) && digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) return '';
    if (t.indexOf('-') !== -1) {
      var parts = t.split('-');
      if (parts.length < 2 || parts.length > 4) return '';
      for (var i = 0; i < parts.length; i++) {
        if (!/^[A-Z0-9]{1,4}$/.test(parts[i])) return '';
      }
      if (/^[0-9-]+$/.test(t) && parts.length === 3) {
        if (parts[0].length > 2 || parts[1].length > 3 || parts[2].length < 2 || parts[2].length > 4) return '';
        if (parts[2].length === 4 && +parts[2] >= 1900 && +parts[2] <= 2099) return '';
      }
      return t;
    }
    if (!/^[A-Z0-9]+$/.test(t)) return '';
    if (t.length < 4 || t.length > 12) return '';
    return t;
  }

  function identifiersInText(text, options) {
    var opts = options || {};
    var historyMode = !(opts.historyMode === false);
    var platform = typeof opts.platform === 'string' ? opts.platform : '';
    var s = historyMode ? historyNormalizeLogisticsText(text) : String(text || '');
    var waybills = {};
    var codes = {};
    var wbLabelRe = /(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号)\s*(?:(?:为|是)\s*)?[:：]?\s*([A-Za-z0-9]{6,24})(?![A-Za-z0-9])/g;
    var m;
    while ((m = wbLabelRe.exec(s)) !== null) {
      waybills[m[1].toUpperCase()] = true;
      if (m.index === wbLabelRe.lastIndex) wbLabelRe.lastIndex++;
    }
    var carrierRe = new RegExp(
      '(^|[^A-Za-z0-9])(' + CARRIER_WAYBILL_LABELS.join('|') + ')[ \\t\\u3000]*[:：][ \\t\\u3000]*([A-Za-z0-9]{8,24})(?![A-Za-z0-9])',
      'gi'
    );
    while ((m = carrierRe.exec(s)) !== null) {
      if (isValidCarrierWaybillToken(m[3])) waybills[m[3].toUpperCase()] = true;
      if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
    }
    var prefixRe = /(^|[^A-Za-z0-9])(JD[A-Za-z0-9]{8,20}|SF\d{10,18}|YT\d{10,18}|JT\d{10,18})(?![A-Za-z0-9])/g;
    while ((m = prefixRe.exec(s)) !== null) {
      waybills[m[2].toUpperCase()] = true;
      if (m.index === prefixRe.lastIndex) prefixRe.lastIndex++;
    }
    var codeRe = /(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令)\s*(?:(?:为|是)\s*)?[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,17})/g;
    while ((m = codeRe.exec(s)) !== null) {
      var validCode = isValidDriverPickupCode(m[1]);
      if (validCode) codes[validCode] = true;
      if (m.index === codeRe.lastIndex) codeRe.lastIndex++;
    }
    if (platform && moduleExtractLabels(platform, 'waybillLabels').length) {
      var inWbContext = opts.logisticsContext === true || isModuleLogisticsTextContext(platform, s);
      if (inWbContext) {
        var orderIds = collectTextOrderIds(s);
        var moduleWaybills = collectModuleWaybillsFromText(s, platform, orderIds);
        for (var mw = 0; mw < moduleWaybills.length; mw++) {
          if (moduleWaybills[mw]) waybills[moduleWaybills[mw]] = true;
        }
      }
    }
    if (platform && Object.keys(codes).length === 0 && moduleExtractLabels(platform, 'pickupCodeLabels').length) {
      var inLogisticsContext = opts.logisticsContext === true || isModuleLogisticsTextContext(platform, s);
      if (inLogisticsContext) {
        var moduleCodes = collectModulePickupCodesFromText(s, platform);
        for (var mc = 0; mc < moduleCodes.length; mc++) {
          if (moduleCodes[mc]) codes[moduleCodes[mc]] = true;
        }
      }
    }
    return {
      waybills: Object.keys(waybills),
      codes: Object.keys(codes)
    };
  }

  function collectDeclaredParcelNumbers(text) {
    var s = String(text || '');
    var markerNums = {};
    var maxTotal = 0;
    var re = /(?:^|\n|\s)包裹\s*(\d+)(?:\s*\/\s*(\d+))?/g;
    var mm;
    while ((mm = re.exec(s)) !== null) {
      var n = parseInt(mm[1], 10) || 0;
      var m = mm[2] ? (parseInt(mm[2], 10) || 0) : 0;
      var after = s.slice(mm.index + mm[0].length);
      if (mm[2]) {
        // 排除形如“包裹 12/24”的月/日日期误判；保留“包裹 1/2”“包裹 2/2”“包裹 2/3”等真实分包。
        var looksLikeMonthDay = n >= 2 && n <= 12 && m >= 13 && m <= 31;
        if (n >= 1 && n <= m && m <= 50 && !looksLikeMonthDay && !/^\/\d/.test(after) && !/^\s+\d{1,2}:\d{2}/.test(after)) {
          markerNums[String(n)] = true;
          maxTotal = Math.max(maxTotal, m);
        }
      } else {
        if (n >= 1 && n <= 50 && !/^[-./:年月日时分秒元块折%gGkKmMcC个件只袋盒瓶箱天楼栋幢座单元室层号店]/.test(after)) {
          markerNums[String(n)] = true;
        }
      }
      if (mm.index === re.lastIndex) re.lastIndex++;
    }
    return { nums: Object.keys(markerNums), maxTotal: maxTotal };
  }

  function detectDeclaredPackages(text) {
    var s = String(text || '');
    var declared = 0;
    var lines = s.split(/\n+/);
    var totalRe = /共\s*(\d+)\s*(?:个|件)?(?:包裹|快件)/g;
    var noticeCtxRe = /(?:驿站|代收点|快递柜|本站|门店|网点|合并|累计|共有|您的快件|您的包裹)[^\n，。；]{0,16}共\s*\d/;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line || HISTORY_TS_RE.test(line) || noticeCtxRe.test(line)) continue;
      totalRe.lastIndex = 0;
      var tm;
      while ((tm = totalRe.exec(line)) !== null) {
        var count = parseInt(tm[1], 10) || 0;
        if (count >= 1 && count <= 50) declared = Math.max(declared, count);
        if (tm.index === totalRe.lastIndex) totalRe.lastIndex++;
      }
    }
    var parcelInfo = collectDeclaredParcelNumbers(s);
    declared = Math.max(declared, parcelInfo.maxTotal, parcelInfo.nums.length);
    return declared > 0 && declared <= 50 ? declared : 0;
  }

  function findPackageBlockElements(fromRoot, platform) {
    var base = fromRoot || doc();
    if (platform && moduleExtractSelectors(platform, 'detailSectionSelectors').length) {
      var modBlocks = queryModuleSectionElements(base, platform, 'detailSectionSelectors').filter(function (item) {
        return /(?:物流|快递|运单|取件码|取货码|签收|派送|揽收|驿站|快递柜|到达|发出|运输|包裹|快件|暂无物流)/.test(item.text) ||
          moduleLineHasAnyDetailLabel(platform, item.text) || countTraceEvents(item.text) > 0;
      });
      if (modBlocks.length >= 2) return modBlocks;
    }
    var selectors = [
      '[data-package-id]', '[data-parcel-id]', '[class*="package-item"]', '[class*="package_item"]',
      '[class*="package-card"]', '[class*="package_"]', '[class*="parcel-item"]', '[class*="parcel_"]',
      '[class*="shipment-item"]', '[class*="shipment_"]', '[class*="package"]', '[class*="parcel"]',
      '[class*="shipment"]', '[id*="package-"]'
    ];
    var seen = [];
    var cands = [];
    if (base.nodeType === 1 && base.matches) {
      for (var s0 = 0; s0 < selectors.length; s0++) {
        try { if (base.matches(selectors[s0])) { cands.push(base); break; } } catch (e0) { /* ignore */ }
      }
    }
    for (var s = 0; s < selectors.length; s++) {
      var list;
      try { list = base.querySelectorAll(selectors[s]); } catch (e) { list = []; }
      for (var i = 0; i < list.length; i++) {
        if (seen.indexOf(list[i]) !== -1) continue;
        seen.push(list[i]);
        var el = list[i];
        if (!isVisible(el) || isSkippedRegion(el)) continue;
        var text = rootText(el);
        if (text.length < 12 || text.length > 15000) continue;
        if (!/(?:物流|快递|运单|取件码|取货码|签收|派送|揽收|驿站|快递柜|到达|发出|运输|包裹|快件)/.test(text)) continue;
        cands.push({ el: el, text: text });
      }
    }
    // 保留最内层包裹容器（如果外层 package-list 同时命中）。
    var sorted = cands.slice().sort(function (a, b) { return a.text.length - b.text.length; });
    var kept = [];
    for (var k = 0; k < sorted.length; k++) {
      var containsSmaller = false;
      for (var j = 0; j < k; j++) {
        if (typeof sorted[k].el.contains === 'function' && sorted[k].el.contains(sorted[j].el)) {
          containsSmaller = true;
          break;
        }
      }
      if (!containsSmaller) kept.push(sorted[k]);
    }
    return sortByDomOrder(kept, function (x) { return x.el; }, base);
  }

  function findPackageTabs(fromRoot) {
    var all = allElements(fromRoot || doc());
    var tabs = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isDisabled(el)) continue;
      var text = textOf(el);
      if (!text || text.length > 16) continue;
      if (!sc().isSafePackageTabLabel(text)) continue;
      var clickable = el;
      try {
        if (el.closest) {
          var anc = el.closest('button,a,li,[role="tab"],[role="button"]');
          if (anc && isVisible(anc) && !isDisabled(anc) && sc().isSafePackageTabLabel(textOf(anc))) clickable = anc;
        }
      } catch (e) { /* ignore */ }
      var tag = clickable.tagName;
      var role = clickable.getAttribute ? (clickable.getAttribute('role') || '') : '';
      var cls = (clickable.className || '') + ' ' + (clickable.getAttribute ? (clickable.getAttribute('class') || '') : '');
      if (!(tag === 'BUTTON' || tag === 'A' || tag === 'LI' || role === 'tab' || role === 'button' ||
        /(?:tab|switch|btn|button|radio)/i.test(cls))) continue;
      if (tabs.indexOf(clickable) === -1) tabs.push(clickable);
    }
    return tabs;
  }

  function extractFromRoot(platform, fromRoot, options) {
    return withDomPass(function () {
      var opts = options || {};
      var historyMode = opts.historyMode === true;
      var marketMode = platform === 'taobao' && isTaobaoMarketLogisticsPage();
      var rootEl = fromRoot || doc().body;
      var blockRoot = rootEl;
      var marketLoc = null;
      if (marketMode) {
        marketLoc = (opts._marketSection && opts._marketSection.root)
          ? opts._marketSection
          : locateTaobaoMarketSection(rootEl);
        if (marketLoc && marketLoc.root) blockRoot = marketLoc.root;
      }
      var fullRootRaw = rootText(rootEl);
      var rawText = marketMode
        ? ((marketLoc && blockRoot === marketLoc.root && typeof marketLoc.text === 'string')
          ? marketLoc.text
          : taobaoMarketTextForRoot(blockRoot))
        : fullRootRaw;
      var moduleDetailEls = queryModuleSectionElements(rootEl, platform, 'detailSectionSelectors');
      var traceSearchRoot = (marketMode && doc() && doc().body) ? doc().body : rootEl;
      var moduleTraceEls = queryModuleSectionElements(traceSearchRoot, platform, 'traceSectionSelectors');
      if (moduleDetailEls.length >= 2) {
        var modBlocks = [];
        var modSeenHash = {};
        var modWaybills = {};
        var modCodes = {};
        var modParcelNums = {};
        var modWithEvidence = 0;
        for (var mb = 0; mb < moduleDetailEls.length; mb++) {
          var rawModBlock = combineDetailAndTraceTexts(moduleDetailEls[mb].el, moduleDetailEls[mb].text, moduleTraceEls);
          if (marketMode) rawModBlock = taobaoMarketWindowText(rawModBlock);
          if (platform === 'pdd') rawModBlock = pddLogisticsWindowText(rawModBlock);
          var mbt = clip(normalizeExtractionText(platform, rawModBlock, historyMode), MAX_PAGE_TEXT);
          if (!mbt) continue;
          var mbh = hashText(mbt);
          if (modSeenHash[mbh]) continue;
          modSeenHash[mbh] = true;
          modBlocks.push(mbt);
          var mbIds = identifiersInText(mbt, { historyMode: historyMode, platform: platform, logisticsContext: true });
          for (var mbw = 0; mbw < mbIds.waybills.length; mbw++) modWaybills[mbIds.waybills[mbw]] = true;
          for (var mbc = 0; mbc < mbIds.codes.length; mbc++) modCodes[mbIds.codes[mbc]] = true;
          var mbParcel = collectDeclaredParcelNumbers(mbt);
          for (var mbp = 0; mbp < mbParcel.nums.length; mbp++) modParcelNums[mbParcel.nums[mbp]] = true;
          if (mbIds.waybills.length || mbIds.codes.length || countTraceEvents(rawModBlock) > 0) modWithEvidence++;
        }
        var modDeclared = opts.ignoreDeclaredMarkers ? 0 : detectDeclaredPackages(modBlocks.join('\n'));
        var isModMultiBlock = modBlocks.length >= 2 && (
          Object.keys(modWaybills).length >= 2 ||
          Object.keys(modCodes).length >= 2 ||
          (Object.keys(modParcelNums).length >= 2 && modWithEvidence >= 2)
        );
        if (isModMultiBlock) {
          return {
            state: 'ok',
            packages: modBlocks,
            declaredPackages: Math.max(modDeclared, modBlocks.length),
            packageBlocksFound: modBlocks.length
          };
        }
      }
      if (moduleDetailEls.length === 1) {
        var scopedRaw = combineDetailAndTraceTexts(moduleDetailEls[0].el, moduleDetailEls[0].text, moduleTraceEls);
        var scopedForParse = scopedRaw;
        if (marketMode) scopedForParse = taobaoMarketWindowText(scopedForParse);
        if (platform === 'pdd') scopedForParse = pddLogisticsWindowText(scopedForParse);
        var scopedText = normalizeExtractionText(platform, scopedForParse, historyMode);
        var scopedIds = identifiersInText(scopedText, { historyMode: historyMode, platform: platform, logisticsContext: true });
        var scopedDeclared = opts.ignoreDeclaredMarkers ? 0 : detectDeclaredPackages(scopedText);
        if (scopedIds.waybills.length > 1 || scopedIds.codes.length > 1) {
          return {
            state: 'ambiguous',
            packages: [],
            declaredPackages: scopedDeclared,
            reasonCode: 'MULTIPLE_PACKAGES_UNSPLIT'
          };
        }
        if (!opts.ignoreDeclaredMarkers && scopedDeclared > 1) {
          return {
            state: 'ambiguous',
            packages: [],
            declaredPackages: scopedDeclared,
            reasonCode: 'DECLARED_MULTIPLE_PACKAGES_UNSPLIT'
          };
        }
        if (scopedIds.waybills.length === 1 || scopedIds.codes.length === 1) {
          return {
            state: 'ok',
            packages: [clip(scopedText, MAX_PAGE_TEXT)],
            declaredPackages: Math.max(1, scopedDeclared),
            packageBlocksFound: 1
          };
        }
        if (historyMode && moduleTraceEls.length) {
          var traceJoined = moduleTraceEls.map(function (x) { return x.text; }).join('\n');
          var scopedDetailTrace = sanitizeScopedTraceText(traceJoined);
          if (scopedDetailTrace && isHistoryTraceOnlyText(scopedDetailTrace)) {
            return {
              state: 'ok',
              packages: [clip(scopedDetailTrace, MAX_PAGE_TEXT)],
              declaredPackages: Math.max(1, scopedDeclared),
              packageBlocksFound: 1,
              traceOnly: true,
              reasonCode: 'TRACE_ONLY_NO_IDENTIFIER'
            };
          }
        }
        if ((platform === 'taobao' || platform === 'pdd') && !hasLoadingShellText(scopedRaw) &&
          sc().isExplicitNoLogisticsText(scopedRaw)) {
          return {
            state: 'no_logistics',
            packages: [],
            declaredPackages: scopedDeclared,
            packageBlocksFound: 1,
            reasonCode: 'EXPLICIT_NO_LOGISTICS'
          };
        }
      }
      if (platform === 'pdd') rawText = pddLogisticsWindowText(rawText);
      var text = normalizeExtractionText(platform, rawText, historyMode);
      var ids = identifiersInText(text, { historyMode: historyMode, platform: platform, logisticsContext: true });
      var declared = opts.ignoreDeclaredMarkers ? 0 : detectDeclaredPackages(text);
      var blocksEls = findPackageBlockElements(blockRoot, platform);
      if (marketMode) {
        var allBodyBlocks = findPackageBlockElements(doc().body, platform);
        var safeMarketBlocks = allBodyBlocks.filter(function (block) {
          if (!block || !block.el) return false;
          if (isRecommendationLikeElement(block.el)) return false;
          if (TAOBAO_MARKET_RECOMMEND_RE.test(block.text || '')) return false;
          if (typeof sc().findModuleRecommendCut === 'function' &&
            sc().findModuleRecommendCut('taobao', block.text || '') >= 0) return false;
          return true;
        });
        if (safeMarketBlocks.length >= 2) blocksEls = safeMarketBlocks;
        else if (!blocksEls.length) blocksEls = safeMarketBlocks;
      }

      if (blocksEls.length >= 2) {
        var blocks = [];
        var seenHash = {};
        var blockWaybills = {};
        var blockCodes = {};
        var blockParcelNums = {};
        var blocksWithEvidence = 0;
        for (var i = 0; i < blocksEls.length; i++) {
          var rawBlock = blocksEls[i].text;
          if (marketMode) rawBlock = taobaoMarketWindowText(rawBlock);
          if (platform === 'pdd') rawBlock = pddLogisticsWindowText(rawBlock);
          var bt = clip(normalizeExtractionText(platform, rawBlock, historyMode), MAX_PAGE_TEXT);
          if (!bt) continue;
          var h = hashText(bt);
          if (seenHash[h]) continue;
          seenHash[h] = true;
          blocks.push(bt);
          var bIds = identifiersInText(bt, { historyMode: historyMode, platform: platform, logisticsContext: true });
          for (var bw = 0; bw < bIds.waybills.length; bw++) blockWaybills[bIds.waybills[bw]] = true;
          for (var bc = 0; bc < bIds.codes.length; bc++) blockCodes[bIds.codes[bc]] = true;
          var bParcel = collectDeclaredParcelNumbers(bt);
          for (var bp = 0; bp < bParcel.nums.length; bp++) blockParcelNums[bParcel.nums[bp]] = true;
          if (bIds.waybills.length || bIds.codes.length || countTraceEvents(rawBlock) > 0) {
            blocksWithEvidence++;
          }
        }
        var isRealMultiBlock = blocks.length >= 2 && (
          Object.keys(blockWaybills).length >= 2 ||
          Object.keys(blockCodes).length >= 2 ||
          (Object.keys(blockParcelNums).length >= 2 && blocksWithEvidence >= 2)
        );
        if (isRealMultiBlock) {
          return {
            state: 'ok',
            packages: blocks,
            declaredPackages: Math.max(declared, blocks.length),
            packageBlocksFound: blocks.length
          };
        }
      }

      if (blocksEls.length === 1 && ids.waybills.length <= 1 && ids.codes.length <= 1 && declared <= 1) {
        var rawSingle = blocksEls[0].text;
        if (marketMode) rawSingle = taobaoMarketWindowText(rawSingle);
        if (platform === 'pdd') rawSingle = pddLogisticsWindowText(rawSingle);
        var singleText = normalizeExtractionText(platform, rawSingle, historyMode);
        var singleIds = identifiersInText(singleText, { historyMode: historyMode, platform: platform, logisticsContext: true });
        var singleHasEvidence = !!(singleIds.waybills.length || singleIds.codes.length ||
          (historyMode && isHistoryTraceOnlyText(historyTraceOnlySourceText(singleText))));
        if (singleText && (!marketMode || singleHasEvidence) &&
          singleIds.waybills.length >= ids.waybills.length &&
          singleIds.codes.length >= ids.codes.length &&
          (!marketMode || countTraceEvents(singleText) >= countTraceEvents(text))) {
          return {
            state: 'ok',
            packages: [clip(singleText, MAX_PAGE_TEXT)],
            declaredPackages: Math.max(1, declared),
            packageBlocksFound: 1
          };
        }
      }

      if (ids.waybills.length > 1 || ids.codes.length > 1) {
        return {
          state: 'ambiguous',
          packages: [],
          declaredPackages: declared,
          reasonCode: 'MULTIPLE_PACKAGES_UNSPLIT'
        };
      }
      if (!opts.ignoreDeclaredMarkers && declared > 1) {
        return {
          state: 'ambiguous',
          packages: [],
          declaredPackages: declared,
          reasonCode: 'DECLARED_MULTIPLE_PACKAGES_UNSPLIT'
        };
      }
      if (ids.waybills.length === 1 || ids.codes.length === 1) {
        var singleOutText = text;
        if (!moduleDetailEls.length && moduleTraceEls.length) {
          var traceExtraRaw = moduleTraceEls.map(function (x) { return x.text; }).join('\n');
          var traceExtra = sanitizeScopedTraceText(traceExtraRaw);
          if (traceExtra && singleOutText.indexOf(traceExtra) === -1 && countTraceEvents(singleOutText) === 0) {
            singleOutText = singleOutText + '\n' + traceExtra;
          }
        }
        return {
          state: 'ok',
          packages: [clip(singleOutText, MAX_PAGE_TEXT)],
          declaredPackages: Math.max(1, declared),
          packageBlocksFound: 0
        };
      }
      if (historyMode) {
        if (!moduleDetailEls.length && moduleTraceEls.length) {
          var traceOnlyModuleRaw = moduleTraceEls.map(function (x) { return x.text; }).join('\n');
          var traceOnlyModule = sanitizeScopedTraceText(traceOnlyModuleRaw);
          if (traceOnlyModule && isHistoryTraceOnlyText(traceOnlyModule)) {
            return {
              state: 'ok',
              packages: [clip(traceOnlyModule, MAX_PAGE_TEXT)],
              declaredPackages: Math.max(1, declared),
              packageBlocksFound: 0,
              traceOnly: true,
              reasonCode: 'TRACE_ONLY_NO_IDENTIFIER'
            };
          }
        }
        var traceSource = rawText;
        if (marketMode) {
          var marketTrace = taobaoMarketTraceOnlyText(rawText);
          if (marketTrace) traceSource = marketTrace;
        }
        var traceOnlyText = historyTraceOnlySourceText(traceSource);
        if (isHistoryTraceOnlyText(traceOnlyText)) {
          return {
            state: 'ok',
            packages: [clip(traceOnlyText, MAX_PAGE_TEXT)],
            declaredPackages: Math.max(1, declared),
            packageBlocksFound: 0,
            traceOnly: true,
            reasonCode: 'TRACE_ONLY_NO_IDENTIFIER'
          };
        }
      }
      var explicitSource = platform === 'pdd' ? rawText : (rawText + '\n' + fullRootRaw);
      if ((platform === 'taobao' || platform === 'pdd') && !hasLoadingShellText(fullRootRaw) &&
        sc().isExplicitNoLogisticsText(explicitSource)) {
        return {
          state: 'no_logistics',
          packages: [],
          declaredPackages: declared,
          packageBlocksFound: 0,
          reasonCode: 'EXPLICIT_NO_LOGISTICS'
        };
      }
      if ((platform === 'taobao' || platform === 'pdd') && (!fullRootRaw.trim() || hasLoadingShellText(fullRootRaw))) {
        return {
          state: 'timeout',
          packages: [],
          declaredPackages: declared,
          packageBlocksFound: 0,
          reasonCode: 'DETAIL_EMPTY_SHELL'
        };
      }
      return {
        state: 'unrecognized',
        packages: [],
        declaredPackages: declared,
        reasonCode: 'NO_LOGISTICS_IDENTIFIER'
      };
    });
  }

  async function extractBlocksInternal(platform, options) {
    var opts = options || {};
    var fromRoot = opts.root || doc().body;
    var marketLoc = null;
    if (platform === 'taobao' && isTaobaoMarketLogisticsPage()) {
      marketLoc = locateTaobaoMarketSection(fromRoot);
      if (marketLoc && marketLoc.root) fromRoot = marketLoc.root;
    }
    var historyMode = opts.historyMode === true;
    var clickWait = num(opts.clickWaitMs, 450);
    var tabs = opts.skipPackageTabs ? [] : findPackageTabs(fromRoot);
    var combined = [];
    var seenHash = {};
    var declared = 0;
    var hadAmbiguous = false;
    var unrecognizedOnly = true;
    var tabErrors = 0;
    var sawTraceOnly = false;
    var sawNormalPackage = false;
    var sawExplicitNoLogistics = false;
    var sawEmptyShell = false;

    function collectInto(result) {
      if (!result) return;
      if (result.declaredPackages) declared = Math.max(declared, result.declaredPackages);
      if (result.state === 'ambiguous') hadAmbiguous = true;
      if (result.state === 'no_logistics') sawExplicitNoLogistics = true;
      if (result.state === 'timeout' && result.reasonCode === 'DETAIL_EMPTY_SHELL') sawEmptyShell = true;
      if (result.packages && result.packages.length) {
        unrecognizedOnly = false;
        if (result.traceOnly) sawTraceOnly = true; else sawNormalPackage = true;
        for (var i = 0; i < result.packages.length; i++) {
          var t = result.packages[i];
          var h = hashText(t);
          if (seenHash[h]) continue;
          seenHash[h] = true;
          combined.push(t);
        }
      }
    }

    if (tabs.length >= 2) {
      declared = Math.max(declared, tabs.length);
      for (var i = 0; i < tabs.length; i++) {
        if (!isVisible(tabs[i]) || isDisabled(tabs[i])) { tabErrors++; continue; }
        if (!clickElement(tabs[i])) { tabErrors++; continue; }
        await sleep(clickWait);
        var auth = authState(platform);
        if (auth !== 'ok') return { state: auth, packages: [], declaredPackages: declared };
        var result = extractFromRoot(platform, fromRoot, { ignoreDeclaredMarkers: true, historyMode: historyMode });
        collectInto(result);
        if (result && !result.packages.length) tabErrors++;
      }
    } else {
      var single = extractFromRoot(platform, fromRoot, { historyMode: historyMode, _marketSection: marketLoc });
      collectInto(single);
    }

    if (combined.length) {
      var onlyTraceOnly = sawTraceOnly && !sawNormalPackage;
      var okResult = {
        state: hadAmbiguous && combined.length < Math.max(declared, 2) ? 'partial' : 'ok',
        packages: combined,
        declaredPackages: Math.max(declared, combined.length),
        packageBlocksFound: combined.length,
        packageTabErrors: tabErrors,
        reasonCode: hadAmbiguous ? 'PARTIAL_PACKAGE_SPLIT' : (onlyTraceOnly ? 'TRACE_ONLY_NO_IDENTIFIER' : '')
      };
      if (onlyTraceOnly) okResult.traceOnly = true;
      return okResult;
    }
    if (hadAmbiguous) return { state: 'ambiguous', packages: [], declaredPackages: declared, reasonCode: 'MULTIPLE_PACKAGES_UNSPLIT' };
    if (sawExplicitNoLogistics) {
      return {
        state: 'no_logistics',
        packages: [],
        declaredPackages: declared,
        packageBlocksFound: 0,
        reasonCode: 'EXPLICIT_NO_LOGISTICS'
      };
    }
    if (sawEmptyShell) {
      return {
        state: 'timeout',
        packages: [],
        declaredPackages: declared,
        packageBlocksFound: 0,
        reasonCode: 'DETAIL_EMPTY_SHELL'
      };
    }
    return { state: 'unrecognized', packages: [], declaredPackages: declared, reasonCode: 'NO_LOGISTICS_IDENTIFIER' };
  }

  function findSafeCloseControl(scope, beforeSet) {
    var base = scope || doc();
    var all = allElements(base);
    var matches = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isDisabled(el)) continue;
      if (beforeSet && beforeSet.indexOf(el) !== -1) continue;
      var txt = textOf(el);
      var aria = el.getAttribute ? (el.getAttribute('aria-label') || el.getAttribute('title') || '') : '';
      var label = sc().isSafeCloseControlLabel(txt, aria);
      if (!label) continue;
      if (txt.length > 20 && !aria) continue;
      var clickable = el;
      try {
        if (el.closest) {
          var anc = el.closest('button,a');
          if (anc && isVisible(anc) && !isDisabled(anc)) clickable = anc;
        }
      } catch (e) { /* ignore */ }
      if (matches.indexOf(clickable) === -1) matches.push(clickable);
    }
    if (!matches.length) return null;
    matches.sort(function (a, b) {
      function score(x) {
        if (x.tagName === 'BUTTON') return 3;
        if (x.tagName === 'A') return 2;
        return 1;
      }
      return score(b) - score(a) || textOf(a).length - textOf(b).length;
    });
    return matches[0];
  }

  function collectSurfaceCandidates(platform) {
    var all = allElements(doc());
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el)) continue;
      var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
      var cls = (el.className || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute ? (el.getAttribute('class') || '') : '');
      if (role === 'dialog' || role === 'alertdialog' || /(?:modal|drawer|dialog|popup|sheet|overlay|mask|layer|detail|logistics|express)/i.test(cls)) {
        out.push(el);
      }
    }
    if (platform) {
      var fields = ['detailSectionSelectors', 'traceSectionSelectors'];
      for (var f = 0; f < fields.length; f++) {
        var sels = moduleExtractSelectors(platform, fields[f]);
        for (var s = 0; s < sels.length; s++) {
          var matches;
          try { matches = doc().querySelectorAll(sels[s]); } catch (e) { matches = []; }
          for (var m = 0; m < matches.length; m++) {
            var cel = matches[m];
            if (!cel || cel.nodeType !== 1 || !isVisible(cel) || isSkippedRegion(cel) || isRecommendationLikeElement(cel)) continue;
            if (out.indexOf(cel) === -1) out.push(cel);
          }
        }
      }
    }
    return out;
  }

  function findNewSurface(beforeSurfaces, platform) {
    var now = collectSurfaceCandidates(platform);
    var fresh = now.filter(function (el) { return beforeSurfaces.indexOf(el) === -1; });
    if (!fresh.length) return null;
    var withText = fresh.filter(function (el) {
      var t = textOf(el);
      return t.length >= 2 && t.length <= 30000;
    });
    if (!withText.length) return null;
    var outer = withText.filter(function (el) {
      return !withText.some(function (other) {
        return other !== el && typeof other.contains === 'function' && other.contains(el);
      });
    });
    var list = outer.length ? outer : withText;
    list.sort(function (a, b) { return textOf(b).length - textOf(a).length; });
    return list[0];
  }

  function findSafeTrackingLinks(platform, scopeRoot) {
    var all = allElements(scopeRoot || doc());
    var location = win().location || root.location || {};
    var anchors = [];
    var seenUrl = {};
    var spa = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el)) continue;
      var label = safeDetailControlLabelOf(el);
      if (!label) continue;
      if (el.tagName === 'A') {
        var url = anchorDetailUrl(el, platform);
        if (!url || url === location.href) continue;
        if (seenUrl[url]) continue;
        seenUrl[url] = true;
        anchors.push({ el: el, url: url, label: label });
      } else if (isSpaClickable(el, platform)) {
        spa.push({ el: el, url: '', label: label });
      }
    }
    // 去掉嵌套重复（例如 button 内的 span 文案相同），保留最内层，点击会冒泡。
    var leafSpa = spa.filter(function (item) {
      return !spa.some(function (other) {
        return other !== item && typeof item.el.contains === 'function' && item.el.contains(other.el);
      });
    });
    return { anchors: anchors, spa: leafSpa };
  }

  function findSafeTrackingLink(platform) {
    var found = findSafeTrackingLinks(platform);
    if (found.anchors.length) return found.anchors[0];
    if (found.spa.length) return { el: found.spa[0].el, url: '', label: found.spa[0].label };
    return null;
  }

  function snapshotCloseControls() {
    var all = allElements(doc());
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el)) continue;
      var txt = textOf(el);
      var aria = el.getAttribute ? (el.getAttribute('aria-label') || el.getAttribute('title') || '') : '';
      if (sc().isSafeCloseControlLabel(txt, aria)) out.push(el);
    }
    return out;
  }

  async function waitForContentOrAuth(platform, timeoutMs, historyMode) {
    var deadline = Date.now() + Math.max(0, timeoutMs);
    var lastTrackingCheck = 0;
    var lastMarketLocCheck = 0;
    var marketMode = platform === 'taobao' && isTaobaoMarketLogisticsPage();
    var isTbPdd = platform === 'taobao' || platform === 'pdd';
    var graceUsed = false;
    var waybillGraceUsed = false;
    var marketLoc = null;
    var marketText = '';
    while (true) {
      var auth = authState(platform);
      if (auth !== 'ok') return { state: auth };
      var rawWaitText = bodyText();
      var waitSource = platform === 'pdd' ? pddLogisticsWindowText(rawWaitText) : rawWaitText;
      var text = normalizeSiteDetailText(platform, waitSource);
      var explicitWait = platform === 'pdd'
        ? sc().isExplicitNoLogisticsText(waitSource)
        : sc().isExplicitNoLogisticsText(rawWaitText + '\n' + (marketText || ''));
      if (marketMode) {
        marketText = taobaoMarketWindowText(rawWaitText);
        if (taobaoMarketTextReady(marketText)) return { state: 'ok' };
        if (sc().isExplicitNoLogisticsText(rawWaitText + '\n' + marketText) && !hasLoadingShellText(rawWaitText)) return { state: 'ok' };
        var nowMarket = Date.now();
        if (nowMarket - lastMarketLocCheck >= 1500) {
          lastMarketLocCheck = nowMarket;
          marketLoc = locateTaobaoMarketSection(doc().body);
          if (marketLoc && marketLoc.text) {
            marketText = marketLoc.text;
            if (taobaoMarketTextReady(marketText)) return { state: 'ok' };
            if (sc().isExplicitNoLogisticsText(rawWaitText + '\n' + marketText) && !hasLoadingShellText(rawWaitText)) return { state: 'ok' };
          }
        }
      } else {
        var ids = identifiersInText(text, { historyMode: !!historyMode, platform: platform, logisticsContext: true });
        var blocks = findPackageBlockElements(doc().body);
        if (ids.waybills.length || blocks.length >= 2) return { state: 'ok' };
        if (ids.codes.length) {
          if (isTbPdd && !waybillGraceUsed && Date.now() < deadline) {
            waybillGraceUsed = true;
            var wbWaitDeadline = Date.now() + Math.min(700, Math.max(0, deadline - Date.now()));
            while (Date.now() < wbWaitDeadline) {
              await sleep(Math.min(100, Math.max(10, wbWaitDeadline - Date.now())));
              var authWb = authState(platform);
              if (authWb !== 'ok') return { state: authWb };
              var rawWb = bodyText();
              var srcWb = platform === 'pdd' ? pddLogisticsWindowText(rawWb) : rawWb;
              var idsWb = identifiersInText(normalizeSiteDetailText(platform, srcWb), { historyMode: !!historyMode, platform: platform, logisticsContext: true });
              if (idsWb.waybills.length) return { state: 'ok' };
            }
          }
          return { state: 'ok' };
        }
        if (historyMode && isHistoryTraceOnlyText(historyTraceOnlySourceText(rawWaitText))) return { state: 'ok' };
        if (explicitWait && !hasLoadingShellText(rawWaitText)) return { state: 'ok' };
        if (/查看物流|物流详情|物流跟踪|查看跟踪|京东物流跟踪|查看包裹物流|物流信息|订单跟踪|跟踪/.test(text)) {
          var now = Date.now();
          if (now - lastTrackingCheck >= 400) {
            lastTrackingCheck = now;
            var found = findSafeTrackingLinks(platform);
            if (found.anchors.length || found.spa.length) return { state: 'ok' };
          }
        }
      }
      if (Date.now() >= deadline) {
        var stillLoading = hasLoadingShellText(rawWaitText);
        if (!graceUsed && isTbPdd && (!explicitWait || stillLoading)) {
          var shellish = stillLoading || !rawWaitText.trim() || countVisibleIframes(doc()) > 0;
          if (shellish) {
            // 后台异步渲染较慢或骨架未替换时，在有限范围内补一次等待，避免把空壳当最终结果。
            graceUsed = true;
            deadline = Date.now() + (stillLoading ? 2200 : 1200);
            continue;
          }
        }
        return { state: 'ok' };
      }
      await sleep(Math.min(150, Math.max(10, deadline - Date.now())));
    }
  }

  function buildListSignals(platform, state, cards) {
    return withDomPass(function () {
      var text = bodyText();
      var links = findSafeTrackingLinks(platform);
      var controls = links.anchors.concat(links.spa);
      var matchedControls = 0;
      for (var c = 0; c < controls.length; c++) {
        var owner = expandHistoryOrderCard(controls[c].el.parentElement || controls[c].el, platform, { hasControl: true });
        if (owner) matchedControls++;
      }
      var cardList = Array.isArray(cards) ? cards : [];
      var textSeen = {};
      var duplicates = 0;
      var shortCards = 0;
      for (var i = 0; i < cardList.length; i++) {
        var ct = String(cardList[i] && cardList[i].text || '');
        var th = hashText(ct);
        if (Object.prototype.hasOwnProperty.call(textSeen, th)) duplicates++;
        else textSeen[th] = true;
        if (!/订单|商品/.test(ct) && hasHistoryStatusEvidence(ct) && hasProductOrAmountEvidence(ct)) shortCards++;
      }
      var rejected = 0;
      var all = allElements(doc());
      for (var j = 0; j < all.length; j++) {
        var el = all[j];
        if (isSkippedRegion(el) || isActionBarLikeElement(el)) continue;
        if (!isVisible(el)) continue;
        var et = textOf(el);
        if (!et || et.length < 5 || et.length > MAX_CARD_TEXT) continue;
        if (!hasHistoryStatusEvidence(et) || !hasProductOrAmountEvidence(et)) continue;
        if (!looksLikeCard(el, et)) continue;
        if (isNavigationOrFilterNode(el) || isContainerLikeNode(el) || containsNavigationOrFilter(el) || isMultiOrderContainer(el, et, platform)) {
          rejected++;
        }
      }
      var loading = hasLoadingShellText(text);
      var empty = !cardList.length && sc().looksLikeEmptyList(text, platform);
      var compactLen = text.replace(/\s+/g, '').length;
      var iframes = countVisibleIframes(doc());
      var shell = !cardList.length && !empty && (loading || compactLen < 12 || iframes > 0) ? 1 : 0;
      var jdSummaryTextFound = 0;
      var jdSummaryIconFound = 0;
      var jdSummaryRejectNoIcon = 0;
      var jdSummaryRejectMultiImage = 0;
      var jdSummaryRejectNotClickable = 0;
      var jdSummaryRejectUnsafe = 0;
      var jdSummaryRejectNoOrderDetail = 0;
      var jdSummaryRejectAmbiguous = 0;
      var jdSummaryHrefFound = 0;
      var jdSummaryExplicitClick = 0;
      var jdSummaryCardHasAnchor = 0;
      var jdSummaryCardDetailsAnchor = 0;
      var jdSummaryOrderDetailAnchor = 0;
      if (platform === 'jd') {
        for (var jdIdx = 0; jdIdx < cardList.length; jdIdx++) {
          if (!cardList[jdIdx] || !cardList[jdIdx].el) continue;
          var jdInfo = inspectJdSummaryCard(cardList[jdIdx].el, platform);
          if (jdInfo.textFound) jdSummaryTextFound++;
          if (jdInfo.iconFound) jdSummaryIconFound++;
          if (jdInfo.valid) {
            if (jdInfo.detailUrl) jdSummaryHrefFound++;
            if (jdInfo.explicit) jdSummaryExplicitClick++;
            if (jdInfo.cardHasTrustedAnchor) jdSummaryCardHasAnchor++;
            if (jdInfo.cardAnyDetailsAnchor) jdSummaryCardDetailsAnchor++;
            if (jdInfo.orderDetailHasAnchor) jdSummaryOrderDetailAnchor++;
          }
          if (jdInfo.textFound && !jdInfo.valid) {
            if (jdInfo.rejectReason === 'noIcon') jdSummaryRejectNoIcon++;
            else if (jdInfo.rejectReason === 'multiImage') jdSummaryRejectMultiImage++;
            else if (jdInfo.rejectReason === 'notClickable') jdSummaryRejectNotClickable++;
            else if (jdInfo.rejectReason === 'unsafe') jdSummaryRejectUnsafe++;
            else if (jdInfo.rejectReason === 'noSeparateOrderDetail') jdSummaryRejectNoOrderDetail++;
            else if (jdInfo.rejectReason === 'ambiguous') jdSummaryRejectAmbiguous++;
          }
        }
      }
      return {
        viewLogisticsControls: controls.length,
        completedSignal: /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已收货|已确认收货|确认收货成功|已拼单|已拼成|拼单成功|拼成成功|已评价)/.test(text) ? 1 : 0,
        priceSignal: /(?:实付款?|应付(?:款)?|订单金额|合计|总计|总价|[¥￥]\s*\d+|\d+\s*件|共\s*\d+\s*件|[×xX]\s*\d+)/.test(text) ? 1 : 0,
        matchedControls: matchedControls,
        candidateRejected: rejected,
        shortCards: shortCards,
        duplicateTextCards: duplicates,
        visibleIframes: iframes,
        shellSignal: shell,
        jdSummaryTextFound: jdSummaryTextFound,
        jdSummaryIconFound: jdSummaryIconFound,
        jdSummaryEntriesSelected: 0,
        jdOrderDetailEntriesSelected: 0,
        jdSummaryRejectNoIcon: jdSummaryRejectNoIcon,
        jdSummaryRejectMultiImage: jdSummaryRejectMultiImage,
        jdSummaryRejectNotClickable: jdSummaryRejectNotClickable,
        jdSummaryRejectUnsafe: jdSummaryRejectUnsafe,
        jdSummaryRejectNoOrderDetail: jdSummaryRejectNoOrderDetail,
        jdSummaryRejectAmbiguous: jdSummaryRejectAmbiguous,
        jdSummaryHrefFound: jdSummaryHrefFound,
        jdSummaryExplicitClick: jdSummaryExplicitClick,
        jdSummaryCardHasAnchor: jdSummaryCardHasAnchor,
        jdSummaryCardDetailsAnchor: jdSummaryCardDetailsAnchor,
        jdSummaryOrderDetailAnchor: jdSummaryOrderDetailAnchor
      };
    });
  }

  function buildDetailSignals(platform, rootEl, extracted, extra) {
    var marketMode = platform === 'taobao' && isTaobaoMarketLogisticsPage();
    var fullRaw = rootText(rootEl);
    var raw = marketMode ? taobaoMarketTextForRoot(rootEl) : fullRaw;
    if (platform === 'pdd') raw = pddLogisticsWindowText(raw);
    var historyText = normalizeSiteDetailText(platform, raw);
    var ids = identifiersInText(historyText, { historyMode: true, platform: platform, logisticsContext: true });
    var events = countTraceEvents(raw);
    var hasId = !!(ids.waybills.length || ids.codes.length);
    var shellBase = !fullRaw.trim() || (hasLoadingShellText(fullRaw) && !hasId && !events);
    var state = extracted && extracted.state ? extracted.state : '';
    var hasPackages = !!(extracted && extracted.packages && extracted.packages.length);
    var emptyShell = !hasPackages && state !== 'ambiguous' &&
      (shellBase || (extracted && extracted.reasonCode === 'DETAIL_EMPTY_SHELL'));
    var traceOnly = !!(extracted && extracted.traceOnly);
    var out = {
      waybillLabelHits: countRegexHits(raw, HISTORY_WAYBILL_LABEL_RE),
      pickupLabelHits: countRegexHits(raw, HISTORY_PICKUP_LABEL_RE),
      waybillRecognized: ids.waybills.length,
      pickupRecognized: ids.codes.length,
      traceEvents: events,
      traceOnly: traceOnly ? 1 : 0,
      emptyShell: emptyShell ? 1 : 0,
      explicitNoLogistics: state === 'no_logistics' ? 1 : 0,
      visibleIframes: countVisibleIframes(rootEl),
      ambiguous: state === 'ambiguous' ? 1 : 0,
      parseFailed: state === 'unrecognized' && !emptyShell ? 1 : 0,
      overlay: 0,
      notOpened: 0,
      dynamicTimeout: 0
    };
    if (extra && typeof extra === 'object') {
      Object.keys(extra).forEach(function (k) {
        if (typeof extra[k] === 'number' && isFinite(extra[k]) && extra[k] >= 0) out[k] = Math.floor(extra[k]);
      });
    }
    return out;
  }

  /* ------------------------------ 对外操作 ------------------------------ */

  async function prepareList(options) {
    var opts = options || {};
    var platform = opts.platform;
    var state = resetState(platform);
    var historyMode = opts.mode === 'history' || opts.historyMode === true;
    state.historyMode = historyMode;
    var settleMs = num(opts.settleMs, 650);
    var auth = authState(platform);
    if (auth !== 'ok') return { state: auth, urlKind: listUrlKind(platform) };
    var kind = listUrlKind(platform);
    if (kind !== 'list') return { state: 'unexpected_page', urlKind: kind };

    if (!historyMode) {
      var filterWaitMs = Math.max(0, num(opts.filterWaitMs, settleMs > 0 ? 3000 : 0));
      var filterDeadline = Date.now() + filterWaitMs;
      var info = findPendingFilterControlInfo(platform);
      while ((!info || !info.exists) && Date.now() < filterDeadline) {
        auth = authState(platform);
        if (auth !== 'ok') return { state: auth, urlKind: listUrlKind(platform) };
        kind = listUrlKind(platform);
        if (kind !== 'list') return { state: 'unexpected_page', urlKind: kind };
        var fwText = bodyText();
        if (sc().looksLikeEmptyList(fwText, platform) && !hasLoadingShellText(fwText)) break;
        await sleep(Math.min(120, Math.max(10, filterDeadline - Date.now())));
        info = findPendingFilterControlInfo(platform);
      }
      state.filterDeclaredCount = detectDeclaredPendingCount();
      if (info && info.exists) {
        state.filterFound = true;
        if ((info.count || 0) > state.filterDeclaredCount) state.filterDeclaredCount = info.count;
        var control = info.el;
        if (isControlActive(control)) {
          state.filterApplied = true;
        } else if (!info.safe) {
          state.filterApplied = false;
          state.filterUnsafe = true;
        } else if (info.kind === 'anchor-list') {
          if (opts.allowFilterNavigation !== false && opts.skipFilterNavigation !== true && opts.filterAttempted !== true) {
            return {
              state: 'navigate',
              action: 'filter',
              urlKind: 'list',
              filterFound: true,
              filterDeclaredCount: state.filterDeclaredCount,
              navigationUrl: info.navigationUrl
            };
          }
          state.filterApplied = false;
          state.filterNavigationSkipped = true;
        } else if (opts.filterAttempted === true) {
          state.filterApplied = false;
          state.filterNavigationSkipped = true;
        } else if (!clickElement(control)) {
          state.filterApplied = false;
        } else {
          state.filterApplied = true;
          await sleep(settleMs);
        }
        auth = authState(platform);
        if (auth !== 'ok') return { state: auth, urlKind: listUrlKind(platform), filterFound: true, filterDeclaredCount: state.filterDeclaredCount };
        kind = listUrlKind(platform);
        if (kind !== 'list') return { state: 'unexpected_page', urlKind: kind, filterFound: true, filterDeclaredCount: state.filterDeclaredCount };
      }
    }
    if (!historyMode) applyTakeoutDeclaredCountAdjustment(platform, state);
    state.lastPageSignature = cardPageSignature(platform);
    return {
      state: 'ok',
      filterFound: state.filterFound,
      filterApplied: state.filterApplied,
      filterUnsafe: !!state.filterUnsafe,
      filterNavigationSkipped: !!state.filterNavigationSkipped,
      filterDeclaredCount: state.filterDeclaredCount || 0,
      filterDeclaredCountRaw: state.filterDeclaredCountRaw || 0,
      takeoutExcludedCount: state.takeoutExcludedCount || 0,
      historyMode: historyMode,
      emptyHint: (discoverCardsInfo(platform, state).cards.length ? false : sc().looksLikeEmptyList(bodyText(), platform))
    };
  }

  async function scanPage(options) {
    var opts = options || {};
    var platform = opts.platform || (getState() && getState().platform);
    var state = getState();
    if (!state || state.platform !== platform) {
      return { state: 'error', reasonCode: 'NOT_PREPARED', cards: [], hasMore: false };
    }
    var renderWaitMs = num(opts.renderWaitMs, 5000);
    var maxScrolls = Math.max(0, Math.min(12, num(opts.maxScrolls, 4)));
    var scrollWaitMs = num(opts.scrollWaitMs, 380);
    var requestWaitMs = num(opts.requestWaitMs, 900);
    var historyMode = !!(state.historyMode || opts.mode === 'history');
    var isRescan = opts.isRescan === true;

    var auth = authState(platform);
    if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };
    var initialKind = listUrlKind(platform);
    if (initialKind !== 'list') return { state: 'unexpected_page', urlKind: initialKind, cards: [], hasMore: false };
    if (!state.filterDeclaredCount && state.filterDeclaredCountRaw === undefined) state.filterDeclaredCount = detectDeclaredPendingCount();

    var isTbPdd = platform === 'taobao' || platform === 'pdd';
    var isThreeSite = isTbPdd || platform === 'jd';
    var historyMinWaitMs = historyMode ? 2500 : (isTbPdd ? 450 : 0);
    var deadline = Date.now() + Math.max(Math.max(0, renderWaitMs), historyMinWaitMs);
    var firstInfo = discoverCardsInfo(platform, state);
    var first = firstInfo.cards;
    var listInitialGraceUsed = false;
    while (!first.length && Date.now() < deadline) {
      auth = authState(platform);
      if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };
      var pollText = bodyText();
      if (sc().looksLikeEmptyList(pollText, platform) && !hasLoadingShellText(pollText)) break;
      await sleep(140);
      firstInfo = discoverCardsInfo(platform, state);
      first = firstInfo.cards;
    }
    if (!first.length && isThreeSite && !listInitialGraceUsed && Date.now() >= deadline) {
      var graceText = bodyText();
      if (hasLoadingShellText(graceText) || !graceText.trim() || countVisibleIframes(doc()) > 0) {
        listInitialGraceUsed = true;
        deadline = Date.now() + 2000;
        while (!first.length && Date.now() < deadline) {
          auth = authState(platform);
          if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };
          var graceNow = bodyText();
          if (sc().looksLikeEmptyList(graceNow, platform) && !hasLoadingShellText(graceNow)) break;
          await sleep(140);
          firstInfo = discoverCardsInfo(platform, state);
          first = firstInfo.cards;
        }
      }
    }

    // 历史/淘宝/拼多多列表常先渲染部分卡片或骨架再补齐剩余订单；
    // 有界等待列表稳定，避免后台加载较慢时过早抓取不完整列表。
    if ((historyMode || isTbPdd) && first.length) {
      var stabilizeQuietMs = historyMode ? (isRescan ? 250 : 500) : 350;
      var stabilizeGraceUsed = false;
      var lastStableSig = signatureFromCards(first);
      var lastBodyHash = hashText(bodyText());
      var lastElCount = (doc() && doc().getElementsByTagName) ? doc().getElementsByTagName('*').length : 0;
      var stabilizePollMs = Math.min(120, Math.max(40, stabilizeQuietMs));
      var stableSince = Date.now();
      while (true) {
        auth = authState(platform);
        if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };
        var bodyNowPre = bodyText();
        if (Date.now() >= deadline) {
          if (isTbPdd && !stabilizeGraceUsed && hasLoadingShellText(bodyNowPre)) {
            stabilizeGraceUsed = true;
            deadline = Date.now() + 2000;
          } else {
            break;
          }
        }
        var loadingNow = hasLoadingShellText(bodyNowPre);
        await sleep(stabilizePollMs);
        var bodyNow = bodyText();
        var bodyHashNow = hashText(bodyNow);
        var elCountNow = (doc() && doc().getElementsByTagName) ? doc().getElementsByTagName('*').length : 0;
        var sigNow = lastStableSig;
        if (bodyHashNow !== lastBodyHash || elCountNow !== lastElCount) {
          sigNow = cardPageSignature(platform);
          lastBodyHash = bodyHashNow;
          lastElCount = elCountNow;
        }
        if (sigNow !== lastStableSig || loadingNow) {
          lastStableSig = sigNow;
          stableSince = Date.now();
          continue;
        }
        if (Date.now() - stableSince >= stabilizeQuietMs) break;
      }
    }

    var newCards = [];
    var newCardIndicesByEl = typeof Map === 'function' ? new Map() : null;
    var latestDiscovery = firstInfo;
    function ingestCurrent() {
      return withDomPass(function () {
        var discovery = discoverCardsInfo(platform, state);
        latestDiscovery = discovery;
        var cards = discovery.cards;
        var added = 0;
        var eligible = [];
        // 正式模式未选中“待收货”筛选时，只采集带有明确待收货信号的可见卡片；
        // 历史调试模式读取“全部订单”默认列表，由引擎按历史状态分类与限额。
        for (var eIdx = 0; eIdx < cards.length; eIdx++) {
          var cardItem = cards[eIdx];
          var rawItemText = clip(cardItem.text, MAX_CARD_TEXT);
          if (!historyMode && platform === 'jd') {
            if (isJdCancelledCardText(rawItemText)) continue;
            if (/订单详情/.test(rawItemText) && !/(?:订单号|子单号|订单编号)\s*[:：]?\s*\d{6,}|[￥¥]\s*\d|共\s*\d+\s*件|查看物流|您的订单|运输中|派送中|已发货|待取件|预计送达/.test(rawItemText) &&
                (sc().looksLikeEmptyList(bodyText(), platform) || /物流信息\s*操作/.test(rawItemText) || /^订单详情$/.test(rawItemText.trim()))) continue;
          }
          if (!historyMode && !state.filterApplied && !sc().hasPendingCardSignal(rawItemText)) continue;
          eligible.push({ card: cardItem, text: rawItemText });
        }
        var textTotals = {};
        for (var tIdx = 0; tIdx < eligible.length; tIdx++) {
          var totalHash = hashText(eligible[tIdx].text);
          textTotals[totalHash] = (textTotals[totalHash] || 0) + 1;
        }
        var occurrences = {};
        for (var i = 0; i < eligible.length; i++) {
          var card = eligible[i].card;
          var text = eligible[i].text;
          var textHash = hashText(text);
          var occ = occurrences[textHash] || 0;
          occurrences[textHash] = occ + 1;
          // 稳定订单卡指纹：同一订单卡在局部重渲染/整页回列表后保持一致，不含任何明文 URL/订单号。
          var cardFp = hashText(text + '|o' + occ);
          var descriptors = [];
          var jdCancelledCard = platform === 'jd' && isJdCancelledCardText(text);
          var jdSummaryInfo = (platform === 'jd' && !jdCancelledCard) ? inspectJdSummaryCard(card.el, platform) : null;
          var jdSplitCard = platform === 'jd' && !jdCancelledCard && isJdSplitSuborderRowElement(card.el);
          if (jdCancelledCard) {
            // 京东已取消/关闭/退款卡在历史模式也不选摘要/普通详情入口，避免污染选中计数。
          } else if (jdSplitCard) {
            // 京东拆单子单：可信直链 > 同子单唯一独立“订单详情”文字按钮 > 旧摘要回退；
            // 正式模式与历史调试统一，不再只点无跳转的物流摘要。
            var splitDescriptors = buildJdSplitCardDescriptors(card.el, jdSummaryInfo, platform);
            for (var spd = 0; spd < splitDescriptors.length; spd++) descriptors.push(splitDescriptors[spd]);
          } else if (jdSummaryInfo && jdSummaryInfo.valid) {
            // 京东正常待收货与历史模式统一：特定“物流图标 + 送达/运输文案”摘要优先，
            // 若同摘要本身带有可信详情直链，则优先直链（不受后台弹窗拦截影响）。
            if (jdSummaryInfo.detailUrl) {
              descriptors.push({
                detail: { kind: 'href', url: jdSummaryInfo.detailUrl },
                anchorKey: jdSummaryInfo.detailUrl,
                entryMode: 'jdSummary'
              });
            } else {
              descriptors.push({
                detail: { kind: 'spa', label: '物流摘要' },
                spaControl: jdSummaryInfo.control,
                spaTextHost: jdSummaryInfo.textHost || null,
                spaImage: jdSummaryInfo.image || null,
                spaControlIndex: 0,
                spaLabel: '物流摘要',
                entryMode: 'jdSummary'
              });
            }
          } else if (!(platform === 'jd' && jdSummaryInfo && jdSummaryInfo.newStyle)) {
            // 旧卡仍保留原安全“订单详情”回落；已经带京东物流摘要新结构但未通过
            // 唯一性/图标/同卡订单详情/安全校验的卡不再退回普通“订单详情”尝试。
            var taobaoOfficial = platform === 'taobao' ? findTaobaoOfficialLogisticsEntry(card.el, platform) : null;
            // 同一订单卡片可能包含多个包裹链接/动态“查看物流”控件：每个安全入口各自成为待读条目。
            // 淘宝同卡可见 18/19 位订单号 + 同卡“查看物流”时，优先唯一官方 orderId 物流入口，避免弹窗与交易详情。
            var anchors = taobaoOfficial ? [] : findTrustedDetailAnchorsIn(card.el, platform);
            var spaControls = taobaoOfficial ? [] : findSafeSpaControlsIn(card.el, platform);
            if (taobaoOfficial) {
              descriptors.push({ detail: { kind: 'href', url: taobaoOfficial.url }, anchorKey: taobaoOfficial.url });
            }
            anchors.forEach(function (a) {
              descriptors.push({ detail: { kind: 'href', url: a.url }, anchorKey: a.url });
            });
            var jdHrefPriority = historyMode && platform === 'jd' && isJdDeliveredHistoryText(text) && anchors.length > 0;
            if (!taobaoOfficial && !jdHrefPriority) {
              spaControls.forEach(function (s, idx) {
                descriptors.push({
                  detail: { kind: 'spa', label: s.label },
                  spaControl: s.el,
                  spaControlIndex: idx,
                  spaLabel: s.label
                });
              });
            }
            if (!taobaoOfficial && historyMode && platform === 'pdd' && !anchors.length && !spaControls.length && isPddReviewHistoryText(text)) {
              var pddMoreList = findPddMoreControlsIn(card.el, platform, card.el);
              if (pddMoreList.length === 1) {
                descriptors.push({
                  detail: { kind: 'spa', label: '更多' },
                  spaControl: pddMoreList[0],
                  spaControlIndex: 0,
                  spaLabel: '更多',
                  entryMode: 'pddMore'
                });
              }
            }
            if (!taobaoOfficial && historyMode && platform === 'jd' && !anchors.length && isJdDeliveredHistoryText(text)) {
              var jdOrderControls = findJdOrderDetailSpaControlsIn(card.el, platform, { cardEl: card.el });
              for (var jdIdx = 0; jdIdx < jdOrderControls.length; jdIdx++) {
                descriptors.push({
                  detail: { kind: 'spa', label: '订单详情' },
                  spaControl: jdOrderControls[jdIdx].el,
                  spaControlIndex: jdIdx,
                  spaLabel: '订单详情',
                  entryMode: 'jdOrderDetail'
                });
              }
            }
          }
          if (!descriptors.length) descriptors.push({ detail: { kind: 'none' } });
          var hasRealEntry = descriptors.some(function (d) { return d.detail && (d.detail.kind === 'href' || d.detail.kind === 'spa'); });
          if (hasRealEntry && newCardIndicesByEl && newCardIndicesByEl.has(card.el)) {
            var staleNoneList = newCardIndicesByEl.get(card.el);
            for (var sn = 0; sn < staleNoneList.length; sn++) {
              var staleRec = staleNoneList[sn];
              for (var nc = newCards.length - 1; nc >= 0; nc--) {
                if (newCards[nc].token === staleRec.token) newCards.splice(nc, 1);
              }
              delete state.cards[staleRec.token];
              delete state.seen[staleRec.fp];
            }
            newCardIndicesByEl.delete(card.el);
          }
          var allSpa = descriptors.every(function (d) { return d.detail && d.detail.kind === 'spa'; });
          var recordText = text;
          if (historyMode && textTotals[textHash] > 1 && allSpa) {
            // 仅内部去重描述使用的稳定页序标识：不输出到诊断报告，也不包含页面原文/URL。
            recordText = text + '\n〔齐取页序' + (occ + 1) + '〕';
          }
          for (var dIdx = 0; dIdx < descriptors.length; dIdx++) {
            var desc = descriptors[dIdx];
            var detail = desc.detail;
            var fpSource = cardFp + '|' + (detail.kind === 'href'
              ? ('href:' + hashText(desc.anchorKey))
              : (detail.kind === 'spa'
                ? ('spa:' + desc.spaControlIndex + ':' + (detail.label || ''))
                : 'none'));
            var fp = hashText(fpSource);
            if (state.seen[fp]) continue;
            var token = 'c' + (state.nextToken++);
            state.seen[fp] = token;
            var record = {
              token: token,
              fingerprint: fp,
              cardFingerprint: cardFp,
              text: recordText,
              rawText: text,
              pageOrdinal: occ,
              entryMode: desc.entryMode || '',
              detail: detail,
              element: card.el,
              spaControl: desc.spaControl || null,
              spaTextHost: desc.spaTextHost || null,
              spaImage: desc.spaImage || null,
              spaControlIndex: desc.spaControlIndex === undefined ? -1 : desc.spaControlIndex,
              spaLabel: desc.spaLabel || '',
              processed: false
            };
            state.cards[token] = record;
            newCards.push({
              token: token,
              fingerprint: fp,
              cardFingerprint: cardFp,
              detail: detail.kind === 'href' ? { kind: 'href', url: detail.url } : (detail.kind === 'spa' ? { kind: 'spa', label: detail.label } : { kind: 'none' }),
              entryMode: desc.entryMode || '',
              text: recordText,
              source: typeof card.source === 'string' ? card.source : ''
            });
            if (detail.kind === 'none' && newCardIndicesByEl) {
              var existingNone = newCardIndicesByEl.get(card.el);
              if (!existingNone) { existingNone = []; newCardIndicesByEl.set(card.el, existingNone); }
              existingNone.push({ token: token, fp: fp });
            }
            added++;
          }
        }
        return added;
      });
    }

    ingestCurrent();

    // 懒加载：滚动/安全“加载更多”，只读取新增可见卡片；锚点分页直链留给引擎跨文档处理。
    var rounds = maxScrolls;
    var noNewRounds = 0;
    for (var round = 0; round < rounds; round++) {
      var beforeCount = Object.keys(state.cards).length;
      var beforeSig = signatureFromCards(latestDiscovery.cards);
      var loadInfo = findLoadMoreControlInfo(platform);
      var loadMore = loadInfo && loadInfo.exists && loadInfo.safe && loadInfo.kind === 'click' ? loadInfo.el : null;
      if (loadMore) clickElement(loadMore);
      try {
        var w = win();
        var d = doc();
        var height = (d.documentElement && d.documentElement.scrollHeight) || (d.body && d.body.scrollHeight) || 0;
        if (w && typeof w.scrollTo === 'function') w.scrollTo(0, height);
        if (d.body && typeof d.body.dispatchEvent === 'function' && typeof Event === 'function') {
          d.body.dispatchEvent(new Event('scroll'));
        }
      } catch (e) { /* ignore scroll errors */ }
      var effectiveScrollWait = scrollWaitMs;
      if (isTbPdd && effectiveScrollWait < 400) effectiveScrollWait = 400;
      if (effectiveScrollWait > 0) await sleep(effectiveScrollWait);
      if (isTbPdd) {
        // 滚动触发接口/懒加载时若仍显示加载壳，给有界补时，避免只读到旧卡片就当成完整列表。
        var lazyGraceDeadline = Date.now() + 1600;
        while (hasLoadingShellText(bodyText()) && Date.now() < lazyGraceDeadline) {
          auth = authState(platform);
          if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };
          await sleep(100);
        }
      }
      var addedNow = ingestCurrent();
      auth = authState(platform);
      if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };
      var afterSig = signatureFromCards(latestDiscovery.cards);
      if (beforeSig === afterSig && addedNow === 0) noNewRounds++;
      else noNewRounds = 0;
      if (noNewRounds >= 2) break;
      if (afterCountUnchanged(beforeCount, state) && addedNow === 0 && !loadMore) {
        // 页面高度/卡片均未变化时，继续滚动也不会触发懒加载。
        if (round >= 1) break;
      }
    }

    auth = authState(platform);
    if (auth !== 'ok') return { state: auth, cards: [], hasMore: false };

    var allNowInfo = latestDiscovery;
    var allNow = allNowInfo.cards;
    var signals = buildListSignals(platform, state, allNow);
    if (platform === 'jd') {
      var jdSummarySelected = 0;
      var jdOrderDetailSelected = 0;
      for (var mc = 0; mc < newCards.length; mc++) {
        var mcard = newCards[mc];
        if (mcard.entryMode === 'jdSummary') jdSummarySelected++;
        else if (mcard.detail && mcard.detail.kind !== 'none') jdOrderDetailSelected++;
      }
      signals.jdSummaryEntriesSelected = jdSummarySelected;
      signals.jdOrderDetailEntriesSelected = jdOrderDetailSelected;
    }
    var visibleEligible = 0;
    for (var v = 0; v < allNow.length; v++) {
      if (historyMode || state.filterApplied || sc().hasPendingCardSignal(allNow[v].text)) visibleEligible++;
    }
    state.lastPageSignature = signatureFromCards(allNow);
    var nextInfo = findNextPageControlInfo(platform);
    var moreInfo = findLoadMoreControlInfo(platform);
    var nextExists = !!(nextInfo && nextInfo.exists);
    var nextDisabled = !!(nextInfo && nextInfo.disabled);
    var moreExists = !!(moreInfo && moreInfo.exists);
    var unsafeNext = !!((nextInfo && nextInfo.exists && !nextInfo.safe) || (moreInfo && moreInfo.exists && !moreInfo.safe));
    var pagination = {
      nextPresent: !!(nextExists || nextDisabled),
      nextEnabled: nextExists,
      nextDisabled: nextDisabled,
      nextUnsafe: !!(nextInfo && nextInfo.exists && !nextInfo.safe),
      loadMorePresent: moreExists,
      loadMoreSafe: !!(moreInfo && moreInfo.exists && moreInfo.safe),
      lastPage: !nextExists && !moreExists
    };
    var emptyHint = latestDiscovery.cards.length ? false : sc().looksLikeEmptyList(bodyText(), platform);

    if (!newCards.length && Object.keys(state.cards).length === 0) {
      var allRawAreTakeout = latestDiscovery.rawCount > 0 && latestDiscovery.excludedCount === latestDiscovery.rawCount;
      var takeoutOnlyEmpty = !historyMode && latestDiscovery.excludedCount > 0 &&
        latestDiscovery.eligibleKeptCount === 0 &&
        (latestDiscovery.excludedEligibleCount > 0 || allRawAreTakeout);
      if (emptyHint && !hasLoadingShellText(bodyText())) {
        return {
          state: 'empty', cards: [], hasMore: false,
          filterApplied: state.filterApplied, filterFound: state.filterFound,
          filterDeclaredCount: state.filterDeclaredCount || 0,
          filterDeclaredCountRaw: state.filterDeclaredCountRaw || 0,
          takeoutExcludedCount: latestDiscovery.excludedCount,
          takeoutExcludedEligibleCount: latestDiscovery.excludedEligibleCount,
          takeoutFilteredAll: false,
          pageSignature: state.lastPageSignature,
          signals: signals
        };
      }
      if (takeoutOnlyEmpty) {
        if (nextExists || moreExists) {
          return {
            state: 'ok', cards: [], hasMore: true,
            hasLoadMore: !!(moreInfo && moreInfo.exists && moreInfo.safe && moreInfo.kind === 'click'),
            unsafeNextControl: unsafeNext,
            filterApplied: state.filterApplied, filterFound: state.filterFound,
            filterDeclaredCount: state.filterDeclaredCount || 0,
            filterDeclaredCountRaw: state.filterDeclaredCountRaw || 0,
            takeoutExcludedCount: latestDiscovery.excludedCount,
            takeoutExcludedEligibleCount: latestDiscovery.excludedEligibleCount,
            takeoutFilteredAll: true,
            historyMode: historyMode,
            emptyHint: emptyHint,
            pagination: pagination,
            pageIndex: state.pageIndex,
            pageSignature: state.lastPageSignature,
            totalSeen: Object.keys(state.cards).length,
            visibleEligible: visibleEligible,
            signals: signals
          };
        }
        return {
          state: 'empty', cards: [], hasMore: false,
          filterApplied: state.filterApplied, filterFound: state.filterFound,
          filterDeclaredCount: state.filterDeclaredCount || 0,
          filterDeclaredCountRaw: state.filterDeclaredCountRaw || 0,
          takeoutExcludedCount: latestDiscovery.excludedCount,
          takeoutExcludedEligibleCount: latestDiscovery.excludedEligibleCount,
          takeoutFilteredAll: true,
          pageSignature: state.lastPageSignature,
          signals: signals
        };
      }
      var finalBody = bodyText();
      var unrecReasonCode = (hasLoadingShellText(finalBody) || !finalBody.trim() || countVisibleIframes(doc()) > 0)
        ? 'LIST_LOADING_INCOMPLETE'
        : (sc().looksLikeNonEmptyOrderPage(finalBody) ? 'UNRECOGNIZED_NONEMPTY_LIST' : 'NO_CARDS');
      return {
        state: 'unrecognized',
        reasonCode: unrecReasonCode,
        cards: [],
        hasMore: false,
        filterApplied: state.filterApplied,
        filterFound: state.filterFound,
        filterDeclaredCount: state.filterDeclaredCount || 0,
        filterDeclaredCountRaw: state.filterDeclaredCountRaw || 0,
        takeoutExcludedCount: latestDiscovery.excludedCount,
        pageSignature: state.lastPageSignature,
        signals: signals
      };
    }

    return {
      state: 'ok',
      cards: newCards,
      hasMore: nextExists || moreExists,
      hasLoadMore: !!(moreInfo && moreInfo.exists && moreInfo.safe && moreInfo.kind === 'click'),
      unsafeNextControl: unsafeNext,
      filterApplied: state.filterApplied,
      filterFound: state.filterFound,
      filterDeclaredCount: state.filterDeclaredCount || 0,
      filterDeclaredCountRaw: state.filterDeclaredCountRaw || 0,
      takeoutExcludedCount: latestDiscovery.excludedCount,
      takeoutExcludedEligibleCount: latestDiscovery.excludedEligibleCount,
      historyMode: historyMode,
      emptyHint: emptyHint,
      pagination: pagination,
      pageIndex: state.pageIndex,
      pageSignature: state.lastPageSignature,
      totalSeen: Object.keys(state.cards).length,
      visibleEligible: visibleEligible,
      signals: signals
    };
  }

  function afterCountUnchanged(beforeCount, state) {
    return Object.keys(state.cards).length === beforeCount;
  }

  async function nextPage(options) {
    var opts = options || {};
    var platform = opts.platform || (getState() && getState().platform);
    var state = getState();
    if (!state || state.platform !== platform) return { state: 'error', reasonCode: 'NOT_PREPARED', clicked: false };
    var auth = authState(platform);
    if (auth !== 'ok') return { state: auth, clicked: false, changed: false };
    if (listUrlKind(platform) !== 'list') return { state: 'unexpected_page', clicked: false, changed: false };
    var waitMs = num(opts.waitMs, 4500);
    var nextInfo = findNextPageControlInfo(platform);
    var chosen = nextInfo && nextInfo.exists ? nextInfo : null;
    var moreInfo0 = findLoadMoreControlInfo(platform);
    if (!chosen && moreInfo0 && moreInfo0.exists) chosen = moreInfo0;
    if (!chosen) {
      var disabled = !!((nextInfo && nextInfo.disabled) || (moreInfo0 && moreInfo0.disabled));
      return {
        state: 'ok',
        clicked: false,
        changed: false,
        hasMore: false,
        disabled: disabled,
        reasonCode: disabled ? 'NEXT_DISABLED' : 'NO_NEXT_CONTROL'
      };
    }
    if (!chosen.safe) {
      return {
        state: 'unsafe_navigation',
        reasonCode: chosen.reasonCode || 'UNSAFE_NAVIGATION',
        clicked: false,
        changed: false,
        hasMore: false
      };
    }
    if (chosen.kind === 'anchor-list' && chosen.navigationUrl) {
      // 直链由引擎校验后跨文档导航，避免注入 Promise 跨载入被销毁。
      return {
        state: 'navigate',
        action: 'next',
        navigationUrl: chosen.navigationUrl,
        clicked: false,
        changed: false,
        hasMore: false
      };
    }
    var control = chosen.el;
    var beforeSig = cardPageSignature(platform);
    if (!clickElement(control)) {
      return {
        state: 'ok',
        clicked: false,
        changed: false,
        hasMore: false,
        disabled: isDisabled(control),
        reasonCode: isDisabled(control) ? 'NEXT_DISABLED' : 'CLICK_FAILED'
      };
    }
    var deadline = Date.now() + Math.max(0, waitMs);
    var changed = false;
    while (true) {
      await sleep(Math.min(120, Math.max(10, waitMs)));
      var authNow = authState(platform);
      if (authNow !== 'ok') return { state: authNow, clicked: true, changed: false };
      var kind = listUrlKind(platform);
      if (kind !== 'list') return { state: 'unexpected_page', urlKind: kind, clicked: true, changed: false };
      var sig = cardPageSignature(platform);
      if (sig !== beforeSig) { changed = true; break; }
      if (Date.now() >= deadline) break;
    }
    if (changed) {
      state.pageIndex++;
      state.lastPageSignature = cardPageSignature(platform);
    }
    var nInfo = findNextPageControlInfo(platform);
    var mInfo = findLoadMoreControlInfo(platform);
    return {
      state: 'ok',
      clicked: true,
      changed: changed,
      hasMore: !!((nInfo && nInfo.exists) || (mInfo && mInfo.exists)),
      disabled: !changed && !!((nInfo && nInfo.disabled) || isDisabled(control))
    };
  }

  function detailRootReady(platform, rootEl, historyMode) {
    if (!rootEl) return false;
    var fullRaw = rootText(rootEl);
    if (platform === 'taobao' && isTaobaoMarketLogisticsPage()) {
      var marketText = taobaoMarketTextForRoot(rootEl);
      if (marketText && taobaoMarketTextReady(marketText)) return true;
      if (!hasLoadingShellText(fullRaw) && sc().isExplicitNoLogisticsText(fullRaw + '\n' + (marketText || ''))) return true;
      return false;
    }
    if (!fullRaw.trim()) return false;
    var raw = platform === 'pdd' ? pddLogisticsWindowText(fullRaw) : fullRaw;
    if ((platform === 'taobao' || platform === 'pdd') && !hasLoadingShellText(fullRaw) &&
      sc().isExplicitNoLogisticsText(platform === 'pdd' ? raw : fullRaw)) return true;
    var text = normalizeSiteDetailText(platform, raw);
    var ids = identifiersInText(text, { historyMode: !!historyMode, platform: platform, logisticsContext: true });
    if (ids.waybills.length || ids.codes.length) return true;
    if (historyMode && isHistoryTraceOnlyText(historyTraceOnlySourceText(raw))) return true;
    if (findPackageBlockElements(rootEl, platform).length >= 2) return true;
    if (moduleExtractSelectors(platform, 'detailSectionSelectors').length ||
      moduleExtractSelectors(platform, 'traceSectionSelectors').length) {
      var modDetails = queryModuleSectionElements(rootEl, platform, 'detailSectionSelectors');
      var modTraces = queryModuleSectionElements(rootEl, platform, 'traceSectionSelectors');
      if (modDetails.length >= 2) return true;
      for (var d = 0; d < modDetails.length; d++) {
        var dText = normalizeSiteDetailText(platform, modDetails[d].text);
        var dIds = identifiersInText(dText, { historyMode: !!historyMode, platform: platform, logisticsContext: true });
        if (dIds.waybills.length || dIds.codes.length) return true;
        if (!hasLoadingShellText(modDetails[d].text) && sc().isExplicitNoLogisticsText(modDetails[d].text)) return true;
      }
      if (historyMode && modTraces.length) {
        var tJoined = modTraces.map(function (x) { return x.text; }).join('\n');
        var tClean = sanitizeScopedTraceText(tJoined);
        if (tClean && isHistoryTraceOnlyText(tClean)) return true;
      }
    }
    return false;
  }

  async function extractDetail(options) {
    var opts = options || {};
    var platform = opts.platform;
    var state = getState();
    var historyMode = !!(opts.historyMode === true || (state && state.historyMode));
    var waitMs = num(opts.waitMs, 5000);
    var clickWait = num(opts.clickWaitMs, 600);
    var kind = listUrlKind(platform);
    var auth = authState(platform);
    if (auth !== 'ok') return { state: auth, packages: [], declaredPackages: 0 };
    if (kind !== 'detail') return { state: 'unexpected_page', urlKind: kind, packages: [], declaredPackages: 0 };

    await waitForContentOrAuth(platform, waitMs, historyMode);
    auth = authState(platform);
    if (auth !== 'ok') return { state: auth, packages: [], declaredPackages: 0 };

    var pre = extractFromRoot(platform, doc().body, { historyMode: historyMode });
    if (pre.state === 'unrecognized') {
      var tracking;
      if (platform === 'taobao' && isTaobaoMarketLogisticsPage()) {
        var trackingLoc = locateTaobaoMarketSection(doc().body);
        tracking = (trackingLoc && trackingLoc.root && trackingLoc.root !== doc().body)
          ? findSafeTrackingLinks(platform, trackingLoc.root)
          : { anchors: [], spa: [] };
      } else {
        tracking = findSafeTrackingLinks(platform);
      }
      if (tracking.anchors.length) {
        var urls = tracking.anchors.map(function (x) { return x.url; });
        return {
          state: 'follow',
          detailUrl: urls[0],
          detailUrls: urls,
          packages: [],
          declaredPackages: Math.max(pre.declaredPackages || 0, urls.length),
          reasonCode: urls.length > 1 ? 'FOLLOW_MULTIPLE_TRACKING_LINKS' : 'FOLLOW_TRACKING_LINK',
          signals: buildDetailSignals(platform, doc().body, pre, { parseFailed: 0, emptyShell: 0 })
        };
      }
      if (tracking.spa.length > 1) {
        return {
          state: 'ambiguous',
          reasonCode: 'MULTIPLE_TRACKING_CONTROLS_UNSUPPORTED',
          packages: [],
          declaredPackages: Math.max(pre.declaredPackages || 0, tracking.spa.length),
          signals: buildDetailSignals(platform, doc().body, pre, { parseFailed: 0, ambiguous: 1 })
        };
      }
      if (tracking.spa.length === 1) {
        if (clickElement(tracking.spa[0].el)) {
          await sleep(clickWait);
          await waitForContentOrAuth(platform, Math.min(waitMs, 2500), historyMode);
        }
      }
    }
    auth = authState(platform);
    if (auth !== 'ok') return { state: auth, packages: [], declaredPackages: 0 };
    var extractOpts = {};
    Object.keys(opts).forEach(function (k) { extractOpts[k] = opts[k]; });
    extractOpts.historyMode = historyMode;
    var result = await extractBlocksInternal(platform, extractOpts);
    if (result && typeof result === 'object') {
      result.signals = buildDetailSignals(platform, doc().body, result);
    }
    return result;
  }

  function collectPddMenuSurfaces() {
    var all = allElements(doc());
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el) || isSkippedRegion(el)) continue;
      var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
      var cls = (el.className || '') + ' ' + (el.id || '') + ' ' +
        (el.getAttribute ? ((el.getAttribute('class') || '') + ' ' + (el.getAttribute('id') || '')) : '');
      if (role === 'menu' || role === 'dialog' || role === 'alertdialog' || role === 'listbox' ||
        /(?:^|[\s_-])(?:menu|panel|popup|popover|overlay|drawer|sheet|dropdown|layer)(?:$|[\s_-])/i.test(cls)) {
        out.push(el);
      }
    }
    return out;
  }

  function isPddLogisticsLabel(text) {
    return sc().isSafeDetailControlLabel(text) === '查看物流';
  }

  function pddLogisticsLabelOf(el) {
    if (!el || el.nodeType !== 1) return '';
    var raw = sc().oneLine(textOf(el));
    if (raw && sc().isSafeDetailControlLabel(raw) === '查看物流') return '查看物流';
    if (raw && !isDecorativeGlyphText(raw)) return '';
    if (el.getAttribute) {
      var aria = el.getAttribute('aria-label') || '';
      var title = el.getAttribute('title') || '';
      if (aria && sc().isSafeDetailControlLabel(aria) === '查看物流') return '查看物流';
      if (title && sc().isSafeDetailControlLabel(title) === '查看物流') return '查看物流';
    }
    return '';
  }

  function snapshotVisiblePddDetailEls() {
    var all = allElements(doc());
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!isVisible(el)) continue;
      if (pddLogisticsLabelOf(el)) out.push(el);
    }
    return out;
  }

  function isInsideOtherPddCard(el, currentCardEl, state) {
    if (!el || !state || !state.cards) return false;
    var keys = Object.keys(state.cards);
    for (var i = 0; i < keys.length; i++) {
      var card = state.cards[keys[i]];
      if (!card || !card.element) continue;
      if (card.element === currentCardEl) continue;
      if (card.element === el) return true;
      if (typeof card.element.contains === 'function' && card.element.contains(el)) return true;
    }
    return false;
  }

  function isSafePddLogisticsControl(el, platform, scopeRoot) {
    if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el) || isSubmitLikeControl(el)) return false;
    if (isInsideForm(el)) return false;
    if (hasNonDecorativeTextChild(el)) return false;
    if (!pddLogisticsLabelOf(el)) return false;
    if (el.tagName === 'A') {
      var selfHref = el.getAttribute ? String(el.getAttribute('href') || '').trim() : '';
      if (!selfHref || selfHref.charAt(0) === '#' || isBenignNoOpHref(selfHref)) {
        if (!isSpaClickable(el, platform)) return false;
      } else if (!sc().resolveTrustedDetailUrl(platform, selfHref, pageHref())) {
        return false;
      }
    } else if (!isSpaClickable(el, platform)) {
      return false;
    }
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 14) {
      if (cur.tagName === 'FORM') return false;
      if (cur !== el && (isSubmitLikeControl(cur) || isDisabled(cur))) return false;
      if (cur !== el && cur.tagName === 'A') {
        var href = cur.getAttribute ? String(cur.getAttribute('href') || '').trim() : '';
        if (href && href.charAt(0) !== '#' && !isBenignNoOpHref(href) &&
          !sc().resolveTrustedDetailUrl(platform, href, pageHref())) return false;
      }
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return false;
        var targets = inlineLocationTargets(cur, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          if (!sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref())) return false;
        }
        if (onclickNavigationUnsafe(onclick, targets)) return false;
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      // 菜单容器常带事件委托 onclick，其整段文本同时含“查看物流 删除订单”；
      // 只对真正的按钮/链接自身检查危险文案，避免把安全 LI 误判为危险祖先。
      var nativeInteractive = cur === el || cur.tagName === 'BUTTON' || cur.tagName === 'A' ||
        role === 'button' || role === 'link';
      if (nativeInteractive && sc().isDangerousControlText(textOf(cur))) return false;
      if (scopeRoot && cur === scopeRoot) break;
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return true;
  }

  function collectNewPddLogisticsControlsInScope(scopeRoot, platform, beforeVisible, scopeForSafety, beforeAllEls) {
    if (!scopeRoot) return [];
    var nodes = [];
    if (scopeRoot.nodeType === 1) nodes.push(scopeRoot);
    var descendants = allElements(scopeRoot);
    for (var i = 0; i < descendants.length; i++) nodes.push(descendants[i]);
    var matches = [];
    for (var j = 0; j < nodes.length; j++) {
      var el = nodes[j];
      if (matches.indexOf(el) !== -1) continue;
      if (!isVisible(el) || isDisabled(el)) continue;
      if (!pddLogisticsLabelOf(el)) continue;
      if (lookupHas(beforeVisible, el)) continue;
      if (beforeAllEls && lookupHas(beforeAllEls, el)) continue;
      if (!isSafePddLogisticsControl(el, platform, scopeForSafety === undefined ? scopeRoot : scopeForSafety)) continue;
      matches.push(el);
    }
    return leafOnlyElements(matches);
  }

  function collectNewBarePddLogisticsControls(platform, cardEl, state, beforeAllEls, beforeVisible) {
    var all = allElements(doc());
    var matches = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (lookupHas(beforeAllEls, el)) continue;
      if (!isVisible(el) || isDisabled(el)) continue;
      if (!pddLogisticsLabelOf(el)) continue;
      if (lookupHas(beforeVisible, el)) continue;
      if (cardEl && cardEl.contains && cardEl.contains(el)) continue;
      if (isInsideOtherPddCard(el, cardEl, state)) continue;
      if (!isSafePddLogisticsControl(el, platform, null)) continue;
      matches.push(el);
    }
    return leafOnlyElements(matches);
  }

  async function resolvePddMoreLogisticsControl(card, moreControl, cardEl, platform, state, waitMs) {
    var beforeMenus = toLookupSet(collectPddMenuSurfaces());
    var beforeVisible = toLookupSet(snapshotVisiblePddDetailEls());
    var beforeAllEls = toLookupSet(allElements(doc()));
    var nestedCtx = resolvePddNestedMoreAnchor(moreControl, cardEl, platform, state);
    if (!clickElement(nestedCtx ? nestedCtx.clickTarget : moreControl)) {
      return {
        failed: true,
        response: {
          state: 'unsupported', reasonCode: 'PDD_MORE_CLICK_FAILED', packages: [], declaredPackages: 0,
          restored: true, signals: { notOpened: 1 }
        }
      };
    }
    var deadline = Date.now() + Math.max(0, waitMs);
    var pollSleep = Math.max(10, Math.min(80, waitMs || 10));
    var nestedSawMenu = false;
    while (true) {
      var pollRes = withDomPass(function () {
        var nestedRes = nestedCtx ? resolvePddNestedSubmenuTarget(nestedCtx, platform, cardEl, state) : { status: 'none' };
        if (nestedRes.status === 'unsafe') {
          return {
            failed: true,
            response: {
              state: 'unsupported', reasonCode: 'PDD_MORE_DETAIL_UNSAFE', packages: [], declaredPackages: 0,
              restored: true, signals: { notOpened: 1 }
            }
          };
        }
        if (nestedRes.status === 'ambiguous') {
          return {
            failed: true,
            response: {
              state: 'ambiguous', reasonCode: 'PDD_MORE_DETAIL_AMBIGUOUS', packages: [], declaredPackages: 0,
              restored: true, signals: { notOpened: 1, ambiguous: 1 }
            }
          };
        }
        if (nestedRes.status === 'waiting' || nestedRes.sawMenu) nestedSawMenu = true;
        var freshMenus = collectPddMenuSurfaces().filter(function (el) {
          if (lookupHas(beforeMenus, el)) return false;
          if (el.isConnected === false || !isVisible(el)) return false;
          if (isInsideOtherPddCard(el, cardEl, state)) return false;
          return true;
        });
        freshMenus = freshMenus.filter(function (el) {
          return !freshMenus.some(function (other) {
            return other !== el && typeof other.contains === 'function' && other.contains(el);
          });
        });
        // 真实弹层可能有独立的遮罩层与菜单层同时出现；不再仅凭浮层数量判歧义，
        // 继续按“仅本次新增、唯一安全查看物流控件”收集候选，候选仍多于一个时才判歧义。
        var candidates = [];
        if (cardEl && cardEl.isConnected !== false) {
          var cardCandidates = collectNewPddLogisticsControlsInScope(cardEl, platform, beforeVisible, cardEl, beforeAllEls);
          for (var cc = 0; cc < cardCandidates.length; cc++) candidates.push(cardCandidates[cc]);
        }
        for (var fm = 0; fm < freshMenus.length; fm++) {
          var menuCandidates = collectNewPddLogisticsControlsInScope(freshMenus[fm], platform, beforeVisible, freshMenus[fm], beforeAllEls);
          for (var mc = 0; mc < menuCandidates.length; mc++) {
            if (candidates.indexOf(menuCandidates[mc]) === -1) candidates.push(menuCandidates[mc]);
          }
        }
        var bareCandidates = collectNewBarePddLogisticsControls(platform, cardEl, state, beforeAllEls, beforeVisible);
        for (var bc = 0; bc < bareCandidates.length; bc++) {
          if (candidates.indexOf(bareCandidates[bc]) === -1) candidates.push(bareCandidates[bc]);
        }
        candidates = leafOnlyElements(candidates);
        if (nestedRes.status === 'target') {
          var nestedControl = nestedRes.control;
          var nestedLi = nestedRes.li;
          var extraCandidates = candidates.filter(function (cand) {
            if (cand === nestedControl || cand === nestedLi) return false;
            if (typeof nestedLi.contains === 'function' && nestedLi.contains(cand)) return false;
            if (typeof cand.contains === 'function' && cand.contains(nestedControl) &&
              typeof nestedLi.contains === 'function' && nestedLi.contains(cand)) return false;
            return true;
          });
          if (extraCandidates.length) {
            return {
              failed: true,
              response: {
                state: 'ambiguous', reasonCode: 'PDD_MORE_DETAIL_AMBIGUOUS', packages: [], declaredPackages: 0,
                restored: true, signals: { notOpened: 1, ambiguous: 1 }
              }
            };
          }
          return { failed: false, control: nestedControl, cardEl: cardEl };
        }
        if (candidates.length > 1) {
          return {
            failed: true,
            response: {
              state: 'ambiguous', reasonCode: 'PDD_MORE_DETAIL_AMBIGUOUS', packages: [], declaredPackages: 0,
              restored: true, signals: { notOpened: 1, ambiguous: 1 }
            }
          };
        }
        if (candidates.length === 1) {
          return { failed: false, control: candidates[0], cardEl: cardEl };
        }
        if (Date.now() >= deadline) {
          var menuText = freshMenus.map(function (m) { return textOf(m); }).join('\n');
          var reason = (nestedSawMenu || (freshMenus.length && /查看物流/.test(menuText)))
            ? 'PDD_MORE_DETAIL_UNSAFE'
            : 'PDD_MORE_DETAIL_NOT_FOUND';
          return {
            failed: true,
            response: {
              state: 'unsupported', reasonCode: reason, packages: [], declaredPackages: 0,
              restored: true, signals: { notOpened: 1 }
            }
          };
        }
        return null;
      });
      if (pollRes) return pollRes;
      await sleep(pollSleep);
    }
  }

  function isInCurrentBody(el) {
    var body = doc() && doc().body;
    if (!el) return false;
    if (!body) return el.isConnected !== false;
    if (typeof body.contains !== 'function') return el.isConnected !== false;
    return !!body.contains(el);
  }

  function cardSpaControlMatches(card, control, platform, cardEl) {
    if (!card || !control || !isVisible(control) || isDisabled(control) || isSubmitLikeControl(control)) return false;
    if (!isInCurrentBody(control)) return false;
    var mode = card.entryMode || '';
    if (mode === 'pddMore' || (card.detail && card.detail.label === '更多')) {
      if (!cardEl || !cardEl.contains || !cardEl.contains(control)) return false;
      return isPddMoreControl(control, cardEl);
    }
    if (mode === 'jdSummary' || (platform === 'jd' && card.detail && card.detail.label === '物流摘要')) {
      if (!cardEl || !cardEl.contains || !cardEl.contains(control)) return false;
      var summaryInfo = inspectJdSummaryCard(cardEl, platform);
      return !!(summaryInfo.valid && summaryInfo.control === control);
    }
    if (mode === 'jdOrderDetail' || (platform === 'jd' && card.detail && card.detail.label === '订单详情')) {
      if (!cardEl || !cardEl.contains || !cardEl.contains(control)) return false;
      if (platform === 'jd' && isJdSplitSuborderRowElement(cardEl)) {
        var splitMatch = findJdSplitOrderDetailControl(cardEl, platform);
        return !!(splitMatch.status === 'target' && splitMatch.el === control);
      }
      return isJdOrderDetailControl(control, platform, cardEl);
    }
    if (!safeDetailControlLabelOf(control)) return false;
    return isSpaClickable(control, platform);
  }

  function resolveCardSpaControl(card, platform, currentControl, state) {
    var rawCardText = clip(card.rawText !== undefined ? card.rawText : card.text, MAX_CARD_TEXT);
    var cardEl = card.element && card.element.isConnected !== false && isInCurrentBody(card.element) ? card.element : null;
    if (cardEl && cardIdentityMatches(rawCardText, textOf(cardEl)) &&
      cardSpaControlMatches(card, currentControl, platform, cardEl)) {
      return { control: currentControl, cardEl: cardEl };
    }
    var refreshed = discoverCards(platform, state);
    var matches = [];
    for (var i = 0; i < refreshed.length; i++) {
      if (cardIdentityMatches(rawCardText, refreshed[i].text)) matches.push(refreshed[i]);
    }
    if (!matches.length) return { control: null, cardEl: cardEl, reasonCode: 'CARD_IDENTITY_CHANGED' };
    var ordinal = typeof card.pageOrdinal === 'number' ? card.pageOrdinal : 0;
    var match = matches[Math.min(ordinal, matches.length - 1)];
    var list = [];
    if (card.entryMode === 'pddMore') {
      list = findPddMoreControlsIn(match.el, platform, match.el).map(function (el) { return { el: el }; });
    } else if (card.entryMode === 'jdSummary') {
      list = findJdLogisticsSummaryControlsIn(match.el, platform, { cardEl: match.el });
    } else if (card.entryMode === 'jdOrderDetail') {
      if (platform === 'jd' && isJdSplitSuborderRowElement(match.el)) {
        var splitDetail = findJdSplitOrderDetailControl(match.el, platform);
        if (splitDetail.status === 'target') list = [{ el: splitDetail.el }];
        else if (splitDetail.status === 'ambiguous') return { control: null, cardEl: match.el, reasonCode: 'JD_ORDER_DETAIL_AMBIGUOUS' };
      } else {
        list = findJdOrderDetailSpaControlsIn(match.el, platform, { cardEl: match.el });
      }
    } else {
      list = findSafeSpaControlsIn(match.el, platform);
    }
    var pickIdx = (typeof card.spaControlIndex === 'number' && card.spaControlIndex >= 0) ? card.spaControlIndex : 0;
    if (list.length && pickIdx >= list.length) {
      if (list.length === 1) pickIdx = 0;
      else return { control: null, cardEl: match.el, reasonCode: 'SPA_CONTROL_INDEX_CHANGED' };
    }
    var picked = list.length ? (list[pickIdx].el || list[pickIdx]) : null;
    if (picked && cardIdentityMatches(rawCardText, textOf(match.el)) &&
      cardSpaControlMatches(card, picked, platform, match.el)) {
      card.element = match.el;
      return { control: picked, cardEl: match.el };
    }
    if (card.entryMode === 'jdSummary' && cardIdentityMatches(rawCardText, textOf(match.el))) {
      return { control: null, cardEl: match.el, reasonCode: 'SPA_CONTROL_UNAVAILABLE' };
    }
    if (platform === 'jd' && card.entryMode === 'jdOrderDetail' &&
      cardIdentityMatches(rawCardText, textOf(match.el)) && isJdSplitSuborderRowElement(match.el)) {
      return { control: null, cardEl: match.el, reasonCode: 'JD_ORDER_DETAIL_CONTROL_UNAVAILABLE' };
    }
    return { control: null, cardEl: match.el, reasonCode: 'CARD_IDENTITY_CHANGED' };
  }

  async function processSpaDetail(options) {
    var opts = options || {};
    var platform = opts.platform;
    var state = getState();
    var historyMode = !!(opts.historyMode === true || (state && state.historyMode));
    if (!state || !state.cards[opts.token]) return { state: 'unsupported', reasonCode: 'CARD_TOKEN_MISSING', packages: [], signals: { notOpened: 1 } };
    var card = state.cards[opts.token];
    if (!card.detail || card.detail.kind !== 'spa') return { state: 'unsupported', reasonCode: 'NO_SPA_CONTROL', packages: [], signals: { notOpened: 1 } };
    if (card.processed) return { state: 'unsupported', reasonCode: 'SPA_ALREADY_PROCESSED', packages: [], signals: { notOpened: 1 } };
    var auth = authState(platform);
    if (auth !== 'ok') return { state: auth, packages: [] };
    if (listUrlKind(platform) !== 'list') return { state: 'unexpected_page', packages: [] };

    var resolved = resolveCardSpaControl(card, platform, card.spaControl, state);
    var control = resolved.control;
    var cardEl = resolved.cardEl;
    if (!control) {
      card.processed = true;
      var missingReason = resolved.reasonCode || (card.entryMode === 'pddMore'
        ? 'PDD_MORE_CONTROL_UNAVAILABLE'
        : (card.entryMode === 'jdOrderDetail' ? 'JD_ORDER_DETAIL_CONTROL_UNAVAILABLE' : 'SPA_CONTROL_UNAVAILABLE'));
      return { state: 'unsupported', reasonCode: missingReason, packages: [], signals: { notOpened: 1 } };
    }

    var waitMs = num(opts.waitMs, 4500);
    var clickWait = num(opts.clickWaitMs, 450);
    if (card.entryMode === 'pddMore') {
      var moreResult = await resolvePddMoreLogisticsControl(card, control, cardEl, platform, state, waitMs);
      if (moreResult.failed) {
        card.processed = true;
        var failResp = moreResult.response || {
          state: 'unsupported', reasonCode: 'PDD_MORE_DETAIL_NOT_FOUND', packages: [], declaredPackages: 0,
          restored: true, signals: { notOpened: 1 }
        };
        failResp.restored = true;
        return failResp;
      }
      control = moreResult.control;
      cardEl = moreResult.cardEl;
    }
    var beforePath = (win().location || root.location || {}).pathname || '';
    var beforeBodyHash = hashText(bodyText());
    var beforeElCount = (doc() && doc().getElementsByTagName) ? doc().getElementsByTagName('*').length : 0;
    var beforeSurfaces = collectSurfaceCandidates(platform);
    var beforeCloses = snapshotCloseControls();

    var jdTarget = platform === 'jd' && card.entryMode === 'jdOrderDetail' && isJdSplitSuborderRowElement(cardEl);
    if (jdTarget) control.setAttribute('data-qiqu-jd-detail', '1');
    var pddOpenSession = null;
    var pddOpenCalls = [];
    var pddFirstOpenAt = 0;
    if (platform === 'pdd' && !jdCaptureSessionActive) {
      var openSess = beginJdOpenSession();
      if (openSess && openSess.ok) {
        pddOpenSession = openSess;
        pddOpenSession.setOnCall(function () {
          if (!pddFirstOpenAt) pddFirstOpenAt = Date.now();
        });
      }
    }
    var clicked = false;
    var clickStartedAt = Date.now();
    var retriedInnerTextHost = false;
    var retriedInnerImage = false;
    var jdDomChanged = false;
    var deadline = clickStartedAt + Math.max(0, waitMs);
    var pollSleep = Math.max(10, Math.min(140, waitMs || 10));
    var surface = null;
    var opened = false;
    var pathChanged = false;
    var sawLoadingShell = false;
    try {
      try { clicked = clickElement(control); }
      finally { if (jdTarget) control.removeAttribute('data-qiqu-jd-detail'); }
      if (!clicked) {
        card.processed = true;
        return { state: 'unsupported', reasonCode: 'SPA_CLICK_FAILED', packages: [], signals: { notOpened: 1 } };
      }

      while (true) {
        await sleep(pollSleep);
        auth = authState(platform);
        if (auth !== 'ok') return { state: auth, packages: [] };
        var location = win().location || root.location || {};
        if ((location.pathname || '') !== beforePath) {
          pathChanged = true;
          opened = true;
          if (detailRootReady(platform, doc().body, historyMode)) break;
          if (Date.now() >= deadline) break;
          continue;
        }
        var tickBodyText = bodyText();
        var tickBodyHash = hashText(tickBodyText);
        if (!jdDomChanged && card.entryMode === 'jdSummary') {
          var tickElCount = (doc() && doc().getElementsByTagName) ? doc().getElementsByTagName('*').length : 0;
          if (tickBodyHash !== beforeBodyHash || tickElCount !== beforeElCount) jdDomChanged = true;
        }
        var freshSurface = findNewSurface(beforeSurfaces, platform);
        if (freshSurface) {
          if (!surface || !surface.isConnected || !isVisible(surface)) {
            surface = freshSurface;
          } else if (surface !== freshSurface) {
            if (typeof surface.contains === 'function' && surface.contains(freshSurface)) {
              // 保留已包含新内容的外层弹层，避免退回到内部小节点。
            } else if (typeof freshSurface.contains === 'function' && freshSurface.contains(surface)) {
              surface = freshSurface;
            } else if (detailRootReady(platform, freshSurface, historyMode) || textOf(freshSurface).length >= textOf(surface).length) {
              surface = freshSurface;
            }
          }
          opened = true;
        } else if (surface && (!surface.isConnected || !isVisible(surface))) {
          surface = null;
        }
        if (!surface) {
          // 无弹层类名时，用新出现的安全关闭按钮定位其所在容器；不点击任意按钮。
          var newClose = findSafeCloseControl(doc(), beforeCloses);
          if (newClose) {
            var closeAncestor = newClose;
            for (var up = 0; up < 5 && closeAncestor.parentElement && closeAncestor.parentElement !== doc().body; up++) {
              closeAncestor = closeAncestor.parentElement;
              if (textOf(closeAncestor).length >= 20) break;
            }
            surface = closeAncestor !== doc().body ? closeAncestor : (newClose.parentElement || newClose);
            opened = true;
          }
        }
        if (surface) {
          opened = true;
          var stext = rootText(surface);
          if (hasLoadingShellText(stext)) sawLoadingShell = true;
          if (detailRootReady(platform, surface, historyMode)) break;
        } else if (tickBodyHash !== beforeBodyHash) {
          if (hasLoadingShellText(tickBodyText)) sawLoadingShell = true;
          if (detailRootReady(platform, doc().body, historyMode)) { opened = true; break; }
        }
        if (!opened && pddOpenSession && pddOpenSession.calls.length &&
          pddFirstOpenAt && (Date.now() - pddFirstOpenAt) >= Math.min(250, Math.max(0, waitMs))) {
          break;
        }
        if (!opened && !retriedInnerTextHost && card.entryMode === 'jdSummary' &&
          (Date.now() - clickStartedAt) >= Math.min(900, Math.floor(waitMs / 3))) {
          retriedInnerTextHost = true;
          var innerHost = card.spaTextHost;
          if (!innerHost || innerHost === control || !control.contains || !control.contains(innerHost) || !isVisible(innerHost)) {
            var innerNodes = allElements(control);
            innerHost = null;
            for (var ih = 0; ih < innerNodes.length; ih++) {
              var ihCand = innerNodes[ih];
              if (!ihCand || ihCand === control || !isVisible(ihCand)) continue;
              if (/^(?:IMG|SCRIPT|STYLE|NOSCRIPT|SVG|PATH)$/.test(ihCand.tagName)) continue;
              var ihText = textOf(ihCand);
              if (!ihText || !JD_SUMMARY_PHRASE_RE.test(ihText)) continue;
              var ihHasInner = false;
              for (var ih2 = 0; ih2 < innerNodes.length; ih2++) {
                if (ih2 === ih) continue;
                var ihSub = innerNodes[ih2];
                if (ihSub && isVisible(ihSub) && ihCand.contains && ihCand.contains(ihSub) &&
                  JD_SUMMARY_PHRASE_RE.test(textOf(ihSub))) { ihHasInner = true; break; }
              }
              if (!ihHasInner) { innerHost = ihCand; break; }
            }
          }
          if (innerHost && innerHost !== control && control.contains && control.contains(innerHost) &&
            isVisible(innerHost) && !isJdSummaryGroupUnsafe(innerHost, platform)) {
            clickElement(innerHost);
          }
        }
        if (!opened && !retriedInnerImage && card.entryMode === 'jdSummary' &&
          (Date.now() - clickStartedAt) >= Math.min(1800, Math.floor((waitMs * 2) / 3))) {
          retriedInnerImage = true;
          var innerImg = card.spaImage;
          if (innerImg && innerImg !== control && control.contains && control.contains(innerImg) &&
            isVisible(innerImg) && !isJdSummaryGroupUnsafe(innerImg, platform)) {
            clickElement(innerImg);
          }
        }
        if (Date.now() >= deadline) break;
      }
      if (pddOpenSession) pddOpenCalls = pddOpenSession.calls.slice();
    } finally {
      if (pddOpenSession) {
        pddOpenSession.restore();
        pddOpenSession = null;
      }
    }

    if (!opened) {
      if (platform === 'pdd' && pddOpenCalls.length === 1) {
        var trustedPddUrl = sc().resolveTrustedDetailUrl('pdd', pddOpenCalls[0], pageHref());
        if (trustedPddUrl) {
          card.processed = true;
          return {
            state: 'follow',
            detailUrl: trustedPddUrl,
            packages: [],
            declaredPackages: 0,
            restored: true,
            reasonCode: 'FOLLOW_TRACKING_LINK'
          };
        }
      }
      card.processed = true;
      return {
        state: 'unsupported',
        reasonCode: 'SPA_DETAIL_NOT_OPENED',
        packages: [],
        signals: {
          notOpened: 1,
          jdSummaryClickDomChanged: (card.entryMode === 'jdSummary' && jdDomChanged) ? 1 : 0
        }
      };
    }
    var pageKind = '';
    if (pathChanged) {
      var locNow = win().location || root.location || {};
      if (!sc().isDetailUrl(platform, locNow.href || '')) {
        card.processed = true;
        return { state: 'unexpected_page', reasonCode: 'SPA_UNTRUSTED_NAVIGATION', packages: [], restored: false, signals: { emptyShell: 0 } };
      }
      pageKind = sc().classifyDetailPage ? sc().classifyDetailPage(platform, locNow.href || '') : '';
    } else {
      var latestSurface = findNewSurface(beforeSurfaces, platform);
      if (latestSurface && (!surface || !surface.isConnected || !isVisible(surface) ||
        (latestSurface !== surface && !surface.contains(latestSurface) &&
          (latestSurface.contains(surface) || textOf(latestSurface).length >= textOf(surface).length)))) {
        surface = latestSurface;
      }
    }

    var extractRoot = pathChanged ? doc().body : (surface || doc().body);
    var extracted = await extractBlocksInternal(platform, {
      root: extractRoot,
      skipPackageTabs: false,
      clickWaitMs: clickWait,
      historyMode: historyMode
    });

    var finalRaw = rootText(extractRoot);
    var loadingAtEnd = hasLoadingShellText(finalRaw) && (!extracted || !extracted.packages || !extracted.packages.length);
    var timedOut = !pathChanged && (!extracted || !extracted.packages || !extracted.packages.length) &&
      (loadingAtEnd || (sawLoadingShell && !finalRaw.trim()));

    // 恢复列表：优先 history.back()；否则只在打开的详情区域/新出现的控件中找精确安全关闭按钮。
    var spaCfg = typeof sc().getEffectiveDriverConfig === 'function'
      ? sc().getEffectiveDriverConfig(platform) : null;
    var closeAfterRead = !(spaCfg && spaCfg.spaModalConfig && spaCfg.spaModalConfig.closeAfterRead === false);
    var restored = false;
    if (pathChanged) {
      try {
        if (win().history && typeof win().history.back === 'function') win().history.back();
      } catch (e) { /* ignore */ }
      var restDeadline = Date.now() + Math.max(0, waitMs);
      while (true) {
        await sleep(Math.min(120, Math.max(10, waitMs)));
        if (listUrlKind(platform) === 'list') { restored = true; break; }
        if (Date.now() >= restDeadline) break;
      }
    } else if (closeAfterRead) {
      var closeScope = surface || doc();
      var closeControl = findSafeCloseControl(closeScope, null);
      if (!closeControl && surface) closeControl = findSafeCloseControl(doc(), beforeCloses);
      if (closeControl && clickElement(closeControl)) {
        await sleep(clickWait);
        restored = !surface || !isVisible(surface) || !surface.isConnected;
        if (!restored) {
          // 有的弹窗仅隐藏内部节点，以列表详情文本是否消失作为辅助判断。
          restored = listUrlKind(platform) === 'list' && !findNewSurface(beforeSurfaces, platform) &&
            (hashText(bodyText()) === beforeBodyHash || !identifiersInText(bodyText()).waybills.length);
        }
      }
      if (!restored) {
        try {
          if (typeof KeyboardEvent === 'function') {
            doc().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await sleep(Math.min(clickWait, 250));
            restored = !surface || !isVisible(surface) || !surface.isConnected;
          }
        } catch (e2) { /* ignore */ }
      }
    }

    card.processed = true;
    var signalExtra = { overlay: pathChanged ? 0 : 1 };
    if (pageKind === 'logistics') signalExtra.trustedLogisticsPage = 1;
    else if (pageKind === 'order') signalExtra.trustedOrderPage = 1;
    var signals = buildDetailSignals(platform, extractRoot, extracted, signalExtra);
    if (timedOut) {
      signals.dynamicTimeout = 1;
      signals.parseFailed = 0;
      signals.emptyShell = 0;
    }
    if (!extracted || !extracted.packages || !extracted.packages.length) {
      return {
        state: timedOut ? 'timeout' : (extracted && extracted.state ? extracted.state : 'unsupported'),
        reasonCode: timedOut ? 'SPA_DYNAMIC_TIMEOUT' : (extracted && extracted.reasonCode ? extracted.reasonCode : 'SPA_DETAIL_EMPTY'),
        packages: [],
        declaredPackages: extracted ? extracted.declaredPackages : 0,
        restored: restored,
        signals: signals
      };
    }
    return {
      state: extracted.state,
      reasonCode: extracted.reasonCode || '',
      packages: extracted.packages,
      declaredPackages: extracted.declaredPackages || extracted.packages.length,
      restored: restored,
      packageTabErrors: extracted.packageTabErrors || 0,
      signals: signals
    };
  }

  /* ------------------- 京东历史订单可信详情直链捕获（仅本地内存） ------------------- */
  var JD_CAPTURE_NORMAL_ID_RE = /(?:订单编号|订单号|交易编号|交易号|订单ID)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,32})/gi;
  var JD_CAPTURE_SUB_ID_RE = /(?:子订单编号|子订单号|子单号)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,32})/gi;
  var JD_CAPTURE_COMPLETED_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已签收成功|已收货|已确认收货|确认收货成功|您的订单已送达|订单已送达|已送达至\s*【)/;
  var JD_CAPTURE_LOGISTICS_RE = /(?:查看物流|物流详情|物流信息|物流跟踪|物流状态|物流|快递|运单|快递单号|京东物流|京东快递|顺丰|中通|圆通|申通|韵达|极兔|EMS|邮政|德邦|菜鸟|配送|派送|运输中|送达|签收|已发货|已揽收|已出库|完成出库|到达|发往|转运|分拣|待取件|驿站|快递柜)/i;
  var JD_CAPTURE_HARD_REJECT_RE = /(?:待付款|等待付款|待支付|未付款|等待支付|待发货|等待发货|未发货|待出库|退款成功|退款完成|退款已成功|已退款成功|已退款|虚拟商品|虚拟订单|虚拟充值|话费充值|流量充值|游戏点卡|电子卡券|电子兑换券|卡券兑换|机票|酒店预订|门票预订|旅游度假|保险服务|到店服务)/;
  var JD_CAPTURE_IN_TRANSIT_SHIPPED_RE = /(?:出库[\s\S]{0,24}等待[\s\S]{0,24}快递[\s\S]{0,12}揽收|已完成出库|完成出库|已出库|已发货|已发出|已揽收|已揽件|已交付快递|已交给快递|已交接快递|正在运输|运输中|正在派送|派送中|已到达|到达|已离开|离开|发往|转运|分拣|装车|派件中|正在为您派送|快递员|待取件|已放入|已存柜|已代收|已到站|暂存)/;
  var JD_CAPTURE_IN_TRANSIT_STATE_RE = /(?:出库[\s\S]{0,24}等待[\s\S]{0,24}快递[\s\S]{0,12}揽收|等待收货|待收货|待确认收货|待签收|等待揽收|待揽收|已出库|已完成出库|完成出库|已发货|已发出|已揽收|已揽件|正在等待快递|运输中|正在运输|派送中|正在派送|待取件)/;
  var JD_CAPTURE_TERMINAL_COMPLETED_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已签收成功|已收货|已确认收货|确认收货成功|您的订单已送达|订单已送达|已送达至\s*【)/;
  var JD_CAPTURE_ORDER_TERMINAL_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已收货|已确认收货|确认收货成功|已评价|待评价|追加评价)/;
  var JD_CAPTURE_AWAITING_RECEIPT_RE = /(?:等待收货|待收货|待确认收货|待签收|等待揽收|待揽收|待取件)/;
  var JD_CAPTURE_CANCEL_REFUND_RE = /(?:退款成功|退款完成|退款已成功|已退款成功|已退款)/;

  function isJdCaptureInTransitText(text) {
    var raw = String(text || '');
    if (!raw) return false;
    if (sc() && typeof sc().isTakeoutOrder === 'function' && sc().isTakeoutOrder('jd', raw)) return false;
    if (isJdCancelledCardText(raw) || JD_CAPTURE_CANCEL_REFUND_RE.test(raw)) return false;
    var statusText = stripHistoryStatusNoise(raw);
    if (JD_CAPTURE_HARD_REJECT_RE.test(statusText)) return false;
    // “已完成出库”属于物流出库信号，不能据此把订单当作已完成历史单。
    var terminalText = statusText.replace(/已?完成(?:仓库|商品|订单|分拣|打包|拣货|\s){0,5}出库/g, ' ');
    if (JD_CAPTURE_AWAITING_RECEIPT_RE.test(statusText)) {
      if (JD_CAPTURE_ORDER_TERMINAL_RE.test(terminalText)) return false;
      return JD_CAPTURE_IN_TRANSIT_SHIPPED_RE.test(statusText)
        || JD_CAPTURE_LOGISTICS_RE.test(raw)
        || /(?:物流|快递|运单|配送|派送|运输|出库|揽收|发货|取件|送达|签收|到达|发往|驿站|快递柜|订单详情)/.test(raw);
    }
    if (!JD_CAPTURE_IN_TRANSIT_SHIPPED_RE.test(statusText) || !JD_CAPTURE_IN_TRANSIT_STATE_RE.test(statusText)) return false;
    if (JD_CAPTURE_TERMINAL_COMPLETED_RE.test(terminalText)) return false;
    return true;
  }

  function jdCaptureValidOrderId(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(s)) return '';
    if (!/\d/.test(s) || /^0+$/.test(s)) return '';
    return s;
  }

  function collectJdCaptureIds(text) {
    var s = String(text || '');
    var seen = {};
    var ids = [];
    var kinds = { normal: false, sub: false };
    function add(raw, kind) {
      var id = jdCaptureValidOrderId(raw);
      if (!id) return;
      kinds[kind] = true;
      var key = id.toLowerCase();
      if (!seen[key]) {
        seen[key] = true;
        ids.push(id);
      }
    }
    var m;
    JD_CAPTURE_NORMAL_ID_RE.lastIndex = 0;
    while ((m = JD_CAPTURE_NORMAL_ID_RE.exec(s)) !== null) {
      var pre = m.index > 0 ? s.charAt(m.index - 1) : '';
      if (pre !== '子' && pre !== '父') add(m[1], 'normal');
      if (m.index === JD_CAPTURE_NORMAL_ID_RE.lastIndex) JD_CAPTURE_NORMAL_ID_RE.lastIndex++;
    }
    JD_CAPTURE_SUB_ID_RE.lastIndex = 0;
    while ((m = JD_CAPTURE_SUB_ID_RE.exec(s)) !== null) {
      add(m[1], 'sub');
      if (m.index === JD_CAPTURE_SUB_ID_RE.lastIndex) JD_CAPTURE_SUB_ID_RE.lastIndex++;
    }
    if (!ids.length) return { ok: false, reason: 'JD_ORDER_ID_MISSING' };
    if (ids.length > 1 || (kinds.normal && kinds.sub)) return { ok: false, reason: 'JD_ORDER_ID_AMBIGUOUS' };
    return { ok: true, orderId: ids[0], kind: kinds.sub ? 'sub' : 'normal' };
  }

  /* 安卓只在“唯一合格订单”集成中启用的一次性页面内导航动作（仅闭包内存，不导出）。 */
  var JD_NAVIGATION_TTL_MS = 30000;
  var JD_OFFICIAL_DETAIL_PREFIX = 'https://details.jd.com/normal/item.action?';
  var JD_OFFICIAL_PASSKEY_SEGMENT_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}=(?:[A-Za-z0-9._~+=\/-]|%[0-9A-Fa-f]{2}){1,512}$/;
  var JD_OFFICIAL_FORBIDDEN_EXTRA_KEY_RE = /^(?:order_?id|sub_?order_?id|parent_?order_?id|oid|url|uri|href|src|redirect|redirect_?url|return_?url|ret_?url|callback|cb|next|target|goto|jump|dest|action|op|cmd|method|confirm|cancel|delete|del|remove|refund|return|pay|payment|buy|purchase|submit|logout|login)$/i;
  var JD_OFFICIAL_FORBIDDEN_EXTRA_VAL_RE = /(?:\/\/|\.\.|:|%2f%2f|%2e%2e|%3a)/i;
  var jdNavigationEpoch = 0;
  var jdPendingCanonical = '';
  var jdPendingRawUrl = '';
  var jdPendingExpiresAt = 0;
  var jdPendingWindow = null;
  var jdPendingDocument = null;
  var jdPendingListHref = '';

  function dropJdPendingNavigation() {
    jdPendingCanonical = '';
    jdPendingRawUrl = '';
    jdPendingExpiresAt = 0;
    jdPendingWindow = null;
    jdPendingDocument = null;
    jdPendingListHref = '';
  }

  function invalidateJdPendingNavigation() {
    jdNavigationEpoch++;
    dropJdPendingNavigation();
  }

  // 严格校验官方原始双参链接：兼容 https:// 与协议相对 //、参数顺序及 orderId 大小写，
  // 不提取、不保存、不输出第二字段名或值，仅整体校验并交给闭包原样导航。
  function resolveJdOfficialDetailUrl(raw, orderId) {
    if (typeof raw !== 'string' || typeof orderId !== 'string') return '';
    if (!/^\d{10,22}$/.test(orderId)) return '';
    var rawUrl = raw.trim();
    if (!rawUrl || rawUrl.length > 2048) return '';
    if (/[\s\u0000-\u001f\u007f\\#]/.test(rawUrl)) return '';
    if (!/^(?:https:\/\/|\/\/(?!\/))/i.test(rawUrl)) return '';
    var qPos = rawUrl.indexOf('?');
    if (qPos === -1 || rawUrl.indexOf('?', qPos + 1) !== -1) return '';
    var parsed;
    try {
      parsed = /^https:\/\//i.test(rawUrl) ? new URL(rawUrl) : new URL(rawUrl, pageHref());
    } catch (e) { return ''; }
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (parsed.port && parsed.port !== '443') return '';
    if (parsed.hostname.toLowerCase() !== 'details.jd.com') return '';
    if (parsed.pathname !== '/normal/item.action') return '';
    if (parsed.hash) return '';
    var query = rawUrl.slice(qPos + 1);
    if (!query || parsed.search !== '?' + query) return '';
    var parts = query.split('&');
    if (parts.length !== 2) return '';
    var entries = [];
    try {
      parsed.searchParams.forEach(function (value, key) { entries.push([key, value]); });
    } catch (e2) { return ''; }
    if (entries.length !== 2) return '';
    var orderIdx = -1;
    for (var i = 0; i < 2; i++) {
      var seg = parts[i];
      var eq = seg.indexOf('=');
      if (eq <= 0 || seg.indexOf('=', eq + 1) !== -1) continue;
      var k = seg.slice(0, eq);
      var v = seg.slice(eq + 1);
      if (/^orderid$/i.test(k) && v === orderId &&
        /^orderid$/i.test(String(entries[i][0] || '')) && entries[i][1] === orderId) {
        if (orderIdx !== -1) return '';
        orderIdx = i;
      }
    }
    if (orderIdx === -1) return '';
    var extraIdx = 1 - orderIdx;
    var extraPart = parts[extraIdx];
    if (!JD_OFFICIAL_PASSKEY_SEGMENT_RE.test(extraPart)) return '';
    var extraEq = extraPart.indexOf('=');
    if (extraEq <= 0) return '';
    var extraKey = extraPart.slice(0, extraEq);
    var extraVal = extraPart.slice(extraEq + 1);
    if (/^orderid$/i.test(extraKey)) return '';
    if (JD_OFFICIAL_FORBIDDEN_EXTRA_KEY_RE.test(extraKey)) return '';
    var driverCfg = typeof sc().getEffectiveDriverConfig === 'function'
      ? sc().getEffectiveDriverConfig('jd') : null;
    var windowCfg = driverCfg && driverCfg.windowOpenConfig ? driverCfg.windowOpenConfig : null;
    if (windowCfg) {
      if (windowCfg.allowOneShotNavigation !== true) return '';
      var extraKeyAllowed = false;
      for (var ek = 0; ek < windowCfg.allowedExtraQueryParams.length; ek++) {
        if (windowCfg.allowedExtraQueryParams[ek] === extraKey) { extraKeyAllowed = true; break; }
      }
      if (!extraKeyAllowed) return '';
    }
    if (JD_OFFICIAL_FORBIDDEN_EXTRA_VAL_RE.test(extraVal)) return '';
    if (!/[A-Za-z0-9]/.test(extraVal)) return '';
    if (entries[extraIdx][0] !== extraKey) return '';
    if (typeof entries[extraIdx][1] !== 'string' || !entries[extraIdx][1].length) return '';
    if (String(entries[0][0] || '').toLowerCase() === String(entries[1][0] || '').toLowerCase()) return '';
    var scApi = sc();
    if (scApi && typeof scApi.resolveTrustedDetailUrl === 'function') {
      if (!scApi.resolveTrustedDetailUrl('jd', parsed.href, pageHref())) return '';
    }
    return parsed.href;
  }

  function isValidJdOfficialDetailUrl(raw, orderId) {
    return !!resolveJdOfficialDetailUrl(raw, orderId);
  }

  function jdNavigationTtlMs() {
    var cfg = typeof sc().getEffectiveDriverConfig === 'function'
      ? sc().getEffectiveDriverConfig('jd') : null;
    if (cfg && cfg.windowOpenConfig && typeof cfg.windowOpenConfig.navigationTtlMs === 'number') {
      return cfg.windowOpenConfig.navigationTtlMs;
    }
    return JD_NAVIGATION_TTL_MS;
  }

  function setJdPendingNavigation(canonical, rawUrl, listHref, navEpoch) {
    if (!canonical || typeof rawUrl !== 'string' || !listHref) return false;
    if (jdNavigationEpoch !== navEpoch) return false;
    var w = win();
    var d = doc();
    if (!w || !d) return false;
    if (listUrlKind('jd') !== 'list' || pageHref() !== listHref) return false;
    jdPendingCanonical = canonical;
    jdPendingRawUrl = rawUrl;
    jdPendingExpiresAt = Date.now() + jdNavigationTtlMs();
    jdPendingWindow = w;
    jdPendingDocument = d;
    jdPendingListHref = listHref;
    return true;
  }

  // 仅供公开 API 在页面内一次性使用；必须精确匹配 canonical、未过期、同窗口同文档同列表页。
  function navigateJdDetail(canonical) {
    if (typeof canonical !== 'string' || !jdPendingCanonical) return false;
    if (Date.now() >= jdPendingExpiresAt) {
      dropJdPendingNavigation();
      return false;
    }
    var w = win();
    var d = doc();
    if (!w || !d || w !== jdPendingWindow || d !== jdPendingDocument) {
      dropJdPendingNavigation();
      return false;
    }
    if (listUrlKind('jd') !== 'list' || pageHref() !== jdPendingListHref) {
      dropJdPendingNavigation();
      return false;
    }
    if (canonical !== jdPendingCanonical) return false;
    var targetLocation = null;
    try { targetLocation = w.location || root.location || null; } catch (eLoc) { targetLocation = null; }
    if (!targetLocation || typeof targetLocation.assign !== 'function') {
      dropJdPendingNavigation();
      return false;
    }
    var rawTarget = jdPendingRawUrl;
    dropJdPendingNavigation();
    try {
      targetLocation.assign(rawTarget);
      return true;
    } catch (eNav) {
      return false;
    }
  }

  function validateJdCapturedDetailUrl(raw, orderId) {
    if (typeof raw !== 'string' || !orderId) return '';
    var rawUrl = raw.trim();
    if (!rawUrl || /[\s\u0000-\u001f\u007f\\]/.test(rawUrl)) return '';
    if (rawUrl.indexOf('#') !== -1) return '';
    var qPos = rawUrl.indexOf('?');
    if (qPos === -1 || rawUrl.indexOf('?', qPos + 1) !== -1) return '';
    var rawQuery = rawUrl.slice(qPos + 1);
    if (!rawQuery || rawQuery.split('&').length !== 1) return '';
    var rawEq = rawQuery.indexOf('=');
    if (rawEq <= 0 || rawQuery.indexOf('=', rawEq + 1) !== -1) return '';
    if (!/^orderid$/i.test(rawQuery.slice(0, rawEq))) return '';
    if (rawQuery.slice(rawEq + 1).toLowerCase() !== String(orderId).toLowerCase()) return '';
    var parsed;
    try {
      parsed = /^https?:\/\//i.test(rawUrl) ? new URL(rawUrl) : new URL(rawUrl, pageHref());
    } catch (e) {
      try { parsed = new URL(rawUrl, pageHref()); } catch (e2) { return ''; }
    }
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (parsed.port && parsed.port !== '443') return '';
    if (parsed.hostname.toLowerCase() !== 'details.jd.com') return '';
    if (parsed.pathname !== '/normal/item.action') return '';
    if (parsed.hash) return '';
    var entries = [];
    try {
      parsed.searchParams.forEach(function (value, key) { entries.push([key, value]); });
    } catch (e2) { return ''; }
    if (entries.length !== 1) return '';
    if (String(entries[0][0] || '').toLowerCase() !== 'orderid') return '';
    if (String(entries[0][1] || '').toLowerCase() !== String(orderId).toLowerCase()) return '';
    var scApi = sc();
    if (scApi && typeof scApi.resolveTrustedDetailUrl === 'function') {
      if (!scApi.resolveTrustedDetailUrl('jd', parsed.href, pageHref())) return '';
    }
    return parsed.href;
  }

  function jdCaptureOnclickRisky(raw) {
    var s = String(raw || '');
    if (!s.trim()) return false;
    if (/(?:fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|document\.cookie|localStorage|sessionStorage|indexedDB|eval\s*\(|new\s+Function|\.submit\s*\(|formaction|download\s*=|document\.write|\.innerHTML\b|\.outerHTML\b|\.removeChild\s*\(|\.remove\s*\(|window\.close|window\.history|history\s*\.\s*(?:back|go|pushState|replaceState)|(?:\b(?:window|document|top|self|parent)\s*\.\s*)?location\b|window\.name|document\.referrer|navigator\.|alert\s*\(|prompt\s*\(|\bdocument\b|\bnavigator\b|window\s*\.\s*(?!open\b)|\.click\s*\(|dispatchEvent\s*\(|setTimeout\s*\(|setInterval\s*\()/i.test(s)) return true;
    var scApi = sc();
    if (/(?:https?|javascript|data|blob)\s*:/i.test(s) && scApi && typeof scApi.resolveTrustedDetailUrl === 'function') {
      var literalRe = /['"]((?:https?:)?\/\/[^'"]+)['"]/gi;
      var m;
      while ((m = literalRe.exec(s)) !== null) {
        var literal = String(m[1] || '');
        if (/^\s*(?:javascript|data|blob)\s*:/i.test(literal)) return true;
        if (!scApi.resolveTrustedDetailUrl('jd', literal, pageHref())) return true;
        if (m.index === literalRe.lastIndex) literalRe.lastIndex++;
      }
    }
    return false;
  }

  function jdCaptureAttributeRisk(el) {
    if (!el || el.nodeType !== 1) return false;
    var vals = [];
    if (el.className) vals.push(String(el.className));
    if (el.id) vals.push(String(el.id));
    var pairs = takeoutAttributePairs(el);
    for (var i = 0; i < pairs.length; i++) {
      var name = pairs[i][0];
      var val = pairs[i][1];
      if (!val) continue;
      if (name === 'class' || name === 'id' || name === 'style' || name === 'href' || name === 'onclick' || name === 'role' || name === 'tabindex') continue;
      vals.push(val);
    }
    var scApi = sc();
    for (var j = 0; j < vals.length; j++) {
      var v = String(vals[j] || '');
      if (scApi && typeof scApi.isDangerousControlText === 'function' && scApi.isDangerousControlText(v)) return true;
      if (/(?:cancel|delete|remove|refund|return|pay|payment|checkout|submit|confirm|purchase|logout|login|password|address|phone|sms|modify|edit|after.?sale|complaint)/i.test(v)) return true;
    }
    return false;
  }

  function isJdCaptureInteractive(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
    if (/^(?:button|link)$/i.test(role)) return true;
    if (el.getAttribute && String(el.getAttribute('onclick') || '').trim()) return true;
    try { if (typeof el.onclick === 'function') return true; } catch (e) { /* ignore */ }
    if (el.getAttribute && el.getAttribute('tabindex') !== null) return true;
    var cls = (el.className || '') + ' ' + (el.getAttribute ? (el.getAttribute('class') || '') : '');
    if (/(?:btn|button|link|action|operate|detail)/i.test(cls)) return true;
    return hasComputedPointerCursor(el);
  }

  function jdCaptureExplicitAction(el) {
    if (!el || el.nodeType !== 1) return false;
    var role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    if (el.tagName === 'BUTTON' || el.tagName === 'A' || /^(?:button|link)$/i.test(role)) return true;
    if (el.getAttribute && String(el.getAttribute('onclick') || '').trim()) return true;
    try { if (typeof el.onclick === 'function') return true; } catch (e) { /* ignore */ }
    if (el.getAttribute && el.getAttribute('tabindex') !== null) return true;
    return false;
  }

  function keepDeepestJdCaptureNodes(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var node = list[i];
      var containsOther = false;
      for (var j = 0; j < list.length; j++) {
        if (i === j) continue;
        if (node && typeof node.contains === 'function' && node.contains(list[j])) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) out.push(node);
    }
    return out;
  }

  function collectJdCaptureButtonRoots(cardEl) {
    if (!cardEl || cardEl.nodeType !== 1) return [];
    var nodes = allElements(cardEl);
    var groups = [];
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!isVisible(node)) continue;
      if (isJdTableHeaderElement(node, cardEl)) continue;
      if (!jdOrderDetailLabelOf(node)) continue;
      var root = node;
      var guard = 0;
      while (root && root.parentElement && root.parentElement !== cardEl && guard++ < 8) {
        var parent = root.parentElement;
        if (!parent || parent.nodeType !== 1 || !isVisible(parent)) break;
        if (/^(?:HTML|HEAD|BODY|MAIN|FORM|TABLE|TBODY|TR|TD|TH)$/.test(parent.tagName)) break;
        if (isDisabled(parent) || isSubmitLikeControl(parent)) break;
        if (isJdTableHeaderElement(parent, cardEl)) break;
        if (!jdOrderDetailLabelOf(parent)) break;
        root = parent;
      }
      if (!cardEl.contains || !cardEl.contains(root)) continue;
      if (isJdTableHeaderElement(root, cardEl)) continue;
      var group = null;
      for (var r = 0; r < groups.length; r++) {
        if (groups[r].root === root) { group = groups[r]; break; }
      }
      if (!group) {
        group = { root: root, nodes: [], target: root, ambiguous: false };
        groups.push(group);
      }
      if (group.nodes.indexOf(node) === -1) group.nodes.push(node);
    }
    for (var g = 0; g < groups.length; g++) {
      var gr = groups[g];
      var explicit = [];
      for (var n = 0; n < gr.nodes.length; n++) {
        if (jdCaptureExplicitAction(gr.nodes[n])) explicit.push(gr.nodes[n]);
      }
      // 同一按钮内部多层角色/onclick 节点是嵌套链而非多个入口：取最内层显式节点，
      // 点击仍会向上冒泡；并列的独立显式入口保留为歧义。
      var deepestExplicit = keepDeepestJdCaptureNodes(explicit);
      if (deepestExplicit.length > 1) {
        gr.ambiguous = true;
        gr.target = gr.root;
        continue;
      }
      if (deepestExplicit.length === 1) {
        gr.target = deepestExplicit[0];
        continue;
      }
      var styled = [];
      for (var s = 0; s < gr.nodes.length; s++) {
        if (isJdCaptureInteractive(gr.nodes[s])) styled.push(gr.nodes[s]);
      }
      gr.target = styled.length === 1 ? styled[0] : gr.root;
    }
    return groups;
  }

  function jdCaptureCardHasLogistics(cardEl, text) {
    var s = String(text || '');
    if (isJdDeliveredHistoryText(s)) return true;
    if (isJdCaptureInTransitText(s)) return true;
    if (JD_SUMMARY_PHRASE_RE.test(s)) return true;
    if (JD_CAPTURE_LOGISTICS_RE.test(s)) return true;
    var desc = allElements(cardEl);
    for (var i = 0; i < desc.length; i++) {
      if (isVisible(desc[i]) && isJdLogisticsImage(desc[i])) return true;
    }
    return false;
  }

  function inspectJdCaptureCardText(cardEl, text) {
    var raw = String(text || '');
    if (!raw.trim()) return { ok: false, reason: 'JD_CARD_EMPTY' };
    if (isJdCancelledCardText(raw)) return { ok: false, reason: 'JD_CARD_CANCELLED' };
    var statusText = stripHistoryStatusNoise(raw);
    if (JD_CAPTURE_HARD_REJECT_RE.test(statusText)) return { ok: false, reason: 'JD_CARD_NOT_COMPLETED' };
    var inTransit = isJdCaptureInTransitText(statusText);
    if (!inTransit) {
      if (JD_EXCLUDED_HISTORY_RE.test(statusText)) return { ok: false, reason: 'JD_CARD_NOT_COMPLETED' };
      var completedText = statusText.replace(/已?完成(?:仓库|商品|订单|分拣|打包|拣货|\s){0,5}出库/g, ' ');
      if (!JD_CAPTURE_COMPLETED_RE.test(completedText) && !isJdDeliveredHistoryText(raw)) {
        return { ok: false, reason: 'JD_CARD_NOT_COMPLETED' };
      }
    }
    if (!jdCaptureCardHasLogistics(cardEl, raw)) return { ok: false, reason: 'JD_CARD_NO_LOGISTICS' };
    var ids = collectJdCaptureIds(raw);
    if (!ids.ok) return { ok: false, reason: ids.reason };
    if (countUniqueOrderIds(raw) > 1) return { ok: false, reason: 'JD_ORDER_ID_AMBIGUOUS' };
    return { ok: true, orderId: ids.orderId, kind: ids.kind };
  }

  function inspectJdCaptureRoot(root, cardEl, orderId, platform, allowPageNavigation) {
    if (!root || root.nodeType !== 1 || !isVisible(root)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    if (/^(?:HTML|HEAD|BODY|MAIN|TABLE|TBODY|THEAD|TR|TD|TH|UL|OL|FORM|INPUT|SELECT|TEXTAREA|OPTION|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|IMG)$/.test(root.tagName)) {
      return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    }
    if (isDisabled(root) || isSubmitLikeControl(root) || isInsideForm(root)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    if (isJdTableHeaderElement(root, cardEl)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    if (!jdOrderDetailLabelOf(root)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    var ownLabel = controlLabel(root);
    if (ownLabel && sc().isDangerousControlText(ownLabel)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    if (sc().isDangerousControlText(textOf(root))) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    if (!isJdTargetDescendantsSafe(root, platform)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    var desc = allElements(root);
    for (var di = 0; di < desc.length; di++) {
      var child = desc[di];
      if (!isVisible(child)) continue;
      if (/^(?:BUTTON|A|INPUT|SELECT|TEXTAREA|FORM)$/.test(child.tagName)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      var childRole = child.getAttribute ? (child.getAttribute('role') || '') : '';
      if (/^(?:button|link)$/i.test(childRole)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      if (isJdLogisticsImage(child)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      var childOnclick = child.getAttribute ? String(child.getAttribute('onclick') || '') : '';
      if (childOnclick && (scriptHasDangerousAction(childOnclick) || jdCaptureOnclickRisky(childOnclick))) {
        return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      }
    }
    if (jdCaptureAttributeRisk(root)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
    var directUrl = '';
    var directOfficialUrl = '';
    var cur = root;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 16) {
      if (cur.tagName === 'FORM' || isSubmitLikeControl(cur) || isDisabled(cur)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      var onclick = cur.getAttribute ? String(cur.getAttribute('onclick') || '') : '';
      if (onclick) {
        if (scriptHasDangerousAction(onclick)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
        if (jdCaptureOnclickRisky(onclick)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
        var targets = inlineLocationTargets(cur, pageHref());
        for (var ti = 0; ti < targets.length; ti++) {
          var resolvedTarget = sc().resolveTrustedDetailUrl(platform, targets[ti], pageHref());
          if (!resolvedTarget) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
          var validInlineTarget = validateJdCapturedDetailUrl(resolvedTarget, orderId) ||
            (allowPageNavigation === true && isValidJdOfficialDetailUrl(resolvedTarget, orderId));
          if (!validInlineTarget) return { ok: false, reason: 'JD_DETAIL_HREF_REJECTED' };
        }
      }
      var role = cur.getAttribute ? (cur.getAttribute('role') || '') : '';
      var interactive = cur === root || cur.tagName === 'BUTTON' || cur.tagName === 'A' || role === 'button' || role === 'link';
      if (interactive && sc().isDangerousControlText(textOf(cur))) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      if (cur !== root && interactive && jdCaptureAttributeRisk(cur)) return { ok: false, reason: 'JD_DETAIL_CONTROL_UNSAFE' };
      if (cur.tagName === 'A' && cur.getAttribute) {
        var rawHref = String(cur.getAttribute('href') || '').trim();
        if (rawHref && !isBenignNoOpHref(rawHref)) {
          var trustedHref = sc().resolveTrustedDetailUrl(platform, rawHref, pageHref());
          var validHref = trustedHref ? validateJdCapturedDetailUrl(trustedHref, orderId) : '';
          var validOfficialHref = (!validHref && allowPageNavigation === true)
            ? resolveJdOfficialDetailUrl(rawHref, orderId)
            : '';
          if (!validHref && !validOfficialHref) return { ok: false, reason: 'JD_DETAIL_HREF_REJECTED' };
          if (validHref) {
            if (directOfficialUrl) return { ok: false, reason: 'JD_DETAIL_HREF_REJECTED' };
            if (directUrl && directUrl !== validHref) return { ok: false, reason: 'JD_DETAIL_HREF_REJECTED' };
            directUrl = validHref;
          } else {
            if (directUrl) return { ok: false, reason: 'JD_DETAIL_HREF_REJECTED' };
            if (directOfficialUrl && directOfficialUrl !== validOfficialHref) return { ok: false, reason: 'JD_DETAIL_HREF_REJECTED' };
            directOfficialUrl = validOfficialHref;
          }
        }
      }
      if (cur === cardEl) break;
      if (/^(?:BODY|HTML)$/.test(cur.tagName)) break;
      cur = cur.parentElement;
    }
    return { ok: true, url: directUrl, officialUrl: directOfficialUrl, target: root };
  }

  var JD_ASYNC_CAPTURE_WAIT_MS = 700;
  var jdAsyncCaptureChain = Promise.resolve();
  var jdCaptureSessionActive = false;

  // 同步与异步捕获共用的只读预检：令牌/可见性/文本身份/订单号/控件唯一性/安全性/直链校验。
  function prepareJdDetailCapture(options) {
    var opts = options || {};
    if (opts.platform !== 'jd') return { ok: false, reason: 'NOT_JD' };
    var st = getState();
    if (!st || !st.cards) return { ok: false, reason: 'CARD_TOKEN_MISSING' };
    if (st.platform && st.platform !== 'jd') return { ok: false, reason: 'NOT_JD' };
    var tokens = Array.isArray(opts.tokens) ? opts.tokens : [];
    if (typeof opts.token === 'string') tokens = [opts.token].concat(tokens);
    var card = null;
    for (var ti = 0; ti < tokens.length; ti++) {
      var token = tokens[ti];
      if (typeof token !== 'string' || !token) continue;
      var rec = st.cards[token];
      if (rec && rec.element && rec.element.nodeType === 1) { card = rec; break; }
    }
    if (!card) return { ok: false, reason: 'CARD_TOKEN_MISSING' };
    var cardEl = card.element;
    if (!isInCurrentBody(cardEl)) return { ok: false, reason: 'CARD_ELEMENT_STALE' };
    if (!isVisible(cardEl)) return { ok: false, reason: 'CARD_NOT_VISIBLE' };
    if (isSkippedRegion(cardEl) || isNavigationOrFilterNode(cardEl) || isActionBarLikeElement(cardEl)) {
      return { ok: false, reason: 'JD_CARD_UNSAFE' };
    }
    var rawCardText = clip(card.rawText !== undefined ? card.rawText : card.text, MAX_CARD_TEXT);
    var currentText = textOf(cardEl);
    var normalizedRecordText = rawCardText;
    try {
      if (sc() && typeof sc().cleanText === 'function') normalizedRecordText = sc().cleanText(rawCardText);
    } catch (eNorm) { normalizedRecordText = rawCardText; }
    if (!currentText || (!cardIdentityMatches(rawCardText, currentText) &&
      !cardIdentityMatches(normalizedRecordText, currentText))) {
      return { ok: false, reason: 'CARD_IDENTITY_CHANGED' };
    }
    var cardCheck = inspectJdCaptureCardText(cardEl, currentText);
    if (!cardCheck.ok) return { ok: false, reason: cardCheck.reason };

    var buttonRoots = collectJdCaptureButtonRoots(cardEl);
    if (!buttonRoots.length) return { ok: false, reason: 'JD_DETAIL_CONTROL_MISSING' };
    if (buttonRoots.length > 1 || buttonRoots[0].ambiguous) return { ok: false, reason: 'JD_DETAIL_CONTROL_AMBIGUOUS' };
    var inspected = inspectJdCaptureRoot(buttonRoots[0].target, cardEl, cardCheck.orderId, 'jd', opts.allowPageNavigation === true);
    if (!inspected.ok) return { ok: false, reason: inspected.reason };
    if (inspected.url) {
      var directTrusted = sc().resolveTrustedDetailUrl('jd', inspected.url, pageHref());
      var directValid = directTrusted ? validateJdCapturedDetailUrl(directTrusted, cardCheck.orderId) : '';
      if (!directValid) return { ok: false, reason: 'JD_DETAIL_URL_REJECTED' };
      return { ok: true, url: directValid, reason: '', orderId: cardCheck.orderId, target: null };
    }
    var officialOrderId = /^\d{10,22}$/.test(String(cardCheck.orderId || '')) ? String(cardCheck.orderId) : '';
    var originalListHref = pageHref();
    if (inspected.officialUrl) {
      if (!officialOrderId || !resolveJdOfficialDetailUrl(inspected.officialUrl, officialOrderId)) {
        return { ok: false, reason: 'JD_DETAIL_URL_REJECTED' };
      }
      return { ok: true, url: '', officialDirectUrl: inspected.officialUrl, reason: '', orderId: cardCheck.orderId, officialOrderId: officialOrderId, originalListHref: originalListHref, target: null };
    }
    return { ok: true, url: '', reason: '', orderId: cardCheck.orderId, officialOrderId: officialOrderId, originalListHref: originalListHref, target: inspected.target };
  }

  function beginJdOpenSession() {
    var w = win();
    if (!w) return { ok: false, reason: 'JD_WINDOW_OPEN_UNAVAILABLE' };
    var originalOpen;
    try { originalOpen = w.open; } catch (e0) { return { ok: false, reason: 'JD_WINDOW_OPEN_UNAVAILABLE' }; }
    var hadOwnOpen = false;
    try { hadOwnOpen = Object.prototype.hasOwnProperty.call(w, 'open'); } catch (e1) { hadOwnOpen = false; }
    var ownDesc = null;
    try {
      if (hadOwnOpen && typeof Object.getOwnPropertyDescriptor === 'function') {
        ownDesc = Object.getOwnPropertyDescriptor(w, 'open');
      }
    } catch (eDesc) { ownDesc = null; }
    var calls = [];
    var onCall = null;
    var capture = function (url) {
      calls.push(url == null ? '' : String(url));
      if (typeof onCall === 'function') {
        try { onCall(calls.length); } catch (eNotify) { /* ignore */ }
      }
      return null;
    };
    var overridden = false;
    try {
      w.open = capture;
      overridden = (w.open === capture);
    } catch (e2) { overridden = false; }
    if (!overridden) {
      try {
        if (hadOwnOpen && ownDesc && typeof Object.defineProperty === 'function') {
          Object.defineProperty(w, 'open', ownDesc);
        } else if (!hadOwnOpen) {
          try { delete w.open; } catch (eDel0) {}
          if (w.open !== originalOpen) w.open = originalOpen;
        } else if (w.open !== originalOpen) {
          w.open = originalOpen;
        }
      } catch (e3) { /* ignore */ }
      return { ok: false, reason: 'JD_WINDOW_OPEN_UNAVAILABLE' };
    }
    jdCaptureSessionActive = true;
    var restored = false;
    var session = {
      ok: true,
      w: w,
      originalOpen: originalOpen,
      hadOwnOpen: hadOwnOpen,
      ownDesc: ownDesc,
      calls: calls,
      setOnCall: function (fn) { onCall = typeof fn === 'function' ? fn : null; },
      restore: function () {
        if (restored) return;
        restored = true;
        jdCaptureSessionActive = false;
        try {
          if (hadOwnOpen) {
            var restoredOwn = false;
            if (ownDesc && typeof Object.defineProperty === 'function') {
              try {
                Object.defineProperty(w, 'open', ownDesc);
                restoredOwn = (w.open === originalOpen);
              } catch (eD) { restoredOwn = false; }
            }
            if (!restoredOwn && w.open !== originalOpen) w.open = originalOpen;
            if (w.open !== originalOpen) w.open = originalOpen;
          } else {
            try { delete w.open; } catch (eDel) {}
            if (Object.prototype.hasOwnProperty.call(w, 'open') && w.open !== originalOpen) {
              w.open = originalOpen;
            }
          }
        } catch (e4) {
          try { if (w.open !== originalOpen) w.open = originalOpen; } catch (e5) { /* ignore */ }
        }
      }
    };
    return session;
  }

  function finishJdOpenCapture(calls, orderId) {
    if (!calls.length) return { url: '', reason: 'JD_WINDOW_OPEN_NOT_CALLED' };
    if (calls.length !== 1) return { url: '', reason: 'JD_WINDOW_OPEN_AMBIGUOUS' };
    var validated = validateJdCapturedDetailUrl(calls[0], orderId);
    if (!validated) return { url: '', reason: 'JD_DETAIL_URL_REJECTED' };
    return { url: validated, reason: '' };
  }

  // 原同步 API 保持同步返回与相同校验；只在本次点击后的同步调用栈内捕获。
  function captureJdDetailTarget(options) {
    var pre = prepareJdDetailCapture(options);
    if (!pre.ok) return { url: '', reason: pre.reason };
    if (pre.url) return { url: pre.url, reason: '' };
    if (jdCaptureSessionActive) return { url: '', reason: 'JD_WINDOW_OPEN_UNAVAILABLE' };
    var session = beginJdOpenSession();
    if (!session.ok) return { url: '', reason: session.reason };
    var clicked = false;
    try {
      clicked = clickElement(pre.target);
    } finally {
      session.restore();
    }
    if (!clicked) return { url: '', reason: 'JD_DETAIL_CLICK_FAILED' };
    return finishJdOpenCapture(session.calls, pre.orderId);
  }

  function waitForJdOpenCall(session, shouldCancel, waitMs, waitFullWindow) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = null;
      var deadline = Date.now() + waitMs;
      function cleanup() {
        if (timer !== null) {
          try { clearTimeout(timer); } catch (eClear) { /* ignore */ }
          timer = null;
        }
        session.setOnCall(null);
      }
      function finish() {
        if (done) return;
        done = true;
        cleanup();
        resolve();
      }
      session.setOnCall(function () {
        if (!waitFullWindow || session.calls.length > 1) finish();
      });
      if ((!waitFullWindow && session.calls.length) || waitMs <= 0) { finish(); return; }
      function schedule() {
        var remaining = deadline - Date.now();
        if (remaining <= 0) { finish(); return; }
        var step = remaining;
        if (shouldCancel) step = Math.min(remaining, 25);
        timer = setTimeout(function () {
          timer = null;
          if (done) return;
          if (shouldCancel && shouldCancel()) { finish(); return; }
          if ((!waitFullWindow && session.calls.length) || session.calls.length > 1) { finish(); return; }
          if (Date.now() >= deadline) { finish(); return; }
          schedule();
        }, step);
      }
      schedule();
    });
  }

  // 仅在仍停留于原京东列表页、且卡片订单号已严格唯一校验为纯数字时，
  // 才允许在“本次点击未触发任何 window.open”时回退到该官方订单号详情链接。
  // 任何非空 window.open 调用（即使地址错误、为空或多次）都必须走原始校验，绝不回退。
  function officialJdSingleOrderFallback(pre) {
    if (!pre || typeof pre !== 'object') return '';
    if (!pre.officialOrderId || !pre.originalListHref) return '';
    if (listUrlKind('jd') !== 'list' || pageHref() !== pre.originalListHref) return '';
    var officialUrl = 'https://details.jd.com/normal/item.action?orderid=' + pre.officialOrderId;
    return validateJdCapturedDetailUrl(officialUrl, pre.officialOrderId);
  }

  function finishJdNavigationCapture(calls, pre, navEpoch, allowOfficialOrderRoute) {
    if (!calls.length) {
      if (allowOfficialOrderRoute === true) {
        var fallbackUrl = officialJdSingleOrderFallback(pre);
        if (fallbackUrl) return { url: fallbackUrl, reason: '' };
      }
      return { url: '', reason: 'JD_WINDOW_OPEN_NOT_CALLED' };
    }
    if (calls.length !== 1) return { url: '', reason: 'JD_WINDOW_OPEN_AMBIGUOUS' };
    var raw = calls[0];
    var resolvedOfficial = pre.officialOrderId ? resolveJdOfficialDetailUrl(raw, pre.officialOrderId) : '';
    if (resolvedOfficial) {
      if (!pre.originalListHref || listUrlKind('jd') !== 'list' || pageHref() !== pre.originalListHref) {
        return { url: '', reason: 'JD_DETAIL_URL_REJECTED' };
      }
      var canonical = validateJdCapturedDetailUrl(
        'https://details.jd.com/normal/item.action?orderid=' + pre.officialOrderId,
        pre.officialOrderId
      );
      if (!canonical) return { url: '', reason: 'JD_DETAIL_URL_REJECTED' };
      if (!setJdPendingNavigation(canonical, resolvedOfficial, pre.originalListHref, navEpoch)) {
        return { url: '', reason: 'JD_CAPTURE_FAILED' };
      }
      return { url: canonical, reason: '' };
    }
    return finishJdOpenCapture(calls, pre.orderId);
  }

  async function captureJdDetailTargetAsyncInner(options) {
    var opts = options || {};
    var allowPageNavigation = opts.allowPageNavigation === true;
    var navEpoch = 0;
    if (allowPageNavigation) {
      invalidateJdPendingNavigation();
      navEpoch = jdNavigationEpoch;
    }
    var pre = prepareJdDetailCapture(opts);
    if (!pre.ok) return { url: '', reason: pre.reason };
    if (pre.url) return { url: pre.url, reason: '' };
    if (allowPageNavigation && pre.officialDirectUrl && pre.officialOrderId) {
      if (!pre.originalListHref || listUrlKind('jd') !== 'list' || pageHref() !== pre.originalListHref) {
        return { url: '', reason: 'JD_DETAIL_URL_REJECTED' };
      }
      var directCanonical = validateJdCapturedDetailUrl(
        'https://details.jd.com/normal/item.action?orderid=' + pre.officialOrderId,
        pre.officialOrderId
      );
      if (!directCanonical) return { url: '', reason: 'JD_DETAIL_URL_REJECTED' };
      if (!setJdPendingNavigation(directCanonical, pre.officialDirectUrl, pre.originalListHref, navEpoch)) {
        return { url: '', reason: 'JD_CAPTURE_FAILED' };
      }
      return { url: directCanonical, reason: '' };
    }
    var shouldCancel = typeof opts.shouldCancel === 'function' ? opts.shouldCancel : null;
    if (shouldCancel && shouldCancel()) return { url: '', reason: 'JD_CAPTURE_CANCELLED' };
    var waitMs = JD_ASYNC_CAPTURE_WAIT_MS;
    var requestedWait = opts.waitMs !== undefined ? opts.waitMs : opts.timeoutMs;
    if (requestedWait !== undefined) {
      var nWait = Number(requestedWait);
      if (!isFinite(nWait)) nWait = 0;
      nWait = Math.floor(nWait);
      if (nWait < 0) nWait = 0;
      if (nWait > JD_ASYNC_CAPTURE_WAIT_MS) nWait = JD_ASYNC_CAPTURE_WAIT_MS;
      waitMs = nWait;
    }
    if (jdCaptureSessionActive) return { url: '', reason: 'JD_WINDOW_OPEN_UNAVAILABLE' };
    var session = beginJdOpenSession();
    if (!session.ok) return { url: '', reason: session.reason };
    try {
      var clicked = clickElement(pre.target);
      if (!clicked) return { url: '', reason: 'JD_DETAIL_CLICK_FAILED' };
      // 原同步阶段已触发：原异步默认行为立即完成，不进入等待。
      if (!allowPageNavigation && session.calls.length) return finishJdOpenCapture(session.calls, pre.orderId);
      if (shouldCancel && shouldCancel()) return { url: '', reason: 'JD_CAPTURE_CANCELLED' };
      // 不重试点击；仅等待点击后真实触发的 window.open，最多 700ms，并在 finally 原样恢复。
      // allowPageNavigation 模式观察完整等待窗，确保只有恰好一次调用返回。
      await waitForJdOpenCall(session, shouldCancel, waitMs, allowPageNavigation);
      if (shouldCancel && shouldCancel()) return { url: '', reason: 'JD_CAPTURE_CANCELLED' };
      if (allowPageNavigation) {
        return finishJdNavigationCapture(session.calls, pre, navEpoch, opts.allowOfficialOrderRoute === true);
      }
      if (session.calls.length === 0 && opts.allowOfficialOrderRoute === true) {
        var officialValid = officialJdSingleOrderFallback(pre);
        if (officialValid) return { url: officialValid, reason: '' };
      }
      return finishJdOpenCapture(session.calls, pre.orderId);
    } finally {
      session.restore();
    }
  }

  // 再次调用并发起异步捕获时严格串行，避免互相覆盖 window.open 或重复点击。
  function captureJdDetailTargetAsync(options) {
    var runInner = function () { return captureJdDetailTargetAsyncInner(options); };
    var next = jdAsyncCaptureChain.then(runInner, runInner);
    jdAsyncCaptureChain = next.then(function () {}, function () {});
    return next;
  }

  async function run(op, options) {
    switch (op) {
      case 'prepareList': return prepareList(options);
      case 'scanPage': return scanPage(options);
      case 'nextPage': return nextPage(options);
      case 'extractDetail': return extractDetail(options);
      case 'processSpaDetail': return processSpaDetail(options);
      case 'goBack':
        try {
          if (win().history && typeof win().history.back === 'function') {
            win().history.back();
            return { state: 'ok' };
          }
        } catch (e) { /* ignore */ }
        return { state: 'unsupported' };
      case 'reset': invalidateJdPendingNavigation(); root[STATE_KEY] = { prepared: false }; return { state: 'ok' };
      case 'ping': return { state: 'ok' };
      default: return { state: 'error', reasonCode: 'UNKNOWN_OP' };
    }
  }

  return {
    run: run,
    prepareList: prepareList,
    scanPage: scanPage,
    nextPage: nextPage,
    extractDetail: extractDetail,
    processSpaDetail: processSpaDetail,
    captureJdDetailTarget: captureJdDetailTarget,
    captureJdDetailTargetAsync: captureJdDetailTargetAsync,
    navigateJdDetail: navigateJdDetail,
    reset: function () { invalidateJdPendingNavigation(); root[STATE_KEY] = { prepared: false }; },
    _internals: {
      identifiersInText: identifiersInText,
      detectDeclaredPackages: detectDeclaredPackages,
      findPendingFilterControl: findPendingFilterControl,
      findNextPageControl: findNextPageControl,
      findSafeTrackingLink: findSafeTrackingLink,
      isVisible: isVisible,
      captureJdDetailTarget: captureJdDetailTarget,
      captureJdDetailTargetAsync: captureJdDetailTargetAsync,
      navigateJdDetail: navigateJdDetail,
      prepareJdDetailCapture: prepareJdDetailCapture,
      validateJdCapturedDetailUrl: validateJdCapturedDetailUrl,
      collectJdCaptureIds: collectJdCaptureIds
    }
  };
});
