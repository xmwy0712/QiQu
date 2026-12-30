/*
 * 齐取 v2 · 三家同步控制台页面
 * 只负责：消费弹窗的自动启动标记、按站点申请权限（仅用户点击时）、驱动同步引擎、渲染分平台进度/未完成原因/重试/停止/查看清单。
 * 不读取或展示任何页面 URL、订单号、原文；不写后台常驻服务。
 */
(function () {
  'use strict';

  var core = globalThis.QiquCore;
  var syncCore = globalThis.QiquSyncCore;
  var platformSettings = globalThis.QiquPlatformSettings;
  var storage = globalThis.QiquStorage;
  var ui = globalThis.QiquUI;
  var engineLib = globalThis.QiquSyncEngine;
  var h = ui.h;

  var els = {};
  var engine = null;
  var ownerTabId = null;
  var starting = false;
  var autostartBusy = false;
  var globalMessage = '';
  var settingsReady = !platformSettings;
  var settingsError = '';
  var selectedPlatforms = platformSettings ? platformSettings.getDefaultSelectedIds(syncCore) : ['taobao', 'jd', 'pdd'];

  var OVERALL_TEXT = {
    idle: '尚未开始',
    running: '同步中',
    done: '同步完成',
    partial: '部分完成',
    failed: '未完成',
    needs_action: '需处理',
    stopped: '已停止'
  };

  var STATUS_CLASS = {
    idle: 'is-idle',
    waiting: 'is-waiting',
    running: 'is-running',
    done: 'is-done',
    partial: 'is-partial',
    failed: 'is-failed',
    needs_login: 'is-needs-login',
    needs_verify: 'is-needs-verify',
    permission_denied: 'is-permission-denied',
    stopped: 'is-stopped',
    skipped: 'is-idle is-skipped'
  };

  function cacheEls() {
    els.startBtn = document.getElementById('start-btn');
    els.stopBtn = document.getElementById('stop-btn');
    els.settingsLink = document.getElementById('settings-link');
    els.manageBtn = document.getElementById('manage-btn');
    els.overallPill = document.getElementById('overall-pill');
    els.overallMeta = document.getElementById('overall-meta');
    els.summaryCounts = document.getElementById('summary-counts');
    els.limitsHint = document.getElementById('limits-hint');
    els.globalMessage = document.getElementById('global-message');
    els.platformList = document.getElementById('platform-list');
    els.incompleteList = document.getElementById('incomplete-list');
  }

  function sessionKey(key) {
    return 'qiqu.sync.tmp.' + key;
  }

  async function sessionGet(key) {
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.get === 'function') {
      var res = await chrome.storage.session.get(key);
      return res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : undefined;
    }
    var localKey = sessionKey(key);
    var localRes = await chrome.storage.local.get(localKey);
    return localRes && Object.prototype.hasOwnProperty.call(localRes, localKey) ? localRes[localKey] : undefined;
  }

  async function sessionRemove(key) {
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.remove === 'function') {
      await chrome.storage.session.remove(key);
      return;
    }
    var localKey = sessionKey(key);
    if (chrome.storage.local.remove) await chrome.storage.local.remove(localKey);
  }

  function showGlobal(text) {
    globalMessage = text || '';
    if (!els.globalMessage) return;
    if (!globalMessage) {
      els.globalMessage.hidden = true;
      ui.clear(els.globalMessage);
      return;
    }
    els.globalMessage.textContent = globalMessage;
    els.globalMessage.hidden = false;
  }

  function clearGlobal() {
    showGlobal('');
  }

  function getCurrentTabId() {
    return new Promise(function (resolve) {
      if (!chrome.tabs || typeof chrome.tabs.getCurrent !== 'function') { resolve(null); return; }
      var maybe;
      try { maybe = chrome.tabs.getCurrent(); }
      catch (e) { resolve(null); return; }
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(function (tab) {
          resolve(tab && typeof tab.id === 'number' ? tab.id : null);
        }).catch(function () { resolve(null); });
        return;
      }
      if (maybe !== undefined) {
        resolve(maybe && typeof maybe.id === 'number' ? maybe.id : null);
        return;
      }
      try {
        chrome.tabs.getCurrent(function (tab) {
          resolve(tab && typeof tab.id === 'number' ? tab.id : null);
        });
      } catch (e2) { resolve(null); }
    });
  }

  function getAllPlatformIds() {
    if (platformSettings) return platformSettings.getPlatformIds(syncCore);
    return (syncCore && Array.isArray(syncCore.PLATFORM_IDS)) ? syncCore.PLATFORM_IDS.slice() : ['taobao', 'jd', 'pdd'];
  }

  function formatPlatformNames(ids) {
    if (platformSettings) return platformSettings.formatLabels(ids, '、');
    return (ids || []).join('、');
  }

  function getOriginsFor(ids) {
    if (platformSettings) return platformSettings.originsForPlatforms(syncCore, ids);
    return (syncCore && Array.isArray(syncCore.PERMISSION_ORIGINS)) ? syncCore.PERMISSION_ORIGINS.slice() : [];
  }

  async function refreshPlatformSettings() {
    if (!platformSettings) {
      settingsReady = true;
      settingsError = '';
      selectedPlatforms = getAllPlatformIds();
      return selectedPlatforms.slice();
    }
    try {
      var loaded = await platformSettings.loadSettings(chrome, syncCore);
      if (loaded && loaded.loadError) {
        selectedPlatforms = [];
        settingsError = '读取平台设置失败，已阻止本次同步。请重试或打开“平台设置”确认。';
      } else {
        selectedPlatforms = platformSettings.getSelectedIds(loaded, syncCore);
        settingsError = '';
      }
    } catch (e) {
      selectedPlatforms = [];
      settingsError = '读取平台设置失败，已阻止本次同步。请重试或打开“平台设置”确认。';
    }
    settingsReady = true;
    return selectedPlatforms.slice();
  }

  async function permissionsContains(platformIds) {
    if (!chrome.permissions || typeof chrome.permissions.contains !== 'function') return true;
    var origins = Array.isArray(platformIds) ? getOriginsFor(platformIds) : syncCore.PERMISSION_ORIGINS.slice();
    if (!origins.length) return false;
    try {
      return !!(await chrome.permissions.contains({ origins: origins }));
    } catch (e) {
      return false;
    }
  }

  async function startFromAutostart(flag) {
    if (!engine) return;
    var snap = engine.getSnapshot();
    if (snap.session.running) {
      showGlobal('同步正在运行，不会重复启动。');
      return;
    }
    var persisted = await refreshPlatformSettings();
    if (settingsError) {
      if (typeof engine.setSelectedPlatforms === 'function') engine.setSelectedPlatforms([]);
      showGlobal(settingsError);
      render(engine.getSnapshot());
      return;
    }
    var targetIds = persisted;
    if (flag && Array.isArray(flag.platforms)) {
      targetIds = persisted.filter(function (pid) { return flag.platforms.indexOf(pid) !== -1; });
    }
    if (!targetIds.length) {
      if (typeof engine.setSelectedPlatforms === 'function') engine.setSelectedPlatforms([]);
      showGlobal('当前未选择任何同步平台，已拦截本次同步。请先点击“平台设置”至少选择一个平台。');
      render(engine.getSnapshot());
      return;
    }
    // 弹窗只在 permissions.request 返回授权后写入 from=popup 的启动标记；
    // 其他来源（手工构造/旧标记）仍需确认权限，不触发无手势授权请求。
    var trustedPopupFlag = !!(flag && flag.from === 'popup');
    if (!trustedPopupFlag && !(await permissionsContains(targetIds))) {
      showGlobal('尚未获得所选平台（' + formatPlatformNames(targetIds) + '）的页面访问授权。请点击“开始同步”或回到扩展弹窗重新授权。');
      return;
    }
    clearGlobal();
    var res = await engine.runAll({ platforms: targetIds });
    if (!res.ok) showGlobal(res.message || '无法启动同步，请重试。');
  }

  async function consumeAutostart() {
    var keys = syncCore.SESSION_KEYS;
    var flag = await sessionGet(keys.AUTOSTART);
    if (!flag) return;
    try { await sessionRemove(keys.AUTOSTART); } catch (e) { /* ignore */ }
    await startFromAutostart(flag);
  }

  function overallMetaText(snap) {
    if (snap.session.running) return '同步进行中，可关闭弹窗；请保持本标签页打开。';
    if (snap.session.finishedAt) {
      var skippedCount = snap.summary && snap.summary.skippedPlatforms ? snap.summary.skippedPlatforms : 0;
      var modeText = snap.session.mode === 'all'
        ? (skippedCount ? ('已选平台同步 · 跳过 ' + skippedCount + ' 家') : '三家同步')
        : (snap.session.mode && snap.session.mode.indexOf('retry:') === 0 ? '单平台重试' : '');
      return '本次结束 ' + ui.formatUpdatedAt(snap.session.finishedAt) + '（北京时间）' + (modeText ? ' · ' + modeText : '');
    }
    if (settingsError) return settingsError;
    if (!selectedPlatforms.length) return '当前未选择任何同步平台，请先前往“平台设置”至少开启一个平台。';
    var skipped = getAllPlatformIds().filter(function (pid) { return selectedPlatforms.indexOf(pid) === -1; });
    if (skipped.length) {
      return '当前已选：' + formatPlatformNames(selectedPlatforms) + '；未选平台（' + formatPlatformNames(skipped) + '）将跳过且不自动访问。';
    }
    return '点击弹窗“一键同步三家”后会自动开始。';
  }

  function addCountChips(container, items) {
    items.forEach(function (item) {
      if (!item) return;
      container.appendChild(h('span', { class: 'count-chip' + (item.cls ? ' ' + item.cls : '') },
        item.label + ' ',
        h('strong', {}, String(item.value))
      ));
    });
  }

  function makeNoteBlock(title, items, cls) {
    var block = h('div', { class: 'note-block ' + cls });
    block.appendChild(h('div', { class: 'note-block-title' }, title));
    var ul = h('ul', {});
    items.forEach(function (msg) { ul.appendChild(h('li', {}, msg)); });
    block.appendChild(ul);
    return block;
  }

  function retryLabel(p) {
    if (p.status === 'needs_login') return '登录后重试';
    if (p.status === 'needs_verify') return '验证后重试';
    if (p.status === 'permission_denied') return '重新授权并重试';
    if (p.status === 'skipped') return '仅本次手动同步';
    if (p.status === 'done') return '再次同步';
    return '重试该平台';
  }

  async function onRetryClick(pid, status) {
    if (!engine || engine.getSnapshot().session.running) return;
    if (status === 'permission_denied' || status === 'skipped') {
      if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
        showGlobal('当前浏览器不支持重新申请站点授权。');
        return;
      }
      var pidOrigins = getOriginsFor([pid]);
      if (!pidOrigins.length) {
        showGlobal('无法确定该平台所需的站点权限，未发起重试。');
        return;
      }
      var req;
      try {
        // 用户点击手势内仅申请当前单平台权限，绝不扩大到其他未选平台。
        req = chrome.permissions.request({ origins: pidOrigins });
      } catch (e) {
        showGlobal('无法请求站点授权，请重试。');
        return;
      }
      try {
        var granted = await req;
        if (!granted) {
          showGlobal('未授予' + formatPlatformNames([pid]) + '页面访问权限，无法重试该平台。');
          return;
        }
      } catch (e2) {
        showGlobal('请求站点授权失败，请重试。');
        return;
      }
    }
    clearGlobal();
    var res = await engine.retryPlatform(pid);
    if (!res.ok) showGlobal(res.message || '无法开始重试，请稍后再试。');
  }

  function buildPlatformCard(p, snap) {
    var running = snap.session.running;
    var cls = STATUS_CLASS[p.status] || 'is-idle';
    var card = h('article', { class: 'platform-card ' + cls, dataset: { platform: p.id, status: p.status } });

    var head = h('div', { class: 'platform-head' },
      h('h3', { class: 'platform-title' }, p.label),
      h('span', { class: 'status-pill ' + cls }, p.statusText),
      h('span', { class: 'platform-phase' }, p.phase)
    );

    var body = h('div', { class: 'platform-body' });
    body.appendChild(h('div', { class: 'progress-track', role: 'progressbar', 'aria-label': p.label + '同步进度' },
      h('div', { class: 'progress-fill' })
    ));

    var counts = h('div', { class: 'platform-counts' },
      h('span', {}, '列表卡 ', h('strong', {}, String(p.discovered))),
      h('span', {}, '翻页 ', h('strong', {}, String(p.pagesScanned))),
      h('span', {}, '详情 ', h('strong', {}, String(p.detailsRead))),
      h('span', {}, '包裹已读 ', h('strong', {}, String(p.packagesRead))),
      h('span', {}, '新增 ', h('strong', {}, String(p.added))),
      h('span', {}, '更新 ', h('strong', {}, String(p.updated))),
      h('span', {}, '未变化 ', h('strong', {}, String(p.unchanged))),
      h('span', {}, '缺码 ', h('strong', {}, String(p.missingCode))),
      h('span', {}, '失败 ', h('strong', {}, String(p.failed)))
    );
    body.appendChild(counts);

    var notes = h('div', { class: 'platform-notes' });
    if (p.incompleteReasons && p.incompleteReasons.length) {
      notes.appendChild(makeNoteBlock('未完成原因', p.incompleteReasons, 'is-reason'));
    }
    if (p.notices && p.notices.length) {
      notes.appendChild(makeNoteBlock('提示', p.notices, 'is-notice'));
    }
    if (notes.childNodes.length) body.appendChild(notes);

    if (!running && p.status !== 'idle') {
      var actions = h('div', { class: 'platform-actions' });
      if (p.status !== 'skipped' || snap.overall !== 'idle') {
        var retryBtn = h('button', {
          class: 'btn btn-secondary btn-small platform-retry-btn',
          type: 'button',
          dataset: { action: 'retry', platform: p.id }
        }, retryLabel(p));
        retryBtn.addEventListener('click', function () { onRetryClick(p.id, p.status); });
        actions.appendChild(retryBtn);
      }
      if (p.status === 'skipped') {
        var settingsLink = h('a', {
          class: 'btn btn-ghost btn-small',
          href: 'settings.html',
          target: '_blank',
          rel: 'noopener noreferrer'
        }, '前往平台设置');
        settingsLink.addEventListener('click', onSettingsLinkClick);
        actions.appendChild(settingsLink);
      }
      if (actions.childNodes.length) body.appendChild(actions);
    }

    card.appendChild(head);
    card.appendChild(body);
    return card;
  }

  function renderIncomplete(snap) {
    ui.clear(els.incompleteList);
    var withReasons = snap.platforms.filter(function (p) { return p.incompleteReasons && p.incompleteReasons.length; });
    if (!withReasons.length) {
      var msg = snap.overall === 'idle'
        ? '尚未开始同步。'
        : (snap.session.running ? '同步进行中；各平台已发现的未完成原因会先显示在对应平台卡片中。' : '本次没有未完成原因。');
      els.incompleteList.appendChild(h('p', { class: 'hint' }, msg));
      return;
    }
    withReasons.forEach(function (p) {
      var block = h('div', { class: 'incomplete-platform' });
      block.appendChild(h('strong', {}, p.label + '（' + p.statusText + '）'));
      var ul = h('ul', {});
      p.incompleteReasons.forEach(function (reason) { ul.appendChild(h('li', {}, reason)); });
      block.appendChild(ul);
      els.incompleteList.appendChild(block);
    });
  }

  function render(snap) {
    if (!snap) return;
    var running = !!snap.session.running;
    els.overallPill.textContent = OVERALL_TEXT[snap.overall] || snap.overall;
    els.overallPill.className = 'overall-pill is-' + String(snap.overall || 'idle').replace(/_/g, '-');
    els.overallMeta.textContent = overallMetaText(snap);

    var allCount = getAllPlatformIds().length;
    els.stopBtn.disabled = !running;
    els.startBtn.textContent = !selectedPlatforms.length
      ? '请先选择同步平台'
      : (selectedPlatforms.length === allCount ? '开始同步三家' : ('开始同步已选（' + selectedPlatforms.length + ' 家）'));
    els.startBtn.hidden = !(snap.overall === 'idle' && !running);
    els.startBtn.disabled = starting || running || !settingsReady;

    ui.clear(els.summaryCounts);
    addCountChips(els.summaryCounts, [
      { label: '订单卡', value: snap.summary.discovered },
      { label: '包裹已读', value: snap.summary.packagesRead },
      { label: '物流详情', value: snap.summary.detailsRead },
      { label: '新增', value: snap.summary.added, cls: 'is-accent' },
      { label: '更新', value: snap.summary.updated, cls: 'is-accent' },
      { label: '缺码', value: snap.summary.missingCode, cls: snap.summary.missingCode ? 'is-warn' : '' },
      { label: '未完成平台', value: snap.summary.incompletePlatforms, cls: snap.summary.incompletePlatforms ? 'is-warn' : '' },
      snap.summary.skippedPlatforms ? { label: '已跳过', value: snap.summary.skippedPlatforms } : null
    ]);

    var limits = snap.limits || {};
    els.limitsHint.textContent = '读取上限：每站最多 ' + limits.maxCardsPerPlatform + ' 张订单卡、' +
      limits.maxPages + ' 页、' + limits.maxDetailsPerPlatform + ' 条物流详情、' +
      Math.round((limits.platformTimeBudgetMs || 0) / 1000) + ' 秒；超限或页面异常会明确记为未完成。';

    ui.clear(els.platformList);
    snap.platforms.forEach(function (p) {
      els.platformList.appendChild(buildPlatformCard(p, snap));
    });
    renderIncomplete(snap);

    if (!globalMessage) els.globalMessage.hidden = true;
    else {
      els.globalMessage.textContent = globalMessage;
      els.globalMessage.hidden = false;
    }
  }

  async function onStartClick() {
    if (starting || !engine) return;
    if (engine.getSnapshot().session.running) return;
    if (!settingsReady) {
      showGlobal('正在读取平台设置，请稍后再试。');
      return;
    }
    if (settingsError) {
      showGlobal(settingsError);
      return;
    }
    var selected = selectedPlatforms.slice();
    if (!selected.length) {
      showGlobal('当前未选择任何同步平台，无法启动同步。请先点击“平台设置”至少选择一个平台。');
      return;
    }
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      showGlobal('当前浏览器不支持按站点授权，无法启动同步。');
      return;
    }
    var origins = getOriginsFor(selected);
    if (!origins.length) {
      showGlobal('无法匹配所选平台的站点授权范围，未启动同步。');
      return;
    }
    var requestPromise;
    try {
      // 必须在点击手势内同步发起，且只申请已选平台所需权限。
      requestPromise = chrome.permissions.request({ origins: origins });
    } catch (e) {
      showGlobal('无法请求站点授权，请重试。');
      return;
    }
    starting = true;
    els.startBtn.disabled = true;
    try {
      var granted = await requestPromise;
      if (!granted) {
        showGlobal('未授予所选平台（' + formatPlatformNames(selected) + '）页面访问权限，未启动同步。');
        return;
      }
      var persisted = await refreshPlatformSettings();
      if (settingsError) {
        if (typeof engine.setSelectedPlatforms === 'function') engine.setSelectedPlatforms([]);
        showGlobal(settingsError);
        return;
      }
      var effectiveSelected = selected.filter(function (pid) { return persisted.indexOf(pid) !== -1; });
      if (!effectiveSelected.length) {
        if (typeof engine.setSelectedPlatforms === 'function') engine.setSelectedPlatforms([]);
        showGlobal('当前未选择任何同步平台，已拦截同步启动。请先点击“平台设置”至少选择一个平台。');
        return;
      }
      clearGlobal();
      var res = await engine.runAll({ platforms: effectiveSelected });
      if (!res.ok) showGlobal(res.message || '无法启动同步，请重试。');
    } catch (err) {
      showGlobal('启动同步失败，请重试。');
    } finally {
      starting = false;
      render(engine.getSnapshot());
    }
  }

  async function onSettingsLinkClick(event) {
    if (!chrome.tabs || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') return;
    event.preventDefault();
    var url = chrome.runtime.getURL('settings.html');
    try {
      if (typeof chrome.tabs.query === 'function') {
        var tabs = await chrome.tabs.query({ url: url });
        if (tabs && tabs.length && typeof tabs[0].id === 'number') {
          await chrome.tabs.update(tabs[0].id, { active: true });
          if (tabs[0].windowId !== undefined && chrome.windows && typeof chrome.windows.update === 'function') {
            await chrome.windows.update(tabs[0].windowId, { focused: true });
          }
          return;
        }
      }
      await chrome.tabs.create({ url: url, active: true });
    } catch (e) {
      ui.showToast('无法打开平台设置页，请重试', { error: true });
    }
  }

  async function onStopClick() {
    if (!engine) return;
    els.stopBtn.disabled = true;
    var res = await engine.stop();
    if (res && res.ok) ui.showToast('已停止同步，已读取的结果保留在清单');
    render(engine.getSnapshot());
  }

  async function onManageClick() {
    var ok = await ui.openManager();
    if (!ok) ui.showToast('无法打开清单页，请重试', { error: true });
  }

  function subscribeStorage() {
    if (!(chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function')) return;
    var keys = syncCore.SESSION_KEYS;
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName !== 'session' && areaName !== 'local') return;
      if (areaName === 'local' && platformSettings && changes[platformSettings.STORAGE_KEY]) {
        var next = platformSettings.normalizeSettings(changes[platformSettings.STORAGE_KEY].newValue, syncCore);
        selectedPlatforms = platformSettings.getSelectedIds(next, syncCore);
        settingsError = '';
        settingsReady = true;
        if (engine) {
          var snapNow = engine.getSnapshot();
          if (!snapNow.session.running && snapNow.overall === 'idle' && typeof engine.setSelectedPlatforms === 'function') {
            engine.setSelectedPlatforms(selectedPlatforms);
          }
          if (selectedPlatforms.length && (globalMessage.indexOf('未选择任何同步平台') !== -1 || globalMessage.indexOf('读取平台设置失败') !== -1)) clearGlobal();
          render(engine.getSnapshot());
        }
      }
      var change = changes[keys.AUTOSTART] || changes[sessionKey(keys.AUTOSTART)];
      if (!change || !change.newValue) return;
      if (autostartBusy) return;
      autostartBusy = true;
      consumeAutostart().catch(function () { /* ignore */ }).then(function () {
        autostartBusy = false;
      });
    });
  }

  function bindEvents() {
    els.startBtn.addEventListener('click', onStartClick);
    els.stopBtn.addEventListener('click', onStopClick);
    if (els.settingsLink) els.settingsLink.addEventListener('click', onSettingsLinkClick);
    els.manageBtn.addEventListener('click', onManageClick);
    if (typeof window.addEventListener === 'function') {
      // 弹窗聚焦已打开的同步页时，storage.onChanged 之外的兜底检查。
      window.addEventListener('focus', function () {
        if (autostartBusy) return;
        autostartBusy = true;
        consumeAutostart().catch(function () { /* ignore */ }).then(function () {
          autostartBusy = false;
        });
      });
      window.addEventListener('pagehide', function () {
        if (engine && typeof engine.cleanupOnUnload === 'function') {
          try { engine.cleanupOnUnload(); } catch (e) { /* ignore */ }
        }
        try {
          var keys = syncCore.SESSION_KEYS;
          if (ownerTabId !== null) {
            sessionGet(keys.TAB).then(function (stored) {
              if (stored && stored.id === ownerTabId) return sessionRemove(keys.TAB);
              return null;
            }).catch(function () {});
          }
        } catch (e2) { /* ignore */ }
      });
    }
  }

  async function init() {
    cacheEls();
    bindEvents();
    subscribeStorage();
    if (!engineLib || !syncCore || !core || !storage || !ui) {
      showGlobal('同步页面脚本未完整加载，请重新打开扩展。');
      return;
    }
    ownerTabId = await getCurrentTabId();
    await refreshPlatformSettings();
    var limits = (typeof window !== 'undefined' && window.__QIQU_LIMITS__) ? window.__QIQU_LIMITS__ : undefined;
    engine = engineLib.createEngine({
      chromeApi: chrome,
      core: core,
      storage: storage,
      driver: engineLib.createChromeDriver(chrome),
      ownerTabId: ownerTabId,
      limits: limits,
      onUpdate: render
    });
    if (selectedPlatforms.length < getAllPlatformIds().length && typeof engine.setSelectedPlatforms === 'function') {
      engine.setSelectedPlatforms(selectedPlatforms);
    }
    if (settingsError) showGlobal(settingsError);
    render(engine.getSnapshot());
    await consumeAutostart();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  // 仅暴露只读调试句柄，便于离线合成测试；不暴露任何页面数据或 URL。
  globalThis.__QiquSyncApp = {
    getSnapshot: function () { return engine ? engine.getSnapshot() : null; }
  };
})();
