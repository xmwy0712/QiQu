/*
 * 齐取 · 可移植核心（浏览器 / Node 通用）
 * 纯函数，不访问 DOM、chrome.*、网络、URL 参数或本机文件。
 * 浏览器：<script src="core/qiqu-core.js"></script> 后使用 globalThis.QiquCore
 * Node：const core = require('./extension/core/qiqu-core.js')
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 1. 常量与数据白名单
   * ------------------------------------------------------------------ */

  var STORAGE_KEY = 'qiqu.records.v1';
  var MAX_RECORDS = 5000;
  var MAX_PARSE_LENGTH = 80000;

  var PLATFORM_ORDER = ['taobao', 'tmall', 'jd', 'pdd', 'other'];
  var SITE_PLATFORM_IDS = ['taobao', 'tmall', 'jd', 'pdd'];

  // 页面扫描只允许这些正规域及其子域；other 仅用于手动粘贴记录。
  var PLATFORMS = {
    taobao: { id: 'taobao', label: '淘宝', domains: ['taobao.com'] },
    tmall: { id: 'tmall', label: '天猫', domains: ['tmall.com'] },
    jd: { id: 'jd', label: '京东', domains: ['jd.com'] },
    pdd: { id: 'pdd', label: '拼多多', domains: ['yangkeduo.com', 'pinduoduo.com'] },
    other: { id: 'other', label: '其他', domains: [] }
  };

  var STATUS = { PENDING: 'pending', TRANSIT: 'transit', PICKED: 'picked' };
  var STATUS_LABELS = { pending: '待取', transit: '在途', picked: '已取' };
  var DEFAULT_SUMMARY = { pending: '待取件', transit: '运输中', picked: '已取件' };
  var CANONICAL_SUMMARIES = {
    pending: ['待取件', '快件已到取件点，待取件', '已签收，待取件'],
    transit: ['运输中', '派送中', '已揽收'],
    picked: ['已取件']
  };

  // 唯一允许写入 storage.local 的内容字段（updatedAt 在生成记录时加入）。
  // events 仅保留脱敏后的物流节点；packageIndex/packageCount 只表示同一订单内的包裹序号，不保存订单号。
  var RECORD_FIELDS = [
    'platform', 'carrier', 'trackingNo', 'pickupPoint', 'pickupCode',
    'status', 'summary', 'eventAt', 'events', 'packageIndex', 'packageCount', 'updatedAt'
  ];
  var MAX_LOGISTICS_EVENTS = 12;

  var CARRIER_DEFS = [
    { name: '顺丰速运', aliases: ['顺丰速运', '顺丰快递', '顺丰速递', '顺丰'] },
    { name: '京东物流', aliases: ['京东物流', '京东快递', '京东快运', '京东'] },
    { name: '韵达快递', aliases: ['韵达快递', '韵达速递', '韵达快运', '韵达'] },
    { name: '中通快递', aliases: ['中通快递', '中通速递', '中通快运', '中通'] },
    { name: '圆通速递', aliases: ['圆通速递', '圆通快递', '圆通'] },
    { name: '申通快递', aliases: ['申通快递', '申通速递', '申通'] },
    { name: '极兔速递', aliases: ['极兔速递', '极兔快递', '极兔'] },
    { name: '邮政EMS', aliases: ['中国邮政速递物流', '中国邮政EMS', '中国邮政快递包裹', '中国邮政普通包裹', '中国邮政包裹', 'EMS特快专递', '邮政特快专递', '邮政标准快递', '邮政EMS', 'EMS', '邮政快递包裹', '邮政普通包裹', '邮政包裹', '邮政速递', '邮政平邮', '邮政小包', '中国邮政', '邮政'] },
    { name: '德邦快递', aliases: ['德邦快递', '德邦物流', '德邦'] },
    { name: '菜鸟速递', aliases: ['菜鸟速递', '菜鸟直送', '丹鸟'] },
    { name: '丰网速运', aliases: ['丰网速运', '丰网'] },
    { name: '百世快递', aliases: ['百世快递', '百世快运', '百世汇通', '百世'] },
    { name: '宅急送', aliases: ['宅急送'] },
    { name: '跨越速运', aliases: ['跨越速运', '跨越'] },
    { name: '安能物流', aliases: ['安能物流', '安能'] },
    { name: '优速快递', aliases: ['优速快递', '优速物流', '优速'] },
    { name: '天天快递', aliases: ['天天快递'] },
    { name: '递四方', aliases: ['递四方', '4PX'] },
    { name: '顺心捷达', aliases: ['顺心捷达'] },
    { name: '信丰物流', aliases: ['信丰物流', '信丰'] },
    { name: '壹米滴答', aliases: ['壹米滴答'] },
    { name: '中铁快运', aliases: ['中铁快运'] }
  ];

  var CARRIER_ALIAS_LOOKUP = {};
  var CARRIER_ALIAS_SET = {};
  CARRIER_DEFS.forEach(function (def) {
    def.aliases.concat([def.name]).forEach(function (alias) {
      CARRIER_ALIAS_LOOKUP[alias.toUpperCase()] = def.name;
      CARRIER_ALIAS_SET[alias] = true;
    });
  });
  var CARRIER_ALIASES = Object.keys(CARRIER_ALIAS_SET).sort(function (a, b) {
    return b.length - a.length;
  });

  var PICKUP_LABELS = ['取件码', '取货码', '取件号', '提货码', '领取码', '自提码', '取件密码', '开柜码', '取件口令']
    .sort(function (a, b) { return b.length - a.length; });

  var WAYBILL_LABELS = [
    '快递运单号', '物流运单号', '运单编号', '快递单号', '物流单号',
    '包裹单号', '货运单号', '快递编号', '物流编号', '运单号'
  ].sort(function (a, b) { return b.length - a.length; });

  var PREFIX_PATTERNS = [
    { source: '(^|[^A-Za-z0-9])(JD[A-Za-z0-9]{8,20})(?![A-Za-z0-9])', carrier: '京东物流' },
    { source: '(^|[^A-Za-z0-9])(SF\\d{10,18})(?![A-Za-z0-9])', carrier: '顺丰速运' },
    { source: '(^|[^A-Za-z0-9])(YT\\d{10,18})(?![A-Za-z0-9])', carrier: '圆通速递' },
    { source: '(^|[^A-Za-z0-9])(JT\\d{10,18})(?![A-Za-z0-9])', carrier: '极兔速递' }
  ];

  /* ------------------------------------------------------------------ *
   * 2. 通用文本、域名工具
   * ------------------------------------------------------------------ */

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function normalizeText(raw) {
    if (typeof raw !== 'string') return '';
    var t = raw.replace(/\r\n?/g, '\n');
    // 全角 ASCII（数字、字母、冒号、竖线、括号等）转半角；中文标点（，。；【】等）保留。
    t = t.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
    t = t.replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, ' ');
    t = t.replace(/[\u200c\u200d\ufeff]/g, '');
    t = t.replace(/[ \t]+\n/g, '\n');
    return t.trim();
  }

  function cleanOneLine(raw) {
    return normalizeText(raw == null ? '' : String(raw)).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function normalizeHostname(hostname) {
    if (typeof hostname !== 'string') return '';
    var h = hostname.trim().toLowerCase();
    if (h.length > 253) return '';
    if (h.charAt(h.length - 1) === '.') h = h.slice(0, -1); // 允许 FQDN 末尾单点
    if (!h || h.charAt(0) === '.' || h.indexOf('..') !== -1) return '';
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(h)) {
      return '';
    }
    return h;
  }

  // hostname 精确边界：host === 域名，或 host 以 ".域名" 结尾。
  function matchPlatform(hostname) {
    var h = normalizeHostname(hostname);
    if (!h) return null;
    for (var i = 0; i < SITE_PLATFORM_IDS.length; i++) {
      var id = SITE_PLATFORM_IDS[i];
      var domains = PLATFORMS[id].domains;
      for (var j = 0; j < domains.length; j++) {
        var base = domains[j];
        if (h === base || h.slice(-(base.length + 1)) === '.' + base) return id;
      }
    }
    return null;
  }

  // 只取 protocol 与 hostname；path/query/hash 全部丢弃，绝不读取 URL 参数。
  function matchPlatformFromUrl(urlString) {
    if (typeof urlString !== 'string' || !urlString) return null;
    var parsed;
    try {
      parsed = new URL(urlString);
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return matchPlatform(parsed.hostname);
  }

  function isAllowedUrl(urlString) {
    return matchPlatformFromUrl(urlString) !== null;
  }

  function normalizePlatform(value) {
    if (typeof value !== 'string') return 'other';
    var v = value.trim();
    var lower = v.toLowerCase();
    if (hasOwn(PLATFORMS, lower)) return lower;
    if (v === '淘宝') return 'taobao';
    if (v === '天猫') return 'tmall';
    if (v === '京东') return 'jd';
    if (v === '拼多多') return 'pdd';
    if (v === '其他') return 'other';
    return 'other';
  }

  function platformLabel(value) {
    return PLATFORMS[normalizePlatform(value)].label;
  }

  function normalizeStatus(value) {
    if (typeof value !== 'string') return '';
    var v = value.trim().toLowerCase();
    if (v === 'pending' || v === '待取' || v === '待取件') return 'pending';
    if (v === 'transit' || v === '在途' || v === '运输中' || v === '派送中') return 'transit';
    if (v === 'picked' || v === '已取' || v === '已取件') return 'picked';
    return '';
  }

  function statusRank(status) {
    if (status === 'picked') return 3;
    if (status === 'pending') return 2;
    if (status === 'transit') return 1;
    return 0;
  }

  function resolveNow(input) {
    if (input === undefined || input === null) return new Date();
    var d = input instanceof Date ? input : new Date(input);
    return isNaN(d.getTime()) ? new Date() : d;
  }

  // 统一以北京时间输出 YYYY-MM-DD HH:mm:ss（不依赖运行环境时区）。
  function formatBeijingDateTime(input) {
    var d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return '';
    var b = new Date(d.getTime() + 8 * 3600 * 1000);
    return b.getUTCFullYear() + '-' + pad2(b.getUTCMonth() + 1) + '-' + pad2(b.getUTCDate()) +
      ' ' + pad2(b.getUTCHours()) + ':' + pad2(b.getUTCMinutes()) + ':' + pad2(b.getUTCSeconds());
  }

  function normalizeIsoTimestamp(value) {
    if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return '';
    var d = value instanceof Date ? value : new Date(value);
    if (isNaN(d.getTime())) return '';
    return d.toISOString();
  }

  function isValidCanonicalDateTime(value) {
    if (typeof value !== 'string') return false;
    var m = /^(20\d{2})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], se = +m[6];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return false;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  /* ------------------------------------------------------------------ *
   * 3. 取件码（避免把验证码、手机号、订单号当取件码）
   * ------------------------------------------------------------------ */

  var PICKUP_LABEL_SOURCE = PICKUP_LABELS.map(escapeRegExp).join('|');
  var WAYBILL_LABEL_SOURCE = WAYBILL_LABELS.map(escapeRegExp).join('|');
  var CARRIER_ALIAS_SOURCE = CARRIER_ALIASES.map(escapeRegExp).join('|');

  var PICKUP_CONTEXT_RE = /取件|取货|取码|货架码|凭码|领取|驿站|快递柜|自提|代收|菜鸟|丰巢|兔喜|妈妈驿站|服务站|收发室|快递超市|柜机/;
  var PROMO_RE = /优惠券|红包|礼包|福利|奖励|金币|积分|现金|抽奖|活动|会员|权益|领券|满减|立减/;
  var VERIFY_RE = /验证码|校验码|动态码|支付密码|登录密码|安全码/;

  function normalizePickupCodeRaw(value) {
    if (value === undefined || value === null) return '';
    var t = String(value).replace(/[\s\u3000]+/g, '').toUpperCase();
    t = t.replace(/^[【\[（(]+/, '').replace(/[】\]）)]+$/, '');
    return t.trim();
  }

  // 取件码格式：
  //  - 无连字符：4–12 位字母数字（至少 3 位数字）
  //  - 连字符：1–4 段字母数字，如 3-5-216；纯数字 3 段须符合菜鸟货架码形态（1–2 位-1–3 位-2–4 位）
  //  - 手机号、日期、全零串一律拒绝
  function validatePickupCode(value, labeled) {
    var t = normalizePickupCodeRaw(value);
    if (!t || t.length < 4 || t.length > 16) return '';
    if (!/^[A-Z0-9][A-Z0-9-]*$/.test(t)) return '';
    if (t.charAt(0) === '-' || t.charAt(t.length - 1) === '-' || t.indexOf('--') !== -1) return '';
    var digits = t.replace(/[^0-9]/g, '');
    if (digits.length < 3 || /^0+$/.test(digits)) return '';
    // 手机号：纯 11 位或 3-4-4 分隔形式
    if (/^[0-9-]+$/.test(t) && digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) return '';
    if (t.indexOf('-') !== -1) {
      var parts = t.split('-');
      if (parts.length < 2 || parts.length > 4) return '';
      for (var i = 0; i < parts.length; i++) {
        if (!/^[A-Z0-9]{1,4}$/.test(parts[i])) return '';
      }
      if (/^[0-9-]+$/.test(t)) {
        if (parts.length !== 3) {
          if (!labeled) return '';
        } else {
          if (parts[0].length > 2 || parts[1].length > 3 || parts[2].length < 2 || parts[2].length > 4) return '';
          // 形如 2026-01-05 或 01-05-2026 的日期
          if (parts[2].length === 4 && +parts[2] >= 1900 && +parts[2] <= 2099) return '';
          if (!labeled) {
            var a = +parts[0], b = +parts[1], c = +parts[2];
            // 无标签兜底时，排除 26-01-05 / 12-03-25 这类日期形态
            if (parts[0].length === 2 && parts[1].length === 2 && parts[2].length === 2 &&
              a >= 1 && a <= 31 && b >= 1 && b <= 12 && c >= 1 && c <= 31) return '';
          }
        }
      }
      return t;
    }
    if (!/^[A-Z0-9]+$/.test(t)) return '';
    if (t.length < 4 || t.length > 12) return '';
    return t;
  }

  function normalizePickupCode(value) {
    return validatePickupCode(value, true);
  }

  var STALE_CODE_BEFORE_RE = /(?:原|旧|历史|失效|作废|过期)\s*$/;
  var STALE_CODE_AFTER_RE = /^[\s（(\[【,，:：-]{0,4}(?:已失效|已作废|已过期|已取消|已撤销|失效|作废|无效)/;

  function isInvalidatedCodeMatch(text, startIdx, endIdx) {
    var lineStart = startIdx > 0 ? text.lastIndexOf('\n', startIdx - 1) + 1 : 0;
    var lineEnd = text.indexOf('\n', endIdx);
    if (lineEnd === -1) lineEnd = text.length;
    var before = text.slice(lineStart, startIdx);
    var after = text.slice(endIdx, lineEnd);
    return STALE_CODE_BEFORE_RE.test(before) || STALE_CODE_AFTER_RE.test(after);
  }

  function findLabeledPickupCodes(text) {
    var re = new RegExp(
      '(?:' + PICKUP_LABEL_SOURCE + ')[ \\t]*(?:(?:为|是)[ \\t]*)?[:=]?[ \\t]*(?:\\n[ \\t]*)?([A-Za-z0-9][A-Za-z0-9-]{2,17})',
      'g'
    );
    var out = [];
    var m;
    while ((m = re.exec(text)) !== null) {
      if (isInvalidatedCodeMatch(text, m.index, m.index + m[0].length)) {
        if (m.index === re.lastIndex) re.lastIndex++;
        continue;
      }
      var token = validatePickupCode(m[1], true);
      if (token) out.push({ value: token, labeled: true });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return out;
  }

  // 无“取件码”标签时的兜底：仅接受同一行带有取件语境、且形如 3-5-216 的菜鸟货架码。
  function findUnlabeledCainiaoCodes(text) {
    var lines = text.split('\n');
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!PICKUP_CONTEXT_RE.test(line)) continue;
      if (VERIFY_RE.test(line)) continue;
      var re = /(^|[^0-9A-Za-z-])(\d{1,2})-(\d{1,3})-(\d{2,4})(?=$|[^0-9A-Za-z-])/g;
      var m;
      while ((m = re.exec(line)) !== null) {
        var before = line.slice(0, m.index + m[1].length);
        var after = line.slice(m.index + m[0].length);
        if (/(?:小区|花园|大厦|广场|宿舍|公寓|栋|幢|单元|室|楼|路|街|巷|弄|门牌|地址|规格|尺寸|型号|重|长|宽|高|满|减)\s*$/.test(before)) continue;
        if (/^\s*(?:号楼|号院|栋|幢|座|单元|室|层|楼|弄|巷|号|店|铺|门|区|路|街|米|厘米|毫米|cm|mm|kg|g|ml|l|元|块|件|个|只|盒|瓶|袋|箱|年|月|日|时|分|秒)/i.test(after)) continue;
        var token = validatePickupCode(m[2] + '-' + m[3] + '-' + m[4], false);
        if (token) out.push({ value: token, labeled: false });
        if (m.index === re.lastIndex) re.lastIndex++;
      }
    }
    return out;
  }

  function extractPickupCode(text) {
    var labeled = findLabeledPickupCodes(text);
    var picks = labeled.length ? labeled : findUnlabeledCainiaoCodes(text);
    var seen = {};
    var values = [];
    picks.forEach(function (p) {
      if (!seen[p.value]) {
        seen[p.value] = true;
        values.push(p.value);
      }
    });
    if (values.length > 1) return { value: '', ambiguous: true, values: values };
    return { value: values[0] || '', ambiguous: false, values: values };
  }

  /* ------------------------------------------------------------------ *
   * 4. 运单号与承运商（避免把手机号、订单号、验证码当运单号）
   * ------------------------------------------------------------------ */

  function normalizeTrackingNo(value) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/[\s+\-]+/g, '').toUpperCase();
  }

  function inferCarrierFromTrackingNo(trackingNo) {
    var t = normalizeTrackingNo(trackingNo);
    if (/^JD[A-Z0-9]{8,}$/.test(t)) return '京东物流';
    if (/^SF\d{10,}$/.test(t)) return '顺丰速运';
    if (/^YT\d{10,}$/.test(t)) return '圆通速递';
    if (/^JT\d{10,}$/.test(t)) return '极兔速递';
    return '';
  }

  function validateTrackingNo(value) {
    var t = normalizeTrackingNo(value);
    if (!t) return '';
    if (!/^[A-Z0-9]{8,24}$/.test(t)) return '';
    if (/^0+$/.test(t)) return '';
    var digits = t.replace(/[^0-9]/g, '');
    if (digits.length < 6) return '';
    // 手机号、86 前缀手机号、400/800 热线
    if (/^(?:86)?1[3-9]\d{9}$/.test(t)) return '';
    if (/^(?:400|800)\d{7}$/.test(t)) return '';
    if (/^[0-9]+$/.test(t)) {
      if (t.length < 10 || t.length > 20) return '';
      if (t.charAt(0) === '0') return ''; // 区号带前导 0 的座机/服务号、0086 国际前缀手机号等
      return t;
    }
    if (digits.length < 8) return '';
    return t;
  }

  function extractWaybills(text) {
    var map = {};
    var order = [];

    function add(rawToken, carrier, source) {
      var value = validateTrackingNo(rawToken);
      if (!value) return;
      if (!map[value]) {
        map[value] = { value: value, carrier: carrier || '', source: source || 'label' };
        order.push(value);
      } else if (source === 'prefix') {
        map[value].carrier = carrier || map[value].carrier;
        map[value].source = 'prefix';
      } else if (source === 'carrier' && map[value].source !== 'prefix') {
        map[value].carrier = carrier || map[value].carrier;
        if (map[value].source !== 'carrier') map[value].source = 'carrier';
      }
    }

    // 4.1 承运商名 + 同一行紧跟单号（允许无空格，如“京东物流JD...”）
    var carrierSource = '(^|[^A-Za-z0-9])(' + CARRIER_ALIAS_SOURCE + ')[ \\t]*(?:(?:为|是)[ \\t]*)?[:=]?[ \\t]*([A-Za-z0-9]{6,24})(?![A-Za-z0-9])';
    var carrierRe = new RegExp(carrierSource, 'gi');
    var m;
    while ((m = carrierRe.exec(text)) !== null) {
      var alias = m[2];
      var canonical = CARRIER_ALIAS_LOOKUP[alias.toUpperCase()] || '';
      add(m[3], canonical, 'carrier');
    }

    // 4.2 通用“运单号/快递单号”标签
    var labelSource = '(?:' + WAYBILL_LABEL_SOURCE + ')[ \\t]*(?:(?:为|是)[ \\t]*)?[:=]?[ \\t]*(?:\\n[ \\t]*)?([A-Za-z0-9]{6,24})(?![A-Za-z0-9])';
    var labelRe = new RegExp(labelSource, 'gi');
    while ((m = labelRe.exec(text)) !== null) {
      add(m[1], '', 'label');
    }

    // 4.3 强前缀：JD（京东物流）以及 SF / YT / JT
    PREFIX_PATTERNS.forEach(function (def) {
      var re = new RegExp(def.source, 'gi');
      var pm;
      while ((pm = re.exec(text)) !== null) {
        add(pm[2], def.carrier, 'prefix');
      }
    });

    var list = order.map(function (value) {
      var entry = map[value];
      entry.carrier = inferCarrierFromTrackingNo(value) || entry.carrier || '';
      return entry;
    });

    if (list.length === 0) return { value: '', carrier: '', ambiguous: false, values: [] };
    if (list.length > 1) {
      return {
        value: '',
        carrier: '',
        ambiguous: true,
        values: list.map(function (c) { return c.value; })
      };
    }
    return { value: list[0].value, carrier: list[0].carrier, ambiguous: false, values: [list[0].value] };
  }

  var CHINA_POST_TEXT_RE = /(?:中国邮政(?:速递物流|EMS|快递包裹|普通包裹|包裹|特快专递|标准快递)?|邮政EMS|EMS特快专递|邮政特快专递|邮政标准快递|邮政快递包裹|邮政普通包裹|邮政包裹|邮政速递|邮政平邮|邮政小包|(?:^|[^A-Za-z])EMS(?![A-Za-z]))/i;
  var LABELED_CARRIER_RE = new RegExp(
    '(?:物流公司|快递公司|承运商|承运公司|承运方|快递品牌|配送公司)[ \\t]*[:：=]?[ \\t]*(' + CARRIER_ALIAS_SOURCE + ')(?!编码)',
    'i'
  );
  var STANDALONE_CARRIER_ALIASES = CARRIER_ALIASES.filter(function (alias) {
    return alias !== '京东' && alias !== '邮政';
  });
  var STANDALONE_CARRIER_LINE_RE = new RegExp(
    '^(?:[【\\[（(]?\\s*)(' + STANDALONE_CARRIER_ALIASES.map(escapeRegExp).join('|') + ')(?!编码)(?:\\s*[】\\]）)])?$',
    'i'
  );

  function inferCarrierFromText(text) {
    if (typeof text !== 'string' || !text) return '';
    var m = LABELED_CARRIER_RE.exec(text);
    if (m) {
      var hit = CARRIER_ALIAS_LOOKUP[m[1].toUpperCase()];
      if (hit) return hit;
    }
    var lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var trimmed = lines[i].trim();
      if (!trimmed || trimmed.length > 24) continue;
      if (trimmed === '邮政') return '邮政EMS';
      var lm = STANDALONE_CARRIER_LINE_RE.exec(trimmed);
      if (lm) {
        var lineHit = CARRIER_ALIAS_LOOKUP[lm[1].toUpperCase()];
        if (lineHit) return lineHit;
      }
    }
    if (CHINA_POST_TEXT_RE.test(text)) return '邮政EMS';
    return '';
  }

  function isChinaPostCarrier(carrier, text) {
    var normalized = normalizeCarrier(carrier);
    if (normalized) return normalized === '邮政EMS';
    if (typeof text === 'string' && text && CHINA_POST_TEXT_RE.test(text)) return true;
    return false;
  }

  /* ------------------------------------------------------------------ *
   * 5. 取件点
   * ------------------------------------------------------------------ */

  var PLACE_BRAND_RE = /丰巢|菜鸟驿站|菜鸟裹裹|菜鸟柜|兔喜|妈妈驿站|快递柜|自提柜|驿站|快递超市|快递服务站|快递服务点|综合便民服务站|便民服务站|综合服务站|综合服务点|服务站|服务点|收发室|便利店|超市|物业|门卫|保安室|传达室|前台|门岗|值班室|柜机|快递站|邮局|邮政所|邮政支局|邮政营业厅|邮政营业所|邮政代办点|邮政代收点|邮政服务站|邮政服务中心|邮政驿站|村邮站|邮乐购|报刊亭|小卖部|蜜蜂箱|熊猫快收|近邻宝|快宝|速递易|格格货栈|乐收|代收点|自提点|取件点|代办点|菜鸟|柜/;
  var TRANSIT_HUB_POINT_RE = /(?:分拨|转运|集散|处理中心|分拣|中转场|中转站|中转部|揽投部|投递部|营业部|派送部|派件部|派送网点|快递网点|邮区中心|邮件处理|保税仓|海外仓|中转仓|集运仓|退货仓|商家仓|京仓|菜鸟仓)/;
  var EXPLICIT_PICKUP_SUFFIX_RE = /(?:驿站|快递柜|自提柜|柜机|代收点|自提点|取件点|取货点|存放点|服务站|服务点|收发室|便利店|超市|门卫|保安室|传达室|邮局|邮政所|邮政支局|邮政营业厅|邮政营业所|邮政代办点|邮政代收点|邮政服务中心|村邮站|邮乐购)$/;
  var GENERIC_POINT_RE = /^(?:代收点|取件点|自提点|取件地址|自提地址|存放位置|存放点|投递位置|投递点|驿站|快递柜|自提柜|柜机|快递|包裹|快件|物流|订单|取件码|取货码|复制|待取件|待取|已签收|已取件|已投递|温馨提示|通知|系统消息|验证码|收货地址|收件地址|地址|电话|手机号|本人|收件人|收货人|客户|买家|快递员|派送员|投递员|配送员|揽收员|小哥|暂无|无|未知)$/;
  var UNSAFE_POINT_RE = /您的快件|收件人|收货人|凭取件码|验证码|手机号|联系电话|收货地址|收件地址|订单编号|订单号|运单号|运单编号|快递单号|商品|支付|登录|待取件|已取件|已投递|已签收|已妥投|复制|红包|优惠券|领取红包|快递员|派送员|投递员|配送员|揽收员|快递小哥|待收货|确认收货/;
  var NON_POINT_SEGMENT_RE = /(?:取件码|取货码|运单|订单|快递单号|物流单号|复制|营业时间|电话|手机|时间|号码|单号|待取|已取|已签收|已投递)/;

  function isTransitHubLocation(value) {
    if (!value) return false;
    if (!TRANSIT_HUB_POINT_RE.test(value)) return false;
    return !EXPLICIT_PICKUP_SUFFIX_RE.test(value);
  }

  function isCourierDeliveringOnlyLine(line) {
    if (!line) return false;
    if (COURIER_PICKUP_RE.test(line) || COURIER_RETRIEVAL_RE.test(line)) return true;
    if (!COURIER_DELIVERING_RE.test(line) && !COURIER_ONLY_RE.test(line)) return false;
    if (PICKED_STRONG_RE.test(line) || PENDING_EXPLICIT_STORAGE_RE.test(line) ||
      PROXY_SIGNED_RE.test(line) || PROXY_DEPOSIT_RE.test(line) ||
      LABELED_PICKUP_LOCATION_LINE_RE.test(line)) {
      return false;
    }
    return true;
  }

  function sanitizePickupPoint(raw) {
    if (typeof raw !== 'string') return '';
    var s = normalizeText(raw).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
    // 在“ 联系人：/ 电话：/ 营业时间：”等字段处截断，并剥离括号/逗号后的取件提示语
    s = s.replace(/(?:^|[\s(（【\[|·,，;；]+)(?:联系人|收件人|收货人|姓名|联系电话|电话|手机号?|座机|客服|联系方式|营业时间)\s*[:：].*$/, '').trim();
    s = s.replace(/[(（][^()（）]{0,24}(?:无取件码|暂无取件码|无需取件码|凭(?:手机|证件|身份证|运单|取件码|取货码)|请携带|自取|自提|待取)[^()（）]{0,24}[)）]/g, ' ').trim();
    s = s.replace(/[,，;；。]\s*(?:暂无取件码|无取件码|无需取件码|请(?:及时|携带|凭|前往|自取|自提|取件|领取)|凭(?:取件码|取货码|手机|证件|身份证|运单)|待取|已取|已签收|已妥投).*$/, '').trim();
    s = s.replace(/\s*复制\s*$/g, '').trim();
    s = s.replace(/https?:\/\/\S+/gi, ' ').trim();
    // 去掉手机号、座机、长订单号/证件号等
    s = s.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
    s = s.replace(/\b\d{3,4}-\d{7,8}\b/g, ' ');
    s = s.replace(/\b\d{15,20}\b/g, ' ');
    s = s.replace(/\b\d{17}[\dXx]\b/g, ' ');
    s = s.replace(/[\u0000-\u001f\u007f<>]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    // 去掉手机号后残留的尾部字段词
    s = s.replace(/\s+(?:电话|手机号?|联系人|客服|营业时间|联系方式|座机)$/g, '').trim();
    s = s.replace(/^[|·,，;；:：\-\s]+/g, '').replace(/[|·,，;；:：\-\s(（【\[]+$/g, '').trim();
    if (s.length > 60) s = s.slice(0, 60).trim();
    return s;
  }

  function isPlausiblePickupPoint(value) {
    if (!value || value.length < 2 || value.length > 60) return false;
    if (GENERIC_POINT_RE.test(value)) return false;
    if (UNSAFE_POINT_RE.test(value)) return false;
    if (/^[\d\s\-/.]+$/.test(value)) return false;
    if (/^20\d{2}[-/.]/.test(value)) return false;
    return true;
  }

  function isBrandOnlyPoint(value) {
    var rest = value
      .replace(/丰巢|菜鸟驿站|菜鸟裹裹|菜鸟|兔喜|妈妈驿站|快递超市|快递服务站|快递柜|自提柜|柜机|驿站|服务站|收发室|便利店|超市|物业|门卫|保安室|快递/g, '')
      .replace(/[\s()（）·\-]/g, '');
    return rest.length < 2;
  }

  function extractPickupPoint(text) {
    var candidates = [];
    var lines = text.split('\n');
    var pointLines = lines.filter(function (line) {
      return !isCourierDeliveringOnlyLine(line.trim());
    });
    var pointText = pointLines.join('\n');

    function add(raw, score) {
      if (typeof raw !== 'string') return;
      var s = sanitizePickupPoint(raw);
      if (!isPlausiblePickupPoint(s) || isTransitHubLocation(s)) return;
      candidates.push({ value: s, score: score });
    }

    var m;
    var re;

    // 5.1 “在/从【XX】领取/取件/取出/自提”
    re = /(?:^|[^0-9A-Za-z])(?:在|从|于|至|到|前往|去)\s*【([^】\n]{2,40})】\s*(?:领取|取件|自提|自取|提取|取货|取出|取走|已取出|已取走|已取件)/g;
    while ((m = re.exec(pointText)) !== null) add(m[1], 70);

    // 5.2 “到达/送至/放置于【XX】”
    re = /(?:已到达|到达|已送至|送至|已送到|送到|已送达|送达|已投放至|投放至|已投放到|投放到|已投递至|投递至|已投递到|投递到|已存放至|存放至|已存放于|存放于|已存放在|存放在|已暂存于|暂存于|已暂存至|暂存至|已放置于|放置于|已放置到|放置到|已放至|放至|已放于|放于|已放在|放在|已存入|存入|已放入|放入|已入柜|已入库|位于)\s*【([^】\n]{2,40})】/g;
    while ((m = re.exec(pointText)) !== null) add(m[1], 60);

    // 5.2b “由/被XX代收/代投/代签/暂存”等代收店名
    re = /(?:^|[^0-9A-Za-z])(?:由|经|被)\s*(?:【([^】\n]{2,40})】|([^\s，,。；;【】]{2,40}?))\s*(?:已)?(代收|代投|代签收|代签|暂存|保管|签收)/g;
    while ((m = re.exec(pointText)) !== null) {
      var proxyName = m[1] || m[2];
      if (m[3] === '签收' && !PLACE_BRAND_RE.test(proxyName)) continue;
      add(proxyName, 68);
    }

    // 5.3 带“取件点：/存放位置：/驿站：/快递柜：”等标签的同一行值
    re = /(?:代收点地址|代收点名称|代收地址|代收位置|代收地点|代收门店|代收店|代收点|取件点|取件地点|取件位置|取件地址|自提点|自提地址|自提位置|自提地点|存放点|存放处|存放位置|存放地址|放置位置|暂存位置|暂存点|暂存地址|寄存位置|寄存点|投递位置|投递地点|投递地址|投递点|取货点|取件门店|取件驿站|取件柜|自提柜|驿站名称|柜机名称|网点名称|邮局地址|驿站|快递柜)\s*(?:[:=：]|为|是)\s*([^\n]{2,60})/g;
    while ((m = re.exec(pointText)) !== null) add(m[1], 55);

    // 5.3b “签收人：XX驿站/代收点”
    re = /签收人\s*[:=：]\s*(?:【([^】\n]{2,40})】|([^\n,，;；。]{2,40}))/g;
    while ((m = re.exec(pointText)) !== null) {
      var signer = (m[1] || m[2] || '').replace(/(?:已)?(?:代收|代签收|代签|暂存|保管)$/, '').trim();
      if (signer && PLACE_BRAND_RE.test(signer)) add(signer, 58);
    }

    // 5.4 无标签“在/从XX领取/取件/取出”
    re = /(?:^|[^0-9A-Za-z])(?:在|从|于|至|到|前往|去)\s*([^\s，。,.；;【】]{2,30}?)\s*(?:领取|取件|自提|自取|提取|取货|取出|取走|已取出|已取走|已取件)/g;
    while ((m = re.exec(pointText)) !== null) add(m[1], 45);

    // 5.5 无标签“已到达/放置于XX柜/驿站/邮局”
    re = /(?:已到达|到达|已送至|送至|已送到|送到|已送达|送达|已投放至|投放至|已投放到|投放到|已投递至|投递至|已投递到|投递到|已存放至|存放至|已存放于|存放于|已存放在|存放在|已暂存于|暂存于|已暂存至|暂存至|已放置于|放置于|已放置到|放置到|已放至|放至|已放于|放于|已放在|放在|已存入|存入|已放入|放入|位于)\s*([^\s，。,.；;【】]{2,40})/g;
    while ((m = re.exec(pointText)) !== null) {
      var rawPlace = m[1].replace(/(?:待取件|待取|已取件|已取出|已取走|已签收|已妥投|取件|领取|自提|自取|代收|代签收|代签)$/, '').trim();
      if (rawPlace && PLACE_BRAND_RE.test(rawPlace)) add(rawPlace, 35);
    }

    // 5.6 逐行：品牌 + 分隔符（丰巢快递柜 | 测试东门B柜）
    pointLines.forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed) return;
      if (/(?:\||·)/.test(trimmed) && PLACE_BRAND_RE.test(trimmed)) {
        var segments = trimmed.split(/[|·]/);
        var nonBrandAdded = false;
        for (var i = 0; i < segments.length; i++) {
          var rawSeg = segments[i].trim();
          if (!rawSeg || NON_POINT_SEGMENT_RE.test(rawSeg)) continue;
          var seg = sanitizePickupPoint(rawSeg);
          if (!isPlausiblePickupPoint(seg) || isTransitHubLocation(seg)) continue;
          if (!isBrandOnlyPoint(seg)) {
            add(seg, 48);
            nonBrandAdded = true;
            break;
          }
        }
        if (!nonBrandAdded) {
          for (var j = 0; j < segments.length; j++) {
            var bseg = sanitizePickupPoint(segments[j].trim());
            if (isPlausiblePickupPoint(bseg) && !isTransitHubLocation(bseg) && isBrandOnlyPoint(bseg)) {
              add(bseg, 20);
              break;
            }
          }
        }
      }
    });

    // 5.7 品牌行兜底（如“菜鸟驿站(测试路店)”）
    pointLines.forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.length > 40) return;
      if (!PLACE_BRAND_RE.test(trimmed)) return;
      if (NON_POINT_SEGMENT_RE.test(trimmed)) return;
      if (/^(?:收[\s:：]|收件人|收货人|收货地址|收件地址)/.test(trimmed)) return;
      add(trimmed, 15);
    });

    // 5.8 所有【…】中明显是取件点名称的兜底
    re = /【([^】\n]{2,40})】/g;
    while ((m = re.exec(pointText)) !== null) {
      var inner = sanitizePickupPoint(m[1]);
      if (isPlausiblePickupPoint(inner) && !isTransitHubLocation(inner) && PLACE_BRAND_RE.test(inner)) add(inner, 30);
    }

    if (!candidates.length) return { value: '', ambiguous: false, candidates: [] };

    var grouped = {};
    var list = [];
    candidates.forEach(function (c, idx) {
      if (!grouped[c.value]) {
        grouped[c.value] = { value: c.value, score: c.score, count: 1, first: idx };
        list.push(grouped[c.value]);
      } else {
        grouped[c.value].score = Math.max(grouped[c.value].score, c.score) + 2;
        grouped[c.value].count++;
      }
    });
    list.sort(function (a, b) {
      return (b.score - a.score) || (a.first - b.first);
    });
    var best = list[0];
    var ambiguous = list.length > 1 && list[1].score >= 50 && (best.score - list[1].score) <= 10;
    return {
      value: best.value,
      ambiguous: ambiguous,
      candidates: list.map(function (x) { return { value: x.value, score: x.score }; })
    };
  }

  /* ------------------------------------------------------------------ *
   * 5B. 物流节点（脱敏）与包裹序号
   * ------------------------------------------------------------------ */

  function sanitizeLogisticsText(raw) {
    if (typeof raw !== 'string') return '';
    var s = normalizeText(raw).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
    s = s.replace(/https?:\/\/\S+/gi, ' ');
    s = s.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
    s = s.replace(/\b\d{3,4}-\d{7,8}\b/g, ' ');
    s = s.replace(/\b\d{15,20}\b/g, ' ');
    s = s.replace(/\b\d{17}[\dXx]\b/g, ' ');
    s = s.replace(/(?:收件人|收货人|联系人|快递员|派送员|投递员|配送员|姓名|电话|手机号?)\s*[:：]?\s*[^\s,，;；。|]{0,20}/g, ' ');
    s = s.replace(/[\u0000-\u001f\u007f<>]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 160) s = s.slice(0, 160).trim();
    return s;
  }

  function sanitizeNodeLocation(raw) {
    if (typeof raw !== 'string') return '';
    var s = sanitizePickupPoint(raw);
    if (!s || s.length < 2) return '';
    if (/^[\d\s\-/.]+$/.test(s)) return '';
    return s.slice(0, 60);
  }

  function compareEventTimeDesc(a, b) {
    var at = a && a.time ? a.time : '';
    var bt = b && b.time ? b.time : '';
    if (at && bt && at !== bt) return at < bt ? 1 : -1;
    if (at && !bt) return -1;
    if (!at && bt) return 1;
    return 0;
  }

  function sanitizeLogisticsEvents(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    var seen = {};
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (item === null || item === undefined) continue;
      var src = typeof item === 'string' ? { text: item } : (typeof item === 'object' ? item : null);
      if (!src) continue;
      var time = isValidCanonicalDateTime(src.time) ? src.time : '';
      var text = sanitizeLogisticsText(typeof src.text === 'string' ? src.text : '');
      var location = sanitizeNodeLocation(typeof src.location === 'string' ? src.location : '');
      if (!text && !location) continue;
      var key = time + '|' + text + '|' + location;
      if (hasOwn(seen, key)) continue;
      seen[key] = true;
      out.push({ time: time, text: text, location: location });
      if (out.length >= MAX_LOGISTICS_EVENTS) break;
    }
    // 按时间倒序（无时间节点排在后面），同一时间保持原相对顺序。
    return out
      .map(function (item, idx) { return { item: item, idx: idx }; })
      .sort(function (a, b) {
        var c = compareEventTimeDesc(a.item, b.item);
        return c || (a.idx - b.idx);
      })
      .map(function (x) { return x.item; });
  }

  function sameEvents(a, b) {
    var la = Array.isArray(a) ? a : [];
    var lb = Array.isArray(b) ? b : [];
    if (la.length !== lb.length) return false;
    for (var i = 0; i < la.length; i++) {
      if ((la[i].time || '') !== (lb[i].time || '') ||
        (la[i].text || '') !== (lb[i].text || '') ||
        (la[i].location || '') !== (lb[i].location || '')) return false;
    }
    return true;
  }

  function mergeEventLists(primary, secondary) {
    var combined = [];
    (Array.isArray(primary) ? primary : []).forEach(function (x) { combined.push(x); });
    (Array.isArray(secondary) ? secondary : []).forEach(function (x) { combined.push(x); });
    return sanitizeLogisticsEvents(combined);
  }

  function stripFirstTimestamp(line) {
    var re = new RegExp(TS_CAPTURE, 'g');
    var m = re.exec(line || '');
    if (!m) return String(line || '').trim();
    var before = line.slice(0, m.index);
    var after = line.slice(m.index + m[0].length);
    return (before + ' ' + after)
      .replace(/^[\s|·,，;；:：\-—~～]+/, '')
      .replace(/[\s|·,，;；:：\-—~～]+$/, '')
      .replace(/^[\[【(（]\s*[\]】)）]\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractEventLocation(desc) {
    if (!desc) return '';
    var m = /(?:在|到达|位于|送至|投放至|存放至|存入|放入|发往|离开)\s*【([^】]{2,40})】/.exec(desc);
    if (m) return sanitizeNodeLocation(m[1]);
    m = /【([^】]{2,40})】/.exec(desc);
    if (m) {
      var inner = sanitizeNodeLocation(m[1]);
      if (inner && (isPlausiblePickupPoint(inner) || PLACE_BRAND_RE.test(inner))) return inner;
    }
    m = /(?:在|到达|位于|送至|投放至|存放至|存入|放入|发往|离开)\s*([^\s，。,.；;]{2,30}?)(?=\s|取件|待取|已|签收|送达|投递|$)/.exec(desc);
    if (m) {
      var place = sanitizeNodeLocation(m[1]);
      if (place && isPlausiblePickupPoint(place) && /站|柜|点|中心|营业部|分部|网点|驿站/.test(place)) return place;
    }
    return '';
  }

  // 只从已有物流语义的文字中提取带时间节点；不保存原始网页，节点文字写入前已脱敏。
  function extractLogisticsNodes(rawText) {
    var normalized = normalizeText(typeof rawText === 'string' ? rawText : '');
    if (!normalized) return [];
    var lines = normalized.split('\n');
    var rows = lines.map(function (line) {
      var trimmed = line.trim();
      var firstTime = extractFirstTimestamp(trimmed);
      var desc = firstTime ? stripFirstTimestamp(trimmed) : '';
      var onlyTime = false;
      var onlyTimeValue = '';
      if (firstTime && !desc && timestampOnlyLine(trimmed)) {
        // 时间单独成行：清空 row.time，后续与相邻状态行配对。
        onlyTime = true;
        onlyTimeValue = firstTime;
        firstTime = '';
      } else if (!firstTime && timestampOnlyLine(trimmed)) {
        onlyTime = true;
        onlyTimeValue = timestampOnlyLine(trimmed);
      }
      return {
        line: trimmed,
        time: firstTime || '',
        desc: desc || '',
        onlyTime: onlyTime,
        onlyTimeValue: onlyTimeValue,
        consumed: false
      };
    });

    for (var i = 0; i < rows.length; i++) {
      if (!rows[i].onlyTime) continue;
      var only = rows[i].onlyTimeValue || timestampOnlyLine(rows[i].line);
      if (!only) continue;
      var target = -1;
      for (var j = i + 1; j < rows.length; j++) {
        if (!rows[j].line || rows[j].onlyTime) continue;
        if (!rows[j].time) { target = j; break; }
      }
      if (target === -1) {
        for (var k = i - 1; k >= 0; k--) {
          if (!rows[k].line || rows[k].onlyTime) continue;
          if (!rows[k].time) { target = k; break; }
        }
      }
      if (target !== -1) {
        rows[target].time = only;
        if (!rows[target].desc) rows[target].desc = rows[target].line;
        rows[i].consumed = true;
      }
    }

    var events = [];
    var seen = {};
    rows.forEach(function (row) {
      if (row.consumed || !row.time) return;
      var desc = sanitizeLogisticsText(row.desc);
      if (!desc) return;
      if (PROMO_RE.test(desc)) return;
      var isLogistics = classifyStatusLine(desc).length > 0 ||
        /取件|驿站|快递柜|丰巢|兔喜|菜鸟|签收|派送|揽收|运输|发出|到达|离开|发往|投递|代收|自提|物流|快件|包裹|已取|待取/.test(desc);
      if (!isLogistics) return;
      var key = row.time + '|' + desc;
      if (hasOwn(seen, key)) return;
      seen[key] = true;
      events.push({ time: row.time, text: desc, location: extractEventLocation(desc) });
    });
    return sanitizeLogisticsEvents(events);
  }

  function normalizePackageMeta(indexRaw, countRaw) {
    var count = Number(countRaw);
    if (!isFinite(count) || count < 1 || count > 99) count = 0;
    count = Math.floor(count);
    var index = Number(indexRaw);
    if (!isFinite(index) || index < 1 || index > 99) index = 0;
    index = Math.floor(index);
    if (count && index && index > count) index = 0;
    if (!count) index = 0;
    return { packageIndex: index, packageCount: count };
  }

  /* ------------------------------------------------------------------ *
   * 6. 状态与轨迹摘要（最新用户已取件优先于旧待取；已签收不是已取）
   * ------------------------------------------------------------------ */

  var TS_CAPTURE = '(20\\d{2})\\s*[-/.年]\\s*(\\d{1,2})\\s*[-/.月]\\s*(\\d{1,2})(?:日\\s*|[T\\s]+)(\\d{1,2})\\s*[:时]\\s*(\\d{1,2})(?:\\s*[:分]\\s*(\\d{1,2}))?\\s*秒?';
  var SHORT_TS_CAPTURE = '(?:^|[^0-9A-Za-z年/.-])(\\d{1,2})\\s*[-/.月]\\s*(\\d{1,2})(?:日\\s*|[T\\s]+)(\\d{1,2})\\s*[:时]\\s*(\\d{1,2})(?:\\s*[:分]\\s*(\\d{1,2}))?\\s*秒?';

  var PICKUP_PLACE_WORD_SOURCE = '驿站|快递柜|自提柜|丰巢|菜鸟驿站|菜鸟裹裹|菜鸟柜|菜鸟|兔喜|妈妈驿站|代收点|代收门店|代收店|自提点|自提处|取件点|取货点|存放点|存放处|快递超市|快递服务站|快递服务点|综合便民服务站|便民服务站|综合服务站|综合服务点|服务站|服务点|收发室|便利店|超市|物业|门卫|保安室|传达室|前台|门岗|值班室|柜机|快递站|邮局|邮政所|邮政支局|邮政营业厅|邮政营业所|邮政代办点|邮政代收点|邮政服务站|邮政服务中心|邮政驿站|村邮站|邮乐购|报刊亭|小卖部|蜜蜂箱|熊猫快收|近邻宝|快宝|速递易|格格货栈|乐收|柜';

  // 快递员上门揽收（已揽收）及快递员/超期从柜站取出重派或退回（在途），均不属于用户已取件。
  var COURIER_PICKUP_RE = /(?:(?:快递员|揽收员|揽件员|取件员|派送员|配送员|投递员|业务员|小哥|顺丰小哥|京东小哥)[^。\n]{0,8}已(?:经)?(?:上门)?(?:取件|取走|取出|揽收|揽件)|已上门取件|上门取件(?:已)?(?:完成|成功)|寄件已取)/;
  var COURIER_RETRIEVAL_RE = /(?:(?:快递员|派送员|配送员|投递员|揽收员|揽件员|业务员|工作人员|管理员|驿站工作人员|小哥)[^。\n]{0,16}(?:取出|取走|取回|收回|退回|撤回)|(?:超期|超时|逾期|滞留|退回|退件|拒收|改派|重派|重新派送|再次派送|重新投递|再次投递)[^。\n]{0,18}(?:取出|取走|出库|收回|退回)|(?:取出|取走|出库)[^。\n]{0,16}(?:重新派送|再次派送|重新投递|再次投递|安排派送|安排投递|派送中|正在派送|派件中|正在派件|投递中|正在投递|改派|重派|退回|退件|返还|寄回|发往|中转))/;
  var COURIER_ONLY_RE = /(?:派送员|投递员|快递员|配送员|派件员|快递小哥)/;
  var COURIER_DELIVERING_RE = /(?:(?:快递员|派送员|配送员|投递员|派件员|小哥)[^。\n]{0,16}(?:正在|为您|即将|开始|准备|已出发|出发|安排)?(?:派送|派件|投递|配送|送货)|(?:正在|安排|即将|准备|再次|重新)(?:为您)?(?:派送|派件|投递|配送)|(?:派送中|派件中|投递中|配送中|待派送|待投递|待签收|已分配给?(?:快递员|派送员|配送员|投递员)))/;
  var DELIVERY_FAILED_RE = /(?:投递失败|投递未成功|未妥投|派送失败|派件失败|签收失败|拒绝签收|拒签|未签收|暂未联系上|联系不上|电话未接通|已退回|退回中|正在退回|退件中|超期退回|超时退回)/;
  var POST_PENDING_TRANSIT_RE = /(?:超期|超时|逾期|滞留|退回|退件|拒收|改派|重派|重新派送|再次派送|重新投递|再次投递|返还|寄回)/;
  var NEGATED_PICKED_RE = /(?:未取件|未取走|未取出|未取货|未领取|未自提|未自取|还未取|尚未取|暂未取|超时未取|超期未取|逾期未取)/;
  var FUTURE_HYPOTHETICAL_ARRIVAL_RE = /(?:预计|即将|计划|准备|将要|如需|如方便|不方便)[^，,。；;\n]{0,12}(?:到达|送至|送到|送达|投放|投递|存入|放入|放至|放置|存放|暂存)/;

  var PICKED_STRONG_RE = new RegExp(
    '已取件|已取走|已取出|已取货|已自提|已自取|取件成功|取件完成|已完成取件|完成取件|取货成功|取货完成|已完成取货|完成取货|' +
    '自提成功|自提完成|已完成自提|自取成功|自取完成|已被取件|已被取走|已被取出|已被取货|已被自提|已被自取|' +
    '快件已取|包裹已取|邮件已取|货物已取|快递已取|物品已取|' +
    '已从[^，,。；;\\n请可待需未]{0,24}(?:取走|取出|取件|取货|提货|自提|自取)|' +
    '已(?:在|于|由)[^，,。；;\\n]{0,28}(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n请可待需未]{0,8}(?:取出|取走|取件|取货|提货|自提|自取|出库)|' +
    '已从[^，,。；;\\n]{0,28}(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n请可待需未]{0,8}出库|' +
    '(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n请可待需未]{0,8}(?:已取出|已取走|已取件|已取货|已自提|已自取|已出库|出库签收|出库成功|出库完成|完成出库)|' +
    '已出库签收|出库签收|已核销出库|已核销取件|取件码已核销|取件码已使用|已扫码取件|扫码取件成功|扫码取件完成|已开柜取件|开柜取件成功|开柜取件完成|已开箱取件|开箱取件成功|' +
    '自提签收|自取签收|已自提签收|客户自取签收|取件签收|已取件签收|' +
    '(?:已签收|签收人)[\\s,，:：(（【\\[]{0,8}(?:(?:签收人)?[\\s:：]{0,2}凭(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|码|身份码)(?:签收|已签收|出库|取件成功|取件完成|已取走|已取出|已取件)|扫码取件|出库签收|自提签收|自取签收)|' +
    '已凭(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|码)[^，,。；;\\n请可待需未]{0,12}(?:取件|取走|取出|取货|签收|出库)|' +
    '凭(?:取件码|取货码|取件号|提货码|领取码|自提码|取件密码|开柜码|码)(?:签收|已签收|已取件|已取走|已取出|已取货|已取|取件成功|取件完成|完成取件|出库签收|出库)'
  );
  var PICKED_CONDITIONAL_RE = new RegExp(
    '(?:快件|包裹|邮件|物品|快递|您的|您|用户|本人|收件人|收货人|客户|买家)[^，,。；;\\n请可待需未]{0,10}已(?:经)?(?:被)?(?:领取|取走|取出|取货|取件|提货|自提|自取)|' +
    '(?:已|已经)(?:从|在|于|由)[^，,。；;\\n]{0,28}(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n请可待需未]{0,8}领取'
  );
  var PICKED_LINE_START_RE = /^(?:[【\[（(]?\s*(?:状态|物流状态|取件状态)?\s*[:：]?\s*)?(?:已领取|已取|已取货|已提货|已自提|已自取)(?=$|[\s,，。.!！;；】\]）)]|20\d{2}[-/.年])/;

  var PROXY_SIGNED_RE = new RegExp(
    '已代签收|已代签|已被代签收|已被代签|代签收|代收签收|' +
    '(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n待未拒请需将要确认]{0,10}(?:已代签收|已代签|代签收|代签|已签收|已妥投)|' +
    '(?:由|被|经)\\s*【?[^，,。；;\\n]{0,24}(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n待未拒请需将要确认]{0,10}(?:已)?(?:代签收|代签|签收|妥投)|' +
    '签收人\\s*[:：]?\\s*【?[^。\\n,，;；]{0,20}(?:' + PICKUP_PLACE_WORD_SOURCE + '|代收|代签|放门口|家门口)'
  );
  var PROXY_DEPOSIT_RE = new RegExp(
    '(?:由|被|经)\\s*【?[^，,。；;\\n]{0,24}(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n待未拒请需将要]{0,10}(?:已)?(?:代收|代投|暂存|保管|接收)|' +
    '(?:' + PICKUP_PLACE_WORD_SOURCE + ')[^，,。；;\\n待未拒请需将要]{0,10}(?:已代收|已暂存)'
  );

  var ARRIVAL_VERB_SOURCE = '已到达|到达|已到(?!货|达)|已送至|送至|已送到|送到|已送达|送达|已投放至|投放至|已投放到|投放到|已投递至|投递至|已投递到|投递到|已存入|存入|已放入|放入|已放至|放至|已放于|放于|已放在|放在|已放置于|放置于|已放置到|放置到|已存放至|存放至|已存放于|存放于|已存放在|存放在|已暂存于|暂存于|已暂存至|暂存至|已留存于|留存于|留存在|位于|存于';
  var PENDING_STRONG_RE = /待取件|等待取件|可取件|可以取件|请取件|请及时取件|请尽快取件|凭取件码|凭取货码|凭取件号|凭提货码|凭自提码|已到站|到站待取|已入库|已上架|已入柜|已投柜|已代收|已投递(?!失败|未成功|异常|退回)|投递成功|投递完成|已妥投|妥投成功|已签收|已送达|派送完成|派件完成|已存放|已暂存|已放置|已放至|已到代收点/;
  var PENDING_CONDITIONAL_RE = /待取(?!消)|待取货|待领取|待提货|待自提|待自取|可以领取|请自取|请自提|等待自提|等待自取|待客户自取|请及时自取|请前往领取|请及时领取|请尽快领取|请携带[^。\n]{0,12}(?:领取|自取|自提|取件)/;
  var PENDING_ARRIVAL_RE = new RegExp(
    '(?:' + ARRIVAL_VERB_SOURCE + ')[^，,。；;\\n]{0,28}(?:' + PICKUP_PLACE_WORD_SOURCE + ')'
  );
  var PENDING_DELIVERED_RE = new RegExp(
    '已投递(?!失败|未成功|异常|退回)|投递成功|投递完成|已代收|已入库|已上架|已入柜|已投柜|已到站|已存放|已暂存|已放置|已放至|已送达|派送完成|派件完成|' +
    '(?:' + ARRIVAL_VERB_SOURCE + ')[^，,。；;\\n]{0,28}(?:' + PICKUP_PLACE_WORD_SOURCE + ')'
  );
  var SIGNED_RE = /已签收|已妥投|妥投成功/;
  var PENDING_EXPLICIT_STORAGE_RE = /已投递(?!失败|未成功|异常|退回)|投递成功|投递完成|已妥投|妥投成功|已签收|已代签|代签收|已代收|已送达|派送完成|派件完成|已入柜|已投柜|已入库|已上架|已存放|已暂存|已放置|已放至|已放于|已放在|已放入|已存入|已投放|已将[^，,。；;\n]{0,8}(?:投放|投递|存入|放入|放至|放于|放在|放置|存放|暂存)|存放于|存放在|放置于|暂存于|投放至|投递至|待取件|凭取件码|凭取货码|凭取件号|请取件|请及时取件|请自取|请自提|等待自提|等待自取/;
  var TRANSIT_HUB_IN_LINE_RE = /(?:分拨|转运|集散|处理中心|分拣|中转场|中转站|揽投部|投递部|营业部|派送部|派件部|保税仓|海外仓|中转仓|集运仓|退货仓|商家仓|京仓|菜鸟仓)/;
  var LABELED_PICKUP_LOCATION_LINE_RE = /(?:代收点地址|代收点名称|代收地址|代收位置|代收地点|代收门店|代收店|代收点|取件点|取件地点|取件位置|取件地址|自提点|自提地址|自提位置|自提地点|存放点|存放处|存放位置|存放地址|放置位置|暂存位置|暂存点|暂存地址|寄存位置|寄存点|投递位置|投递地点|投递地址|投递点|取货点|取件门店|取件驿站|取件柜|自提柜|邮局地址)\s*(?:[:=：]|为|是)\s*([^\n]{2,60})/;
  var STATUS_BADGE_LINE_RE = /^(?:[【\[（(]?\s*)(?:已签收|已妥投|待取件|待取|已取件|已取|派送中|派件中|投递中|运输中|已揽收|已揽件|已发货|已到达|已送达|已代收|已代签|已退回)(?:\s*[】\]）)])?$/;

  var TRANSIT_RE = /运输中|正在运输|派送中|正在派送|派件中|正在派件|投递中|正在投递|安排投递|准备投递|即将投递|再次投递|重新投递|待投递|为您投递|配送中|正在配送|安排配送|准备配送|即将配送|为您配送|安排派送|安排派件|准备派送|即将派送|待派送|待派件|重新派送|再次派送|改派|重派|待签收|已揽收|已揽件|已发货|已发出|已出库|已装车|已卸车|已发往|已离开|已中转|中转中|已清关|清关中|已退回|退回中|正在退回|退件中|超期退回|超时退回|投递失败|投递未成功|未妥投|派送失败|派件失败|签收失败|已从[^。\n]{0,24}(?:发出|发往|离开|中转|出库)|派送(?!员|电话|信息|地址|范围|服务|时间|说明|费|查询|进度|详情|方式|规则|政策|完成|成功)|派件(?!员|电话|信息|地址|范围|服务|时间|说明|费|查询|进度|详情|方式|规则|政策|完成|成功)|离开[^。\n]{0,24}(?:分拨|转运|集散|中心|网点|营业部|处理中心|揽投部|投递部|邮区中心|邮件处理)|到达[^。\n]{0,24}(?:分拨|转运|集散|中心|网点|营业部|处理中心|揽投部|投递部|邮区中心|邮件处理)|发往[^。\n]{0,24}(?:分拨|转运|集散|中心|网点|营业部|处理中心|揽投部|投递部|邮区中心|邮件处理)/;

  function normalizeTimestampMatch(m) {
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], se = m[6] ? +m[6] : 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return '';
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
    return y + '-' + pad2(mo) + '-' + pad2(d) + ' ' + pad2(h) + ':' + pad2(mi) + ':' + pad2(se);
  }

  function normalizeShortTimestampMatch(m) {
    var mo = +m[1], d = +m[2], h = +m[3], mi = +m[4], se = m[5] ? +m[5] : 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return '';
    var dt = new Date(Date.UTC(2024, mo - 1, d));
    if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
    return pad2(mo) + '-' + pad2(d) + ' ' + pad2(h) + ':' + pad2(mi) + ':' + pad2(se);
  }

  function extractFirstTimestamp(line) {
    var re = new RegExp(TS_CAPTURE, 'g');
    var m;
    while ((m = re.exec(line)) !== null) {
      var v = normalizeTimestampMatch(m);
      if (v) return v;
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return '';
  }

  function extractFirstShortTimestamp(line) {
    if (!line || extractFirstTimestamp(line)) return '';
    var re = new RegExp(SHORT_TS_CAPTURE, 'g');
    var m;
    while ((m = re.exec(line)) !== null) {
      var v = normalizeShortTimestampMatch(m);
      if (v) return v;
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return '';
  }

  function timestampOnlyLine(line) {
    var s = (line || '').trim();
    if (!s || s.length > 48) return '';
    var re = new RegExp(TS_CAPTURE, 'g');
    var found = [];
    var m;
    while ((m = re.exec(s)) !== null) {
      var v = normalizeTimestampMatch(m);
      if (v) found.push({ value: v, index: m.index, end: m.index + m[0].length });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    if (found.length !== 1) return '';
    var f = found[0];
    var deco = /[\s【】\[\]()（）|·,，。:：\-—~～]/g;
    var before = s.slice(0, f.index).replace(deco, '');
    var after = s.slice(f.end).replace(deco, '');
    if (before.length > 8 || after.length > 8) return '';
    if (/[0-9A-Za-z]/.test(before + after)) return '';
    return f.value;
  }

  function shortTimestampOnlyLine(line) {
    var s = (line || '').trim();
    if (!s || s.length > 36 || extractFirstTimestamp(s)) return '';
    var re = new RegExp(SHORT_TS_CAPTURE, 'g');
    var found = [];
    var m;
    while ((m = re.exec(s)) !== null) {
      var v = normalizeShortTimestampMatch(m);
      if (v) {
        var lead = (m[0].length && !/\d/.test(m[0].charAt(0))) ? 1 : 0;
        found.push({ value: v, index: m.index + lead, end: m.index + m[0].length });
      }
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    if (found.length !== 1) return '';
    var f = found[0];
    var deco = /[\s【】\[\]()（）|·,，。:：\-—~～]/g;
    var before = s.slice(0, f.index).replace(deco, '');
    var after = s.slice(f.end).replace(deco, '');
    if (before.length > 8 || after.length > 8) return '';
    if (/[0-9A-Za-z]/.test(before + after)) return '';
    return f.value;
  }

  function hasActualPendingArrival(line) {
    var clauses = line.split(/[，,；;。]/);
    for (var i = 0; i < clauses.length; i++) {
      var c = clauses[i];
      if (!c) continue;
      if (FUTURE_HYPOTHETICAL_ARRIVAL_RE.test(c)) continue;
      if (PENDING_ARRIVAL_RE.test(c)) return true;
    }
    return false;
  }

  function hasPlausibleLabeledLocation(line) {
    var m = LABELED_PICKUP_LOCATION_LINE_RE.exec(line);
    if (!m) return false;
    var val = sanitizePickupPoint(m[1]);
    return isPlausiblePickupPoint(val) && !isTransitHubLocation(val);
  }

  function stripTimestampForLocationCheck(line) {
    var s = stripFirstTimestamp(line || '');
    if (!s) return '';
    var re = new RegExp(SHORT_TS_CAPTURE, 'g');
    var m = re.exec(s);
    if (m) {
      var lead = (m[0].length && !/\d/.test(m[0].charAt(0))) ? 1 : 0;
      var before = s.slice(0, m.index + lead);
      var after = s.slice(m.index + m[0].length);
      s = (before + ' ' + after)
        .replace(/^[\s|·,，;；:：\-—~～]+/, '')
        .replace(/[\s|·,，;；:：\-—~～]+$/, '')
        .trim();
    }
    return s;
  }

  function isChinaPostLocationOnlyLine(trimmed, hasTime) {
    if (!trimmed) return false;
    if (hasPlausibleLabeledLocation(trimmed)) return true;
    if (!hasTime) return false;
    var rest = stripTimestampForLocationCheck(trimmed);
    if (!rest || rest.length > 50) return false;
    if (PROMO_RE.test(rest) || COURIER_ONLY_RE.test(rest) || COURIER_DELIVERING_RE.test(rest)) return false;
    var cleaned = sanitizePickupPoint(rest.replace(/^【([^】]+)】$/, '$1'));
    if (!isPlausiblePickupPoint(cleaned) || isTransitHubLocation(cleaned)) return false;
    return PLACE_BRAND_RE.test(cleaned);
  }

  function classifyStatusLine(line) {
    var events = [];
    if (!line) return events;
    var promo = PROMO_RE.test(line);

    // 1. 快递员上门揽收、快递员/超期从柜站取出重派或退回，均属在途而非用户已取件。
    if (COURIER_PICKUP_RE.test(line)) {
      events.push({ category: 'transit', subtype: 'collected' });
      return events;
    }
    if (COURIER_RETRIEVAL_RE.test(line)) {
      var retSub = /派送|派件|投递|配送|改派|重派/.test(line) ? 'delivering' : 'transit';
      events.push({ category: 'transit', subtype: retSub, postPending: true });
      return events;
    }

    // 2. 用户已取件（含代收点已取出、凭取件码签收、驿站出库等），排除未取否定句。
    var negatedPicked = NEGATED_PICKED_RE.test(line);
    var picked = !negatedPicked && (
      PICKED_STRONG_RE.test(line) ||
      (!promo && (PICKED_CONDITIONAL_RE.test(line) || PICKED_LINE_START_RE.test(line)))
    );
    if (picked) {
      events.push({ category: 'picked', subtype: 'picked' });
      return events;
    }

    // 3. 投递/派送/签收失败或退回，属在途。
    if (DELIVERY_FAILED_RE.test(line)) {
      var failSub = /投递|派送|派件|签收|妥投|联系/.test(line) ? 'delivering' : 'transit';
      events.push({ category: 'transit', subtype: failSub, postPending: POST_PENDING_TRANSIT_RE.test(line) });
      return events;
    }

    // 4. 正在派送/投递且无明确入柜/存放/代签/待取信号时，不可认定为待取。
    var proxySigned = PROXY_SIGNED_RE.test(line);
    var proxyDeposit = PROXY_DEPOSIT_RE.test(line);
    var hasExplicitPending = PENDING_EXPLICIT_STORAGE_RE.test(line) || proxySigned || proxyDeposit;
    if (COURIER_DELIVERING_RE.test(line) && !hasExplicitPending) {
      events.push({ category: 'transit', subtype: 'delivering', postPending: POST_PENDING_TRANSIT_RE.test(line) });
      return events;
    }

    // 5. 待取件 / 驿站代签 / 到达或存放于取件点（排除中转枢纽“已到站/已入库”）。
    var actualArrival = hasActualPendingArrival(line);
    var pendingStrong = PENDING_STRONG_RE.test(line) || actualArrival || proxySigned || proxyDeposit;
    var pendingConditional = !promo && PENDING_CONDITIONAL_RE.test(line);
    if (pendingStrong && !pendingConditional && !proxySigned && !proxyDeposit && !SIGNED_RE.test(line) &&
      TRANSIT_HUB_IN_LINE_RE.test(line) && !actualArrival &&
      !/待取件|等待取件|可取件|可以取件|请取件|请及时取件|请尽快取件|凭取件码|凭取货码|凭取件号|已入柜|已投柜|已代收|已投递(?!失败|未成功|异常|退回)|已送达|已存放|已暂存|已放置|已放至|已到代收点/.test(line)) {
      pendingStrong = false;
    }
    if (pendingStrong || pendingConditional) {
      var pSub = 'ready';
      if (SIGNED_RE.test(line) || proxySigned) pSub = 'signed';
      else if (PENDING_DELIVERED_RE.test(line) || actualArrival || proxyDeposit) pSub = 'delivered';
      events.push({ category: 'pending', subtype: pSub });
      return events;
    }

    // 6. 在途（含运输中、派送中、已揽收以及只有派送员/投递员/快递员信息的行）。
    if (TRANSIT_RE.test(line) || COURIER_ONLY_RE.test(line)) {
      var tSub = 'transit';
      if (/派送|派件|投递|配送|待签收|派送员|投递员|快递员|配送员|派件员|快递小哥/.test(line)) tSub = 'delivering';
      else if (/已揽收|已揽件/.test(line)) tSub = 'collected';
      events.push({ category: 'transit', subtype: tSub, postPending: POST_PENDING_TRANSIT_RE.test(line) });
    }
    return events;
  }

  function extractStatusEventsInternal(text, options) {
    options = options || {};
    var isChinaPost = !!options.isChinaPost;
    var lines = text.split('\n');
    var rows = lines.map(function (line) {
      var trimmed = line.trim();
      var time = extractFirstTimestamp(trimmed);
      var shortTime = time ? '' : extractFirstShortTimestamp(trimmed);
      var events = classifyStatusLine(trimmed);
      if (!events.length) {
        var hasTime = !!(time || shortTime);
        if ((hasTime && hasPlausibleLabeledLocation(trimmed)) ||
          (isChinaPost && isChinaPostLocationOnlyLine(trimmed, hasTime))) {
          events = [{ category: 'pending', subtype: 'delivered' }];
        }
      }
      var onlyTime = events.length ? '' : timestampOnlyLine(trimmed);
      var onlyShortTime = (events.length || onlyTime) ? '' : shortTimestampOnlyLine(trimmed);
      return {
        line: trimmed,
        events: events,
        time: time,
        shortTime: shortTime,
        onlyTime: onlyTime,
        onlyShortTime: onlyShortTime,
        isBadge: STATUS_BADGE_LINE_RE.test(trimmed),
        consumed: false,
        pairedFrom: ''
      };
    });

    var firstOnly = -1;
    var lastOnly = -1;
    var firstUntimedEvent = -1;
    var lastUntimedNonBadge = -1;
    for (var f = 0; f < rows.length; f++) {
      if (rows[f].onlyTime || rows[f].onlyShortTime) {
        if (firstOnly === -1) firstOnly = f;
        lastOnly = f;
      }
      if (rows[f].events.length && !rows[f].time && !rows[f].shortTime) {
        if (firstUntimedEvent === -1) firstUntimedEvent = f;
        if (!rows[f].isBadge) lastUntimedNonBadge = f;
      }
    }
    var timeBeforeText = false;
    if (firstOnly !== -1 && (firstUntimedEvent === -1 || firstOnly < firstUntimedEvent)) {
      timeBeforeText = true;
    } else if (lastOnly !== -1 && lastUntimedNonBadge > lastOnly && !(lastOnly > 0 && rows[lastOnly - 1].isBadge)) {
      timeBeforeText = true;
    }

    function applyOnlyTime(row, timeRow, dir) {
      if (timeRow.onlyTime) row.time = timeRow.onlyTime;
      else if (timeRow.onlyShortTime) row.shortTime = timeRow.onlyShortTime;
      timeRow.consumed = true;
      row.pairedFrom = dir;
    }

    function canUseOnlyTime(idx) {
      return idx >= 0 && idx < rows.length && !rows[idx].events.length &&
        !!(rows[idx].onlyTime || rows[idx].onlyShortTime) && !rows[idx].consumed;
    }

    for (var i = 0; i < rows.length; i++) {
      if (!rows[i].events.length || rows[i].time || rows[i].shortTime) continue;

      // 多行节点：简短状态徽标与紧邻详情行共享同一节点时间，避免错配到下一条历史时间行。
      if (!rows[i].isBadge) {
        if (i - 1 >= 0 && rows[i - 1].isBadge && (rows[i - 1].time || rows[i - 1].shortTime) && rows[i - 1].pairedFrom === 'prev') {
          rows[i].time = rows[i - 1].time;
          rows[i].shortTime = rows[i - 1].shortTime;
          continue;
        }
        if (i - 2 >= 0 && rows[i - 2].isBadge && rows[i - 2].pairedFrom === 'next' &&
          (rows[i - 1].onlyTime || rows[i - 1].onlyShortTime) && rows[i - 1].consumed && !canUseOnlyTime(i + 1)) {
          rows[i].time = rows[i - 2].time;
          rows[i].shortTime = rows[i - 2].shortTime;
          continue;
        }
      }

      if (timeBeforeText) {
        if (canUseOnlyTime(i - 1)) applyOnlyTime(rows[i], rows[i - 1], 'prev');
        else if (canUseOnlyTime(i + 1)) applyOnlyTime(rows[i], rows[i + 1], 'next');
      } else {
        if (canUseOnlyTime(i + 1)) applyOnlyTime(rows[i], rows[i + 1], 'next');
        else if (canUseOnlyTime(i - 1)) applyOnlyTime(rows[i], rows[i - 1], 'prev');
      }
    }

    var hasLateYear = false;
    var hasEarlyYear = false;
    rows.forEach(function (row) {
      if (row.shortTime) {
        var mo = +row.shortTime.slice(0, 2);
        if (mo >= 11) hasLateYear = true;
        else if (mo <= 2) hasEarlyYear = true;
      }
    });
    var wrapShortYear = hasLateYear && hasEarlyYear;

    var all = [];
    rows.forEach(function (row, idx) {
      var sortTime = '';
      if (row.shortTime) {
        var mo = +row.shortTime.slice(0, 2);
        sortTime = (wrapShortYear && mo <= 2 ? '1-' : '0-') + row.shortTime;
      }
      row.events.forEach(function (ev) {
        var item = { category: ev.category, subtype: ev.subtype, time: row.time || '', index: idx };
        if (options.includeMeta) {
          if (sortTime) item.shortTime = sortTime;
          if (ev.postPending) item.postPending = true;
        }
        all.push(item);
      });
    });
    return all;
  }

  function extractStatusEvents(text) {
    return extractStatusEventsInternal(text, { isChinaPost: isChinaPostCarrier('', text), includeMeta: false });
  }

  function pickLatestEvent(events) {
    if (!events || !events.length) return null;
    var timed = events.filter(function (e) { return !!(e && e.time); });
    if (timed.length) {
      var best = timed[0];
      for (var i = 1; i < timed.length; i++) {
        if (timed[i].time > best.time || (timed[i].time === best.time && timed[i].index >= best.index)) {
          best = timed[i];
        }
      }
      return best;
    }
    var shortTimed = events.filter(function (e) { return !!(e && e.shortTime); });
    if (shortTimed.length) {
      var sBest = shortTimed[0];
      for (var j = 1; j < shortTimed.length; j++) {
        if (shortTimed[j].shortTime > sBest.shortTime ||
          (shortTimed[j].shortTime === sBest.shortTime && shortTimed[j].index >= sBest.index)) {
          sBest = shortTimed[j];
        }
      }
      return sBest;
    }
    return events[events.length - 1];
  }

  function pendingSummary(subtype) {
    if (subtype === 'signed') return '已签收，待取件';
    if (subtype === 'delivered') return '快件已到取件点，待取件';
    return '待取件';
  }

  function transitSummary(subtype) {
    if (subtype === 'delivering') return '派送中';
    if (subtype === 'collected') return '已揽收';
    return '运输中';
  }

  function resolveStatusFromEvents(events, ids) {
    var list = Array.isArray(events) ? events : [];
    var picked = list.filter(function (e) { return e && e.category === 'picked'; });
    var pending = list.filter(function (e) { return e && e.category === 'pending'; });
    var transit = list.filter(function (e) { return e && e.category === 'transit'; });

    // 明确的用户已取件是终态：优先于待取/在途，取件事件中选时间最新的一条。
    if (picked.length) {
      var win = pickLatestEvent(picked);
      var warn = [];
      if (pending.length && win.time) {
        var latestPending = pickLatestEvent(pending);
        if (latestPending.time && latestPending.time > win.time) warn.push('LATER_PENDING_AFTER_PICKUP');
      }
      return { status: 'picked', summary: '已取件', eventAt: win.time || '', inferred: false, warningCodes: warn };
    }
    if (pending.length || transit.length) {
      var p = pending.length ? pickLatestEvent(pending) : null;
      var t = transit.length ? pickLatestEvent(transit) : null;
      if (p && t) {
        var pFull = p.time || '';
        var tFull = t.time || '';
        if (pFull && tFull) {
          if (tFull > pFull) {
            return { status: 'transit', summary: transitSummary(t.subtype), eventAt: tFull, inferred: false, warningCodes: [] };
          }
          return { status: 'pending', summary: pendingSummary(p.subtype), eventAt: pFull, inferred: false, warningCodes: [] };
        }
        var pShort = !pFull && p.shortTime ? p.shortTime : '';
        var tShort = !tFull && t.shortTime ? t.shortTime : '';
        if (pShort && tShort) {
          if (tShort > pShort) {
            return { status: 'transit', summary: transitSummary(t.subtype), eventAt: '', inferred: false, warningCodes: [] };
          }
          return { status: 'pending', summary: pendingSummary(p.subtype), eventAt: '', inferred: false, warningCodes: [] };
        }
        if (pFull && !tFull) {
          return { status: 'pending', summary: pendingSummary(p.subtype), eventAt: pFull, inferred: false, warningCodes: [] };
        }
        if (t.postPending) {
          return { status: 'transit', summary: transitSummary(t.subtype), eventAt: tFull, inferred: false, warningCodes: [] };
        }
        return { status: 'pending', summary: pendingSummary(p.subtype), eventAt: pFull, inferred: false, warningCodes: [] };
      }
      if (p) {
        return { status: 'pending', summary: pendingSummary(p.subtype), eventAt: p.time || '', inferred: false, warningCodes: [] };
      }
      return { status: 'transit', summary: transitSummary(t.subtype), eventAt: t.time || '', inferred: false, warningCodes: [] };
    }
    if (ids && (ids.pickupCode || ids.hasPickupCode)) {
      return { status: 'pending', summary: '待取件', eventAt: '', inferred: true, warningCodes: [] };
    }
    var chinaPost = !!(ids && (ids.isChinaPost || normalizeCarrier(ids.carrier) === '邮政EMS'));
    if (chinaPost && ids && (ids.pickupPoint || ids.hasPickupPoint)) {
      return { status: 'pending', summary: '快件已到取件点，待取件', eventAt: '', inferred: true, warningCodes: [] };
    }
    return { status: 'transit', summary: '运输中', eventAt: '', inferred: true, warningCodes: [] };
  }

  /* ------------------------------------------------------------------ *
   * 7. 单件解析与页面扫描结果整理
   * ------------------------------------------------------------------ */

  function failure(code, message, warnings, errors) {
    return {
      ok: false,
      error: { code: code, message: message },
      errors: errors && errors.length ? errors : [{ code: code, message: message }],
      warnings: warnings || []
    };
  }

  function parseShipmentText(rawText, options) {
    options = options || {};
    var warnings = [];
    var normalized = normalizeText(rawText);
    if (!normalized) return failure('EMPTY_TEXT', '没有可解析的文字。', warnings);

    var text = normalized;
    if (text.length > MAX_PARSE_LENGTH) {
      text = text.slice(0, MAX_PARSE_LENGTH);
      warnings.push('文字过长，仅解析了前 ' + MAX_PARSE_LENGTH + ' 个字符。');
    }

    var platform = normalizePlatform(options.platformHint || 'other');
    var wb = extractWaybills(text);
    var pc = extractPickupCode(text);
    var verifierPresent = VERIFY_RE.test(text) || /验证码/.test(text);

    var errors = [];
    if (wb.ambiguous) {
      errors.push({
        code: 'MULTIPLE_WAYBILLS',
        message: '识别到多个不同的运单号，为避免多件包裹混在一起，未生成记录。请只选中或粘贴一件包裹的物流文字。'
      });
    }
    if (pc.ambiguous) {
      errors.push({
        code: 'MULTIPLE_PICKUP_CODES',
        message: '识别到多个不同的取件码，为避免多件包裹混在一起，未生成记录。请只选中或粘贴一件包裹的物流文字。'
      });
    }
    if (errors.length) return failure(errors[0].code, errors[0].message, warnings, errors);

    if (!wb.value && !pc.value) {
      var msg = '未识别到有效的运单号或取件码。';
      if (verifierPresent) msg += '文字中的验证码/校验码不会作为取件码。';
      msg += '请确认文字包含“运单号/快递单号”或“取件码”，或只粘贴一件包裹的物流详情。';
      return failure('NO_IDENTIFIER', msg, warnings);
    }

    var codeValue = pc.value || '';
    var waybillValue = wb.value || '';
    var carrierValue = wb.carrier || (waybillValue ? inferCarrierFromText(text) : '');
    var isChinaPost = isChinaPostCarrier(carrierValue, text);
    var point = extractPickupPoint(text);
    var events = extractStatusEventsInternal(text, { isChinaPost: isChinaPost, includeMeta: true });
    var statusInfo = resolveStatusFromEvents(events, {
      pickupCode: !!codeValue,
      trackingNo: !!waybillValue,
      isChinaPost: isChinaPost,
      pickupPoint: !!point.value
    });

    var draftPickupCode = codeValue;
    if (statusInfo.status === 'picked') {
      draftPickupCode = '';
    } else if (statusInfo.status === 'transit' && codeValue && waybillValue) {
      var transitEvents = events.filter(function (e) { return e && e.category === 'transit'; });
      var pendingEvents = events.filter(function (e) { return e && e.category === 'pending'; });
      var latestT = pickLatestEvent(transitEvents);
      var latestP = pickLatestEvent(pendingEvents);
      var staleCode = false;
      if (latestT && latestP) {
        if ((latestT.time && latestP.time && latestT.time > latestP.time) ||
          (!latestT.time && !latestP.time && latestT.shortTime && latestP.shortTime && latestT.shortTime > latestP.shortTime) ||
          latestT.postPending) {
          staleCode = true;
        }
      } else if (latestT) {
        var textLines = text.split('\n');
        var foundCodeLine = false;
        var allOlder = true;
        for (var ci = 0; ci < textLines.length; ci++) {
          if (textLines[ci].toUpperCase().indexOf(codeValue) === -1) continue;
          foundCodeLine = true;
          var lt = extractFirstTimestamp(textLines[ci]);
          if (latestT.time && lt && latestT.time > lt) continue;
          var ls = !lt ? extractFirstShortTimestamp(textLines[ci]) : '';
          if (!latestT.time && latestT.shortTime && ls && latestT.shortTime > ls) continue;
          allOlder = false;
          break;
        }
        if (foundCodeLine && allOlder) staleCode = true;
      }
      if (staleCode) draftPickupCode = '';
    }

    if (verifierPresent) {
      warnings.push('文字中的登录/支付/短信验证码已忽略，不会作为取件码或运单号保存。');
    }
    if (statusInfo.warningCodes.indexOf('LATER_PENDING_AFTER_PICKUP') !== -1) {
      warnings.push('文本中在已取件之后仍出现待取/运输记录，已按已取处理；请核对是否为多件包裹混在一起。');
    }
    if (point.ambiguous) {
      warnings.push('识别到多个取件点，已优先选择「' + point.value + '」，请核对。');
    }
    if (!codeValue) {
      warnings.push('未识别到取件码，将先按运单记录；取得取件码后可再次导入更新。');
    } else if (!waybillValue) {
      warnings.push('未识别到运单号，将保存为独立取件码记录，不会按尾号与其它运单合并。');
    }
    if (!point.value) {
      warnings.push('未识别到取件点，请核对或在预览中手动填写。');
    }
    if (waybillValue && !carrierValue) {
      warnings.push('未识别到承运商，请在预览中核对或补充。');
    }
    if (statusInfo.inferred) {
      if (codeValue) warnings.push('未识别到明确物流状态，已按取件码默认为待取。');
      else if (statusInfo.status === 'pending') warnings.push('未识别到明确物流状态，已按中国邮政取件位置默认为待取。');
      else warnings.push('未识别到明确物流状态，已按运单默认为在途。');
    }
    if (statusInfo.status === 'picked' && !waybillValue && codeValue) {
      warnings.push('文本显示已取件且没有运单号；已取记录会清除取件码，如需保存历史请补充运单号。');
    }

    var draft = {
      platform: platform,
      carrier: carrierValue,
      trackingNo: waybillValue,
      pickupCode: draftPickupCode,
      pickupPoint: point.value || '',
      status: statusInfo.status,
      summary: statusInfo.summary,
      eventAt: statusInfo.eventAt || '',
      events: extractLogisticsNodes(text),
      packageIndex: 0,
      packageCount: 0
    };

    return {
      ok: true,
      draft: draft,
      warnings: warnings,
      meta: { inferredStatus: !!statusInfo.inferred, source: 'text' }
    };
  }

  // 页面扫描：先解析整页主文字；仅当整页不能作为单件解析时，才尝试把页面分块分别解析。
  // 绝不把多个分块合并成一条记录。
  function draftsFromPageScan(scan, platformHint) {
    var platform = normalizePlatform(platformHint);
    if (SITE_PLATFORM_IDS.indexOf(platform) === -1) {
      return {
        ok: false,
        error: { code: 'UNSUPPORTED_PLATFORM', message: '当前页面不在支持的站点范围（淘宝、天猫、京东、拼多多）。' },
        items: [],
        errors: [],
        warnings: []
      };
    }
    if (!scan || typeof scan !== 'object') {
      return {
        ok: false,
        error: { code: 'SCAN_DATA_INVALID', message: '页面没有返回可用的可见文字。' },
        items: [],
        errors: [],
        warnings: []
      };
    }

    var mainWarnings = [];
    if (scan.truncated) {
      mainWarnings.push('页面可见文字较长，仅读取了前一部分；如识别不完整，请只选中单件物流文字复制后粘贴解析。');
    }
    var mainText = typeof scan.mainText === 'string' ? scan.mainText : '';
    var mainResult = parseShipmentText(mainText, { platformHint: platform });
    var cards = Array.isArray(scan.cards)
      ? scan.cards.filter(function (t) { return typeof t === 'string' && t.trim(); }).slice(0, 12)
      : [];

    if (mainResult.ok) {
      return {
        ok: true,
        items: [{ draft: mainResult.draft, warnings: mainWarnings.concat(mainResult.warnings) }],
        errors: [],
        warnings: mainWarnings,
        source: 'main'
      };
    }

    var retryable = ['MULTIPLE_WAYBILLS', 'MULTIPLE_PICKUP_CODES', 'NO_IDENTIFIER', 'EMPTY_TEXT'].indexOf(mainResult.error.code) !== -1;
    if (!retryable || cards.length < 2) {
      var rejected = failure(mainResult.error.code, mainResult.error.message, mainWarnings.concat(mainResult.warnings || []), mainResult.errors);
      rejected.items = [];
      rejected.errors = [];
      return rejected;
    }

    var items = [];
    var cardErrors = [];
    cards.forEach(function (cardText, index) {
      var r = parseShipmentText(cardText, { platformHint: platform });
      if (r.ok) {
        items.push({ draft: r.draft, warnings: r.warnings });
      } else {
        cardErrors.push({ index: index, error: r.error });
      }
    });

    if (items.length > 0) {
      return {
        ok: true,
        items: items,
        errors: cardErrors,
        warnings: mainWarnings.concat(['已将页面上的多个候选区块分别解析，未跨区块合并，请逐项核对。']),
        source: 'cards'
      };
    }

    var outErr = failure(mainResult.error.code, mainResult.error.message, mainWarnings.concat(mainResult.warnings || []), mainResult.errors);
    outErr.items = [];
    outErr.errors = cardErrors;
    return outErr;
  }

  /* ------------------------------------------------------------------ *
   * 8. 字段规范化、记录校验与去重合并
   * ------------------------------------------------------------------ */

  function sanitizeCarrierText(raw) {
    if (raw === undefined || raw === null) return '';
    var s = cleanOneLine(String(raw));
    s = s.replace(/https?:\/\/\S+/gi, ' ').trim();
    s = s.replace(/[\u0000-\u001f\u007f<>]/g, ' ');
    s = s.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
    s = s.replace(/\b\d{15,20}\b/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 20) s = s.slice(0, 20).trim();
    return s;
  }

  function normalizeCarrier(value) {
    var raw = sanitizeCarrierText(value);
    if (!raw) return '';
    var compact = raw.replace(/\s+/g, '');
    var hit = CARRIER_ALIAS_LOOKUP[compact.toUpperCase()] || CARRIER_ALIAS_LOOKUP[raw.toUpperCase()];
    if (hit) return hit;
    if (/^(?:其他|未知|不详|无)$/.test(raw)) return '';
    return raw;
  }

  function validateDraft(input) {
    var src = (input && typeof input === 'object') ? input : {};
    var errors = [];

    var platform = normalizePlatform(src.platform);
    var carrier = normalizeCarrier(src.carrier);

    var trackingRaw = src.trackingNo === undefined || src.trackingNo === null ? '' : String(src.trackingNo);
    var trackingNo = validateTrackingNo(trackingRaw);
    if (trackingRaw.replace(/[\s+\-]+/g, '') && !trackingNo) {
      errors.push('运单号格式不正确：支持 10–20 位纯数字或 8–24 位字母数字；手机号、热线、订单号不能作为运单号。');
    }
    if (!carrier && trackingNo) carrier = inferCarrierFromTrackingNo(trackingNo);

    var pickupPoint = sanitizePickupPoint(src.pickupPoint);
    var hasChinaPostPoint = carrier === '邮政EMS' && isPlausiblePickupPoint(pickupPoint) && !isTransitHubLocation(pickupPoint);
    var statusRaw = src.status === undefined || src.status === null ? '' : String(src.status).trim();
    var status = normalizeStatus(statusRaw);
    if (statusRaw && !status) errors.push('状态无效，请选择待取、在途或已取。');
    if (!status) {
      status = (trackingNo && !validatePickupCode(src.pickupCode, true) && !hasChinaPostPoint) ? 'transit' : 'pending';
    }

    var codeRaw = src.pickupCode === undefined || src.pickupCode === null ? '' : String(src.pickupCode);
    var codeTrim = normalizePickupCodeRaw(codeRaw);
    var codeNormalized = validatePickupCode(codeRaw, true);
    var pickupCode = '';
    if (status === 'picked') {
      pickupCode = ''; // 标已取清码（导入时已是已取的记录也不保留取件码）
    } else {
      pickupCode = codeNormalized;
      if (codeTrim && !codeNormalized) {
        errors.push('取件码格式不正确：支持 4–12 位字母数字，或类似 3-5-216 的货架码；不支持手机号、日期或验证码。');
      }
    }

    if (status === 'picked') {
      if (!trackingNo) {
        errors.push('已取记录会清除取件码，需填写有效运单号后才能保存历史。');
      }
    } else if (!trackingNo && !pickupCode) {
      errors.push('至少需要填写有效的运单号或取件码。');
    }
    var summary = DEFAULT_SUMMARY[status];
    if (status !== 'picked' && typeof src.summary === 'string' && CANONICAL_SUMMARIES[status].indexOf(src.summary) !== -1) {
      summary = src.summary;
    }
    var events = sanitizeLogisticsEvents(src.events);
    var eventAt = isValidCanonicalDateTime(src.eventAt) ? src.eventAt : '';
    if (!eventAt && events.length && events[0].time) eventAt = events[0].time;
    var meta = normalizePackageMeta(src.packageIndex, src.packageCount);

    var value = {
      platform: platform,
      carrier: carrier,
      trackingNo: trackingNo,
      pickupCode: pickupCode,
      pickupPoint: pickupPoint,
      status: status,
      summary: summary,
      eventAt: eventAt,
      events: events,
      packageIndex: meta.packageIndex,
      packageCount: meta.packageCount
    };
    return { ok: errors.length === 0, errors: errors, value: value };
  }

  function pickRecordFields(source) {
    var out = {};
    RECORD_FIELDS.forEach(function (field) {
      if (field === 'events') {
        out[field] = Array.isArray(source[field]) ? sanitizeLogisticsEvents(source[field]) : [];
      } else if (field === 'packageIndex' || field === 'packageCount') {
        var n = Number(source[field]);
        out[field] = isFinite(n) && n > 0 ? Math.floor(n) : 0;
      } else {
        out[field] = source[field] === undefined || source[field] === null ? '' : source[field];
      }
    });
    return out;
  }

  function buildRecord(draft, options) {
    options = options || {};
    var nowDate = resolveNow(options.now);
    var checked = validateDraft(draft);
    if (!checked.ok) {
      var err = new Error(checked.errors.join('；'));
      err.code = 'INVALID_RECORD';
      err.errors = checked.errors;
      throw err;
    }
    var record = pickRecordFields(checked.value);
    if (record.status === 'picked' && !record.eventAt) {
      record.eventAt = formatBeijingDateTime(nowDate);
    }
    record.updatedAt = nowDate.toISOString();
    return record;
  }

  // 读取本机存储时的防御性白名单清洗：丢弃未知字段，重新派生摘要，失败则丢弃整条。
  function coerceStoredRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var status = normalizeStatus(raw.status);
    if (!status) return null;

    var trackingRaw = raw.trackingNo === undefined || raw.trackingNo === null ? '' : String(raw.trackingNo);
    var trackingNo = validateTrackingNo(trackingRaw);
    if (trackingRaw.replace(/[\s+\-]+/g, '') && !trackingNo) return null;

    var codeRaw = raw.pickupCode === undefined || raw.pickupCode === null ? '' : String(raw.pickupCode);
    var pickupCode = status === 'picked' ? '' : validatePickupCode(codeRaw, true);
    if (status !== 'picked' && normalizePickupCodeRaw(codeRaw) && !pickupCode) return null;
    if (status !== 'picked' && !trackingNo && !pickupCode) return null;

    var updatedAt = normalizeIsoTimestamp(raw.updatedAt);
    if (!updatedAt) return null;

    var platform = normalizePlatform(raw.platform);
    var carrier = normalizeCarrier(raw.carrier);
    if (!carrier && trackingNo) carrier = inferCarrierFromTrackingNo(trackingNo);
    var pickupPoint = sanitizePickupPoint(raw.pickupPoint);
    var summary = DEFAULT_SUMMARY[status];
    if (status !== 'picked' && typeof raw.summary === 'string' && CANONICAL_SUMMARIES[status].indexOf(raw.summary) !== -1) {
      summary = raw.summary;
    }
    var events = sanitizeLogisticsEvents(raw.events);
    var eventAt = isValidCanonicalDateTime(raw.eventAt) ? raw.eventAt : '';
    if (!eventAt && events.length && events[0].time) eventAt = events[0].time;
    if (status === 'picked' && !eventAt) eventAt = formatBeijingDateTime(updatedAt);
    var meta = normalizePackageMeta(raw.packageIndex, raw.packageCount);

    return pickRecordFields({
      platform: platform,
      carrier: carrier,
      trackingNo: trackingNo,
      pickupCode: pickupCode,
      pickupPoint: pickupPoint,
      status: status,
      summary: summary,
      eventAt: eventAt,
      events: events,
      packageIndex: meta.packageIndex,
      packageCount: meta.packageCount,
      updatedAt: updatedAt
    });
  }

  // 记录键只用于本机去重/定位，不写入存储：
  //  - 有运单号：w:完整运单号（绝不使用尾号）
  //  - 无运单号有取件码：c:平台|取件点|完整取件码
  //  - 无运单号的已取记录（清码后）：p:平台|取件点|取件时间|更新时间
  function recordKey(record) {
    if (!record || typeof record !== 'object') return '';
    var trackingNo = validateTrackingNo(record.trackingNo);
    if (trackingNo) return 'w:' + trackingNo;
    var platform = normalizePlatform(record.platform);
    var pickupPoint = sanitizePickupPoint(record.pickupPoint);
    var pickupCode = validatePickupCode(record.pickupCode, true);
    if (pickupCode) return 'c:' + platform + '|' + pickupPoint + '|' + pickupCode;
    if (normalizeStatus(record.status) === 'picked') {
      var eventAt = isValidCanonicalDateTime(record.eventAt) ? record.eventAt : '';
      var updatedAt = normalizeIsoTimestamp(record.updatedAt) || '';
      return 'p:' + platform + '|' + pickupPoint + '|' + eventAt + '|' + updatedAt;
    }
    return '';
  }

  function preferRecord(a, b) {
    var aPicked = a.status === 'picked';
    var bPicked = b.status === 'picked';
    if (aPicked !== bPicked) return aPicked ? a : b;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
    if (statusRank(a.status) !== statusRank(b.status)) return statusRank(a.status) > statusRank(b.status) ? a : b;
    return a;
  }

  // 清洗并去重记录；重复相同记录键时优先保留已取，其次较新更新时间。
  function sanitizeRecords(rawList) {
    if (!Array.isArray(rawList)) return [];
    var out = [];
    var indexByKey = {};
    for (var i = 0; i < rawList.length; i++) {
      var rec = coerceStoredRecord(rawList[i]);
      if (!rec) continue;
      var key = recordKey(rec);
      if (!key) continue;
      if (!hasOwn(indexByKey, key)) {
        indexByKey[key] = out.length;
        out.push(rec);
      } else {
        var pos = indexByKey[key];
        out[pos] = preferRecord(out[pos], rec);
      }
    }
    return out;
  }

  function mergeOne(existing, incoming, nowIso) {
    var base = pickRecordFields(existing);
    var merged = pickRecordFields(existing);

    // 1) 非敏感元数据：优先保留已知平台/承运商，仅补空
    if (merged.platform === 'other' && incoming.platform !== 'other') merged.platform = incoming.platform;
    if (!merged.carrier && incoming.carrier) merged.carrier = incoming.carrier;

    if (existing.status === 'picked') {
      // 已取是终态：重复旧数据（待取/在途/已取）都不能让取件码或状态复活。
      merged.status = 'picked';
      merged.pickupCode = '';
      merged.summary = '已取件';
      if (!merged.eventAt) merged.eventAt = existing.eventAt || formatBeijingDateTime(existing.updatedAt);
      if (!merged.pickupPoint && incoming.pickupPoint) merged.pickupPoint = incoming.pickupPoint;
    } else {
      var incomingWins = false;
      if (incoming.status === 'picked') {
        incomingWins = true; // 最新用户已取件优先于旧待取
      } else if (incoming.eventAt && existing.eventAt) {
        if (incoming.eventAt > existing.eventAt) incomingWins = true;
        else if (incoming.eventAt === existing.eventAt) incomingWins = statusRank(incoming.status) > statusRank(existing.status);
      } else if (incoming.eventAt && !existing.eventAt) {
        incomingWins = true;
      } else if (!incoming.eventAt && existing.eventAt) {
        incomingWins = false;
      } else {
        incomingWins = statusRank(incoming.status) > statusRank(existing.status);
      }

      if (incomingWins) {
        var newerTransitOverPending = incoming.status === 'transit' && existing.status === 'pending' &&
          incoming.eventAt && existing.eventAt && incoming.eventAt > existing.eventAt;
        merged.status = incoming.status;
        merged.summary = incoming.summary;
        merged.eventAt = incoming.eventAt || '';
        merged.pickupPoint = incoming.pickupPoint || existing.pickupPoint;
        merged.pickupCode = (incoming.status === 'picked' || newerTransitOverPending)
          ? ''
          : (incoming.pickupCode || existing.pickupCode);
        if (incoming.packageCount) {
          merged.packageCount = incoming.packageCount;
          merged.packageIndex = incoming.packageIndex;
        }
        if (incoming.status === 'picked') {
          merged.summary = '已取件';
          merged.eventAt = incoming.eventAt || existing.eventAt || formatBeijingDateTime(nowIso);
        }
      } else {
        var olderIncomingCode = merged.status === 'transit' &&
          incoming.eventAt && existing.eventAt && incoming.eventAt < existing.eventAt;
        if (!merged.pickupPoint && incoming.pickupPoint) merged.pickupPoint = incoming.pickupPoint;
        if (!merged.pickupCode && incoming.pickupCode && !olderIncomingCode) merged.pickupCode = incoming.pickupCode;
        if (!merged.packageCount && incoming.packageCount) {
          merged.packageCount = incoming.packageCount;
          merged.packageIndex = incoming.packageIndex;
        }
      }
      if (incoming.events.length) {
        var mergedEvents = mergeEventLists(incomingWins ? incoming.events : merged.events, incomingWins ? merged.events : incoming.events);
        if (!sameEvents(mergedEvents, merged.events)) merged.events = mergedEvents;
      }
    }

    if (merged.status === 'picked') {
      merged.pickupCode = '';
      merged.summary = '已取件';
    }

    var changed = false;
    for (var i = 0; i < RECORD_FIELDS.length; i++) {
      var f = RECORD_FIELDS[i];
      if (f === 'updatedAt') continue;
      if (f === 'events') {
        if (!sameEvents(merged.events, base.events)) {
          changed = true;
          break;
        }
        continue;
      }
      if (merged[f] !== base[f]) {
        changed = true;
        break;
      }
    }
    if (!changed) return { record: base, changed: false };
    merged.updatedAt = nowIso;
    return { record: pickRecordFields(merged), changed: true };
  }

  // 合并一条草稿/记录：返回新数组，不修改入参。
  // action: added | updated | unchanged
  function mergeRecord(records, incomingInput, options) {
    options = options || {};
    var nowDate = resolveNow(options.now);
    var nowIso = nowDate.toISOString();
    var incoming = buildRecord(incomingInput, { now: nowDate });
    var key = recordKey(incoming);
    if (!key) {
      var err = new Error('记录缺少可用的运单号或取件码。');
      err.code = 'INVALID_RECORD';
      throw err;
    }

    var list = sanitizeRecords(records);
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (recordKey(list[i]) === key) {
        idx = i;
        break;
      }
    }
    if (idx === -1) {
      list.push(incoming);
      return { records: list, action: 'added', record: incoming, key: key };
    }
    var result = mergeOne(list[idx], incoming, nowIso);
    if (!result.changed) {
      return { records: list, action: 'unchanged', record: list[idx], key: key };
    }
    list[idx] = result.record;
    return { records: list, action: 'updated', record: result.record, key: recordKey(result.record) };
  }

  // 标已取：清除取件码、保留已取历史；无运单号的记录会改用不含原码的匿名键。
  function markRecordPicked(records, key, options) {
    options = options || {};
    var nowDate = resolveNow(options.now);
    var nowIso = nowDate.toISOString();
    var list = sanitizeRecords(records);
    var targetKey = String(key || '');
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (recordKey(list[i]) === targetKey) {
        idx = i;
        break;
      }
    }
    if (idx === -1) {
      return { records: list, changed: false, found: false, record: null };
    }
    var existing = list[idx];
    if (existing.status === 'picked' && !existing.pickupCode) {
      return { records: list, changed: false, found: true, record: existing };
    }
    var updated = pickRecordFields(existing);
    updated.status = 'picked';
    updated.pickupCode = '';
    updated.summary = '已取件';
    updated.eventAt = formatBeijingDateTime(nowDate);
    updated.updatedAt = nowIso;
    list[idx] = updated;
    return { records: list, changed: true, found: true, record: updated };
  }

  function deleteRecord(records, key) {
    var list = sanitizeRecords(records);
    var targetKey = String(key || '');
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (recordKey(list[i]) === targetKey) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return { records: list, changed: false, removed: null };
    var removed = list[idx];
    list.splice(idx, 1);
    return { records: list, changed: true, removed: removed };
  }

  /* ------------------------------------------------------------------ *
   * 9. 列表统计、筛选、分组、遮码
   * ------------------------------------------------------------------ */

  function countByStatus(records) {
    var counts = { all: 0, pending: 0, transit: 0, picked: 0 };
    (Array.isArray(records) ? records : []).forEach(function (r) {
      if (r && STATUS_LABELS[r.status]) {
        counts.all++;
        counts[r.status]++;
      }
    });
    return counts;
  }

  function filterRecords(records, filter) {
    var f = (filter === 'pending' || filter === 'transit' || filter === 'picked') ? filter : 'all';
    return (Array.isArray(records) ? records : []).filter(function (r) {
      return r && (f === 'all' || r.status === f);
    });
  }

  function displayRank(status) {
    if (status === 'pending') return 0;
    if (status === 'transit') return 1;
    if (status === 'picked') return 2;
    return 3;
  }

  // 按站点集中分组；组内“待取”在前，其次更新时间倒序。返回项的 index 指向原 records 数组。
  function groupRecordsByPlatform(records, filter) {
    var list = Array.isArray(records) ? records : [];
    var f = (filter === 'pending' || filter === 'transit' || filter === 'picked') ? filter : 'all';
    var buckets = {};
    var positions = {};
    list.forEach(function (r, index) {
      if (!r || !STATUS_LABELS[r.status]) return;
      var key = recordKey(r);
      if (!key) return;
      positions[key] = index;
    });
    list.forEach(function (r) {
      if (!r || !STATUS_LABELS[r.status]) return;
      if (f !== 'all' && r.status !== f) return;
      var key = recordKey(r);
      if (!key) return;
      var p = normalizePlatform(r.platform);
      if (!buckets[p]) buckets[p] = [];
      buckets[p].push({ key: key, record: r, index: positions[key] });
    });
    var groups = [];
    PLATFORM_ORDER.forEach(function (p) {
      var items = buckets[p];
      if (!items || !items.length) return;
      items.sort(function (a, b) {
        var ra = displayRank(a.record.status), rb = displayRank(b.record.status);
        if (ra !== rb) return ra - rb;
        if (a.record.updatedAt !== b.record.updatedAt) return a.record.updatedAt < b.record.updatedAt ? 1 : -1;
        if (a.key !== b.key) return a.key < b.key ? -1 : 1;
        return 0;
      });
      var pendingCount = items.filter(function (it) { return it.record.status === 'pending'; }).length;
      groups.push({
        platform: p,
        label: PLATFORMS[p].label,
        items: items,
        count: items.length,
        pendingCount: pendingCount
      });
    });
    return groups;
  }

  // 按实际取件点分组；有取件点的组在前，未填写取件点的组固定在最后。
  function groupRecordsByPickupPoint(records, filter) {
    var list = Array.isArray(records) ? records : [];
    var f = (filter === 'pending' || filter === 'transit' || filter === 'picked') ? filter : 'all';
    var buckets = {};
    var order = [];
    var positions = {};
    list.forEach(function (r, index) {
      if (!r || !STATUS_LABELS[r.status]) return;
      var key = recordKey(r);
      if (!key) return;
      positions[key] = index;
    });
    list.forEach(function (r) {
      if (!r || !STATUS_LABELS[r.status]) return;
      if (f !== 'all' && r.status !== f) return;
      var key = recordKey(r);
      if (!key) return;
      var point = typeof r.pickupPoint === 'string' ? r.pickupPoint.trim() : '';
      if (!Object.prototype.hasOwnProperty.call(buckets, point)) {
        buckets[point] = [];
        order.push(point);
      }
      buckets[point].push({ key: key, record: r, index: positions[key] });
    });
    var groups = order.map(function (point) {
      var items = buckets[point];
      items.sort(function (a, b) {
        var ra = displayRank(a.record.status), rb = displayRank(b.record.status);
        if (ra !== rb) return ra - rb;
        if (a.record.updatedAt !== b.record.updatedAt) return a.record.updatedAt < b.record.updatedAt ? 1 : -1;
        if (a.key !== b.key) return a.key < b.key ? -1 : 1;
        return 0;
      });
      var pendingCount = items.filter(function (it) { return it.record.status === 'pending'; }).length;
      return {
        pickupPoint: point,
        label: point || '取件点未填写',
        unknown: point === '',
        items: items,
        count: items.length,
        pendingCount: pendingCount
      };
    });
    groups.sort(function (a, b) {
      if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
      if (a.pendingCount !== b.pendingCount) return b.pendingCount - a.pendingCount;
      if (a.label !== b.label) return a.label < b.label ? -1 : 1;
      return 0;
    });
    return groups;
  }

  // 遮码仅用于界面默认展示，不改变存储与复制值。
  function maskPickupCode() {
    return '••••••';
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    MAX_RECORDS: MAX_RECORDS,
    MAX_PARSE_LENGTH: MAX_PARSE_LENGTH,
    PLATFORMS: PLATFORMS,
    PLATFORM_ORDER: PLATFORM_ORDER,
    SITE_PLATFORM_IDS: SITE_PLATFORM_IDS,
    STATUS: STATUS,
    STATUS_LABELS: STATUS_LABELS,
    DEFAULT_SUMMARY: DEFAULT_SUMMARY,
    CANONICAL_SUMMARIES: CANONICAL_SUMMARIES,
    RECORD_FIELDS: RECORD_FIELDS,

    normalizeText: normalizeText,
    normalizeHostname: normalizeHostname,
    matchPlatform: matchPlatform,
    matchPlatformFromUrl: matchPlatformFromUrl,
    isAllowedUrl: isAllowedUrl,
    normalizePlatform: normalizePlatform,
    platformLabel: platformLabel,
    normalizeStatus: normalizeStatus,

    normalizePickupCode: normalizePickupCode,
    validatePickupCode: validatePickupCode,
    extractPickupCode: extractPickupCode,
    normalizeTrackingNo: normalizeTrackingNo,
    validateTrackingNo: validateTrackingNo,
    inferCarrierFromTrackingNo: inferCarrierFromTrackingNo,
    normalizeCarrier: normalizeCarrier,
    sanitizeCarrierText: sanitizeCarrierText,
    extractWaybills: extractWaybills,
    sanitizePickupPoint: sanitizePickupPoint,
    extractPickupPoint: extractPickupPoint,
    extractStatusEvents: extractStatusEvents,
    resolveStatusFromEvents: resolveStatusFromEvents,
    extractLogisticsNodes: extractLogisticsNodes,
    sanitizeLogisticsText: sanitizeLogisticsText,
    sanitizeLogisticsEvents: sanitizeLogisticsEvents,
    sanitizePackageMeta: normalizePackageMeta,
    parseShipmentText: parseShipmentText,
    draftsFromPageScan: draftsFromPageScan,

    validateDraft: validateDraft,
    buildRecord: buildRecord,
    coerceStoredRecord: coerceStoredRecord,
    recordKey: recordKey,
    sanitizeRecords: sanitizeRecords,
    mergeRecord: mergeRecord,
    markRecordPicked: markRecordPicked,
    deleteRecord: deleteRecord,
    countByStatus: countByStatus,
    filterRecords: filterRecords,
    groupRecordsByPlatform: groupRecordsByPlatform,
    groupRecordsByPickupPoint: groupRecordsByPickupPoint,

    formatBeijingDateTime: formatBeijingDateTime,
    isValidCanonicalDateTime: isValidCanonicalDateTime,
    maskPickupCode: maskPickupCode
  };
});
