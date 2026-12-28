/*
 * 齐取安卓可行性验证原型 · 页面内检查编排（仅本地内存）
 *
 * 依赖（由构建流程原样放在 assets 根目录，并由 MainActivity 注入）：
 *   sync-core.js / debug-core.js / site-driver.js
 *
 * 本文件不发起任何网络请求，不读写存储，不打印日志，不导入导出数据。
 * 结果只返回给本应用的 WebView evaluateJavascript 轮询，由原生界面在本地展示；
 * 订单原文、订单号、完整运单号、手机号、链接（除内部导航所需外）不进入结果。
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquPilot = api;
    root.__qiquPilot = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var VERSION = '1.0.0';
  var PLATFORM_IDS = ['taobao', 'jd', 'pdd'];
  var PLATFORM_LABELS = { taobao: '淘宝', jd: '京东', pdd: '拼多多' };
  var MAX_UI_PACKAGES = 5;
  var MAX_EVENTS = 40;
  var JOB_HISTORY_LIMIT = 12;

  var jobs = {};
  var jobSeq = 0;
  var epoch = 0;

  /* ------------------------------ 基础工具 ------------------------------ */

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function validPlatform(platform) {
    return typeof platform === 'string' && PLATFORM_IDS.indexOf(platform) !== -1;
  }

  function nowMs() {
    return Date.now();
  }

  function clampInt(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return min;
    n = Math.floor(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function getLibs() {
    var sc = root.QiquSyncCore || null;
    var dc = root.QiquDebugCore || null;
    var sd = root.QiquSiteDriver || null;
    return { sc: sc, dc: dc, sd: sd };
  }

  function libsReady() {
    var l = getLibs();
    return !!(l.sc && l.dc && l.sd);
  }

  function effectiveDriverConfig(platform) {
    var l = getLibs();
    if (l.sc && typeof l.sc.getEffectiveDriverConfig === 'function') {
      return l.sc.getEffectiveDriverConfig(platform) || null;
    }
    return null;
  }

  function effectiveMaxTargets(platform) {
    var cfg = effectiveDriverConfig(platform);
    var limit = cfg && typeof cfg.maxTargets === 'number' ? cfg.maxTargets : MAX_DETAIL_TARGETS;
    if (!isFinite(limit)) return MAX_DETAIL_TARGETS;
    limit = Math.floor(limit);
    if (limit < 1) return 1;
    if (limit > MAX_DETAIL_TARGETS) return MAX_DETAIL_TARGETS;
    return limit;
  }

  function effectiveScope(platform, explicit) {
    if (explicit === 'current' || explicit === 'history') return explicit;
    var cfg = effectiveDriverConfig(platform);
    if (cfg && cfg.active && (cfg.scopeFilter === 'current' || cfg.scopeFilter === 'history')) {
      return cfg.scopeFilter;
    }
    return '';
  }

  function cleanLite(value) {
    var s = String(value == null ? '' : value);
    return s
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function oneLineLite(value) {
    return cleanLite(value).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function safeUiField(value, max) {
    var l = getLibs();
    var s = l.sc && typeof l.sc.oneLine === 'function' ? l.sc.oneLine(String(value == null ? '' : value)) : oneLineLite(value);
    s = s.replace(/https?:\/\/\S+/gi, ' ');
    s = s.replace(/javascript:\S+/gi, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (max > 0 && s.length > max) s = s.slice(0, max).trim();
    return s;
  }

  function safeOrderLabel(value) {
    var s = oneLineLite(value);
    // 仅允许短小的状态标签；去掉换行和尖括号，避免影响本地界面文本排版。
    s = s.replace(/[<>]/g, '').slice(0, 24).trim();
    return s;
  }

  function isCancelled(capturedEpoch) {
    return capturedEpoch !== epoch;
  }

  function stoppedResult(kind, platform) {
    if (kind === 'listScan') {
      return listResult(platform, 'stopped', { reason: 'STOPPED' });
    }
    var out = detailBase(platform);
    out.state = 'stopped';
    out.reason = 'STOPPED';
    return out;
  }

  /* ------------------------------ 结果模型 ------------------------------ */

  var MAX_DETAIL_TARGETS = 5;
  var JD_TARGET_NORMAL_ID_RE = /(?:订单编号|订单号|交易编号|交易号|订单ID)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,32})/gi;
  var JD_TARGET_SUB_ID_RE = /(?:子订单编号|子订单号|子单号)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,32})/gi;

  function safeTargetReason(value) {
    var s = typeof value === 'string' ? value.trim() : '';
    if (!s) return '';
    return /^[A-Z0-9_=,;:\-]{1,320}$/.test(s) ? s : 'DIAGNOSTIC_UNAVAILABLE';
  }

  function normalizeDetailTargets(list, platform) {
    var out = [];
    var seen = {};
    var maxTargets = effectiveMaxTargets(platform);
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length && out.length < maxTargets; i++) {
      var item = list[i] || {};
      if (typeof item.url !== 'string') continue;
      var url = item.url.trim();
      if (!url || seen[url]) continue;
      if (platform && validPlatform(platform) && !trustedDetailUrl(platform, url, '')) continue;
      seen[url] = true;
      out.push({ url: url, label: safeOrderLabel(item.label) || '订单详情' });
    }
    return out;
  }

  function normalizeSpaTargets(list, platform) {
    var out = [];
    var seen = {};
    var maxTargets = effectiveMaxTargets(platform);
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length && out.length < maxTargets; i++) {
      var item = list[i] || {};
      var token = typeof item.token === 'string' ? item.token.trim() : '';
      if (!/^[A-Za-z0-9_-]{1,48}$/.test(token)) continue;
      if (seen[token]) continue;
      var entryMode = item.entryMode === 'pddMore' ? 'pddMore' : '';
      var cardKey = typeof item.cardKey === 'string' ? item.cardKey.trim() : '';
      if (!/^[A-Za-z0-9:_-]{1,48}$/.test(cardKey)) cardKey = '';
      seen[token] = true;
      out.push({
        token: token,
        label: safeOrderLabel(item.label) || '物流详情',
        entryMode: entryMode,
        cardKey: cardKey
      });
    }
    return out;
  }

  function listResult(platform, state, extra) {
    var out = {
      kind: 'listScan',
      platform: platform,
      state: state || 'error',
      reason: '',
      orderCount: 0,
      eligibleCount: 0,
      completedCount: 0,
      excludedCount: 0,
      autoDetailUrl: '',
      autoOrderStatusLabel: '',
      detailTargets: [],
      spaTargets: [],
      targetReason: ''
    };
    if (extra && typeof extra === 'object') {
      if (typeof extra.reason === 'string') out.reason = extra.reason;
      if (typeof extra.autoDetailUrl === 'string') out.autoDetailUrl = extra.autoDetailUrl;
      if (typeof extra.autoOrderStatusLabel === 'string') out.autoOrderStatusLabel = extra.autoOrderStatusLabel;
      out.orderCount = clampInt(extra.orderCount, 0, 9999);
      out.eligibleCount = clampInt(extra.eligibleCount, 0, 9999);
      out.completedCount = clampInt(extra.completedCount, 0, 9999);
      out.excludedCount = clampInt(extra.excludedCount, 0, 9999);
      if (Array.isArray(extra.detailTargets)) out.detailTargets = normalizeDetailTargets(extra.detailTargets, platform);
      if (Array.isArray(extra.spaTargets)) out.spaTargets = normalizeSpaTargets(extra.spaTargets, platform);
      if (typeof extra.targetReason === 'string') out.targetReason = safeTargetReason(extra.targetReason);
      if (out.detailTargets.length && !out.autoDetailUrl) {
        out.autoDetailUrl = out.detailTargets[0].url;
        if (!out.autoOrderStatusLabel) out.autoOrderStatusLabel = out.detailTargets[0].label;
      }
    }
    return out;
  }

  function detailBase(platform) {
    return {
      kind: 'detailScan',
      platform: platform,
      state: 'error',
      reason: '',
      outcome: '',
      followUrl: '',
      orderStatusLabel: '',
      packageCount: 0,
      shown: 0,
      packages: []
    };
  }

  /* ------------------------------ 物流文本解析适配 ------------------------------ */
  /* debug-core.js 期望一个 core 适配器提供解析函数；这里用只读正则与
   * site-driver 已导出的 identifiersInText 补齐最小实现，不改动三份原脚本。 */

  var TS_RE = /20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}(?:\s*日)?(?:[T\s]+\d{1,2}\s*[:时]\s*\d{1,2}(?:\s*[:分]\s*\d{1,2})?\s*秒?)?/;

  var STATUS_WORDS = [
    '签收成功', '已签收', '已妥投', '已代收', '已取件', '已取走',
    '待取件', '待签收', '正在派送', '派送中', '派件中', '快递员派送中',
    '已揽收', '已揽件', '已发货', '已发出', '已出库',
    '正在运输', '运输中', '已中转', '已到达', '已离开', '已发往',
    '已投递', '已入库', '已上架', '已入柜', '已投柜', '已送达',
    '待发货', '等待发货', '未发货', '准备发货'
  ];
  var STATUS_RE = new RegExp(STATUS_WORDS.join('|'));
  var TRACE_TRANSIT_VERB_RE = /(?:正在运输|运输中|干线运输|航空运输|陆运中?|运送中|正在运送|已中转|中转|正在转运|转运中?|已离开|离开|已发往|正发往|正在发往|准备发往|发往|正送往|准备送往|送往|运往|分拣完成|完成分拣|正在分拣|分拣|验货完成|完成验货|已装车|装车完成|装车|封车|已发车|发车|发货完成|完成发货|已从[^\n]{1,24}发出|从[^\n]{1,24}发出|已到达|到达|已抵达|抵达)/;
  var TRACE_EVENT_RE = new RegExp('(?:' + STATUS_RE.source + '|' + TRACE_TRANSIT_VERB_RE.source + '|已揽收|已揽件|揽收|揽件|正在为您派送|派送中|正在派送|派件中|派送|投递|待取件|已签收|签收成功|已妥投|已代收|已入柜|已投柜|已入库|已上架|已到站|已出库|完成出库|已发货|已发出)');
  var TRACE_NOISE_LINE_RE = /(?:下单时间|付款时间|支付时间|成交时间|提交订单|付款成功|支付成功|订单已提交|预计[^\n]{0,16}(?:送达|到达|派送|签收|发货|出库)|承诺[^\n]{0,16}(?:送达|到达)|最晚[^\n]{0,16}(?:发货|送达)|实付款?|订单金额|应付总额)/;
  var PICKUP_FACILITY_RE = /(?:菜鸟驿站|快递驿站|驿站|快递柜|丰巢|自提柜|代收点|快递超市|快递服务站|便民服务站|综合服务中心|包裹服务中心|取件码|取货码|请及时取件|凭取件码|待取件)/;

  var PICKUP_LABEL_SRC = '取件点|取货点|取件位置|取件地址|自提点|自提地址|取件网点|取货网点|代收点|代收地址|驿站名称|快递柜名称|驿站地址|快递柜地址|自提柜地址|丰巢地址';
  var PICKUP_LABEL_LINE_RE = new RegExp('^(?:' + PICKUP_LABEL_SRC + ')\\s*(?:[:：]\\s*|\\s+)?(.*)$');
  var PICKUP_INLINE_RE = new RegExp('(?:' + PICKUP_LABEL_SRC + ')\\s*(?:[:：]\\s*|\\s+)([^\\n]{2,100})');
  var PICKUP_BRAND_RE = /(?:菜鸟驿站|快递驿站|驿站|快递柜|丰巢|自提柜|代收点|快递超市|快递服务站|便民服务站|综合服务中心|包裹服务中心)/;

  var CARRIER_RULES = [
    { re: /京东物流|京东快递|京东快运/, name: '京东物流' },
    { re: /顺丰速运|顺丰快递|顺丰速递|顺丰/, name: '顺丰速运' },
    { re: /韵达快递|韵达速递|韵达快运|韵达/, name: '韵达速递' },
    { re: /中通快递|中通速递|中通快运|中通/, name: '中通快递' },
    { re: /圆通速递|圆通快递|圆通/, name: '圆通速递' },
    { re: /申通快递|申通速递|申通/, name: '申通快递' },
    { re: /极兔速递|极兔快递|极兔/, name: '极兔速递' },
    { re: /中国邮政EMS|EMS特快专递|邮政特快专递|邮政EMS|EMS/, name: 'EMS' },
    { re: /邮政快递包裹|邮政包裹|中国邮政|邮政/, name: '中国邮政' },
    { re: /德邦快递|德邦物流|德邦/, name: '德邦快递' },
    { re: /菜鸟速递|菜鸟直送|丹鸟/, name: '菜鸟速递' },
    { re: /丰网速运|丰网/, name: '丰网速运' },
    { re: /百世快递|百世快运|百世汇通|百世/, name: '百世快递' },
    { re: /宅急送/, name: '宅急送' },
    { re: /跨越速运|跨越/, name: '跨越速运' },
    { re: /安能物流|安能/, name: '安能物流' },
    { re: /优速快递|优速物流|优速/, name: '优速快递' },
    { re: /天天快递/, name: '天天快递' },
    { re: /递四方|4PX/i, name: '递四方' },
    { re: /顺心捷达/, name: '顺心捷达' },
    { re: /信丰物流|信丰/, name: '信丰物流' },
    { re: /壹米滴答/, name: '壹米滴答' },
    { re: /中铁快运/, name: '中铁快运' }
  ];

  function driverIdentifiers(text, platform) {
    var l = getLibs();
    try {
      if (l.sd && l.sd._internals && typeof l.sd._internals.identifiersInText === 'function') {
        var opts = { historyMode: true };
        if (typeof platform === 'string' && platform) opts.platform = platform;
        var r = l.sd._internals.identifiersInText(String(text || ''), opts);
        return {
          waybills: r && Array.isArray(r.waybills) ? r.waybills : [],
          codes: r && Array.isArray(r.codes) ? r.codes : []
        };
      }
    } catch (e) { /* 失败时返回空标识，由上层显示固定失败占位 */ }
    return { waybills: [], codes: [] };
  }

  function validateTrackingNo(raw) {
    var t = String(raw == null ? '' : raw).replace(/[ \t-]+/g, '').toUpperCase();
    if (!/^[A-Z0-9]{8,24}$/.test(t)) return '';
    if (/^0+$/.test(t)) return '';
    var digits = t.replace(/[^0-9]/g, '');
    if (digits.length < 6) return '';
    if (/^(?:86)?1[3-9]\d{9}$/.test(t)) return '';
    if (/^(?:400|800)\d{7}$/.test(t)) return '';
    if (/^[0-9]+$/.test(t)) {
      if (t.length < 10 || t.length > 20) return '';
      if (t.charAt(0) === '0') return '';
      return t;
    }
    return digits.length >= 8 ? t : '';
  }

  function isValidPickupCode(rawToken) {
    var t = String(rawToken == null ? '' : rawToken).replace(/[\s\u3000]+/g, '').toUpperCase();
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

  var CARRIER_PROMO_NOISE_RE = /(?:顺丰|京东|韵达|中通|圆通|申通|极兔|邮政|德邦|菜鸟|丰网|百世|跨越|安能|优速|天天|EMS)(?:包邮|免邮|直发|秒发|发货|次日达|隔日达|同款|专享|特惠|补贴|特卖|低价|领现金|立减|满减|券后|拼单|团购)/gi;
  var CARRIER_ALIAS_SRC = '京东物流|京东快递|京东快运|顺丰速运|顺丰快递|顺丰速递|顺丰|韵达快递|韵达速递|韵达快运|韵达|中通快递|中通速递|中通快运|中通|圆通速递|圆通快递|圆通|申通快递|申通速递|申通|极兔速递|极兔快递|极兔|中国邮政EMS|EMS特快专递|邮政特快专递|邮政标准快递|邮政EMS|EMS|邮政快递包裹|邮政包裹|中国邮政|邮政|德邦快递|德邦物流|德邦|菜鸟速递|菜鸟直送|丹鸟|丰网速运|丰网|百世快递|百世快运|百世汇通|百世|宅急送|跨越速运|跨越|安能物流|安能|优速快递|优速物流|优速|天天快递|递四方|4PX|顺心捷达|信丰物流|信丰|壹米滴答|中铁快运';
  var CARRIER_PAIRED_WAYBILL_RE = new RegExp('(' + CARRIER_ALIAS_SRC + ')(?:[ \\t\\u3000\\u00a0]*\\n?[ \\t\\u3000\\u00a0]*(?:(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号|单号)[ \\t\\u3000\\u00a0]*)?\\n?[ \\t\\u3000\\u00a0]*[:：=]?[ \\t\\u3000\\u00a0]*\\n?[ \\t\\u3000\\u00a0]*)([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{5,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'gi');
  var CARRIER_EXPLICIT_LABEL_RE = /^(?:承运商|承运公司|快递公司|物流公司|物流服务商|承运方)\s*[:：]\s*(.{1,40})$/;
  var CARRIER_STANDALONE_LINE_RE = new RegExp('^(?:' + CARRIER_ALIAS_SRC + ')\\s*[:：]?\\s*$', 'i');
  var CARRIER_CONTEXT_LINE_RE = /(?:运单|快递|物流|揽收|派送|派件|运输|已发货|签收|到达|发往|驿站|快递柜|丰巢)/;

  function inferCarrierFromTrackingNo(trackingNo) {
    var t = String(trackingNo || '').toUpperCase();
    if (/^JD[A-Z0-9]{8,20}$/.test(t)) return '京东物流';
    if (/^SF\d{10,18}$/.test(t)) return '顺丰速运';
    if (/^YT\d{10,18}$/.test(t)) return '圆通速递';
    if (/^JT\d{10,18}$/.test(t)) return '极兔速递';
    if (/^ZTO\d{10,18}$/.test(t)) return '中通快递';
    if (/^STO\d{10,18}$/.test(t)) return '申通快递';
    if (/^DPK\d{10,16}$/.test(t)) return '德邦快递';
    return '';
  }

  function normalizeCarrier(raw) {
    var s = oneLineLite(raw);
    if (!s) return '';
    for (var i = 0; i < CARRIER_RULES.length; i++) {
      if (CARRIER_RULES[i].re.test(s)) return CARRIER_RULES[i].name;
    }
    return s.slice(0, 24);
  }

  function earliestCarrierIn(text) {
    var s = String(text || '');
    var bestName = '';
    var bestIndex = -1;
    var bestLen = 0;
    for (var i = 0; i < CARRIER_RULES.length; i++) {
      var re = CARRIER_RULES[i].re;
      re.lastIndex = 0;
      var m = re.exec(s);
      if (!m) continue;
      if (bestIndex === -1 || m.index < bestIndex || (m.index === bestIndex && m[0].length > bestLen)) {
        bestIndex = m.index;
        bestLen = m[0].length;
        bestName = CARRIER_RULES[i].name;
      }
    }
    return bestName;
  }

  function detectCarrier(rawText, platform) {
    var cleaned = String(rawText || '').replace(/\r\n?/g, '\n').replace(CARRIER_PROMO_NOISE_RE, ' ');
    var l = getLibs();
    if (l.sc && typeof l.sc.stripModuleCarrierPromoNoise === 'function') {
      cleaned = l.sc.stripModuleCarrierPromoNoise(platform, cleaned);
    }
    var lines = cleaned.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = oneLineLite(lines[i]);
      if (!line) continue;
      if (CARRIER_STANDALONE_LINE_RE.test(line) || CARRIER_CONTEXT_LINE_RE.test(line)) {
        var ctxCarrier = earliestCarrierIn(line);
        if (ctxCarrier) return ctxCarrier;
      }
    }
    return earliestCarrierIn(cleaned);
  }

  function resolveCarrierForText(rawText, trackingNo, platform) {
    var text = String(rawText || '');
    var targetNo = String(trackingNo || '').replace(/[ \t-]+/g, '').toUpperCase();
    if (targetNo) {
      var m;
      CARRIER_PAIRED_WAYBILL_RE.lastIndex = 0;
      while ((m = CARRIER_PAIRED_WAYBILL_RE.exec(text)) !== null) {
        var rawTok = String(m[2] || '').trim();
        var compact = rawTok.replace(/[ \t-]+/g, '').toUpperCase();
        var first = (rawTok.split(/[ \t]+/)[0] || '').replace(/[ \t-]+/g, '').toUpperCase();
        if (compact === targetNo || first === targetNo) {
          var paired = normalizeCarrier(m[1]);
          if (paired) return paired;
        }
        if (m.index === CARRIER_PAIRED_WAYBILL_RE.lastIndex) CARRIER_PAIRED_WAYBILL_RE.lastIndex++;
      }
      var wbLabels = moduleExtractLabels(platform, 'waybillLabels');
      if (wbLabels.length) {
        var wbLines = text.replace(/\r\n?/g, '\n').split('\n');
        for (var wi = 0; wi < wbLines.length; wi++) {
          var wLine = oneLineLite(wbLines[wi]);
          if (!wLine) continue;
          var lineCompact = wLine.replace(/[ \t-]+/g, '').toUpperCase();
          if (lineCompact.indexOf(targetNo) === -1) continue;
          for (var wli = 0; wli < wbLabels.length; wli++) {
            var wlIdx = wLine.indexOf(wbLabels[wli]);
            if (wlIdx > 0) {
              var beforeWl = wLine.slice(0, wlIdx);
              var pairedFromModule = earliestCarrierIn(beforeWl);
              if (pairedFromModule) return pairedFromModule;
            }
          }
        }
      }
    }
    var lines = text.replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = oneLineLite(lines[i]);
      if (!line) continue;
      var lm = CARRIER_EXPLICIT_LABEL_RE.exec(line);
      if (lm) {
        var explicit = detectCarrier(lm[1], platform);
        if (explicit) return explicit;
      }
    }
    var carrierLabels = moduleExtractLabels(platform, 'carrierLabels');
    if (carrierLabels.length) {
      var l = getLibs();
      if (l.sc && typeof l.sc.findModuleSuffixLabelMatches === 'function') {
        var cMatches = l.sc.findModuleSuffixLabelMatches(text, carrierLabels);
        for (var cm = 0; cm < cMatches.length; cm++) {
          var match = cMatches[cm];
          if (!match) continue;
          var cVal = String(match.valueText || '');
          var cFromNext = false;
          if (!cVal && match.standalone) {
            for (var li = match.lineIndex + 1; li < lines.length; li++) {
              var cNext = oneLineLite(lines[li]);
              if (!cNext) continue;
              if (/^(?:订单|收货地址|收件地址|收件人|联系电话|手机号?)/.test(cNext)) break;
              cVal = cNext;
              cFromNext = true;
              break;
            }
          }
          if (!cVal) continue;
          if (!cFromNext && !match.hasSeparator && !match.hadSpace) continue;
          cVal = cutAtNextField(cVal, platform).split(/[，,。;；|｜]/)[0];
          var explicitModule = detectCarrier(cVal, platform);
          if (explicitModule) return explicitModule;
        }
      }
    }
    var inferred = inferCarrierFromTrackingNo(targetNo);
    if (inferred) return inferred;
    return detectCarrier(text, platform);
  }

  function pad2(v) {
    var s = String(v == null ? '0' : v);
    return s.length < 2 ? '0' + s : s;
  }

  function formatNormalizedStamp(y, mo, d, hh, mm, ss) {
    var base = String(y) + '-' + pad2(mo) + '-' + pad2(d);
    if (hh == null || hh === '') return base;
    var hm = pad2(hh) + ':' + pad2(mm == null || mm === '' ? '0' : mm);
    if (ss == null || ss === '') return base + ' ' + hm;
    return base + ' ' + hm + ':' + pad2(ss);
  }

  function sortableStamp(time) {
    var m = String(time || '').match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2}))?)?/);
    if (!m) return '';
    return m[1] + pad2(m[2]) + pad2(m[3]) + pad2(m[4] || '0') + pad2(m[5] || '0') + pad2(m[6] || '0');
  }

  function stripTraceWeekdaySuffix(text) {
    return String(text || '').replace(
      /(20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}(?:\s*日)?)\s*(?:[\/／]\s*|[（(]\s*)?(?:周|星期)[一二三四五六日天]\s*[)）]?\s*/g,
      '$1 '
    );
  }

  function splitLineAtEmbeddedTimestamps(rawLine) {
    var line = String(rawLine || '');
    if (!line) return [];
    var out = [];
    var fullRe = /20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}(?:\s*日)?(?:[T\s]+\d{1,2}\s*[:时]\s*\d{1,2}(?:\s*[:分]\s*\d{1,2})?\s*秒?)?/g;
    var fullPos = [];
    var fm;
    while ((fm = fullRe.exec(line)) !== null) {
      fullPos.push(fm.index);
      if (fm.index === fullRe.lastIndex) fullRe.lastIndex++;
    }
    var chunks = [];
    if (fullPos.length >= 2) {
      var prev = 0;
      for (var fi = 1; fi < fullPos.length; fi++) {
        var before = line.slice(prev, fullPos[fi]).trim();
        if (before) chunks.push(before);
        prev = fullPos[fi];
      }
      var last = line.slice(prev).trim();
      if (last) chunks.push(last);
    } else {
      chunks.push(line);
    }
    for (var ci = 0; ci < chunks.length; ci++) {
      var ch = chunks[ci];
      var hmsRe = /(?:^|\s)((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)(?!\d)/g;
      var cuts = [];
      var hm;
      while ((hm = hmsRe.exec(ch)) !== null) {
        var tStart = hm.index + (hm[0].length - hm[1].length);
        if (tStart > 0) {
          var prefix = ch.slice(0, tStart).trim();
          if (prefix && !/(?:20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|(?:^|\s)\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|预计|承诺|最晚|于)$/.test(prefix)) {
            cuts.push(tStart);
          }
        }
        if (hm.index === hmsRe.lastIndex) hmsRe.lastIndex++;
      }
      if (!cuts.length) {
        out.push(ch);
      } else {
        var start = 0;
        for (var ki = 0; ki < cuts.length; ki++) {
          var part = ch.slice(start, cuts[ki]).trim();
          if (part) out.push(part);
          start = cuts[ki];
        }
        var tail = ch.slice(start).trim();
        if (tail) out.push(tail);
      }
    }
    return out;
  }

  function cleanTraceDesc(rest) {
    var s = String(rest || '');
    s = s.replace(/^[\s\-—–:：|,，、【】\[\]()（）]+/, '');
    s = s.replace(/[\s|,，;；【】\[\]]+$/, '');
    return oneLineLite(s);
  }

  function parseLeadingTraceStamp(line, currentDate, anchor) {
    var fullM = /^(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日)?(?:[T\s]+(\d{1,2})\s*[:时]\s*(\d{1,2})(?:\s*[:分]\s*(\d{1,2}))?\s*秒?)?/.exec(line);
    if (fullM) {
      var y = parseInt(fullM[1], 10);
      var mo = parseInt(fullM[2], 10);
      var d = parseInt(fullM[3], 10);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        var normFull = formatNormalizedStamp(y, mo, d, fullM[4], fullM[5], fullM[6]);
        return {
          kind: fullM[4] != null ? 'full_time' : 'date_only',
          date: { y: y, mo: mo, d: d },
          time: normFull,
          rest: line.slice(fullM[0].length)
        };
      }
    }
    var mdM = /^(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\s*日)?[T\s]+(\d{1,2})\s*[:时]\s*(\d{1,2})(?:\s*[:分]\s*(\d{1,2}))?\s*秒?/.exec(line);
    if (mdM) {
      var mMo = parseInt(mdM[1], 10);
      var mD = parseInt(mdM[2], 10);
      if (mMo >= 1 && mMo <= 12 && mD >= 1 && mD <= 31) {
        var refY = (currentDate && currentDate.y) ? currentDate.y : (anchor ? anchor.y : new Date().getFullYear());
        var refMo = (currentDate && currentDate.mo) ? currentDate.mo : (anchor ? anchor.mo : (new Date().getMonth() + 1));
        var resolvedY = refY;
        if (refMo === 12 && mMo === 1) resolvedY = refY + 1;
        else if (refMo === 1 && mMo === 12) resolvedY = refY - 1;
        return {
          kind: 'md_time',
          date: { y: resolvedY, mo: mMo, d: mD },
          time: formatNormalizedStamp(resolvedY, mMo, mD, mdM[3], mdM[4], mdM[5]),
          rest: line.slice(mdM[0].length)
        };
      }
    }
    var relLeadM = /^(今天|昨天|前天)\s*(\d{1,2})\s*[:时]\s*(\d{1,2})(?:\s*[:分]\s*(\d{1,2}))?\s*秒?/.exec(line);
    if (relLeadM) {
      var rlH = parseInt(relLeadM[2], 10);
      var rlM = parseInt(relLeadM[3], 10);
      var rlS = relLeadM[4] != null ? parseInt(relLeadM[4], 10) : 0;
      if (rlH >= 0 && rlH <= 23 && rlM >= 0 && rlM <= 59 && rlS >= 0 && rlS <= 59) {
        var rlOffset = relLeadM[1] === '今天' ? 0 : (relLeadM[1] === '昨天' ? -1 : -2);
        var rlDt = new Date();
        rlDt.setHours(12, 0, 0, 0);
        rlDt.setDate(rlDt.getDate() + rlOffset);
        var rlY = rlDt.getFullYear();
        var rlMo = rlDt.getMonth() + 1;
        var rlD = rlDt.getDate();
        return {
          kind: 'full_time',
          date: { y: rlY, mo: rlMo, d: rlD },
          time: formatNormalizedStamp(rlY, rlMo, rlD, rlH, rlM, relLeadM[4]),
          rest: line.slice(relLeadM[0].length)
        };
      }
    }
    var hmM = /^([01]?\d|2[0-3])\s*[:时]\s*([0-5]\d)(?:\s*[:分]\s*([0-5]\d))?\s*秒?/.exec(line);
    if (hmM && currentDate && currentDate.y) {
      return {
        kind: 'hm_time',
        date: currentDate,
        time: formatNormalizedStamp(currentDate.y, currentDate.mo, currentDate.d, hmM[1], hmM[2], hmM[3]),
        rest: line.slice(hmM[0].length)
      };
    }
    // 兼容时间不在行首（例如描述前缀后紧跟完整 YYYY-MM-DD HH:mm:ss）。
    TS_RE.lastIndex = 0;
    var anyM = TS_RE.exec(line);
    if (anyM) {
      var innerM = /(20\d{2})\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2}))?)?/.exec(anyM[0]);
      if (innerM) {
        var iy = parseInt(innerM[1], 10);
        var imo = parseInt(innerM[2], 10);
        var id = parseInt(innerM[3], 10);
        if (imo >= 1 && imo <= 12 && id >= 1 && id <= 31) {
          return {
            kind: innerM[4] != null ? 'full_time' : 'date_only',
            date: { y: iy, mo: imo, d: id },
            time: formatNormalizedStamp(iy, imo, id, innerM[4], innerM[5], innerM[6]),
            rest: line.slice(0, anyM.index) + ' ' + line.slice(anyM.index + anyM[0].length)
          };
        }
      }
    }
    var relAnyM = /(今天|昨天|前天)\s*(\d{1,2})\s*[:时]\s*(\d{1,2})(?:\s*[:分]\s*(\d{1,2}))?\s*秒?/.exec(line);
    if (relAnyM) {
      var raH = parseInt(relAnyM[2], 10);
      var raM = parseInt(relAnyM[3], 10);
      var raS = relAnyM[4] != null ? parseInt(relAnyM[4], 10) : 0;
      if (raH >= 0 && raH <= 23 && raM >= 0 && raM <= 59 && raS >= 0 && raS <= 59) {
        var raOffset = relAnyM[1] === '今天' ? 0 : (relAnyM[1] === '昨天' ? -1 : -2);
        var raDt = new Date();
        raDt.setHours(12, 0, 0, 0);
        raDt.setDate(raDt.getDate() + raOffset);
        var raY = raDt.getFullYear();
        var raMo = raDt.getMonth() + 1;
        var raD = raDt.getDate();
        return {
          kind: 'full_time',
          date: { y: raY, mo: raMo, d: raD },
          time: formatNormalizedStamp(raY, raMo, raD, raH, raM, relAnyM[4]),
          rest: line.slice(0, relAnyM.index) + ' ' + line.slice(relAnyM.index + relAnyM[0].length)
        };
      }
    }
    return null;
  }

  function findTraceAnchorDate(lines) {
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line || TRACE_NOISE_LINE_RE.test(line)) continue;
      var m = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(line);
      if (m) {
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10);
        var d = parseInt(m[3], 10);
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return { y: y, mo: mo, d: d };
      }
    }
    return null;
  }

  // 读取带时间戳的状态轨迹；兼容京东同日分组、多行拆分、同行拼接与 MM-DD 无年份格式，按时间戳降序整理。
  function parseTraceEvents(rawText) {
    var normalized = stripTraceWeekdaySuffix(String(rawText || '').replace(/\r\n?/g, '\n'));
    var rawLines = normalized.split('\n');
    var lines = [];
    for (var ri = 0; ri < rawLines.length; ri++) {
      var cleanedRaw = oneLineLite(rawLines[ri]);
      if (!cleanedRaw) continue;
      var splitParts = splitLineAtEmbeddedTimestamps(cleanedRaw);
      for (var sp = 0; sp < splitParts.length; sp++) {
        var part = oneLineLite(splitParts[sp]);
        if (part) lines.push(part);
      }
    }
    var anchor = findTraceAnchorDate(lines);
    var currentTraceDate = null;
    var used = {};
    var events = [];
    for (var i = 0; i < lines.length; i++) {
      if (used[i]) continue;
      var line = lines[i];
      if (!line || TRACE_NOISE_LINE_RE.test(line)) continue;
      var parsed = parseLeadingTraceStamp(line, currentTraceDate, anchor);
      if (!parsed) continue;
      var rest = cleanTraceDesc(parsed.rest);
      if (parsed.kind === 'date_only' && !rest) {
        currentTraceDate = parsed.date;
        used[i] = true;
        continue;
      }
      if (!rest || (!TRACE_EVENT_RE.test(rest) && rest.length <= 10)) {
        var neighborIdx = -1;
        if (i + 1 < lines.length && !used[i + 1] && !TRACE_NOISE_LINE_RE.test(lines[i + 1]) &&
          !parseLeadingTraceStamp(lines[i + 1], currentTraceDate, anchor) && TRACE_EVENT_RE.test(lines[i + 1])) {
          neighborIdx = i + 1;
        } else if (i > 0 && !used[i - 1] && !TRACE_NOISE_LINE_RE.test(lines[i - 1]) &&
          !parseLeadingTraceStamp(lines[i - 1], currentTraceDate, anchor) && TRACE_EVENT_RE.test(lines[i - 1])) {
          neighborIdx = i - 1;
        }
        if (neighborIdx !== -1) {
          rest = cleanTraceDesc(lines[neighborIdx]);
          used[neighborIdx] = true;
        }
      }
      if (!rest || TRACE_NOISE_LINE_RE.test(rest) || !TRACE_EVENT_RE.test(rest)) continue;
      currentTraceDate = parsed.date;
      used[i] = true;
      var time = oneLineLite(parsed.time).slice(0, 32);
      events.push({ time: time, text: rest.slice(0, 200), sortKey: sortableStamp(time), order: i });
    }
    events.sort(function (a, b) {
      if (a.sortKey && b.sortKey && a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? 1 : -1;
      if (a.sortKey && !b.sortKey) return -1;
      if (!a.sortKey && b.sortKey) return 1;
      return a.order - b.order;
    });
    var out = [];
    for (var j = 0; j < events.length && out.length < MAX_EVENTS; j++) {
      out.push({ time: events[j].time, text: events[j].text });
    }
    return out;
  }

  function statusStageRank(label) {
    var s = String(label || '');
    if (!s) return 0;
    if (/(?:签收成功|已签收|已妥投|已代收|已取件|已取走)/.test(s)) return 7;
    if (/(?:待取件|待签收|已入柜|已投柜|已上架|已入库|已到站|已投递|已送达)/.test(s)) return 6;
    if (/(?:快递员派送中|正在为您派送|正在派送|派送中|派件中)/.test(s)) return 5;
    if (/(?:正在运输|运输中|已中转|已到达|已离开|已发往|转运|分拣|装车|封车|发车|送往|运往|干线运输|航空运输|陆运|运送)/.test(s)) return 4;
    if (/(?:已揽收|已揽件|揽收|揽件)/.test(s)) return 3;
    if (/(?:已完成出库|完成出库|已出库|已发货|已发出)/.test(s)) return 2;
    if (/(?:待发货|等待发货|未发货|准备发货)/.test(s)) return 1;
    return 0;
  }

  function deriveLogisticsStatus(text, pickupPoint, pickupCode) {
    var s = String(text || '');
    var pt = String(pickupPoint || '');
    if (!s) return '';
    var doneM = /(?:签收成功|已签收|已妥投|已取件|已取走|已代收)/.exec(s);
    if (doneM) return doneM[0];
    var waitM = /(?:待取件|已入柜|已投柜|已上架|已入库|已到站|待签收|已投递|已送达)/.exec(s);
    if (waitM) return waitM[0];
    if (/(?:已到达|到达|已抵达|抵达)/.test(s) && (PICKUP_FACILITY_RE.test(s) || PICKUP_FACILITY_RE.test(pt) || !!pickupCode)) {
      return '待取件';
    }
    if (/(?:快递员派送中|正在为您派送|正在派送|派送中|派件中)/.test(s)) return '派送中';
    if (TRACE_TRANSIT_VERB_RE.test(s)) return '运输中';
    if (/(?:已揽收|已揽件|揽收|揽件)/.test(s)) return '已揽收';
    if (/(?:已完成出库|完成出库|已出库)/.test(s)) return '已出库';
    if (/(?:已发货|已发出)/.test(s)) return '已发货';
    if (/(?:待发货|等待发货|未发货|准备发货)/.test(s)) return '待发货';
    return extractStatusFromText(s);
  }

  function findExplicitStatusLine(rawText) {
    var lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = oneLineLite(lines[i]);
      if (!line) continue;
      var m = /^(?:物流状态|当前状态|包裹状态|配送状态|物流进展|最新状态|订单状态|状态)\s*[:：]\s*(.{1,80})$/.exec(line);
      if (m && STATUS_RE.test(m[1])) return line.slice(0, 120);
      if (line.length <= 24 && STATUS_RE.test(line) && !TS_RE.test(line) && !/(?:取件码|取货码|运单号|快递单号|订单号)/.test(line)) {
        return line.slice(0, 120);
      }
    }
    return '';
  }

  function extractStatusFromText(text) {
    var m = STATUS_RE.exec(String(text || ''));
    return m ? m[0] : '';
  }

  function moduleExtractLabels(platform, field) {
    var l = getLibs();
    if (!platform || !l.sc || typeof l.sc.getModuleExtractLabels !== 'function') return [];
    try {
      var labels = l.sc.getModuleExtractLabels(platform, field);
      return Array.isArray(labels) ? labels : [];
    } catch (e) { return []; }
  }

  function moduleDetailLabels(platform) {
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

  function cutAtModuleLabelFields(value, platform) {
    var cut = String(value || '');
    var labels = moduleDetailLabels(platform);
    for (var l = 0; l < labels.length; l++) {
      var label = labels[l];
      var pos = 1;
      while (pos < cut.length) {
        var idx = cut.indexOf(label, pos);
        if (idx === -1) break;
        var before = cut.charAt(idx - 1);
        var after = cut.slice(idx + label.length);
        if (/[\s|｜,，;；]/.test(before) && /^\s*(?:(?:为|是)\s*)?(?:[:：=]|\s|$)/.test(after)) {
          cut = cut.slice(0, idx).trim();
          break;
        }
        pos = idx + label.length;
      }
    }
    return cut;
  }

  function cutAtNextField(value, platform) {
    var s = String(value || '');
    s = s.replace(new RegExp('[\\s|｜]+(?=(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令|快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号|订单编号|订单号|交易号|收货地址|收件地址|收货人|收件人|联系电话|手机号码?|电话|' + PICKUP_LABEL_SRC + '))'), ' ');
    if (platform) s = cutAtModuleLabelFields(s, platform);
    return s;
  }

  function sanitizePickupPoint(value, platform) {
    var s = oneLineLite(value);
    if (!s) return '';
    // 站点驱动可能把块文本直接粘连：截掉紧邻或空格后的日期时间及后文。
    var tsMatch = TS_RE.exec(s);
    if (tsMatch) s = s.slice(0, tsMatch.index);
    s = s.replace(/https?:\/\/\S+/gi, ' ');
    s = s.replace(/(?:收货地址|收件地址|收货人|收件人|签收人|联系人|联系电话|手机号码?|电话)\s*[:：]?\s*[^\s,，;；。|]{0,40}/g, ' ');
    s = s.replace(/(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|取件口令)\s*(?:(?:为|是)\s*)?[:：]?\s*[A-Za-z0-9][A-Za-z0-9-]{2,17}/g, ' ');
    var codeLabels = moduleExtractLabels(platform, 'pickupCodeLabels');
    for (var ci = 0; ci < codeLabels.length; ci++) {
      var codeLabel = codeLabels[ci];
      var cpos = 0;
      while (cpos < s.length) {
        var cidx = s.indexOf(codeLabel, cpos);
        if (cidx === -1) break;
        var cafter = s.slice(cidx + codeLabel.length);
        var cm = /^\s*(?:(?:为|是)\s*)?[:：=]?\s*[A-Za-z0-9][A-Za-z0-9-]{2,17}/.exec(cafter);
        if (cm) {
          s = s.slice(0, cidx) + ' ' + s.slice(cidx + codeLabel.length + cm[0].length);
          cpos = cidx + 1;
        } else {
          cpos = cidx + codeLabel.length;
        }
      }
    }
    s = s.replace(/(?:订单编号|订单号|交易号|运单号|快递单号|物流单号|运单编号)\s*[:：]?\s*[A-Za-z0-9-]{4,}/g, ' ');
    var wbLabels = moduleExtractLabels(platform, 'waybillLabels');
    for (var wi = 0; wi < wbLabels.length; wi++) {
      var wbLabel = wbLabels[wi];
      var wpos = 0;
      while (wpos < s.length) {
        var widx = s.indexOf(wbLabel, wpos);
        if (widx === -1) break;
        var wafter = s.slice(widx + wbLabel.length);
        var wm = /^\s*(?:(?:为|是)\s*)?[:：=]?\s*[A-Za-z0-9-]{4,}/.exec(wafter);
        if (wm) {
          s = s.slice(0, widx) + ' ' + s.slice(widx + wbLabel.length + wm[0].length);
          wpos = widx + 1;
        } else {
          wpos = widx + wbLabel.length;
        }
      }
    }
    s = s.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
    s = s.replace(/\b\d{12,}\b/g, ' ');
    s = s.replace(/(?:您的)?(?:快件|包裹|快递|货物)?\s*(?:已)?(?:到达|存入|存放至|放至|放置于|配送至|送至|请到|请至|前往)\s*/, ' ');
    s = s.replace(/^[\s:：,，;；|｜\-—–]+|[\s:：,，;；|｜\-—–]+$/g, '');
    while ((s.charAt(0) === '【' && s.charAt(s.length - 1) === '】') ||
      (s.charAt(0) === '[' && s.charAt(s.length - 1) === ']')) {
      s = s.slice(1, -1).trim();
    }
    if (s.indexOf('【') === -1) s = s.replace(/】+$/, '');
    if (s.indexOf('】') === -1) s = s.replace(/^【+/, '');
    if (s.indexOf('[') === -1) s = s.replace(/\]+$/, '');
    if (s.indexOf(']') === -1) s = s.replace(/^\[+/, '');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s;
  }

  function extractModulePickupPointValue(rawText, platform) {
    var text = String(rawText || '').replace(/\r\n?/g, '\n');
    if (!platform || !text.trim()) return '';
    var labels = moduleExtractLabels(platform, 'pickupPlaceLabels');
    if (!labels.length) return '';
    var l = getLibs();
    if (!l.sc || typeof l.sc.findModuleSuffixLabelMatches !== 'function') return '';
    if (typeof l.sc.isModuleLogisticsContext === 'function' && !l.sc.isModuleLogisticsContext(platform, text)) return '';
    var matches = l.sc.findModuleSuffixLabelMatches(text, labels);
    if (!matches.length) return '';
    var lines = text.split('\n');
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      if (!m) continue;
      var val = String(m.valueText || '');
      var fromNextLine = false;
      if (!val && m.standalone) {
        for (var li = m.lineIndex + 1; li < lines.length; li++) {
          var next = oneLineLite(lines[li]);
          if (!next) continue;
          if (/^(?:订单|物流|快递|运单|收货地址|收件地址|收件人|联系电话|手机号?)/.test(next)) break;
          if (typeof l.sc.findModuleSuffixLabelMatches === 'function' &&
            l.sc.findModuleSuffixLabelMatches(next, moduleDetailLabels(platform)).length) break;
          if (PICKUP_LABEL_LINE_RE.test(next)) break;
          val = next;
          fromNextLine = true;
          break;
        }
      }
      if (!val) continue;
      if (!fromNextLine && !m.hasSeparator && !m.hadSpace) continue;
      val = cutAtNextField(val, platform).split(/[，,。;；|｜]/)[0];
      val = sanitizePickupPoint(val, platform);
      if (val) return val;
    }
    return '';
  }

  function extractLegacyPickupPointValue(rawText) {
    var text = String(rawText || '').replace(/\r\n?/g, '\n');
    if (!text.trim()) return '';
    var lines = text.split('\n');
    var i;
    // 1) 明确的取件点标签，支持“标签：值”与“标签换行值”。
    for (i = 0; i < lines.length; i++) {
      var line = oneLineLite(lines[i]);
      if (!line) continue;
      var m = PICKUP_LABEL_LINE_RE.exec(line);
      if (!m) continue;
      var val = m[1] || '';
      if (!val && i + 1 < lines.length) {
        var next = oneLineLite(lines[i + 1]);
        if (next && !PICKUP_LABEL_LINE_RE.test(next) &&
          !/^(?:订单|物流|快递|运单|收货地址|收件地址|收件人|联系电话|手机号?)/.test(next)) {
          val = next;
        }
      }
      val = sanitizePickupPoint(cutAtNextField(val).split(/[，,。;；|｜]/)[0]);
      if (val) return val;
    }
    // 2) 行内标签。
    PICKUP_INLINE_RE.lastIndex = 0;
    var im = PICKUP_INLINE_RE.exec(text);
    if (im) {
      var inlineVal = sanitizePickupPoint(cutAtNextField(im[1]).split(/[，,。;；|｜]/)[0]);
      if (inlineVal) return inlineVal;
    }
    // 3) 退回到含驿站/快递柜等取件点名词的短句，但绝不从收件地址/收件人字段取。
    for (i = 0; i < lines.length; i++) {
      var rawLine = oneLineLite(lines[i]);
      if (!rawLine || !PICKUP_BRAND_RE.test(rawLine)) continue;
      if (/(?:收货地址|收件地址|收货人|收件人|签收人|联系电话|手机号码?|客服电话|官网|加盟|合作)/.test(rawLine)) continue;
      var clauses = rawLine.split(/[，,。;；|｜]/);
      for (var c = 0; c < clauses.length; c++) {
        var clause = oneLineLite(clauses[c]);
        if (!PICKUP_BRAND_RE.test(clause)) continue;
        TS_RE.lastIndex = 0;
        clause = clause.replace(TS_RE, ' ');
        clause = sanitizePickupPoint(cutAtNextField(clause));
        if (clause && clause.length >= 2 && clause.length <= 80) return clause;
      }
    }
    return '';
  }

  function extractPickupPointValue(rawText, platform) {
    var legacy = extractLegacyPickupPointValue(rawText);
    if (legacy) return legacy;
    return extractModulePickupPointValue(rawText, platform);
  }

  function extractLogisticsNodes(rawText) {
    return parseTraceEvents(rawText);
  }

  function sanitizeLogisticsEvents(events) {
    var out = [];
    if (!Array.isArray(events)) return out;
    for (var i = 0; i < events.length && out.length < MAX_EVENTS; i++) {
      var ev = events[i];
      if (!ev || typeof ev !== 'object') continue;
      var text = oneLineLite(ev.text).slice(0, 200);
      if (!text) continue;
      out.push({
        time: typeof ev.time === 'string' ? oneLineLite(ev.time).slice(0, 32) : '',
        text: text
      });
    }
    return out;
  }

  function parseShipmentText(rawText, options, fallbackPlatform) {
    var text = String(rawText || '');
    var platformHint = options && typeof options.platformHint === 'string' && options.platformHint
      ? options.platformHint : (typeof fallbackPlatform === 'string' ? fallbackPlatform : '');
    var ids = driverIdentifiers(text, platformHint);
    var waybills = ids.waybills;
    var codes = ids.codes;
    if (waybills.length > 1) return { ok: false, error: { code: 'MULTIPLE_WAYBILLS' } };
    if (codes.length > 1) return { ok: false, error: { code: 'MULTIPLE_PICKUP_CODES' } };
    if (!waybills.length && !codes.length) {
      return { ok: false, error: { code: 'NO_LOGISTICS_IDENTIFIER' } };
    }
    var trackingNo = waybills.length ? String(waybills[0] || '').toUpperCase() : '';
    var pickupCode = codes.length ? String(codes[0] || '').toUpperCase() : '';
    var events = parseTraceEvents(text);
    if (!events.length) {
      var statusLine = findExplicitStatusLine(text);
      if (statusLine) events = [{ time: '', text: statusLine }];
    }
    var pickupPoint = extractPickupPointValue(text, platformHint);
    var carrier = resolveCarrierForText(text, trackingNo, platformHint);
    return {
      ok: true,
      draft: {
        trackingNo: trackingNo,
        pickupCode: pickupCode,
        carrier: carrier,
        pickupPoint: pickupPoint,
        events: events
      }
    };
  }

  function buildCompatCore(defaultPlatform) {
    var fallbackPlatform = typeof defaultPlatform === 'string' ? defaultPlatform : '';
    return {
      validateTrackingNo: validateTrackingNo,
      parseShipmentText: function (rawText, options) { return parseShipmentText(rawText, options, fallbackPlatform); },
      normalizeCarrier: normalizeCarrier,
      resolveCarrierForText: function (rawText, trackingNo) { return resolveCarrierForText(rawText, trackingNo, fallbackPlatform); },
      inferCarrierFromTrackingNo: inferCarrierFromTrackingNo,
      extractPickupPoint: function (rawText) { return { value: extractPickupPointValue(rawText, fallbackPlatform) }; },
      sanitizePickupPoint: function (value) { return sanitizePickupPoint(value, fallbackPlatform); },
      validatePickupCode: isValidPickupCode,
      sanitizeLogisticsEvents: sanitizeLogisticsEvents,
      extractLogisticsNodes: extractLogisticsNodes
    };
  }

  /* ------------------------------ 订单与详情视图 ------------------------------ */

  function trustedDetailUrl(platform, href, baseUrl) {
    var l = getLibs();
    if (!l.sc || !validPlatform(platform) || typeof href !== 'string') return '';
    var resolved = '';
    try {
      resolved = typeof l.sc.resolveTrustedDetailUrl === 'function'
        ? l.sc.resolveTrustedDetailUrl(platform, href, baseUrl || undefined)
        : '';
    } catch (e) { resolved = ''; }
    if (!resolved) return '';
    if (typeof l.sc.isDetailUrl !== 'function' || !l.sc.isDetailUrl(platform, resolved)) return '';
    if (typeof l.sc.parseHttpsUrl === 'function' && !l.sc.parseHttpsUrl(resolved)) return '';
    return resolved;
  }

  function validJdTargetId(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(s)) return '';
    if (!/\d/.test(s) || /^0+$/.test(s)) return '';
    return s;
  }

  function extractJdTargetIdentity(text) {
    var s = String(text || '');
    var seen = {};
    var ids = [];
    var kinds = { normal: false, sub: false };
    function add(raw, kind) {
      var id = validJdTargetId(raw);
      if (!id) return;
      kinds[kind] = true;
      var key = id.toLowerCase();
      if (!seen[key]) {
        seen[key] = true;
        ids.push(id);
      }
    }
    var m;
    JD_TARGET_NORMAL_ID_RE.lastIndex = 0;
    while ((m = JD_TARGET_NORMAL_ID_RE.exec(s)) !== null) {
      var pre = m.index > 0 ? s.charAt(m.index - 1) : '';
      if (pre !== '子' && pre !== '父') add(m[1], 'normal');
      if (m.index === JD_TARGET_NORMAL_ID_RE.lastIndex) JD_TARGET_NORMAL_ID_RE.lastIndex++;
    }
    JD_TARGET_SUB_ID_RE.lastIndex = 0;
    while ((m = JD_TARGET_SUB_ID_RE.exec(s)) !== null) {
      add(m[1], 'sub');
      if (m.index === JD_TARGET_SUB_ID_RE.lastIndex) JD_TARGET_SUB_ID_RE.lastIndex++;
    }
    if (!ids.length) return { ok: false, reason: 'JD_ORDER_ID_MISSING' };
    if (ids.length > 1 || (kinds.normal && kinds.sub)) return { ok: false, reason: 'JD_ORDER_ID_AMBIGUOUS' };
    return { ok: true, orderId: ids[0] };
  }

  function detailTargetPriority(platform, url) {
    var l = getLibs();
    if (!l.sc || typeof l.sc.parseHttpsUrl !== 'function') return 0;
    var parsed = null;
    try { parsed = l.sc.parseHttpsUrl(url); } catch (e) { parsed = null; }
    if (!parsed) return 0;
    try {
      var driverCfg = effectiveDriverConfig(platform);
      var preferMarket = !(driverCfg && driverCfg.active && driverCfg.directLinkConfig &&
        driverCfg.directLinkConfig.preferLogisticsHost === '');
      if (preferMarket && platform === 'taobao' && parsed.hostname === 'market.m.taobao.com' &&
        parsed.pathname === '/app/dinamic/pc-trade-logistics/home.html') return 5;
      var kind = typeof l.sc.classifyDetailPage === 'function' ? l.sc.classifyDetailPage(platform, url) : '';
      if (kind === 'logistics') return 4;
      if (platform === 'jd' && (parsed.hostname === 'wl.jd.com' || parsed.hostname === 'track.jd.com')) return 4;
    } catch (e2) { /* ignore */ }
    return 1;
  }

  // 京东安卓列表可能展示已发货/已完成出库的实物在途订单。仅当卡片同时带有
  // 真实发货或完成出库信号、且不是终态完成/取消/未付/未发货/退款/虚拟单时放行；
  // 这里只新增“在途”资格，不把待收货标记为已完成，也不放宽订单号或入口校验。
  var JD_IN_TRANSIT_HARD_REJECT_RE = /(?:已取消|订单取消|交易取消|取消成功|交易关闭|订单关闭|已关闭|关闭交易|退款成功|退款完成|退款已成功|已退款成功|已退款|待付款|等待付款|待支付|未付款|等待支付|待发货|等待发货|未发货|待出库|虚拟商品|虚拟订单|虚拟充值|话费充值|流量充值|游戏点卡|电子卡券|电子兑换券|卡券兑换|机票|酒店预订|门票预订|旅游度假|保险服务|到店服务)/;
  var JD_IN_TRANSIT_SHIPPED_RE = /(?:出库[\s\S]{0,24}等待[\s\S]{0,24}快递[\s\S]{0,12}揽收|已完成出库|完成出库|已出库|已发货|已发出|已揽收|已揽件|已交付快递|已交给快递|已交接快递|正在运输|运输中|正在派送|派送中|已到达|到达|已离开|离开|发往|转运|分拣|装车|派件中|正在为您派送|快递员|待取件|已放入|已存柜|已代收|已到站|暂存)/;
  var JD_IN_TRANSIT_STATE_RE = /(?:出库[\s\S]{0,24}等待[\s\S]{0,24}快递[\s\S]{0,12}揽收|等待收货|待收货|待确认收货|待签收|等待揽收|待揽收|已出库|已完成出库|完成出库|已发货|已发出|已揽收|已揽件|正在等待快递|运输中|正在运输|派送中|正在派送|待取件)/;
  var JD_TERMINAL_COMPLETED_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已签收成功|已收货|已确认收货|确认收货成功|您的订单已送达|订单已送达|已送达至\s*【)/;
  var JD_ORDER_TERMINAL_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已收货|已确认收货|确认收货成功|已评价|待评价|追加评价)/;
  var JD_AWAITING_RECEIPT_RE = /(?:等待收货|待收货|待确认收货|待签收|等待揽收|待揽收|待取件)/;

  function isJdInTransitEligibleText(text) {
    var raw = String(text || '');
    if (!raw) return false;
    var l = getLibs();
    if (l.sc && typeof l.sc.isTakeoutOrder === 'function' && l.sc.isTakeoutOrder('jd', raw)) return false;
    if (CURRENT_TERMINAL_REFUND_RE.test(raw)) return false;
    var statusText = cleanCurrentStatusText(raw);
    if (JD_IN_TRANSIT_HARD_REJECT_RE.test(statusText)) return false;
    // “已完成出库”是物流出库，不是订单交易完成；先剔除该短语再检查终态。
    var terminalText = statusText.replace(/已?完成(?:仓库|商品|订单|分拣|打包|拣货|\s){0,5}出库/g, ' ');
    if (JD_AWAITING_RECEIPT_RE.test(statusText)) {
      if (JD_ORDER_TERMINAL_RE.test(terminalText)) return false;
      return JD_IN_TRANSIT_SHIPPED_RE.test(statusText)
        || CURRENT_ACTIVE_EVIDENCE_RE.test(raw)
        || /(?:送达|签收|驿站|快递柜|到达|发往|订单详情)/.test(raw);
    }
    if (!JD_IN_TRANSIT_SHIPPED_RE.test(statusText) || !JD_IN_TRANSIT_STATE_RE.test(statusText)) return false;
    if (JD_TERMINAL_COMPLETED_RE.test(terminalText)) return false;
    return true;
  }

  function jdInTransitStatusLabel(text) {
    var s = String(text || '');
    if (/(?:等待收货|待收货|待确认收货)/.test(s)) return '等待收货';
    if (/(?:等待揽收|待揽收)/.test(s)) return '等待揽收';
    if (/待签收/.test(s)) return '待签收';
    if (/(?:派送中|正在派送)/.test(s)) return '派送中';
    if (/(?:运输中|正在运输)/.test(s)) return '运输中';
    if (/(?:已完成出库|完成出库|已出库)/.test(s)) return '已出库';
    if (/(?:已发货|已发出)/.test(s)) return '已发货';
    if (/(?:已揽收|已揽件)/.test(s)) return '已揽收';
    return '运输中';
  }

  // 拼多多桌面列表支持已发货/待收货的实物在途订单；严格排除取消、关闭、退款、未付、未发货、待成团与虚拟商品。
  var PDD_IN_TRANSIT_HARD_REJECT_RE = /(?:已取消|订单取消|交易取消|取消成功|交易关闭|订单关闭|已关闭|关闭交易|退款成功|退款完成|退款已成功|已退款成功|已退款|待付款|等待付款|待支付|未付款|等待支付|待发货|等待发货|未发货|待出库|待分享|待成团|拼单中|拼团中|虚拟商品|虚拟订单|虚拟充值|话费充值|流量充值|游戏点卡|电子卡券|电子兑换券|卡券兑换|机票|酒店预订|门票预订|旅游度假|保险服务|到店服务)/;
  var PDD_IN_TRANSIT_STATE_RE = /(?:待收货|待确认收货|等待收货|待签收|卖家已发货|商家已发货|已发货|已发出|已揽收|已揽件|运输中|正在运输|派送中|正在派送|待取件)/;
  var PDD_TERMINAL_COMPLETED_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已签收成功|已收货|已确认收货|确认收货成功|已评价)/;

  function isPddInTransitEligibleText(text, hasDetail) {
    var raw = String(text || '');
    if (!raw) return false;
    if (PDD_IN_TRANSIT_HARD_REJECT_RE.test(raw)) return false;
    if (!PDD_IN_TRANSIT_STATE_RE.test(raw)) return false;
    if (PDD_TERMINAL_COMPLETED_RE.test(raw)) return false;
    return hasDetail === true || /(?:查看物流|物流详情|物流信息|运输中|派送中|已发货|已揽收|已揽件|待取件|快递|运单)/.test(raw);
  }

  function pddInTransitStatusLabel(text) {
    var s = String(text || '');
    if (/(?:待取件)/.test(s)) return '待取件';
    if (/(?:派送中|正在派送)/.test(s)) return '派送中';
    if (/(?:运输中|正在运输)/.test(s)) return '运输中';
    if (/(?:待收货|待确认收货|等待收货)/.test(s)) return '待收货';
    if (/待签收/.test(s)) return '待签收';
    if (/(?:已揽收|已揽件)/.test(s)) return '已揽收';
    if (/(?:已发货|已发出)/.test(s)) return '已发货';
    return '运输中';
  }

  // 仅查当前在途/待收货订单（scope === 'current'）：剔除筛选栏/售后/按钮噪声后，
  // 严格排除历史终态（交易成功/已完成/已收货/已评价/待评价/追加评价）、取消关闭退款、
  // 未付款、未发货/待成团、虚拟商品及外卖，并保留京东“完成仓库出库”与淘宝/拼多多“卖家已发货+驿站已签收”。
  var CURRENT_FILTER_LABEL_RE = /(?:筛选条件?|订单筛选)\s*[:：]?\s*(?:(?:全部订单|全部|待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)[\s|\/·,，;；]*[（(]?\d*[）)]?\s*){1,}/g;
  var CURRENT_FILTER_BAR_RE = /(?:全部订单|全部)(?:[\s|\/·,，;；]*[（(]\d+[）)]|[\s|\/·,，;；]*\d+)?(?:[\s|\/·,，;；]*(?:待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)(?:[\s|\/·,，;；]*[（(]\d+[）)]|[\s|\/·,，;；]*\d+)?){2,}/g;
  var CURRENT_FILTER_NAV_CLUSTER_RE = /(?:(?:待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)[\s|\/·,，;；]*(?:[（(]\d+[）)]|\d+)?[\s|\/·,，;；]*){3,}/g;
  var CURRENT_AFTER_SALES_NOISE_RE = /(?:(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?(?:售后服务|售后申请|售后进度|售后记录|售后详情|售后)(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?|(?:申请|已关闭|关闭|已取消|取消|已完成|完成|成功|处理中|中)?(?:退款申请|退货申请|退款|退货|运费险|价保)(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?)/g;
  var CURRENT_ACTION_NOISE_RE = /(?:取消订单|关闭订单|申请取消|取消申请|申请售后|删除订单|再次购买)/g;
  var CURRENT_TERMINAL_REFUND_RE = /(?:退款成功|退款完成|退款已成功|已退款成功|已退款)/;
  var CURRENT_HARD_REJECT_RE = /(?:已取消|订单取消|交易取消|取消成功|交易关闭|订单关闭|已关闭|关闭交易|退款成功|退款完成|退款已成功|已退款成功|已退款|待付款|等待付款|等待买家付款|待支付|未付款|等待支付|待发货|等待发货|未发货|待出库|买家已付款|待分享|待成团|拼单中|拼团中|虚拟商品|虚拟订单|虚拟充值|话费充值|流量充值|游戏点卡|电子卡券|电子兑换券|卡券兑换|机票|酒店预订|门票预订|旅游度假|保险服务|到店服务)/;
  var CURRENT_ORDER_TERMINAL_RE = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已收货|已确认收货|确认收货成功|已评价|待评价|追加评价)/;
  var CURRENT_LOGISTICS_TERMINAL_RE = /(?:已签收|签收成功|已签收成功|您的订单已送达|订单已送达|已送达至\s*【)/;
  var CURRENT_ACTIVE_ORDER_STATE_RE = /(?:待收货|等待收货|待确认收货|等待买家确认收货|卖家已发货|商家已发货|待签收|待取件|等待揽收|待揽收)/;
  var CURRENT_ACTIVE_TRANSIT_RE = /(?:出库[\s\S]{0,24}等待[\s\S]{0,24}快递[\s\S]{0,12}揽收|已完成出库|完成出库|已出库|已发货|已发出|已揽收|已揽件|已交付快递|已交给快递|已交接快递|正在运输|运输中|正在派送|派送中|已到达|到达|已离开|离开|发往|转运|分拣|装车|派件中|正在为您派送|快递员|待取件|已放入|已存柜|已代收|已到站|暂存)/;
  var CURRENT_ACTIVE_EVIDENCE_RE = /(?:物流|快递|运单|配送|派送|运输|出库|揽收|发货|取件)/;
  var CURRENT_TRANSIT_EVIDENCE_RE = /(?:查看物流|物流|快递|运单|配送|派送|运输|出库|揽收|发货|取件)/;

  function cleanCurrentStatusText(raw) {
    var s = String(raw || '');
    s = s.replace(CURRENT_FILTER_LABEL_RE, ' ');
    s = s.replace(CURRENT_FILTER_BAR_RE, ' ');
    s = s.replace(CURRENT_FILTER_NAV_CLUSTER_RE, ' ');
    s = s.replace(CURRENT_AFTER_SALES_NOISE_RE, ' ');
    s = s.replace(CURRENT_ACTION_NOISE_RE, ' ');
    return s;
  }

  function currentStatusLabel(text, platform) {
    var s = String(text || '');
    var l = getLibs();
    if (platform && l.sc && typeof l.sc.findModuleStatusKeyword === 'function') {
      var moduleKeyword = l.sc.findModuleStatusKeyword(platform, 'current', s);
      if (moduleKeyword) return moduleKeyword;
    }
    if (/待取件/.test(s)) return '待取件';
    if (/(?:派送中|正在派送)/.test(s)) return '派送中';
    if (/(?:运输中|正在运输)/.test(s)) return '运输中';
    if (/等待收货/.test(s)) return '等待收货';
    if (/待收货|待确认收货|等待买家确认收货/.test(s)) return '待收货';
    if (/(?:等待揽收|待揽收)/.test(s)) return '等待揽收';
    if (/待签收/.test(s)) return '待签收';
    if (/(?:卖家已发货|商家已发货)/.test(s)) return '卖家已发货';
    if (/(?:已发货|已发出)/.test(s)) return '已发货';
    if (/(?:已完成出库|完成出库|已出库)/.test(s)) return '已出库';
    if (/(?:已揽收|已揽件)/.test(s)) return '已揽收';
    return '在途';
  }

  function classifyCurrentOrderCard(platform, text, hasDetail) {
    var excluded = {
      eligible: false,
      status: 'excluded',
      statusLabel: '历史或非在途',
      priority: 9,
      reasonCode: 'HISTORICAL_OR_INELIGIBLE',
      isPhysical: true,
      hasViewLogistics: !!hasDetail
    };
    var raw = String(text || '');
    if (!raw) return excluded;
    var l = getLibs();
    if (l.sc && typeof l.sc.isTakeoutOrder === 'function' && l.sc.isTakeoutOrder(platform, raw)) {
      return excluded;
    }
    if (CURRENT_TERMINAL_REFUND_RE.test(raw)) return excluded;
    var statusText = cleanCurrentStatusText(raw);
    if (CURRENT_HARD_REJECT_RE.test(statusText)) return excluded;
    // “已完成出库”是物流出库，不是订单交易完成；先剔除该短语再检查终态。
    var terminalText = statusText.replace(/已?完成(?:仓库|商品|订单|分拣|打包|拣货|\s){0,5}出库/g, ' ');
    if (CURRENT_ORDER_TERMINAL_RE.test(terminalText)) return excluded;
    if (CURRENT_ACTIVE_ORDER_STATE_RE.test(statusText)) {
      if (platform === 'jd') {
        var jdOk = isJdInTransitEligibleText(raw)
          || CURRENT_ACTIVE_TRANSIT_RE.test(statusText)
          || (/(?:等待收货|待收货|待确认收货|待签收|等待揽收|待揽收|待取件)/.test(statusText)
            && (hasDetail === true || CURRENT_ACTIVE_EVIDENCE_RE.test(raw)));
        if (!jdOk) return excluded;
      }
      return {
        eligible: true,
        status: 'in_transit',
        statusLabel: currentStatusLabel(statusText, platform),
        priority: 1,
        reasonCode: 'CURRENT_ACTIVE_ORDER',
        isPhysical: true,
        hasViewLogistics: !!hasDetail
      };
    }
    if (CURRENT_ACTIVE_TRANSIT_RE.test(statusText)
      && !CURRENT_LOGISTICS_TERMINAL_RE.test(statusText)
      && (hasDetail === true || CURRENT_TRANSIT_EVIDENCE_RE.test(raw))) {
      return {
        eligible: true,
        status: 'in_transit',
        statusLabel: currentStatusLabel(statusText, platform),
        priority: 1,
        reasonCode: 'CURRENT_ACTIVE_TRANSIT',
        isPhysical: true,
        hasViewLogistics: !!hasDetail
      };
    }
    return excluded;
  }

  function jdTargetPrecheck(group, cls) {
    if (!cls || cls.eligible !== true) return { ok: false, reason: 'JD_CARD_NOT_ELIGIBLE' };
    var text = String(group && group.text || '');
    if (/(?:已取消|订单取消|交易取消|取消成功|交易关闭|订单关闭|已关闭|关闭交易|退款成功|退款完成|退款已成功|已退款成功|已退款)/.test(text)) {
      return { ok: false, reason: 'JD_CARD_CANCELLED' };
    }
    if (isJdInTransitEligibleText(text)) {
      var transitIds = extractJdTargetIdentity(text);
      if (!transitIds.ok) return { ok: false, reason: transitIds.reason };
      return { ok: true, orderId: transitIds.orderId };
    }
    if (/(?:待收货|待确认收货|等待收货|待签收|待发货|等待发货|未发货|待出库|待付款|等待付款|待支付|未付款|等待支付)/.test(text)) {
      return { ok: false, reason: 'JD_CARD_NOT_COMPLETED' };
    }
    var completed = cls.status === 'completed' || /(?:您的订单已送达至\s*【|订单已送达|已送达至\s*【)/.test(text);
    if (!completed) return { ok: false, reason: 'JD_CARD_NOT_COMPLETED' };
    if (!/(?:物流|快递|运单|配送|派送|运输|签收|送达|揽收|发货)/.test(text)) {
      return { ok: false, reason: 'JD_CARD_NO_LOGISTICS' };
    }
    var ids = extractJdTargetIdentity(text);
    if (!ids.ok) return { ok: false, reason: ids.reason };
    return { ok: true, orderId: ids.orderId };
  }

  function validateJdDetailTargetUrl(platform, url, cardText, topUrl) {
    var trusted = trustedDetailUrl(platform, url, topUrl);
    if (!trusted) return '';
    if (platform !== 'jd') return trusted;
    var parsed = null;
    try { parsed = new URL(trusted); } catch (e) { return ''; }
    var host = String(parsed.hostname || '').toLowerCase();
    var path = String(parsed.pathname || '');
    if (host === 'details.jd.com' && path === '/normal/item.action') {
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
      if (parsed.port && parsed.port !== '443') return '';
      if (parsed.hash) return '';
      var ids = extractJdTargetIdentity(cardText);
      if (!ids.ok) return '';
      var rawQuery = parsed.search ? parsed.search.replace(/^\?/, '') : '';
      if (!rawQuery || rawQuery.split('&').length !== 1) return '';
      var rawEq = rawQuery.indexOf('=');
      if (rawEq <= 0 || rawQuery.indexOf('=', rawEq + 1) !== -1) return '';
      if (!/^orderid$/i.test(rawQuery.slice(0, rawEq))) return '';
      if (rawQuery.slice(rawEq + 1).toLowerCase() !== ids.orderId.toLowerCase()) return '';
      var entries = [];
      try {
        parsed.searchParams.forEach(function (value, key) { entries.push([key, value]); });
      } catch (e2) { return ''; }
      if (entries.length !== 1) return '';
      if (String(entries[0][0] || '').toLowerCase() !== 'orderid') return '';
      if (String(entries[0][1] || '').toLowerCase() !== ids.orderId.toLowerCase()) return '';
      return parsed.href;
    }
    return trusted;
  }

  var JD_CAPTURE_REASONS = {
    NOT_JD: true, CARD_TOKEN_MISSING: true, CARD_ELEMENT_STALE: true, CARD_NOT_VISIBLE: true,
    CARD_IDENTITY_CHANGED: true, JD_CARD_EMPTY: true, JD_CARD_UNSAFE: true, JD_CARD_CANCELLED: true,
    JD_CARD_NOT_COMPLETED: true, JD_CARD_NO_LOGISTICS: true, JD_CARD_NOT_ELIGIBLE: true,
    JD_ORDER_ID_MISSING: true, JD_ORDER_ID_AMBIGUOUS: true, JD_DETAIL_CONTROL_MISSING: true,
    JD_DETAIL_CONTROL_AMBIGUOUS: true, JD_DETAIL_CONTROL_UNSAFE: true, JD_DETAIL_HREF_REJECTED: true,
    JD_WINDOW_OPEN_UNAVAILABLE: true, JD_DETAIL_CLICK_FAILED: true, JD_WINDOW_OPEN_NOT_CALLED: true,
    JD_WINDOW_OPEN_AMBIGUOUS: true, JD_DETAIL_URL_REJECTED: true, JD_CAPTURE_UNAVAILABLE: true,
    JD_CAPTURE_FAILED: true, JD_CAPTURE_CANCELLED: true, UNTRUSTED_HREF: true, NO_TRUSTED_HREF: true, DUPLICATE_URL: true,
    TARGET_LIMIT: true
  };

  function safeJdCaptureReason(code) {
    return typeof code === 'string' && JD_CAPTURE_REASONS[code] ? code : 'JD_CAPTURE_FAILED';
  }

  function formatTargetReason(diag, targetCount) {
    var parts = [
      'CARDS=' + diag.cards,
      'GROUPS=' + diag.groups,
      'ELIGIBLE=' + diag.eligible,
      'COMPLETED=' + diag.completed,
      'EXCLUDED=' + diag.excluded,
      'HREF=' + diag.href,
      'CAPTURED=' + diag.captured,
      'TARGETS=' + targetCount,
      'SKIPPED=' + diag.skipped
    ];
    if (diag.duplicates) parts.push('DUPLICATES=' + diag.duplicates);
    if (diag.untrustedHref) parts.push('UNTRUSTED_HREF=' + diag.untrustedHref);
    if (diag.reasons.length) parts.push('REASONS=' + diag.reasons.join(','));
    return parts.join(';');
  }

  async function classifyListCards(platform, cards, topUrl, options) {
    var l = getLibs();
    var shouldCancel = options && typeof options.shouldCancel === 'function' ? options.shouldCancel : null;
    var diag = {
      cards: Array.isArray(cards) ? cards.length : 0,
      groups: 0,
      eligible: 0,
      completed: 0,
      excluded: 0,
      href: 0,
      captured: 0,
      skipped: 0,
      duplicates: 0,
      untrustedHref: 0,
      reasons: [],
      reasonCounts: {}
    };
    function addReason(code) {
      var c = safeJdCaptureReason(code);
      diag.reasonCounts[c] = (diag.reasonCounts[c] || 0) + 1;
    }
    function buildDiag() {
      diag.reasons = Object.keys(diag.reasonCounts).map(function (k) {
        return k + ':' + diag.reasonCounts[k];
      });
      return formatTargetReason(diag, 0);
    }
    var empty = {
      orderCount: 0, eligibleCount: 0, completedCount: 0, excludedCount: 0,
      autoDetailUrl: '', autoOrderStatusLabel: '', detailTargets: [], spaTargets: [], targetReason: ''
    };
    if (!l.sc || !l.dc || !validPlatform(platform) || !Array.isArray(cards)) {
      empty.targetReason = safeTargetReason(buildDiag());
      return empty;
    }
    var groups = [];
    try { groups = l.dc.groupScanEntries(cards) || []; } catch (e) { groups = []; }
    diag.groups = groups.length;
    var out = {
      orderCount: groups.length,
      eligibleCount: 0,
      completedCount: 0,
      excludedCount: 0,
      autoDetailUrl: '',
      autoOrderStatusLabel: '',
      detailTargets: [],
      spaTargets: [],
      targetReason: ''
    };
    var seenSpaTokens = {};
    var seenSpaCardKeys = {};
    var currentOnly = effectiveScope(platform, options && options.scope) === 'current';
    var maxTargets = effectiveMaxTargets(platform);
    var groupClasses = [];
    var eligibleTotal = 0;
    for (var gi = 0; gi < groups.length; gi++) {
      var cg = groups[gi] || {};
      var cText = String(cg.text || '');
      var cCls = {};
      if (currentOnly) {
        cCls = classifyCurrentOrderCard(platform, cText, !!cg.hasDetail);
      } else {
        try { cCls = l.dc.classifyOrderCard(cText, { hasDetail: !!cg.hasDetail }) || {}; } catch (e2p) { cCls = {}; }
        if (platform === 'jd' && isJdInTransitEligibleText(cText)) {
          // 待收货/等待揽收等实物在途单只记为在途资格，绝不设置 status='completed'。
          cCls = {
            eligible: true,
            status: 'in_transit',
            statusLabel: jdInTransitStatusLabel(cText),
            priority: 1,
            reasonCode: 'JD_IN_TRANSIT_SHIPPED',
            isPhysical: true,
            hasViewLogistics: true
          };
        } else if (platform === 'pdd' && isPddInTransitEligibleText(cText, !!cg.hasDetail)) {
          cCls = {
            eligible: true,
            status: 'in_transit',
            statusLabel: pddInTransitStatusLabel(cText),
            priority: 1,
            reasonCode: 'PDD_IN_TRANSIT_SHIPPED',
            isPhysical: true,
            hasViewLogistics: true
          };
        } else if (platform === 'pdd' && cCls.eligible === true && cCls.status === 'no_status' && /待评价/.test(cText)) {
          cCls.statusLabel = '待评价';
        }
      }
      if (cCls.eligible === true) eligibleTotal++;
      if (!currentOnly && cCls.eligible === true && l.sc && typeof l.sc.findModuleStatusKeyword === 'function') {
        var extraHistory = l.sc.findModuleStatusKeyword(platform, 'history', cText);
        if (extraHistory) cCls.statusLabel = safeOrderLabel(extraHistory);
      }
      groupClasses.push(cCls);
    }
    for (var i = 0; i < groups.length; i++) {
      if (shouldCancel && shouldCancel()) break;
      var g = groups[i] || {};
      var cls = groupClasses[i] || {};
      if (cls.eligible === true) { out.eligibleCount++; diag.eligible++; }
      if (cls.status === 'completed') { out.completedCount++; diag.completed++; }
      if (cls.status === 'excluded') { out.excludedCount++; diag.excluded++; }
      if (cls.eligible !== true) continue;
      if ((out.detailTargets.length + out.spaTargets.length) >= maxTargets) {
        addReason('TARGET_LIMIT');
        continue;
      }
      var candidates = [];
      if (Array.isArray(g.entries)) {
        for (var j = 0; j < g.entries.length; j++) {
          var entry = g.entries[j] || {};
          var detail = entry.detail || {};
          if (detail.kind !== 'href' || typeof detail.url !== 'string' || !detail.url) continue;
          var trusted = trustedDetailUrl(platform, detail.url, topUrl);
          if (!trusted) {
            diag.untrustedHref++;
            addReason('UNTRUSTED_HREF');
            continue;
          }
          var verified = platform === 'jd'
            ? validateJdDetailTargetUrl('jd', trusted, String(g.text || ''), topUrl)
            : trusted;
          if (!verified) {
            diag.untrustedHref++;
            addReason('JD_DETAIL_URL_REJECTED');
            continue;
          }
          candidates.push({ url: verified, priority: detailTargetPriority(platform, verified), order: j });
        }
      }
      candidates.sort(function (a, b) {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.order - b.order;
      });
      var chosen = candidates.length ? candidates[0].url : '';
      var chosenSource = chosen ? 'href' : '';
      if (!chosen && platform === 'jd') {
        var pre = jdTargetPrecheck(g, cls);
        if (!pre.ok) {
          addReason(pre.reason);
          diag.skipped++;
          continue;
        }
        var tokens = [];
        var seenToken = {};
        if (Array.isArray(g.entries)) {
          for (var ti = 0; ti < g.entries.length; ti++) {
            var tok = g.entries[ti] && typeof g.entries[ti].token === 'string' ? g.entries[ti].token : '';
            if (tok && !seenToken[tok]) { seenToken[tok] = true; tokens.push(tok); }
          }
        }
        var sd = l.sd;
        var hasAsyncCapture = !!(sd && typeof sd.captureJdDetailTargetAsync === 'function');
        if (!sd || (!hasAsyncCapture && typeof sd.captureJdDetailTarget !== 'function')) {
          addReason('JD_CAPTURE_UNAVAILABLE');
          diag.skipped++;
          continue;
        }
        var captured = null;
        if (hasAsyncCapture) {
          var capOpts = { platform: 'jd', tokens: tokens, allowPageNavigation: eligibleTotal === 1 && !!(options && options.allowOfficialOrderRoute), allowOfficialOrderRoute: !!(options && options.allowOfficialOrderRoute) };
          if (shouldCancel) capOpts.shouldCancel = shouldCancel;
          try { captured = await sd.captureJdDetailTargetAsync(capOpts); } catch (e3) { captured = null; }
        } else {
          try { captured = sd.captureJdDetailTarget({ platform: 'jd', tokens: tokens }); } catch (e3s) { captured = null; }
        }
        if (shouldCancel && shouldCancel()) break;
        if (!captured || typeof captured !== 'object' || typeof captured.url !== 'string' || !captured.url) {
          var rr = captured && typeof captured.reason === 'string' ? safeJdCaptureReason(captured.reason) : 'JD_CAPTURE_FAILED';
          addReason(rr);
          diag.skipped++;
          continue;
        }
        var verifiedCap = validateJdDetailTargetUrl('jd', captured.url, String(g.text || ''), topUrl);
        if (!verifiedCap) {
          addReason('JD_DETAIL_URL_REJECTED');
          diag.skipped++;
          continue;
        }
        chosen = verifiedCap;
        chosenSource = 'capture';
      }
      if (!chosen && platform === 'pdd' && Array.isArray(g.entries)) {
        var spaCandidates = [];
        for (var si = 0; si < g.entries.length; si++) {
          var sEntry = g.entries[si] || {};
          var sDetail = sEntry.detail || {};
          if (sDetail.kind !== 'spa') continue;
          var sToken = typeof sEntry.token === 'string' ? sEntry.token.trim() : '';
          if (!/^[A-Za-z0-9_-]{1,48}$/.test(sToken)) continue;
          var sMode = sEntry.entryMode === 'pddMore' ? 'pddMore' : '';
          spaCandidates.push({
            token: sToken,
            entryMode: sMode,
            priority: sMode === 'pddMore' ? 1 : 2,
            order: si
          });
        }
        spaCandidates.sort(function (a, b) {
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.order - b.order;
        });
        if (spaCandidates.length) {
          var chosenSpa = spaCandidates[0];
          var rawCardKey = typeof g.groupKey === 'string' ? g.groupKey.trim() : '';
          var safeCardKey = /^[A-Za-z0-9:_-]{1,48}$/.test(rawCardKey) ? rawCardKey : '';
          if (seenSpaTokens[chosenSpa.token] || (safeCardKey && seenSpaCardKeys[safeCardKey])) {
            diag.duplicates++;
            addReason('DUPLICATE_URL');
            continue;
          }
          if ((out.detailTargets.length + out.spaTargets.length) >= maxTargets) {
            addReason('TARGET_LIMIT');
            continue;
          }
          seenSpaTokens[chosenSpa.token] = true;
          if (safeCardKey) seenSpaCardKeys[safeCardKey] = true;
          var spaLabel = safeOrderLabel(cls.statusLabel || '') || '物流详情';
          out.spaTargets.push({
            token: chosenSpa.token,
            label: spaLabel,
            entryMode: chosenSpa.entryMode,
            cardKey: safeCardKey
          });
          diag.captured++;
          continue;
        }
      }
      if (!chosen) {
        addReason('NO_TRUSTED_HREF');
        diag.skipped++;
        continue;
      }
      if (chosenSource === 'href') diag.href++;
      else if (chosenSource === 'capture') diag.captured++;
      var duplicate = false;
      for (var d = 0; d < out.detailTargets.length; d++) {
        if (out.detailTargets[d].url === chosen) { duplicate = true; break; }
      }
      if (duplicate) {
        diag.duplicates++;
        addReason('DUPLICATE_URL');
        continue;
      }
      if ((out.detailTargets.length + out.spaTargets.length) >= maxTargets) {
        addReason('TARGET_LIMIT');
        continue;
      }
      var label = safeOrderLabel(cls.statusLabel || '');
      var targetLabel = label || (platform === 'jd' ? '订单详情' : '物流详情');
      out.detailTargets.push({ url: chosen, label: targetLabel });
      if (!out.autoDetailUrl) {
        out.autoDetailUrl = chosen;
        out.autoOrderStatusLabel = label;
      }
    }
    out.targetReason = (out.detailTargets.length || out.spaTargets.length) ? '' : safeTargetReason(buildDiag());
    return out;
  }

  function extractExplicitStatus(rawText) {
    var lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = oneLineLite(lines[i]);
      if (!line) continue;
      var m = /^(?:物流状态|当前状态|包裹状态|配送状态|物流进展|最新状态|订单状态|状态)\s*[:：]\s*(.{1,80})$/.exec(line);
      if (m) {
        var st = extractStatusFromText(m[1]);
        if (st) return st;
      }
    }
    return '';
  }

  function buildDetailView(platform, driverResult, opts) {
    var l = getLibs();
    if (!l.sc || !l.dc || !l.sd) return null;
    var dr = driverResult && typeof driverResult === 'object' ? driverResult : {};
    var state = typeof dr.state === 'string' ? dr.state : 'unrecognized';
    var normalized;
    if (state === 'ok' || state === 'partial') normalized = 'ok';
    else if (state === 'no_logistics' || state === 'timeout' || state === 'ambiguous' || state === 'unrecognized') normalized = state;
    else normalized = 'unrecognized';

    var rawPackages = Array.isArray(dr.packages) ? dr.packages : [];
    if (l.sc && typeof l.sc.cutModuleRecommendText === 'function') {
      var cutPackages = [];
      for (var rpi = 0; rpi < rawPackages.length; rpi++) {
        cutPackages.push(typeof rawPackages[rpi] === 'string'
          ? l.sc.cutModuleRecommendText(platform, rawPackages[rpi])
          : rawPackages[rpi]);
      }
      rawPackages = cutPackages;
    }
    var blocks;
    var failureReason = '';
    if (rawPackages.length) {
      blocks = rawPackages.slice(0, 10);
    } else {
      var missingState = (normalized === 'unrecognized' || normalized === 'ambiguous') ? 'recognition_failed' : 'no_logistics';
      try {
        failureReason = l.dc.normalizeFailureReasonForState(normalized, dr.reasonCode || '');
      } catch (e) { failureReason = ''; }
      if (!failureReason) {
        failureReason = normalized === 'no_logistics' ? 'EXPLICIT_NO_LOGISTICS'
          : (normalized === 'timeout' ? 'DETAIL_EMPTY_SHELL'
            : (normalized === 'ambiguous' ? 'MULTIPLE_PACKAGES_UNSPLIT' : 'NO_LOGISTICS_IDENTIFIER'));
      }
      var missing;
      try { missing = l.dc.makeMissingPackage(missingState, failureReason); } catch (e2) {
        missing = { state: missingState, stateLabel: missingState === 'recognition_failed' ? '识别失败' : '无物流', carrier: '未识别快递公司', latestNode: '未读取到物流信息', latestNodeTime: '', pickupPoint: '未识别取件位置', pickupCode: '', hasPickupCode: false, hasLogistics: false, eventsCount: 0, failureReason: failureReason, failureReasonLabel: '', dedupeKey: missingState };
      }
      blocks = [missing];
    }

    var orderStatusLabel = safeOrderLabel(opts && opts.orderStatusLabel);
    var core;
    try { core = buildCompatCore(platform); } catch (e3) { return null; }
    var parsedPackages = [];
    var seen = {};
    for (var bi = 0; bi < blocks.length; bi++) {
      var block = blocks[bi];
      var pkg;
      var explicitStatus = '';
      try {
        if (typeof block === 'string') {
          explicitStatus = extractExplicitStatus(block);
          pkg = l.dc.buildPackageFromText(core, platform, block, { allowTraceOnly: true });
        } else if (block && typeof block === 'object' && block.state) {
          pkg = block;
        } else {
          pkg = l.dc.makeMissingPackage('no_logistics', 'NO_LOGISTICS_IDENTIFIER');
        }
      } catch (e4) {
        pkg = null;
      }
      if (!pkg || typeof pkg !== 'object') continue;
      if (pkg.state === 'ok' || pkg.state === 'no_pickup_code') {
        var dedupeKey = pkg.dedupeKey || [pkg.carrier, pkg.latestNode, pkg.pickupPoint, pkg.pickupCode].join('|');
        if (hasOwn(seen, dedupeKey)) continue;
        seen[dedupeKey] = true;
      }
      parsedPackages.push({ pkg: pkg, explicitStatus: explicitStatus });
    }
    if (!parsedPackages.length) {
      parsedPackages.push({ pkg: l.dc.makeMissingPackage('recognition_failed', 'DETAIL_PARSE_FAILED'), explicitStatus: '' });
    }

    var currentOnly = !!(opts && opts.scope === 'current');
    var uiPackages = [];
    var readableCount = 0;
    for (var i = 0; i < parsedPackages.length; i++) {
      var item = parsedPackages[i];
      var p = item.pkg || {};
      var pState = typeof p.state === 'string' ? p.state : 'recognition_failed';
      var readable = pState === 'ok' || pState === 'no_pickup_code' || pState === 'trace_only';
      var pickupCode = readable ? sanitizePickupCodeForUi(p.pickupCode) : '';
      var latestNode = safeUiField(p.latestNode, 160);
      var traceStatus = deriveLogisticsStatus(latestNode, p.pickupPoint, pickupCode);
      var explicitStage = item.explicitStatus ? statusStageRank(deriveLogisticsStatus(item.explicitStatus, '', '')) : 0;
      var traceStage = traceStatus ? statusStageRank(traceStatus) : 0;
      var status = '';
      if (item.explicitStatus && traceStatus) {
        status = traceStage > explicitStage ? traceStatus : item.explicitStatus;
      } else {
        status = item.explicitStatus || traceStatus;
      }
      if (!status) {
        if (pState === 'trace_only') status = '仅物流轨迹';
        else if (pState === 'ok' || pState === 'no_pickup_code') status = '已读取物流';
        else status = safeUiField(p.stateLabel, 24);
      }
      if (readable) readableCount++;
      if (uiPackages.length >= MAX_UI_PACKAGES) continue;
      uiPackages.push({
        state: pState,
        stateLabel: safeUiField(p.stateLabel, 24),
        logisticsStatus: status,
        pickupCode: pickupCode,
        hasPickupCode: !!pickupCode,
        pickupPoint: safeUiField(p.pickupPoint, 80) || '未识别取件位置',
        carrier: safeUiField(p.carrier, 24) || '未识别快递公司',
        latestNode: latestNode || safeUiField(p.stateLabel, 24),
        latestNodeTime: safeUiField(p.latestNodeTime, 32),
        failureReasonLabel: safeUiField(p.failureReasonLabel, 80),
        historicalCodeWarning: (!currentOnly && pickupCode) ? '历史取件码仅作记录，不可用于取件' : ''
      });
    }

    var packageCount = Math.max(
      clampInt(parsedPackages.length, 0, 999),
      normalized === 'ok' ? clampInt(dr.declaredPackages, 0, 50) : 0
    );
    if (packageCount < uiPackages.length) packageCount = uiPackages.length;

    var outcome;
    if (readableCount > 0) outcome = 'ok';
    else if (normalized === 'no_logistics') outcome = 'no_logistics';
    else if (normalized === 'timeout') outcome = 'timeout';
    else outcome = 'recognition_failed';

    return {
      state: normalized,
      outcome: outcome,
      orderStatusLabel: orderStatusLabel,
      packageCount: packageCount,
      shown: uiPackages.length,
      packages: uiPackages,
      reason: failureReason
    };
  }

  function sanitizePickupCodeForUi(value) {
    var s = String(value == null ? '' : value).replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z0-9-]{1,20}$/.test(s)) return '';
    return isValidPickupCode(s) ? s : '';
  }

  /* ------------------------------ 页面级操作 ------------------------------ */

  function currentTopUrl() {
    try {
      if (root.location && typeof root.location.href === 'string') return root.location.href;
      if (root.window && root.window.location && typeof root.window.location.href === 'string') return root.window.location.href;
    } catch (e) { /* ignore */ }
    return '';
  }

  async function runListScan(opts, capturedEpoch) {
    var platform = opts && opts.platform;
    if (!validPlatform(platform)) return listResult(platform, 'failure', { reason: 'INVALID_PLATFORM', targetReason: 'INVALID_PLATFORM' });
    if (!libsReady()) return listResult(platform, 'failure', { reason: 'LIBS_MISSING', targetReason: 'LIBS_MISSING' });
    var l = getLibs();
    var topUrl = currentTopUrl();
    if (!topUrl || !l.sc.isPlatformHost(platform, topUrl)) {
      return listResult(platform, 'failure', { reason: 'UNTRUSTED_TOP_URL', targetReason: 'UNTRUSTED_TOP_URL' });
    }
    var kind = l.sc.urlKind(platform, topUrl);
    if (kind === 'login') return listResult(platform, 'login', { reason: 'LOGIN_REQUIRED', targetReason: 'LOGIN_REQUIRED' });
    if (kind === 'captcha') return listResult(platform, 'captcha', { reason: 'VERIFICATION_REQUIRED', targetReason: 'VERIFICATION_REQUIRED' });

    var isRescan = !!(opts && opts.isRescan);
    var prep;
    try {
      prep = await l.sd.prepareList({ platform: platform, mode: 'history', settleMs: isRescan ? 600 : (platform === 'taobao' ? 1100 : 1800), filterWaitMs: 0 });
    } catch (e) {
      return listResult(platform, 'failure', { reason: 'LIST_PREPARE_FAILED', targetReason: 'LIST_PREPARE_FAILED' });
    }
    if (isCancelled(capturedEpoch)) return listResult(platform, 'stopped', { reason: 'STOPPED', targetReason: 'STOPPED' });
    if (!prep || typeof prep !== 'object') return listResult(platform, 'failure', { reason: 'LIST_PREPARE_FAILED', targetReason: 'LIST_PREPARE_FAILED' });
    if (prep.state === 'login') return listResult(platform, 'login', { reason: 'LOGIN_REQUIRED', targetReason: 'LOGIN_REQUIRED' });
    if (prep.state === 'captcha') return listResult(platform, 'captcha', { reason: 'VERIFICATION_REQUIRED', targetReason: 'VERIFICATION_REQUIRED' });
    if (prep.state !== 'ok') return listResult(platform, 'failure', { reason: 'PAGE_UNEXPECTED', targetReason: 'PAGE_UNEXPECTED' });

    var scan;
    try {
      // 历史模式只读当前首屏订单；maxScrolls=0 不触发“加载更多/下一页”等任何自动点击。
      scan = await l.sd.scanPage({
        platform: platform,
        mode: 'history',
        maxScrolls: 0,
        isRescan: isRescan,
        renderWaitMs: platform === 'jd' ? 5000 : 10000,
        scrollWaitMs: 0,
        requestWaitMs: 800
      });
    } catch (e2) {
      return listResult(platform, 'failure', { reason: 'LIST_SCAN_FAILED', targetReason: 'LIST_SCAN_FAILED' });
    }
    if (isCancelled(capturedEpoch)) return listResult(platform, 'stopped', { reason: 'STOPPED', targetReason: 'STOPPED' });
    if (!scan || typeof scan !== 'object') return listResult(platform, 'failure', { reason: 'LIST_SCAN_FAILED', targetReason: 'LIST_SCAN_FAILED' });
    if (scan.state === 'login') return listResult(platform, 'login', { reason: 'LOGIN_REQUIRED', targetReason: 'LOGIN_REQUIRED' });
    if (scan.state === 'captcha') return listResult(platform, 'captcha', { reason: 'VERIFICATION_REQUIRED', targetReason: 'VERIFICATION_REQUIRED' });
    if (scan.state === 'empty') return listResult(platform, 'empty', { reason: 'EMPTY_LIST', targetReason: 'EMPTY_LIST' });
    if (scan.state !== 'ok') return listResult(platform, 'failure', { reason: 'LIST_UNRECOGNIZED', targetReason: 'SCAN_STATE_UNRECOGNIZED' });
    if (!Array.isArray(scan.cards) || !scan.cards.length) {
      return listResult(platform, 'failure', { reason: 'LIST_UNRECOGNIZED', targetReason: 'CARDS=0;GROUPS=0;TARGETS=0' });
    }

    var scope = effectiveScope(platform, opts && opts.scope);
    var jdDriverCfg = effectiveDriverConfig('jd');
    var allowOfficialOrderRoute = platform === 'jd' &&
      !(jdDriverCfg && jdDriverCfg.active && jdDriverCfg.windowOpenConfig &&
        jdDriverCfg.windowOpenConfig.allowOneShotNavigation === false);
    var classified = await classifyListCards(platform, scan.cards, topUrl, { allowOfficialOrderRoute: allowOfficialOrderRoute,
      scope: scope,
      shouldCancel: function () { return isCancelled(capturedEpoch); }
    });
    if (isCancelled(capturedEpoch)) return listResult(platform, 'stopped', { reason: 'STOPPED', targetReason: 'STOPPED' });
    if (!classified.orderCount) {
      return listResult(platform, 'failure', {
        reason: 'LIST_UNRECOGNIZED',
        targetReason: classified.targetReason || 'GROUPS=0;TARGETS=0'
      });
    }
    return listResult(platform, 'ok', {
      orderCount: classified.orderCount,
      eligibleCount: classified.eligibleCount,
      completedCount: classified.completedCount,
      excludedCount: classified.excludedCount,
      autoDetailUrl: classified.autoDetailUrl,
      autoOrderStatusLabel: classified.autoOrderStatusLabel,
      detailTargets: classified.detailTargets,
      spaTargets: classified.spaTargets,
      targetReason: classified.targetReason
    });
  }

  async function runDetailScan(opts, capturedEpoch) {
    var platform = opts && opts.platform;
    if (!validPlatform(platform)) {
      var bad = detailBase(platform);
      bad.reason = 'INVALID_PLATFORM';
      return bad;
    }
    if (!libsReady()) {
      var noLibs = detailBase(platform);
      noLibs.reason = 'LIBS_MISSING';
      return noLibs;
    }
    var l = getLibs();
    var topUrl = currentTopUrl();
    if (!l.sc.isPlatformHost(platform, topUrl)) {
      var untrusted = detailBase(platform);
      untrusted.state = 'unexpected_page';
      untrusted.reason = 'UNTRUSTED_TOP_URL';
      return untrusted;
    }
    var kind = l.sc.urlKind(platform, topUrl);
    if (kind === 'login') {
      var login = detailBase(platform);
      login.state = 'login';
      login.reason = 'LOGIN_REQUIRED';
      return login;
    }
    if (kind === 'captcha') {
      var captcha = detailBase(platform);
      captcha.state = 'captcha';
      captcha.reason = 'VERIFICATION_REQUIRED';
      return captcha;
    }

    var result;
    try {
      // 当前页必须由用户手动打开（或由列表可信直链自动进入）；这里不点击任何订单页按钮。
      result = await l.sd.extractDetail({
        platform: platform,
        historyMode: true,
        waitMs: 4500,
        clickWaitMs: 500
      });
    } catch (e) {
      var failed = detailBase(platform);
      failed.state = 'failure';
      failed.reason = 'DETAIL_DRIVER_ERROR';
      return failed;
    }
    if (isCancelled(capturedEpoch)) return stoppedResult('detailScan', platform);
    if (!result || typeof result !== 'object') {
      var emptyRes = detailBase(platform);
      emptyRes.state = 'failure';
      emptyRes.reason = 'DETAIL_DRIVER_ERROR';
      return emptyRes;
    }

    if (result.state === 'login') {
      var needLogin = detailBase(platform);
      needLogin.state = 'login';
      needLogin.reason = 'LOGIN_REQUIRED';
      return needLogin;
    }
    if (result.state === 'captcha') {
      var needVerify = detailBase(platform);
      needVerify.state = 'captcha';
      needVerify.reason = 'VERIFICATION_REQUIRED';
      return needVerify;
    }
    if (result.state === 'permission_denied') {
      var denied = detailBase(platform);
      denied.state = 'failure';
      denied.reason = 'PERMISSION_DENIED';
      return denied;
    }
    if (result.state === 'unexpected_page' || result.state === 'unsupported') {
      var unexpected = detailBase(platform);
      unexpected.state = 'unexpected_page';
      unexpected.reason = 'NOT_DETAIL_PAGE';
      return unexpected;
    }
    if (result.state === 'follow') {
      var follow = detailBase(platform);
      var followUrl = trustedDetailUrl(platform, result.detailUrl, topUrl);
      if (followUrl) {
        follow.state = 'follow';
        follow.followUrl = followUrl;
        follow.reason = 'FOLLOW_TRACKING_DETAIL';
      } else {
        follow.state = 'failure';
        follow.reason = 'DETAIL_FOLLOW_FAILED';
      }
      return follow;
    }

    var extractState = typeof result.state === 'string' ? result.state : '';
    var extractStates = ['ok', 'partial', 'no_logistics', 'timeout', 'ambiguous', 'unrecognized'];
    if (extractStates.indexOf(extractState) === -1) {
      var other = detailBase(platform);
      other.state = 'failure';
      other.reason = 'DETAIL_READ_FAILED';
      return other;
    }
    if ((extractState === 'ok' || extractState === 'partial') &&
      (!Array.isArray(result.packages) || !result.packages.length)) {
      result = {
        state: 'unrecognized',
        reasonCode: result.reasonCode || 'DETAIL_EMPTY',
        packages: [],
        declaredPackages: result.declaredPackages || 0
      };
    }

    var view = buildDetailView(platform, result, { orderStatusLabel: opts && opts.orderStatusLabel, scope: effectiveScope(platform, opts && opts.scope) });
    if (!view) {
      var viewFail = detailBase(platform);
      viewFail.state = 'failure';
      viewFail.reason = 'DETAIL_PARSE_FAILED';
      return viewFail;
    }
    var out = detailBase(platform);
    out.state = view.state;
    out.reason = view.reason || (result.reasonCode ? 'DETAIL_READ_FAILED' : '');
    out.outcome = view.outcome;
    out.orderStatusLabel = view.orderStatusLabel;
    out.packageCount = view.packageCount;
    out.shown = view.shown;
    out.packages = view.packages;
    return out;
  }

  async function runSpaDetailScan(opts, capturedEpoch) {
    var platform = opts && opts.platform;
    if (!validPlatform(platform)) {
      var bad = detailBase(platform);
      bad.reason = 'INVALID_PLATFORM';
      bad.restored = true;
      return bad;
    }
    if (!libsReady()) {
      var noLibs = detailBase(platform);
      noLibs.reason = 'LIBS_MISSING';
      noLibs.restored = true;
      return noLibs;
    }
    var l = getLibs();
    var topUrl = currentTopUrl();
    if (!l.sc.isPlatformHost(platform, topUrl)) {
      var untrusted = detailBase(platform);
      untrusted.state = 'unexpected_page';
      untrusted.reason = 'UNTRUSTED_TOP_URL';
      untrusted.restored = true;
      return untrusted;
    }
    var kind = l.sc.urlKind(platform, topUrl);
    if (kind === 'login') {
      var login = detailBase(platform);
      login.state = 'login';
      login.reason = 'LOGIN_REQUIRED';
      login.restored = true;
      return login;
    }
    if (kind === 'captcha') {
      var captcha = detailBase(platform);
      captcha.state = 'captcha';
      captcha.reason = 'VERIFICATION_REQUIRED';
      captcha.restored = true;
      return captcha;
    }
    var token = opts && typeof opts.token === 'string' ? opts.token.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(token)) {
      var badTok = detailBase(platform);
      badTok.state = 'failure';
      badTok.reason = 'CARD_TOKEN_MISSING';
      badTok.restored = true;
      return badTok;
    }
    if (!l.sd || typeof l.sd.processSpaDetail !== 'function') {
      var noSpa = detailBase(platform);
      noSpa.state = 'failure';
      noSpa.reason = 'DETAIL_DRIVER_ERROR';
      noSpa.restored = true;
      return noSpa;
    }

    var result;
    try {
      result = await l.sd.processSpaDetail({
        platform: platform,
        token: token,
        historyMode: true,
        waitMs: 4500,
        clickWaitMs: 450
      });
    } catch (e) {
      var failed = detailBase(platform);
      failed.state = 'failure';
      failed.reason = 'DETAIL_DRIVER_ERROR';
      failed.restored = false;
      return failed;
    }
    if (isCancelled(capturedEpoch)) return stoppedResult('detailScan', platform);
    if (!result || typeof result !== 'object') {
      var emptyRes = detailBase(platform);
      emptyRes.state = 'failure';
      emptyRes.reason = 'DETAIL_DRIVER_ERROR';
      emptyRes.restored = false;
      return emptyRes;
    }
    var restored = result.restored !== false;
    if (result.state === 'login') {
      var needLogin = detailBase(platform);
      needLogin.state = 'login';
      needLogin.reason = 'LOGIN_REQUIRED';
      needLogin.restored = restored;
      return needLogin;
    }
    if (result.state === 'captcha') {
      var needVerify = detailBase(platform);
      needVerify.state = 'captcha';
      needVerify.reason = 'VERIFICATION_REQUIRED';
      needVerify.restored = restored;
      return needVerify;
    }
    if (result.state === 'permission_denied') {
      var denied = detailBase(platform);
      denied.state = 'failure';
      denied.reason = 'PERMISSION_DENIED';
      denied.restored = restored;
      return denied;
    }
    var SAFE_SPA_REASONS = {
      SPA_DETAIL_NOT_OPENED: true,
      PDD_MORE_DETAIL_NOT_FOUND: true,
      PDD_MORE_DETAIL_UNSAFE: true,
      PDD_MORE_DETAIL_AMBIGUOUS: true,
      PDD_MORE_CONTROL_UNAVAILABLE: true,
      SPA_CONTROL_UNAVAILABLE: true,
      CARD_TOKEN_MISSING: true,
      SPA_DYNAMIC_TIMEOUT: true,
      SPA_UNTRUSTED_NAVIGATION: true,
      NOT_LIST_PAGE: true
    };
    if (result.state === 'unexpected_page' || result.state === 'unsupported') {
      var safeReason = result.state === 'unexpected_page'
        ? (SAFE_SPA_REASONS[result.reasonCode] ? result.reasonCode : 'NOT_LIST_PAGE')
        : (SAFE_SPA_REASONS[result.reasonCode] ? result.reasonCode : 'DETAIL_READ_FAILED');
      var unexpected = detailBase(platform);
      unexpected.state = 'unrecognized';
      unexpected.outcome = 'recognition_failed';
      unexpected.reason = safeReason;
      unexpected.restored = restored;
      return unexpected;
    }
    if (result.state === 'follow') {
      var follow = detailBase(platform);
      var followUrl = trustedDetailUrl(platform, result.detailUrl, topUrl);
      if (followUrl) {
        follow.state = 'follow';
        follow.followUrl = followUrl;
        follow.reason = 'FOLLOW_TRACKING_DETAIL';
      } else {
        follow.state = 'failure';
        follow.reason = 'DETAIL_FOLLOW_FAILED';
      }
      follow.restored = restored;
      return follow;
    }
    var extractState = typeof result.state === 'string' ? result.state : '';
    var extractStates = ['ok', 'partial', 'no_logistics', 'timeout', 'ambiguous', 'unrecognized'];
    if (extractStates.indexOf(extractState) === -1) {
      var other = detailBase(platform);
      other.state = 'failure';
      other.reason = 'DETAIL_READ_FAILED';
      other.restored = restored;
      return other;
    }
    if ((extractState === 'ok' || extractState === 'partial') &&
      (!Array.isArray(result.packages) || !result.packages.length)) {
      result = {
        state: 'unrecognized',
        reasonCode: result.reasonCode || 'DETAIL_EMPTY',
        packages: [],
        declaredPackages: result.declaredPackages || 0
      };
    }
    var view = buildDetailView(platform, result, { orderStatusLabel: opts && opts.orderStatusLabel, scope: effectiveScope(platform, opts && opts.scope) });
    if (!view) {
      var viewFail = detailBase(platform);
      viewFail.state = 'failure';
      viewFail.reason = 'DETAIL_PARSE_FAILED';
      viewFail.restored = restored;
      return viewFail;
    }
    var out = detailBase(platform);
    out.state = view.state;
    out.reason = view.reason || (result.reasonCode ? 'DETAIL_READ_FAILED' : '');
    out.outcome = view.outcome;
    out.orderStatusLabel = view.orderStatusLabel;
    out.packageCount = view.packageCount;
    out.shown = view.shown;
    out.packages = view.packages;
    out.restored = restored;
    return out;
  }

  /* ------------------------------ 异步任务启动与轮询 ------------------------------ */

  function pruneJobs() {
    var ids = Object.keys(jobs);
    if (ids.length <= JOB_HISTORY_LIMIT) return;
    ids.sort(function (a, b) { return (jobs[a].seq || 0) - (jobs[b].seq || 0); });
    for (var i = 0; i < ids.length && Object.keys(jobs).length > JOB_HISTORY_LIMIT; i++) {
      var id = ids[i];
      if (jobs[id] && jobs[id].done) delete jobs[id];
    }
  }

  function startJob(kind, params, jobId) {
    var id = typeof jobId === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(jobId)
      ? jobId
      : ('j' + (++jobSeq));
    var p = params && typeof params === 'object' ? params : {};
    var platform = typeof p.platform === 'string' ? p.platform : '';
    var job = {
      id: id,
      seq: ++jobSeq,
      epoch: epoch,
      kind: kind,
      platform: platform,
      done: false,
      result: null
    };
    jobs[id] = job;
    pruneJobs();
    var run;
    var scope = p.scope === 'current' ? 'current' : (p.scope === 'history' ? 'history' : '');
    if (kind === 'listScan') {
      run = runListScan({ platform: platform, isRescan: p.isRescan === true, scope: scope }, job.epoch);
    } else if (kind === 'detailScan') {
      run = runDetailScan({
        platform: platform,
        orderStatusLabel: safeOrderLabel(p.orderStatusLabel || ''),
        source: p.source === 'auto' ? 'auto' : 'manual',
        scope: scope
      }, job.epoch);
    } else if (kind === 'spaDetail') {
      run = runSpaDetailScan({
        platform: platform,
        token: typeof p.token === 'string' ? p.token : '',
        orderStatusLabel: safeOrderLabel(p.orderStatusLabel || ''),
        scope: scope
      }, job.epoch);
    } else {
      run = Promise.resolve({ state: 'error', reason: 'UNKNOWN_JOB', platform: platform });
    }
    run.then(function (res) {
      if (job.epoch !== epoch || jobs[id] !== job) return;
      if (!res || typeof res !== 'object') {
        job.result = kind === 'listScan'
          ? listResult(platform, 'failure', { reason: 'SCRIPT_ERROR' })
          : (function () { var f = detailBase(platform); f.reason = 'SCRIPT_ERROR'; return f; })();
      } else {
        job.result = res;
      }
      job.done = true;
    }, function () {
      if (job.epoch !== epoch || jobs[id] !== job) return;
      job.result = kind === 'listScan'
        ? listResult(platform, 'failure', { reason: 'SCRIPT_ERROR' })
        : (function () { var f = detailBase(platform); f.reason = 'SCRIPT_ERROR'; return f; })();
      job.done = true;
    });
    return id;
  }

  function getJob(jobId) {
    var id = typeof jobId === 'string' ? jobId : '';
    var job = hasOwn(jobs, id) ? jobs[id] : null;
    if (!job) return { exists: false, id: id, done: true, result: null };
    return {
      exists: true,
      id: job.id,
      done: !!job.done,
      result: job.done && job.result ? job.result : null
    };
  }

  function cancelAll() {
    epoch++;
    var ids = Object.keys(jobs);
    for (var i = 0; i < ids.length; i++) {
      var job = jobs[ids[i]];
      if (job && !job.done) {
        job.done = true;
        job.result = stoppedResult(job.kind, job.platform);
      }
    }
    return epoch;
  }

  // 供原生在加载可信详情直链前二次核对（纯本地判断，不发请求）。
  function checkDetailUrl(platform, url) {
    return !!trustedDetailUrl(platform, url, '');
  }

  function platformForUrl(url) {
    var l = getLibs();
    if (!l.sc || typeof url !== 'string') return '';
    for (var i = 0; i < PLATFORM_IDS.length; i++) {
      try {
        if (l.sc.isPlatformHost(PLATFORM_IDS[i], url)) return PLATFORM_IDS[i];
      } catch (e) { /* ignore */ }
    }
    return '';
  }

  var api = {
    version: VERSION,
    PLATFORM_IDS: PLATFORM_IDS,
    PLATFORM_LABELS: PLATFORM_LABELS,
    MAX_UI_PACKAGES: MAX_UI_PACKAGES,
    startJob: startJob,
    getJob: getJob,
    cancelAll: cancelAll,
    checkDetailUrl: checkDetailUrl,
    platformForUrl: platformForUrl,
    _internals: {
      buildCompatCore: buildCompatCore,
      parseTraceEvents: parseTraceEvents,
      extractPickupPointValue: extractPickupPointValue,
      sanitizePickupPoint: sanitizePickupPoint,
      extractStatusFromText: extractStatusFromText,
      extractExplicitStatus: extractExplicitStatus,
      sanitizePickupCodeForUi: sanitizePickupCodeForUi,
      trustedDetailUrl: trustedDetailUrl,
      classifyListCards: classifyListCards,
      classifyCurrentOrderCard: classifyCurrentOrderCard,
      resolveCarrierForText: resolveCarrierForText,
      buildDetailView: buildDetailView,
      listResult: listResult,
      detailBase: detailBase,
      safeUiField: safeUiField
    }
  };
  return api;
});
