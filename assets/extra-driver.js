(function(cfg,phase,index){
  'use strict';

  /*
   * 齐取外部模块页面驱动（纯函数表达式，同步返回普通对象）。
   * 由宿主注入到模块独立 WebView 的当前 HTTPS 页面执行。
   * 只读可见 DOM，仅在 step/more 阶段点击内核白名单内的只读物流步骤；
   * 不提交表单、不发起请求、不读写存储、不读取认证信息。
   */

  var ALLOWED_STEPS = ['更多', '查看物流', '物流详情', '订单详情', '物流跟踪'];
  var MAX_NODES = 8000;
  var MAX_LINES = 400;
  var MAX_REGION_CHARS = 16000;
  var MAX_LINE_CHARS = 400;
  var MAX_CONTROL_TEXT = 180;

  var CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060\ufeff]/;
  var DANGEROUS_RE = /(?:确认收货|确认签收|确认验货|确认付款|立即付款|去支付|付款|支付|取消订单|取消申请|取消|删除订单|删除|申请退款|退款|退货|售后|修改订单|修改地址|联系客服|再次购买|加入购物车|提交订单|评价|晒单|查看发票|催发货|延期收货|拒收)/;
  var DANGEROUS_INLINE_RE = /(?:确认收货|确认签收|确认付款|立即付款|去支付|付款|支付|取消订单|删除订单|申请退款|退款|退货|售后|修改订单|修改地址|联系客服|再次购买|加入购物车|提交订单|评价|晒单|拒收|checkout|purchase|refund|cancel|delete|remove|submit|confirm|pay\b|payment|password|passwd|login|logout)/i;
  var UNSAFE_INLINE_RE = /(?:location\s*(?:\.|\[|=)|\.\s*open\s*\(|https?\s*:|javascript\s*:|\.\s*submit\s*\(|document\s*\.)/i;

  var SENSITIVE_CN_RE = /(?:验证码|校验码|动态码|短信码|密码|口令|支付密码|登录密码|手机号|手机号码|联系电话|联系方式|联系人|收货人|收件人|签收人|收货地址|收件地址|详细地址|身份证|银行卡|卡号|账号|用户名|邮箱|电子邮件|订单号|订单编号|交易号|交易编号|支付|付款|退款|确认收货|取消订单|删除订单|售后|客服电话)/;
  var SENSITIVE_EN_RE = /(?:^|[^a-z])(?:phone|mobile|tel|telephone|email|password|passwd|pwd|captcha|verify|verification|otp|secret|token|account|username|recipient|contact)(?:$|[^a-z])/i;
  var SENSITIVE_EN_PREFIX_RE = /(?:verification|verify|sms|otp|security|auth|login|password|passwd|pwd|captcha|contact|phone|mobile|order|transaction|payment|zip|postal|shipping|billing|recipient)\s*$/i;
  var SENSITIVE_PREFIX_RE = /(?:验证|校验|动态|短信|支付|登录|密码|安全|图形|二次|邮箱|收货|收件|寄件|发件|个人|家庭|公司|详细|联系|账单|退货|退款|订单|交易|手机|电话|客服)\s*$/;
  var BOUNDARY_RE = /(?:联系电话|联系方式|手机号码?|联系人|收货人|收件人|收货地址|收件地址|验证码|校验码|密码|订单编号|订单号|交易号|客服电话|服务电话|电话\s*[:：])\s*[:：]?/;
  var LOGIN_FIXED_RE = /(?:请先登录|请登录|登录后查看|登录后继续|登录已过期|登录已失效|登录状态已失效|请重新登录|账号登录|密码登录|短信登录|扫码登录|手机验证码登录|欢迎登录|亲，请登录|立即登录)/;
  var EMPTY_FIXED_RE = /(?:暂无订单|没有订单|暂无相关订单|没有找到相关订单|没有找到订单|无相关订单|还没有.{0,8}订单|最近没有下过订单)/;
  var LOADING_RE = /(?:加载中|正在加载|载入中|正在载入|请稍候|请稍等|loading)/i;
  var PLACEHOLDER_RE = /^(?:暂无|无|未提供|未填写|未知|未识别|未获取|未查询到|未找到|没有|暂无信息|加载中|正在加载|加载失败|识别中|待更新|待补充|请登录|请先登录|登录后查看|查看|点击查看|复制|已复制|--?|—+|…+|\.+|n\/?a|null|none|undefined|loading|-+)$/i;
  var PLACEHOLDER_PREFIX_RE = /^(?:暂无|没有|未识别|未获取|未提供|未填写|未知|加载中|正在加载|待更新|已隐藏|已加密|已过期|不可见|不可用)/;
  var DATE_TOKEN_RE = /^(?:(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/;
  var DATE_ANY_RE = /(?:19|20)\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?(?:\s*\d{1,2}:\d{2}(?::\d{2})?)?/;
  var TIME_TOKEN_RE = /^\d{1,2}[:：]\d{2}(?::\d{2})?$/;
  var TIME_ANY_RE = /(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?/;
  var PHONE_ANY_RE = /(?:\+?86[-\s]?)?1[3-9]\d{9}/g;
  var URL_ANY_RE = /https?:\/\/\S+/gi;
  var ARROW_CHARS = '>＞›»→〉⟩❯❮‹«←<＜▶▷▸►▻◀◁◂◄⇨⇒➜➤➔➣➥➦⟶⟹↗↘➡';
  var DECOR_GLYPH_RE = /^[\uE000-\uF8FF\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]+$/;

  var FORBIDDEN_TAGS = {
    HTML: 1, HEAD: 1, BODY: 1, SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1,
    IFRAME: 1, FRAME: 1, FRAMESET: 1, OBJECT: 1, EMBED: 1, FORM: 1, INPUT: 1,
    TEXTAREA: 1, SELECT: 1, OPTION: 1, LINK: 1, META: 1, BASE: 1, SVG: 1, MATH: 1
  };
  var SKIP_TEXT_TAGS = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, INPUT: 1, TEXTAREA: 1,
    SELECT: 1, OPTION: 1, BUTTON: 1, SVG: 1, MATH: 1, IFRAME: 1, CANVAS: 1,
    AUDIO: 1, VIDEO: 1, OBJECT: 1, EMBED: 1
  };
  var BLOCK_TAGS = {
    DIV: 1, P: 1, LI: 1, UL: 1, OL: 1, TR: 1, TD: 1, TH: 1, TABLE: 1,
    TBODY: 1, THEAD: 1, TFOOT: 1, SECTION: 1, ARTICLE: 1, HEADER: 1,
    FOOTER: 1, MAIN: 1, ASIDE: 1, NAV: 1, H1: 1, H2: 1, H3: 1, H4: 1,
    H5: 1, H6: 1, DT: 1, DD: 1, PRE: 1, BLOCKQUOTE: 1, FIGURE: 1,
    FIGCAPTION: 1, FORM: 1, FIELDSET: 1, BR: 1, HR: 1
  };
  var CHROME_TAGS = { NAV: 1, HEADER: 1, FOOTER: 1 };

  var visCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function waitResult() { return { kind: 'wait' }; }
  function loginResult() { return { kind: 'login' }; }
  function endResult() { return { kind: 'end' }; }

  function getDoc() {
    try {
      if (typeof document !== 'undefined' && document) return document;
      if (typeof window !== 'undefined' && window && window.document) return window.document;
    } catch (e1) { /* ignore */ }
    return null;
  }

  function getWin() {
    try {
      if (typeof window !== 'undefined' && window) return window;
    } catch (e2) { /* ignore */ }
    return null;
  }

  function getLocation() {
    try {
      if (typeof location !== 'undefined' && location) return location;
      var w = getWin();
      if (w && w.location) return w.location;
      var d = getDoc();
      if (d && d.location) return d.location;
    } catch (e3) { /* ignore */ }
    return null;
  }

  function getComputed(el) {
    try {
      var w = getWin();
      if (w && typeof w.getComputedStyle === 'function') return w.getComputedStyle(el) || null;
    } catch (e4) { /* ignore */ }
    return null;
  }

  function tagOf(el) {
    return el && typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  }

  function attrOf(el, name) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    try {
      var v = el.getAttribute(name);
      return v === null || v === undefined ? '' : String(v);
    } catch (e5) { return ''; }
  }

  function hasAttrOf(el, name) {
    if (!el) return false;
    try {
      if (typeof el.hasAttribute === 'function') return !!el.hasAttribute(name);
      return typeof el.getAttribute === 'function' && el.getAttribute(name) !== null;
    } catch (e6) { return false; }
  }

  function isInteger(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
  }

  function cleanInline(s) {
    return String(s == null ? '' : s)
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[\t ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function compactText(s) {
    return cleanInline(s).replace(/\s+/g, '').toLowerCase();
  }

  function normalizeDecorText(s) {
    var t = cleanInline(s);
    var i;
    var last = '';
    for (i = 0; i < t.length; i++) {
      if (ARROW_CHARS.indexOf(t.charAt(i)) === -1) break;
    }
    if (i > 0) t = t.slice(i).trim();
    last = '';
    for (i = t.length - 1; i >= 0; i--) {
      if (ARROW_CHARS.indexOf(t.charAt(i)) === -1) break;
    }
    if (i < t.length - 1) t = t.slice(0, i + 1).trim();
    while (t) {
      var c = t.charAt(0);
      if (c >= '\uE000' && c <= '\uF8FF') { t = t.slice(1).trim(); continue; }
      if (/[\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]/.test(c)) { t = t.slice(1).trim(); continue; }
      break;
    }
    while (t) {
      var d = t.charAt(t.length - 1);
      if (d >= '\uE000' && d <= '\uF8FF') { t = t.slice(0, -1).trim(); continue; }
      if (/[\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]/.test(d)) { t = t.slice(0, -1).trim(); continue; }
      break;
    }
    return t;
  }

  function isDecorativeOnly(s) {
    var t = compactText(s);
    if (!t) return true;
    var allArrows = true;
    for (var i = 0; i < t.length; i++) {
      if (ARROW_CHARS.indexOf(t.charAt(i)) === -1) { allArrows = false; break; }
    }
    if (allArrows) return true;
    return DECOR_GLYPH_RE.test(t);
  }

  function parseSelector(sel, allowEmpty) {
    if (typeof sel !== 'string') return null;
    if (sel === '') return allowEmpty ? [] : null;
    if (sel.length < 1 || sel.length > 128) return null;
    if (sel !== sel.trim()) return null;
    if (sel.indexOf('\t') !== -1 || sel.indexOf('\n') !== -1 || sel.indexOf('\r') !== -1) return null;
    if (/[^A-Za-z0-9_.# -]/.test(sel)) return null;
    var rawParts = sel.split(/ +/);
    var out = [];
    for (var p = 0; p < rawParts.length; p++) {
      var part = rawParts[p];
      if (!part) return null;
      var i = 0;
      var compound = { tag: '', classes: [], ids: [] };
      var m = /^[A-Za-z][A-Za-z0-9-]{0,31}/.exec(part);
      if (m) {
        compound.tag = m[0].toUpperCase();
        if (FORBIDDEN_TAGS[compound.tag]) return null;
        i += m[0].length;
      }
      while (i < part.length) {
        var ch = part.charAt(i);
        if (ch !== '.' && ch !== '#') return null;
        var nameMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,31})/.exec(part.slice(i + 1));
        if (!nameMatch) return null;
        if (ch === '.') compound.classes.push(nameMatch[1]);
        else compound.ids.push(nameMatch[1]);
        i += 1 + nameMatch[1].length;
      }
      if (!compound.tag && !compound.classes.length && !compound.ids.length) return null;
      out.push(compound);
    }
    return out;
  }

  function selectorMatchesCompound(el, compound) {
    if (!el || el.nodeType !== 1) return false;
    var tag = tagOf(el);
    if (compound.tag && tag !== compound.tag) return false;
    var className = '';
    try { className = String(el.className || attrOf(el, 'class') || ''); } catch (e7) { className = ''; }
    var classes = className.split(/\s+/);
    for (var i = 0; i < compound.classes.length; i++) {
      if (classes.indexOf(compound.classes[i]) === -1) return false;
    }
    var id = '';
    try { id = String(el.id || attrOf(el, 'id') || ''); } catch (e8) { id = ''; }
    for (var j = 0; j < compound.ids.length; j++) {
      if (id !== compound.ids[j]) return false;
    }
    return true;
  }

  function matchesParsedSelector(el, parsed) {
    if (!el || el.nodeType !== 1 || !parsed || !parsed.length) return false;
    if (!selectorMatchesCompound(el, parsed[parsed.length - 1])) return false;
    var idx = parsed.length - 2;
    var cur = el.parentElement;
    while (idx >= 0 && cur && cur.nodeType === 1) {
      if (selectorMatchesCompound(cur, parsed[idx])) idx--;
      cur = cur.parentElement;
    }
    return idx < 0;
  }

  function querySelectorAllSafe(root, parsed) {
    var out = [];
    if (!root || !parsed) return out;
    try {
      if (typeof root.querySelectorAll === 'function') {
        var rendered = null;
        try {
          var parts = [];
          for (var p = 0; p < parsed.length; p++) {
            var cp = parsed[p];
            var s = cp.tag ? cp.tag.toLowerCase() : '';
            for (var c = 0; c < cp.classes.length; c++) s += '.' + cp.classes[c];
            for (var d = 0; d < cp.ids.length; d++) s += '#' + cp.ids[d];
            parts.push(s);
          }
          rendered = parts.join(' ');
        } catch (eRender) { rendered = null; }
        if (!rendered) return out;
        var list = root.querySelectorAll(rendered);
        if (list) {
          var n = Math.min(list.length, MAX_NODES);
          for (var i = 0; i < n; i++) {
            var item = typeof list[i] !== 'undefined' ? list[i] : (typeof list.item === 'function' ? list.item(i) : null);
            if (item) out.push(item);
          }
          return out;
        }
      }
    } catch (e9) { /* fall back to scanning */ }
    var all = [];
    try {
      if (root.nodeType === 1 || root.nodeType === 9) {
        all = root.getElementsByTagName('*') || [];
      }
    } catch (e10) { all = []; }
    var lim = Math.min(all.length, MAX_NODES);
    for (var j = 0; j < lim; j++) {
      if (matchesParsedSelector(all[j], parsed)) out.push(all[j]);
    }
    return out;
  }

  function resolveUrl(raw, base) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    var UrlCtor = null;
    try { if (typeof URL === 'function') UrlCtor = URL; } catch (e11) { UrlCtor = null; }
    if (UrlCtor) {
      try {
        var u = new UrlCtor(s, base || undefined);
        return {
          href: String(u.href || ''),
          protocol: String(u.protocol || '').toLowerCase(),
          host: String(u.host || '').toLowerCase(),
          hostname: String(u.hostname || '').toLowerCase().replace(/\.$/, ''),
          pathname: String(u.pathname || '/'),
          username: String(u.username || ''),
          password: String(u.password || '')
        };
      } catch (e12) { return null; }
    }
    var baseStr = String(base || '');
    var m = /^(https?):\/\/([^\/?#\s]+)([^?#\s]*)(?:\?[^#\s]*)?(?:#\S*)?$/i.exec(s);
    if (!m) {
      var bm = /^(https?):\/\/([^\/?#\s]+)([^?#\s]*)/i.exec(baseStr);
      if (!bm) return null;
      var origin = bm[1].toLowerCase() + '://' + bm[2];
      if (s.charAt(0) === '/') {
        if (s.slice(0, 2) === '//') {
          m = /^(https?):(\/\/[^?#\s]+)([^?#\s]*)/i.exec(bm[1] + ':' + s);
        } else {
          m = [null, bm[1], bm[2], s.split(/[?#]/)[0]];
        }
      } else if (s.indexOf('?') === 0 || s.indexOf('#') === 0) {
        m = [null, bm[1], bm[2], bm[3] || '/'];
      } else {
        var dir = (bm[3] || '/').replace(/[^\/]*$/, '');
        m = [null, bm[1], bm[2], dir + s.split(/[?#]/)[0]];
      }
      if (!m) return null;
    }
    var hostPort = String(m[2] || '').toLowerCase();
    var hostname = hostPort.replace(/^[^@]*@/, '').replace(/:\d+$/, '');
    return {
      href: m[1].toLowerCase() + '://' + hostPort + (m[3] || '/') + (s.indexOf('?') >= 0 ? s.slice(s.indexOf('?')) : ''),
      protocol: m[1].toLowerCase() + ':',
      host: hostPort,
      hostname: hostname.replace(/\.$/, ''),
      pathname: m[3] || '/',
      username: hostPort.indexOf('@') >= 0 ? hostPort.split('@')[0] : '',
      password: ''
    };
  }

  function baseHref() {
    try {
      var loc = getLocation();
      if (loc && typeof loc.href === 'string' && loc.href) return loc.href;
    } catch (e13) { /* ignore */ }
    return typeof cfg.listUrl === 'string' ? cfg.listUrl : '';
  }

  function isBenignNoOpHref(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || s.charAt(0) === '#') return true;
    return /^javascript:\s*(?:(?:void\s*(?:\(\s*0\s*\)|0))|(?:return\s+false)|;)?\s*;?$/i.test(s);
  }

  function resolveHttpsLink(raw, base) {
    if (typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!s || s.charAt(0) === '#' || /^(?:javascript|data|blob|vbscript|file|about|mailto|tel):/i.test(s)) return '';
    if (CONTROL_CHARS_RE.test(s)) return '';
    if (/\\/.test(s)) return '';
    var u = resolveUrl(s, base || baseHref());
    if (!u) return '';
    if (u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    if (!u.href || u.href.length > 4096) return '';
    return u.href;
  }

  function isHiddenNodeSelf(el, useComputed) {
    if (!el || el.nodeType !== 1) return true;
    try {
      if (el.hidden === true) return true;
    } catch (e14) { /* ignore */ }
    if (hasAttrOf(el, 'hidden')) return true;
    if (attrOf(el, 'aria-hidden').toLowerCase() === 'true') return true;
    if (attrOf(el, 'type').toLowerCase() === 'hidden') return true;
    var st = el.style || {};
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return true;
    if (st.opacity !== undefined && st.opacity !== '' && parseFloat(st.opacity) === 0) return true;
    if (useComputed) {
      var cs = getComputed(el);
      if (cs) {
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
        if (cs.opacity !== '' && cs.opacity !== undefined && cs.opacity !== null && parseFloat(cs.opacity) === 0) return true;
      }
    }
    return false;
  }

  function isPointerBlocked(el, stopAt) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 12) {
      var st = cur.style || {};
      if (st.pointerEvents === 'none' || st['pointer-events'] === 'none') return true;
      var cs = getComputed(cur);
      if (cs && (cs.pointerEvents === 'none' || cs['pointer-events'] === 'none')) return true;
      if (cur === stopAt) break;
      if (tagOf(cur) === 'BODY' || tagOf(cur) === 'HTML') break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (visCache && visCache.has(el)) return !!visCache.get(el);
    var result = true;
    try {
      if (el.isConnected === false) result = false;
      var cur = el;
      var guard = 0;
      while (result && cur && cur.nodeType === 1 && guard++ < 80) {
        if (isHiddenNodeSelf(cur, guard <= 10)) { result = false; break; }
        cur = cur.parentElement;
      }
    } catch (e15) { result = false; }
    if (visCache) { try { visCache.set(el, result); } catch (e16) { /* ignore */ } }
    return result;
  }

  function isDisabled(el) {
    if (!el || el.nodeType !== 1) return true;
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 12) {
      try { if (cur.disabled === true) return true; } catch (e17) { /* ignore */ }
      if (hasAttrOf(cur, 'disabled')) return true;
      if (attrOf(cur, 'aria-disabled').toLowerCase() === 'true') return true;
      var cls = '';
      try { cls = String(cur.className || attrOf(cur, 'class') || ''); } catch (e18) { cls = ''; }
      if (/disabled/i.test(cls)) return true;
      if (tagOf(cur) === 'BODY' || tagOf(cur) === 'HTML') break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isSubmitLike(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = tagOf(el);
    if (!tag || tag === 'FORM' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'OPTION') return true;
    if (attrOf(el, 'formaction') || attrOf(el, 'form')) return true;
    var type = attrOf(el, 'type').toLowerCase();
    if (tag === 'BUTTON') {
      if (type === 'submit' || type === 'reset' || type === 'image') return true;
      if (type !== 'button' && type !== '') return false;
      if (!type) {
        try {
          if (el.closest && el.closest('form')) return true;
        } catch (e19) { /* ignore */ }
      }
    }
    return false;
  }

  function isInsideForm(el, stopAt) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 24) {
      if (tagOf(cur) === 'FORM') return true;
      if (cur === stopAt) break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isInsideChrome(el) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 24) {
      var tag = tagOf(cur);
      if (CHROME_TAGS[tag]) return true;
      if (tag === 'BODY' || tag === 'HTML') break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isInFormControlAncestor(el, stopAt) {
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 24) {
      var tag = tagOf(cur);
      if (tag === 'FORM') return true;
      if (cur !== el && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION')) return true;
      if (cur !== el && isSubmitLike(cur)) return true;
      if (cur === stopAt) break;
      if (tag === 'BODY' || tag === 'HTML') break;
      cur = cur.parentElement;
    }
    return false;
  }

  function controlRawText(el, skipActions) {
    if (!el || el.nodeType !== 1) return '';
    var out = '';
    var state = { nodes: 0, chars: 0 };
    function walk(node, depth, isRoot) {
      if (!node || state.nodes > 1200 || state.chars > 6000 || depth > 60) return;
      if (node.nodeType === 3) {
        var t = String(node.data == null ? node.nodeValue || '' : node.data);
        if (t) {
          out += t;
          state.chars += t.length;
        }
        return;
      }
      if (node.nodeType !== 1) return;
      state.nodes++;
      var tag = tagOf(node);
      if (!isRoot) {
        if (isHiddenNodeSelf(node, false)) return;
        if (SKIP_TEXT_TAGS[tag] && skipActions) return;
        if (SKIP_TEXT_TAGS[tag] && tag !== 'BUTTON' && tag !== 'A') return;
        if (skipActions) {
          var role = attrOf(node, 'role').toLowerCase();
          if (role === 'button' || role === 'link') return;
        }
      }
      if (tag === 'BR') { out += ' '; return; }
      var kids = node.childNodes || [];
      for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1, false);
    }
    walk(el, 0, true);
    return cleanInline(out).slice(0, MAX_CONTROL_TEXT);
  }

  function controlLabelTexts(el) {
    var arr = [];
    var txt = controlRawText(el, false);
    if (txt) arr.push(txt);
    var aria = cleanInline(attrOf(el, 'aria-label'));
    var title = cleanInline(attrOf(el, 'title'));
    if (aria) arr.push(aria);
    if (title) arr.push(title);
    return arr;
  }

  function canonicalStep(raw) {
    if (typeof raw !== 'string') return '';
    var norm = compactText(normalizeDecorText(raw));
    if (!norm) return '';
    for (var i = 0; i < ALLOWED_STEPS.length; i++) {
      if (norm === compactText(ALLOWED_STEPS[i])) return ALLOWED_STEPS[i];
    }
    return '';
  }

  function matchesControlWord(el, word) {
    var target = compactText(word);
    if (!target) return false;
    var attrs = [attrOf(el, 'aria-label'), attrOf(el, 'title')];
    for (var a0 = 0; a0 < attrs.length; a0++) {
      if (attrs[a0] && DANGEROUS_RE.test(attrs[a0])) return false;
    }
    var txt = controlRawText(el, false);
    if (txt) {
      if (DANGEROUS_RE.test(txt)) return false;
      var norm = compactText(normalizeDecorText(txt));
      if (norm === target) return true;
      if (norm && !isDecorativeOnly(txt)) return false;
    }
    for (var i = 0; i < attrs.length; i++) {
      var a = cleanInline(attrs[i]);
      if (!a) continue;
      if (DANGEROUS_RE.test(a)) continue;
      if (compactText(normalizeDecorText(a)) === target) return true;
    }
    return false;
  }

  function inlineScriptUnsafe(raw) {
    var s = String(raw || '');
    if (!s.trim()) return false;
    if (DANGEROUS_INLINE_RE.test(s)) return true;
    if (UNSAFE_INLINE_RE.test(s)) return true;
    return false;
  }

  function allowedHostSet() {
    var set = {};
    try {
      var h = cfg && cfg.hosts;
      if (Array.isArray(h)) {
        for (var i = 0; i < h.length && i < 20; i++) {
          if (typeof h[i] === 'string' && h[i]) set[h[i].toLowerCase().replace(/\.$/, '')] = true;
        }
      }
    } catch (e20) { /* ignore */ }
    return set;
  }

  function currentHostname() {
    try {
      var loc = getLocation();
      if (loc && typeof loc.hostname === 'string' && loc.hostname) return loc.hostname.toLowerCase().replace(/\.$/, '');
      if (loc && typeof loc.href === 'string' && loc.href) {
        var u0 = resolveUrl(loc.href, '');
        if (u0 && u0.hostname) return u0.hostname;
      }
    } catch (e21) { /* ignore */ }
    var base = typeof cfg.listUrl === 'string' ? cfg.listUrl : '';
    if (base) {
      var u = resolveUrl(base, '');
      if (u && u.hostname) return u.hostname;
    }
    return '';
  }

  function isSafeAnchorHref(anchor) {
    var raw = attrOf(anchor, 'href').trim();
    if (!raw || raw.charAt(0) === '#') return true;
    if (isBenignNoOpHref(raw)) return true;
    if (/^(?:javascript|data|blob|vbscript|file|about|mailto|tel):/i.test(raw)) return false;
    if (CONTROL_CHARS_RE.test(raw) || /\\/.test(raw)) return false;
    var u = resolveUrl(raw, baseHref());
    if (!u || u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    var h = u.hostname || '';
    if (!h) return false;
    var curHost = currentHostname();
    if (curHost && h === curHost) return true;
    var hosts = allowedHostSet();
    return !!hosts[h];
  }

  function isSafeClickable(el, scopeRoot, word, docScope) {
    if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el)) return false;
    var tag = tagOf(el);
    if (!tag || FORBIDDEN_TAGS[tag] || (tag === 'BUTTON' && isSubmitLike(el))) return false;
    if (isSubmitLike(el)) return false;
    if (isInsideForm(el, null)) return false;
    if (isPointerBlocked(el, scopeRoot)) return false;
    if (docScope && isInsideChrome(el)) return false;
    if (!matchesControlWord(el, word)) return false;
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 24) {
      if (cur !== el) {
        if (tagOf(cur) === 'FORM') return false;
        if (isSubmitLike(cur)) return false;
        if (isDisabled(cur)) return false;
      }
      if (tagOf(cur) === 'A') {
        if (!isSafeAnchorHref(cur)) return false;
      }
      var role = attrOf(cur, 'role').toLowerCase();
      var interactive = tagOf(cur) === 'BUTTON' || tagOf(cur) === 'A' || role === 'button' || role === 'link';
      if (interactive) {
        var itxt = controlRawText(cur, false);
        if (itxt && DANGEROUS_RE.test(itxt)) return false;
        if (cur !== el && itxt) {
          var inorm = compactText(normalizeDecorText(itxt));
          if (inorm && inorm !== compactText(word)) return false;
          if (inorm && DANGEROUS_RE.test(attrOf(cur, 'aria-label') + ' ' + attrOf(cur, 'title'))) return false;
        }
      }
      var onclick = attrOf(cur, 'onclick');
      if (onclick && inlineScriptUnsafe(onclick)) return false;
      if (cur === scopeRoot) break;
      if (tagOf(cur) === 'BODY' || tagOf(cur) === 'HTML') break;
      cur = cur.parentElement;
    }
    return true;
  }

  function performClick(el) {
    if (!el) return false;
    try {
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
    } catch (e22a) {
      return false;
    }
    try {
      if (typeof el.dispatchEvent === 'function') {
        var evt = null;
        var EvtCtor = null;
        try {
          if (typeof MouseEvent === 'function') EvtCtor = MouseEvent;
          else if (typeof Event === 'function') EvtCtor = Event;
        } catch (e22b) { EvtCtor = null; }
        if (EvtCtor) {
          try { evt = new EvtCtor('click', { bubbles: true, cancelable: true }); } catch (e22c) { evt = null; }
        }
        if (!evt) {
          var d = getDoc();
          if (d && typeof d.createEvent === 'function') {
            evt = d.createEvent('MouseEvents');
            if (evt && typeof evt.initMouseEvent === 'function') {
              evt.initMouseEvent('click', true, true, getWin() || null, 1, 0, 0, 0, 0, false, false, false, false, 0, null);
            }
          }
        }
        if (evt) {
          el.dispatchEvent(evt);
          return true;
        }
      }
    } catch (e22d) { /* ignore */ }
    return false;
  }

  function findStepControlInScope(scopeRoot, word, docScope) {
    if (!scopeRoot || !word) return null;
    var candidates = [];
    if (scopeRoot.nodeType === 1) candidates.push(scopeRoot);
    var list = [];
    try {
      if (typeof scopeRoot.getElementsByTagName === 'function') list = scopeRoot.getElementsByTagName('*') || [];
    } catch (e23) { list = []; }
    var lim = Math.min(list.length, MAX_NODES);
    for (var i = 0; i < lim; i++) {
      if (list[i]) candidates.push(list[i]);
    }
    for (var j = 0; j < candidates.length; j++) {
      var el = candidates[j];
      if (!el || el.nodeType !== 1) continue;
      if (!isVisible(el)) continue;
      if (docScope && isInsideChrome(el)) continue;
      if (!matchesControlWord(el, word)) continue;
      if (!isSafeClickable(el, scopeRoot, word, docScope)) continue;
      return el;
    }
    return null;
  }

  function rawStepsArray() {
    return Array.isArray(cfg.driver.steps) ? cfg.driver.steps : [];
  }

  function findFirstStepInCard(card, onlyRawIndex) {
    var steps = rawStepsArray();
    if (onlyRawIndex !== null && onlyRawIndex !== undefined) {
      if (!isInteger(onlyRawIndex) || onlyRawIndex < 0 || onlyRawIndex >= steps.length) return null;
      var wOnly = canonicalStep(steps[onlyRawIndex]);
      if (!wOnly) return null;
      return findStepControlInScope(card, wOnly, false);
    }
    for (var i = 0; i < steps.length && i < 16; i++) {
      var w = canonicalStep(steps[i]);
      if (!w) continue;
      var found = findStepControlInScope(card, w, false);
      if (found) return found;
    }
    return null;
  }

  function findFirstStepOnPage(rawIndex) {
    var steps = rawStepsArray();
    if (!isInteger(rawIndex) || rawIndex < 1 || rawIndex >= steps.length) return null;
    var w = canonicalStep(steps[rawIndex]);
    if (!w) return null;
    var doc = getDoc();
    if (!doc) return null;
    var detailParsed = parseSelector(cfg.driver.detail, false);
    if (detailParsed) {
      var roots = querySelectorAllSafe(doc, detailParsed);
      for (var i = 0; i < roots.length && i < 20; i++) {
        if (!isVisible(roots[i])) continue;
        var inDetail = findStepControlInScope(roots[i], w, false);
        if (inDetail) return inDetail;
      }
    }
    var body = doc.body || doc.documentElement;
    if (!body) return null;
    return findStepControlInScope(body, w, true);
  }

  function visibleLinesFromRoots(roots, skipActions, maxLines, maxChars) {
    var lines = [];
    var state = { nodes: 0, chars: 0, stopped: false };
    var cur = '';
    var limitLines = maxLines || MAX_LINES;
    var limitChars = maxChars || MAX_REGION_CHARS;
    function flush() {
      var line = cleanInline(cur);
      cur = '';
      if (!line) return;
      if (line.length > MAX_LINE_CHARS) line = line.slice(0, MAX_LINE_CHARS);
      if (state.chars + line.length > limitChars || lines.length >= limitLines) {
        state.stopped = true;
        return;
      }
      state.chars += line.length;
      lines.push(line);
    }
    function walk(node, depth, isRoot, skipHere) {
      if (state.stopped || !node || state.nodes > MAX_NODES || depth > 90) { state.stopped = true; return; }
      if (node.nodeType === 3) {
        var raw = String(node.data == null ? node.nodeValue || '' : node.data);
        if (!raw) return;
        var normalized = raw.replace(/\r\n?/g, ' ').replace(/\n/g, ' ').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\ufeff]/g, '');
        if (normalized) {
          cur += normalized;
          if (cur.length > limitChars + MAX_LINE_CHARS) { state.stopped = true; return; }
        }
        return;
      }
      if (node.nodeType !== 1) return;
      state.nodes++;
      var tag = tagOf(node);
      if (!isRoot) {
        if (isHiddenNodeSelf(node, true)) return;
      }
      if (skipHere) {
        if (SKIP_TEXT_TAGS[tag]) return;
        var role = attrOf(node, 'role').toLowerCase();
        if (role === 'button' || role === 'link') return;
      } else {
        if (SKIP_TEXT_TAGS[tag] && tag !== 'BUTTON') return;
        if (SKIP_TEXT_TAGS[tag] && tag === 'INPUT') return;
      }
      if (tag === 'BR') { flush(); return; }
      var isBlock = !!BLOCK_TAGS[tag];
      if (isBlock && !isRoot) flush();
      var kids = node.childNodes || [];
      for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1, false, skipHere);
      if (isBlock && !isRoot) flush();
    }
    for (var r = 0; r < roots.length && !state.stopped; r++) {
      walk(roots[r], 0, true, skipActions);
      flush();
    }
    return lines;
  }

  function visibleText(root, skipActions, maxChars) {
    var lines = visibleLinesFromRoots([root], !!skipActions, MAX_LINES, maxChars || MAX_REGION_CHARS);
    return lines.join('\n');
  }

  function safeTextArray(arr, minLen, maxLen, maxItems) {
    var out = [];
    if (!Array.isArray(arr)) return out;
    var lim = Math.min(arr.length, maxItems || 24);
    var seen = {};
    for (var i = 0; i < lim; i++) {
      if (typeof arr[i] !== 'string') continue;
      if (CONTROL_CHARS_RE.test(arr[i])) continue;
      var s = cleanInline(arr[i]);
      if (!s || s.length < (minLen || 1) || s.length > (maxLen || 64)) continue;
      if (seen[s]) continue;
      seen[s] = true;
      out.push(s);
    }
    return out;
  }

  function hasSensitiveText(s) {
    if (!s) return false;
    var raw = cleanInline(s);
    if (!raw) return false;
    if (SENSITIVE_CN_RE.test(raw)) return true;
    if (SENSITIVE_EN_RE.test(raw)) return true;
    return false;
  }

  function isPlaceholder(s) {
    var t = cleanInline(s);
    if (!t) return true;
    if (PLACEHOLDER_RE.test(t)) return true;
    if (PLACEHOLDER_PREFIX_RE.test(t)) return true;
    return false;
  }

  function isPhoneToken(s) {
    var raw = cleanInline(s);
    var compact = raw.replace(/[-\s()]/g, '');
    if (/^(?:\+?86)?1[3-9]\d{9}$/.test(compact)) return true;
    if (/^(?:400|800)\d{7}$/.test(compact)) return true;
    if (/^0\d{2,3}-?\d{7,8}$/.test(raw)) return true;
    if (/^0\d{9,11}$/.test(compact)) return true;
    return false;
  }

  function isDateToken(s) {
    var t = cleanInline(s);
    if (!t) return false;
    if (DATE_TOKEN_RE.test(t)) return true;
    if (/^(?:19|20)\d{2}$/.test(t)) return true;
    return false;
  }

  function isTimeToken(s) {
    return TIME_TOKEN_RE.test(cleanInline(s));
  }

  function stripDecorBrackets(s) {
    var t = cleanInline(s);
    t = t.replace(/^[\s:：=,，;；|｜\-—–"'“”‘’】\]）)」』【\[（(「『]+/, '');
    t = t.replace(/[\s:：=,，;；|｜\-—–"'“”‘’【\[（(「『】\]）)」』]+$/, '');
    return t.trim();
  }

  function sanitizeFieldLabels(field, raw) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    var lim = Math.min(raw.length, 12);
    var seen = {};
    for (var i = 0; i < lim; i++) {
      if (typeof raw[i] !== 'string') continue;
      if (CONTROL_CHARS_RE.test(raw[i])) continue;
      var s = cleanInline(raw[i]);
      if (!s || s.length < 2 || s.length > 24) continue;
      if (!/^[\u4e00-\u9fa5A-Za-z0-9][\u4e00-\u9fa5A-Za-z0-9 _-]*$/.test(s)) continue;
      if (DANGEROUS_RE.test(s)) continue;
      if (hasSensitiveText(s)) continue;
      var lower = s.toLowerCase();
      if (field === 'code') {
        var okCode = /(?:取件|取货|提货|领取|自提|开柜|取餐|pickup|collection|locker)/i.test(s) || lower === 'code';
        if (!okCode) continue;
      } else if (field === 'place') {
        var okPlace = /(?:代收|取件|取货|提货|自提|驿站|快递柜|丰巢|包裹|快递点|网点|领取|派送点|投递点|pickup|collection|locker|station|parcel|delivery point)/i.test(s);
        if (!okPlace) continue;
      } else if (field === 'carrier') {
        var okCarrier = /(?:快递|物流|承运|配送|邮寄|邮政|速递|carrier|courier|express|shipping|logistics)/i.test(s);
        if (!okCarrier) continue;
      } else if (field === 'number') {
        var okNumber = /(?:运单|快递单|物流单|包裹单|货运单|waybill|tracking|shipment)/i.test(s);
        if (!okNumber) continue;
      } else {
        continue;
      }
      var key = lower;
      if (seen[key]) continue;
      seen[key] = true;
      out.push(s);
    }
    return out;
  }

  function sanitizeStatuses(raw) {
    var out = [];
    if (!Array.isArray(raw)) return out;
    var lim = Math.min(raw.length, 16);
    var seen = {};
    for (var i = 0; i < lim; i++) {
      if (typeof raw[i] !== 'string') continue;
      if (CONTROL_CHARS_RE.test(raw[i])) continue;
      var s = cleanInline(raw[i]);
      if (!s || s.length > 16) continue;
      if (!/^[\u4e00-\u9fa5A-Za-z0-9·\s-]+$/.test(s)) continue;
      if (DANGEROUS_RE.test(s)) continue;
      if (hasSensitiveText(s)) continue;
      if (seen[s]) continue;
      seen[s] = true;
      out.push(s);
    }
    return out;
  }

  function configValid(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
    if (c.schema !== 2) return false;
    if (typeof c.id !== 'string' || !c.id) return false;
    if (typeof c.name !== 'string' || !c.name) return false;
    if (!Array.isArray(c.hosts) || typeof c.desktop !== 'boolean') return false;
    if (typeof c.loginUrl !== 'string' || typeof c.listUrl !== 'string') return false;
    if (!c.driver || typeof c.driver !== 'object' || Array.isArray(c.driver)) return false;
    if (!c.extract || typeof c.extract !== 'object' || Array.isArray(c.extract)) return false;
    var d = c.driver;
    if (!parseSelector(d.card, false)) return false;
    if (!parseSelector(d.link, false)) return false;
    if (!parseSelector(d.next, true)) return false;
    if (!parseSelector(d.detail, false)) return false;
    if (!isInteger(d.maxTargets) || d.maxTargets < 1 || d.maxTargets > 20) return false;
    if (!Array.isArray(d.exclude) || !Array.isArray(d.include) || !Array.isArray(d.steps)) return false;
    if (!Array.isArray(d.empty) || !Array.isArray(d.login)) return false;
    if (!Array.isArray(c.extract.code) || !Array.isArray(c.extract.place) ||
      !Array.isArray(c.extract.carrier) || !Array.isArray(c.extract.number) ||
      !Array.isArray(c.extract.status)) return false;
    return true;
  }

  function sameLoginUrl() {
    try {
      var loc = getLocation();
      if (!loc || typeof loc.href !== 'string' || !loc.href) return false;
      if (typeof cfg.loginUrl !== 'string' || !cfg.loginUrl) return false;
      var a = resolveUrl(loc.href, '');
      var b = resolveUrl(cfg.loginUrl, loc.href);
      if (!a || !b) return false;
      if (a.protocol !== 'https:' || b.protocol !== 'https:') return false;
      if (!a.hostname || a.hostname !== b.hostname) return false;
      if ((a.pathname || '/') !== (b.pathname || '/')) return false;
      return true;
    } catch (e24) { return false; }
  }

  function isLoginPage() {
    if (sameLoginUrl()) return true;
    var doc = getDoc();
    if (!doc) return false;
    var body = doc.body || doc.documentElement;
    if (!body) return false;
    var text = visibleText(body, false, 30000);
    if (!text) return false;
    var markers = safeTextArray(cfg.driver.login, 2, 32, 16);
    for (var i = 0; i < markers.length; i++) {
      if (text.indexOf(markers[i]) !== -1) return true;
    }
    if (LOGIN_FIXED_RE.test(text)) return true;
    return false;
  }

  function selectVisibleRoots(selectorParsed) {
    var doc = getDoc();
    if (!doc) return [];
    var all = querySelectorAllSafe(doc, selectorParsed);
    var visible = [];
    for (var i = 0; i < all.length && i < 40; i++) {
      if (isVisible(all[i])) visible.push(all[i]);
    }
    var roots = [];
    for (var j = 0; j < visible.length; j++) {
      var contained = false;
      for (var k = 0; k < roots.length; k++) {
        try {
          if (roots[k].contains && roots[k].contains(visible[j])) { contained = true; break; }
        } catch (e25) { /* ignore */ }
      }
      if (!contained) roots.push(visible[j]);
    }
    return roots;
  }

  function collectEligibleCards() {
    var doc = getDoc();
    var parsed = parseSelector(cfg.driver.card, false);
    if (!doc || !parsed) return { visibleCount: 0, eligible: [], allText: '' };
    var all = querySelectorAllSafe(doc, parsed);
    var eligible = [];
    var visibleCount = 0;
    var include = safeTextArray(cfg.driver.include, 1, 32, 16).map(function (x) { return x.toLowerCase(); });
    var exclude = safeTextArray(cfg.driver.exclude, 1, 32, 16).map(function (x) { return x.toLowerCase(); });
    for (var i = 0; i < all.length && i < 2000; i++) {
      var el = all[i];
      if (!isVisible(el)) continue;
      visibleCount++;
      var txt = visibleText(el, false, 5000);
      if (!txt) continue;
      var lower = txt.toLowerCase();
      var excluded = false;
      for (var e = 0; e < exclude.length; e++) {
        if (lower.indexOf(exclude[e]) !== -1) { excluded = true; break; }
      }
      if (excluded) continue;
      if (include.length) {
        var included = false;
        for (var n = 0; n < include.length; n++) {
          if (lower.indexOf(include[n]) !== -1) { included = true; break; }
        }
        if (!included) continue;
      }
      eligible.push(el);
    }
    return { visibleCount: visibleCount, eligible: eligible };
  }

  function findDetailLinkInCard(card) {
    var parsed = parseSelector(cfg.driver.link, false);
    if (!card || !parsed) return '';
    var links = [];
    if (matchesParsedSelector(card, parsed)) links.push(card);
    var found = querySelectorAllSafe(card, parsed);
    for (var f = 0; f < found.length; f++) links.push(found[f]);
    for (var i = 0; i < links.length && i < 64; i++) {
      var el = links[i];
      if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el)) continue;
      if (tagOf(el) !== 'A') continue;
      var rawHref = attrOf(el, 'href');
      if (!rawHref) continue;
      var url = resolveHttpsLink(rawHref, baseHref());
      if (url) return url;
    }
    return '';
  }

  function findNextLink() {
    var nextSel = cfg.driver.next;
    if (curPartEmpty(nextSel)) return '';
    var parsed = parseSelector(nextSel, true);
    if (!parsed || !parsed.length) return '';
    var doc = getDoc();
    if (!doc) return '';
    var list = querySelectorAllSafe(doc, parsed);
    for (var i = 0; i < list.length && i < 40; i++) {
      var el = list[i];
      if (!el || el.nodeType !== 1 || !isVisible(el) || isDisabled(el)) continue;
      if (isInsideChrome(el)) continue;
      if (tagOf(el) !== 'A') continue;
      var rawHref = attrOf(el, 'href');
      if (!rawHref || isBenignNoOpHref(rawHref)) continue;
      var url = resolveHttpsLink(rawHref, baseHref());
      if (url) return url;
    }
    return '';
  }

  function curPartEmpty(s) {
    return typeof s !== 'string' || !s;
  }

  function hasVisibleEmptyState() {
    var doc = getDoc();
    if (!doc) return false;
    var body = doc.body || doc.documentElement;
    if (!body) return false;
    var text = visibleText(body, false, 20000);
    if (!text) return false;
    var markers = safeTextArray(cfg.driver.empty, 1, 32, 16);
    for (var i = 0; i < markers.length; i++) {
      if (text.indexOf(markers[i]) !== -1) return true;
    }
    if (EMPTY_FIXED_RE.test(text)) return true;
    return false;
  }

  function handleList(idx) {
    var scan = collectEligibleCards();
    if (idx < scan.eligible.length) {
      var card = scan.eligible[idx];
      var link = findDetailLinkInCard(card);
      if (link) return { kind: 'link', url: link };
      if (findFirstStepInCard(card, null)) return { kind: 'step' };
      return waitResult();
    }
    var empty = hasVisibleEmptyState();
    if (scan.visibleCount === 0 && empty) return endResult();
    if (cfg.driver.next) {
      var next = findNextLink();
      if (next) return { kind: 'next', url: next };
    }
    if (scan.visibleCount > 0) return endResult();
    if (empty) return endResult();
    if (idx > 0) return endResult();
    return waitResult();
  }

  function handleStep(idx) {
    var scan = collectEligibleCards();
    if (idx >= scan.eligible.length) return waitResult();
    var card = scan.eligible[idx];
    var target = findFirstStepInCard(card, null);
    if (!target) return waitResult();
    if (!performClick(target)) return waitResult();
    return { kind: 'clicked' };
  }

  function handleMore(idx) {
    var target = findFirstStepOnPage(idx);
    if (!target) return waitResult();
    if (!performClick(target)) return waitResult();
    return { kind: 'clicked' };
  }

  function extractFieldValue(lines, labels, field, allLabels) {
    if (!labels || !labels.length) return '';
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li];
      if (!line) continue;
      var occurrences = [];
      for (var k = 0; k < labels.length; k++) {
        var label = labels[k];
        var startPos = 0;
        var hits = 0;
        while (startPos < line.length && hits < 12) {
          var at = line.indexOf(label, startPos);
          if (at === -1) break;
          hits++;
          if (isValidLabelOccurrence(line, at, label, field)) {
            occurrences.push({ start: at, end: at + label.length, order: k });
          }
          startPos = at + Math.max(1, label.length);
        }
      }
      occurrences.sort(function (a, b) {
        if (a.start !== b.start) return a.start - b.start;
        return a.order - b.order;
      });
      for (var oi = 0; oi < occurrences.length; oi++) {
        var occ = occurrences[oi];
        var rawVal = extractValueAfter(line, occ.end, allLabels);
        var val = sanitizeByField(rawVal, field);
        if (val) return val;
        if (!rawVal || (!/[A-Za-z0-9]/.test(rawVal) && rawVal.length <= 16 &&
          !isPlaceholder(rawVal) && !hasSensitiveText(rawVal) && !DANGEROUS_RE.test(rawVal))) {
          var nextRaw = nextLineValue(lines, li, allLabels);
          if (nextRaw) {
            val = sanitizeByField(nextRaw, field);
            if (val) return val;
          }
        }
      }
    }
    return '';
  }

  function isValidLabelOccurrence(line, start, label, field) {
    if (start > 0) {
      var prev = line.charAt(start - 1);
      if (/[A-Za-z0-9]/.test(label.charAt(0)) && /[A-Za-z0-9]/.test(prev)) return false;
      var prefix = line.slice(Math.max(0, start - 10), start);
      if (SENSITIVE_PREFIX_RE.test(prefix)) return false;
      var enPrefix = line.slice(Math.max(0, start - 24), start);
      if (SENSITIVE_EN_PREFIX_RE.test(enPrefix)) return false;
    }
    var end = start + label.length;
    if (end < line.length) {
      var next = line.charAt(end);
      if (/[A-Za-z0-9]/.test(label.charAt(label.length - 1)) && /[A-Za-z0-9]/.test(next)) return false;
    }
    if (field === 'place') {
      var pp = line.slice(Math.max(0, start - 8), start);
      if (/(?:收货|收件|寄件|发件|个人|家庭|公司|详细|联系|账单|退货|退款)\s*$/.test(pp)) return false;
    }
    if (field === 'number' || field === 'code') {
      var pn = line.slice(Math.max(0, start - 8), start);
      if (/(?:验证|校验|动态|短信|支付|登录|密码|安全|图形|二次|邮箱)\s*$/.test(pn)) return false;
      if (/(?:订单|交易|手机|电话|客服)\s*$/.test(pn)) return false;
    }
    return true;
  }

  function findCutIndex(s, allLabels) {
    var best = s.length;
    for (var i = 0; i < allLabels.length; i++) {
      var l = allLabels[i];
      if (!l) continue;
      var at = s.indexOf(l);
      if (at >= 0 && at < best) best = at;
    }
    var m = BOUNDARY_RE.exec(s);
    if (m && m.index < best) best = m.index;
    var delim = /[|｜;；]/.exec(s);
    if (delim && delim.index < best) best = delim.index;
    return best;
  }

  function extractValueAfter(line, afterPos, allLabels) {
    var s = line.slice(afterPos);
    s = s.replace(/^\s+/, '');
    if (s.charAt(0) === ':' || s.charAt(0) === '：' || s.charAt(0) === '=') {
      s = s.slice(1).replace(/^\s+/, '');
    } else {
      var m = /^(?:为|是)\s*[:：=]?\s*/.exec(s);
      if (m) s = s.slice(m[0].length);
    }
    if (!s) return '';
    var cut = findCutIndex(s, allLabels);
    if (cut < s.length) s = s.slice(0, cut);
    return cleanInline(s);
  }

  function nextLineValue(lines, li, allLabels) {
    var ni = li + 1;
    while (ni < lines.length && /^[\s:：=,，;；|｜\-—–]+$/.test(lines[ni])) ni++;
    if (ni >= lines.length) return '';
    var next = lines[ni];
    if (!next) return '';
    for (var i = 0; i < allLabels.length; i++) {
      if (allLabels[i] && next.indexOf(allLabels[i]) === 0) return '';
    }
    var bm = BOUNDARY_RE.exec(next);
    if (bm && bm.index === 0) return '';
    if (SENSITIVE_PREFIX_RE.test(next.slice(0, 8))) return '';
    if (DANGEROUS_RE.test(next)) return '';
    if (isPlaceholder(next)) return '';
    return extractValueAfter(next, 0, allLabels);
  }

  function sanitizeCode(raw) {
    var s = cleanInline(raw);
    if (!s || isPlaceholder(s) || hasSensitiveText(s) || DANGEROUS_RE.test(s)) return '';
    s = stripDecorBrackets(s);
    if (!s || isPlaceholder(s)) return '';
    if (isDateToken(s) || isTimeToken(s) || isPhoneToken(s)) return '';
    if (/https?:\/\//i.test(s)) return '';
    var dm = DATE_ANY_RE.exec(s);
    if (dm) {
      if (dm.index === 0) return '';
      s = s.slice(0, dm.index);
    }
    var tm = TIME_ANY_RE.exec(s);
    if (tm) {
      if (tm.index === 0) return '';
      s = s.slice(0, tm.index);
    }
    PHONE_ANY_RE.lastIndex = 0;
    var pm = PHONE_ANY_RE.exec(s);
    if (pm && pm.index === 0) return '';
    s = s.replace(PHONE_ANY_RE, ' ');
    s = s.replace(/(^|[^\d])0\d{2,3}-?\d{7,8}([^\d]|$)/g, '$1 $2');
    s = cleanInline(s).replace(/\s+/g, '');
    if (!s) return '';
    var m = /^[A-Za-z0-9][A-Za-z0-9-]{0,23}/.exec(s);
    if (!m) return '';
    var token = m[0].replace(/-+$/, '');
    if (token.length < 3 || token.length > 20) return '';
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(token)) return '';
    if (token.indexOf('--') !== -1) return '';
    var digits = token.replace(/[^0-9]/g, '');
    if (!digits || /^0+$/.test(digits)) return '';
    if (isDateToken(token) || isTimeToken(token) || isPhoneToken(token)) return '';
    if (/^(?:19|20)\d{2}$/.test(token)) return '';
    var dm2 = DATE_ANY_RE.exec(token);
    if (dm2 && dm2.index === 0) return '';
    return token;
  }

  function sanitizeNumber(raw) {
    var s = cleanInline(raw);
    if (!s || isPlaceholder(s) || hasSensitiveText(s) || DANGEROUS_RE.test(s)) return '';
    s = stripDecorBrackets(s);
    if (!s || isPlaceholder(s)) return '';
    if (isDateToken(s) || isTimeToken(s) || isPhoneToken(s)) return '';
    if (/https?:\/\//i.test(s)) return '';
    var dm = DATE_ANY_RE.exec(s);
    if (dm) {
      if (dm.index === 0) return '';
      s = s.slice(0, dm.index);
    }
    var tm = TIME_ANY_RE.exec(s);
    if (tm) {
      if (tm.index === 0) return '';
      s = s.slice(0, tm.index);
    }
    PHONE_ANY_RE.lastIndex = 0;
    var pm = PHONE_ANY_RE.exec(s);
    if (pm && pm.index === 0) return '';
    s = s.replace(PHONE_ANY_RE, ' ');
    s = s.replace(/(^|[^\d])0\d{2,3}-?\d{7,8}([^\d]|$)/g, '$1 $2');
    s = cleanInline(s);
    if (!s || isPhoneToken(s)) return '';
    var m = /^[A-Za-z0-9*＊•·][A-Za-z0-9*＊•· -]{0,39}/.exec(s);
    if (!m) return '';
    var rawTok = m[0].replace(/\s+/g, '');
    if (!rawTok) return '';
    var hasMask = /[*＊•·]/.test(rawTok);
    var normalized = rawTok.replace(/[*＊•·]/g, '').replace(/-/g, '').toUpperCase();
    if (!normalized || !/^[A-Z0-9]+$/.test(normalized)) return '';
    if (isDateToken(rawTok) || isDateToken(normalized) || isTimeToken(normalized)) return '';
    if (isPhoneToken(normalized) || isPhoneToken(rawTok)) return '';
    if (/^0+$/.test(normalized)) return '';
    var digits = normalized.replace(/[^0-9]/g, '');
    if (!digits || digits.length < 3) return '';
    var dm2 = DATE_ANY_RE.exec(normalized);
    if (dm2 && dm2.index === 0) return '';
    if (hasMask) {
      if (normalized.length < 4) return '';
    } else {
      if (normalized.length < 6 || normalized.length > 24) return '';
      if (digits.length < 4) return '';
    }
    return normalized.slice(-4);
  }

  function truncateAtSensitive(s) {
    var best = s.length;
    var re = /(?:联系电话|联系方式|手机号码?|联系人|收货人|收件人|收货地址|收件地址|验证码|校验码|密码|订单编号|订单号|交易号|客服电话|服务电话|电话\s*[:：])/;
    var m = re.exec(s);
    if (m && m.index < best) best = m.index;
    if (/^电话\s*[:：]/.test(s)) return '';
    return s.slice(0, best);
  }

  function sanitizePlace(raw) {
    var s = cleanInline(raw);
    if (!s || isPlaceholder(s) || DANGEROUS_RE.test(s)) return '';
    s = stripDecorBrackets(s);
    if (!s || isPlaceholder(s)) return '';
    var dm = DATE_ANY_RE.exec(s);
    if (dm) {
      if (dm.index === 0) return '';
      s = s.slice(0, dm.index);
    }
    var tm = TIME_ANY_RE.exec(s);
    if (tm) {
      if (tm.index === 0) return '';
      s = s.slice(0, tm.index);
    }
    s = s.replace(URL_ANY_RE, ' ');
    s = s.replace(PHONE_ANY_RE, ' ');
    s = s.replace(/(^|[^\d])0\d{2,3}-?\d{7,8}([^\d]|$)/g, '$1 $2');
    s = s.replace(/\d{12,}/g, ' ');
    s = truncateAtSensitive(s);
    s = cleanInline(s);
    s = s.replace(/[\s:：,，;；|｜（(【\[]*(?:联系电话|联系方式|手机号码?|联系人|客服电话|电话)\s*[:：]?\s*$/g, '');
    s = cleanInline(s);
    s = s.replace(/^[\s:：=,，;；|｜\-—–"'“”‘’】\]）)」』【\[（(「『]+/, '');
    s = s.replace(/[\s:：=,，;；|｜\-—–"'“”‘’【\[（(「『】\]）)」』]+$/, '');
    s = cleanInline(s);
    if (!s || s.length < 2) return '';
    if (s.length > 80) s = s.slice(0, 80).trim();
    if (!s || isPlaceholder(s) || hasSensitiveText(s) || DANGEROUS_RE.test(s)) return '';
    if (isDateToken(s) || isTimeToken(s) || isPhoneToken(s)) return '';
    if (s.indexOf('@') !== -1) return '';
    if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(s)) return '';
    return s;
  }

  function sanitizeCarrier(raw) {
    var s = cleanInline(raw);
    if (!s || isPlaceholder(s) || hasSensitiveText(s) || DANGEROUS_RE.test(s)) return '';
    s = stripDecorBrackets(s);
    if (!s || isPlaceholder(s)) return '';
    if (/https?:\/\//i.test(s)) return '';
    var dm = DATE_ANY_RE.exec(s);
    if (dm) {
      if (dm.index === 0) return '';
      s = s.slice(0, dm.index);
    }
    var tm = TIME_ANY_RE.exec(s);
    if (tm) {
      if (tm.index === 0) return '';
      s = s.slice(0, tm.index);
    }
    PHONE_ANY_RE.lastIndex = 0;
    var pm = PHONE_ANY_RE.exec(s);
    if (pm && pm.index === 0) return '';
    s = s.replace(PHONE_ANY_RE, ' ');
    s = s.replace(/(^|[^\d])0\d{2,3}-?\d{7,8}([^\d]|$)/g, '$1 $2');
    var cm = /(?:联系电话|联系方式|手机号码?|联系人|电话|客服)/.exec(s);
    if (cm) {
      if (cm.index === 0) return '';
      s = s.slice(0, cm.index);
    }
    s = cleanInline(s);
    var m = /^[^,，。;；|｜()（）【】\[\]<>]{1,60}/.exec(s);
    if (m) s = cleanInline(m[0]);
    if (!s || s.length < 2) return '';
    if (s.length > 24) s = s.slice(0, 24).trim();
    if (!s || isPlaceholder(s) || hasSensitiveText(s) || DANGEROUS_RE.test(s)) return '';
    if (!/^[\u4e00-\u9fa5A-Za-z0-9·\s-]+$/.test(s)) return '';
    if (isPhoneToken(s) || isDateToken(s) || isTimeToken(s)) return '';
    if (!/[\u4e00-\u9fa5A-Za-z]/.test(s)) return '';
    return s;
  }

  function sanitizeByField(raw, field) {
    if (field === 'code') return sanitizeCode(raw);
    if (field === 'place') return sanitizePlace(raw);
    if (field === 'carrier') return sanitizeCarrier(raw);
    if (field === 'number') return sanitizeNumber(raw);
    return '';
  }

  function extractStatus(text, statuses) {
    if (!text || !statuses || !statuses.length) return '';
    var best = '';
    var bestIndex = -1;
    for (var i = 0; i < statuses.length; i++) {
      var st = statuses[i];
      var at = text.indexOf(st);
      if (at === -1) continue;
      if (bestIndex === -1 || at < bestIndex) {
        bestIndex = at;
        best = st;
      }
    }
    return best;
  }

  function hasVisibleLoadingMarker(roots) {
    for (var r = 0; r < roots.length; r++) {
      var nodes = [];
      try {
        if (typeof roots[r].getElementsByTagName === 'function') nodes = roots[r].getElementsByTagName('*') || [];
      } catch (e26) { nodes = []; }
      var lim = Math.min(nodes.length, 1500);
      for (var i = 0; i < lim; i++) {
        var el = nodes[i];
        if (!isVisible(el)) continue;
        var cls = (attrOf(el, 'class') + ' ' + attrOf(el, 'id') + ' ' + String(el.className || '')).toLowerCase();
        if (/(?:^|[\s_-])(?:loading|spinner|skeleton)(?:$|[\s_-])/.test(cls)) return true;
        if (attrOf(el, 'aria-busy').toLowerCase() === 'true') return true;
      }
    }
    return false;
  }

  function handleDetail() {
    if (isLoginPage()) return loginResult();
    var doc = getDoc();
    if (!doc) return waitResult();
    var parsedDetail = parseSelector(cfg.driver.detail, false);
    if (!parsedDetail) return waitResult();
    var roots = selectVisibleRoots(parsedDetail);
    if (!roots.length) return waitResult();
    var lines = visibleLinesFromRoots(roots, true, MAX_LINES, MAX_REGION_CHARS);
    if (!lines.length) return waitResult();
    var text = lines.join('\n');
    var labelsCode = sanitizeFieldLabels('code', cfg.extract.code);
    var labelsPlace = sanitizeFieldLabels('place', cfg.extract.place);
    var labelsCarrier = sanitizeFieldLabels('carrier', cfg.extract.carrier);
    var labelsNumber = sanitizeFieldLabels('number', cfg.extract.number);
    var allLabels = labelsCode.concat(labelsPlace).concat(labelsCarrier).concat(labelsNumber);
    var fields = {
      code: extractFieldValue(lines, labelsCode, 'code', allLabels),
      place: extractFieldValue(lines, labelsPlace, 'place', allLabels),
      carrier: extractFieldValue(lines, labelsCarrier, 'carrier', allLabels),
      number: extractFieldValue(lines, labelsNumber, 'number', allLabels),
      status: extractStatus(text, sanitizeStatuses(cfg.extract.status))
    };
    var any = fields.code || fields.place || fields.carrier || fields.number || fields.status;
    if (!any) {
      if (LOADING_RE.test(text) || hasVisibleLoadingMarker(roots)) return waitResult();
    }
    return {
      kind: 'detail',
      code: fields.code,
      place: fields.place,
      carrier: fields.carrier,
      number: fields.number,
      status: fields.status
    };
  }

  try {
    if (!configValid(cfg)) return waitResult();
    if (phase !== 'list' && phase !== 'step' && phase !== 'more' && phase !== 'detail') return waitResult();
    if (phase === 'detail') return handleDetail();
    if (!isInteger(index) || index < 0) return waitResult();
    if (phase === 'more') {
      if (isLoginPage()) return loginResult();
      return handleMore(index);
    }
    if (phase === 'list' || phase === 'step') {
      if (isLoginPage()) return loginResult();
      if (!getDoc()) return waitResult();
      if (phase === 'list') return handleList(index);
      return handleStep(index);
    }
    return waitResult();
  } catch (eTop) {
    return waitResult();
  }
})
