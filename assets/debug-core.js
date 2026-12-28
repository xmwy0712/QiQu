/*
 * 齐取 v2 · 历史订单调试模式纯逻辑
 * 只做历史订单分类、订单卡去重键、包裹脱敏展示模型与固定枚举诊断报告。
 * 不访问 DOM、网络、chrome.* 或正式清单；历史取件码只在调用方传入的内存表中暂存。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquDebugCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_ORDERS_PER_PLATFORM = 5;
  var PLATFORM_IDS = ['taobao', 'jd', 'pdd'];
  var PLATFORM_LABELS = { taobao: '淘宝', jd: '京东', pdd: '拼多多' };
  var MASKED_CODE = '••••••';

  // 仅用于独立调试页的控制标记；不包含订单数据或正式清单键。
  var SESSION_KEYS = {
    AUTOSTART: 'qiqu.debug.autostart',
    TAB: 'qiqu.debug.tab'
  };

  var ERROR_CATEGORIES = {
    LOGIN_REQUIRED: 'LOGIN_REQUIRED',
    VERIFICATION_REQUIRED: 'VERIFICATION_REQUIRED',
    PERMISSION_DENIED: 'PERMISSION_DENIED',
    RECOGNITION_FAILED: 'RECOGNITION_FAILED',
    NO_LOGISTICS: 'NO_LOGISTICS',
    NO_PICKUP_CODE: 'NO_PICKUP_CODE',
    PAGE_LIMIT: 'PAGE_LIMIT',
    PAGE_ERROR: 'PAGE_ERROR',
    STOPPED: 'STOPPED'
  };

  var FIXED_ERROR_CATEGORIES = [
    'LOGIN_REQUIRED', 'VERIFICATION_REQUIRED', 'PERMISSION_DENIED',
    'RECOGNITION_FAILED', 'NO_LOGISTICS', 'NO_PICKUP_CODE',
    'PAGE_LIMIT', 'PAGE_ERROR', 'STOPPED'
  ];

  var ERROR_LABELS = {
    LOGIN_REQUIRED: '需要登录',
    VERIFICATION_REQUIRED: '需要完成验证',
    PERMISSION_DENIED: '无页面访问权限',
    RECOGNITION_FAILED: '页面识别失败',
    NO_LOGISTICS: '未读取到物流信息',
    NO_PICKUP_CODE: '无取件码',
    PAGE_LIMIT: '达到翻页上限',
    PAGE_ERROR: '页面加载或读取失败',
    STOPPED: '已手动停止'
  };

  var PHASES = {
    IDLE: 'idle',
    OPENING: 'opening',
    SCANNING: 'scanning',
    READING_DETAIL: 'reading_detail',
    DONE: 'done',
    PARTIAL: 'partial',
    FAILED: 'failed',
    NEEDS_LOGIN: 'needs_login',
    NEEDS_VERIFY: 'needs_verify',
    PERMISSION_DENIED: 'permission_denied',
    STOPPED: 'stopped'
  };

  var FIXED_PHASES = [
    'idle', 'opening', 'scanning', 'reading_detail', 'done', 'partial',
    'failed', 'needs_login', 'needs_verify', 'permission_denied', 'stopped'
  ];

  var PACKAGE_STATE_LABELS = {
    ok: '已读取',
    no_pickup_code: '无取件码',
    trace_only: '仅轨迹 · 无取件码',
    no_logistics: '无物流 · 失败占位',
    recognition_failed: '识别失败 · 失败占位'
  };

  // 详情读取失败的固定脱敏原因；只输出枚举/固定说明，绝不携带页面原文、URL 或订单内容。
  var FAILURE_REASON_LABELS = {
    EXPLICIT_NO_LOGISTICS: '页面明确显示暂无物流信息，已检查无物流',
    DETAIL_EMPTY_SHELL: '详情页加载后仍为空壳或未就绪',
    DETAIL_PAGE_TIMEOUT: '详情页加载超时',
    NO_LOGISTICS_IDENTIFIER: '详情页未识别到有效运单号或取件码',
    MULTIPLE_PACKAGES_UNSPLIT: '详情页含多个包裹或标识但无法安全拆分',
    DETAIL_UNTRUSTED: '详情页不在同平台可信只读范围',
    DETAIL_UNSAFE_CONTROL: '详情入口未通过安全校验',
    DETAIL_DYNAMIC_TIMEOUT: '动态详情点击后未打开或加载超时',
    DETAIL_NOT_OPENED: '详情入口未打开真实页面',
    DETAIL_DRIVER_ERROR: '详情页读取失败（页面限制或加载中断）',
    DETAIL_PARSE_FAILED: '详情页文字无法安全解析',
    DETAIL_FOLLOW_FAILED: '详情跟随链接失败或超出上限',
    NO_LOGISTICS_NO_ENTRY: '卡片没有可信物流详情入口',
    DETAIL_FAILURE_OTHER: '详情读取失败（其他原因）'
  };

  function normalizeFailureReasonCode(code) {
    var c = typeof code === 'string' ? code.trim() : '';
    if (!c) return '';
    if (Object.prototype.hasOwnProperty.call(FAILURE_REASON_LABELS, c)) return c;
    if (/EXPLICIT_NO_LOGISTICS|NO_LOGISTICS_INFO|NO_LOGISTICS_DETAIL/.test(c)) return 'EXPLICIT_NO_LOGISTICS';
    if (/EMPTY_SHELL/.test(c)) return 'DETAIL_EMPTY_SHELL';
    if (/MULTIPLE|AMBIGUOUS|UNSPLIT/.test(c)) return 'MULTIPLE_PACKAGES_UNSPLIT';
    if (/UNTRUSTED/.test(c)) return 'DETAIL_UNTRUSTED';
    if (/UNSAFE/.test(c)) return 'DETAIL_UNSAFE_CONTROL';
    if (/DYNAMIC_TIMEOUT/.test(c)) return 'DETAIL_DYNAMIC_TIMEOUT';
    if (/NOT_OPENED|CONTROL_UNAVAILABLE|CLICK_FAILED|MENU_NOT_FOUND|MENU_UNAVAILABLE/.test(c)) return 'DETAIL_NOT_OPENED';
    if (/FOLLOW/.test(c)) return 'DETAIL_FOLLOW_FAILED';
    if (/TIMEOUT/.test(c)) return 'DETAIL_PAGE_TIMEOUT';
    if (/NO_LOGISTICS_IDENTIFIER|NO_IDENTIFIER|UNRECOGNIZED|NO_LOGISTICS/.test(c)) return 'NO_LOGISTICS_IDENTIFIER';
    if (/DRIVER|INJECTION|PAGE_ERROR|FRAME/.test(c)) return 'DETAIL_DRIVER_ERROR';
    if (/PARSE|INVALID/.test(c)) return 'DETAIL_PARSE_FAILED';
    return 'DETAIL_FAILURE_OTHER';
  }

  function normalizeFailureReasonForState(state, code) {
    var byCode = normalizeFailureReasonCode(code);
    if (byCode) return byCode;
    if (state === 'no_logistics') return 'EXPLICIT_NO_LOGISTICS';
    if (state === 'unrecognized') return 'NO_LOGISTICS_IDENTIFIER';
    if (state === 'ambiguous') return 'MULTIPLE_PACKAGES_UNSPLIT';
    if (state === 'timeout') return 'DETAIL_PAGE_TIMEOUT';
    if (state === 'recognition_failed') return 'DETAIL_PARSE_FAILED';
    if (state === 'unsupported') return 'DETAIL_NOT_OPENED';
    if (state === 'driver_error') return 'DETAIL_DRIVER_ERROR';
    if (state === 'invalid') return 'DETAIL_UNTRUSTED';
    if (state === 'follow_failed') return 'DETAIL_FOLLOW_FAILED';
    return 'DETAIL_FAILURE_OTHER';
  }

  function failureReasonBucket(code) {
    var c = normalizeFailureReasonCode(code) || 'DETAIL_FAILURE_OTHER';
    if (c === 'EXPLICIT_NO_LOGISTICS') return 'ExplicitNoLogistics';
    if (c === 'DETAIL_EMPTY_SHELL') return 'EmptyShell';
    if (c === 'NO_LOGISTICS_IDENTIFIER') return 'NoIdentifier';
    if (c === 'MULTIPLE_PACKAGES_UNSPLIT') return 'Ambiguous';
    if (c === 'DETAIL_PAGE_TIMEOUT' || c === 'DETAIL_DYNAMIC_TIMEOUT') return 'Timeout';
    if (c === 'DETAIL_UNTRUSTED' || c === 'DETAIL_UNSAFE_CONTROL' || c === 'DETAIL_NOT_OPENED') return 'Unsafe';
    if (c === 'DETAIL_DRIVER_ERROR') return 'DriverError';
    if (c === 'DETAIL_FOLLOW_FAILED') return 'Unsafe';
    if (c === 'NO_LOGISTICS_NO_ENTRY') return 'NoEntry';
    return 'Other';
  }

  var EXPLICIT_NO_LOGISTICS_TEXT_RE = /(?:(?:暂无|暂时没有|暂时无|没有|尚无|查无|无)(?:相关|任何)?(?:快递|包裹)?物流(?!(?:单号|单|运单|取件码|快递员|电话))(?:\s*(?:信息|详情|记录|轨迹|数据|跟踪))?|(?:物流|包裹物流|快递物流)(?:信息|详情|记录|轨迹)\s*(?:暂无|为空|暂时没有|没有))/;

  var EXCLUDED_STATUS_RULES = [
    { code: 'STATUS_CANCELLED', re: /已取消|交易取消|订单取消|取消成功/ },
    { code: 'STATUS_CLOSED', re: /交易关闭|订单关闭|已关闭|关闭交易/ },
    { code: 'STATUS_UNPAID', re: /待付款|等待付款|待支付|未付款|等待支付/ },
    { code: 'STATUS_UNSHIPPED', re: /待发货|等待发货|未发货|待出库/ },
    { code: 'STATUS_PENDING_RECEIPT', re: /待收货|待确认收货|等待收货|待签收/ }
  ];

  var COMPLETED_STATUS_RULES = [
    { label: '交易成功', re: /交易成功|成交成功|已成交/ },
    { label: '已完成', re: /已完成|订单完成|交易完成|购买成功/ },
    { label: '已签收', re: /已签收|签收成功/ },
    { label: '已收货', re: /已收货|已确认收货|确认收货成功/ },
    { label: '已拼单', re: /已拼单/, requireLogistics: true },
    { label: '已拼成', re: /已拼成/, requireLogistics: true },
    { label: '拼单成功', re: /拼单成功/, requireLogistics: true },
    { label: '已评价', re: /已评价/, requireLogistics: true }
  ];

  // 状态识别前先剔除操作按钮、售后语境和整条筛选导航，避免整卡子串误伤已完成订单。
  var FILTER_LABEL_RE = /(?:筛选条件?|订单筛选)\s*[:：]?\s*(?:(?:全部订单|全部|待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)[\s|\/·,，;；]*[（(]?\d*[）)]?\s*){1,}/g;
  var FILTER_BAR_RE = /(?:全部订单|全部)(?:[\s|\/·,，;；]*[（(]\d+[）)]|[\s|\/·,，;；]*\d+)?(?:[\s|\/·,，;；]*(?:待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)(?:[\s|\/·,，;；]*[（(]\d+[）)]|[\s|\/·,，;；]*\d+)?){2,}/g;
  var FILTER_NAV_CLUSTER_RE = /(?:(?:待付款|待支付|待发货|待收货|待确认收货|已完成|已签收|已取消|已关闭|待评价|交易关闭)[\s|\/·,，;；]*(?:[（(]\d+[）)]|\d+)?[\s|\/·,，;；]*){3,}/g;
  var AFTER_SALES_NOISE_RE = /(?:(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?(?:售后服务|售后申请|售后进度|售后记录|售后详情|售后)(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?|(?:申请|已关闭|关闭|已取消|取消|已完成|完成|成功|处理中|中)?(?:退款申请|退货申请|退款|退货|运费险|价保)(?:已关闭|关闭|已取消|取消成功|取消|已完成|完成|成功|处理中|中)?)/g;
  var ACTION_STATUS_NOISE_RE = /(?:取消订单|关闭订单|申请取消|取消申请|申请售后|删除订单|再次购买)/g;

  var DIAGNOSTIC_STAT_KEYS = [
    'pagesScanned', 'cardsSeen', 'excludedCards', 'eligibleCards', 'selectedOrders',
    'detailsOpened', 'packagesRead', 'withPickupCode', 'noPickupCode', 'noLogistics',
    'recognitionFailures', 'duplicatesSkipped',
    'excludedCancelled', 'excludedClosed', 'excludedUnpaid', 'excludedUnshipped',
    'excludedPendingReceipt', 'excludedVirtual', 'excludedNoHistorySignal', 'excludedOther',
    'entryHref', 'entrySpa', 'entryNone',
    'cardSourceControl', 'cardSourceExplicit', 'cardSourceGeneric', 'cardSourceUnknown',
    'paginationNextPresent', 'paginationNextEnabled', 'paginationNextDisabled',
    'paginationNextUnsafe', 'paginationLoadMorePresent', 'paginationLastPage',
    'errorStageOpen', 'errorStageList', 'errorStagePagination', 'errorStageDetail',
    'errorStageReturnList', 'errorStageOther', 'errorStageTotal',
    'noLogisticsDetailUnrecognized', 'noLogisticsNoEntry',
    'detailClickAttempts', 'validLogisticsPackages', 'placeholderPackages', 'traceOnlyPackages',
    'listViewLogisticsControls', 'listCompletedSignal', 'listPriceSignal',
    'listMatchedControls', 'listCandidateRejected', 'listShortCards',
    'listDuplicateTextCards', 'listVisibleIframes', 'listShellSignal',
    'detailTrustedOrderPage', 'detailTrustedLogisticsPage', 'detailNotOpened',
    'detailDynamicTimeout', 'detailOverlay', 'detailFollowLinks',
    'detailWaybillLabelHits', 'detailPickupLabelHits',
    'detailWaybillRecognized', 'detailPickupRecognized',
    'detailTraceEvents', 'detailTraceOnly', 'detailEmptyShell',
    'detailVisibleIframes', 'detailAmbiguous', 'detailParseFailed',
    'reasonControlMiss', 'reasonClickNoNav', 'reasonMenuNotFound',
    'reasonMenuRejected', 'reasonNewPageMismatch',
    'jdSummaryEntriesSelected', 'jdOrderDetailEntriesSelected',
    'jdSummaryTextFound', 'jdSummaryIconFound', 'jdSummaryNewTabSeen',
    'jdSummaryRejectNoIcon', 'jdSummaryRejectMultiImage', 'jdSummaryRejectNotClickable',
    'jdSummaryRejectUnsafe', 'jdSummaryRejectNoOrderDetail', 'jdSummaryRejectAmbiguous',
    'jdSummaryHrefFound', 'jdSummaryExplicitClick', 'jdSummaryCardHasAnchor',
    'jdSummaryCardDetailsAnchor', 'jdSummaryOrderDetailAnchor', 'jdSummaryClickDomChanged',
    'detailFailureExplicitNoLogistics', 'detailFailureEmptyShell',
    'detailFailureNoIdentifier', 'detailFailureAmbiguous',
    'detailFailureTimeout', 'detailFailureUnsafe',
    'detailFailureDriverError', 'detailFailureNoEntry', 'detailFailureOther'
  ];

  var VIRTUAL_ORDER_RE = /(?:虚拟商品|虚拟订单|虚拟充值|话费充值|流量充值|游戏点卡|电子卡券|电子兑换券|卡券兑换|机票|酒店预订|门票预订|旅游度假|保险服务|到店服务)/;
  var VIEW_LOGISTICS_RE = /(?:查看物流|物流详情|查看物流详情|查看包裹物流|物流跟踪|查看跟踪|京东物流跟踪|订单跟踪|物流信息|跟踪物流|查看配送信息|查看运单)/;
  var CARRIER_TEXT_RE = /(顺丰速运|顺丰快递|顺丰速递|顺丰|京东物流|京东快递|京东快运|京东|韵达快递|韵达速递|韵达快运|韵达|中通快递|中通速递|中通快运|中通|圆通速递|圆通快递|圆通|申通快递|申通速递|申通|极兔速递|极兔快递|极兔|中国邮政EMS|EMS特快专递|邮政特快专递|邮政标准快递|邮政EMS|EMS|邮政快递包裹|邮政包裹|中国邮政|邮政|德邦快递|德邦物流|德邦|菜鸟速递|菜鸟直送|丹鸟|丰网速运|丰网|百世快递|百世快运|百世汇通|百世|宅急送|跨越速运|跨越|安能物流|安能|优速快递|优速物流|优速|天天快递|天天|递四方|4PX|顺心捷达|信丰物流|信丰|壹米滴答|中铁快运)/;

  var DEBUG_WAYBILL_LABEL_SOURCE = '快递运单号|物流运单号|运单号码|运单编号|快递单号|物流单号|包裹单号|货运单号|快递编号|物流编号|运单号|物流号码|包裹编号|快递号码|运单编码|物流编码|快递编码|货运编号';
  var DEBUG_ORDER_ID_RE = /(?:订单编号|订单号|交易号|交易编号|订单ID)\s*[:：#：]?\s*([A-Za-z0-9_-]{4,})/gi;
  var DEBUG_TRACE_ORDER_NOISE_RE = /(?:实付|实付款|应付|下单时间|店铺|商品|合计|总计|交易成功|确认收货|加入购物车|订单编号|订单号|交易号|全部订单|订单列表|我的订单|订单金额)/;
  var DEBUG_TRACE_HEADER_RE = /(?:物流详情|物流信息|物流跟踪|物流状态|物流轨迹|运单详情|包裹物流|配送信息)/;
  var DEBUG_TRACE_STATUS_RE = /(?:已签收|签收成功|已妥投|运输中|正在运输|派送中|正在派送|派件中|待签收|已揽收|已揽件|已发货|已发出|已出库|已到达|到达|已抵达|抵达|已发往|发往|已离开|离开|已中转|中转|转运|分拣|装车|封车|发车|送往|运往|发出|发货完成|验货完成|运送|已投递|已代收|已入库|已上架|已入柜|已投柜|待取件|已取件|已取走|投递|派送|揽收)/;
  var DEBUG_TRACE_TS_RE = /20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?(?:[T\s]+)\d{1,2}\s*[:时]\s*\d{1,2}(?:\s*[:分]\s*\d{1,2})?\s*秒?/;

  function debugNormalizeLogisticsText(core, rawText) {
    var s = typeof rawText === 'string' ? rawText.replace(/\r\n?/g, '\n') : '';
    if (!s) return '';
    var orderIds = {};
    var om;
    DEBUG_ORDER_ID_RE.lastIndex = 0;
    while ((om = DEBUG_ORDER_ID_RE.exec(s)) !== null) {
      var oid = String(om[1] || '').toUpperCase();
      if (oid) orderIds[oid] = true;
      if (om.index === DEBUG_ORDER_ID_RE.lastIndex) DEBUG_ORDER_ID_RE.lastIndex++;
    }
    var additions = [];
    var seen = {};
    function stripIds(text) {
      var out = text;
      Object.keys(orderIds).forEach(function (oid) {
        if (!oid) return;
        var esc = oid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp('(^|[^A-Za-z0-9])' + esc + '(?![A-Za-z0-9])', 'gi'), '$1 ');
      });
      return out;
    }
    var base = Object.keys(orderIds).length ? stripIds(s) : s;
    function addCanonical(prefix, rawToken) {
      var raw = String(rawToken || '').trim();
      if (/^20\d{2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}(?:[T\s]+\d{1,2})?$/.test(raw)) return;
      var compact = raw.replace(/[ \t-]+/g, '').toUpperCase();
      var value = typeof core.validateTrackingNo === 'function' ? core.validateTrackingNo(compact) : compact;
      if (!value) {
        var first = (raw.split(/[ \t]+/)[0] || '').replace(/[ \t-]+/g, '').toUpperCase();
        value = typeof core.validateTrackingNo === 'function' ? core.validateTrackingNo(first) : first;
      }
      if (!value || orderIds[String(rawToken || '').toUpperCase()] || orderIds[value]) return;
      var key = prefix + '|' + value;
      if (seen[key]) return;
      seen[key] = true;
      additions.push(prefix + '：' + value);
    }
    var carrierRe = new RegExp(CARRIER_TEXT_RE.source + '(?:[ \\t\\u3000\\u00a0]*\\n?[ \\t\\u3000\\u00a0]*(?:(?:快递单号|物流单号|运单号|运单编号|单号)[ \\t\\u3000\\u00a0]*)?\\n?[ \\t\\u3000\\u00a0]*[:：=]?[ \\t\\u3000\\u00a0]*\\n?[ \\t\\u3000\\u00a0]*)([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'gi');
    var m;
    while ((m = carrierRe.exec(base)) !== null) {
      if (m.index > 0 && /[A-Za-z0-9]/.test(base.charAt(m.index - 1))) {
        if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
        continue;
      }
      addCanonical(m[1], m[2]);
      if (m.index === carrierRe.lastIndex) carrierRe.lastIndex++;
    }
    var labelRe = new RegExp('(?:' + DEBUG_WAYBILL_LABEL_SOURCE + ')[ \\t\\u3000\\u00a0]*(?:(?:为|是)[ \\t\\u3000\\u00a0]*)?\\n?[ \\t\\u3000\\u00a0]*[:：=]?[ \\t\\u3000\\u00a0]*(?:\\n[ \\t\\u3000\\u00a0]*)?([A-Za-z0-9](?:[A-Za-z0-9 \\t-]{4,32}[A-Za-z0-9])?)(?![A-Za-z0-9])', 'gi');
    while ((m = labelRe.exec(base)) !== null) {
      addCanonical('运单号', m[1]);
      if (m.index === labelRe.lastIndex) labelRe.lastIndex++;
    }
    return additions.length ? (base + '\n' + additions.join('\n')) : base;
  }

  function countDebugTraceEvents(rawText) {
    var lines = String(rawText || '').split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    var count = 0;
    var used = {};
    for (var i = 0; i < lines.length; i++) {
      if (DEBUG_TRACE_TS_RE.test(lines[i]) && DEBUG_TRACE_STATUS_RE.test(lines[i])) {
        count++;
        used[i] = true;
      }
    }
    for (var j = 0; j < lines.length; j++) {
      if (used[j] || !DEBUG_TRACE_TS_RE.test(lines[j]) || DEBUG_TRACE_STATUS_RE.test(lines[j])) continue;
      var rest = lines[j].replace(DEBUG_TRACE_TS_RE, '').replace(/[\s【】\[\]()（）|·,，。:：\-—~～]/g, '');
      if (rest.length > 8) continue;
      var neighbor = '';
      if (j > 0 && !used[j - 1] && DEBUG_TRACE_STATUS_RE.test(lines[j - 1]) && !DEBUG_TRACE_TS_RE.test(lines[j - 1])) neighbor = lines[j - 1];
      else if (j + 1 < lines.length && !used[j + 1] && DEBUG_TRACE_STATUS_RE.test(lines[j + 1]) && !DEBUG_TRACE_TS_RE.test(lines[j + 1])) neighbor = lines[j + 1];
      if (neighbor) { count++; used[j] = true; }
    }
    return count;
  }

  function isClearTraceOnlyText(rawText) {
    var s = typeof rawText === 'string' ? rawText : '';
    if (!s.trim()) return false;
    if (DEBUG_TRACE_ORDER_NOISE_RE.test(s)) return false;
    var events = countDebugTraceEvents(s);
    if (!events) return false;
    var hasHeader = DEBUG_TRACE_HEADER_RE.test(s);
    var hasMasked = /(?:运单|物流单|快递单|包裹单)[^\n]{0,18}(?:[*＊•·]{2,}|[A-Za-z0-9]{2,}[*＊•·]{2,})/.test(s);
    return hasHeader || hasMasked || events >= 2;
  }

  function getModuleWaybillLabels(platform) {
    try {
      var sc = root && root.QiquSyncCore ? root.QiquSyncCore : null;
      if (platform && sc && typeof sc.getModuleExtractLabels === 'function') {
        var list = sc.getModuleExtractLabels(platform, 'waybillLabels');
        return Array.isArray(list) ? list : [];
      }
    } catch (e) { /* ignore */ }
    return [];
  }

  function buildTraceOnlyPackage(core, rawText, platform) {
    if (!core || typeof core.extractLogisticsNodes !== 'function') return null;
    if (!isClearTraceOnlyText(rawText)) return null;
    var events = [];
    try { events = core.extractLogisticsNodes(rawText) || []; } catch (e) { events = []; }
    var timed = [];
    for (var i = 0; i < events.length; i++) {
      if (events[i] && events[i].time && events[i].text) timed.push(events[i]);
    }
    if (!timed.length) return null;
    function sortableTraceTime(time) {
      var m = String(time || '').match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2}))?)?/);
      if (!m) return String(time || '');
      function pad(v) { var s = String(v == null ? '0' : v); return s.length < 2 ? '0' + s : s; }
      return m[1] + pad(m[2]) + pad(m[3]) + pad(m[4] || '0') + pad(m[5] || '0') + pad(m[6] || '0');
    }
    var latest = timed[0];
    var latestKey = sortableTraceTime(latest.time);
    for (var j = 1; j < timed.length; j++) {
      var key = sortableTraceTime(timed[j].time);
      if (key > latestKey) { latest = timed[j]; latestKey = key; }
    }
    if (!DEBUG_TRACE_STATUS_RE.test(latest.text)) return null;
    var carrier = '';
    if (typeof core.resolveCarrierForText === 'function') {
      carrier = core.resolveCarrierForText(rawText, '');
    }
    if (!carrier) {
      var cm = CARRIER_TEXT_RE.exec(String(rawText || ''));
      if (cm && typeof core.normalizeCarrier === 'function') carrier = core.normalizeCarrier(cm[1]);
    }
    var point = '';
    if (typeof core.extractPickupPoint === 'function') {
      var pt = core.extractPickupPoint(rawText);
      if (pt && pt.value) point = core.sanitizePickupPoint ? core.sanitizePickupPoint(pt.value) : pt.value;
    }
    var nodeText = sanitizeDisplayNode(latest.text, '', '', getModuleWaybillLabels(platform));
    if (!nodeText) return null;
    var dedupeKey = hashText(['trace_only', carrier, latest.time, latest.text, nodeText, point].join('|'));
    return {
      state: 'trace_only',
      stateLabel: PACKAGE_STATE_LABELS.trace_only,
      carrier: carrier || '未识别快递公司',
      latestNode: nodeText,
      latestNodeTime: latest.time,
      pickupPoint: point || '未识别取件位置',
      pickupCode: '',
      hasPickupCode: false,
      hasLogistics: true,
      traceOnly: true,
      eventsCount: events.length,
      dedupeKey: dedupeKey
    };
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function normalizeCardText(value) {
    if (typeof value !== 'string') return '';
    return value
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  function replaceLiteralCaseInsensitive(text, token, replacement) {
    if (!token) return text;
    var escaped = String(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      return text.replace(new RegExp(escaped, 'gi'), replacement);
    } catch (e) {
      return text.split(token).join(replacement);
    }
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

  function cleanStatusText(text) {
    return String(text || '')
      .replace(FILTER_LABEL_RE, ' ')
      .replace(FILTER_BAR_RE, ' ')
      .replace(FILTER_NAV_CLUSTER_RE, ' ')
      .replace(AFTER_SALES_NOISE_RE, ' ')
      .replace(ACTION_STATUS_NOISE_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function classifyOrderCard(text, options) {
    var raw = normalizeCardText(text);
    var statusText = cleanStatusText(raw);
    var opts = options || {};
    var hasViewLogistics = VIEW_LOGISTICS_RE.test(raw) || opts.hasDetail === true;
    var virtualOrder = VIRTUAL_ORDER_RE.test(raw);
    var i;
    // 仅“取消订单”而无完成态历史信号时，若已带安全详情入口也不得当作历史完成单选中；
    // 保留“交易成功 … 取消订单（操作按钮）”这类真实已完成订单。
    var completedNoiseSignal = /(?:交易成功|成交成功|已成交|已完成|订单完成|交易完成|购买成功|已签收|签收成功|已收货|已确认收货|确认收货成功|已拼单|已拼成|拼单成功|拼单成功|已评价|您的订单已送达|订单已送达)/.test(statusText);
    if (/\u53d6\u6d88\u8ba2\u5355/.test(raw) && !completedNoiseSignal && hasViewLogistics) {
      return {
        eligible: false,
        status: 'excluded',
        statusLabel: '已排除',
        priority: 9,
        reasonCode: 'STATUS_CANCELLED',
        isPhysical: !virtualOrder,
        hasViewLogistics: hasViewLogistics
      };
    }
    // 退款成功是售后终态，必须排除；注意不能误伤正常操作按钮“申请退款”或“退款关闭”噪声。
    if (/(?:退款成功|退款完成|退款已成功|已退款成功|已退款)/.test(raw)) {
      return {
        eligible: false,
        status: 'excluded',
        statusLabel: '已排除',
        priority: 9,
        reasonCode: 'STATUS_REFUNDED',
        isPhysical: !virtualOrder,
        hasViewLogistics: hasViewLogistics
      };
    }
    for (i = 0; i < EXCLUDED_STATUS_RULES.length; i++) {
      if (EXCLUDED_STATUS_RULES[i].re.test(statusText)) {
        return {
          eligible: false,
          status: 'excluded',
          statusLabel: '已排除',
          priority: 9,
          reasonCode: EXCLUDED_STATUS_RULES[i].code,
          isPhysical: !virtualOrder,
          hasViewLogistics: hasViewLogistics
        };
      }
    }
    if (virtualOrder) {
      return {
        eligible: false,
        status: 'excluded',
        statusLabel: '非实物订单',
        priority: 9,
        reasonCode: 'VIRTUAL_ORDER',
        isPhysical: false,
        hasViewLogistics: hasViewLogistics
      };
    }
    for (i = 0; i < COMPLETED_STATUS_RULES.length; i++) {
      var rule = COMPLETED_STATUS_RULES[i];
      if (rule.requireLogistics && !hasViewLogistics) continue;
      if (rule.re.test(statusText)) {
        return {
          eligible: true,
          status: 'completed',
          statusLabel: rule.label,
          priority: 0,
          reasonCode: 'COMPLETED_HISTORY',
          isPhysical: true,
          hasViewLogistics: hasViewLogistics
        };
      }
    }
    if (hasViewLogistics) {
      return {
        eligible: true,
        status: 'no_status',
        statusLabel: '状态未明确',
        priority: 1,
        reasonCode: 'NO_STATUS_WITH_LOGISTICS',
        isPhysical: true,
        hasViewLogistics: true
      };
    }
    return {
      eligible: false,
      status: 'ineligible',
      statusLabel: '不纳入',
      priority: 9,
      reasonCode: 'NO_HISTORY_STATUS',
      isPhysical: true,
      hasViewLogistics: false
    };
  }

  function groupScanEntries(cards) {
    var list = Array.isArray(cards) ? cards : [];
    var groups = [];
    var byKey = {};
    for (var i = 0; i < list.length; i++) {
      var card = list[i];
      if (!card || typeof card !== 'object') continue;
      var text = normalizeCardText(typeof card.text === 'string' ? card.text : '');
      var detailRaw = card.detail && typeof card.detail === 'object' ? card.detail : {};
      var kind = detailRaw.kind === 'href' || detailRaw.kind === 'spa' ? detailRaw.kind : 'none';
      var rawEntryMode = typeof card.entryMode === 'string' ? card.entryMode : '';
      var safeEntryMode = rawEntryMode === 'jdSummary' || rawEntryMode === 'jdOrderDetail' || rawEntryMode === 'pddMore'
        ? rawEntryMode : '';
      var entry = {
        token: typeof card.token === 'string' ? card.token : '',
        fingerprint: typeof card.fingerprint === 'string' ? card.fingerprint : '',
        entryMode: safeEntryMode,
        detail: {
          kind: kind,
          url: kind === 'href' && typeof detailRaw.url === 'string' ? detailRaw.url : '',
          label: kind === 'spa' && typeof detailRaw.label === 'string' ? detailRaw.label : ''
        }
      };
      var groupKey = typeof card.cardFingerprint === 'string' && card.cardFingerprint
        ? card.cardFingerprint
        : (typeof card.groupKey === 'string' && card.groupKey
          ? card.groupKey
          : (typeof card.historyCardKey === 'string' && card.historyCardKey
            ? card.historyCardKey
            : (typeof card.token === 'string' && card.token
              ? ('tok:' + card.token)
              : ('txt:' + hashText(text)))));
      var group = byKey[groupKey];
      if (!group) {
        group = {
          groupKey: groupKey,
          text: text,
          entries: [],
          hasDetail: !!card.hasDetail,
          source: typeof card.source === 'string' ? card.source : ''
        };
        byKey[groupKey] = group;
        groups.push(group);
      } else if (!group.text && text) {
        group.text = text;
      } else if (!group.source && typeof card.source === 'string' && card.source) {
        group.source = card.source;
      }
      if (kind !== 'none' || card.hasDetail === true) group.hasDetail = true;
      if (entry.token || entry.fingerprint || kind !== 'none') group.entries.push(entry);
    }
    groups.forEach(function (g) {
      var refs = [];
      for (var j = 0; j < g.entries.length; j++) {
        var d = g.entries[j].detail;
        if (d.kind === 'href' && d.url) refs.push('h:' + hashText(d.url));
        else if (d.kind === 'spa') refs.push('s:' + (d.label || '') + ':' + j);
        else refs.push('n');
      }
      refs.sort();
      g.detailRefs = refs;
      g.orderKey = 'ord:' + hashText(normalizeCardText(g.text) + '|' + refs.join(','));
    });
    return groups;
  }

  function makeMissingPackage(state, reasonCode) {
    var st = state === 'recognition_failed' ? 'recognition_failed' : 'no_logistics';
    var normalizedReason = normalizeFailureReasonCode(reasonCode);
    if (!normalizedReason) normalizedReason = st === 'recognition_failed' ? 'DETAIL_PARSE_FAILED' : 'NO_LOGISTICS_IDENTIFIER';
    return {
      state: st,
      stateLabel: PACKAGE_STATE_LABELS[st],
      carrier: '未识别快递公司',
      latestNode: st === 'recognition_failed' ? '物流详情识别失败' : '未读取到物流信息',
      latestNodeTime: '',
      pickupPoint: '未识别取件位置',
      pickupCode: '',
      hasPickupCode: false,
      hasLogistics: false,
      eventsCount: 0,
      failureReason: normalizedReason,
      failureReasonLabel: FAILURE_REASON_LABELS[normalizedReason] || '',
      dedupeKey: st
    };
  }

  // 物流节点只展示脱敏摘要：隐藏历史取件码、完整运单号、手机号与详细地址。
  function sanitizeDisplayNode(raw, trackingNo, pickupCode, extraWaybillLabels) {
    var s = typeof raw === 'string' ? raw : '';
    if (!s) return '';
    s = s.replace(/https?:\/\/\S+/gi, ' ');
    if (trackingNo) s = replaceLiteralCaseInsensitive(s, trackingNo, ' ');
    s = s.replace(/(?:快递运单号|物流运单号|运单编号|快递单号|物流单号|包裹单号|货运单号|运单号)\s*(?:(?:为|是)\s*)?[:：]?\s*[A-Za-z0-9]{6,24}/g, ' ');
    if (Array.isArray(extraWaybillLabels) && extraWaybillLabels.length) {
      for (var wi = 0; wi < extraWaybillLabels.length; wi++) {
        var wbLabel = extraWaybillLabels[wi];
        if (typeof wbLabel !== 'string' || !wbLabel) continue;
        var pos = 0;
        while (pos < s.length) {
          var idx = s.indexOf(wbLabel, pos);
          if (idx === -1) break;
          var after = s.slice(idx + wbLabel.length);
          var wm = /^\s*(?:(?:为|是)\s*)?[:：=]?\s*[A-Za-z0-9-]{6,24}/.exec(after);
          if (wm) {
            s = s.slice(0, idx) + ' ' + s.slice(idx + wbLabel.length + wm[0].length);
            pos = idx + 1;
          } else {
            pos = idx + wbLabel.length;
          }
        }
      }
    }
    if (pickupCode) s = replaceLiteralCaseInsensitive(s, pickupCode, MASKED_CODE);
    s = s.replace(/(?:收货地址|收件地址|地址|收件人|收货人|签收人|联系人|姓名|电话|手机号?)\s*[:：]?\s*[^\s,，;；。|]{0,40}/g, ' ');
    s = s.replace(/(^|[^A-Za-z0-9])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9])/g, '$1 ');
    s = s.replace(/\b\d{10,}\b/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > 160) s = s.slice(0, 160).trim();
    return s;
  }

  function buildPackageFromText(core, platform, rawText, options) {
    if (!core || typeof core.parseShipmentText !== 'function') {
      return makeMissingPackage('recognition_failed');
    }
    var opts = options || {};
    var sourceText = typeof rawText === 'string' ? rawText : '';
    var normalizedText = debugNormalizeLogisticsText(core, sourceText);
    var parsed = core.parseShipmentText(normalizedText, { platformHint: platform });
    if (!parsed || !parsed.ok || !parsed.draft) {
      var errCode = parsed && parsed.error ? parsed.error.code : '';
      if (errCode === 'MULTIPLE_WAYBILLS' || errCode === 'MULTIPLE_PICKUP_CODES') {
        return makeMissingPackage('recognition_failed', 'MULTIPLE_PACKAGES_UNSPLIT');
      }
      if (opts.allowTraceOnly !== false) {
        var traceOnly = buildTraceOnlyPackage(core, sourceText, platform);
        if (traceOnly) return traceOnly;
      }
      var failReason = opts.failureReason || '';
      if (!failReason && EXPLICIT_NO_LOGISTICS_TEXT_RE.test(sourceText)) failReason = 'EXPLICIT_NO_LOGISTICS';
      return makeMissingPackage('no_logistics', failReason || 'NO_LOGISTICS_IDENTIFIER');
    }
    var draft = parsed.draft;
    var trackingNo = typeof draft.trackingNo === 'string' ? draft.trackingNo : '';
    var pickupCode = draft.pickupCode && typeof core.validatePickupCode === 'function'
      ? core.validatePickupCode(draft.pickupCode, true)
      : '';
    var carrier = typeof core.normalizeCarrier === 'function' ? core.normalizeCarrier(draft.carrier || '') : '';
    if (!carrier) {
      var carrierMatch = CARRIER_TEXT_RE.exec(sourceText);
      if (carrierMatch) {
        carrier = typeof core.normalizeCarrier === 'function' ? core.normalizeCarrier(carrierMatch[1]) : carrierMatch[1];
      }
    }
    if (!carrier && trackingNo && typeof core.inferCarrierFromTrackingNo === 'function') {
      carrier = core.inferCarrierFromTrackingNo(trackingNo);
    }
    var point = typeof core.sanitizePickupPoint === 'function' ? core.sanitizePickupPoint(draft.pickupPoint || '') : '';
    var events = typeof core.sanitizeLogisticsEvents === 'function' ? core.sanitizeLogisticsEvents(draft.events || []) : [];
    var latest = events.length ? events[0] : null;
    var state = pickupCode ? 'ok' : 'no_pickup_code';
    var dedupeKey = hashText([
      carrier,
      trackingNo,
      pickupCode,
      point,
      latest ? (latest.time + '|' + latest.text) : ''
    ].join('|'));
    var nodeText = latest && latest.text ? sanitizeDisplayNode(latest.text, trackingNo, pickupCode, getModuleWaybillLabels(platform)) : '';
    return {
      state: state,
      stateLabel: PACKAGE_STATE_LABELS[state],
      carrier: carrier || '未识别快递公司',
      latestNode: nodeText || '未解析到物流节点',
      latestNodeTime: latest && latest.time ? latest.time : '',
      pickupPoint: point || '未识别取件位置',
      pickupCode: pickupCode,
      hasPickupCode: !!pickupCode,
      hasLogistics: true,
      eventsCount: events.length,
      dedupeKey: dedupeKey
    };
  }

  function buildOrderView(options) {
    var opts = options || {};
    var core = opts.core;
    var platform = opts.platform;
    var index = opts.index;
    var codeStore = opts.codeStore || {};
    var hasFallbackText = false;
    var blocks = Array.isArray(opts.packages) ? opts.packages.slice() : [];
    if (!blocks.length && typeof opts.fallbackText === 'string' && opts.fallbackText) {
      blocks.push(opts.fallbackText);
      hasFallbackText = true;
    }
    var parsedPackages = [];
    var seen = {};
    for (var i = 0; i < blocks.length; i++) {
      var block = blocks[i];
      var pkg;
      if (typeof block === 'string') {
        pkg = buildPackageFromText(core, platform, block, {
          allowTraceOnly: !hasFallbackText,
          failureReason: hasFallbackText ? (opts.fallbackFailureReason || 'NO_LOGISTICS_NO_ENTRY') : (opts.failureReason || '')
        });
      } else if (block && typeof block === 'object' && block.state) {
        pkg = block;
      } else {
        pkg = makeMissingPackage('no_logistics');
      }
      if (!pkg.stateLabel) pkg.stateLabel = PACKAGE_STATE_LABELS[pkg.state] || '无物流';
      if (pkg.state === 'ok' || pkg.state === 'no_pickup_code') {
        var key = pkg.dedupeKey || hashText([pkg.carrier, pkg.latestNode, pkg.pickupPoint, pkg.pickupCode].join('|'));
        if (seen[key]) continue;
        seen[key] = true;
      }
      parsedPackages.push(pkg);
    }
    if (!parsedPackages.length) parsedPackages.push(makeMissingPackage('no_logistics'));

    var publicPackages = [];
    for (var j = 0; j < parsedPackages.length; j++) {
      var item = parsedPackages[j];
      var codeId = '';
      if (item.hasPickupCode && item.pickupCode) {
        codeId = 'code-' + hashText(platform + '|' + index + '|' + (j + 1) + '|' + (item.dedupeKey || '') + '|' + item.pickupCode);
        codeStore[codeId] = item.pickupCode;
      }
      publicPackages.push({
        packageIndex: j + 1,
        packageCount: parsedPackages.length,
        state: item.state,
        stateLabel: item.stateLabel,
        carrier: item.carrier || '未识别快递公司',
        latestNode: item.latestNode || '未读取到物流信息',
        latestNodeTime: item.latestNodeTime || '',
        pickupPoint: item.pickupPoint || '未识别取件位置',
        hasPickupCode: !!item.hasPickupCode && !!codeId,
        codeId: codeId,
        codeMasked: MASKED_CODE,
        traceOnly: item.state === 'trace_only',
        failureReason: item.failureReason || '',
        failureReasonLabel: item.failureReasonLabel || '',
        historicalCodeWarning: item.hasPickupCode ? '历史取件码仅作记录，不可用于取件' : ''
      });
    }
    return {
      index: index,
      orderStatus: opts.orderStatus || 'no_status',
      statusLabel: opts.statusLabel || '状态未明确',
      historical: true,
      packageCount: publicPackages.length,
      packages: publicPackages
    };
  }

  function safeCount(value) {
    try {
      var n = Number(value);
      if (!isFinite(n) || n < 0) return 0;
      return Math.floor(n);
    } catch (e) {
      return 0;
    }
  }

  function fixedPhase(value) {
    return FIXED_PHASES.indexOf(value) !== -1 ? value : 'failed';
  }

  function fixedCategories(list) {
    var out = [];
    var src = Array.isArray(list) ? list : [];
    for (var i = 0; i < src.length; i++) {
      var code = src[i];
      if (FIXED_ERROR_CATEGORIES.indexOf(code) !== -1 && out.indexOf(code) === -1) out.push(code);
    }
    out.sort();
    return out;
  }

  // 只输出平台、阶段、固定错误分类和白名单统计数字；不输出任何原因说明、时间、链接或订单内容。
  function buildDiagnosticReport(snapshot) {
    var snap = snapshot || {};
    var list = Array.isArray(snap.platforms) ? snap.platforms : [];
    var order = [];
    for (var p = 0; p < PLATFORM_IDS.length; p++) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === PLATFORM_IDS[p]) {
          var item = list[i];
          var nestedStats = item.stats && typeof item.stats === 'object' ? item.stats : null;
          var stats = {};
          for (var k = 0; k < DIAGNOSTIC_STAT_KEYS.length; k++) {
            var key = DIAGNOSTIC_STAT_KEYS[k];
            var value = item[key] !== undefined ? item[key] : (nestedStats ? nestedStats[key] : 0);
            stats[key] = safeCount(value);
          }
          order.push({
            platform: PLATFORM_IDS[p],
            phase: fixedPhase(item.phaseCode),
            errorCategories: fixedCategories(item.errorCategories),
            stats: stats
          });
          break;
        }
      }
    }
    return { platforms: order };
  }

  return {
    MAX_ORDERS_PER_PLATFORM: MAX_ORDERS_PER_PLATFORM,
    PLATFORM_IDS: PLATFORM_IDS,
    PLATFORM_LABELS: PLATFORM_LABELS,
    MASKED_CODE: MASKED_CODE,
    SESSION_KEYS: SESSION_KEYS,
    ERROR_CATEGORIES: ERROR_CATEGORIES,
    FIXED_ERROR_CATEGORIES: FIXED_ERROR_CATEGORIES,
    ERROR_LABELS: ERROR_LABELS,
    PHASES: PHASES,
    FIXED_PHASES: FIXED_PHASES,
    PACKAGE_STATE_LABELS: PACKAGE_STATE_LABELS,
    DIAGNOSTIC_STAT_KEYS: DIAGNOSTIC_STAT_KEYS,
    normalizeCardText: normalizeCardText,
    hashText: hashText,
    classifyOrderCard: classifyOrderCard,
    groupScanEntries: groupScanEntries,
    makeMissingPackage: makeMissingPackage,
    sanitizeDisplayNode: sanitizeDisplayNode,
    buildPackageFromText: buildPackageFromText,
    buildOrderView: buildOrderView,
    buildDiagnosticReport: buildDiagnosticReport,
    FAILURE_REASON_LABELS: FAILURE_REASON_LABELS,
    normalizeFailureReasonCode: normalizeFailureReasonCode,
    normalizeFailureReasonForState: normalizeFailureReasonForState,
    failureReasonBucket: failureReasonBucket
  };
});
