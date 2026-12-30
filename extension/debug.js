/*
 * 齐取 v2 · 历史订单调试页面
 * 只在独立标签页内存展示历史订单调试结果；不读取、写入或清理正式清单，不保存任何订单内容。
 */
(function () {
  'use strict';

  var core = globalThis.QiquCore;
  var syncCore = globalThis.QiquSyncCore;
  var debugCore = globalThis.QiquDebugCore;
  var ui = globalThis.QiquUI;
  var engineLib = globalThis.QiquDebugEngine;
  var syncEngineLib = globalThis.QiquSyncEngine;
  var h = ui ? ui.h : null;

  var els = {};
  var engine = null;
  var ownerTabId = null;
  var starting = false;
  var autostartBusy = false;
  var globalMessage = '';

  var OVERALL_TEXT = {
    idle: '尚未开始',
    running: '读取中',
    done: '读取完成',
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
    stopped: 'is-stopped'
  };

  function cacheEls() {
    els.startBtn = document.getElementById('start-btn');
    els.stopBtn = document.getElementById('stop-btn');
    els.copyReportBtn = document.getElementById('copy-report-btn');
    els.overallPill = document.getElementById('overall-pill');
    els.overallMeta = document.getElementById('overall-meta');
    els.summaryCounts = document.getElementById('summary-counts');
    els.limitsHint = document.getElementById('limits-hint');
    els.globalMessage = document.getElementById('global-message');
    els.platformList = document.getElementById('platform-list');
    els.incompleteList = document.getElementById('incomplete-list');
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

  function hasSessionStorage() {
    return !!(chrome.storage && chrome.storage.session &&
      typeof chrome.storage.session.get === 'function' &&
      typeof chrome.storage.session.remove === 'function');
  }

  async function sessionGet(key) {
    if (!hasSessionStorage()) return undefined;
    var res = await chrome.storage.session.get(key);
    return res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : undefined;
  }

  async function sessionRemove(key) {
    if (!hasSessionStorage() || typeof chrome.storage.session.remove !== 'function') return;
    await chrome.storage.session.remove(key);
  }

  async function permissionsContains() {
    if (!chrome.permissions || typeof chrome.permissions.contains !== 'function') return true;
    try {
      return !!(await chrome.permissions.contains({ origins: syncCore.PERMISSION_ORIGINS.slice() }));
    } catch (e) {
      return false;
    }
  }

  function hasQueryAutostart() {
    try {
      var href = (window.location && window.location.href) || '';
      return new URL(href).searchParams.get('autostart') === '1';
    } catch (e) {
      return false;
    }
  }

  async function consumeAutostart() {
    if (!engine || autostartBusy) return;
    autostartBusy = true;
    try {
      var keys = debugCore.SESSION_KEYS;
      var flag = await sessionGet(keys.AUTOSTART);
      if (flag) {
        try { await sessionRemove(keys.AUTOSTART); } catch (e) { /* ignore */ }
      }
      var queryAuto = hasQueryAutostart();
      if (!flag && !queryAuto) return;
      if (engine.getSnapshot().session.running) return;
      var trustedPopupFlag = !!(flag && flag.from === 'popup');
      if (!trustedPopupFlag) {
        if (!(await permissionsContains())) {
          showGlobal('尚未获得三个购物站点的页面访问授权。请点击本页“开始调试读取”或回到弹窗重新授权。');
          return;
        }
      }
      clearGlobal();
      var res = await engine.runAll();
      if (!res.ok) showGlobal(res.message || '无法启动调试读取，请重试。');
    } finally {
      autostartBusy = false;
    }
  }

  function overallMetaText(snap) {
    if (snap.session.running) return '正在读取历史订单；每家最多 5 笔，请保持本页打开。';
    if (snap.session.finishedAt) {
      var modeText = snap.session.mode === 'debug:all'
        ? '三家调试读取'
        : (snap.session.mode && snap.session.mode.indexOf('debug:retry:') === 0 ? '单平台调试重试' : '');
      return '本次结束 ' + ui.formatUpdatedAt(snap.session.finishedAt) + '（北京时间）' + (modeText ? ' · ' + modeText : '');
    }
    return '点击弹窗“调试模式 · 每家最近5笔”后会自动开始，也可点击本页“开始调试读取”。';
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
    if (p.status === 'done') return '再读一次';
    return '重试该平台';
  }

  async function onRetryClick(pid, status) {
    if (!engine || engine.getSnapshot().session.running) return;
    if (status === 'permission_denied') {
      if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
        showGlobal('当前浏览器不支持重新申请站点授权。');
        return;
      }
      var req;
      try {
        req = chrome.permissions.request({ origins: syncCore.PERMISSION_ORIGINS.slice() });
      } catch (e) {
        showGlobal('无法请求站点授权，请重试。');
        return;
      }
      try {
        var granted = await req;
        if (!granted) {
          showGlobal('未授予站点访问权限，无法重试该平台。');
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

  function makeField(label, value) {
    return h('div', { class: 'debug-field' },
      h('span', { class: 'debug-label' }, label),
      h('span', { class: 'debug-value' }, String(value || '—'))
    );
  }

  function buildPackageNode(pkg, order, platformId) {
    var pkgNode = h('section', {
      class: 'debug-package',
      dataset: { state: pkg.state, packageIndex: String(pkg.packageIndex) }
    });
    pkgNode.appendChild(h('div', { class: 'debug-package-head' },
      h('span', { class: 'debug-package-title' }, '包裹 ' + pkg.packageIndex + '/' + order.packageCount),
      h('span', { class: 'debug-package-state is-' + String(pkg.state || 'no_logistics').replace(/_/g, '-') }, pkg.stateLabel)
    ));
    pkgNode.appendChild(makeField('快递公司', pkg.carrier));
    pkgNode.appendChild(makeField('物流节点', pkg.latestNode + (pkg.latestNodeTime ? ' · ' + pkg.latestNodeTime : '')));
    pkgNode.appendChild(makeField('取件位置', pkg.pickupPoint));
    if (pkg.failureReason) {
      pkgNode.appendChild(makeField('失败原因', (pkg.failureReasonLabel || '详情读取失败') + '（' + pkg.failureReason + '）'));
    }

    var codeWrap = h('div', { class: 'debug-value debug-code-value-wrap' });
    if (pkg.hasPickupCode) {
      var masked = pkg.codeMasked || debugCore.MASKED_CODE;
      var codeText = h('span', { class: 'debug-code-text', dataset: { masked: 'true' } }, masked);
      var toggleBtn = h('button', {
        class: 'btn btn-secondary btn-small debug-code-toggle',
        type: 'button',
        dataset: { action: 'toggle-code', codeId: pkg.codeId },
        aria: { label: '显示历史取件码' }
      }, '显示');
      var revealed = false;
      toggleBtn.addEventListener('click', function () {
        if (revealed) {
          codeText.textContent = masked;
          codeText.dataset.masked = 'true';
          toggleBtn.textContent = '显示';
          toggleBtn.setAttribute('aria-label', '显示历史取件码');
          revealed = false;
          return;
        }
        var actual = engine ? engine.getPickupCode(pkg.codeId) : '';
        if (!actual) {
          ui.showToast('历史取件码已刷新，请重试', { error: true });
          return;
        }
        codeText.textContent = actual;
        codeText.dataset.masked = 'false';
        toggleBtn.textContent = '隐藏';
        toggleBtn.setAttribute('aria-label', '隐藏历史取件码');
        revealed = true;
      });
      codeWrap.appendChild(codeText);
      codeWrap.appendChild(toggleBtn);
      codeWrap.appendChild(h('span', { class: 'debug-code-warning' }, pkg.historicalCodeWarning || '历史取件码仅作记录，不可用于取件'));
    } else {
      var missingLabel = pkg.state === 'no_logistics'
        ? '失败占位 · 无物流信息'
        : (pkg.state === 'recognition_failed'
          ? '失败占位 · 详情识别失败'
          : (pkg.state === 'trace_only' ? '仅轨迹 · 无取件码（未识别可用运单号）' : '无取件码'));
      codeWrap.appendChild(h('span', { class: 'debug-code-missing' }, missingLabel));
    }
    var codeField = h('div', { class: 'debug-field debug-code-field' },
      h('span', { class: 'debug-label' }, '取件码'),
      codeWrap
    );
    pkgNode.appendChild(codeField);
    pkgNode.dataset.platform = platformId;
    return pkgNode;
  }

  function buildOrderNode(order, platformId) {
    var node = h('article', {
      class: 'debug-order-card',
      dataset: { platform: platformId, orderIndex: String(order.index), orderStatus: order.orderStatus }
    });
    node.appendChild(h('div', { class: 'debug-order-head' },
      h('strong', { class: 'debug-order-title' }, '订单 ' + order.index),
      h('span', { class: 'status-pill debug-order-status' }, order.statusLabel),
      h('span', { class: 'debug-order-note' }, '历史记录 · 仅本页内存')
    ));
    var packagesWrap = h('div', { class: 'debug-packages' });
    order.packages.forEach(function (pkg) {
      packagesWrap.appendChild(buildPackageNode(pkg, order, platformId));
    });
    node.appendChild(packagesWrap);
    return node;
  }

  function emptyOrdersMessage(p, snap) {
    if (p.status === 'idle') return '尚未读取。';
    if (p.status === 'needs_login') return '需要先完成登录，登录后点下方“登录后重试”。';
    if (p.status === 'needs_verify') return '需要先完成人机验证，验证后点下方“验证后重试”。';
    if (p.status === 'permission_denied') return '缺少页面访问授权，请点下方“重新授权并重试”。';
    if (p.status === 'running' || p.status === 'waiting') return '正在读取全部订单，尚未选中符合条件的订单。';
    if (p.status === 'stopped') return '已停止，未保留可展示的历史订单。';
    if (p.status === 'failed') return '该平台未完成，未找到可展示的历史订单。';
    return '没有找到符合条件的历史实物订单（0/' + snap.maxOrdersPerPlatform + ' 笔）。';
  }

  function diagnosticSummaryLines(p) {
    function n(value) {
      var num = Number(value);
      return String(isFinite(num) && num >= 0 ? Math.floor(num) : 0);
    }
    return [
      '候选来源：入口还原 ' + n(p.cardSourceControl) + ' · 明确订单卡 ' + n(p.cardSourceExplicit) + ' · 通用识别 ' + n(p.cardSourceGeneric),
      '排除分项：取消 ' + n(p.excludedCancelled) + ' · 关闭 ' + n(p.excludedClosed) + ' · 未付款 ' + n(p.excludedUnpaid) +
        ' · 待发货 ' + n(p.excludedUnshipped) + ' · 待收货 ' + n(p.excludedPendingReceipt) + ' · 虚拟 ' + n(p.excludedVirtual) +
        ' · 无历史信号 ' + n(p.excludedNoHistorySignal),
      '安全入口：链接 ' + n(p.entryHref) + ' · 动态控件 ' + n(p.entrySpa) + ' · 无入口卡 ' + n(p.entryNone),
      '翻页控件：下一页 ' + n(p.paginationNextPresent) + ' · 可用 ' + n(p.paginationNextEnabled) +
        ' · 禁用 ' + n(p.paginationNextDisabled) + ' · 异常 ' + n(p.paginationNextUnsafe) + ' · 末页 ' + n(p.paginationLastPage),
      '页面错误阶段：打开 ' + n(p.errorStageOpen) + ' · 列表 ' + n(p.errorStageList) + ' · 翻页 ' + n(p.errorStagePagination) +
        ' · 详情 ' + n(p.errorStageDetail) + ' · 回列表 ' + n(p.errorStageReturnList),
      '无物流细分：详情未识别 ' + n(p.noLogisticsDetailUnrecognized) + ' · 无入口 ' + n(p.noLogisticsNoEntry),
      '列表可见信号：查看物流控件 ' + n(p.listViewLogisticsControls) + ' · 完成状态 ' + n(p.listCompletedSignal) +
        ' · 价格信号 ' + n(p.listPriceSignal) + ' · 匹配入口 ' + n(p.listMatchedControls) +
        ' · 候选剔除 ' + n(p.listCandidateRejected) + ' · 短卡 ' + n(p.listShortCards) +
        ' · 重复文本卡 ' + n(p.listDuplicateTextCards) + ' · iframe ' + n(p.listVisibleIframes) + ' · 空壳 ' + n(p.listShellSignal),
      '详情阶段：可信订单页 ' + n(p.detailTrustedOrderPage) + ' · 可信物流页 ' + n(p.detailTrustedLogisticsPage) +
        ' · 点击尝试 ' + n(p.detailClickAttempts) + ' · 未打开 ' + n(p.detailNotOpened) +
        ' · 动态超时 ' + n(p.detailDynamicTimeout) + ' · 弹层 ' + n(p.detailOverlay) +
        ' · 跟随链接 ' + n(p.detailFollowLinks) + ' · 空壳 ' + n(p.detailEmptyShell) + ' · iframe ' + n(p.detailVisibleIframes),
      '原因计数：没找准控件 ' + n(p.reasonControlMiss) + ' · 点击无跳转 ' + n(p.reasonClickNoNav) +
        ' · 菜单找不到 ' + n(p.reasonMenuNotFound) + ' · 菜单未通过校验 ' + n(p.reasonMenuRejected) +
        ' · 未匹配新页 ' + n(p.reasonNewPageMismatch),
      '京东摘要入口：物流摘要 ' + n(p.jdSummaryEntriesSelected) + ' · 普通详情 ' + n(p.jdOrderDetailEntriesSelected) +
        ' · 摘要文本找到 ' + n(p.jdSummaryTextFound) + ' · 摘要图标找到 ' + n(p.jdSummaryIconFound) +
        ' · 新标签出现 ' + n(p.jdSummaryNewTabSeen),
      '京东摘要未启用：无图标 ' + n(p.jdSummaryRejectNoIcon) + ' · 多图 ' + n(p.jdSummaryRejectMultiImage) +
        ' · 不可点 ' + n(p.jdSummaryRejectNotClickable) + ' · 不安全 ' + n(p.jdSummaryRejectUnsafe) +
        ' · 无独立订单详情 ' + n(p.jdSummaryRejectNoOrderDetail) + ' · 歧义 ' + n(p.jdSummaryRejectAmbiguous) +
        ' · 摘要直链 ' + n(p.jdSummaryHrefFound) + ' · 显式可点 ' + n(p.jdSummaryExplicitClick) +
        ' · 卡含详情链 ' + n(p.jdSummaryCardHasAnchor) +
        ' · 含details链 ' + n(p.jdSummaryCardDetailsAnchor) +
        ' · 详情按钮链 ' + n(p.jdSummaryOrderDetailAnchor) +
        ' · 点后DOM变化 ' + n(p.jdSummaryClickDomChanged),
      '详情失败原因：明确无物流 ' + n(p.detailFailureExplicitNoLogistics) + ' · 空壳 ' + n(p.detailFailureEmptyShell) +
        ' · 无标识 ' + n(p.detailFailureNoIdentifier) + ' · 多包裹歧义 ' + n(p.detailFailureAmbiguous) +
        ' · 超时 ' + n(p.detailFailureTimeout) + ' · 不安全入口 ' + n(p.detailFailureUnsafe) +
        ' · 页面读取失败 ' + n(p.detailFailureDriverError) + ' · 无入口 ' + n(p.detailFailureNoEntry) +
        ' · 其他 ' + n(p.detailFailureOther),
      '详情识别：运单标签 ' + n(p.detailWaybillLabelHits) + ' · 取件码标签 ' + n(p.detailPickupLabelHits) +
        ' · 运单识别 ' + n(p.detailWaybillRecognized) + ' · 取件码识别 ' + n(p.detailPickupRecognized) +
        ' · 轨迹节点 ' + n(p.detailTraceEvents) + ' · 仅轨迹 ' + n(p.traceOnlyPackages) +
        ' · 歧义 ' + n(p.detailAmbiguous) + ' · 解析失败 ' + n(p.detailParseFailed) +
        ' · 有效包裹 ' + n(p.validLogisticsPackages) + ' · 失败占位 ' + n(p.placeholderPackages)
    ];
  }

  function buildPlatformCard(p, snap) {
    var running = snap.session.running;
    var cls = STATUS_CLASS[p.status] || 'is-idle';
    var card = h('article', {
      class: 'platform-card debug-platform-card ' + cls,
      dataset: { platform: p.id, status: p.status, phaseCode: p.phaseCode }
    });

    var head = h('div', { class: 'platform-head' },
      h('h3', { class: 'platform-title' }, p.label),
      h('span', { class: 'status-pill ' + cls }, p.statusText),
      h('span', { class: 'platform-phase' }, p.phase)
    );

    var body = h('div', { class: 'platform-body' });
    body.appendChild(h('div', { class: 'progress-track', role: 'progressbar', 'aria-label': p.label + '调试读取进度' },
      h('div', { class: 'progress-fill' })
    ));

    var counts = h('div', { class: 'platform-counts debug-platform-counts' },
      h('span', {}, '选中订单 ', h('strong', {}, String(p.selectedOrders) + '/' + snap.maxOrdersPerPlatform)),
      h('span', {}, '读取页面 ', h('strong', {}, String(p.pagesScanned))),
      h('span', {}, '详情点击尝试 ', h('strong', {}, String(p.detailClickAttempts || p.detailsOpened))),
      h('span', {}, '包裹位（含占位） ', h('strong', {}, String(p.packagesRead))),
      h('span', {}, '有效物流包裹 ', h('strong', {}, String(p.validLogisticsPackages))),
      h('span', {}, '仅轨迹 ', h('strong', {}, String(p.traceOnlyPackages))),
      h('span', {}, '失败占位 ', h('strong', {}, String(p.placeholderPackages))),
      h('span', {}, '有取件码 ', h('strong', {}, String(p.withPickupCode))),
      h('span', {}, '无取件码 ', h('strong', {}, String(p.noPickupCode))),
      h('span', {}, '无物流 ', h('strong', {}, String(p.noLogistics))),
      h('span', {}, '识别失败 ', h('strong', {}, String(p.recognitionFailures)))
    );
    body.appendChild(counts);

    var diagnostics = h('div', { class: 'debug-diagnostics' });
    diagnosticSummaryLines(p).forEach(function (line) {
      diagnostics.appendChild(h('p', { class: 'hint debug-diagnostic-line' }, line));
    });
    body.appendChild(diagnostics);

    var ordersWrap = h('div', { class: 'debug-orders' });
    if (!p.orders.length) {
      ordersWrap.appendChild(h('p', { class: 'hint debug-orders-empty' }, emptyOrdersMessage(p, snap)));
    } else {
      p.orders.forEach(function (order) {
        ordersWrap.appendChild(buildOrderNode(order, p.id));
      });
      if (running && p.orders.length < p.selectedOrders) {
        ordersWrap.appendChild(h('p', { class: 'hint debug-orders-pending' },
          '已选中 ' + p.selectedOrders + ' 笔，正在读取物流详情…剩余 ' + (p.selectedOrders - p.orders.length) + ' 笔'));
      }
    }
    body.appendChild(ordersWrap);

    var notes = h('div', { class: 'platform-notes' });
    if (p.reasons && p.reasons.length) {
      notes.appendChild(makeNoteBlock('未完成原因', p.reasons, 'is-reason'));
    }
    if (p.notices && p.notices.length) {
      notes.appendChild(makeNoteBlock('提示', p.notices, 'is-notice'));
    }
    if (notes.childNodes.length) body.appendChild(notes);

    if (!running && p.status !== 'idle') {
      var retryBtn = h('button', {
        class: 'btn btn-secondary btn-small platform-retry-btn',
        type: 'button',
        dataset: { action: 'retry', platform: p.id }
      }, retryLabel(p));
      retryBtn.addEventListener('click', function () { onRetryClick(p.id, p.status); });
      body.appendChild(h('div', { class: 'platform-actions' }, retryBtn));
    }

    card.appendChild(head);
    card.appendChild(body);
    return card;
  }

  function renderIncomplete(snap) {
    ui.clear(els.incompleteList);
    var withNotes = snap.platforms.filter(function (p) {
      return (p.reasons && p.reasons.length) || (p.notices && p.notices.length);
    });
    if (!withNotes.length) {
      var msg = snap.overall === 'idle'
        ? '尚未开始调试读取。'
        : (snap.session.running ? '调试读取进行中；各平台原因与提示会显示在对应平台卡片中。' : '本次没有未完成原因或额外提示。');
      els.incompleteList.appendChild(h('p', { class: 'hint' }, msg));
      return;
    }
    withNotes.forEach(function (p) {
      var block = h('div', { class: 'incomplete-platform' });
      block.appendChild(h('strong', {}, p.label + '（' + p.statusText + '）'));
      var ul = h('ul', {});
      (p.reasons || []).forEach(function (reason) { ul.appendChild(h('li', {}, reason)); });
      (p.notices || []).forEach(function (notice) { ul.appendChild(h('li', {}, notice)); });
      block.appendChild(ul);
      els.incompleteList.appendChild(block);
    });
  }

  function render(snap) {
    if (!snap || !els.overallPill) return;
    var running = !!snap.session.running;
    els.overallPill.textContent = OVERALL_TEXT[snap.overall] || snap.overall;
    els.overallPill.className = 'overall-pill is-' + String(snap.overall || 'idle').replace(/_/g, '-');
    els.overallMeta.textContent = overallMetaText(snap);

    els.stopBtn.disabled = !running;
    els.startBtn.hidden = running;
    els.startBtn.disabled = starting || running;
    els.startBtn.textContent = snap.overall === 'idle' ? '开始调试读取' : '重新读取全部';
    els.copyReportBtn.disabled = !engine;

    ui.clear(els.summaryCounts);
    var maxTotal = snap.maxOrdersPerPlatform * snap.platforms.length;
    addCountChips(els.summaryCounts, [
      { label: '已选订单', value: snap.summary.selectedOrders + '/' + maxTotal, cls: 'is-accent' },
      { label: '读取页面', value: snap.summary.pagesScanned },
      { label: '包裹位', value: snap.summary.packagesRead },
      { label: '有效物流', value: snap.summary.validLogisticsPackages, cls: 'is-accent' },
      { label: '仅轨迹', value: snap.summary.traceOnlyPackages },
      { label: '失败占位', value: snap.summary.placeholderPackages, cls: snap.summary.placeholderPackages ? 'is-warn' : '' },
      { label: '有取件码', value: snap.summary.withPickupCode },
      { label: '无取件码', value: snap.summary.noPickupCode, cls: snap.summary.noPickupCode ? 'is-warn' : '' },
      { label: '无物流', value: snap.summary.noLogistics, cls: snap.summary.noLogistics ? 'is-warn' : '' },
      { label: '识别失败', value: snap.summary.recognitionFailures, cls: snap.summary.recognitionFailures ? 'is-warn' : '' },
      { label: '未完成平台', value: snap.summary.incompletePlatforms, cls: snap.summary.incompletePlatforms ? 'is-warn' : '' }
    ]);

    var limits = snap.limits || {};
    els.limitsHint.textContent = '历史详情修复版 1226 · 调试上限：每站最多 ' + limits.maxOrdersPerPlatform + ' 笔历史实物订单、翻页最多 ' +
      limits.maxPages + ' 页；不足 ' + limits.maxOrdersPerPlatform + ' 笔会按实际数量说明。详情点击尝试与有效物流包裹分开计数，失败占位不计为成功；' +
      '京东优先同卡唯一物流摘要入口并保留无跳转保护；明确“暂无物流信息/暂无物流详情”记失败占位、不阻断后续；不点击待收货，不读写正式清单。';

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
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      showGlobal('当前浏览器不支持按站点授权，无法启动调试读取。');
      return;
    }
    var requestPromise;
    try {
      requestPromise = chrome.permissions.request({ origins: syncCore.PERMISSION_ORIGINS.slice() });
    } catch (e) {
      showGlobal('无法请求站点授权，请重试。');
      return;
    }
    starting = true;
    els.startBtn.disabled = true;
    try {
      var granted = await requestPromise;
      if (!granted) {
        showGlobal('未授予淘宝、京东、拼多多页面访问权限，未启动调试读取。');
        return;
      }
      clearGlobal();
      var res = await engine.runAll();
      if (!res.ok) showGlobal(res.message || '无法启动调试读取，请重试。');
    } catch (err) {
      showGlobal('启动调试读取失败，请重试。');
    } finally {
      starting = false;
      render(engine.getSnapshot());
    }
  }

  async function onStopClick() {
    if (!engine) return;
    els.stopBtn.disabled = true;
    var res = await engine.stop();
    if (res && res.ok) ui.showToast('已停止调试读取，已读取内容仅保留在当前页内存');
    render(engine.getSnapshot());
  }

  async function onCopyReportClick() {
    if (!engine) return;
    var report = engine.getDiagnosticReport();
    var text = JSON.stringify(report, null, 2);
    var ok = await ui.copyText(text);
    if (ok) ui.showToast('已复制脱敏诊断报告（仅平台、阶段、固定分类与数字）');
    else ui.showToast('复制失败，请重试', { error: true });
  }

  function subscribeStorage() {
    if (!(chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function')) return;
    var key = debugCore.SESSION_KEYS.AUTOSTART;
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName !== 'session') return;
      var change = changes[key];
      if (!change || !change.newValue) return;
      consumeAutostart().catch(function () { /* ignore */ });
    });
  }

  function bindEvents() {
    els.startBtn.addEventListener('click', onStartClick);
    els.stopBtn.addEventListener('click', onStopClick);
    els.copyReportBtn.addEventListener('click', onCopyReportClick);
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', function () {
        consumeAutostart().catch(function () { /* ignore */ });
      });
      window.addEventListener('pagehide', function () {
        if (engine && typeof engine.cleanupOnUnload === 'function') {
          try { engine.cleanupOnUnload(); } catch (e) { /* ignore */ }
        }
        try {
          if (ownerTabId !== null && hasSessionStorage()) {
            var key = debugCore.SESSION_KEYS.TAB;
            sessionGet(key).then(function (stored) {
              if (stored && stored.id === ownerTabId) return sessionRemove(key);
              return null;
            }).catch(function () {});
          }
        } catch (e2) { /* ignore */ }
      });
    }
  }

  async function init() {
    cacheEls();
    if (!engineLib || !syncEngineLib || !syncCore || !core || !debugCore || !ui) {
      if (els.globalMessage) {
        els.globalMessage.textContent = '调试页面脚本未完整加载，请重新打开扩展。';
        els.globalMessage.hidden = false;
      }
      return;
    }
    bindEvents();
    subscribeStorage();
    ownerTabId = await getCurrentTabId();
    var limits = (typeof window !== 'undefined' && window.__QIQU_LIMITS__) ? window.__QIQU_LIMITS__ : undefined;
    var driver = syncEngineLib.createChromeDriver(chrome);
    engine = engineLib.createDebugEngine({
      chromeApi: chrome,
      core: core,
      driver: driver,
      ownerTabId: ownerTabId,
      limits: limits,
      onUpdate: render
    });
    render(engine.getSnapshot());
    await consumeAutostart();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  globalThis.__QiquDebugApp = {
    getSnapshot: function () { return engine ? engine.getSnapshot() : null; },
    getDiagnosticReport: function () { return engine ? engine.getDiagnosticReport() : null; },
    getPickupCode: function (codeId) { return engine ? engine.getPickupCode(codeId) : ''; }
  };
})();
