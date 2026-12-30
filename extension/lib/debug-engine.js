/*
 * 齐取 v2 · 历史订单调试引擎
 * 独立于正式同步引擎运行在 debug.html 内存中；复用 QiquSyncEngine 的注入驱动和只读页面驱动。
 * 只读“全部订单”默认最新顺序，按订单卡最多选 5 笔历史实物订单；不读写正式清单，不写任何订单内容到存储。
 */
(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var syncCore = isNode ? require('./sync-core.js') : root.QiquSyncCore;
  var debugCore = isNode ? require('./debug-core.js') : root.QiquDebugCore;
  var core = isNode ? require('../core/qiqu-core.js') : root.QiquCore;
  var syncEngine = isNode ? require('./sync-engine.js') : root.QiquSyncEngine;
  var api = factory(syncCore, debugCore, core, syncEngine);
  if (isNode) module.exports = api;
  if (root) root.QiquDebugEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (syncCore, debugCore, core, syncEngine) {
  'use strict';

  var DEFAULT_LIMITS = {
    tabLoadTimeoutMs: 15000,
    navigationSettleMs: 220,
    pollMs: 150,
    settleMs: 650,
    renderWaitMs: 5000,
    maxScrolls: 4,
    scrollWaitMs: 380,
    nextPageWaitMs: 4500,
    detailWaitMs: 12000,
    clickWaitMs: 600,
    maxPages: 10,
    maxOrdersPerPlatform: debugCore.MAX_ORDERS_PER_PLATFORM,
    platformTimeBudgetMs: 150000,
    maxFollowHops: 1
  };

  var STATUS_TEXT = {
    idle: '尚未开始',
    waiting: '准备中',
    running: '读取中',
    done: '已完成',
    partial: '部分完成',
    failed: '未完成',
    needs_login: '需要登录',
    needs_verify: '需要验证',
    permission_denied: '无访问权限',
    stopped: '已停止'
  };

  var FATAL_CATEGORIES = [
    'LOGIN_REQUIRED', 'VERIFICATION_REQUIRED', 'PERMISSION_DENIED',
    'RECOGNITION_FAILED', 'PAGE_LIMIT', 'PAGE_ERROR', 'STOPPED'
  ];

  var DIAGNOSTIC_COUNTER_FIELDS = [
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

  var ERROR_STAGE_KEYS = {
    open: 'errorStageOpen',
    list: 'errorStageList',
    pagination: 'errorStagePagination',
    detail: 'errorStageDetail',
    'return': 'errorStageReturnList',
    other: 'errorStageOther'
  };

  // 新标签页只读捕获的固定提示；不包含任何 URL、页面文本或标签页标题。
  var CHILD_TAB_REASONS = {
    UNAVAILABLE: '当前浏览器不支持新标签页监听，未能确认本次点击是否打开同平台可信物流详情',
    UNCONFIRMED: '未能确认本次点击打开同平台可信物流详情，未自动读取或关闭其他标签页',
    AMBIGUOUS: '本次点击打开了多个新标签页，无法唯一确认可信物流详情，未自动读取或关闭',
    LOGIN: '新标签页跳转到登录或验证页面，未自动读取或关闭',
    EXTERNAL: '新标签页跳转到外链或非平台页面，未自动读取或关闭',
    UNTRUSTED: '新标签页不在同平台可信只读详情范围，未自动读取或关闭',
    NOT_READY: '新标签页未在限定时间内进入同平台可信详情，未自动读取或关闭'
  };

  // 这些原因码说明安全 SPA 控件没有被点击，不需要等待新标签页事件。
  var NO_SPA_CLICK_REASON_CODES = {
    CARD_TOKEN_MISSING: true,
    NO_SPA_CONTROL: true,
    SPA_ALREADY_PROCESSED: true,
    SPA_CONTROL_UNAVAILABLE: true,
    SPA_CONTROL_INDEX_CHANGED: true,
    CARD_IDENTITY_CHANGED: true,
    JD_ORDER_DETAIL_CONTROL_UNAVAILABLE: true,
    PDD_MORE_CONTROL_UNAVAILABLE: true,
    PDD_MORE_CLICK_FAILED: true,
    PDD_MORE_DETAIL_NOT_FOUND: true,
    PDD_MORE_DETAIL_UNSAFE: true,
    PDD_MORE_DETAIL_AMBIGUOUS: true,
    SPA_CLICK_FAILED: true
  };

  function makeError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }
  function isStopError(err) {
    return !!err && err.code === 'STOPPED';
  }
  function isPermissionError(err) {
    var msg = String((err && (err.message || err)) || '');
    return /Cannot access contents|Cannot access|Missing host permission|No permission|not allowed|extensions gallery cannot be scripted/i.test(msg);
  }
  function sleepMs(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function isoNow(nowFn) {
    try {
      var d = nowFn ? nowFn() : new Date();
      return (d instanceof Date ? d : new Date(d)).toISOString();
    } catch (e) {
      return new Date().toISOString();
    }
  }
  function msNow(nowFn) {
    try {
      var d = nowFn ? nowFn() : new Date();
      return (d instanceof Date ? d : new Date(d)).getTime();
    } catch (e) {
      return Date.now();
    }
  }
  function dedupePush(list, message) {
    if (!message) return;
    if (list.indexOf(message) === -1) list.push(message);
  }

  function createDebugEngine(deps) {
    deps = deps || {};
    var chromeApi = deps.chromeApi;
    if (!chromeApi || !chromeApi.tabs) throw makeError('INVALID_DEPS', '调试引擎缺少浏览器标签页接口');
    var driver = deps.driver;
    var useCore = deps.core || core;
    var onUpdate = typeof deps.onUpdate === 'function' ? deps.onUpdate : function () {};
    var nowFn = typeof deps.now === 'function' ? deps.now : function () { return new Date(); };
    var limits = Object.assign({}, DEFAULT_LIMITS, deps.limits || {});
    var ownerTabId = deps.ownerTabId;
    var platformIds = syncCore.PLATFORM_IDS.slice();
    var maxOrdersPerPlatform = Math.min(debugCore.MAX_ORDERS_PER_PLATFORM,
      Math.max(1, Number(limits.maxOrdersPerPlatform) >= 1 ? Math.floor(Number(limits.maxOrdersPerPlatform)) : debugCore.MAX_ORDERS_PER_PLATFORM));

    var session = {
      running: false,
      stopRequested: false,
      runToken: 0,
      startedAt: null,
      finishedAt: null,
      mode: ''
    };
    var platforms = {};
    var activeTabs = {};
    var handedTabs = {};
    var codesByPlatform = {};
    var activeChildWatchers = [];

    function isDebugSession() {
      return typeof session.mode === 'string' && /^debug(?::|$)/.test(session.mode);
    }
    function getChildTabWaitMs() {
      if (typeof limits.childTabWaitMs === 'number' && isFinite(limits.childTabWaitMs) && limits.childTabWaitMs >= 0) {
        return limits.childTabWaitMs;
      }
      var detailWait = Number(limits.detailWaitMs);
      if (isFinite(detailWait) && detailWait >= 0) return Math.min(detailWait, 2500);
      return 2500;
    }
    function removeChildWatcher(holder) {
      if (!holder || holder.removed) return;
      holder.removed = true;
      if (holder.listener && holder.onCreated && typeof holder.onCreated.removeListener === 'function') {
        try { holder.onCreated.removeListener(holder.listener); } catch (e) { /* 监听移除失败不影响主流程 */ }
      }
      var idx = activeChildWatchers.indexOf(holder);
      if (idx !== -1) activeChildWatchers.splice(idx, 1);
    }
    function removeAllChildWatchers() {
      activeChildWatchers.slice().forEach(function (holder) { removeChildWatcher(holder); });
    }
    function createChildTabWatcher(pid, listTabId) {
      if (!isDebugSession()) return null;
      if (listTabId === undefined || listTabId === null) return null;
      if (!activeTabs[pid] || activeTabs[pid] !== listTabId) return null;
      var holder = {
        removed: false,
        unavailable: false,
        onCreated: null,
        listener: null,
        matches: [],
        seen: {},
        invalidMatch: false,
        ignoredOtherOpener: false,
        deadline: Date.now() + getChildTabWaitMs()
      };
      var onCreated = chromeApi.tabs && chromeApi.tabs.onCreated;
      if (!onCreated || typeof onCreated.addListener !== 'function' || typeof onCreated.removeListener !== 'function') {
        holder.unavailable = true;
        return holder;
      }
      var listener = function (tab) {
        if (holder.removed) return;
        if (!tab || typeof tab !== 'object') return;
        if (tab.openerTabId !== listTabId) {
          // 无 opener 或其他来源的标签页一律不接管、不读取、不关闭。
          holder.ignoredOtherOpener = true;
          return;
        }
        if (tab.id === undefined || tab.id === null || tab.id === listTabId) {
          holder.invalidMatch = true;
          return;
        }
        if (!holder.seen[tab.id]) {
          holder.seen[tab.id] = true;
          holder.matches.push(tab.id);
        }
      };
      try {
        onCreated.addListener(listener);
      } catch (e) {
        holder.unavailable = true;
        return holder;
      }
      holder.onCreated = onCreated;
      holder.listener = listener;
      activeChildWatchers.push(holder);
      return holder;
    }
    async function waitChildUrlReady(pid, holder, runToken) {
      var childId = holder.matches[0];
      var deadline = Date.now() + getChildTabWaitMs();
      while (true) {
        assertActive(runToken);
        if (holder.invalidMatch || holder.matches.length > 1) return { kind: 'ambiguous' };
        var tab = null;
        try { tab = await chromeApi.tabs.get(childId); } catch (e) { tab = null; }
        if (!tab) return { kind: 'not_ready' };
        if (holder.invalidMatch || holder.matches.length > 1) return { kind: 'ambiguous' };
        var url = typeof tab.url === 'string' && tab.url ? tab.url :
          (typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '');
        if (url) {
          var transient = /^(?:about|chrome|edge|chrome-extension):/i.test(url);
          var loading = tab.status === 'loading' || tab.discarded === true;
          if (!loading && !transient) {
            var kind = syncCore.urlKind(pid, url);
            if (kind === 'login' || kind === 'captcha') return { kind: 'login' };
            if (kind === 'detail' && syncCore.isDetailUrl(pid, url)) {
              return { kind: 'trusted', id: childId, url: url };
            }
            return { kind: syncCore.isPlatformHost(pid, url) ? 'untrusted' : 'external' };
          }
        }
        if (Date.now() >= deadline) return { kind: 'not_ready' };
        await sleepMs(Math.min(20, Math.max(1, limits.pollMs || 10), Math.max(1, deadline - Date.now())));
      }
    }
    async function resolveChildTab(pid, holder, runToken) {
      if (!holder) return { kind: 'none' };
      if (holder.unavailable) return { kind: 'unavailable' };
      while (!holder.matches.length && !holder.invalidMatch && Date.now() < holder.deadline) {
        assertActive(runToken);
        await sleepMs(Math.min(20, Math.max(1, limits.pollMs || 10), Math.max(1, holder.deadline - Date.now())));
      }
      assertActive(runToken);
      if (holder.invalidMatch || holder.matches.length > 1) return { kind: 'ambiguous' };
      if (!holder.matches.length) return { kind: holder.ignoredOtherOpener ? 'unconfirmed' : 'none' };
      var ready = await waitChildUrlReady(pid, holder, runToken);
      if (ready.kind !== 'trusted') return ready;
      var settleMs = Math.min(60, Math.max(0, getChildTabWaitMs()));
      var settleDeadline = Date.now() + settleMs;
      while (Date.now() < settleDeadline) {
        assertActive(runToken);
        if (holder.invalidMatch || holder.matches.length > 1) return { kind: 'ambiguous' };
        await sleepMs(Math.min(15, Math.max(1, settleDeadline - Date.now())));
      }
      if (holder.invalidMatch || holder.matches.length > 1) return { kind: 'ambiguous' };
      // 读取前再次确认 URL 仍是同平台精确可信详情，避免已跳转到登录/外链时自动访问。
      var tabNow = null;
      try { tabNow = await chromeApi.tabs.get(ready.id); } catch (e2) { tabNow = null; }
      if (!tabNow) return { kind: 'not_ready' };
      var urlNow = typeof tabNow.url === 'string' && tabNow.url ? tabNow.url :
        (typeof tabNow.pendingUrl === 'string' ? tabNow.pendingUrl : '');
      if (!urlNow) return { kind: 'not_ready' };
      var kindNow = syncCore.urlKind(pid, urlNow);
      if (kindNow === 'login' || kindNow === 'captcha') return { kind: 'login' };
      if (kindNow !== 'detail' || !syncCore.isDetailUrl(pid, urlNow)) {
        return { kind: syncCore.isPlatformHost(pid, urlNow) ? 'untrusted' : 'external' };
      }
      return { kind: 'trusted', id: ready.id, url: urlNow };
    }
    function reportChildOutcome(ps, outcome) {
      if (!outcome) return;
      var msg = '';
      if (outcome.kind === 'ambiguous') msg = CHILD_TAB_REASONS.AMBIGUOUS;
      else if (outcome.kind === 'login') msg = CHILD_TAB_REASONS.LOGIN;
      else if (outcome.kind === 'external') msg = CHILD_TAB_REASONS.EXTERNAL;
      else if (outcome.kind === 'untrusted') msg = CHILD_TAB_REASONS.UNTRUSTED;
      else if (outcome.kind === 'not_ready') msg = CHILD_TAB_REASONS.NOT_READY;
      else if (outcome.kind === 'none' || outcome.kind === 'unconfirmed') msg = CHILD_TAB_REASONS.UNCONFIRMED;
      else if (outcome.kind === 'unavailable') msg = CHILD_TAB_REASONS.UNAVAILABLE;
      if (msg) addReason(ps, msg);
    }
    async function cleanupConfirmedChildTab(pid, childId) {
      if (childId === undefined || childId === null) return false;
      var tab = null;
      try { tab = await chromeApi.tabs.get(childId); } catch (e) { return false; }
      if (!tab) return false;
      var url = typeof tab.url === 'string' && tab.url ? tab.url :
        (typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '');
      if (!url) return false;
      if (syncCore.urlKind(pid, url) !== 'detail' || !syncCore.isDetailUrl(pid, url)) return false;
      await removeTabSafe(childId);
      return true;
    }
    async function handleTrustedChildTab(pid, order, child, runToken) {
      var ps = platforms[pid];
      var pageKind = typeof syncCore.classifyDetailPage === 'function' ? syncCore.classifyDetailPage(pid, child.url) : '';
      if (pageKind === 'logistics') ps.detailTrustedLogisticsPage++;
      else if (pageKind === 'order') ps.detailTrustedOrderPage++;
      var childRes = null;
      var thrown = null;
      try {
        childRes = await readDetailCurrentTab(pid, child.id, runToken, 0);
      } catch (err) {
        thrown = err;
      } finally {
        // 读取结果若是登录/验证/异常页等特殊状态，不自动关闭该子页。
        if (!(childRes && childRes.special)) await cleanupConfirmedChildTab(pid, child.id);
      }
      if (thrown) throw thrown;
      return childRes || { state: 'recognition_failed', packages: [], declaredPackages: 0 };
    }
    async function tryUseChildTab(pid, order, watcher, runToken, extra) {
      // driver 点击后可能已等待较久才返回；若监听尚未捕获子页，可在驱动返回后补一小段有界等待，
      // 仍严格只接受本次列表页 opener 新建且唯一的新标签页。
      if (watcher && !watcher.removed && !watcher.unavailable && !watcher.matches.length &&
        !watcher.invalidMatch) {
        var freshDeadline = Date.now() + getChildTabWaitMs();
        if (freshDeadline > watcher.deadline) watcher.deadline = freshDeadline;
      }
      var child = await resolveChildTab(pid, watcher, runToken);
      var childTabSeen = !!(watcher && watcher.matches && watcher.matches.length) ||
        !!(child && child.kind !== 'none' && child.kind !== 'unavailable');
      if (extra && extra.jdSummary && childTabSeen && !extra._counted) {
        platforms[pid].jdSummaryNewTabSeen++;
        extra._counted = true;
      }
      removeChildWatcher(watcher);
      if (child && child.kind === 'trusted') {
        var childRes = await handleTrustedChildTab(pid, order, child, runToken);
        if (childRes && childRes.special) {
          var ps = platforms[pid];
          return {
            used: true,
            handedOver: ps.status === 'needs_login' || ps.status === 'needs_verify',
            stopped: true,
            special: true,
            childTabSeen: childTabSeen
          };
        }
        if (childRes && childRes.state === 'time_budget') {
          return { used: true, stopped: false, restored: false, reason: 'time_budget', childTabSeen: childTabSeen };
        }
        appendDetailResponse(pid, order, childRes);
        return { used: true, continueEntry: true, childTabSeen: childTabSeen };
      }
      reportChildOutcome(platforms[pid], child);
      if (child && (child.kind === 'untrusted' || child.kind === 'external' ||
        child.kind === 'not_ready' || child.kind === 'ambiguous' || child.kind === 'login' ||
        child.kind === 'unconfirmed')) {
        platforms[pid].reasonNewPageMismatch++;
      }
      return { used: false, outcome: child, childTabSeen: childTabSeen };
    }

    function initPlatform(pid) {
      return {
        id: pid,
        label: debugCore.PLATFORM_LABELS[pid] || pid,
        status: 'idle',
        phase: '尚未开始',
        phaseCode: 'idle',
        pagesScanned: 0,
        cardsSeen: 0,
        excludedCards: 0,
        eligibleCards: 0,
        selectedOrders: 0,
        detailsOpened: 0,
        packagesRead: 0,
        withPickupCode: 0,
        noPickupCode: 0,
        noLogistics: 0,
        recognitionFailures: 0,
        duplicatesSkipped: 0,
        excludedCancelled: 0,
        excludedClosed: 0,
        excludedUnpaid: 0,
        excludedUnshipped: 0,
        excludedPendingReceipt: 0,
        excludedVirtual: 0,
        excludedNoHistorySignal: 0,
        excludedOther: 0,
        entryHref: 0,
        entrySpa: 0,
        entryNone: 0,
        cardSourceControl: 0,
        cardSourceExplicit: 0,
        cardSourceGeneric: 0,
        cardSourceUnknown: 0,
        paginationNextPresent: 0,
        paginationNextEnabled: 0,
        paginationNextDisabled: 0,
        paginationNextUnsafe: 0,
        paginationLoadMorePresent: 0,
        paginationLastPage: 0,
        errorStageOpen: 0,
        errorStageList: 0,
        errorStagePagination: 0,
        errorStageDetail: 0,
        errorStageReturnList: 0,
        errorStageOther: 0,
        errorStageTotal: 0,
        noLogisticsDetailUnrecognized: 0,
        noLogisticsNoEntry: 0,
        detailClickAttempts: 0,
        validLogisticsPackages: 0,
        placeholderPackages: 0,
        traceOnlyPackages: 0,
        listViewLogisticsControls: 0,
        listCompletedSignal: 0,
        listPriceSignal: 0,
        listMatchedControls: 0,
        listCandidateRejected: 0,
        listShortCards: 0,
        listDuplicateTextCards: 0,
        listVisibleIframes: 0,
        listShellSignal: 0,
        detailTrustedOrderPage: 0,
        detailTrustedLogisticsPage: 0,
        detailNotOpened: 0,
        detailDynamicTimeout: 0,
        detailOverlay: 0,
        detailFollowLinks: 0,
        detailWaybillLabelHits: 0,
        detailPickupLabelHits: 0,
        detailWaybillRecognized: 0,
        detailPickupRecognized: 0,
        detailTraceEvents: 0,
        detailTraceOnly: 0,
        detailEmptyShell: 0,
        detailVisibleIframes: 0,
        detailAmbiguous: 0,
        detailParseFailed: 0,
        reasonControlMiss: 0,
        reasonClickNoNav: 0,
        reasonMenuNotFound: 0,
        reasonMenuRejected: 0,
        reasonNewPageMismatch: 0,
        jdSummaryEntriesSelected: 0,
        jdOrderDetailEntriesSelected: 0,
        jdSummaryTextFound: 0,
        jdSummaryIconFound: 0,
        jdSummaryNewTabSeen: 0,
        jdSummaryRejectNoIcon: 0,
        jdSummaryRejectMultiImage: 0,
        jdSummaryRejectNotClickable: 0,
        jdSummaryRejectUnsafe: 0,
        jdSummaryRejectNoOrderDetail: 0,
        jdSummaryRejectAmbiguous: 0,
        jdSummaryHrefFound: 0,
        jdSummaryExplicitClick: 0,
        jdSummaryCardHasAnchor: 0,
        jdSummaryCardDetailsAnchor: 0,
        jdSummaryOrderDetailAnchor: 0,
        jdSummaryClickDomChanged: 0,
        detailFailureExplicitNoLogistics: 0,
        detailFailureEmptyShell: 0,
        detailFailureNoIdentifier: 0,
        detailFailureAmbiguous: 0,
        detailFailureTimeout: 0,
        detailFailureUnsafe: 0,
        detailFailureDriverError: 0,
        detailFailureNoEntry: 0,
        detailFailureOther: 0,
        failureReasons: [],
        orders: [],
        reasons: [],
        notices: [],
        errorCategories: [],
        startedAt: null,
        finishedAt: null,
        startedAtMs: 0
      };
    }
    platformIds.forEach(function (pid) {
      platforms[pid] = initPlatform(pid);
      codesByPlatform[pid] = {};
    });

    function setPhase(ps, code, text) {
      ps.phaseCode = code;
      ps.phase = text;
    }
    function addReason(ps, msg) { dedupePush(ps.reasons, msg); }
    function addNotice(ps, msg) { dedupePush(ps.notices, msg); }
    function addCategory(ps, code) {
      if (debugCore.FIXED_ERROR_CATEGORIES.indexOf(code) !== -1 && ps.errorCategories.indexOf(code) === -1) {
        ps.errorCategories.push(code);
      }
    }
    function recordErrorStage(ps, stage) {
      var key = ERROR_STAGE_KEYS[stage] || 'errorStageOther';
      ps[key] = (ps[key] || 0) + 1;
      ps.errorStageTotal = (ps.errorStageTotal || 0) + 1;
    }
    function addPageError(ps, stage) {
      addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_ERROR);
      recordErrorStage(ps, stage);
    }
    function recordExclusion(ps, reasonCode) {
      ps.excludedCards++;
      if (reasonCode === 'STATUS_CANCELLED') ps.excludedCancelled++;
      else if (reasonCode === 'STATUS_CLOSED') ps.excludedClosed++;
      else if (reasonCode === 'STATUS_UNPAID') ps.excludedUnpaid++;
      else if (reasonCode === 'STATUS_UNSHIPPED') ps.excludedUnshipped++;
      else if (reasonCode === 'STATUS_PENDING_RECEIPT') ps.excludedPendingReceipt++;
      else if (reasonCode === 'VIRTUAL_ORDER') ps.excludedVirtual++;
      else if (reasonCode === 'NO_HISTORY_STATUS' || reasonCode === 'NO_HISTORY_SIGNAL') ps.excludedNoHistorySignal++;
      else ps.excludedOther++;
    }
    function trackGroupDiagnostics(ps, platform, group, eligible) {
      var source = group && typeof group.source === 'string' ? group.source : '';
      if (source === 'control') ps.cardSourceControl++;
      else if (source === 'explicit') ps.cardSourceExplicit++;
      else if (source === 'generic') ps.cardSourceGeneric++;
      else ps.cardSourceUnknown++;
      var href = 0;
      var spa = 0;
      var entries = group && Array.isArray(group.entries) ? group.entries : [];
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var detail = entry && entry.detail;
        if (detail && detail.kind === 'href') href++;
        else if (detail && detail.kind === 'spa') spa++;
        if (eligible && platform === 'jd' && detail && detail.kind !== 'none') {
          var isSummary = entry.entryMode === 'jdSummary' || (detail.kind === 'spa' && detail.label === '物流摘要');
          if (isSummary) ps.jdSummaryEntriesSelected++;
          else ps.jdOrderDetailEntriesSelected++;
        }
      }
      ps.entryHref += href;
      ps.entrySpa += spa;
      if (!href && !spa) ps.entryNone++;
    }
    function trackPaginationDiagnostics(ps, scan) {
      var pg = scan && scan.pagination;
      if (pg && typeof pg === 'object') {
        if (pg.nextPresent) ps.paginationNextPresent++;
        if (pg.nextEnabled) ps.paginationNextEnabled++;
        if (pg.nextDisabled) ps.paginationNextDisabled++;
        if (pg.nextUnsafe) ps.paginationNextUnsafe++;
        if (pg.loadMorePresent) ps.paginationLoadMorePresent++;
        if (pg.lastPage) ps.paginationLastPage++;
      } else if (scan) {
        if (scan.hasMore) {
          ps.paginationNextPresent++;
          ps.paginationNextEnabled++;
        } else {
          ps.paginationLastPage++;
        }
      }
    }
    function signalNumber(signals, key) {
      if (!signals || typeof signals !== 'object') return 0;
      var value = Number(signals[key]);
      return isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }
    function hasSignal(signals, key) {
      return !!(signals && typeof signals === 'object' && Object.prototype.hasOwnProperty.call(signals, key));
    }
    function trackScanSignals(ps, scan) {
      var signals = scan && scan.signals && typeof scan.signals === 'object' ? scan.signals : null;
      if (!signals) return;
      ps.listViewLogisticsControls += signalNumber(signals, 'viewLogisticsControls');
      ps.listCompletedSignal += signalNumber(signals, 'completedSignal');
      ps.listPriceSignal += signalNumber(signals, 'priceSignal');
      ps.listMatchedControls += signalNumber(signals, 'matchedControls');
      ps.listCandidateRejected += signalNumber(signals, 'candidateRejected');
      ps.listShortCards += signalNumber(signals, 'shortCards');
      ps.listDuplicateTextCards += signalNumber(signals, 'duplicateTextCards');
      ps.listVisibleIframes += signalNumber(signals, 'visibleIframes');
      ps.listShellSignal += signalNumber(signals, 'shellSignal');
      ps.jdSummaryTextFound += signalNumber(signals, 'jdSummaryTextFound');
      ps.jdSummaryIconFound += signalNumber(signals, 'jdSummaryIconFound');
      ps.jdSummaryRejectNoIcon += signalNumber(signals, 'jdSummaryRejectNoIcon');
      ps.jdSummaryRejectMultiImage += signalNumber(signals, 'jdSummaryRejectMultiImage');
      ps.jdSummaryRejectNotClickable += signalNumber(signals, 'jdSummaryRejectNotClickable');
      ps.jdSummaryRejectUnsafe += signalNumber(signals, 'jdSummaryRejectUnsafe');
      ps.jdSummaryRejectNoOrderDetail += signalNumber(signals, 'jdSummaryRejectNoOrderDetail');
      ps.jdSummaryRejectAmbiguous += signalNumber(signals, 'jdSummaryRejectAmbiguous');
      ps.jdSummaryHrefFound += signalNumber(signals, 'jdSummaryHrefFound');
      ps.jdSummaryExplicitClick += signalNumber(signals, 'jdSummaryExplicitClick');
      ps.jdSummaryCardHasAnchor += signalNumber(signals, 'jdSummaryCardHasAnchor');
      ps.jdSummaryCardDetailsAnchor += signalNumber(signals, 'jdSummaryCardDetailsAnchor');
      ps.jdSummaryOrderDetailAnchor += signalNumber(signals, 'jdSummaryOrderDetailAnchor');
    }
    function trackDetailSignals(ps, res) {
      if (!res || typeof res !== 'object') return;
      var signals = res.signals && typeof res.signals === 'object' ? res.signals : null;
      ps.detailWaybillLabelHits += signalNumber(signals, 'waybillLabelHits');
      ps.detailPickupLabelHits += signalNumber(signals, 'pickupLabelHits');
      ps.detailWaybillRecognized += signalNumber(signals, 'waybillRecognized');
      ps.detailPickupRecognized += signalNumber(signals, 'pickupRecognized');
      ps.detailTraceEvents += signalNumber(signals, 'traceEvents');
      ps.detailTraceOnly += signalNumber(signals, 'traceOnly');
      ps.detailEmptyShell += signalNumber(signals, 'emptyShell');
      ps.detailVisibleIframes += signalNumber(signals, 'visibleIframes');
      ps.detailTrustedOrderPage += signalNumber(signals, 'trustedOrderPage');
      ps.detailTrustedLogisticsPage += signalNumber(signals, 'trustedLogisticsPage');
      ps.jdSummaryClickDomChanged += signalNumber(signals, 'jdSummaryClickDomChanged');
      if (hasSignal(signals, 'overlay')) ps.detailOverlay += signalNumber(signals, 'overlay');
      if (hasSignal(signals, 'notOpened')) {
        ps.detailNotOpened += signalNumber(signals, 'notOpened');
      } else if (res.reasonCode === 'SPA_DETAIL_NOT_OPENED' || res.reasonCode === 'SPA_CONTROL_UNAVAILABLE' || res.reasonCode === 'SPA_CLICK_FAILED') {
        ps.detailNotOpened++;
      }
      if (hasSignal(signals, 'dynamicTimeout')) {
        ps.detailDynamicTimeout += signalNumber(signals, 'dynamicTimeout');
      } else if (res.state === 'timeout' || res.reasonCode === 'SPA_DYNAMIC_TIMEOUT') {
        ps.detailDynamicTimeout++;
      }
      if (hasSignal(signals, 'ambiguous')) {
        ps.detailAmbiguous += signalNumber(signals, 'ambiguous');
      } else if (res.state === 'ambiguous') {
        ps.detailAmbiguous++;
      }
      if (hasSignal(signals, 'parseFailed')) {
        ps.detailParseFailed += signalNumber(signals, 'parseFailed');
      } else if (res.state === 'unrecognized') {
        ps.detailParseFailed++;
      }
    }
    function trackSpaFailureReason(ps, res) {
      if (!ps || !res || typeof res !== 'object') return;
      var code = res.reasonCode || '';
      if (code === 'CARD_TOKEN_MISSING' || code === 'NO_SPA_CONTROL' ||
        code === 'SPA_CONTROL_UNAVAILABLE' || code === 'SPA_CONTROL_INDEX_CHANGED' ||
        code === 'CARD_IDENTITY_CHANGED' || code === 'JD_ORDER_DETAIL_CONTROL_UNAVAILABLE' ||
        code === 'PDD_MORE_CONTROL_UNAVAILABLE') {
        ps.reasonControlMiss++;
      } else if (code === 'SPA_CLICK_FAILED' || code === 'PDD_MORE_CLICK_FAILED' ||
        code === 'SPA_DETAIL_NOT_OPENED' || code === 'SPA_DYNAMIC_TIMEOUT') {
        ps.reasonClickNoNav++;
      } else if (code === 'PDD_MORE_DETAIL_NOT_FOUND') {
        ps.reasonMenuNotFound++;
      } else if (code === 'PDD_MORE_DETAIL_UNSAFE' || code === 'PDD_MORE_DETAIL_AMBIGUOUS') {
        ps.reasonMenuRejected++;
      } else if (code === 'SPA_UNTRUSTED_NAVIGATION' || code === 'SPA_NEW_PAGE_UNTRUSTED' ||
        code === 'SPA_DETAIL_NOT_MATCHED') {
        ps.reasonNewPageMismatch++;
      } else if (res.state === 'unexpected_page' && code !== 'NEXT_DISABLED') {
        ps.reasonNewPageMismatch++;
      } else if (!code && (res.state === 'unsupported' || res.state === 'timeout')) {
        ps.reasonClickNoNav++;
      }
    }

    function recordDetailFailure(ps, code) {
      if (!ps || !code) return;
      var normalized = typeof debugCore.normalizeFailureReasonCode === 'function'
        ? debugCore.normalizeFailureReasonCode(code) : '';
      if (!normalized) normalized = 'DETAIL_FAILURE_OTHER';
      if (!Array.isArray(ps.failureReasons)) ps.failureReasons = [];
      ps.failureReasons.push(normalized);
      var bucket = typeof debugCore.failureReasonBucket === 'function'
        ? debugCore.failureReasonBucket(normalized) : 'Other';
      var keyMap = {
        ExplicitNoLogistics: 'detailFailureExplicitNoLogistics',
        EmptyShell: 'detailFailureEmptyShell',
        NoIdentifier: 'detailFailureNoIdentifier',
        Ambiguous: 'detailFailureAmbiguous',
        Timeout: 'detailFailureTimeout',
        Unsafe: 'detailFailureUnsafe',
        DriverError: 'detailFailureDriverError',
        NoEntry: 'detailFailureNoEntry',
        Other: 'detailFailureOther'
      };
      var key = keyMap[bucket] || 'detailFailureOther';
      ps[key] = (ps[key] || 0) + 1;
      var label = debugCore.FAILURE_REASON_LABELS && debugCore.FAILURE_REASON_LABELS[normalized];
      addReason(ps, (label || '详情读取失败') + '（' + normalized + '）');
    }

    function detailFailureCode(res, fallbackState) {
      var state = res && typeof res.state === 'string' ? res.state : (fallbackState || '');
      var rawCode = res && (res.reasonCode || res.failureReasonCode || res.failureReason) || '';
      if (typeof debugCore.normalizeFailureReasonForState === 'function') {
        return debugCore.normalizeFailureReasonForState(state, rawCode);
      }
      return debugCore.normalizeFailureReasonCode(rawCode) || 'DETAIL_FAILURE_OTHER';
    }

    function publicOrder(order) {
      return {
        index: order.index,
        orderStatus: order.orderStatus,
        statusLabel: order.statusLabel,
        historical: true,
        packageCount: order.packageCount,
        packages: order.packages.map(function (pkg) {
          return {
            packageIndex: pkg.packageIndex,
            packageCount: pkg.packageCount,
            state: pkg.state,
            stateLabel: pkg.stateLabel,
            carrier: pkg.carrier,
            latestNode: pkg.latestNode,
            latestNodeTime: pkg.latestNodeTime,
            pickupPoint: pkg.pickupPoint,
            hasPickupCode: pkg.hasPickupCode,
            codeId: pkg.codeId,
            codeMasked: pkg.codeMasked,
            traceOnly: pkg.traceOnly === true,
            failureReason: pkg.failureReason || '',
            failureReasonLabel: pkg.failureReasonLabel || '',
            historicalCodeWarning: pkg.historicalCodeWarning
          };
        })
      };
    }

    function publicPlatform(ps) {
      return {
        id: ps.id,
        label: ps.label,
        status: ps.status,
        statusText: STATUS_TEXT[ps.status] || ps.status,
        phase: ps.phase,
        phaseCode: ps.phaseCode,
        pagesScanned: ps.pagesScanned,
        cardsSeen: ps.cardsSeen,
        excludedCards: ps.excludedCards,
        eligibleCards: ps.eligibleCards,
        selectedOrders: ps.selectedOrders,
        detailsOpened: ps.detailsOpened,
        packagesRead: ps.packagesRead,
        withPickupCode: ps.withPickupCode,
        noPickupCode: ps.noPickupCode,
        noLogistics: ps.noLogistics,
        recognitionFailures: ps.recognitionFailures,
        duplicatesSkipped: ps.duplicatesSkipped,
        excludedCancelled: ps.excludedCancelled,
        excludedClosed: ps.excludedClosed,
        excludedUnpaid: ps.excludedUnpaid,
        excludedUnshipped: ps.excludedUnshipped,
        excludedPendingReceipt: ps.excludedPendingReceipt,
        excludedVirtual: ps.excludedVirtual,
        excludedNoHistorySignal: ps.excludedNoHistorySignal,
        excludedOther: ps.excludedOther,
        entryHref: ps.entryHref,
        entrySpa: ps.entrySpa,
        entryNone: ps.entryNone,
        cardSourceControl: ps.cardSourceControl,
        cardSourceExplicit: ps.cardSourceExplicit,
        cardSourceGeneric: ps.cardSourceGeneric,
        cardSourceUnknown: ps.cardSourceUnknown,
        paginationNextPresent: ps.paginationNextPresent,
        paginationNextEnabled: ps.paginationNextEnabled,
        paginationNextDisabled: ps.paginationNextDisabled,
        paginationNextUnsafe: ps.paginationNextUnsafe,
        paginationLoadMorePresent: ps.paginationLoadMorePresent,
        paginationLastPage: ps.paginationLastPage,
        errorStageOpen: ps.errorStageOpen,
        errorStageList: ps.errorStageList,
        errorStagePagination: ps.errorStagePagination,
        errorStageDetail: ps.errorStageDetail,
        errorStageReturnList: ps.errorStageReturnList,
        errorStageOther: ps.errorStageOther,
        errorStageTotal: ps.errorStageTotal,
        noLogisticsDetailUnrecognized: ps.noLogisticsDetailUnrecognized,
        noLogisticsNoEntry: ps.noLogisticsNoEntry,
        detailClickAttempts: ps.detailsOpened,
        validLogisticsPackages: ps.validLogisticsPackages,
        placeholderPackages: ps.placeholderPackages,
        traceOnlyPackages: ps.traceOnlyPackages,
        listViewLogisticsControls: ps.listViewLogisticsControls,
        listCompletedSignal: ps.listCompletedSignal,
        listPriceSignal: ps.listPriceSignal,
        listMatchedControls: ps.listMatchedControls,
        listCandidateRejected: ps.listCandidateRejected,
        listShortCards: ps.listShortCards,
        listDuplicateTextCards: ps.listDuplicateTextCards,
        listVisibleIframes: ps.listVisibleIframes,
        listShellSignal: ps.listShellSignal,
        detailTrustedOrderPage: ps.detailTrustedOrderPage,
        detailTrustedLogisticsPage: ps.detailTrustedLogisticsPage,
        detailNotOpened: ps.detailNotOpened,
        detailDynamicTimeout: ps.detailDynamicTimeout,
        detailOverlay: ps.detailOverlay,
        detailFollowLinks: ps.detailFollowLinks,
        detailWaybillLabelHits: ps.detailWaybillLabelHits,
        detailPickupLabelHits: ps.detailPickupLabelHits,
        detailWaybillRecognized: ps.detailWaybillRecognized,
        detailPickupRecognized: ps.detailPickupRecognized,
        detailTraceEvents: ps.detailTraceEvents,
        detailTraceOnly: ps.detailTraceOnly,
        detailEmptyShell: ps.detailEmptyShell,
        detailVisibleIframes: ps.detailVisibleIframes,
        detailAmbiguous: ps.detailAmbiguous,
        detailParseFailed: ps.detailParseFailed,
        reasonControlMiss: ps.reasonControlMiss,
        reasonClickNoNav: ps.reasonClickNoNav,
        reasonMenuNotFound: ps.reasonMenuNotFound,
        reasonMenuRejected: ps.reasonMenuRejected,
        reasonNewPageMismatch: ps.reasonNewPageMismatch,
        jdSummaryEntriesSelected: ps.jdSummaryEntriesSelected,
        jdOrderDetailEntriesSelected: ps.jdOrderDetailEntriesSelected,
        jdSummaryTextFound: ps.jdSummaryTextFound,
        jdSummaryIconFound: ps.jdSummaryIconFound,
        jdSummaryNewTabSeen: ps.jdSummaryNewTabSeen,
        jdSummaryRejectNoIcon: ps.jdSummaryRejectNoIcon,
        jdSummaryRejectMultiImage: ps.jdSummaryRejectMultiImage,
        jdSummaryRejectNotClickable: ps.jdSummaryRejectNotClickable,
        jdSummaryRejectUnsafe: ps.jdSummaryRejectUnsafe,
        jdSummaryRejectNoOrderDetail: ps.jdSummaryRejectNoOrderDetail,
        jdSummaryRejectAmbiguous: ps.jdSummaryRejectAmbiguous,
        jdSummaryHrefFound: ps.jdSummaryHrefFound,
        jdSummaryExplicitClick: ps.jdSummaryExplicitClick,
        jdSummaryCardHasAnchor: ps.jdSummaryCardHasAnchor,
        jdSummaryCardDetailsAnchor: ps.jdSummaryCardDetailsAnchor,
        jdSummaryOrderDetailAnchor: ps.jdSummaryOrderDetailAnchor,
        jdSummaryClickDomChanged: ps.jdSummaryClickDomChanged,
        detailFailureExplicitNoLogistics: ps.detailFailureExplicitNoLogistics,
        detailFailureEmptyShell: ps.detailFailureEmptyShell,
        detailFailureNoIdentifier: ps.detailFailureNoIdentifier,
        detailFailureAmbiguous: ps.detailFailureAmbiguous,
        detailFailureTimeout: ps.detailFailureTimeout,
        detailFailureUnsafe: ps.detailFailureUnsafe,
        detailFailureDriverError: ps.detailFailureDriverError,
        detailFailureNoEntry: ps.detailFailureNoEntry,
        detailFailureOther: ps.detailFailureOther,
        failureReasons: ps.failureReasons.slice(),
        orders: ps.orders.map(publicOrder),
        reasons: ps.reasons.slice(),
        notices: ps.notices.slice(),
        errorCategories: ps.errorCategories.slice(),
        startedAt: ps.startedAt,
        finishedAt: ps.finishedAt
      };
    }

    function overallStatus(list) {
      if (session.running) return 'running';
      var statuses = list.map(function (p) { return p.status; });
      var active = statuses.filter(function (s) { return s !== 'idle'; });
      if (!active.length) return 'idle';
      if (statuses.indexOf('needs_login') !== -1 || statuses.indexOf('needs_verify') !== -1 || statuses.indexOf('permission_denied') !== -1) {
        return statuses.indexOf('running') !== -1 || statuses.indexOf('waiting') !== -1 ? 'running' : 'needs_action';
      }
      if (statuses.indexOf('running') !== -1 || statuses.indexOf('waiting') !== -1) return 'running';
      if (statuses.indexOf('stopped') !== -1) return 'stopped';
      if (statuses.indexOf('failed') !== -1) return 'failed';
      if (statuses.indexOf('partial') !== -1) return 'partial';
      if (statuses.every(function (s) { return s === 'idle' || s === 'done'; })) return 'done';
      return 'partial';
    }

    function snapshot() {
      var list = platformIds.map(function (pid) { return publicPlatform(platforms[pid]); });
      var summary = {
        selectedOrders: 0,
        pagesScanned: 0,
        detailsOpened: 0,
        packagesRead: 0,
        withPickupCode: 0,
        noPickupCode: 0,
        noLogistics: 0,
        recognitionFailures: 0,
        validLogisticsPackages: 0,
        placeholderPackages: 0,
        traceOnlyPackages: 0,
        jdSummaryEntriesSelected: 0,
        jdOrderDetailEntriesSelected: 0,
        jdSummaryTextFound: 0,
        jdSummaryIconFound: 0,
        jdSummaryNewTabSeen: 0,
        incompletePlatforms: 0
      };
      list.forEach(function (p) {
        Object.keys(summary).forEach(function (k) {
          if (k === 'incompletePlatforms') return;
          summary[k] += (p[k] || 0);
        });
        if (p.status === 'needs_login' || p.status === 'needs_verify' || p.status === 'permission_denied' ||
          p.status === 'failed' || p.status === 'partial' || p.status === 'stopped') {
          summary.incompletePlatforms++;
        }
      });
      return {
        session: {
          running: session.running,
          stopRequested: session.stopRequested,
          startedAt: session.startedAt,
          finishedAt: session.finishedAt,
          mode: session.mode
        },
        overall: overallStatus(list),
        maxOrdersPerPlatform: maxOrdersPerPlatform,
        summary: summary,
        limits: {
          maxPages: limits.maxPages,
          maxOrdersPerPlatform: maxOrdersPerPlatform,
          platformTimeBudgetMs: limits.platformTimeBudgetMs
        },
        platforms: list
      };
    }

    function emit() {
      try { onUpdate(snapshot()); } catch (e) { /* 界面异常不影响任务 */ }
    }

    function getPickupCode(codeId) {
      if (typeof codeId !== 'string' || !codeId) return '';
      for (var i = 0; i < platformIds.length; i++) {
        var codes = codesByPlatform[platformIds[i]];
        if (codes && Object.prototype.hasOwnProperty.call(codes, codeId)) return codes[codeId] || '';
      }
      return '';
    }

    function getDiagnosticReport() {
      return debugCore.buildDiagnosticReport(snapshot());
    }

    function isCancelled(runToken) {
      return session.stopRequested || session.runToken !== runToken || !session.running;
    }
    function assertActive(runToken) {
      if (isCancelled(runToken)) throw makeError('STOPPED', '已停止');
    }
    function checkTimeBudget(ps, runToken) {
      assertActive(runToken);
      if (ps.startedAtMs && (msNow(nowFn) - ps.startedAtMs) > limits.platformTimeBudgetMs) {
        addReason(ps, '达到单平台时间上限（' + Math.round(limits.platformTimeBudgetMs / 1000) + ' 秒），剩余未读取');
        addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
        return false;
      }
      return true;
    }

    async function removeTabSafe(tabId) {
      if (tabId === undefined || tabId === null) return;
      try { await chromeApi.tabs.remove(tabId); } catch (e) { /* 标签页可能已关闭 */ }
    }

    async function removeTabIfOwned(pid, tabId) {
      if (tabId === undefined || tabId === null) return false;
      var tab = null;
      try { tab = await chromeApi.tabs.get(tabId); } catch (e) { return false; }
      if (!tab) return false;
      var url = typeof tab.url === 'string' && tab.url ? tab.url :
        (typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '');
      if (!url) return false;
      var kind = syncCore.urlKind(pid, url);
      if (kind === 'list' || kind === 'detail') {
        await removeTabSafe(tabId);
        return true;
      }
      return false;
    }

    async function getTabUrlSafe(tabId) {
      try {
        var tab = await chromeApi.tabs.get(tabId);
        if (!tab) return '';
        if (typeof tab.url === 'string' && tab.url) return tab.url;
        return typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '';
      } catch (e) {
        return '';
      }
    }

    async function waitTabReady(tabId, runToken, timeoutMs, settleAfterNav) {
      assertActive(runToken);
      var waitBefore = settleAfterNav ? limits.navigationSettleMs : limits.pollMs;
      if (waitBefore > 0) await sleepMs(waitBefore);
      assertActive(runToken);
      var deadline = msNow(nowFn) + Math.max(0, timeoutMs);
      while (true) {
        assertActive(runToken);
        var tab;
        try { tab = await chromeApi.tabs.get(tabId); }
        catch (e) { throw makeError('TAB_CLOSED', '标签页已关闭'); }
        if (!tab) throw makeError('TAB_CLOSED', '标签页已关闭');
        if (tab.status !== 'loading' && tab.discarded !== true) return tab;
        if (msNow(nowFn) >= deadline) throw makeError('PAGE_TIMEOUT', '页面加载超时');
        await sleepMs(Math.max(1, limits.pollMs));
      }
    }

    async function invokeDriver(tabId, method, args, runToken) {
      assertActive(runToken);
      if (!driver || typeof driver[method] !== 'function') {
        return { state: 'driver_error', reasonCode: 'DRIVER_MISSING' };
      }
      try {
        var result = await driver[method](tabId, args);
        assertActive(runToken);
        return result || { state: 'driver_error', reasonCode: 'EMPTY_RESULT' };
      } catch (err) {
        if (isStopError(err) || isCancelled(runToken)) throw makeError('STOPPED', '已停止');
        if (isPermissionError(err)) return { state: 'permission_denied', reasonCode: 'INJECTION_DENIED' };
        return { state: 'driver_error', reasonCode: 'PAGE_DRIVER_FAILED' };
      }
    }

    async function inspectTabAfterError(pid, tabId, runToken) {
      var tab = null;
      try {
        tab = await waitTabReady(tabId, runToken, Math.min(limits.tabLoadTimeoutMs, 2500), true);
      } catch (err) {
        if (isStopError(err)) throw err;
        try { tab = await chromeApi.tabs.get(tabId); } catch (e2) { tab = null; }
      }
      if (!tab) return { state: 'tab_closed', tab: null };
      var url = typeof tab.url === 'string' && tab.url ? tab.url :
        (typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '');
      if (!url) return { state: 'unknown', tab: tab };
      var kind = syncCore.urlKind(pid, url);
      if (kind === 'login' || kind === 'captcha') return { state: kind, tab: tab };
      if (kind === 'detail') return { state: 'detail', tab: tab };
      if (kind === 'list') return { state: 'list', tab: tab };
      if (!syncCore.isPlatformHost(pid, url)) return { state: 'unexpected_page', foreign: true, tab: tab };
      return { state: 'unexpected_page', foreign: false, tab: tab };
    }

    function markHandedOver(pid, tabId, status, reason, category) {
      var ps = platforms[pid];
      delete activeTabs[pid];
      if (tabId !== undefined && tabId !== null) handedTabs[pid] = tabId;
      ps.status = status;
      setPhase(ps, status === 'needs_login' ? 'needs_login' : 'needs_verify',
        status === 'needs_login' ? '等待登录' : '等待完成验证');
      addReason(ps, reason);
      addCategory(ps, category);
      ps.finishedAt = isoNow(nowFn);
      emit();
      try {
        var maybePromise = chromeApi.tabs.update(tabId, { active: true });
        Promise.resolve(maybePromise).catch(function () {});
        if (chromeApi.tabs.get) {
          chromeApi.tabs.get(tabId).then(function (tab) {
            if (tab && tab.windowId !== undefined && chromeApi.windows && typeof chromeApi.windows.update === 'function') {
              try {
                var p2 = chromeApi.windows.update(tab.windowId, { focused: true });
                Promise.resolve(p2).catch(function () {});
              } catch (e2) { /* ignore */ }
            }
          }).catch(function () {});
        }
      } catch (e3) { /* ignore */ }
    }

    function markPreserved(pid, tabId, reason, stage) {
      var ps = platforms[pid];
      delete activeTabs[pid];
      if (tabId !== undefined && tabId !== null) handedTabs[pid] = tabId;
      var readSomething = ps.selectedOrders > 0 || ps.packagesRead > 0;
      ps.status = readSomething ? 'partial' : 'failed';
      setPhase(ps, ps.status === 'partial' ? 'partial' : 'failed',
        ps.status === 'partial' ? '部分完成（页面已保留）' : '页面已保留');
      addReason(ps, reason || '页面跳转到未授权或无关页面，已停止读取并保留该标签页（未当作零单）');
      addPageError(ps, stage || 'list');
      ps.finishedAt = isoNow(nowFn);
      emit();
    }

    function handleSpecialState(pid, result, tabId, stage) {
      if (!result) return false;
      var ps = platforms[pid];
      var state = result.state;
      if (state === 'login') {
        markHandedOver(pid, tabId, 'needs_login',
          '需要登录' + ps.label + '账号；请在该标签页登录后，回到本页点“登录后重试”',
          debugCore.ERROR_CATEGORIES.LOGIN_REQUIRED);
        return true;
      }
      if (state === 'captcha') {
        markHandedOver(pid, tabId, 'needs_verify',
          '需要完成' + ps.label + '的人机验证；验证后回到本页点“验证后重试”',
          debugCore.ERROR_CATEGORIES.VERIFICATION_REQUIRED);
        return true;
      }
      if (state === 'permission_denied') {
        ps.status = 'permission_denied';
        setPhase(ps, 'permission_denied', '无页面访问权限');
        addReason(ps, '未获得' + ps.label + '页面访问授权，未读取全部订单');
        addCategory(ps, debugCore.ERROR_CATEGORIES.PERMISSION_DENIED);
        ps.finishedAt = isoNow(nowFn);
        emit();
        return true;
      }
      if (state === 'unexpected_page') {
        markPreserved(pid, tabId, '页面跳转到未授权或无关页面，已停止读取并保留该标签页（未当作零单）', stage);
        return true;
      }
      if (state === 'driver_error') {
        ps.status = 'failed';
        setPhase(ps, 'failed', '页面读取失败');
        addReason(ps, '读取页面失败（页面限制、结构变化或加载中断）');
        addPageError(ps, stage || 'other');
        ps.finishedAt = isoNow(nowFn);
        emit();
        return true;
      }
      return false;
    }

    async function prepareListHistory(pid, tabId, runToken) {
      var attempts = 0;
      while (attempts < 3) {
        assertActive(runToken);
        attempts++;
        var res = await invokeDriver(tabId, 'prepareList', {
          platform: pid,
          mode: 'history',
          historyMode: true,
          settleMs: limits.settleMs,
          allowFilterNavigation: false,
          skipFilterNavigation: true
        }, runToken);
        if (res && res.state === 'driver_error') {
          var info = await inspectTabAfterError(pid, tabId, runToken);
          if (info.state === 'login' || info.state === 'captcha' || info.state === 'unexpected_page') {
            return { state: info.state };
          }
          if (info.state === 'list' && attempts < 2) continue;
          return res;
        }
        return res || { state: 'driver_error' };
      }
      return { state: 'driver_error' };
    }

    async function navigateListTo(pid, tabId, runToken, url) {
      if (!url || !syncCore.isListUrl(pid, url)) return { state: 'unsafe_navigation' };
      try {
        await chromeApi.tabs.update(tabId, { url: url });
      } catch (err) {
        if (isPermissionError(err)) return { state: 'permission_denied' };
        return { state: 'driver_error' };
      }
      try {
        await waitTabReady(tabId, runToken, limits.tabLoadTimeoutMs, true);
      } catch (err) {
        if (isStopError(err)) throw err;
        return { state: 'driver_error' };
      }
      var info = await inspectTabAfterError(pid, tabId, runToken);
      if (info.state === 'login' || info.state === 'captcha' || info.state === 'unexpected_page') {
        return { state: info.state };
      }
      if (info.state === 'list') return { state: 'ok' };
      return { state: 'unexpected_page' };
    }

    async function restoreListAfterSpa(pid, tabId, runToken, listUrl) {
      if (driver && typeof driver.goBack === 'function') {
        try { await driver.goBack(tabId, {}); } catch (e) { /* 导航可能销毁注入环境 */ }
        var waitMs = Math.min(2500, Math.max(60, limits.tabLoadTimeoutMs));
        var deadline = Date.now() + waitMs;
        while (true) {
          assertActive(runToken);
          var tab = null;
          try { tab = await chromeApi.tabs.get(tabId); } catch (e2) { tab = null; }
          if (!tab) return { state: 'tab_closed' };
          var url = typeof tab.url === 'string' && tab.url ? tab.url :
            (typeof tab.pendingUrl === 'string' ? tab.pendingUrl : '');
          if (url) {
            var kind = syncCore.urlKind(pid, url);
            if (kind === 'list' && tab.status !== 'loading' && tab.discarded !== true) return { state: 'ok' };
            if (kind === 'login' || kind === 'captcha') return { state: kind };
            if (kind !== 'list' && !syncCore.isPlatformHost(pid, url)) return { state: 'unexpected_page' };
          }
          if (Date.now() >= deadline) break;
          await sleepMs(Math.min(limits.pollMs, 80));
        }
      }
      if (!listUrl || !syncCore.isListUrl(pid, listUrl)) return { state: 'failed' };
      var nav = await navigateListTo(pid, tabId, runToken, listUrl);
      if (nav.state === 'login' || nav.state === 'captcha' || nav.state === 'unexpected_page' || nav.state === 'permission_denied') {
        return nav;
      }
      if (nav.state === 'ok') return { state: 'ok' };
      return { state: 'failed' };
    }

    function appendDetailResponse(pid, order, res) {
      var ps = platforms[pid];
      if (!res) {
        var noResCode = 'DETAIL_DRIVER_ERROR';
        recordDetailFailure(ps, noResCode);
        order.packages.push(debugCore.makeMissingPackage('recognition_failed', noResCode));
        return;
      }
      var state = res.state || '';
      var blocks = Array.isArray(res.packages) ? res.packages : [];
      if (state === 'ok' || state === 'partial') {
        if (blocks.length) {
          for (var i = 0; i < blocks.length; i++) {
            var pkg = debugCore.buildPackageFromText(useCore, pid, String(blocks[i] || ''), {
              allowTraceOnly: true,
              failureReason: res.reasonCode || ''
            });
            if (pkg.state === 'no_logistics' || pkg.state === 'recognition_failed') {
              var pkgCode = pkg.failureReason || detailFailureCode({ state: state, reasonCode: res.reasonCode }, 'recognition_failed');
              if (pkgCode && debugCore.FAILURE_REASON_LABELS) {
                // 解析失败也保留固定脱敏原因码。
                var normalizedPkgCode = debugCore.normalizeFailureReasonCode(pkgCode) || 'DETAIL_PARSE_FAILED';
                pkg.failureReason = normalizedPkgCode;
                pkg.failureReasonLabel = debugCore.FAILURE_REASON_LABELS[normalizedPkgCode] || '';
                recordDetailFailure(ps, normalizedPkgCode);
              }
            }
            order.packages.push(pkg);
          }
        } else {
          var emptyCode = detailFailureCode({ state: state, reasonCode: res.reasonCode || 'DETAIL_EMPTY_SHELL' }, 'recognition_failed');
          recordDetailFailure(ps, emptyCode);
          order.packages.push(debugCore.makeMissingPackage('recognition_failed', emptyCode));
        }
        if (res.declaredPackages && blocks.length < res.declaredPackages) {
          addReason(ps, '页面显示共 ' + res.declaredPackages + ' 个包裹，仅拆分读取到 ' + blocks.length + ' 个，其余未读取');
        }
        return;
      }
      var failureCode = detailFailureCode(res, state);
      if (state === 'ambiguous' || state === 'driver_error' || state === 'timeout' || state === 'invalid' ||
        state === 'follow_failed' || state === 'recognition_failed' || state === 'unsupported') {
        recordDetailFailure(ps, failureCode);
        order.packages.push(debugCore.makeMissingPackage('recognition_failed', failureCode));
        return;
      }
      recordDetailFailure(ps, failureCode);
      order.packages.push(debugCore.makeMissingPackage('no_logistics', failureCode));
    }

    async function readDetailCurrentTab(pid, tabId, runToken, hop) {
      var ps = platforms[pid];
      assertActive(runToken);
      if (!checkTimeBudget(ps, runToken)) return { state: 'time_budget', packages: [], declaredPackages: 0 };
      var entryUrl = await getTabUrlSafe(tabId);
      var res = await invokeDriver(tabId, 'extractDetail', {
        platform: pid,
        waitMs: limits.detailWaitMs,
        clickWaitMs: limits.clickWaitMs,
        historyMode: true
      }, runToken);
      if (res && res.state === 'driver_error') {
        var info = await inspectTabAfterError(pid, tabId, runToken);
        if (info.state === 'login' || info.state === 'captcha' || info.state === 'unexpected_page') {
          handleSpecialState(pid, { state: info.state }, tabId, 'detail');
          return { state: info.state, special: true };
        }
        if (info.state === 'detail') {
          var afterUrl = await getTabUrlSafe(tabId);
          if (afterUrl && afterUrl !== entryUrl && (hop || 0) < (limits.maxFollowHops || 0)) {
            return readDetailCurrentTab(pid, tabId, runToken, (hop || 0) + 1);
          }
          return { state: 'recognition_failed', reasonCode: 'DETAIL_DRIVER_ERROR', packages: [], declaredPackages: 0 };
        }
        return { state: 'recognition_failed', reasonCode: 'DETAIL_DRIVER_ERROR', packages: [], declaredPackages: 0 };
      }
      if (handleSpecialState(pid, res, tabId, 'detail')) {
        return { state: res && res.state, special: true };
      }
      trackDetailSignals(ps, res);
      if (res.state === 'follow') {
        var maxHops = limits.maxFollowHops || 0;
        var followUrls = Array.isArray(res.detailUrls) && res.detailUrls.length
          ? res.detailUrls.slice()
          : (res.detailUrl ? [res.detailUrl] : []);
        var safeFollow = followUrls.filter(function (u) { return typeof u === 'string' && syncCore.isDetailUrl(pid, u); });
        if ((hop || 0) < maxHops && safeFollow.length) {
          if (safeFollow.length !== followUrls.length) {
            addNotice(ps, '部分跟踪链接未通过同平台可信只读路径校验，已跳过');
          }
          ps.detailFollowLinks += safeFollow.length;
          var collected = [];
          var declared = 0;
          for (var i = 0; i < safeFollow.length; i++) {
            assertActive(runToken);
            if (!checkTimeBudget(ps, runToken)) return { state: 'time_budget', packages: collected, declaredPackages: declared };
            var sub = await readDetailAtUrl(pid, tabId, safeFollow[i], runToken, (hop || 0) + 1);
            if (sub && sub.special) return sub;
            if (sub && (sub.state === 'ok' || sub.state === 'partial') && Array.isArray(sub.packages)) {
              for (var j = 0; j < sub.packages.length; j++) collected.push(sub.packages[j]);
            }
            declared = Math.max(declared, sub && sub.declaredPackages ? sub.declaredPackages : 0);
          }
          if (collected.length) {
            return {
              state: 'ok',
              packages: collected,
              declaredPackages: Math.max(declared, collected.length),
              reasonCode: 'FOLLOWED_TRACKING'
            };
          }
          return { state: 'recognition_failed', reasonCode: 'FOLLOW_FAILED', packages: [], declaredPackages: declared };
        }
        return { state: 'recognition_failed', reasonCode: 'FOLLOW_LIMIT_OR_UNSAFE', packages: [], declaredPackages: 0 };
      }
      return res;
    }

    async function readDetailAtUrl(pid, tabId, detailUrl, runToken, hop) {
      var ps = platforms[pid];
      assertActive(runToken);
      if (!syncCore.isDetailUrl(pid, detailUrl)) {
        return { state: 'invalid', packages: [], declaredPackages: 0 };
      }
      var detailPageKind = typeof syncCore.classifyDetailPage === 'function' ? syncCore.classifyDetailPage(pid, detailUrl) : '';
      if (detailPageKind === 'logistics') ps.detailTrustedLogisticsPage++;
      else if (detailPageKind === 'order') ps.detailTrustedOrderPage++;
      setPhase(ps, 'reading_detail', '正在读取物流详情');
      emit();
      try {
        await chromeApi.tabs.update(tabId, { url: detailUrl });
      } catch (err) {
        if (isPermissionError(err)) {
          handleSpecialState(pid, { state: 'permission_denied' }, tabId);
          return { state: 'permission_denied', special: true };
        }
        return { state: 'driver_error', packages: [], declaredPackages: 0 };
      }
      var tab = null;
      try {
        tab = await waitTabReady(tabId, runToken, limits.tabLoadTimeoutMs, true);
      } catch (err) {
        if (isStopError(err)) throw err;
        ps.detailDynamicTimeout++;
        return { state: 'timeout', packages: [], declaredPackages: 0 };
      }
      var url = tab && typeof tab.url === 'string' ? tab.url : '';
      if (url) {
        var kind = syncCore.urlKind(pid, url);
        if (kind === 'login' || kind === 'captcha') {
          handleSpecialState(pid, { state: kind }, tabId);
          return { state: kind, special: true };
        }
        if (!syncCore.isPlatformHost(pid, url)) {
          handleSpecialState(pid, { state: 'unexpected_page' }, tabId, 'detail');
          return { state: 'unexpected_page', special: true };
        }
      }
      return readDetailCurrentTab(pid, tabId, runToken, hop || 0);
    }

    async function processOrderSpaEntries(pid, tabId, order, entries, runToken, listUrl) {
      var ps = platforms[pid];
      var beforeUrl = await getTabUrlSafe(tabId);
      for (var i = 0; i < entries.length; i++) {
        assertActive(runToken);
        if (!checkTimeBudget(ps, runToken)) return { stopped: false, restored: false, reason: 'time_budget' };
        var currentEntry = entries[i];
        var entryIsJdSummary = pid === 'jd' && !!(currentEntry.entryMode === 'jdSummary' ||
          (currentEntry.detail && currentEntry.detail.label === '物流摘要'));
        var childExtra = entryIsJdSummary ? { jdSummary: true, _counted: false } : null;
        setPhase(ps, 'reading_detail', '正在读取无链接物流详情');
        emit();
        ps.detailsOpened++;
        // 仅在调试会话、本次创建的列表页上，点击前注册短时 onCreated 监听。
        var watcher = createChildTabWatcher(pid, tabId);
        try {
          var res = await invokeDriver(tabId, 'processSpaDetail', {
            platform: pid,
            token: entries[i].token,
            waitMs: limits.detailWaitMs,
            clickWaitMs: limits.clickWaitMs,
            historyMode: true
          }, runToken);
          if (res && res.state === 'driver_error') {
            var info = await inspectTabAfterError(pid, tabId, runToken);
            if (info.state === 'detail') {
              removeChildWatcher(watcher);
              if (activeTabs[pid] !== tabId) {
                ps.reasonNewPageMismatch++;
                appendDetailResponse(pid, order, { state: 'recognition_failed', reasonCode: 'DETAIL_UNTRUSTED', packages: [], declaredPackages: 0 });
                return { stopped: true, restored: false };
              }
              var sameTabDetailUrl = await getTabUrlSafe(tabId);
              var sameTabDetailKind = typeof syncCore.classifyDetailPage === 'function'
                ? syncCore.classifyDetailPage(pid, sameTabDetailUrl) : '';
              var sameTabTrustedDetail = !!(listUrl && syncCore.isListUrl(pid, listUrl) &&
                sameTabDetailUrl && syncCore.isDetailUrl(pid, sameTabDetailUrl));
              var sameTabTrustedLogistics = sameTabTrustedDetail &&
                (pid !== 'pdd' || sameTabDetailKind === 'logistics');
              if (!sameTabTrustedLogistics) {
                // 同页跳转若销毁注入上下文，只对仍属于本次已知列表标签的页重新核验可信物流路径；
                // 未通过核验不读取，也不追踪其它已有标签页。
                ps.reasonNewPageMismatch++;
                addReason(ps, '动态点击同页跳转后未确认同平台可信物流详情路径，未读取该页面，已尝试返回原列表');
                appendDetailResponse(pid, order, { state: 'recognition_failed', reasonCode: 'DETAIL_UNTRUSTED', packages: [], declaredPackages: 0 });
                var restoredUntrusted = await restoreListAfterSpa(pid, tabId, runToken, listUrl);
                if (restoredUntrusted.state === 'login' || restoredUntrusted.state === 'captcha') {
                  handleSpecialState(pid, { state: restoredUntrusted.state }, tabId);
                  return { handedOver: true, stopped: true, special: true };
                }
                if (restoredUntrusted.state === 'permission_denied') {
                  handleSpecialState(pid, { state: 'permission_denied' }, tabId);
                  return { stopped: true, special: true };
                }
                if (restoredUntrusted.state === 'unexpected_page') {
                  handleSpecialState(pid, { state: 'unexpected_page' }, tabId, 'return');
                  return { stopped: true, special: true };
                }
                if (restoredUntrusted.state !== 'ok') return { stopped: true, restored: false };
                var prepUntrusted = await prepareListHistory(pid, tabId, runToken);
                if (prepUntrusted && (prepUntrusted.state === 'login' || prepUntrusted.state === 'captcha')) {
                  handleSpecialState(pid, { state: prepUntrusted.state }, tabId);
                  return { handedOver: true, stopped: true, special: true };
                }
                if (prepUntrusted && prepUntrusted.state === 'unexpected_page') {
                  handleSpecialState(pid, { state: 'unexpected_page' }, tabId, 'return');
                  return { stopped: true, special: true };
                }
                if (!prepUntrusted || prepUntrusted.state !== 'ok') return { stopped: true, restored: false };
                return { needRescan: true, alreadyPrepared: true };
              }
              var detailRes = await readDetailCurrentTab(pid, tabId, runToken, 0);
              if (detailRes && detailRes.special) {
                return { handedOver: true, stopped: true, special: true };
              }
              appendDetailResponse(pid, order, detailRes);
              var restoredNav = await restoreListAfterSpa(pid, tabId, runToken, listUrl);
              if (restoredNav.state === 'login' || restoredNav.state === 'captcha') {
                handleSpecialState(pid, { state: restoredNav.state }, tabId);
                return { handedOver: true, stopped: true, special: true };
              }
              if (restoredNav.state === 'permission_denied') {
                handleSpecialState(pid, { state: 'permission_denied' }, tabId);
                return { stopped: true, special: true };
              }
              if (restoredNav.state === 'unexpected_page') {
                handleSpecialState(pid, { state: 'unexpected_page' }, tabId, 'return');
                return { stopped: true, special: true };
              }
              if (restoredNav.state !== 'ok') {
                addReason(ps, '动态物流详情已读取，但无法恢复到原订单列表，后续条目未读取');
                return { stopped: true, restored: false };
              }
              var prepAfter = await prepareListHistory(pid, tabId, runToken);
              if (prepAfter && (prepAfter.state === 'login' || prepAfter.state === 'captcha')) {
                handleSpecialState(pid, { state: prepAfter.state }, tabId);
                return { handedOver: true, stopped: true, special: true };
              }
              if (prepAfter && prepAfter.state === 'unexpected_page') {
                handleSpecialState(pid, { state: 'unexpected_page' }, tabId, 'return');
                return { stopped: true, special: true };
              }
              if (!prepAfter || prepAfter.state !== 'ok') {
                addReason(ps, '动态物流详情读取后列表未进入可读取状态，后续条目未读取');
                return { stopped: true, restored: false };
              }
              return { needRescan: true, alreadyPrepared: true };
            }
            if (info.state === 'login' || info.state === 'captcha' || info.state === 'unexpected_page') {
              if (info.state === 'unexpected_page') ps.reasonNewPageMismatch++;
              handleSpecialState(pid, { state: info.state }, tabId, 'detail');
              return {
                handedOver: info.state === 'login' || info.state === 'captcha',
                stopped: true,
                special: true
              };
            }
            var childUse = await tryUseChildTab(pid, order, watcher, runToken, childExtra);
            if (childUse.used) {
              if (childUse.stopped || childUse.handedOver) return childUse;
              if (childUse.reason === 'time_budget') return childUse;
              continue;
            }
            appendDetailResponse(pid, order, { state: 'recognition_failed', reasonCode: 'DETAIL_DRIVER_ERROR' });
            continue;
          }
          if (!entryIsJdSummary) trackSpaFailureReason(ps, res);
          if (handleSpecialState(pid, res, tabId, 'detail')) {
            return { handedOver: res && (res.state === 'login' || res.state === 'captcha'), stopped: true, special: true };
          }
          trackDetailSignals(ps, res);
          if (res.state === 'ok' || res.state === 'partial') {
            removeChildWatcher(watcher);
            appendDetailResponse(pid, order, res);
            if (res.restored === false) {
              addReason(ps, '动态物流详情无法恢复到列表，已停止该平台后续读取');
              return { stopped: true, restored: false };
            }
            continue;
          }
          if (res.state === 'no_logistics') {
            // 页面本身明确“暂无物流信息/暂无物流详情”：属已检查无物流，记失败占位但不阻断后续卡片。
            removeChildWatcher(watcher);
            appendDetailResponse(pid, order, res);
            if (res.restored === false) {
              addReason(ps, '动态物流详情无法恢复到列表，已停止该平台后续读取');
              return { stopped: true, restored: false };
            }
            continue;
          }
          if (res.state === 'unsupported' && res.reasonCode && NO_SPA_CLICK_REASON_CODES[res.reasonCode] &&
            watcher && !watcher.matches.length && !watcher.invalidMatch) {
            removeChildWatcher(watcher);
          } else {
            var childUse2 = await tryUseChildTab(pid, order, watcher, runToken, childExtra);
            if (childUse2.used) {
              if (childUse2.stopped || childUse2.handedOver) return childUse2;
              if (childUse2.reason === 'time_budget') return childUse2;
              continue;
            }
          }
          if (entryIsJdSummary) trackSpaFailureReason(ps, res);
          if (pid === 'jd' && (res.state === 'timeout' || res.reasonCode === 'SPA_DYNAMIC_TIMEOUT' ||
            res.reasonCode === 'SPA_DETAIL_NOT_OPENED')) {
            // 京东模拟点击未产生跳转或新详情时不再连续尝试后续动态入口，避免反复触发页面事件。
            appendDetailResponse(pid, order, res);
            addReason(ps, '京东动态订单详情点击后未发生可信跳转，已停止继续模拟点击，后续订单未读取');
            return { stopped: true, restored: res.restored !== false };
          }
          if (res.state === 'unsupported' || res.state === 'ambiguous') {
            appendDetailResponse(pid, order, res);
            if (res.restored === false) {
              addReason(ps, '动态物流详情无法恢复到列表，已停止该平台后续读取');
              return { stopped: true, restored: false };
            }
            continue;
          }
          appendDetailResponse(pid, order, res);
          if (res.restored === false) {
            addReason(ps, '动态物流详情无法恢复到列表，已停止该平台后续读取');
            return { stopped: true, restored: false };
          }
        } finally {
          removeChildWatcher(watcher);
        }
      }
      var afterUrl = await getTabUrlSafe(tabId);
      return { needRescan: !!(beforeUrl && afterUrl && beforeUrl !== afterUrl), stopped: false };
    }

    function finalizeOrder(pid, order, internalState) {
      if (!order || order.finalized) return;
      var ps = platforms[pid];
      var rawPackages = order.packages.slice();
      var fallbackText = '';
      if (!rawPackages.length) {
        if (order.hrefEntries.length || order.spaEntries.length) {
          rawPackages.push(debugCore.makeMissingPackage('recognition_failed'));
        } else {
          fallbackText = order.cardText || '';
        }
      }
      var hadSafeEntry = !!((order.hrefEntries && order.hrefEntries.length) || (order.spaEntries && order.spaEntries.length));
      var view = debugCore.buildOrderView({
        core: useCore,
        platform: pid,
        index: order.index,
        orderStatus: order.status,
        statusLabel: order.statusLabel,
        packages: rawPackages,
        fallbackText: fallbackText,
        fallbackFailureReason: hadSafeEntry ? '' : 'NO_LOGISTICS_NO_ENTRY',
        codeStore: codesByPlatform[pid]
      });
      order.finalized = true;
      ps.orders.push(view);
      ps.packagesRead += view.packages.length;
      var hasNoLogistics = false;
      var hasNoPickupCode = false;
      var hasRecognition = false;
      for (var i = 0; i < view.packages.length; i++) {
        var pkg = view.packages[i];
        if (pkg.state === 'no_logistics' && pkg.failureReason === 'NO_LOGISTICS_NO_ENTRY') {
          recordDetailFailure(ps, 'NO_LOGISTICS_NO_ENTRY');
        }
        if (pkg.hasPickupCode) {
          ps.withPickupCode++;
          ps.validLogisticsPackages++;
        } else if (pkg.state === 'no_pickup_code') {
          ps.noPickupCode++;
          ps.validLogisticsPackages++;
          hasNoPickupCode = true;
        } else if (pkg.state === 'trace_only') {
          ps.noPickupCode++;
          ps.traceOnlyPackages++;
          ps.validLogisticsPackages++;
          hasNoPickupCode = true;
        } else if (pkg.state === 'no_logistics') {
          ps.noLogistics++;
          ps.placeholderPackages++;
          if (hadSafeEntry) {
            ps.noLogisticsDetailUnrecognized++;
            recordErrorStage(ps, 'detail');
          } else {
            ps.noLogisticsNoEntry++;
          }
          hasNoLogistics = true;
        } else if (pkg.state === 'recognition_failed') {
          ps.recognitionFailures++;
          ps.placeholderPackages++;
          hasRecognition = true;
        }
      }
      if (hasNoLogistics) addCategory(ps, debugCore.ERROR_CATEGORIES.NO_LOGISTICS);
      if (hasNoPickupCode) addCategory(ps, debugCore.ERROR_CATEGORIES.NO_PICKUP_CODE);
      if (hasRecognition) {
        addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
        recordErrorStage(ps, 'detail');
      }
      internalState.ordersByIndex[order.index] = view;
    }

    function finalizeRemainingOrders(pid, internalOrders, internalState) {
      for (var i = 0; i < internalOrders.length; i++) {
        finalizeOrder(pid, internalOrders[i], internalState);
      }
    }

    function finalizePlatform(ps, internalOrders, internalState, flags) {
      finalizeRemainingOrders(ps.id, internalOrders, internalState);
      if (ps.status === 'needs_login' || ps.status === 'needs_verify' || ps.status === 'permission_denied' ||
        ps.status === 'stopped' || ps.status === 'failed' || ps.status === 'partial') {
        if (!ps.finishedAt) ps.finishedAt = isoNow(nowFn);
        return;
      }
      if (ps.recognitionFailures > 0) {
        addReason(ps, ps.recognitionFailures + ' 个包裹的物流详情识别失败，未当作零单');
      }
      if (ps.noLogistics > 0) {
        addNotice(ps, ps.noLogistics + ' 个包裹未读取到物流信息（无物流）');
      }
      if (ps.noPickupCode > 0) {
        addNotice(ps, ps.noPickupCode + ' 个包裹已读取物流信息，但没有取件码（无取件码）');
      }
      if (ps.traceOnlyPackages > 0) {
        addNotice(ps, ps.traceOnlyPackages + ' 个包裹仅保留可证实的物流轨迹最新节点，无可用运单号/取件码，未生成运单、不持久化');
      }
      var fatal = ps.errorCategories.some(function (c) { return FATAL_CATEGORIES.indexOf(c) !== -1; });
      if (fatal) {
        var insufficient = ps.selectedOrders === 0 && ps.cardsSeen > 0 &&
          (ps.excludedNoHistorySignal > 0 || ps.excludedOther > 0);
        ps.status = ps.selectedOrders > 0 || ps.packagesRead > 0 ? 'partial' : 'failed';
        setPhase(ps, ps.status, ps.status === 'partial'
          ? '部分完成（实际 ' + ps.selectedOrders + '/' + maxOrdersPerPlatform + ' 笔）'
          : (insufficient ? '识别不足，未完成' : '未完成'));
        ps.finishedAt = isoNow(nowFn);
        return;
      }
      ps.status = 'done';
      if (ps.selectedOrders === 0) {
        setPhase(ps, 'done', '没有找到符合条件的订单（0/' + maxOrdersPerPlatform + '）');
      } else if (ps.selectedOrders < maxOrdersPerPlatform) {
        setPhase(ps, 'done', '已完成（实际 ' + ps.selectedOrders + '/' + maxOrdersPerPlatform + ' 笔，不足 ' + maxOrdersPerPlatform + ' 笔）');
      } else {
        setPhase(ps, 'done', '已完成（已满 ' + maxOrdersPerPlatform + ' 笔）');
      }
      ps.finishedAt = isoNow(nowFn);
    }

    async function runPlatform(pid, runToken) {
      var ps = platforms[pid];
      var site = syncCore.SITES[pid];
      var tabId = null;
      var handedOver = false;
      var preserveTab = false;
      var internalOrders = [];
      var internalState = { ordersByIndex: {} };
      var currentListUrl = '';
      var reachedOrderLimit = false;
      var pageLimitReached = false;
      var timeBudgetHit = false;
      var listEnded = false;
      var needRescan = false;
      var lastPageSignature = '';
      var rescanGuard = 0;
      var seenOrderKeys = {};
      var visitedUrls = {};

      ps.startedAt = isoNow(nowFn);
      ps.startedAtMs = msNow(nowFn);
      ps.status = 'waiting';
      setPhase(ps, 'opening', '正在打开全部订单');
      emit();

      try {
        assertActive(runToken);
        var tab;
        try {
          tab = await chromeApi.tabs.create({ url: site.startUrl, active: false });
        } catch (eCreate) {
          if (isPermissionError(eCreate)) {
            ps.status = 'permission_denied';
            setPhase(ps, 'permission_denied', '无页面访问权限');
            addReason(ps, '未获得' + ps.label + '页面访问授权，无法打开全部订单');
            addCategory(ps, debugCore.ERROR_CATEGORIES.PERMISSION_DENIED);
          } else {
            ps.status = 'failed';
            setPhase(ps, 'failed', '打开页面失败');
            addReason(ps, '无法创建' + ps.label + '后台标签页，请检查浏览器窗口状态后重试');
            addPageError(ps, 'open');
          }
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }
        if (!tab || tab.id === undefined || tab.id === null) {
          ps.status = 'failed';
          setPhase(ps, 'failed', '打开页面失败');
          addReason(ps, '浏览器未返回新标签页，未开始读取');
          addPageError(ps, 'open');
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }
        tabId = tab.id;
        activeTabs[pid] = tabId;

        try {
          await waitTabReady(tabId, runToken, limits.tabLoadTimeoutMs, false);
        } catch (eLoad) {
          if (isStopError(eLoad)) throw eLoad;
          ps.status = 'failed';
          setPhase(ps, 'failed', '页面加载超时');
          addReason(ps, '全部订单页加载超时或已关闭，未读取；请检查网络后重试');
          addPageError(ps, 'open');
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }

        var prep = await prepareListHistory(pid, tabId, runToken);
        if (prep && (prep.state === 'login' || prep.state === 'captcha' || prep.state === 'permission_denied' || prep.state === 'unexpected_page')) {
          handleSpecialState(pid, prep, tabId, 'list');
          handedOver = prep.state === 'login' || prep.state === 'captcha';
          preserveTab = prep.state === 'unexpected_page';
          finalizeRemainingOrders(pid, internalOrders, internalState);
          emit();
          return;
        }
        if (!prep || prep.state !== 'ok') {
          var prepInfo = await inspectTabAfterError(pid, tabId, runToken);
          if (prepInfo.state === 'login' || prepInfo.state === 'captcha' || prepInfo.state === 'unexpected_page') {
            handleSpecialState(pid, { state: prepInfo.state }, tabId, 'list');
            handedOver = prepInfo.state === 'login' || prepInfo.state === 'captcha';
            preserveTab = prepInfo.state === 'unexpected_page';
            finalizeRemainingOrders(pid, internalOrders, internalState);
            emit();
            return;
          }
          ps.status = 'failed';
          setPhase(ps, 'failed', '全部订单未能进入可读取状态');
          addReason(ps, '全部订单列表未进入可读取状态，未当作零单');
          addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
          recordErrorStage(ps, 'list');
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }

        ps.status = 'running';
        setPhase(ps, 'scanning', '正在读取全部订单列表');
        emit();

        currentListUrl = await getTabUrlSafe(tabId);
        if (currentListUrl) visitedUrls[currentListUrl] = true;
        lastPageSignature = prep.pageSignature || '';
        var pageNo = 1;
        var expectNewPage = false;

        while (pageNo <= limits.maxPages) {
          assertActive(runToken);
          if (!checkTimeBudget(ps, runToken)) { timeBudgetHit = true; listEnded = true; break; }
          var beforeScanStop = await detectScopeStop(pid, tabId);
          if (beforeScanStop) {
            handleSpecialState(pid, { state: beforeScanStop }, tabId, 'list');
            handedOver = beforeScanStop === 'login' || beforeScanStop === 'captcha';
            preserveTab = beforeScanStop === 'unexpected_page';
            finalizeRemainingOrders(pid, internalOrders, internalState);
            return;
          }
          var prevSignature = lastPageSignature;
          var scan = await invokeDriver(tabId, 'scanPage', {
            platform: pid,
            mode: 'history',
            historyMode: true,
            isRescan: rescanGuard > 0,
            renderWaitMs: limits.renderWaitMs,
            maxScrolls: limits.maxScrolls,
            scrollWaitMs: limits.scrollWaitMs,
            requestWaitMs: limits.nextPageWaitMs
          }, runToken);
          if (scan && scan.state === 'driver_error') {
            var scanInfo = await inspectTabAfterError(pid, tabId, runToken);
            if (scanInfo.state === 'login' || scanInfo.state === 'captcha' || scanInfo.state === 'unexpected_page') {
              handleSpecialState(pid, { state: scanInfo.state }, tabId, 'list');
              handedOver = scanInfo.state === 'login' || scanInfo.state === 'captcha';
              preserveTab = scanInfo.state === 'unexpected_page';
              finalizeRemainingOrders(pid, internalOrders, internalState);
              return;
            }
            addReason(ps, '全部订单列表读取失败（页面限制或结构变化），后续订单未读取');
            addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
            recordErrorStage(ps, 'list');
            listEnded = true;
            break;
          }
          if (handleSpecialState(pid, scan, tabId, 'list')) {
            handedOver = !!scan && (scan.state === 'login' || scan.state === 'captcha');
            preserveTab = !!scan && scan.state === 'unexpected_page';
            finalizeRemainingOrders(pid, internalOrders, internalState);
            return;
          }
          if (!scan) {
            addReason(ps, '全部订单列表读取失败（页面限制或结构变化），后续订单未读取');
            addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
            recordErrorStage(ps, 'list');
            listEnded = true;
            break;
          }
          trackScanSignals(ps, scan);
          if (scan.state === 'empty') {
            if (internalOrders.length === 0 && pageNo === 1) {
              addNotice(ps, '全部订单列表为空，实际找到 0/' + maxOrdersPerPlatform + ' 笔');
            }
            listEnded = true;
            break;
          }
          if (scan.state === 'unrecognized') {
            addReason(ps, '全部订单非空但未识别到可读订单卡，未当作零单');
            addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
            recordErrorStage(ps, 'list');
            listEnded = true;
            break;
          }
          if (scan.state !== 'ok') {
            addReason(ps, '全部订单列表未处于可读取状态，未当作零单');
            addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
            recordErrorStage(ps, 'list');
            listEnded = true;
            break;
          }
          ps.pagesScanned = Math.max(ps.pagesScanned, pageNo);
          trackPaginationDiagnostics(ps, scan);
          if (typeof scan.pageSignature === 'string' && scan.pageSignature) lastPageSignature = scan.pageSignature;
          var groups = debugCore.groupScanEntries(scan.cards || []);
          var newOrdersThisScan = 0;
          needRescan = false;
          var rescanAlreadyPrepared = false;

          for (var gi = 0; gi < groups.length; gi++) {
            assertActive(runToken);
            if (reachedOrderLimit) break;
            if (!checkTimeBudget(ps, runToken)) { timeBudgetHit = true; listEnded = true; break; }
            var group = groups[gi];
            if (!group || !group.orderKey) continue;
            if (seenOrderKeys[group.orderKey]) {
              ps.duplicatesSkipped++;
              continue;
            }
            seenOrderKeys[group.orderKey] = true;
            ps.cardsSeen++;
            var cls = debugCore.classifyOrderCard(group.text, { hasDetail: group.hasDetail });
            trackGroupDiagnostics(ps, pid, group, cls.eligible);
            if (!cls.eligible) {
              recordExclusion(ps, cls.reasonCode);
              continue;
            }
            ps.eligibleCards++;
            if (internalOrders.length >= maxOrdersPerPlatform) {
              reachedOrderLimit = true;
              break;
            }
            var hrefEntries = [];
            var spaEntries = [];
            for (var ei = 0; ei < group.entries.length; ei++) {
              var entry = group.entries[ei];
              if (entry.detail.kind === 'href' && entry.detail.url) hrefEntries.push(entry);
              else if (entry.detail.kind === 'spa' && entry.token) spaEntries.push(entry);
            }
            var order = {
              index: internalOrders.length + 1,
              orderKey: group.orderKey,
              status: cls.status,
              statusLabel: cls.statusLabel,
              cardText: group.text,
              hrefEntries: hrefEntries,
              spaEntries: spaEntries,
              packages: [],
              finalized: false
            };
            internalOrders.push(order);
            ps.selectedOrders = internalOrders.length;
            newOrdersThisScan++;
            emit();

            var hasDirectLogisticsHref = false;
            var onlyOrdinaryTaobaoHref = hrefEntries.length > 0;
            for (var hrefKindIdx = 0; hrefKindIdx < hrefEntries.length; hrefKindIdx++) {
              var hrefPageKind = typeof syncCore.classifyDetailPage === 'function'
                ? syncCore.classifyDetailPage(pid, hrefEntries[hrefKindIdx].detail.url) : '';
              if (hrefPageKind === 'logistics') hasDirectLogisticsHref = true;
              else if (!(pid === 'taobao' && hrefPageKind === 'order')) onlyOrdinaryTaobaoHref = false;
            }
            // 淘宝同卡只有普通订单详情 href 且存在安全“查看物流”SPA 时，优先真实物流 SPA；直达物流 href 仍优先。
            var preferSpa = spaEntries.length > 0 && (
              !hrefEntries.length ||
              (pid === 'taobao' && !hasDirectLogisticsHref && onlyOrdinaryTaobaoHref)
            );
            if (preferSpa) {
              if (hrefEntries.length) order.hrefEntries = [];
              var spaRun = await processOrderSpaEntries(pid, tabId, order, spaEntries, runToken, currentListUrl);
              if (spaRun.handedOver || spaRun.stopped) {
                handedOver = !!spaRun.handedOver;
                preserveTab = !!spaRun.special;
                if (spaRun.restored === false) addNotice(ps, '已读取的订单保留在页面内存，后续订单未读取');
                if (ps.status !== 'needs_login' && ps.status !== 'needs_verify' && ps.status !== 'permission_denied' &&
                  ps.status !== 'partial' && ps.status !== 'failed' && ps.status !== 'stopped') {
                  ps.status = internalOrders.length > 0 ? 'partial' : 'failed';
                  setPhase(ps, ps.status, ps.status === 'partial' ? '部分完成' : '未完成');
                  addReason(ps, '读取过程中止，已读取的订单保留在页面内存');
                  addPageError(ps, 'return');
                  ps.finishedAt = isoNow(nowFn);
                }
                finalizeRemainingOrders(pid, internalOrders, internalState);
                emit();
                return;
              }
              if (spaRun.needRescan || spaRun.reason === 'time_budget') {
                if (spaRun.reason === 'time_budget') { timeBudgetHit = true; listEnded = true; break; }
                needRescan = true;
                rescanAlreadyPrepared = !!spaRun.alreadyPrepared;
                break;
              }
            }
            if (internalOrders.length >= maxOrdersPerPlatform) {
              reachedOrderLimit = true;
              break;
            }
          }

          if (needRescan) {
            rescanGuard++;
            if (rescanGuard > limits.maxPages * 2) {
              addReason(ps, '动态物流详情恢复列表后重复出现同一页，已停止后续读取');
              addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
              recordErrorStage(ps, 'return');
              listEnded = true;
              break;
            }
            if (!rescanAlreadyPrepared) {
              var prepR = await prepareListHistory(pid, tabId, runToken);
              if (prepR && (prepR.state === 'login' || prepR.state === 'captcha' || prepR.state === 'unexpected_page' || prepR.state === 'permission_denied')) {
                handleSpecialState(pid, prepR, tabId, 'return');
                handedOver = prepR.state === 'login' || prepR.state === 'captcha';
                preserveTab = prepR.state === 'unexpected_page';
                finalizeRemainingOrders(pid, internalOrders, internalState);
                return;
              }
              if (!prepR || prepR.state !== 'ok') {
                addReason(ps, '动态物流详情读取后列表未能恢复为可读取状态，后续订单未读取');
                addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
                recordErrorStage(ps, 'return');
                listEnded = true;
                break;
              }
            }
            expectNewPage = false;
            continue;
          }

          if (reachedOrderLimit) break;
          if (listEnded) break;
          if (expectNewPage && newOrdersThisScan === 0 && prevSignature && lastPageSignature === prevSignature) {
            addReason(ps, '翻页后列表未出现新订单（疑似重复页或分页循环），后续订单未读取');
            addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
            recordErrorStage(ps, 'pagination');
            listEnded = true;
            break;
          }
          expectNewPage = false;
          if (!scan.hasMore) { listEnded = true; break; }
          if (pageNo >= limits.maxPages) { pageLimitReached = true; break; }
          if (!checkTimeBudget(ps, runToken)) { timeBudgetHit = true; listEnded = true; break; }
          var beforeNextStop = await detectScopeStop(pid, tabId);
          if (beforeNextStop) {
            handleSpecialState(pid, { state: beforeNextStop }, tabId, 'pagination');
            handedOver = beforeNextStop === 'login' || beforeNextStop === 'captcha';
            preserveTab = beforeNextStop === 'unexpected_page';
            finalizeRemainingOrders(pid, internalOrders, internalState);
            return;
          }
          setPhase(ps, 'scanning', '翻到下一页全部订单');
          emit();
          var beforeUrl = currentListUrl || await getTabUrlSafe(tabId);
          var beforeSig = scan.pageSignature || lastPageSignature;
          var np = await invokeDriver(tabId, 'nextPage', {
            platform: pid,
            waitMs: limits.nextPageWaitMs,
            navigationPlan: true
          }, runToken);
          if (np && (np.state === 'login' || np.state === 'captcha' || np.state === 'unexpected_page' || np.state === 'permission_denied')) {
            handleSpecialState(pid, np, tabId, 'pagination');
            handedOver = np.state === 'login' || np.state === 'captcha';
            preserveTab = np.state === 'unexpected_page';
            finalizeRemainingOrders(pid, internalOrders, internalState);
            return;
          }
          if (np && np.state === 'navigate' && np.navigationUrl) {
            if (!syncCore.isListUrl(pid, np.navigationUrl)) {
              addReason(ps, '下一页地址未通过同平台可信只读列表校验，未点击，后续订单未读取');
              addPageError(ps, 'pagination');
              listEnded = true;
              break;
            }
            if (visitedUrls[np.navigationUrl]) {
              addReason(ps, '翻页将回到已访问页面（疑似分页循环），已停止；后续订单未读取');
              addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
              listEnded = true;
              break;
            }
            var navRes = await navigateListTo(pid, tabId, runToken, np.navigationUrl);
            if (navRes.state === 'login' || navRes.state === 'captcha' || navRes.state === 'unexpected_page' || navRes.state === 'permission_denied') {
              handleSpecialState(pid, { state: navRes.state }, tabId, 'pagination');
              handedOver = navRes.state === 'login' || navRes.state === 'captcha';
              preserveTab = navRes.state === 'unexpected_page';
              finalizeRemainingOrders(pid, internalOrders, internalState);
              return;
            }
            if (navRes.state !== 'ok') {
              addReason(ps, '翻页后页面加载失败或未进入可信列表，后续订单未读取');
              addPageError(ps, 'pagination');
              listEnded = true;
              break;
            }
            var newUrl = await getTabUrlSafe(tabId);
            if (newUrl) {
              if (visitedUrls[newUrl]) {
                addReason(ps, '翻页将回到已访问页面（疑似分页循环），已停止；后续订单未读取');
                addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
                listEnded = true;
                break;
              }
              visitedUrls[newUrl] = true;
              currentListUrl = newUrl;
            }
            var prepNext = await prepareListHistory(pid, tabId, runToken);
            if (prepNext && (prepNext.state === 'login' || prepNext.state === 'captcha' || prepNext.state === 'unexpected_page' || prepNext.state === 'permission_denied')) {
              handleSpecialState(pid, prepNext, tabId, 'pagination');
              handedOver = prepNext.state === 'login' || prepNext.state === 'captcha';
              preserveTab = prepNext.state === 'unexpected_page';
              finalizeRemainingOrders(pid, internalOrders, internalState);
              return;
            }
            if (!prepNext || prepNext.state !== 'ok') {
              addReason(ps, '翻页后列表未进入可读取状态，后续订单未读取');
              addPageError(ps, 'pagination');
              listEnded = true;
              break;
            }
            var afterPrepUrl = await getTabUrlSafe(tabId);
            if (afterPrepUrl && afterPrepUrl !== currentListUrl) {
              if (visitedUrls[afterPrepUrl]) {
                addReason(ps, '翻页后列表回到已访问页面（疑似循环），已停止后续读取');
                addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
                listEnded = true;
                break;
              }
              visitedUrls[afterPrepUrl] = true;
              currentListUrl = afterPrepUrl;
            }
            pageNo++;
            expectNewPage = true;
            lastPageSignature = beforeSig;
            continue;
          }
          if (np && np.state === 'unsafe_navigation') {
            addReason(ps, '下一页/加载更多控件跳转地址不在同平台可信只读列表范围或疑似表单提交，未点击，后续订单未读取');
            addPageError(ps, 'pagination');
            listEnded = true;
            break;
          }
          if (np && np.state === 'ok' && np.clicked && np.changed) {
            pageNo++;
            expectNewPage = true;
            lastPageSignature = beforeSig;
            continue;
          }
          if (np && np.state === 'ok' && !np.changed &&
            (np.disabled || np.reasonCode === 'NEXT_DISABLED' || np.reasonCode === 'NO_NEXT_CONTROL' ||
              (!np.clicked && !np.reasonCode && np.hasMore !== true))) {
            listEnded = true;
            break;
          }
          if (!np || np.state === 'driver_error' || np.state === 'unexpected_page') {
            var afterInfo = await inspectTabAfterError(pid, tabId, runToken);
            if (afterInfo.state === 'login' || afterInfo.state === 'captcha' || afterInfo.state === 'unexpected_page') {
              handleSpecialState(pid, { state: afterInfo.state }, tabId, 'pagination');
              handedOver = afterInfo.state === 'login' || afterInfo.state === 'captcha';
              preserveTab = afterInfo.state === 'unexpected_page';
              finalizeRemainingOrders(pid, internalOrders, internalState);
              return;
            }
            if (afterInfo.state === 'list') {
              var afterUrl = await getTabUrlSafe(tabId);
              if (afterUrl && !syncCore.isListUrl(pid, afterUrl)) {
                addReason(ps, '翻页后进入非可信列表页面，后续订单未读取');
                addPageError(ps, 'pagination');
                listEnded = true;
                break;
              }
              if (afterUrl && afterUrl !== beforeUrl && visitedUrls[afterUrl]) {
                addReason(ps, '翻页将回到已访问页面（疑似分页循环），已停止；后续订单未读取');
                addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
                listEnded = true;
                break;
              }
              if (afterUrl) {
                visitedUrls[afterUrl] = true;
                currentListUrl = afterUrl;
              }
              var prepRecover = await prepareListHistory(pid, tabId, runToken);
              if (prepRecover && (prepRecover.state === 'login' || prepRecover.state === 'captcha' || prepRecover.state === 'unexpected_page' || prepRecover.state === 'permission_denied')) {
                handleSpecialState(pid, prepRecover, tabId, 'pagination');
                handedOver = prepRecover.state === 'login' || prepRecover.state === 'captcha';
                preserveTab = prepRecover.state === 'unexpected_page';
                finalizeRemainingOrders(pid, internalOrders, internalState);
                return;
              }
              if (prepRecover && prepRecover.state === 'ok') {
                var afterRecoverUrl = await getTabUrlSafe(tabId);
                if (afterRecoverUrl && afterRecoverUrl !== currentListUrl) {
                  if (visitedUrls[afterRecoverUrl]) {
                    addReason(ps, '翻页后列表回到已访问页面（疑似循环），已停止后续读取');
                    addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
                    listEnded = true;
                    break;
                  }
                  visitedUrls[afterRecoverUrl] = true;
                  currentListUrl = afterRecoverUrl;
                }
                pageNo++;
                expectNewPage = true;
                lastPageSignature = beforeSig;
                continue;
              }
            }
            addReason(ps, '翻页后页面状态异常或列表未更新，后续订单未读取');
            addPageError(ps, 'pagination');
            listEnded = true;
            break;
          }
          if (!np.clicked || !np.changed) {
            addReason(ps, '找到分页/加载更多控件但列表未更新，后续订单未读取');
            addPageError(ps, 'pagination');
            listEnded = true;
            break;
          }
        }

        if (pageLimitReached) {
          addReason(ps, '达到翻页上限（' + limits.maxPages + ' 页），仍不足 ' + maxOrdersPerPlatform + ' 笔，后续订单未读取');
          addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
        }
        if (timeBudgetHit) {
          addCategory(ps, debugCore.ERROR_CATEGORIES.PAGE_LIMIT);
        }

        // 选中的订单卡逐个读取可信物流详情；第 6 笔在选卡阶段已停止，不会打开其详情。
        var specialStop = false;
        for (var oi = 0; oi < internalOrders.length; oi++) {
          assertActive(runToken);
          if (!checkTimeBudget(ps, runToken)) { timeBudgetHit = true; break; }
          var ord = internalOrders[oi];
          if (ord.hrefEntries.length) {
            setPhase(ps, 'reading_detail', '正在读取物流详情');
            emit();
            for (var hi = 0; hi < ord.hrefEntries.length; hi++) {
              assertActive(runToken);
              if (!checkTimeBudget(ps, runToken)) { timeBudgetHit = true; break; }
              var hrefUrl = ord.hrefEntries[hi].detail.url;
              if (!syncCore.isDetailUrl(pid, hrefUrl)) {
                appendDetailResponse(pid, ord, { state: 'invalid', packages: [], declaredPackages: 0 });
                continue;
              }
              ps.detailsOpened++;
              var hrefRes = await readDetailAtUrl(pid, tabId, hrefUrl, runToken, 0);
              if (hrefRes && hrefRes.special) {
                specialStop = true;
                handedOver = ps.status === 'needs_login' || ps.status === 'needs_verify';
                // 登录/验证页与异常页面由 handedTabs/handedOver 保留；权限不足或普通错误标签页可关闭。
                preserveTab = false;
                break;
              }
              appendDetailResponse(pid, ord, hrefRes);
              emit();
            }
            if (specialStop) break;
          }
          finalizeOrder(pid, ord, internalState);
          emit();
        }
        if (specialStop) {
          finalizeRemainingOrders(pid, internalOrders, internalState);
          emit();
          return;
        }

        if (ps.selectedOrders === 0 && ps.cardsSeen > 0 && ps.excludedCards > 0 &&
          (ps.excludedNoHistorySignal > 0 || ps.excludedOther > 0)) {
          addReason(ps, '历史订单识别不足：候选卡仅有弱片段或原因不明，无法确认历史状态，未当作零单完成');
          addCategory(ps, debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED);
          recordErrorStage(ps, 'list');
        }
        var hasReadFailure = ps.errorCategories.some(function (c) {
          return c === debugCore.ERROR_CATEGORIES.RECOGNITION_FAILED || c === debugCore.ERROR_CATEGORIES.PAGE_ERROR;
        });
        if (ps.selectedOrders === 0 && ps.errorCategories.length === 0) {
          addNotice(ps, '全部订单中未找到符合条件的历史实物订单（实际 0/' + maxOrdersPerPlatform + ' 笔）');
        } else if (ps.selectedOrders < maxOrdersPerPlatform && !pageLimitReached && !timeBudgetHit && !hasReadFailure) {
          addNotice(ps, '已到全部订单列表末尾，实际找到 ' + ps.selectedOrders + '/' + maxOrdersPerPlatform + ' 笔（不足 ' + maxOrdersPerPlatform + ' 笔）');
        } else if (ps.selectedOrders < maxOrdersPerPlatform) {
          addNotice(ps, '实际找到 ' + ps.selectedOrders + '/' + maxOrdersPerPlatform + ' 笔（不足 ' + maxOrdersPerPlatform + ' 笔）');
        }

        finalizePlatform(ps, internalOrders, internalState, { pageLimitReached: pageLimitReached, timeBudgetHit: timeBudgetHit });
        emit();
      } catch (err) {
        if (isStopError(err)) {
          finalizeRemainingOrders(pid, internalOrders, internalState);
          emit();
          return;
        }
        ps.status = 'failed';
        setPhase(ps, 'failed', '未完成');
        addReason(ps, '调试读取过程出现异常，未完成；已读取内容仅保留在当前页面内存');
        addPageError(ps, 'other');
        finalizeRemainingOrders(pid, internalOrders, internalState);
        ps.finishedAt = isoNow(nowFn);
        emit();
      } finally {
        delete activeTabs[pid];
        if (tabId !== null && !handedOver && !preserveTab && handedTabs[pid] !== tabId) {
          await removeTabIfOwned(pid, tabId);
        }
      }
    }

    async function detectScopeStop(pid, tabId) {
      var url = await getTabUrlSafe(tabId);
      if (!url) return '';
      var kind = syncCore.urlKind(pid, url);
      if (kind === 'login' || kind === 'captcha') return kind;
      if (kind === 'unsupported' && !syncCore.isPlatformHost(pid, url)) return 'unexpected_page';
      return '';
    }

    function resetPlatform(ps) {
      var fresh = initPlatform(ps.id);
      Object.keys(fresh).forEach(function (k) { ps[k] = fresh[k]; });
      codesByPlatform[ps.id] = {};
    }

    async function begin(platformsToRun, mode) {
      if (session.running) throw makeError('BUSY', '已有调试任务在运行');
      removeAllChildWatchers();
      session.running = true;
      session.stopRequested = false;
      session.runToken++;
      var runToken = session.runToken;
      session.startedAt = isoNow(nowFn);
      session.finishedAt = null;
      session.mode = mode;
      platformsToRun.forEach(function (pid) { resetPlatform(platforms[pid]); });
      emit();
      try {
        await Promise.all(platformsToRun.map(function (pid) {
          return runPlatform(pid, runToken).catch(function (err) {
            if (isStopError(err)) return;
            throw err;
          });
        }));
      } finally {
        if (session.runToken === runToken) {
          session.running = false;
          session.finishedAt = isoNow(nowFn);
          emit();
        }
      }
    }

    async function runAll() {
      if (session.running) return { ok: false, code: 'BUSY', message: '已有调试任务在运行' };
      try {
        await begin(platformIds.slice(), 'debug:all');
        return { ok: true, snapshot: snapshot() };
      } catch (err) {
        if (err && err.code === 'BUSY') return { ok: false, code: 'BUSY', message: '当前已有调试任务在运行' };
        return { ok: false, code: err && err.code || 'ERROR', message: '无法启动调试读取，请重试' };
      }
    }

    async function retryPlatform(pid) {
      if (platformIds.indexOf(pid) === -1) return { ok: false, code: 'INVALID_PLATFORM', message: '未知平台' };
      if (session.running) return { ok: false, code: 'BUSY', message: '当前有调试任务在运行，请先等待完成或停止' };
      try {
        await begin([pid], 'debug:retry:' + pid);
        return { ok: true, snapshot: snapshot() };
      } catch (err) {
        if (err && err.code === 'BUSY') return { ok: false, code: 'BUSY', message: '当前已有调试任务在运行，请先等待完成' };
        return { ok: false, code: err && err.code || 'ERROR', message: '无法重试该平台，请稍后再试' };
      }
    }

    async function stop() {
      removeAllChildWatchers();
      if (!session.running) return { ok: true, snapshot: snapshot() };
      session.stopRequested = true;
      session.runToken++;
      session.running = false;
      session.finishedAt = isoNow(nowFn);
      var tabEntries = Object.keys(activeTabs).map(function (pid) {
        return { pid: pid, tabId: activeTabs[pid] };
      });
      activeTabs = {};
      platformIds.forEach(function (pid) {
        var ps = platforms[pid];
        if (ps.status === 'waiting' || ps.status === 'running') {
          ps.status = 'stopped';
          setPhase(ps, 'stopped', '已手动停止');
          addReason(ps, '已手动停止，已读取内容只保留在当前页面内存');
          addCategory(ps, debugCore.ERROR_CATEGORIES.STOPPED);
          ps.finishedAt = session.finishedAt;
        }
      });
      emit();
      await Promise.all(tabEntries.map(function (e) { return removeTabIfOwned(e.pid, e.tabId); }));
      emit();
      return { ok: true, snapshot: snapshot() };
    }

    async function cleanupOnUnload() {
      removeAllChildWatchers();
      var tabEntries = Object.keys(activeTabs).map(function (pid) {
        return { pid: pid, tabId: activeTabs[pid] };
      });
      activeTabs = {};
      session.running = false;
      session.runToken++;
      await Promise.all(tabEntries.map(function (e) { return removeTabIfOwned(e.pid, e.tabId); }));
    }

    return {
      runAll: runAll,
      retryPlatform: retryPlatform,
      stop: stop,
      cleanupOnUnload: cleanupOnUnload,
      getSnapshot: snapshot,
      getDiagnosticReport: getDiagnosticReport,
      getPickupCode: getPickupCode,
      _limits: limits
    };
  }

  return {
    DEFAULT_LIMITS: DEFAULT_LIMITS,
    STATUS_TEXT: STATUS_TEXT,
    createDebugEngine: createDebugEngine
  };
});
