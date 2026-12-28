/*
 * 齐取平台模块 v1 · 声明式 JSON 安全校验与内置规则白名单（无依赖，浏览器/Node 共用）
 *
 * 安全边界：
 *   1. 只接受内置三站（taobao / jd / pdd）的 official 模块，不提供外部导入入口。
 *   2. 模块只承载 JSON 数据；本文件不执行模块代码，也绝不把模块里的 pattern 编译成正则。
 *   3. 所有路径/单号正则必须命中内核固定白名单；域名、主机、详情规则、登录/验证规则
 *      只能在内核固定集合内收窄，不能新增或放宽。
 *   4. 动作只读标签、额外查询参数、导航 TTL、目标上限、会话隔离均只能收窄或保持。
 *   5. JSON 使用严格解析器：拒绝重复键、危险键、过深/过大输入与尾随内容。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquPlatformModuleCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEMA_VERSION = '1.0';
  var SOURCE_ANDROID_ASSETS = 'android-assets';
  var BUILTIN_IDS = ['taobao', 'jd', 'pdd'];
  var MAX_JSON_DEPTH = 20;
  var MAX_INPUT_CHARS = 131072;
  var MAX_MODULE_CHARS = 65536;

  var SAFE_DETAIL_LABELS = [
    '查看物流', '物流详情', '查看物流详情', '查看包裹物流', '物流跟踪',
    '查看跟踪', '京东物流跟踪', '跟踪物流', '查看配送信息', '查看运单',
    '跟踪', '订单跟踪', '物流信息'
  ];
  var SAFE_CLOSE_LABELS = ['关闭', '关闭弹窗', '关闭详情', '收起', '返回', '返回列表', '返回订单', '返回上一页'];
  var APPROVED_ACTION_LABELS = SAFE_DETAIL_LABELS.concat(['订单详情']);
  var APPROVED_CLOSE_LABELS = SAFE_CLOSE_LABELS.concat(['关闭窗口']);
  var APPROVED_SECONDARY_MENU_LABELS = ['更多'];

  var PURE_HAN_RE = /^[\u4e00-\u9fff]+$/;
  var SIMPLE_APPEND_SELECTOR_RE = /^[.#][A-Za-z][A-Za-z0-9_-]*$/;
  var PICKUP_CODE_LABEL_SUFFIXES = ['取件码', '提货码', '取货码', '自提码', '领件码', '提取码'];
  var PICKUP_PLACE_LABEL_SUFFIXES = ['取件点', '取件位置', '自提点', '领取地点', '取货地址', '代收地址', '驿站地址'];
  var WAYBILL_LABEL_SUFFIXES = ['运单号', '运单编号', '运单号码', '运单编码', '快递单号', '物流单号', '包裹单号', '货运单号', '快件单号', '配送单号', '承运单号'];
  var CARRIER_LABEL_SUFFIXES = ['承运商', '承运公司', '承运方', '快递公司', '物流公司', '物流服务商', '物流商', '配送公司', '配送方', '快递品牌', '快递服务商', '承运单位'];
  var EMPTY_LIST_REQUIRED_WORDS = ['暂无', '没有', '无待收'];
  var EMPTY_LIST_TARGET_WORDS = ['订单', '包裹', '待收货'];
  // 与 ModuleStore.java DANGEROUS_EXTRACT_WORD_RE / DANGEROUS_APPENDED_WORD_RE 完全一致。
  var DANGEROUS_EXTRACT_WORD_RE = /(?:验证码|校验码|动态码|短信码|支付密码|登录密码|密码|口令|手机|电话|联系方式|联系人|收货人|收件人|签收人|收货地址|收件地址|详细地址|身份证|银行卡|卡号|账号|用户名|邮箱|电子邮件|订单号|订单编号|交易|支付|付款|退款|退货|售后|取消|删除|确认收货|确认签收|确认验货|确认付款|立即付款|去支付|修改订单|修改地址|联系客服|再次购买|加入购物车|提交订单|评价|晒单|查看发票|催发货|延期收货|拒收)/;
  var DANGEROUS_APPENDED_WORD_RE = /(?:验证码|校验码|动态码|短信码|支付密码|登录密码|密码|口令|手机|电话|联系方式|联系人|收货人|收件人|签收人|收货地址|收件地址|详细地址|身份证|银行卡|卡号|账号|用户名|邮箱|电子邮件|订单号|订单编号|交易|支付|付款|退款|退货|售后|取消|删除|确认收货|确认签收|确认验货|确认付款|立即付款|去支付|修改订单|修改地址|联系客服|再次购买|加入购物车|提交订单|晒单|查看发票|催发货|延期收货|拒收)/;

  // 与 sync-core.js 完全一致的内核固定危险操作黑名单；仅用于校验模块标签，不由模块覆写。
  var DANGEROUS_ACTION_RE = /(?:确认收货|确认签收|确认验货|确认付款|立即付款|去支付|付款|支付|取消订单|取消申请|取消|删除订单|删除|申请退款|退款|退货|售后|修改订单|修改地址|联系客服|再次购买|加入购物车|提交订单|评价|晒单|查看发票|催发货|延期收货|拒收)/;

  // 与 docs/platform-module-v1/schema.json 对齐的固定通用校验规则（不是模块提供的正则）。
  var ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
  var VERSION_RE = /^\d+\.\d+\.\d+$/;
  var DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  var SUFFIX_RE = /^(?:|[a-z][a-z0-9_]{1,31})$/;
  var EXTRA_PARAM_RE = /^[A-Za-z0-9_]{1,32}$/;
  var START_URL_RE = /^https:\/\/[a-z0-9.-]+(?:\/[^?#]*)?$/;
  var CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060\ufeff]/;

  // 内核固定基线：所有字符串 pattern 只作白名单比对，运行时由 sync-core 绑定既有正则对象。
  var SPECS = {
    taobao: {
      id: 'taobao',
      label: '淘宝',
      author: 'qiqu-official',
      domains: ['taobao.com'],
      startUrl: 'https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm',
      listHosts: ['buyertrade.taobao.com'],
      listPathPattern: '^/trade/itemlist/list_bought_items\\.htm$',
      detailRules: [
        { hosts: ['detail.i56.taobao.com'], exact: true, pathPattern: '^/trace/trace_detail\\.htm$' },
        { hosts: ['market.m.taobao.com'], exact: true, pathPattern: '^/app/dinamic/pc-trade-logistics/home\\.html$' },
        {
          hosts: ['buyertrade.taobao.com', 'trade.taobao.com', 'wuliu.taobao.com', 'h5.m.taobao.com', 'm.taobao.com'],
          exact: false,
          pathPattern: '^/(?:trade/detail/|user/order_detail\\.htm$|user/logistics|wuliu/|logistics/)'
        }
      ],
      loginHosts: ['login.taobao.com', 'passport.taobao.com', 'login.tmall.com', 'passport.tmall.com'],
      loginPathPattern: '^/(?:member/login|login|signin|passport)(?:[./_-]|$)',
      captchaHosts: ['sec.taobao.com', 'baxia.taobao.com', 'punish.taobao.com'],
      captchaPathPattern: '(?:_____tmd_____|^/punish|^/sec/|^/captcha|^/verify)',
      session: { mode: 'default', processSuffix: '', userAgentProfile: 'mobile', multiAccountCapable: true },
      driverMode: 'directLink',
      maxTargets: 5,
      scopeFilter: 'current',
      safeActionLabels: ['查看物流', '物流详情', '查看物流详情', '订单详情'],
      cardHints: {
        selectorHints: ['[data-order-id]', '.order-item', '.bought-table'],
        singleOrderIdGuard: true,
        excludeTakeout: true
      },
      extract: {
        recommendCutoffHeadings: ['猜你喜欢', '为你推荐', '推荐商品', '精选推荐', '热卖推荐', '好物推荐', '相关推荐', '更多推荐', '你可能喜欢', '看了又看', '大家都在买', '相似推荐'],
        carrierPromoNoiseWords: [],
        extraCurrentStatusKeywords: ['卖家已发货'],
        extraHistoryStatusKeywords: ['交易成功', '交易关闭']
      },
      directLinkConfig: { preferLogisticsHost: 'market.m.taobao.com', orderIdPattern: '^\\d{18,19}$' }
    },
    jd: {
      id: 'jd',
      label: '京东',
      author: 'qiqu-official',
      domains: ['jd.com'],
      startUrl: 'https://order.jd.com/center/list.action',
      listHosts: ['order.jd.com'],
      listPathPattern: '^/center/list\\.action$',
      detailRules: [
        { hosts: ['details.jd.com'], exact: true, pathPattern: '^/normal/item\\.action$' },
        { hosts: ['wl.jd.com'], exact: false, pathPattern: '^/track(?:\\.action)?(?:/|$)' },
        { hosts: ['track.jd.com'], exact: false, pathPattern: '^/(?:track|tracking|waybill|detail|$)' },
        { hosts: ['order.jd.com'], exact: false, pathPattern: '^/center/(?:orderDetail|order_detail|detail|order/)' },
        { hosts: ['m.jd.com'], exact: false, pathPattern: '^/order/(?:orderDetail|detail|track|logistics)' }
      ],
      loginHosts: ['passport.jd.com', 'passport.m.jd.com', 'plogin.m.jd.com', 'login.jd.com'],
      loginPathPattern: '^/(?:uc/login|login|newlogin|passport)(?:[./_-]|$)',
      captchaHosts: ['cfe.m.jd.com', 'verify.jd.com', 'aq.jd.com'],
      captchaPathPattern: '(?:^/captcha|^/verify|^/risk|^/challenge)',
      session: { mode: 'default', processSuffix: '', userAgentProfile: 'mobile', multiAccountCapable: true },
      driverMode: 'windowOpen',
      maxTargets: 5,
      scopeFilter: 'current',
      safeActionLabels: ['订单详情', '查看物流', '物流跟踪', '查看跟踪', '京东物流跟踪'],
      cardHints: {
        selectorHints: ['.order-item', "tbody[id^='tb-']"],
        singleOrderIdGuard: true,
        excludeTakeout: true
      },
      extract: {
        recommendCutoffHeadings: ['猜你喜欢', '为你推荐', '推荐商品', '相关推荐'],
        carrierPromoNoiseWords: [],
        extraCurrentStatusKeywords: ['等待收货', '已完成仓库出库'],
        extraHistoryStatusKeywords: ['已完成', '已取消']
      },
      windowOpenConfig: {
        singleEligibleOnly: true,
        allowOneShotNavigation: true,
        navigationTtlMs: 30000,
        allowedExtraQueryParams: ['PassKey'],
        clickLabel: '订单详情'
      }
    },
    pdd: {
      id: 'pdd',
      label: '拼多多',
      author: 'qiqu-official',
      domains: ['yangkeduo.com', 'pinduoduo.com'],
      startUrl: 'https://mobile.yangkeduo.com/orders.html',
      listHosts: ['mobile.yangkeduo.com', 'mobile.pinduoduo.com', 'www.yangkeduo.com'],
      listPathPattern: '^/orders\\.html$',
      detailRules: [
        {
          hosts: ['mobile.yangkeduo.com', 'www.yangkeduo.com', 'mobile.pinduoduo.com', 'www.pinduoduo.com'],
          exact: false,
          pathPattern: '^/(?:goods_express\\.html|order_detail\\.html|logistics\\.html)$'
        }
      ],
      loginHosts: ['mms.pinduoduo.com', 'passport.yangkeduo.com', 'passport.pinduoduo.com'],
      loginPathPattern: '^/(?:login|signin|passport)(?:[./_-]|$)',
      captchaHosts: ['verify.pinduoduo.com', 'captcha.pinduoduo.com'],
      captchaPathPattern: '(?:^/captcha|^/verify|^/risk|^/antispam|anti_content)',
      session: { mode: 'isolatedDesktop', processSuffix: 'pdd_desktop', userAgentProfile: 'desktop', multiAccountCapable: true },
      driverMode: 'spaModal',
      maxTargets: 5,
      scopeFilter: 'current',
      safeActionLabels: ['查看物流', '物流详情', '查看物流详情', '物流信息'],
      cardHints: {
        selectorHints: ['.order-item', "[role='listitem']"],
        singleOrderIdGuard: true,
        excludeTakeout: false
      },
      extract: {
        recommendCutoffHeadings: ['猜你喜欢', '为你推荐', '为您推荐', '推荐商品', '精选推荐', '热卖推荐', '好物推荐', '相关推荐', '更多推荐', '你可能喜欢', '看了又看', '大家都在买', '相似推荐', '更多好货', '精选好物'],
        carrierPromoNoiseWords: ['包邮', '免邮', '直发', '秒发', '次日达', '隔日达', '同款', '专享', '特惠', '补贴', '特卖', '低价', '领现金', '立减', '满减', '券后', '拼单', '团购'],
        extraCurrentStatusKeywords: ['运输中', '待收货'],
        extraHistoryStatusKeywords: ['已评价', '待评价']
      },
      spaModalConfig: {
        secondaryMenuLabels: ['更多'],
        needsListReloadAfterFollow: true,
        closeAfterRead: true
      }
    }
  };

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isInteger(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
  }

  function compact(value) {
    return String(value == null ? '' : value).replace(/\s+/g, '').toLowerCase();
  }

  function isDangerousLabel(value) {
    var raw = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
    return DANGEROUS_ACTION_RE.test(raw) || DANGEROUS_ACTION_RE.test(raw.replace(/\s+/g, ''));
  }

  function clip(value, max) {
    var s = String(value == null ? '' : value);
    return s.length > max ? s.slice(0, max) + '...' : s;
  }

  function hostMatchesDomain(host, domain) {
    return host === domain || (host.length > domain.length && host.slice(-(domain.length + 1)) === '.' + domain);
  }

  function safeLiteralText(value, min, max) {
    if (typeof value !== 'string') return false;
    if (value.length < min || value.length > max) return false;
    if (value !== value.trim()) return false;
    if (CONTROL_CHARS_RE.test(value)) return false;
    return true;
  }

  function isSafeSelectorHint(selector) {
    if (typeof selector !== 'string' || selector.length < 1 || selector.length > 64) return false;
    if (selector !== selector.trim()) return false;
    if (/[\s,>+~:*(){};\\`]/.test(selector)) return false;
    var s = selector;
    var i = 0;
    var n = s.length;
    var consumedAny = false;
    var tag = null;
    var m = /^[A-Za-z][A-Za-z0-9-]*/.exec(s);
    if (m) {
      tag = m[0].toLowerCase();
      if (/^(?:html|head|body|script|style|iframe|frame|object|embed|form|input|textarea|select|option|link|meta|base)$/.test(tag)) return false;
      i += m[0].length;
      consumedAny = true;
    }
    while (i < n) {
      var ch = s.charAt(i);
      if (ch === '.') {
        var cm = /^\.([A-Za-z0-9_-]{1,63})/.exec(s.slice(i));
        if (!cm) return false;
        i += cm[0].length;
        consumedAny = true;
      } else if (ch === '#') {
        var im = /^#([A-Za-z0-9_-]{1,63})/.exec(s.slice(i));
        if (!im) return false;
        i += im[0].length;
        consumedAny = true;
      } else if (ch === '[') {
        var am = /^\[([A-Za-z][A-Za-z0-9_-]{0,31})(?:(\^?=)(?:'([A-Za-z0-9_.:-]{0,64})'|"([A-Za-z0-9_.:-]{0,64})"|([A-Za-z0-9_.:-]{0,64})))?\]/.exec(s.slice(i));
        if (!am) return false;
        if (/^(?:on|style$|href$|src$|formaction$|action$|srcdoc$)/i.test(am[1])) return false;
        i += am[0].length;
        consumedAny = true;
      } else {
        return false;
      }
    }
    return consumedAny;
  }

  function unwrapUtf16(text) {
    if (text.charCodeAt(0) === 0xFEFF) return text.slice(1);
    return text;
  }

  /* ------------------------------ 严格 JSON 解析 ------------------------------ */
  // 只解析数据，不执行代码；拒绝重复键、非法数字、控制字符、尾随内容与超限深度。
  function parseStrictJson(text, options) {
    if (typeof text !== 'string') return { ok: false, error: 'JSON 输入必须为字符串' };
    var opts = options || {};
    var maxChars = opts.maxChars || MAX_INPUT_CHARS;
    if (text.length > maxChars) return { ok: false, error: 'JSON 输入超过长度上限' };
    var src = unwrapUtf16(text);
    var i = 0;
    var len = src.length;
    var depth = 0;

    function fail(message) {
      throw new Error(message + ' (位置 ' + i + ')');
    }

    function skipWs() {
      while (i < len) {
        var c = src.charAt(i);
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
        else break;
      }
    }

    function expectLiteral(word) {
      if (src.slice(i, i + word.length) !== word) fail('JSON 字面量非法');
      i += word.length;
    }

    function parseString() {
      if (src.charAt(i) !== '"') fail('应为字符串');
      i++;
      var out = '';
      var chunkStart = i;
      while (i < len) {
        var ch = src.charCodeAt(i);
        if (ch === 0x22) {
          out += src.slice(chunkStart, i);
          i++;
          return out;
        }
        if (ch < 0x20) fail('字符串包含未转义控制字符');
        if (ch === 0x5c) {
          out += src.slice(chunkStart, i);
          i++;
          if (i >= len) fail('字符串转义不完整');
          var esc = src.charAt(i++);
          if (esc === '"' || esc === '\\' || esc === '/') out += esc;
          else if (esc === 'b') out += '\b';
          else if (esc === 'f') out += '\f';
          else if (esc === 'n') out += '\n';
          else if (esc === 'r') out += '\r';
          else if (esc === 't') out += '\t';
          else if (esc === 'u') {
            var hex = src.slice(i, i + 4);
            if (!/^[0-9A-Fa-f]{4}$/.test(hex)) fail('Unicode 转义非法');
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            fail('不支持的字符串转义');
          }
          chunkStart = i;
          continue;
        }
        i++;
      }
      fail('字符串未闭合');
    }

    function parseNumber() {
      var start = i;
      if (src.charAt(i) === '-') i++;
      if (src.charAt(i) === '0') {
        i++;
        if (/[0-9]/.test(src.charAt(i))) fail('数字不允许前导零');
      } else if (/[1-9]/.test(src.charAt(i))) {
        i++;
        while (/[0-9]/.test(src.charAt(i))) i++;
      } else {
        fail('数字非法');
      }
      if (src.charAt(i) === '.') {
        i++;
        if (!/[0-9]/.test(src.charAt(i))) fail('小数部分非法');
        while (/[0-9]/.test(src.charAt(i))) i++;
      }
      if (src.charAt(i) === 'e' || src.charAt(i) === 'E') {
        i++;
        if (src.charAt(i) === '+' || src.charAt(i) === '-') i++;
        if (!/[0-9]/.test(src.charAt(i))) fail('指数部分非法');
        while (/[0-9]/.test(src.charAt(i))) i++;
      }
      var num = Number(src.slice(start, i));
      if (!isFinite(num)) fail('数字超出范围');
      return num;
    }

    function parseArray() {
      i++;
      depth++;
      if (depth > MAX_JSON_DEPTH) fail('JSON 嵌套过深');
      var arr = [];
      skipWs();
      if (src.charAt(i) === ']') {
        i++;
        depth--;
        return arr;
      }
      while (i < len) {
        skipWs();
        arr.push(parseValue());
        skipWs();
        var c = src.charAt(i);
        if (c === ',') {
          i++;
          skipWs();
          if (src.charAt(i) === ']') fail('数组末尾不允许多余逗号');
          continue;
        }
        if (c === ']') {
          i++;
          depth--;
          return arr;
        }
        fail('数组缺少逗号或右括号');
      }
      fail('数组未闭合');
    }

    function parseObject() {
      i++;
      depth++;
      if (depth > MAX_JSON_DEPTH) fail('JSON 嵌套过深');
      var obj = Object.create(null);
      var keys = Object.create(null);
      skipWs();
      if (src.charAt(i) === '}') {
        i++;
        depth--;
        return obj;
      }
      while (i < len) {
        skipWs();
        if (src.charAt(i) !== '"') fail('对象键必须为字符串');
        var key = parseString();
        if (keys[key]) fail('对象存在重复键: ' + clip(key, 48));
        keys[key] = true;
        skipWs();
        if (src.charAt(i) !== ':') fail('对象键后缺少冒号');
        i++;
        skipWs();
        obj[key] = parseValue();
        skipWs();
        var c = src.charAt(i);
        if (c === ',') {
          i++;
          skipWs();
          if (src.charAt(i) === '}') fail('对象末尾不允许多余逗号');
          continue;
        }
        if (c === '}') {
          i++;
          depth--;
          return obj;
        }
        fail('对象缺少逗号或右括号');
      }
      fail('对象未闭合');
    }

    function parseValue() {
      skipWs();
      if (i >= len) fail('JSON 提前结束');
      var c = src.charAt(i);
      if (c === '{') return parseObject();
      if (c === '[') return parseArray();
      if (c === '"') return parseString();
      if (c === 't') { expectLiteral('true'); return true; }
      if (c === 'f') { expectLiteral('false'); return false; }
      if (c === 'n') { expectLiteral('null'); return null; }
      if (c === '-' || (c >= '0' && c <= '9')) return parseNumber();
      fail('JSON 值非法');
    }

    try {
      skipWs();
      if (i >= len) fail('JSON 为空');
      var value = parseValue();
      skipWs();
      if (i !== len) fail('JSON 尾随内容非法');
      return { ok: true, value: value };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  /* ------------------------------ 校验辅助 ------------------------------ */

  var FORBIDDEN_KEYS = /^(?:script|scripts|js|javascript|code|eval|hook|hooks|handler|onload|onclick|fetch|xmlhttprequest|permissions?|import|require|module|exports|process|globalThis|window|document|__proto__|prototype|constructor)$/i;

  function checkKeys(obj, loc, allowed, errors, opts) {
    if (!isPlainObject(obj)) {
      errors.push(loc + ' 应为 object');
      return false;
    }
    var required = (opts && opts.required) || [];
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (FORBIDDEN_KEYS.test(key)) {
        errors.push(loc + ' 禁止可执行/危险字段: ' + key);
      } else if (allowed.indexOf(key) === -1) {
        errors.push(loc + ' 出现未允许字段: ' + key);
      }
    }
    for (var j = 0; j < required.length; j++) {
      if (!hasOwn(obj, required[j])) errors.push(loc + ' 缺少必填字段: ' + required[j]);
    }
    return true;
  }

  function checkString(value, loc, min, max, errors) {
    if (typeof value !== 'string') {
      errors.push(loc + ' 应为 string');
      return false;
    }
    if (value.length < min) errors.push(loc + ' 长度小于 ' + min);
    if (value.length > max) errors.push(loc + ' 长度超过 ' + max);
    if (CONTROL_CHARS_RE.test(value)) errors.push(loc + ' 包含控制字符');
    return typeof value === 'string' && value.length >= min && value.length <= max && !CONTROL_CHARS_RE.test(value);
  }

  function checkStringArray(value, loc, spec, errors, itemCheck) {
    if (!Array.isArray(value)) {
      errors.push(loc + ' 应为 array');
      return false;
    }
    var ok = true;
    if (typeof spec.minItems === 'number' && value.length < spec.minItems) {
      errors.push(loc + ' 元素数少于 ' + spec.minItems);
      ok = false;
    }
    if (typeof spec.maxItems === 'number' && value.length > spec.maxItems) {
      errors.push(loc + ' 元素数超过 ' + spec.maxItems);
      ok = false;
    }
    var seen = Object.create(null);
    var normSeen = Object.create(null);
    for (var i = 0; i < value.length; i++) {
      var item = value[i];
      var itemLoc = loc + '[' + i + ']';
      var itemOk = checkString(item, itemLoc, spec.minLength || 0, spec.maxLength || 256, errors);
      if (itemOk && spec.pattern && !spec.pattern.test(item)) {
        errors.push(itemLoc + ' 不匹配字段格式');
        itemOk = false;
      }
      if (typeof item === 'string') {
        if (seen[item]) {
          errors.push(loc + ' 存在重复元素');
          ok = false;
        }
        seen[item] = true;
        var norm = compact(item);
        if (normSeen[norm]) {
          errors.push(loc + ' 存在规范化后重复元素');
          ok = false;
        }
        normSeen[norm] = true;
      }
      if (itemOk && itemCheck && !itemCheck(item, itemLoc, errors, i)) itemOk = false;
      if (!itemOk) ok = false;
    }
    return ok;
  }

  function checkExactSession(session, spec, errors) {
    var keys = ['mode', 'processSuffix', 'userAgentProfile', 'multiAccountCapable'];
    if (!checkKeys(session, 'session', keys, errors, { required: keys })) return;
    if (typeof session.mode !== 'string' || session.mode !== spec.session.mode) {
      errors.push('session.mode 必须保持内核固定会话策略: ' + spec.session.mode);
    }
    if (typeof session.processSuffix !== 'string' || session.processSuffix !== spec.session.processSuffix) {
      errors.push('session.processSuffix 必须保持内核固定进程隔离后缀');
    }
    if (typeof session.userAgentProfile !== 'string' || session.userAgentProfile !== spec.session.userAgentProfile) {
      errors.push('session.userAgentProfile 必须保持内核固定配置');
    }
    if (typeof session.multiAccountCapable !== 'boolean') {
      errors.push('session.multiAccountCapable 应为 boolean');
    } else if (session.multiAccountCapable !== spec.session.multiAccountCapable) {
      errors.push('session.multiAccountCapable 不可修改内核固定值');
    }
  }

  function makeResult(id, errors) {
    return {
      valid: errors.length === 0,
      ok: errors.length === 0,
      id: id || '',
      errors: errors
    };
  }

  function validateModule(module, options) {
    var opts = options || {};
    var errors = [];
    if (!isPlainObject(module)) {
      errors.push('$ 应为 object');
      return makeResult('', errors);
    }
    var topKeys = ['schemaVersion', 'meta', 'session', 'scope', 'driver', 'extract'];
    if (!checkKeys(module, '$', topKeys, errors, { required: topKeys })) return makeResult('', errors);

    if (module.schemaVersion !== SCHEMA_VERSION) errors.push('schemaVersion 必须等于 ' + JSON.stringify(SCHEMA_VERSION));

    // meta
    var meta = module.meta;
    var id = '';
    var metaKeys = ['id', 'label', 'version', 'author', 'trustTier', 'signatureRef', 'description'];
    if (checkKeys(meta, 'meta', metaKeys, errors, { required: metaKeys })) {
      if (typeof meta.id !== 'string' || !ID_RE.test(meta.id) || BUILTIN_IDS.indexOf(meta.id) === -1) {
        errors.push('meta.id 必须为内置平台 ID（taobao/jd/pdd）');
      } else {
        id = meta.id;
      }
      if (opts.expectedId && id && id !== opts.expectedId) {
        errors.push('meta.id 与内置槽位不一致: 期望 ' + opts.expectedId);
      }
      var spec = SPECS[id] || (opts.expectedId ? SPECS[opts.expectedId] : null);
      if (spec) {
        if (meta.label !== spec.label) errors.push('meta.label 必须为内置官方标签: ' + spec.label);
        if (meta.author !== spec.author) errors.push('meta.author 必须为 ' + spec.author);
        if (meta.trustTier !== 'official') errors.push('meta.trustTier 仅允许 official（内置模块）');
        if (meta.signatureRef !== ('builtin:v1:' + spec.id)) errors.push('meta.signatureRef 必须为内置引用 builtin:v1:' + spec.id);
      } else if (!id) {
        // meta.id 已失败；继续检查其余结构以给出完整错误。
        if (meta.trustTier !== 'official') errors.push('meta.trustTier 仅允许 official（内置模块）');
      }
      if (typeof meta.label !== 'string' || meta.label.length < 1 || meta.label.length > 24 || CONTROL_CHARS_RE.test(meta.label)) {
        errors.push('meta.label 非法');
      }
      if (typeof meta.version !== 'string' || meta.version.length > 32 || !VERSION_RE.test(meta.version)) {
        errors.push('meta.version 必须为 x.y.z');
      }
      if (typeof meta.author !== 'string' || meta.author.length < 1 || meta.author.length > 48 || CONTROL_CHARS_RE.test(meta.author)) {
        errors.push('meta.author 非法');
      }
      if (typeof meta.trustTier !== 'string' || (meta.trustTier !== 'official' && meta.trustTier !== 'community')) {
        errors.push('meta.trustTier 非法');
      }
      if (typeof meta.signatureRef !== 'string' || meta.signatureRef.length > 128 || CONTROL_CHARS_RE.test(meta.signatureRef)) {
        errors.push('meta.signatureRef 非法');
      }
      if (typeof meta.description !== 'string' || meta.description.length < 1 || meta.description.length > 200 || CONTROL_CHARS_RE.test(meta.description)) {
        errors.push('meta.description 非法');
      }
    }

    var effectiveSpec = SPECS[opts.expectedId] || SPECS[id] || null;
    var isPlainExtract = module.extract !== null && typeof module.extract === 'object' && !Array.isArray(module.extract);
    var strictExtendedPrefix = isPlainExtract && (
      hasOwn(module.extract, 'pickupCodeLabels') ||
      hasOwn(module.extract, 'pickupPlaceLabels') ||
      hasOwn(module.extract, 'emptyListLabels') ||
      hasOwn(module.extract, 'detailSectionSelectors') ||
      hasOwn(module.extract, 'traceSectionSelectors') ||
      hasOwn(module.extract, 'waybillLabels') ||
      hasOwn(module.extract, 'carrierLabels')
    );

    // session
    if (effectiveSpec) checkExactSession(module.session, effectiveSpec, errors);
    else if (!isPlainObject(module.session)) errors.push('session 应为 object');

    // scope
    var scope = module.scope;
    var scopeKeys = [
      'allowedDomains', 'startUrl', 'listHosts', 'listPathPattern', 'detailRules',
      'loginHosts', 'loginPathPattern', 'captchaHosts', 'captchaPathPattern'
    ];
    if (checkKeys(scope, 'scope', scopeKeys, errors, { required: scopeKeys })) {
      if (effectiveSpec) {
        checkStringArray(scope.allowedDomains, 'scope.allowedDomains', { minItems: 1, maxItems: 8, minLength: 4, maxLength: 253, pattern: DOMAIN_RE }, errors, function (d, loc, errs) {
          if (effectiveSpec.domains.indexOf(d) === -1) {
            errs.push(loc + ' 域名越界（仅允许内核官方根域收窄）: ' + clip(d, 80));
            return false;
          }
          return true;
        });
        if (typeof scope.startUrl !== 'string' || !START_URL_RE.test(scope.startUrl)) {
          errors.push('scope.startUrl 必须为无查询参数、无 hash 的纯 HTTPS 地址');
        } else if (scope.startUrl !== effectiveSpec.startUrl) {
          errors.push('scope.startUrl 不可修改内核固定入口');
        }
        checkStringArray(scope.listHosts, 'scope.listHosts', { minItems: 1, maxItems: 8, minLength: 4, maxLength: 253, pattern: DOMAIN_RE }, errors, function (h, loc, errs) {
          if (effectiveSpec.listHosts.indexOf(h) === -1) {
            errs.push(loc + ' 列表主机越界（仅允许内核列表主机收窄）: ' + clip(h, 80));
            return false;
          }
          if (Array.isArray(scope.allowedDomains) && !scope.allowedDomains.some(function (d) { return hostMatchesDomain(h, d); })) {
            errs.push(loc + ' 列表主机不在 allowedDomains 内');
            return false;
          }
          return true;
        });
        if (typeof scope.listPathPattern !== 'string' || scope.listPathPattern.length < 1 || scope.listPathPattern.length > 256) {
          errors.push('scope.listPathPattern 非法');
        } else if (scope.listPathPattern !== effectiveSpec.listPathPattern) {
          errors.push('scope.listPathPattern 不在内核白名单（禁止任意正则）: ' + clip(scope.listPathPattern, 80));
        }
        validateDetailRules(scope.detailRules, effectiveSpec, scope.allowedDomains, errors);
        checkHostList(scope.loginHosts, 'scope.loginHosts', effectiveSpec.loginHosts, errors, 1, 12);
        checkPatternExact(scope.loginPathPattern, 'scope.loginPathPattern', effectiveSpec.loginPathPattern, errors);
        checkHostList(scope.captchaHosts, 'scope.captchaHosts', effectiveSpec.captchaHosts, errors, 1, 12);
        checkPatternExact(scope.captchaPathPattern, 'scope.captchaPathPattern', effectiveSpec.captchaPathPattern, errors);
        if (scope.startUrl === effectiveSpec.startUrl) {
          var startHost = effectiveSpec.startUrl.replace(/^https:\/\//, '').split('/')[0];
          if (!Array.isArray(scope.allowedDomains) || !scope.allowedDomains.some(function (d) { return hostMatchesDomain(startHost, d); })) {
            errors.push('scope.allowedDomains 必须覆盖入口主机');
          }
          if (!Array.isArray(scope.listHosts) || scope.listHosts.indexOf(startHost) === -1) {
            errors.push('scope.listHosts 必须包含入口主机');
          }
        }
      }
    }

    // driver
    var driver = module.driver;
    var driverBaseKeys = ['mode', 'maxTargets', 'scopeFilter', 'safeActionLabels', 'safeCloseLabels', 'cardHints'];
    var driverAllowed = driverBaseKeys.slice();
    var mode = driver && typeof driver.mode === 'string' ? driver.mode : '';
    if (mode === 'directLink') driverAllowed.push('directLinkConfig');
    else if (mode === 'windowOpen') driverAllowed.push('windowOpenConfig');
    else if (mode === 'spaModal') driverAllowed.push('spaModalConfig');
    if (checkKeys(driver, 'driver', driverAllowed, errors, { required: driverAllowed.concat([]) })) {
      // 必填基础字段
      for (var di = 0; di < driverBaseKeys.length; di++) {
        if (!hasOwn(driver, driverBaseKeys[di])) errors.push('driver 缺少必填字段: ' + driverBaseKeys[di]);
      }
      if (effectiveSpec) {
        if (typeof driver.mode !== 'string' || ['directLink', 'windowOpen', 'spaModal', 'manualPage'].indexOf(driver.mode) === -1) {
          errors.push('driver.mode 非法');
        } else if (driver.mode !== effectiveSpec.driverMode) {
          errors.push('driver.mode 必须保持内核驱动模式: ' + effectiveSpec.driverMode);
        }
        if (!isInteger(driver.maxTargets) || driver.maxTargets < 1) {
          errors.push('driver.maxTargets 必须为 1..' + effectiveSpec.maxTargets + ' 的整数');
        } else if (driver.maxTargets > effectiveSpec.maxTargets) {
          errors.push('driver.maxTargets 不能超过内核上限 ' + effectiveSpec.maxTargets + '（仅允许收窄）');
        }
        if (['current', 'history'].indexOf(driver.scopeFilter) === -1) {
          errors.push('driver.scopeFilter 不在枚举范围内');
        }
        validateSafeActionLabels(driver.safeActionLabels, effectiveSpec.safeActionLabels || [], errors, strictExtendedPrefix);
        validateClickableLabels(driver.safeCloseLabels, 'driver.safeCloseLabels', APPROVED_CLOSE_LABELS, 1, 16, errors);
        validateCardHints(driver.cardHints, effectiveSpec, errors, strictExtendedPrefix);
        if (effectiveSpec.driverMode === 'directLink') {
          validateDirectLinkConfig(driver.directLinkConfig, effectiveSpec, errors);
        } else if (hasOwn(driver, 'directLinkConfig')) {
          errors.push('driver.directLinkConfig 不适用于当前驱动模式');
        }
        if (effectiveSpec.driverMode === 'windowOpen') {
          validateWindowOpenConfig(driver.windowOpenConfig, driver, effectiveSpec, errors);
        } else if (hasOwn(driver, 'windowOpenConfig')) {
          errors.push('driver.windowOpenConfig 不适用于当前驱动模式');
        }
        if (effectiveSpec.driverMode === 'spaModal') {
          validateSpaModalConfig(driver.spaModalConfig, effectiveSpec, errors);
        } else if (hasOwn(driver, 'spaModalConfig')) {
          errors.push('driver.spaModalConfig 不适用于当前驱动模式');
        }
      }
    }

    // extract
    var extract = module.extract;
    var extractRequiredKeys = [
      'recommendCutoffHeadings', 'carrierPromoNoiseWords',
      'extraCurrentStatusKeywords', 'extraHistoryStatusKeywords', 'useKernelDefaults'
    ];
    var extractKeys = extractRequiredKeys.concat([
      'pickupCodeLabels', 'pickupPlaceLabels', 'emptyListLabels',
      'detailSectionSelectors', 'traceSectionSelectors', 'waybillLabels', 'carrierLabels'
    ]);
    if (checkKeys(extract, 'extract', extractKeys, errors, { required: extractRequiredKeys })) {
      var extractBaseline = (effectiveSpec && effectiveSpec.extract) || {};
      validateExtractPhraseArray(extract.recommendCutoffHeadings, 'extract.recommendCutoffHeadings', {
        maxItems: 32, baseline: extractBaseline.recommendCutoffHeadings || [], strictPrefixWhenShorter: true, strictPrefix: strictExtendedPrefix, kind: 'heading'
      }, errors);
      validateExtractPhraseArray(extract.carrierPromoNoiseWords, 'extract.carrierPromoNoiseWords', {
        maxItems: 32, baseline: extractBaseline.carrierPromoNoiseWords || [], strictPrefix: strictExtendedPrefix, kind: 'noise'
      }, errors);
      validateExtractPhraseArray(extract.extraCurrentStatusKeywords, 'extract.extraCurrentStatusKeywords', {
        maxItems: 24, baseline: extractBaseline.extraCurrentStatusKeywords || [], strictPrefix: strictExtendedPrefix, kind: 'status'
      }, errors);
      validateExtractPhraseArray(extract.extraHistoryStatusKeywords, 'extract.extraHistoryStatusKeywords', {
        maxItems: 24, baseline: extractBaseline.extraHistoryStatusKeywords || [], strictPrefix: strictExtendedPrefix, kind: 'status'
      }, errors);
      if (hasOwn(extract, 'pickupCodeLabels')) {
        validateNewExtractLabels(extract.pickupCodeLabels, 'extract.pickupCodeLabels', {
          suffixes: PICKUP_CODE_LABEL_SUFFIXES,
          suffixLabel: '取件码类',
          mode: 'suffix'
        }, errors);
      }
      if (hasOwn(extract, 'pickupPlaceLabels')) {
        validateNewExtractLabels(extract.pickupPlaceLabels, 'extract.pickupPlaceLabels', {
          suffixes: PICKUP_PLACE_LABEL_SUFFIXES,
          suffixLabel: '取件点类',
          mode: 'suffix'
        }, errors);
      }
      if (hasOwn(extract, 'emptyListLabels')) {
        validateNewExtractLabels(extract.emptyListLabels, 'extract.emptyListLabels', {
          requiredGroups: [EMPTY_LIST_REQUIRED_WORDS, EMPTY_LIST_TARGET_WORDS],
          mode: 'groups'
        }, errors);
      }
      if (hasOwn(extract, 'detailSectionSelectors')) {
        validateOptionalSimpleSelectors(extract.detailSectionSelectors, 'extract.detailSectionSelectors', errors);
      }
      if (hasOwn(extract, 'traceSectionSelectors')) {
        validateOptionalSimpleSelectors(extract.traceSectionSelectors, 'extract.traceSectionSelectors', errors);
      }
      if (hasOwn(extract, 'waybillLabels')) {
        validateNewExtractLabels(extract.waybillLabels, 'extract.waybillLabels', {
          suffixes: WAYBILL_LABEL_SUFFIXES,
          suffixLabel: '运单号类',
          mode: 'suffix'
        }, errors);
      }
      if (hasOwn(extract, 'carrierLabels')) {
        validateNewExtractLabels(extract.carrierLabels, 'extract.carrierLabels', {
          suffixes: CARRIER_LABEL_SUFFIXES,
          suffixLabel: '承运商类',
          mode: 'suffix'
        }, errors);
      }
      if (extract.useKernelDefaults !== true) errors.push('extract.useKernelDefaults 必须等于 true');
    }

    return makeResult(id, errors);
  }

  function validateDetailRules(rules, spec, allowedDomains, errors) {
    if (!Array.isArray(rules)) {
      errors.push('scope.detailRules 应为 array');
      return;
    }
    if (rules.length < 1) errors.push('scope.detailRules 至少包含 1 条');
    if (rules.length > 12) errors.push('scope.detailRules 元素数超过 12');
    var seenRules = Object.create(null);
    for (var i = 0; i < rules.length; i++) {
      var loc = 'scope.detailRules[' + i + ']';
      var rule = rules[i];
      if (!checkKeys(rule, loc, ['hosts', 'exact', 'pathPattern'], errors, { required: ['hosts', 'exact', 'pathPattern'] })) continue;
      if (typeof rule.exact !== 'boolean') errors.push(loc + '.exact 应为 boolean');
      if (typeof rule.pathPattern !== 'string' || rule.pathPattern.length < 1 || rule.pathPattern.length > 256) {
        errors.push(loc + '.pathPattern 非法');
      }
      var hostCheckOk = checkStringArray(rule.hosts, loc + '.hosts', { minItems: 1, maxItems: 12, minLength: 4, maxLength: 253, pattern: DOMAIN_RE }, errors, function (h, hLoc, errs) {
        if (Array.isArray(allowedDomains) && !allowedDomains.some(function (d) { return hostMatchesDomain(h, d); })) {
          errs.push(hLoc + ' 主机不在 allowedDomains 内: ' + clip(h, 80));
          return false;
        }
        return true;
      });
      if (typeof rule.pathPattern === 'string') {
        var matchedSpecIndex = -1;
        for (var si = 0; si < spec.detailRules.length; si++) {
          var sr = spec.detailRules[si];
          if (sr.pathPattern !== rule.pathPattern) continue;
          if (typeof rule.exact === 'boolean' && sr.exact === true && rule.exact === false) {
            errors.push(loc + '.exact 不可放宽内核精确主机规则');
            continue;
          }
          if (Array.isArray(rule.hosts) && rule.hosts.every(function (h) { return sr.hosts.indexOf(h) !== -1; })) {
            matchedSpecIndex = si;
            break;
          }
        }
        if (matchedSpecIndex === -1) {
          var patternKnown = spec.detailRules.some(function (sr) { return sr.pathPattern === rule.pathPattern; });
          if (!patternKnown) errors.push(loc + '.pathPattern 不在内核白名单（禁止任意正则）: ' + clip(rule.pathPattern, 80));
          else errors.push(loc + ' 主机/exact 越界（仅允许内核详情规则收窄）');
        } else if (hostCheckOk && Array.isArray(rule.hosts)) {
          var ruleKey = (rule.exact === true ? 'T' : 'F') + '|' + rule.pathPattern + '|' + rule.hosts.slice().sort().join(',');
          if (seenRules[ruleKey]) errors.push(loc + ' 与已有详情规则重复');
          seenRules[ruleKey] = true;
        }
      }
    }
  }

  function checkHostList(value, loc, kernelList, errors, minItems, maxItems) {
    return checkStringArray(value, loc, { minItems: minItems, maxItems: maxItems, minLength: 4, maxLength: 253, pattern: DOMAIN_RE }, errors, function (h, hLoc, errs) {
      if (kernelList.indexOf(h) === -1) {
        errs.push(hLoc + ' 主机越界（仅允许内核固定主机收窄）: ' + clip(h, 80));
        return false;
      }
      return true;
    });
  }

  function checkPatternExact(value, loc, kernelPattern, errors) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 256) {
      errors.push(loc + ' 非法');
      return;
    }
    if (value !== kernelPattern) {
      errors.push(loc + ' 不在内核白名单（禁止任意正则）: ' + clip(value, 80));
    }
  }

  function validateClickableLabels(value, loc, approved, minItems, maxItems, errors) {
    return checkStringArray(value, loc, { minItems: minItems, maxItems: maxItems, minLength: 1, maxLength: 24 }, errors, function (label, itemLoc, errs) {
      if (!safeLiteralText(label, 1, 24)) {
        errs.push(itemLoc + ' 只读标签格式非法（禁止控制字符/首尾空白）');
        return false;
      }
      if (isDangerousLabel(label)) {
        errs.push(itemLoc + ' 检测到危险控件标签: ' + clip(label, 24));
        return false;
      }
      var norm = compact(label);
      if (!approved.some(function (a) { return compact(a) === norm; })) {
        errs.push(itemLoc + ' 不在内核只读动作白名单内: ' + clip(label, 24));
        return false;
      }
      return true;
    });
  }

  function isPureHanPhrase(value, min, max) {
    return typeof value === 'string' && value.length >= min && value.length <= max && PURE_HAN_RE.test(value);
  }

  function hasForbiddenExtractWord(text) {
    var s = String(text == null ? '' : text);
    var compacted = s.replace(/\s+/g, '');
    return DANGEROUS_EXTRACT_WORD_RE.test(s) || DANGEROUS_EXTRACT_WORD_RE.test(compacted);
  }

  function hasBaselinePrefix(value, baseline) {
    if (!Array.isArray(value) || !Array.isArray(baseline) || value.length < baseline.length) return false;
    for (var i = 0; i < baseline.length; i++) {
      if (value[i] !== baseline[i]) return false;
    }
    return true;
  }

  function isBaselineSubset(value, baseline) {
    if (!Array.isArray(value) || !Array.isArray(baseline)) return false;
    for (var i = 0; i < value.length; i++) {
      if (baseline.indexOf(value[i]) === -1) return false;
    }
    return true;
  }

  function validateSafeActionLabels(value, baseline, errors, strictPrefix) {
    if (!Array.isArray(value)) {
      errors.push('driver.safeActionLabels 应为 array');
      return false;
    }
    var ok = validateClickableLabels(value, 'driver.safeActionLabels', APPROVED_ACTION_LABELS, 1, 20, errors);
    if (!ok) return false;
    if (strictPrefix) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push('driver.safeActionLabels 必须保留内置原数组前缀');
        ok = false;
      }
      for (var si = baseline.length; si < value.length; si++) {
        if (SAFE_DETAIL_LABELS.indexOf(value[si]) === -1) {
          errors.push('driver.safeActionLabels 只允许追加内核 SAFE_DETAIL_LABELS: ' + clip(value[si], 24));
          ok = false;
        }
      }
      return ok;
    }
    if (value.length > baseline.length) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push('driver.safeActionLabels 必须保留内置原数组前缀');
        ok = false;
      }
      for (var i = baseline.length; i < value.length; i++) {
        if (SAFE_DETAIL_LABELS.indexOf(value[i]) === -1) {
          errors.push('driver.safeActionLabels 只允许追加内核 SAFE_DETAIL_LABELS: ' + clip(value[i], 24));
          ok = false;
        }
      }
    } else if (value.length === baseline.length && baseline.length > 0) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push('driver.safeActionLabels 必须保留内置原数组前缀');
        ok = false;
      }
    } else if (!isBaselineSubset(value, baseline)) {
      errors.push('driver.safeActionLabels 仅允许沿用内置原数组中的只读标签');
      ok = false;
    }
    return ok;
  }

  function validateSelectorHints(value, spec, errors, strictPrefix) {
    var baseline = spec && spec.cardHints && Array.isArray(spec.cardHints.selectorHints)
      ? spec.cardHints.selectorHints : [];
    var ok = checkStringArray(value, 'driver.cardHints.selectorHints', { maxItems: 12, minLength: 1, maxLength: 64 }, errors, function (sel, loc, errs) {
      if (!isSafeSelectorHint(sel)) {
        errs.push(loc + ' CSS 选择器提示不在安全白名单子集内: ' + clip(sel, 64));
        return false;
      }
      return true;
    });
    if (!ok) return false;
    var checkAppended = function () {
      for (var ai = baseline.length; ai < value.length; ai++) {
        var sel = value[ai];
        if (!SIMPLE_APPEND_SELECTOR_RE.test(sel) || sel.length > 64) {
          errors.push('driver.cardHints.selectorHints 只允许追加简单 .class/#id 选择器: ' + clip(sel, 64));
          ok = false;
        }
      }
    };
    if (strictPrefix) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push('driver.cardHints.selectorHints 必须保留内置原数组前缀');
        ok = false;
      }
      checkAppended();
      return ok;
    }
    if (value.length > baseline.length) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push('driver.cardHints.selectorHints 必须保留内置原数组前缀');
        ok = false;
      }
      checkAppended();
    } else if (value.length === baseline.length && baseline.length > 0) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push('driver.cardHints.selectorHints 必须保留内置原数组前缀');
        ok = false;
      }
    } else if (!isBaselineSubset(value, baseline)) {
      errors.push('driver.cardHints.selectorHints 仅允许沿用内置原数组选择器');
      ok = false;
    }
    return ok;
  }

  function validateExtractPhraseArray(value, loc, options, errors) {
    var opts = options || {};
    if (!Array.isArray(value)) {
      errors.push(loc + ' 应为 array');
      return false;
    }
    var baseline = Array.isArray(opts.baseline) ? opts.baseline : [];
    var itemCheck = function (w, itemLoc, errs) {
      if (!isPureHanPhrase(w, 2, 24)) {
        errs.push(itemLoc + ' 必须为 2-24 个纯汉字短语');
        return false;
      }
      if (baseline.indexOf(w) === -1 && DANGEROUS_APPENDED_WORD_RE.test(w)) {
        errs.push(itemLoc + ' 检测到危险/敏感词');
        return false;
      }
      return true;
    };
    var ok = checkStringArray(value, loc, { maxItems: opts.maxItems, minLength: 2, maxLength: 24 }, errors, itemCheck);
    if (!ok) return false;
    if (opts.strictPrefix) {
      if (baseline.length > 0 && !hasBaselinePrefix(value, baseline)) {
        errors.push(loc + ' 必须保留内置原数组前缀');
        ok = false;
      }
      return ok;
    }
    if (value.length > baseline.length) {
      if (!hasBaselinePrefix(value, baseline)) {
        errors.push(loc + ' 必须保留内置原数组前缀后追加');
        ok = false;
      }
    } else if (opts.strictPrefixWhenShorter) {
      if (value.length === baseline.length) {
        if (baseline.length > 0 && !hasBaselinePrefix(value, baseline)) {
          errors.push(loc + ' 必须保留内置原数组前缀');
          ok = false;
        }
      } else if (!isBaselineSubset(value, baseline)) {
        errors.push(loc + ' 仅允许沿用内置原数组词条');
        ok = false;
      }
    }
    return ok;
  }

  function validateNewExtractLabels(value, loc, options, errors) {
    var opts = options || {};
    if (!Array.isArray(value)) {
      errors.push(loc + ' 应为 array');
      return false;
    }
    var itemCheck = function (phrase, itemLoc, errs) {
      if (!isPureHanPhrase(phrase, 2, 16)) {
        errs.push(itemLoc + ' 必须为 2-16 个纯汉字短语');
        return false;
      }
      if (hasForbiddenExtractWord(phrase)) {
        errs.push(itemLoc + ' 检测到危险/敏感词');
        return false;
      }
      if (opts.mode === 'suffix') {
        var matched = false;
        var suffixes = opts.suffixes || [];
        for (var i = 0; i < suffixes.length; i++) {
          var suffix = suffixes[i];
          if (phrase.length >= suffix.length && phrase.slice(phrase.length - suffix.length) === suffix) {
            matched = true;
            break;
          }
        }
        if (!matched) {
          errs.push(itemLoc + ' 必须以' + (opts.suffixLabel || '允许的') + '后缀结尾');
          return false;
        }
      } else if (opts.mode === 'groups') {
        var groups = opts.requiredGroups || [];
        for (var g = 0; g < groups.length; g++) {
          var hasOne = false;
          for (var w = 0; w < groups[g].length; w++) {
            if (phrase.indexOf(groups[g][w]) !== -1) { hasOne = true; break; }
          }
          if (!hasOne) {
            errs.push(itemLoc + ' 缺少明确空单语义关键词');
            return false;
          }
        }
      }
      return true;
    };
    return checkStringArray(value, loc, { maxItems: 12, minLength: 2, maxLength: 16 }, errors, itemCheck);
  }

  function validateOptionalSimpleSelectors(value, loc, errors) {
    if (!Array.isArray(value)) {
      errors.push(loc + ' 应为 array');
      return false;
    }
    return checkStringArray(value, loc, { maxItems: 12, minLength: 2, maxLength: 64 }, errors, function (sel, itemLoc, errs) {
      if (!SIMPLE_APPEND_SELECTOR_RE.test(sel) || sel.length > 64) {
        errs.push(itemLoc + ' 只允许简单 .class/#id 选择器: ' + clip(sel, 64));
        return false;
      }
      return true;
    });
  }

  function validateCardHints(hints, spec, errors, strictPrefix) {
    var keys = ['selectorHints', 'singleOrderIdGuard', 'excludeTakeout'];
    if (!checkKeys(hints, 'driver.cardHints', keys, errors, { required: keys })) return;
    validateSelectorHints(hints.selectorHints, spec, errors, strictPrefix);
    if (typeof hints.singleOrderIdGuard !== 'boolean') {
      errors.push('driver.cardHints.singleOrderIdGuard 应为 boolean');
    } else if (hints.singleOrderIdGuard !== true) {
      errors.push('driver.cardHints.singleOrderIdGuard 不可关闭');
    }
    if (typeof hints.excludeTakeout !== 'boolean') {
      errors.push('driver.cardHints.excludeTakeout 应为 boolean');
    } else if (spec.cardHints && spec.cardHints.excludeTakeout === true && hints.excludeTakeout !== true) {
      errors.push('driver.cardHints.excludeTakeout 不可关闭外卖排除');
    }
  }

  function validateDirectLinkConfig(config, spec, errors) {
    var keys = ['preferLogisticsHost', 'orderIdPattern'];
    if (!checkKeys(config, 'driver.directLinkConfig', keys, errors, { required: keys })) return;
    var expected = spec.directLinkConfig;
    if (typeof config.preferLogisticsHost !== 'string' || /[\s\u0000-\u001f\u007f\\]/.test(config.preferLogisticsHost) || config.preferLogisticsHost.length > 128) {
      errors.push('driver.directLinkConfig.preferLogisticsHost 非法');
    } else if (config.preferLogisticsHost !== '' && config.preferLogisticsHost !== expected.preferLogisticsHost) {
      errors.push('driver.directLinkConfig.preferLogisticsHost 不可新增/放宽内核固定物流主机');
    }
    if (typeof config.orderIdPattern !== 'string' || config.orderIdPattern.length > 128) {
      errors.push('driver.directLinkConfig.orderIdPattern 非法');
    } else if (config.orderIdPattern !== expected.orderIdPattern) {
      errors.push('driver.directLinkConfig.orderIdPattern 不在内核白名单（禁止任意正则）: ' + clip(config.orderIdPattern, 80));
    }
  }

  function validateWindowOpenConfig(config, driver, spec, errors) {
    var keys = [
      'singleEligibleOnly', 'allowOneShotNavigation', 'navigationTtlMs',
      'allowedExtraQueryParams', 'clickLabel'
    ];
    if (!checkKeys(config, 'driver.windowOpenConfig', keys, errors, { required: keys })) return;
    var expected = spec.windowOpenConfig;
    if (typeof config.singleEligibleOnly !== 'boolean') errors.push('driver.windowOpenConfig.singleEligibleOnly 应为 boolean');
    else if (expected.singleEligibleOnly === true && config.singleEligibleOnly !== true) {
      errors.push('driver.windowOpenConfig.singleEligibleOnly 不可关闭单合格订单限制');
    }
    if (typeof config.allowOneShotNavigation !== 'boolean') errors.push('driver.windowOpenConfig.allowOneShotNavigation 应为 boolean');
    if (!isInteger(config.navigationTtlMs) || config.navigationTtlMs < 1000) {
      errors.push('driver.windowOpenConfig.navigationTtlMs 必须为 1000..' + expected.navigationTtlMs + ' 的整数');
    } else if (config.navigationTtlMs > expected.navigationTtlMs) {
      errors.push('driver.windowOpenConfig.navigationTtlMs 不能超过内核上限 ' + expected.navigationTtlMs + '（仅允许收窄）');
    }
    checkStringArray(config.allowedExtraQueryParams, 'driver.windowOpenConfig.allowedExtraQueryParams', { maxItems: 4, minLength: 1, maxLength: 32, pattern: EXTRA_PARAM_RE }, errors, function (p, loc, errs) {
      if (expected.allowedExtraQueryParams.indexOf(p) === -1) {
        errs.push(loc + ' 额外查询参数越界（仅允许内核固定参数收窄）: ' + clip(p, 32));
        return false;
      }
      return true;
    });
    var clickOk = false;
    if (typeof config.clickLabel !== 'string' || !safeLiteralText(config.clickLabel, 1, 24)) {
      errors.push('driver.windowOpenConfig.clickLabel 非法');
    } else if (isDangerousLabel(config.clickLabel)) {
      errors.push('driver.windowOpenConfig.clickLabel 检测到危险控件标签: ' + clip(config.clickLabel, 24));
    } else if (!APPROVED_ACTION_LABELS.some(function (a) { return compact(a) === compact(config.clickLabel); })) {
      errors.push('driver.windowOpenConfig.clickLabel 不在内核只读动作白名单内');
    } else if (typeof config.clickLabel === 'string' && config.clickLabel !== expected.clickLabel) {
      // 只允许内核固定“订单详情”特殊捕获标签；避免把普通物流标签接入 window.open 捕获。
      errors.push('driver.windowOpenConfig.clickLabel 必须保持内核固定值: ' + expected.clickLabel);
    } else {
      clickOk = true;
    }
    if (clickOk && Array.isArray(driver.safeActionLabels)) {
      var inActions = driver.safeActionLabels.some(function (a) { return compact(a) === compact(config.clickLabel); });
      if (!inActions) errors.push('driver.windowOpenConfig.clickLabel 必须包含在 safeActionLabels 中');
    }
  }

  function validateSpaModalConfig(config, spec, errors) {
    var keys = ['secondaryMenuLabels', 'needsListReloadAfterFollow', 'closeAfterRead'];
    if (!checkKeys(config, 'driver.spaModalConfig', keys, errors, { required: keys })) return;
    checkStringArray(config.secondaryMenuLabels, 'driver.spaModalConfig.secondaryMenuLabels', { maxItems: 6, minLength: 1, maxLength: 16 }, errors, function (label, loc, errs) {
      if (!safeLiteralText(label, 1, 16)) {
        errs.push(loc + ' 二级菜单标签格式非法');
        return false;
      }
      if (isDangerousLabel(label)) {
        errs.push(loc + ' 检测到危险控件标签: ' + clip(label, 16));
        return false;
      }
      var norm = compact(label);
      if (!APPROVED_SECONDARY_MENU_LABELS.some(function (a) { return compact(a) === norm; })) {
        errs.push(loc + ' 二级菜单标签不在内核只读白名单内: ' + clip(label, 16));
        return false;
      }
      return true;
    });
    if (typeof config.needsListReloadAfterFollow !== 'boolean') {
      errors.push('driver.spaModalConfig.needsListReloadAfterFollow 应为 boolean');
    }
    if (typeof config.closeAfterRead !== 'boolean') {
      errors.push('driver.spaModalConfig.closeAfterRead 应为 boolean');
    }
  }

  function deepClone(value) {
    if (Array.isArray(value)) return value.map(deepClone);
    if (isPlainObject(value)) {
      var out = {};
      var keys = Object.keys(value);
      for (var i = 0; i < keys.length; i++) out[keys[i]] = deepClone(value[keys[i]]);
      return out;
    }
    return value;
  }

  function getBuiltinSpec(id) {
    if (!hasOwn(SPECS, id)) return null;
    return deepClone(SPECS[id]);
  }

  // 返回内核详情规则索引，用于把模块规则绑定到 sync-core 既有正则对象（绝不编译模块正则）。
  function resolveDetailRuleIndex(id, rule) {
    var spec = hasOwn(SPECS, id) ? SPECS[id] : null;
    if (!spec || !isPlainObject(rule) || typeof rule.pathPattern !== 'string' || !Array.isArray(rule.hosts)) return -1;
    for (var i = 0; i < spec.detailRules.length; i++) {
      var sr = spec.detailRules[i];
      if (sr.pathPattern !== rule.pathPattern) continue;
      if (sr.exact === true && rule.exact === false) continue;
      if (!rule.hosts.every(function (h) { return sr.hosts.indexOf(h) !== -1; })) continue;
      return i;
    }
    return -1;
  }

  function validateBundle(bundle) {
    var errors = [];
    var modules = {};
    var rejected = {};
    var moduleErrors = {};
    if (!isPlainObject(bundle)) {
      return { valid: false, errors: ['$ 应为 object'], modules: modules, rejected: rejected, moduleErrors: moduleErrors };
    }
    var keys = ['schemaVersion', 'source', 'modules'];
    checkKeys(bundle, '$', keys, errors, { required: keys });
    if (bundle.schemaVersion !== SCHEMA_VERSION) errors.push('schemaVersion 必须等于 ' + JSON.stringify(SCHEMA_VERSION));
    if (bundle.source !== SOURCE_ANDROID_ASSETS) errors.push('source 必须为 android-assets（仅支持 Android 内置资产）');
    if (!isPlainObject(bundle.modules)) {
      errors.push('modules 应为 object');
      return { valid: false, errors: errors, modules: modules, rejected: rejected, moduleErrors: moduleErrors };
    }
    var modKeys = Object.keys(bundle.modules);
    for (var i = 0; i < modKeys.length; i++) {
      var key = modKeys[i];
      if (BUILTIN_IDS.indexOf(key) === -1) {
        errors.push('modules 存在未知平台槽位: ' + key);
        rejected[key] = ['未知内置槽位'];
        continue;
      }
      var res = validateModule(bundle.modules[key], { expectedId: key });
      moduleErrors[key] = res.errors.slice();
      if (res.valid) modules[key] = bundle.modules[key];
      else rejected[key] = res.errors.slice();
    }
    return {
      valid: errors.length === 0 && Object.keys(rejected).length === 0,
      errors: errors,
      modules: modules,
      rejected: rejected,
      moduleErrors: moduleErrors
    };
  }

  function parseBuiltinBundleText(text) {
    var parsed = parseStrictJson(text, { maxChars: MAX_INPUT_CHARS });
    if (!parsed.ok) {
      return { valid: false, errors: ['JSON 解析失败: ' + parsed.error], modules: {}, rejected: {}, moduleErrors: {}, parseError: parsed.error };
    }
    return validateBundle(parsed.value);
  }

  function validateModuleText(text, options) {
    var opts = options || {};
    var maxChars = opts.maxChars || MAX_MODULE_CHARS;
    var parsed = parseStrictJson(text, { maxChars: maxChars });
    if (!parsed.ok) {
      return {
        valid: false, ok: false, id: '',
        errors: ['JSON 解析失败: ' + parsed.error],
        parseError: parsed.error
      };
    }
    return validateModule(parsed.value, opts);
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    SOURCE_ANDROID_ASSETS: SOURCE_ANDROID_ASSETS,
    BUILTIN_IDS: BUILTIN_IDS.slice(),
    MAX_MODULE_CHARS: MAX_MODULE_CHARS,
    MAX_INPUT_CHARS: MAX_INPUT_CHARS,
    SAFE_DETAIL_LABELS: SAFE_DETAIL_LABELS.slice(),
    SAFE_CLOSE_LABELS: SAFE_CLOSE_LABELS.slice(),
    APPROVED_ACTION_LABELS: APPROVED_ACTION_LABELS.slice(),
    APPROVED_CLOSE_LABELS: APPROVED_CLOSE_LABELS.slice(),
    APPROVED_SECONDARY_MENU_LABELS: APPROVED_SECONDARY_MENU_LABELS.slice(),
    WAYBILL_LABEL_SUFFIXES: WAYBILL_LABEL_SUFFIXES.slice(),
    CARRIER_LABEL_SUFFIXES: CARRIER_LABEL_SUFFIXES.slice(),
    DANGEROUS_ACTION_RE: DANGEROUS_ACTION_RE,
    parseStrictJson: parseStrictJson,
    isPlainObject: isPlainObject,
    isDangerousLabel: isDangerousLabel,
    isSafeSelectorHint: isSafeSelectorHint,
    hostMatchesDomain: hostMatchesDomain,
    getBuiltinSpec: getBuiltinSpec,
    resolveDetailRuleIndex: resolveDetailRuleIndex,
    validateModule: validateModule,
    validateModuleText: validateModuleText,
    validateBundle: validateBundle,
    parseBuiltinBundleText: parseBuiltinBundleText
  };
});
