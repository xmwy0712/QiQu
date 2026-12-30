/*
 * 齐取 v2 · 多站同步引擎
 * 运行在独立扩展标签页（sync.html）中，无后台常驻服务。每次用户点击同步按钮触发一轮；
 * 三家平台各自使用本次创建的非活动标签页，独立容错；同一时间只允许一个同步页/一轮任务。
 * 只把解析并校验后的白名单纯数据交给 QiquStorage 自动合并；页面原文、订单号、URL 参数只在内存短暂存在。
 */
(function (root, factory) {
  'use strict';
  var syncCore = (typeof module === 'object' && module.exports)
    ? require('./sync-core.js')
    : root.QiquSyncCore;
  var api = factory(syncCore);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquSyncEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (syncCore) {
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
    detailWaitMs: 10000,
    childTabWaitMs: 2500,
    clickWaitMs: 600,
    followWaitMs: 7000,
    maxPages: 10,
    maxCardsPerPlatform: 40,
    maxDetailsPerPlatform: 40,
    platformTimeBudgetMs: 150000,
    maxFollowHops: 1
  };

  var STATUS_TEXT = {
    idle: '尚未开始',
    waiting: '准备中',
    running: '同步中',
    done: '已完成',
    partial: '部分完成',
    failed: '未完成',
    needs_login: '需要登录',
    needs_verify: '需要验证',
    permission_denied: '无访问权限',
    stopped: '已停止',
    skipped: '已跳过'
  };

  var PLATFORM_LABELS = { taobao: '淘宝', jd: '京东', pdd: '拼多多' };

  function makeError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }
  function isStopError(err) {
    return !!err && err.code === 'STOPPED';
  }
  function isBusyError(err) {
    return !!err && err.code === 'BUSY';
  }
  function isPermissionError(err) {
    var msg = String((err && (err.message || err)) || '');
    return /Cannot access contents|Cannot access|Missing host permission|No permission|not allowed|extensions gallery cannot be scripted/i.test(msg);
  }
  function sleepMs(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }
  function dedupePush(list, message) {
    if (!message) return;
    if (list.indexOf(message) === -1) list.push(message);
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

  function sessionStorageHelpers(chromeApi) {
    var api = chromeApi || {};
    var storage = api.storage || {};
    var hasSession = !!(storage.session && typeof storage.session.get === 'function' &&
      typeof storage.session.set === 'function');
    if (hasSession) {
      return {
        async get(key) {
          var res = await storage.session.get(key);
          return res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : undefined;
        },
        async set(key, value) {
          var payload = {};
          payload[key] = value;
          await storage.session.set(payload);
        },
        async remove(key) {
          if (typeof storage.session.remove === 'function') {
            await storage.session.remove(key);
          }
        }
      };
    }
    var prefix = 'qiqu.sync.tmp.';
    return {
      async get(key) {
        var res = await storage.local.get(prefix + key);
        return res && Object.prototype.hasOwnProperty.call(res, prefix + key) ? res[prefix + key] : undefined;
      },
      async set(key, value) {
        var payload = {};
        payload[prefix + key] = value;
        await storage.local.set(payload);
      },
      async remove(key) {
        if (typeof storage.local.remove === 'function') {
          await storage.local.remove(prefix + key);
        } else {
          var payload = {};
          payload[prefix + key] = null;
          await storage.local.set(payload);
        }
      }
    };
  }

  function createChromeDriver(chromeApi, options) {
    var opts = options || {};
    var files = opts.files || ['lib/sync-core.js', 'adapters/site-driver.js'];
    async function injectAndCall(tabId, op, args) {
      await chromeApi.scripting.executeScript({ target: { tabId: tabId }, files: files });
      // 仅在插件新建的京东列表页中，将本次子单详情的站内跳转留在当前标签。
      if (op === 'processSpaDetail' && args && args.platform === 'jd') {
        await chromeApi.scripting.executeScript({
          target: { tabId: tabId }, world: 'MAIN', args: [],
          func: function () {
            if (location.origin !== 'https://order.jd.com' || location.pathname !== '/center/list.action') return;
            function onClick(event) {
              var el = event.target;
              if (!el || el.getAttribute('data-qiqu-jd-detail') !== '1' ||
                  el.textContent.trim() !== '订单详情') return;
              var row = el, id = '';
              while (row && row !== document.body) {
                var ids = row.innerText.match(/(?:子单号|子订单号|子订单编号)\s*[:：#]?\s*\d{15,16}(?!\d)/g);
                if (ids) {
                  if (ids.length !== 1) return;
                  id = ids[0].match(/\d+$/)[0]; break;
                }
                row = row.parentElement;
              }
              if (!id) return;
              var original = window.open;
              function restore() { if (window.open === localDetail) window.open = original; }
              function localDetail(url) {
                try {
                  var u = new URL(url, location.href);
                  if (u.origin === 'https://details.jd.com' && u.pathname === '/normal/item.action' &&
                      u.searchParams.getAll('orderid').length === 1 && u.searchParams.get('orderid') === id) {
                    restore();
                    location.assign(u.href);
                    return null;
                  }
                } catch (_) {}
                return original.apply(window, arguments);
              }
              window.open = localDetail;
              setTimeout(restore, 1200);
            }
            window.addEventListener('click', onClick, {capture:true, once:true});
            setTimeout(function () { window.removeEventListener('click', onClick, true); }, 5000);
          }
        });
      }
      var pending = chromeApi.scripting.executeScript({
        target: { tabId: tabId },
        func: function (operation, payload) {
          return globalThis.QiquSiteDriver.run(operation, payload || {});
        },
        args: [op, args || {}]
      });
      var results;
      if (op === 'processSpaDetail' && args && args.platform === 'jd' && chromeApi.tabs && chromeApi.tabs.get) {
        // 列表进入浏览器后退缓存时，旧文档的异步函数会被挂起。
        var done = false;
        var navigation = (async function () {
          var deadline = Date.now() + 16000;
          while (!done && Date.now() < deadline) {
            await new Promise(function (r) { setTimeout(r, 150); });
            if (done) return;
            var tab = await chromeApi.tabs.get(tabId);
            if (tab && /^https:\/\/details\.jd\.com\/normal\/item\.action(?:\?|$)/.test(tab.url || '') && tab.status === 'complete') break;
          }
          return [{ result: { state: 'driver_error', reasonCode: 'JD_RECHECK_TAB' } }];
        })();
        try { results = await Promise.race([pending, navigation]); } finally { done = true; }
      } else results = await pending;
      if (!results || !results.length) return null;
      return results[0].result;
    }
    return {
      prepareList: function (tabId, args) { return injectAndCall(tabId, 'prepareList', args); },
      scanPage: function (tabId, args) { return injectAndCall(tabId, 'scanPage', args); },
      nextPage: function (tabId, args) { return injectAndCall(tabId, 'nextPage', args); },
      extractDetail: function (tabId, args) { return injectAndCall(tabId, 'extractDetail', args); },
      processSpaDetail: function (tabId, args) { return injectAndCall(tabId, 'processSpaDetail', args); },
      goBack: function (tabId) { return injectAndCall(tabId, 'goBack', {}); }
    };
  }

  function createEngine(deps) {
    deps = deps || {};
    var chromeApi = deps.chromeApi;
    if (!chromeApi || !chromeApi.tabs) throw makeError('INVALID_DEPS', '同步引擎缺少浏览器标签页接口');
    var core = deps.core;
    var storage = deps.storage;
    var driver = deps.driver;
    var onUpdate = typeof deps.onUpdate === 'function' ? deps.onUpdate : function () {};
    var nowFn = typeof deps.now === 'function' ? deps.now : function () { return new Date(); };
    var limits = Object.assign({}, DEFAULT_LIMITS, deps.limits || {});
    var ownerTabId = deps.ownerTabId;
    var sessionArea = sessionStorageHelpers(chromeApi);
    var SESSION_KEYS = syncCore.SESSION_KEYS;
    var platformIds = syncCore.PLATFORM_IDS.slice();
    var sites = syncCore.SITES;

    var session = {
      running: false,
      stopRequested: false,
      runToken: 0,
      startedAt: null,
      finishedAt: null,
      mode: '',
      lockToken: ''
    };
    var platforms = {};
    var activeTabs = {};
    var handedTabs = {};
    var activeChildWatchers = [];
    var commitChain = Promise.resolve();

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
    var CHILD_TAB_REASONS = {
      UNAVAILABLE: '当前浏览器不支持新标签页监听，未能确认本次点击是否打开同平台可信物流详情',
      UNCONFIRMED: '未能确认本次点击打开同平台可信物流详情，未自动读取或关闭其他标签页',
      AMBIGUOUS: '本次点击打开了多个新标签页，无法唯一确认可信物流详情，未自动读取或关闭',
      LOGIN: '新标签页跳转到登录或验证页面，未自动读取或关闭',
      EXTERNAL: '新标签页跳转到外链或非平台页面，未自动读取或关闭',
      UNTRUSTED: '新标签页不在同平台可信只读详情范围，未自动读取或关闭',
      NOT_READY: '新标签页未在限定时间内进入同平台可信详情，未自动读取或关闭'
    };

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
        try { holder.onCreated.removeListener(holder.listener); } catch (e) { /* ignore */ }
      }
      var idx = activeChildWatchers.indexOf(holder);
      if (idx !== -1) activeChildWatchers.splice(idx, 1);
    }
    function removeAllChildWatchers() {
      activeChildWatchers.slice().forEach(function (holder) { removeChildWatcher(holder); });
    }
    function createChildTabWatcher(pid, listTabId) {
      if (!session.running || session.stopRequested) return null;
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
    async function handleTrustedChildTab(pid, child, runToken) {
      var childRes = null;
      var thrown = null;
      try {
        childRes = await readDetailOnCurrentTab(pid, child.id, runToken, 0);
      } catch (err) {
        thrown = err;
      } finally {
        if (!(childRes && childRes.special)) await cleanupConfirmedChildTab(pid, child.id);
      }
      if (thrown) throw thrown;
      return childRes || { state: 'recognition_failed' };
    }
    async function tryUseChildTab(pid, watcher, runToken) {
      if (watcher && !watcher.removed && !watcher.unavailable && !watcher.matches.length &&
        !watcher.invalidMatch) {
        var freshDeadline = Date.now() + getChildTabWaitMs();
        if (freshDeadline > watcher.deadline) watcher.deadline = freshDeadline;
      }
      var child = await resolveChildTab(pid, watcher, runToken);
      removeChildWatcher(watcher);
      if (child && child.kind === 'trusted') {
        var childRes = await handleTrustedChildTab(pid, child, runToken);
        if (childRes && childRes.special) {
          var ps = platforms[pid];
          return {
            used: true,
            stopPlatform: true,
            special: true,
            state: childRes.state,
            handedOver: ps.status === 'needs_login' || ps.status === 'needs_verify',
            preserveTab: true
          };
        }
        return { used: true, stopPlatform: false };
      }
      reportChildOutcome(platforms[pid], child);
      return { used: false, outcome: child };
    }

    function initPlatform(pid) {
      return {
        id: pid,
        label: PLATFORM_LABELS[pid] || pid,
        status: 'idle',
        phase: '尚未开始',
        discovered: 0,
        pagesScanned: 0,
        detailsRead: 0,
        packagesRead: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        missingCode: 0,
        missingNodes: 0,
        failed: 0,
        parseFailures: 0,
        incompleteReasons: [],
        notices: [],
        startedAt: null,
        finishedAt: null,
        startedAtMs: 0
      };
    }
    platformIds.forEach(function (pid) { platforms[pid] = initPlatform(pid); });

    function addReason(ps, msg) { dedupePush(ps.incompleteReasons, msg); }
    function addNotice(ps, msg) { dedupePush(ps.notices, msg); }

    function publicPlatform(ps) {
      return {
        id: ps.id,
        label: ps.label,
        status: ps.status,
        statusText: STATUS_TEXT[ps.status] || ps.status,
        phase: ps.phase,
        discovered: ps.discovered,
        pagesScanned: ps.pagesScanned,
        detailsRead: ps.detailsRead,
        packagesRead: ps.packagesRead,
        added: ps.added,
        updated: ps.updated,
        unchanged: ps.unchanged,
        missingCode: ps.missingCode,
        missingNodes: ps.missingNodes,
        failed: ps.failed,
        parseFailures: ps.parseFailures,
        incompleteReasons: ps.incompleteReasons.slice(),
        notices: ps.notices.slice(),
        startedAt: ps.startedAt,
        finishedAt: ps.finishedAt
      };
    }

    function overallStatus(snapPlatforms) {
      if (session.running) return 'running';
      var statuses = snapPlatforms.map(function (p) { return p.status; });
      var activeStatuses = statuses.filter(function (s) { return s !== 'idle' && s !== 'skipped'; });
      if (!activeStatuses.length) return 'idle';
      if (statuses.indexOf('needs_login') !== -1 || statuses.indexOf('needs_verify') !== -1 || statuses.indexOf('permission_denied') !== -1) {
        return statuses.indexOf('running') !== -1 ? 'running' : 'needs_action';
      }
      if (statuses.indexOf('running') !== -1 || statuses.indexOf('waiting') !== -1) return 'running';
      if (statuses.indexOf('stopped') !== -1) return 'stopped';
      if (statuses.indexOf('failed') !== -1) return 'failed';
      if (statuses.indexOf('partial') !== -1) return 'partial';
      if (statuses.every(function (s) { return s === 'idle' || s === 'skipped' || s === 'done'; })) return 'done';
      return 'partial';
    }

    function snapshot() {
      var list = platformIds.map(function (pid) { return publicPlatform(platforms[pid]); });
      var summary = {
        discovered: 0, pagesScanned: 0, detailsRead: 0, packagesRead: 0,
        added: 0, updated: 0, unchanged: 0, missingCode: 0, missingNodes: 0, failed: 0, parseFailures: 0,
        incompletePlatforms: 0,
        skippedPlatforms: 0
      };
      list.forEach(function (p) {
        Object.keys(summary).forEach(function (k) {
          if (k !== 'incompletePlatforms' && k !== 'skippedPlatforms') summary[k] += (p[k] || 0);
        });
        if (p.incompleteReasons.length) summary.incompletePlatforms++;
        if (p.status === 'skipped') summary.skippedPlatforms++;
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
        summary: summary,
        platforms: list,
        limits: {
          maxPages: limits.maxPages,
          maxCardsPerPlatform: limits.maxCardsPerPlatform,
          maxDetailsPerPlatform: limits.maxDetailsPerPlatform,
          platformTimeBudgetMs: limits.platformTimeBudgetMs
        }
      };
    }

    function emit() {
      try { onUpdate(snapshot()); } catch (e) { /* 界面异常不影响同步状态 */ }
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
        var sec = Math.round(limits.platformTimeBudgetMs / 1000);
        addReason(ps, '达到单平台时间上限（' + sec + ' 秒），剩余未读取');
        return false;
      }
      return true;
    }

    async function acquireLock() {
      if (session.running) throw makeError('BUSY', '已有同步任务在运行');
      var existing = null;
      try { existing = await sessionArea.get(SESSION_KEYS.LOCK); } catch (e) { existing = null; }
      if (existing && existing.token) {
        var sameOwner = ownerTabId !== undefined && ownerTabId !== null && existing.ownerTabId === ownerTabId;
        if (!sameOwner) {
          var alive = false;
          if (existing.ownerTabId !== undefined && existing.ownerTabId !== null) {
            try {
              var tab = await chromeApi.tabs.get(existing.ownerTabId);
              alive = !!tab;
            } catch (e2) { alive = false; }
          } else {
            alive = true; // 无法确认所有者时保守拒绝并发
          }
          if (alive) throw makeError('BUSY', '另一个同步页正在运行');
        }
      }
      var token = 'lock:' + (ownerTabId === undefined || ownerTabId === null ? 'engine' : ownerTabId) + ':' + msNow(nowFn) + ':' + Math.random().toString(36).slice(2, 10);
      var lockValue = {
        token: token,
        ownerTabId: ownerTabId === undefined ? null : ownerTabId,
        startedAt: isoNow(nowFn)
      };
      await sessionArea.set(SESSION_KEYS.LOCK, lockValue);
      var check = null;
      try { check = await sessionArea.get(SESSION_KEYS.LOCK); } catch (e3) { check = lockValue; }
      if (check && check.token && check.token !== token) {
        throw makeError('BUSY', '另一个同步页正在运行');
      }
      session.lockToken = token;
    }

    async function releaseLock() {
      if (!session.lockToken) return;
      var token = session.lockToken;
      session.lockToken = '';
      try {
        var existing = await sessionArea.get(SESSION_KEYS.LOCK);
        if (existing && existing.token === token) await sessionArea.remove(SESSION_KEYS.LOCK);
      } catch (e) { /* ignore */ }
    }

    async function removeTabSafe(tabId) {
      if (tabId === undefined || tabId === null) return;
      try { await chromeApi.tabs.remove(tabId); } catch (e) { /* 标签页可能已被用户关闭 */ }
    }

    // 只关闭仍处于同平台受权只读范围内的本次标签页；登录/验证/无关站点页交还用户保留。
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
        await sleepMs(limits.pollMs);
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
        // 不把可能包含 URL 的底层异常文本暴露到界面或存储。
        return { state: 'driver_error', reasonCode: 'PAGE_DRIVER_FAILED' };
      }
    }

    function markHandedOver(pid, tabId, status, reason) {
      var ps = platforms[pid];
      delete activeTabs[pid];
      if (tabId !== undefined && tabId !== null) handedTabs[pid] = tabId;
      ps.status = status;
      ps.phase = status === 'needs_login' ? '等待登录' : '等待完成人机验证';
      addReason(ps, reason);
      emit();
      // 将登录/验证标签页切到前台交给用户；该标签页保留，不自动关闭。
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

    // 用户手动切走/接管标签页：不激活、不关闭、不重用；已读结果保留并标记部分。
    function markPreserved(pid, tabId, reason) {
      var ps = platforms[pid];
      delete activeTabs[pid];
      if (tabId !== undefined && tabId !== null) handedTabs[pid] = tabId;
      var readSomething = ps.packagesRead > 0 || ps.discovered > 0 || ps.detailsRead > 0 || ps.added > 0 || ps.updated > 0;
      ps.status = readSomething ? 'partial' : 'failed';
      ps.phase = readSomething ? '部分完成' : '页面已保留';
      addReason(ps, reason || '页面跳转到未授权或无关页面，已停止读取并保留该标签页（未当作零单）');
      ps.finishedAt = isoNow(nowFn);
      emit();
    }

    // 返回 true 表示该平台已因登录/验证/权限/跳转异常而终止本轮。
    function handleSpecialState(pid, result, tabId) {
      if (!result) return false;
      var ps = platforms[pid];
      var state = result.state;
      if (state === 'login') {
        markHandedOver(pid, tabId, 'needs_login', '需要登录' + ps.label + '账号；登录后回到本页点“登录后重试”');
        return true;
      }
      if (state === 'captcha') {
        markHandedOver(pid, tabId, 'needs_verify', '需要完成人机验证；验证后回到本页点“验证后重试”');
        return true;
      }
      if (state === 'permission_denied') {
        ps.status = 'permission_denied';
        ps.phase = '无页面访问权限';
        addReason(ps, '未获得' + ps.label + '页面访问授权，未读取列表');
        emit();
        return true;
      }
      if (state === 'unexpected_page') {
        markPreserved(pid, tabId, '页面跳转到未授权或无关页面，已停止读取并保留该标签页（未当作零单）');
        return true;
      }
      if (state === 'driver_error') {
        ps.status = 'failed';
        ps.phase = '页面读取失败';
        addReason(ps, '读取页面失败（页面限制、结构变化或加载中断）');
        emit();
        return true;
      }
      return false;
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

    async function detectScopeStop(pid, tabId) {
      var url = await getTabUrlSafe(tabId);
      if (!url) return '';
      var kind = syncCore.urlKind(pid, url);
      if (kind === 'login' || kind === 'captcha') return kind;
      if (kind === 'unsupported' && !syncCore.isPlatformHost(pid, url)) return 'unexpected_page';
      return '';
    }

    async function prepareListRobust(pid, tabId, runToken, opts) {
      var options = opts || {};
      var attempts = 0;
      var filterAttempted = false;
      var allowFilterNav = options.allowFilterNavigation !== false;
      var skipFilterNav = options.skipFilterNavigation === true;
      while (attempts < 3) {
        assertActive(runToken);
        attempts++;
        var res = await invokeDriver(tabId, 'prepareList', {
          platform: pid,
          settleMs: limits.settleMs,
          navigationPlan: true,
          allowFilterNavigation: allowFilterNav,
          skipFilterNavigation: skipFilterNav,
          filterAttempted: filterAttempted
        }, runToken);
        if (res && res.state === 'navigate' && res.action === 'filter') {
          if (!res.navigationUrl || !syncCore.isListUrl(pid, res.navigationUrl)) {
            return { state: 'unexpected_page' };
          }
          try {
            await chromeApi.tabs.update(tabId, { url: res.navigationUrl });
          } catch (err) {
            if (isPermissionError(err)) return { state: 'permission_denied' };
            return { state: 'driver_error' };
          }
          try {
            await waitTabReady(tabId, runToken, limits.tabLoadTimeoutMs, true);
          } catch (e) {
            if (isStopError(e)) throw e;
            return { state: 'driver_error' };
          }
          var infoNav = await inspectTabAfterError(pid, tabId, runToken);
          if (infoNav.state === 'login' || infoNav.state === 'captcha' || infoNav.state === 'unexpected_page') {
            return { state: infoNav.state };
          }
          if (infoNav.state !== 'list') return { state: 'unexpected_page' };
          filterAttempted = true;
          allowFilterNav = false;
          skipFilterNav = true;
          continue;
        }
        if (res && res.state === 'driver_error') {
          var info = await inspectTabAfterError(pid, tabId, runToken);
          if (info.state === 'login' || info.state === 'captcha' || info.state === 'unexpected_page') {
            return { state: info.state };
          }
          if (info.state === 'list' && attempts < 2) {
            // 无 href 筛选控件触发整页导航后，注入 Promise 会被销毁；对就绪的新文档重注入并确认筛选。
            filterAttempted = true;
            allowFilterNav = false;
            skipFilterNav = true;
            continue;
          }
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

    function queueCommit(drafts) {
      var p = commitChain.then(function () {
        return storage.saveDrafts(drafts, { now: nowFn(), chromeApi: chromeApi });
      });
      commitChain = p.catch(function () {});
      return p;
    }

    async function processBlocks(pid, blocks, opts) {
      opts = opts || {};
      var ps = platforms[pid];
      if (!Array.isArray(blocks) || !blocks.length) return { added: 0, updated: 0, unchanged: 0 };
      var declared = opts.declaredPackages || blocks.length;
      var packageCount = Math.max(blocks.length, declared > 0 ? declared : blocks.length, 1);
      var drafts = [];
      var validBlocks = 0;
      var missingCode = 0;
      var missingNodes = 0;
      var parseFailures = 0;
      var seenDraft = {};
      for (var i = 0; i < blocks.length; i++) {
        var parsed = core.parseShipmentText(String(blocks[i] || ''), { platformHint: pid });
        if (!parsed.ok || !parsed.draft) {
          parseFailures++;
          continue;
        }
        var draft = Object.assign({}, parsed.draft, {
          platform: pid,
          packageIndex: blocks.length > 1 ? i + 1 : 1,
          packageCount: packageCount
        });
        var checked = core.validateDraft(draft);
        if (!checked.ok) {
          parseFailures++;
          continue;
        }
        var dedupeKey = core.recordKey(checked.value);
        if (dedupeKey && seenDraft[dedupeKey]) continue;
        if (dedupeKey) seenDraft[dedupeKey] = true;
        drafts.push(checked.value);
        validBlocks++;
        if (checked.value.status !== 'picked' && !checked.value.pickupCode) missingCode++;
        if (!checked.value.events || !checked.value.events.length) missingNodes++;
      }
      ps.parseFailures += parseFailures;
      ps.failed += parseFailures;
      if (parseFailures > 0) ps.packagesRead += 0; // 失败块不计入已读包裹
      ps.packagesRead += validBlocks;
      if (missingCode) ps.missingCode += missingCode;
      if (missingNodes) ps.missingNodes += missingNodes;
      if (!drafts.length) {
        if (opts.source === 'detail') addReason(ps, '部分物流详情页面的包裹无法安全解析（多个运单/取件码混排或格式无效），未自动入库');
        return { added: 0, updated: 0, unchanged: 0, invalid: parseFailures };
      }
      var res;
      try {
        res = await queueCommit(drafts);
      } catch (err) {
        ps.failed += drafts.length;
        addReason(ps, '写入本机齐取清单失败（本机存储不可用或已达上限），本次找到的记录未全部入库');
        throw makeError('STORAGE_FAILED', 'storage save failed');
      }
      ps.added += res.added || 0;
      ps.updated += res.updated || 0;
      ps.unchanged += res.unchanged || 0;
      emit();
      return res;
    }

    async function readDetailOnCurrentTab(pid, tabId, runToken, hop) {
      var ps = platforms[pid];
      assertActive(runToken);
      if (!checkTimeBudget(ps, runToken)) return { state: 'time_budget' };
      var entryUrl = await getTabUrlSafe(tabId);
      var res = await invokeDriver(tabId, 'extractDetail', {
        platform: pid,
        waitMs: limits.detailWaitMs,
        clickWaitMs: limits.clickWaitMs
      }, runToken);
      if (res && res.state === 'driver_error') {
        var info = await inspectTabAfterError(pid, tabId, runToken);
        if (info.state === 'login' || info.state === 'captcha' || info.state === 'unexpected_page') {
          handleSpecialState(pid, { state: info.state }, tabId);
          return { state: info.state, special: true };
        }
        if (info.state === 'detail') {
          var afterUrl = await getTabUrlSafe(tabId);
          // 详情页内无 href 的“查看物流”整页导航会销毁注入 Promise；识别为可信详情新文档后重注入跟进。
          if (afterUrl && afterUrl !== entryUrl && (hop || 0) < (limits.maxFollowHops || 0)) {
            return readDetailOnCurrentTab(pid, tabId, runToken, (hop || 0) + 1);
          }
          if (afterUrl && afterUrl !== entryUrl && (hop || 0) >= (limits.maxFollowHops || 0)) {
            ps.failed++;
            addReason(ps, '详情页仍需二次跳转物流跟踪页，已超过单次跟随上限或跳转地址不可信，未读取');
            return { state: 'follow_failed' };
          }
        }
        ps.failed++;
        addReason(ps, '物流详情页读取失败（页面限制或加载中断），该包裹未读取');
        return { state: 'driver_error' };
      }
      if (handleSpecialState(pid, res, tabId)) return { state: res && res.state, special: true };
      if (res.state === 'follow') {
        var maxHops = limits.maxFollowHops || 0;
        var followUrls = Array.isArray(res.detailUrls) && res.detailUrls.length ? res.detailUrls : (res.detailUrl ? [res.detailUrl] : []);
        var safeFollow = followUrls.filter(function (u) { return typeof u === 'string' && syncCore.isDetailUrl(pid, u); });
        if ((hop || 0) < maxHops && safeFollow.length) {
          if (safeFollow.length > 1) addNotice(ps, '从订单详情继续读取 ' + safeFollow.length + ' 个物流跟踪链接');
          if (safeFollow.length !== followUrls.length) addReason(ps, '部分跟踪链接未通过同平台可信只读路径校验，已跳过');
          for (var fi = 0; fi < safeFollow.length; fi++) {
            assertActive(runToken);
            if (!checkTimeBudget(ps, runToken)) return { state: 'time_budget' };
            var sub = await navigateAndReadDetail(pid, tabId, safeFollow[fi], runToken, (hop || 0) + 1);
            if (sub && sub.special) return sub;
            if (ps.status === 'failed' || ps.status === 'permission_denied' || ps.status === 'needs_login' || ps.status === 'needs_verify') {
              return { state: ps.status, special: true };
            }
          }
          return { state: 'followed' };
        }
        ps.failed++;
        addReason(ps, '详情页仍需二次跳转物流跟踪页，已超过单次跟随上限或跳转地址不可信，未读取');
        return { state: 'follow_failed' };
      }
      ps.detailsRead++;
      if (res.state === 'ambiguous') {
        ps.failed++;
        addReason(ps, '部分物流详情页含多个包裹但无法安全拆分，未合并、未入库');
        return { state: 'ambiguous' };
      }
      if (res.state === 'partial') {
        addReason(ps, '部分物流详情中的包裹未能全部拆分，已只入库可确认的单个包裹');
      }
      if (res.state !== 'ok' && res.state !== 'partial') {
        ps.failed++;
        addReason(ps, '部分物流详情页未识别到有效运单号或取件码（页面可能改版或无权限），未当作零单');
        return { state: res.state };
      }
      if (res.declaredPackages && res.packages.length < res.declaredPackages) {
        addReason(ps, '页面显示共 ' + res.declaredPackages + ' 个包裹，仅拆分读取到 ' + res.packages.length + ' 个，其余未合并');
      }
      await processBlocks(pid, res.packages, {
        source: 'detail',
        declaredPackages: res.declaredPackages || res.packages.length
      });
      return { state: 'ok' };
    }

    async function navigateAndReadDetail(pid, tabId, detailUrl, runToken, hop) {
      var ps = platforms[pid];
      assertActive(runToken);
      if (!syncCore.isDetailUrl(pid, detailUrl)) {
        ps.failed++;
        addReason(ps, '部分详情链接未通过同平台可信只读路径校验，已跳过');
        return { state: 'invalid' };
      }
      ps.phase = '读取物流详情 ' + Math.min(ps.detailsRead + 1, limits.maxDetailsPerPlatform);
      emit();
      try {
        await chromeApi.tabs.update(tabId, { url: detailUrl });
      } catch (err) {
        if (isPermissionError(err)) {
          ps.status = 'permission_denied';
          ps.phase = '无页面访问权限';
          addReason(ps, '未获得物流详情页访问授权');
          return { state: 'permission_denied', special: true };
        }
        ps.failed++;
        addReason(ps, '打开物流详情页失败，该包裹未读取');
        return { state: 'driver_error' };
      }
      var tab = null;
      try {
        tab = await waitTabReady(tabId, runToken, limits.tabLoadTimeoutMs, true);
      } catch (err) {
        if (isStopError(err)) throw err;
        ps.failed++;
        addReason(ps, '物流详情页加载超时或已关闭，该包裹未读取');
        return { state: 'timeout' };
      }
      var url = tab && typeof tab.url === 'string' ? tab.url : '';
      if (url) {
        var kind = syncCore.urlKind(pid, url);
        if (kind === 'login' || kind === 'captcha') {
          handleSpecialState(pid, { state: kind }, tabId);
          return { state: kind, special: true };
        }
        if (!syncCore.isPlatformHost(pid, url)) {
          handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
          return { state: 'unexpected_page', special: true };
        }
      }
      return readDetailOnCurrentTab(pid, tabId, runToken, hop);
    }

    async function processHrefDetail(pid, tabId, descriptor, runToken, hop) {
      return navigateAndReadDetail(pid, tabId, descriptor.detail.url, runToken, hop);
    }

    async function restoreListAfterSpa(pid, tabId, runToken, listUrl) {
      // 优先 history.back()，尽量保留同文档筛选/动态分页状态；不可用时回到内存中保存的原列表地址。
      if (driver && typeof driver.goBack === 'function') {
        try { await driver.goBack(tabId, {}); } catch (e) { /* 导航可能销毁注入环境，后续轮询标签页 */ }
        var waitMs = Math.min(2500, Math.max(60, limits.tabLoadTimeoutMs));
        var deadline = Date.now() + waitMs;
        while (true) {
          var tab = null;
          try { tab = await chromeApi.tabs.get(tabId); } catch (e) { tab = null; }
          if (!tab) return { state: 'closed' };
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
      if (nav.state === 'ok') return { state: 'ok' };
      return nav;
    }

    async function processNavigatedSpaDetail(pid, tabId, runToken, pageInfo) {
      var ps = platforms[pid];
      var readRes = await readDetailOnCurrentTab(pid, tabId, runToken, 0);
      if (readRes && readRes.special) {
        var st = readRes.state;
        return {
          stopPlatform: true,
          special: true,
          state: st,
          handedOver: st === 'login' || st === 'captcha',
          preserveTab: true
        };
      }
      var info = await inspectTabAfterError(pid, tabId, runToken);
      if (info.state === 'login' || info.state === 'captcha') {
        handleSpecialState(pid, { state: info.state }, tabId);
        return { stopPlatform: true, special: true, state: info.state, handedOver: true, preserveTab: true };
      }
      if (info.state === 'unexpected_page') {
        handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
        return { stopPlatform: true, special: true, state: 'unexpected_page', preserveTab: true };
      }
      var restored = await restoreListAfterSpa(pid, tabId, runToken, pageInfo && pageInfo.listUrl);
      if (restored.state === 'login' || restored.state === 'captcha') {
        handleSpecialState(pid, { state: restored.state }, tabId);
        return { stopPlatform: true, special: true, state: restored.state, handedOver: true, preserveTab: true };
      }
      if (restored.state === 'unexpected_page') {
        handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
        return { stopPlatform: true, special: true, state: 'unexpected_page', preserveTab: true };
      }
      if (restored.state !== 'ok') {
        addReason(ps, '动态物流详情已尝试读取，但无法恢复到原订单列表（筛选/分页未能确认），后续同页条目未读取');
        return { stopPlatform: true, restored: false };
      }
      var prep = await prepareListRobust(pid, tabId, runToken, {
        allowFilterNavigation: false,
        skipFilterNavigation: true
      });
      if (prep && (prep.state === 'login' || prep.state === 'captcha')) {
        handleSpecialState(pid, { state: prep.state }, tabId);
        return { stopPlatform: true, special: true, state: prep.state, handedOver: true, preserveTab: true };
      }
      if (prep && prep.state === 'unexpected_page') {
        handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
        return { stopPlatform: true, special: true, state: 'unexpected_page', preserveTab: true };
      }
      if (!prep || prep.state !== 'ok') {
        addReason(ps, '动态物流详情读取后列表筛选未能恢复，后续同页条目未读取');
        return { stopPlatform: true, restored: false };
      }
      if (prep.filterFound && !prep.filterApplied) {
        addReason(ps, '列表筛选未能确认恢复为待收货，仅按卡片待收货状态继续读取');
      }
      return {
        stopPlatform: false,
        resumeList: true,
        listUrl: pageInfo && pageInfo.listUrl,
        filterDeclaredCount: prep.filterDeclaredCount || 0,
        filterFound: !!prep.filterFound,
        filterApplied: !!prep.filterApplied
      };
    }

    async function processSpaCard(pid, tabId, card, runToken, pageInfo) {
      var ps = platforms[pid];
      var watcher = createChildTabWatcher(pid, tabId);
      try {
        var res = await invokeDriver(tabId, 'processSpaDetail', {
          platform: pid,
          token: card.token,
          waitMs: limits.detailWaitMs,
          clickWaitMs: limits.clickWaitMs
        }, runToken);
        if (res && res.state === 'driver_error') {
          var info = await inspectTabAfterError(pid, tabId, runToken);
          if (info.state === 'detail') {
            removeChildWatcher(watcher);
            return processNavigatedSpaDetail(pid, tabId, runToken, pageInfo || {});
          }
          if (info.state === 'login' || info.state === 'captcha') {
            removeChildWatcher(watcher);
            handleSpecialState(pid, { state: info.state }, tabId);
            return { stopPlatform: true, special: true, state: info.state, handedOver: true, preserveTab: true };
          }
          if (info.state === 'unexpected_page') {
            removeChildWatcher(watcher);
            handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
            return { stopPlatform: true, special: true, state: 'unexpected_page', preserveTab: true };
          }
          var childUse = await tryUseChildTab(pid, watcher, runToken);
          if (childUse.used) {
            if (childUse.stopPlatform) return childUse;
            return { stopPlatform: false };
          }
          ps.failed++;
          addReason(ps, '部分无链接“查看物流”动态详情点击或读取失败，已留作未完成');
          return { stopPlatform: info.state === 'tab_closed' };
        }
        if (handleSpecialState(pid, res, tabId)) {
          removeChildWatcher(watcher);
          var st = res && res.state;
          return {
            stopPlatform: true,
            special: true,
            state: st,
            handedOver: st === 'login' || st === 'captcha',
            preserveTab: st === 'unexpected_page'
          };
        }
        if (res.state === 'ok' || res.state === 'partial') {
          removeChildWatcher(watcher);
          if (res.state === 'partial') {
            addReason(ps, '部分动态详情中的包裹未能全部拆分，已只入库可确认的单个包裹');
          }
          if (res.state === 'ok' && res.declaredPackages && res.packages.length < res.declaredPackages) {
            addReason(ps, '页面显示共 ' + res.declaredPackages + ' 个包裹，仅拆分读取到 ' + res.packages.length + ' 个，其余未合并');
          }
          await processBlocks(pid, res.packages, {
            source: 'detail',
            declaredPackages: res.declaredPackages || res.packages.length
          });
          if (res.restored === false) {
            addReason(ps, '动态物流详情无法恢复到列表，已停止该平台后续读取');
            return { stopPlatform: true, restored: false };
          }
          return { stopPlatform: false };
        }
        if (res.state === 'unsupported' && res.reasonCode && NO_SPA_CLICK_REASON_CODES[res.reasonCode] &&
          watcher && !watcher.matches.length && !watcher.invalidMatch) {
          removeChildWatcher(watcher);
        } else {
          var childUse2 = await tryUseChildTab(pid, watcher, runToken);
          if (childUse2.used) {
            if (childUse2.stopPlatform) return childUse2;
            return { stopPlatform: false };
          }
        }
        if (pid === 'jd' && (res.state === 'timeout' || res.reasonCode === 'SPA_DYNAMIC_TIMEOUT' ||
          res.reasonCode === 'SPA_DETAIL_NOT_OPENED')) {
          ps.failed++;
          addReason(ps, '京东动态订单详情点击后未发生可信跳转，已停止继续模拟点击，后续订单未读取');
          return { stopPlatform: true, restored: res.restored !== false };
        }
        if (res.state === 'unsupported') {
          ps.failed++;
          addReason(ps, '部分卡片没有可信详情链接，且无 href 的“查看物流”动态详情无法确认打开/恢复，已明确留作未完成');
          return { stopPlatform: false };
        }
        if (res.state === 'ambiguous') {
          ps.failed++;
          addReason(ps, '部分详情页含多个包裹但无法安全拆分，未合并、未入库');
          if (res.restored === false) {
            addReason(ps, '动态物流详情无法恢复到列表，已停止该平台后续读取');
            return { stopPlatform: true, restored: false };
          }
          return { stopPlatform: false };
        }
        ps.failed++;
        addReason(ps, '动态查看物流详情未识别到有效运单号或取件码，未当作零单');
        if (res.restored === false) return { stopPlatform: true, restored: false };
        return { stopPlatform: false };
      } finally {
        removeChildWatcher(watcher);
      }
    }

    async function processFallbackCard(pid, card) {
      var ps = platforms[pid];
      ps.failed += 0;
      var parsedBlocks = [card.text || ''];
      var beforeParsed = ps.packagesRead;
      var res = await processBlocks(pid, parsedBlocks, { source: 'card', declaredPackages: 1 });
      if (res && (res.invalid || 0) > 0 || ps.packagesRead === beforeParsed) {
        ps.failed++;
        addReason(ps, '部分待收货卡片没有可信物流详情入口，列表文字也未能识别到有效运单号或取件码');
      } else {
        addReason(ps, '部分卡片没有可信物流详情入口，仅使用列表可见文字提取；物流节点可能不完整');
      }
    }

    function finalizePlatform(ps) {
      if (ps.parseFailures > 0) addReason(ps, ps.parseFailures + ' 个包裹无法安全解析（多个运单/取件码混排或格式无效），未自动入库');
      if (ps.missingCode > 0) addNotice(ps, ps.missingCode + ' 件已入库记录页面未提供取件码（清单中显示“暂无取件码”）');
      if (ps.missingNodes > 0) addNotice(ps, ps.missingNodes + ' 件已入库记录未解析到物流节点（清单中提示“物流节点：页面未提供”）');
      if (ps.incompleteReasons.length) {
        var readSomething = ps.packagesRead > 0 || ps.discovered > 0 || ps.detailsRead > 0;
        ps.status = readSomething ? 'partial' : 'failed';
        ps.phase = ps.status === 'partial' ? '部分完成' : '未完成';
      } else {
        ps.status = 'done';
        ps.phase = ps.discovered === 0 ? '待收货列表为空' : '已完成';
      }
      ps.finishedAt = isoNow(nowFn);
    }

    async function runPlatform(pid, runToken) {
      var ps = platforms[pid];
      var site = sites[pid];
      var tabId = null;
      var handedOver = false;
      var preserveTab = false;
      ps.startedAt = isoNow(nowFn);
      ps.startedAtMs = msNow(nowFn);
      ps.status = 'waiting';
      ps.phase = '正在打开订单列表';
      emit();
      try {
        assertActive(runToken);
        var tab;
        try {
          tab = await chromeApi.tabs.create({ url: site.startUrl, active: false });
        } catch (eCreate) {
          if (isPermissionError(eCreate)) {
            ps.status = 'permission_denied';
            ps.phase = '无页面访问权限';
            addReason(ps, '未获得' + ps.label + '页面访问授权，无法打开订单列表');
          } else {
            ps.status = 'failed';
            ps.phase = '打开页面失败';
            addReason(ps, '无法创建' + ps.label + '后台标签页，请检查浏览器窗口状态后重试');
          }
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }
        if (!tab || tab.id === undefined || tab.id === null) {
          ps.status = 'failed';
          ps.phase = '打开页面失败';
          addReason(ps, '浏览器未返回新标签页，未开始读取');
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
          ps.phase = '页面加载超时';
          addReason(ps, '订单列表页加载超时或已关闭，未读取；请检查网络后重试');
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }

        ps.phase = '等待列表渲染';
        emit();
        var prep = await prepareListRobust(pid, tabId, runToken, { allowFilterNavigation: true });
        if (prep && (prep.state === 'login' || prep.state === 'captcha' || prep.state === 'permission_denied' || prep.state === 'unexpected_page')) {
          handleSpecialState(pid, prep, tabId);
          handedOver = prep.state === 'login' || prep.state === 'captcha';
          preserveTab = prep.state === 'unexpected_page';
          return;
        }
        if (!prep || prep.state !== 'ok') {
          var prepErrInfo = await inspectTabAfterError(pid, tabId, runToken);
          if (prepErrInfo.state === 'login' || prepErrInfo.state === 'captcha' || prepErrInfo.state === 'unexpected_page') {
            handleSpecialState(pid, { state: prepErrInfo.state }, tabId);
            handedOver = prepErrInfo.state === 'login' || prepErrInfo.state === 'captcha';
            preserveTab = prepErrInfo.state === 'unexpected_page';
            return;
          }
          ps.status = 'failed';
          ps.phase = '未完成';
          addReason(ps, '订单列表未进入可读取状态，未当作零单');
          ps.finishedAt = isoNow(nowFn);
          emit();
          return;
        }

        var declaredPendingCount = typeof prep.filterDeclaredCount === 'number' ? prep.filterDeclaredCount : 0;
        function trackFilterResult(res) {
          if (!res) return;
          if (typeof res.filterDeclaredCount === 'number' && res.filterDeclaredCount > declaredPendingCount) {
            declaredPendingCount = res.filterDeclaredCount;
          }
          if (res.filterFound && !res.filterApplied) {
            addReason(ps, '待收货筛选未能确认应用，仅按卡片可见待收货状态读取，可能不完整');
          }
          if (!res.filterApplied && !res.filterFound) {
            addNotice(ps, '未找到“待收货”筛选标签，仅按卡片可见“待收货/待确认收货”状态筛选');
          }
        }
        trackFilterResult(prep);

        ps.status = 'running';
        ps.phase = '读取待收货列表';
        emit();

        var hrefCards = [];
        var fallbackCards = [];
        var processedCards = 0;
        var reachedCardLimit = false;
        var reachedPageLimit = false;
        var listEnded = false;
        var listAbortedForRestore = false;
        var seenEntries = {};
        var uniqueCardKeys = {};
        var pageNo = 1;
        var visitedUrls = {};
        var currentListUrl = await getTabUrlSafe(tabId);
        if (currentListUrl) visitedUrls[currentListUrl] = true;
        var expectNewPage = false;
        var lastPageSignature = prep.pageSignature || '';

        function entryKey(card) {
          var detail = card && card.detail ? card.detail : {};
          var base = card && card.fingerprint
            ? ('fp:' + card.fingerprint)
            : ('legacy:' + (card && card.token || '') + ':' + (detail.kind || 'none') + ':' +
              (detail.url || detail.label || '') + ':' + (card && card.text || ''));
          if (detail.kind === 'spa' || detail.kind === 'none' || !detail.kind) base += '|p' + pageNo;
          return base;
        }
        function cardKeyOf(card) {
          if (!card) return '';
          if (card.cardFingerprint) return 'cf:' + card.cardFingerprint;
          if (card.text) return 'ct:' + card.text;
          return '';
        }

        while (pageNo <= limits.maxPages) {
          assertActive(runToken);
          if (!checkTimeBudget(ps, runToken)) { listEnded = true; break; }
          var beforeScanStop = await detectScopeStop(pid, tabId);
          if (beforeScanStop) {
            handleSpecialState(pid, { state: beforeScanStop }, tabId);
            handedOver = beforeScanStop === 'login' || beforeScanStop === 'captcha';
            preserveTab = beforeScanStop === 'unexpected_page';
            return;
          }
          var scan = await invokeDriver(tabId, 'scanPage', {
            platform: pid,
            renderWaitMs: limits.renderWaitMs,
            maxScrolls: limits.maxScrolls,
            scrollWaitMs: limits.scrollWaitMs,
            requestWaitMs: limits.nextPageWaitMs
          }, runToken);
          if (scan && scan.state === 'driver_error') {
            var scanInfo = await inspectTabAfterError(pid, tabId, runToken);
            if (scanInfo.state === 'login' || scanInfo.state === 'captcha') {
              handleSpecialState(pid, { state: scanInfo.state }, tabId);
              handedOver = true;
              preserveTab = true;
              return;
            }
            if (scanInfo.state === 'unexpected_page') {
              handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
              preserveTab = true;
              return;
            }
            addReason(ps, '列表页面读取失败（页面限制或结构变化），已尝试处理先前发现的详情，后续订单未读取');
            listEnded = true;
            break;
          }
          if (handleSpecialState(pid, scan, tabId)) {
            handedOver = !!scan && (scan.state === 'login' || scan.state === 'captcha');
            preserveTab = !!scan && scan.state === 'unexpected_page';
            return;
          }
          if (!scan) {
            addReason(ps, '列表页面读取失败（页面限制或结构变化），已尝试处理先前发现的详情，后续订单未读取');
            listEnded = true;
            break;
          }
          if (scan.state === 'empty') {
            trackFilterResult(scan);
            if (declaredPendingCount > 0) {
              addReason(ps, '列表为空但页面筛选标记显示待收货(' + declaredPendingCount + ')，可能未加载完整，未当作完整成功');
            }
            ps.phase = '待收货列表为空';
            listEnded = true;
            break;
          }
          if (scan.state === 'unrecognized') {
            addReason(ps, scan.reasonCode === 'LIST_LOADING_INCOMPLETE'
              ? '订单列表仍在加载中或尚未渲染完成，未当作零单成功'
              : (scan.reasonCode === 'UNRECOGNIZED_NONEMPTY_LIST'
                ? '列表可能非空但未识别到完整订单卡，暂时无法确认数量'
                : '未识别到订单或空列表提示，暂时无法确认待收货数量'));
            listEnded = true;
            break;
          }
          if (scan.state !== 'ok') {
            addReason(ps, '列表未处于可读取状态，未当作零单');
            listEnded = true;
            break;
          }
          ps.pagesScanned = Math.max(ps.pagesScanned, pageNo);
          trackFilterResult(scan);
          if (typeof scan.pageSignature === 'string' && scan.pageSignature) lastPageSignature = scan.pageSignature;
          var newCards = Array.isArray(scan.cards) ? scan.cards : [];
          var addedEntriesThisScan = 0;
          var needRescan = false;

          for (var ci = 0; ci < newCards.length; ci++) {
            var card = newCards[ci];
            var cardKey = cardKeyOf(card);
            if (cardKey) uniqueCardKeys[cardKey] = true;
            var eKey = entryKey(card);
            if (seenEntries[eKey]) continue;
            if (processedCards >= limits.maxCardsPerPlatform) {
              reachedCardLimit = true;
              break;
            }
            processedCards++;
            seenEntries[eKey] = true;
            addedEntriesThisScan++;
            ps.discovered = Math.max(ps.discovered, Object.keys(seenEntries).length);
            var kind = card.detail && card.detail.kind ? card.detail.kind : 'none';
            if (kind === 'href') {
              hrefCards.push(card);
            } else if (kind === 'spa') {
              ps.phase = '处理无链接查看物流';
              emit();
              if (!checkTimeBudget(ps, runToken)) { listEnded = true; break; }
              var spaResult = await processSpaCard(pid, tabId, card, runToken, { listUrl: currentListUrl });
              if (spaResult.handedOver || spaResult.preserveTab || spaResult.special) {
                handedOver = !!spaResult.handedOver;
                preserveTab = !!(spaResult.preserveTab || spaResult.special);
                if (ps.status === 'needs_login' || ps.status === 'needs_verify' || ps.status === 'permission_denied') {
                  ps.finishedAt = isoNow(nowFn);
                  emit();
                  return;
                }
                if (handedTabs[pid] === tabId) {
                  ps.finishedAt = isoNow(nowFn);
                  emit();
                  return;
                }
              }
              if (spaResult.resumeList) {
                if (typeof spaResult.filterDeclaredCount === 'number' && spaResult.filterDeclaredCount > declaredPendingCount) {
                  declaredPendingCount = spaResult.filterDeclaredCount;
                }
                if (spaResult.filterFound && !spaResult.filterApplied) {
                  addReason(ps, '列表筛选未能确认恢复为待收货，仅按卡片待收货状态继续读取');
                }
                var restoredUrl = await getTabUrlSafe(tabId);
                if (restoredUrl && restoredUrl !== currentListUrl && visitedUrls[restoredUrl]) {
                  addReason(ps, '恢复列表时回到已访问页面（疑似筛选/分页循环），已停止后续读取');
                  listEnded = true;
                  listAbortedForRestore = true;
                  break;
                }
                if (restoredUrl) {
                  currentListUrl = restoredUrl;
                  visitedUrls[restoredUrl] = true;
                }
                needRescan = true;
                break;
              }
              if (spaResult.stopPlatform) {
                if (ps.status === 'needs_login' || ps.status === 'needs_verify' || ps.status === 'permission_denied') {
                  handedOver = ps.status === 'needs_login' || ps.status === 'needs_verify';
                  ps.finishedAt = isoNow(nowFn);
                  emit();
                  return;
                }
                listEnded = true;
                listAbortedForRestore = true;
                break;
              }
            } else {
              fallbackCards.push(card);
            }
          }
          emit();
          if (needRescan) {
            expectNewPage = false;
            continue;
          }
          if (reachedCardLimit) break;
          if (listAbortedForRestore) break;
          if (expectNewPage && addedEntriesThisScan === 0) {
            addReason(ps, '翻页后列表未出现新订单（疑似重复页或分页循环），后续订单未读取');
            listEnded = true;
            break;
          }
          expectNewPage = false;
          if (!scan.hasMore) { listEnded = true; break; }
          if (pageNo >= limits.maxPages) { reachedPageLimit = true; break; }
          if (!checkTimeBudget(ps, runToken)) { listEnded = true; break; }
          var beforeNextStop = await detectScopeStop(pid, tabId);
          if (beforeNextStop) {
            handleSpecialState(pid, { state: beforeNextStop }, tabId);
            handedOver = beforeNextStop === 'login' || beforeNextStop === 'captcha';
            preserveTab = beforeNextStop === 'unexpected_page';
            return;
          }
          ps.phase = '翻到下一页';
          emit();
          var beforeUrl = currentListUrl || await getTabUrlSafe(tabId);
          var beforeSig = scan.pageSignature || lastPageSignature;
          var np = await invokeDriver(tabId, 'nextPage', {
            platform: pid,
            waitMs: limits.nextPageWaitMs,
            navigationPlan: true
          }, runToken);
          if (np && (np.state === 'login' || np.state === 'captcha')) {
            handleSpecialState(pid, np, tabId);
            handedOver = true;
            preserveTab = true;
            return;
          }
          if (np && np.state === 'unexpected_page') {
            handleSpecialState(pid, np, tabId);
            preserveTab = true;
            return;
          }
          if (np && np.state === 'permission_denied') {
            handleSpecialState(pid, np, tabId);
            return;
          }
          if (np && np.state === 'navigate' && np.navigationUrl) {
            if (!syncCore.isListUrl(pid, np.navigationUrl)) {
              addReason(ps, '下一页地址未通过同平台可信只读列表校验，未点击，后续订单未读取');
              listEnded = true;
              break;
            }
            if (visitedUrls[np.navigationUrl]) {
              addReason(ps, '翻页将回到已访问页面（疑似分页循环），已停止；后续订单未读取');
              listEnded = true;
              break;
            }
            var navRes = await navigateListTo(pid, tabId, runToken, np.navigationUrl);
            if (navRes.state === 'login' || navRes.state === 'captcha') {
              handleSpecialState(pid, { state: navRes.state }, tabId);
              handedOver = true;
              preserveTab = true;
              return;
            }
            if (navRes.state === 'unexpected_page') {
              handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
              preserveTab = true;
              return;
            }
            if (navRes.state === 'permission_denied') {
              handleSpecialState(pid, navRes, tabId);
              return;
            }
            if (navRes.state !== 'ok') {
              addReason(ps, '翻页后页面加载失败或未进入可信列表，后续订单未读取');
              listEnded = true;
              break;
            }
            var newUrl = await getTabUrlSafe(tabId);
            if (newUrl) {
              if (visitedUrls[newUrl]) {
                addReason(ps, '翻页将回到已访问页面（疑似分页循环），已停止；后续订单未读取');
                listEnded = true;
                break;
              }
              visitedUrls[newUrl] = true;
              currentListUrl = newUrl;
            }
            var prepNext = await prepareListRobust(pid, tabId, runToken, {
              allowFilterNavigation: false,
              skipFilterNavigation: true
            });
            if (prepNext && (prepNext.state === 'login' || prepNext.state === 'captcha')) {
              handleSpecialState(pid, prepNext, tabId);
              handedOver = true;
              preserveTab = true;
              return;
            }
            if (prepNext && prepNext.state === 'unexpected_page') {
              handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
              preserveTab = true;
              return;
            }
            if (!prepNext || prepNext.state !== 'ok') {
              addReason(ps, '翻页后列表未进入可读取状态，后续订单未读取');
              listEnded = true;
              break;
            }
            var afterPrepUrl = await getTabUrlSafe(tabId);
            if (afterPrepUrl && afterPrepUrl !== currentListUrl) {
              if (visitedUrls[afterPrepUrl]) {
                addReason(ps, '翻页后筛选/分页回到已访问页面（疑似循环），已停止后续读取');
                listEnded = true;
                break;
              }
              visitedUrls[afterPrepUrl] = true;
              currentListUrl = afterPrepUrl;
            }
            trackFilterResult(prepNext);
            pageNo++;
            expectNewPage = true;
            lastPageSignature = beforeSig;
            continue;
          }
          if (np && np.state === 'unsafe_navigation') {
            addReason(ps, '下一页/加载更多控件跳转地址不在同平台可信只读列表范围或疑似表单提交，未点击，后续订单未读取');
            listEnded = true;
            break;
          }
          if (np && np.state === 'ok' && np.clicked && np.changed) {
            pageNo++;
            expectNewPage = true;
            lastPageSignature = beforeSig;
            continue;
          }
          if (!np || np.state === 'driver_error' || np.state === 'unexpected_page') {
            var afterInfo = await inspectTabAfterError(pid, tabId, runToken);
            if (afterInfo.state === 'login' || afterInfo.state === 'captcha') {
              handleSpecialState(pid, { state: afterInfo.state }, tabId);
              handedOver = true;
              preserveTab = true;
              return;
            }
            if (afterInfo.state === 'unexpected_page') {
              handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
              preserveTab = true;
              return;
            }
            if (afterInfo.state === 'list') {
              var afterUrl = await getTabUrlSafe(tabId);
              if (afterUrl && !syncCore.isListUrl(pid, afterUrl)) {
                addReason(ps, '翻页后进入非可信列表页面，后续订单未读取');
                listEnded = true;
                break;
              }
              if (afterUrl && afterUrl !== beforeUrl && visitedUrls[afterUrl]) {
                addReason(ps, '翻页将回到已访问页面（疑似分页循环），已停止；后续订单未读取');
                listEnded = true;
                break;
              }
              if (afterUrl) {
                visitedUrls[afterUrl] = true;
                currentListUrl = afterUrl;
              }
              // 无 href 点击可能触发整页导航并销毁注入 Promise；重注入后确认是否出现新页/新订单。
              var prepRecover = await prepareListRobust(pid, tabId, runToken, {
                allowFilterNavigation: false,
                skipFilterNavigation: true
              });
              if (prepRecover && (prepRecover.state === 'login' || prepRecover.state === 'captcha')) {
                handleSpecialState(pid, prepRecover, tabId);
                handedOver = true;
                preserveTab = true;
                return;
              }
              if (prepRecover && prepRecover.state === 'unexpected_page') {
                handleSpecialState(pid, { state: 'unexpected_page' }, tabId);
                preserveTab = true;
                return;
              }
              if (prepRecover && prepRecover.state === 'ok') {
                var afterRecoverUrl = await getTabUrlSafe(tabId);
                if (afterRecoverUrl && afterRecoverUrl !== currentListUrl) {
                  if (visitedUrls[afterRecoverUrl]) {
                    addReason(ps, '翻页后筛选/分页回到已访问页面（疑似循环），已停止后续读取');
                    listEnded = true;
                    break;
                  }
                  visitedUrls[afterRecoverUrl] = true;
                  currentListUrl = afterRecoverUrl;
                }
                trackFilterResult(prepRecover);
                pageNo++;
                expectNewPage = true;
                lastPageSignature = beforeSig;
                continue;
              }
            }
            addReason(ps, '翻页后页面状态异常或列表未更新，后续订单未读取');
            listEnded = true;
            break;
          }
          if (!np.clicked || !np.changed) {
            addReason(ps, '找到分页/加载更多控件但列表未更新，后续订单未读取');
            listEnded = true;
            break;
          }
        }

        if (reachedPageLimit) addReason(ps, '达到分页上限（' + limits.maxPages + ' 页），后续订单未读取');
        if (reachedCardLimit) addReason(ps, '达到单平台订单卡数量上限（' + limits.maxCardsPerPlatform + ' 张），剩余未扫描');

        // 即使列表中途失败，也尽量读取已发现的 href 详情（仅在标签页仍处于受权只读范围时）。
        var detailBudget = Math.min(limits.maxDetailsPerPlatform, limits.maxCardsPerPlatform);
        for (var di = 0; di < hrefCards.length; di++) {
          assertActive(runToken);
          if (!checkTimeBudget(ps, runToken)) break;
          if (ps.detailsRead >= detailBudget) {
            addReason(ps, '达到单平台详情读取上限（' + detailBudget + ' 条），剩余 ' + (hrefCards.length - di) + ' 张卡片未读取物流');
            break;
          }
          var preDetailStop = await detectScopeStop(pid, tabId);
          if (preDetailStop) {
            handleSpecialState(pid, { state: preDetailStop }, tabId);
            handedOver = preDetailStop === 'login' || preDetailStop === 'captcha';
            preserveTab = preDetailStop === 'unexpected_page';
            return;
          }
          await processHrefDetail(pid, tabId, hrefCards[di], runToken, 0);
          if (handedTabs[pid] === tabId) {
            handedOver = ps.status === 'needs_login' || ps.status === 'needs_verify';
            preserveTab = true;
            ps.finishedAt = isoNow(nowFn);
            emit();
            return;
          }
          if (ps.status === 'needs_login' || ps.status === 'needs_verify' || ps.status === 'permission_denied') {
            handedOver = ps.status === 'needs_login' || ps.status === 'needs_verify';
            ps.finishedAt = isoNow(nowFn);
            emit();
            return;
          }
          if (ps.status === 'failed') {
            ps.finishedAt = isoNow(nowFn);
            emit();
            return;
          }
          emit();
        }

        // 无可信详情入口的卡片：仅使用列表可见文字提取，明确记入未完成/提示。
        for (var fi = 0; fi < fallbackCards.length; fi++) {
          assertActive(runToken);
          if (!checkTimeBudget(ps, runToken)) break;
          await processFallbackCard(pid, fallbackCards[fi]);
          emit();
        }

        var preFinalStop = await detectScopeStop(pid, tabId);
        if (preFinalStop) {
          handleSpecialState(pid, { state: preFinalStop }, tabId);
          handedOver = preFinalStop === 'login' || preFinalStop === 'captcha';
          preserveTab = preFinalStop === 'unexpected_page';
          return;
        }

        // 完整性校验：筛选标签明确声明“待收货(N)”时，实际订单卡不足 N 且已无更多则明确报部分/缺失。
        if (declaredPendingCount > 0) {
          var foundCardCount = Object.keys(uniqueCardKeys).length;
          if (foundCardCount < declaredPendingCount) {
            addReason(ps, '页面“待收货(' + declaredPendingCount + ')”显示 ' + declaredPendingCount +
              ' 张订单卡，仅读取到 ' + foundCardCount + ' 张，可能缺失未展示的待收货订单');
          }
        }

        // 收尾时未解析但已识别到包裹的提示；缺失码/节点提示。
        finalizePlatform(ps);
        emit();
      } catch (err) {
        if (isStopError(err)) return;
        if (isBusyError(err)) return;
        ps.status = 'failed';
        ps.phase = '未完成';
        addReason(ps, '同步过程出现异常，未完成；已入库的记录不受影响');
        ps.finishedAt = isoNow(nowFn);
        emit();
      } finally {
        delete activeTabs[pid];
        if (tabId !== null && !handedOver && !preserveTab && handedTabs[pid] !== tabId) {
          await removeTabIfOwned(pid, tabId);
        }
      }
    }

    function resetPlatform(ps) {
      var fresh = initPlatform(ps.id);
      Object.keys(fresh).forEach(function (k) { ps[k] = fresh[k]; });
    }

    function markSkipped(ps) {
      resetPlatform(ps);
      ps.status = 'skipped';
      ps.phase = '未选择参与同步，已跳过';
      addNotice(ps, '已在平台设置中关闭，本次同步已跳过且未自动访问');
    }

    function resolveRunAllTargets(options) {
      var raw = null;
      if (Array.isArray(options)) raw = options;
      else if (options && typeof options === 'object' && options.platforms !== undefined) {
        raw = Array.isArray(options.platforms) ? options.platforms : [];
      }
      if (raw === null) {
        return { selected: platformIds.slice(), skipped: [] };
      }
      var selected = platformIds.filter(function (pid) { return raw.indexOf(pid) !== -1; });
      var skipped = platformIds.filter(function (pid) { return selected.indexOf(pid) === -1; });
      return { selected: selected, skipped: skipped };
    }

    function setSelectedPlatforms(selectedInput) {
      if (session.running) return snapshot();
      var snapNow = snapshot();
      if (snapNow.overall !== 'idle') return snapNow;
      var raw = Array.isArray(selectedInput) ? selectedInput : platformIds.slice();
      var selected = platformIds.filter(function (pid) { return raw.indexOf(pid) !== -1; });
      platformIds.forEach(function (pid) {
        if (selected.indexOf(pid) === -1) markSkipped(platforms[pid]);
        else resetPlatform(platforms[pid]);
      });
      emit();
      return snapshot();
    }

    async function begin(platformsToRun, mode, opts) {
      if (session.running) throw makeError('BUSY', '已有同步任务在运行');
      await acquireLock();
      session.running = true;
      session.stopRequested = false;
      session.runToken++;
      var runToken = session.runToken;
      session.startedAt = isoNow(nowFn);
      session.finishedAt = null;
      session.mode = mode;
      removeAllChildWatchers();
      platformsToRun.forEach(function (pid) { resetPlatform(platforms[pid]); });
      if (opts && Array.isArray(opts.skippedPlatforms)) {
        opts.skippedPlatforms.forEach(function (pid) {
          if (platforms[pid]) markSkipped(platforms[pid]);
        });
      }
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
          removeAllChildWatchers();
          // 如果有平台因登录/验证/权限结束但任务仍正常收尾，保留其状态。
          session.running = false;
          session.finishedAt = isoNow(nowFn);
          await releaseLock();
          emit();
        }
      }
    }

    async function runAll(options) {
      if (session.running) return { ok: false, code: 'BUSY', message: '已有同步任务在运行' };
      var targets = resolveRunAllTargets(options);
      if (!targets.selected.length) {
        return {
          ok: false,
          code: 'NO_PLATFORMS_SELECTED',
          message: '未选择任何同步平台，请先在平台设置中至少选择一个平台',
          snapshot: snapshot()
        };
      }
      try {
        await begin(targets.selected, 'all', { skippedPlatforms: targets.skipped });
        return { ok: true, snapshot: snapshot() };
      } catch (err) {
        if (isBusyError(err)) return { ok: false, code: 'BUSY', message: '另一个同步页正在运行，请切换到已打开的同步标签页' };
        return { ok: false, code: err && err.code || 'ERROR', message: '无法启动同步，请重试' };
      }
    }

    async function retryPlatform(pid) {
      if (platformIds.indexOf(pid) === -1) return { ok: false, code: 'INVALID_PLATFORM', message: '未知平台' };
      if (session.running) return { ok: false, code: 'BUSY', message: '当前有同步任务在运行，请先等待完成或停止' };
      try {
        await begin([pid], 'retry:' + pid);
        return { ok: true, snapshot: snapshot() };
      } catch (err) {
        if (isBusyError(err)) return { ok: false, code: 'BUSY', message: '另一个同步页正在运行，请先切换过去' };
        return { ok: false, code: err && err.code || 'ERROR', message: '无法重试该平台，请稍后再试' };
      }
    }

    async function stop() {
      if (!session.running) return { ok: true, snapshot: snapshot() };
      session.stopRequested = true;
      session.runToken++;
      session.running = false;
      session.finishedAt = isoNow(nowFn);
      removeAllChildWatchers();
      var tabEntries = Object.keys(activeTabs).map(function (pid) {
        return { pid: pid, tabId: activeTabs[pid] };
      });
      activeTabs = {};
      platformIds.forEach(function (pid) {
        var ps = platforms[pid];
        if (ps.status === 'waiting' || ps.status === 'running') {
          ps.status = 'stopped';
          ps.phase = '已手动停止';
          ps.finishedAt = session.finishedAt;
          addReason(ps, '已手动停止，未读完的内容未入库');
        }
      });
      emit();
      await releaseLock();
      emit();
      await Promise.all(tabEntries.map(function (e) { return removeTabIfOwned(e.pid, e.tabId); }));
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
      try { await releaseLock(); } catch (e) { /* ignore */ }
      await Promise.all(tabEntries.map(function (e) { return removeTabIfOwned(e.pid, e.tabId); }));
    }

    return {
      runAll: runAll,
      retryPlatform: retryPlatform,
      setSelectedPlatforms: setSelectedPlatforms,
      stop: stop,
      getSnapshot: snapshot,
      cleanupOnUnload: cleanupOnUnload,
      _limits: limits
    };
  }

  return {
    DEFAULT_LIMITS: DEFAULT_LIMITS,
    STATUS_TEXT: STATUS_TEXT,
    PLATFORM_LABELS: PLATFORM_LABELS,
    createEngine: createEngine,
    createChromeDriver: createChromeDriver
  };
});
