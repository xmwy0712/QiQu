/*
 * 齐取 · 取件清单（管理页）
 * 数据只来自 chrome.storage.local；默认待取、默认遮码、默认按平台分组；所有写操作都重新读取最新记录后执行。
 */
(function () {
  'use strict';

  var core = globalThis.QiquCore;
  var storage = globalThis.QiquStorage;
  var ui = globalThis.QiquUI;
  var h = ui.h;

  var FILTERS = ['pending', 'transit', 'picked', 'all'];
  var GROUPS = ['platform', 'pickupPoint'];
  var HINTS = {
    pending: '按站点集中展示；默认隐藏取件码',
    transit: '运输或派送中的包裹',
    picked: '已取历史；取件码已清除',
    all: '全部记录，组内待取优先'
  };

  var state = {
    records: [],
    filter: 'pending',
    groupBy: 'platform',
    revealed: {},
    pendingDeleteKey: null,
    deleteTimer: null,
    busy: false,
    loaded: false,
    loadError: ''
  };

  var els = {};
  var tabs = [];

  function cacheEls() {
    els.countPending = document.getElementById('count-pending');
    els.countTransit = document.getElementById('count-transit');
    els.countPicked = document.getElementById('count-picked');
    els.countAll = document.getElementById('count-all');
    els.heroPending = document.getElementById('hero-pending');
    els.heroTransit = document.getElementById('hero-transit');
    els.heroPicked = document.getElementById('hero-picked');
    els.listHint = document.getElementById('list-hint');
    els.hideAllBtn = document.getElementById('hide-all-btn');
    els.listRegion = document.getElementById('list-region');
    els.listRoot = document.getElementById('list-root');
    els.emptyRoot = document.getElementById('empty-root');
    els.groupPlatform = document.getElementById('group-platform');
    els.groupPoint = document.getElementById('group-point');
  }

  function resetArmedButtons() {
    var armed = document.querySelectorAll('.delete-btn.is-arming');
    for (var i = 0; i < armed.length; i++) {
      armed[i].textContent = '删除';
      armed[i].classList.remove('is-arming');
    }
  }

  function clearDeleteTimer() {
    if (state.deleteTimer) {
      clearTimeout(state.deleteTimer);
      state.deleteTimer = null;
    }
  }

  async function reload(silent) {
    try {
      state.records = await storage.loadRecords();
      state.loadError = '';
    } catch (e) {
      state.loadError = (e && e.message) ? e.message : '读取本机存储失败';
      if (!state.loaded) state.records = [];
      if (!silent) ui.showToast('读取本机记录失败：' + state.loadError, { error: true, duration: 3600 });
      state.loaded = true;
      state.pendingDeleteKey = null;
      clearDeleteTimer();
      render();
      return;
    }
    state.loaded = true;
    state.pendingDeleteKey = null;
    clearDeleteTimer();
    render();
  }

  function setFilter(filter) {
    if (FILTERS.indexOf(filter) === -1) return;
    if (state.filter === filter) return;
    state.filter = filter;
    state.pendingDeleteKey = null;
    clearDeleteTimer();
    render();
  }

  function setGroupBy(group) {
    if (GROUPS.indexOf(group) === -1) return;
    if (state.groupBy === group) return;
    state.groupBy = group;
    state.pendingDeleteKey = null;
    clearDeleteTimer();
    render();
  }

  function syncHideAllButton() {
    var anyRevealed = false;
    for (var i = 0; i < state.records.length; i++) {
      var r = state.records[i];
      if (!r || !r.pickupCode) continue;
      var key = core.recordKey(r);
      if (key && state.revealed[key]) {
        anyRevealed = true;
        break;
      }
    }
    els.hideAllBtn.hidden = !anyRevealed;
  }

  function syncGroupButtons() {
    var pairs = [[els.groupPlatform, 'platform'], [els.groupPoint, 'pickupPoint']];
    pairs.forEach(function (pair) {
      var active = state.groupBy === pair[1];
      pair[0].classList.toggle('is-active', active);
      pair[0].setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function updateTabsAndCounts(counts) {
    els.countPending.textContent = String(counts.pending);
    els.countTransit.textContent = String(counts.transit);
    els.countPicked.textContent = String(counts.picked);
    els.countAll.textContent = String(counts.all);
    els.heroPending.textContent = String(counts.pending);
    els.heroTransit.textContent = String(counts.transit);
    els.heroPicked.textContent = String(counts.picked);

    tabs.forEach(function (btn) {
      var active = btn.dataset.filter === state.filter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    });
    els.listRegion.setAttribute('aria-labelledby', 'tab-' + state.filter);
    var hint = HINTS[state.filter];
    if (state.groupBy === 'pickupPoint') hint = hint.replace('站点', '取件点');
    els.listHint.textContent = hint;
    syncGroupButtons();
  }

  async function onCopyCode(code) {
    if (!code) return;
    var ok = await ui.copyText(code);
    if (ok) ui.showToast('取件码已复制');
    else ui.showToast('复制失败，请点“显示”后手动选择复制', { error: true });
  }

  async function onMarkPicked(key, hadCode) {
    if (state.busy) return;
    state.busy = true;
    try {
      var res = await storage.markPicked(key, { now: new Date() });
      if (res.changed) {
        delete state.revealed[key];
        if (res.record) {
          var newKey = core.recordKey(res.record);
          if (newKey) delete state.revealed[newKey];
        }
        ui.showToast(hadCode ? '已标为已取，取件码已清除' : '已标为已取');
      } else if (!res.found) {
        ui.showToast('记录已变化，已刷新列表', { error: true });
      } else {
        ui.showToast('该记录已是已取');
      }
      await reload(true);
    } catch (e) {
      ui.showToast('操作失败：' + ((e && e.message) || '请重试'), { error: true });
    } finally {
      state.busy = false;
    }
  }

  async function performDelete(key) {
    if (state.busy) return;
    state.busy = true;
    try {
      var res = await storage.removeRecord(key, { now: new Date() });
      if (res.changed) {
        delete state.revealed[key];
        ui.showToast('已删除');
      } else {
        ui.showToast('记录已变化，已刷新列表', { error: true });
      }
      await reload(true);
    } catch (e) {
      ui.showToast('删除失败：' + ((e && e.message) || '请重试'), { error: true });
    } finally {
      state.busy = false;
    }
  }

  function onDeleteClick(key, btn) {
    if (state.busy) return;
    if (state.pendingDeleteKey === key) {
      state.pendingDeleteKey = null;
      clearDeleteTimer();
      performDelete(key);
      return;
    }
    resetArmedButtons();
    clearDeleteTimer();
    state.pendingDeleteKey = key;
    btn.textContent = '再点一次删除';
    btn.classList.add('is-arming');
    state.deleteTimer = setTimeout(function () {
      state.deleteTimer = null;
      if (state.pendingDeleteKey === key) {
        state.pendingDeleteKey = null;
        if (btn.isConnected) {
          btn.textContent = '删除';
          btn.classList.remove('is-arming');
        }
      }
    }, 3200);
  }

  function buildCard(item) {
    var r = item.record;
    var key = item.key;
    var status = r.status;
    var statusLabel = core.STATUS_LABELS[status] || '记录';
    var isRevealed = !!state.revealed[key] && !!r.pickupCode;

    var codeZone;
    if (r.pickupCode && status !== 'picked') {
      var codeValue = h('span', {
        class: 'code-value' + (isRevealed ? ' is-revealed' : ''),
        'aria-label': isRevealed ? '取件码' : '取件码已隐藏'
      }, isRevealed ? r.pickupCode : core.maskPickupCode());
      var privacyState = h('span', { class: 'code-privacy' }, isRevealed ? '当前可见' : '默认隐藏');
      var copyBtn = h('button', { class: 'btn btn-primary btn-small copy-btn', type: 'button' }, '复制');
      var toggleBtn = h('button', {
        class: 'btn btn-secondary btn-small code-vis-btn',
        type: 'button',
        'aria-pressed': isRevealed ? 'true' : 'false',
        'aria-label': isRevealed ? '隐藏取件码' : '显示取件码'
      }, isRevealed ? '隐藏' : '显示');

      codeZone = h('div', { class: 'code-zone' + (isRevealed ? ' is-revealed' : '') },
        codeValue,
        h('div', { class: 'code-actions' }, copyBtn, toggleBtn),
        privacyState
      );

      copyBtn.addEventListener('click', function () { onCopyCode(r.pickupCode); });
      toggleBtn.addEventListener('click', function () {
        if (state.revealed[key]) delete state.revealed[key];
        else state.revealed[key] = true;
        var show = !!state.revealed[key];
        codeValue.textContent = show ? r.pickupCode : core.maskPickupCode();
        codeValue.classList.toggle('is-revealed', show);
        codeValue.setAttribute('aria-label', show ? '取件码' : '取件码已隐藏');
        codeZone.classList.toggle('is-revealed', show);
        privacyState.textContent = show ? '当前可见' : '默认隐藏';
        toggleBtn.textContent = show ? '隐藏' : '显示';
        toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
        toggleBtn.setAttribute('aria-label', show ? '隐藏取件码' : '显示取件码');
        syncHideAllButton();
      });
    } else if (status === 'picked') {
      codeZone = h('div', { class: 'code-zone code-zone-empty' },
        h('span', { class: 'code-empty-main' }, '取件码已清除'),
        h('span', { class: 'code-empty-sub' }, '已取历史不再保留取件码')
      );
    } else {
      codeZone = h('div', { class: 'code-zone code-zone-empty' },
        h('span', { class: 'code-empty-main' }, '暂无取件码'),
        h('span', { class: 'code-empty-sub' }, '取得取件码后可再次导入更新')
      );
    }

    var pointRow = h('div', { class: 'point-row' },
      h('span', { class: 'point-value' + (r.pickupPoint ? '' : ' is-muted') }, r.pickupPoint || '取件点未填写'),
      h('span', { class: 'platform-name' }, core.platformLabel(r.platform))
    );

    var metaChildren = [];
    if (r.carrier) metaChildren.push(h('span', { class: 'meta-carrier' }, r.carrier));
    if (r.trackingNo) {
      metaChildren.push(h('span', { class: 'meta-tracking' }, r.trackingNo));
    } else if (!r.carrier) {
      metaChildren.push(h('span', { class: 'meta-tag' }, status === 'picked' ? '无运单号 · 已取历史' : '独立取件码记录'));
    } else {
      metaChildren.push(h('span', { class: 'meta-tag' }, '无运单号 · 独立记录'));
    }
    if (r.trackingNo && !r.carrier) {
      metaChildren.push(h('span', { class: 'meta-tag' }, '承运商未识别'));
    }
    if (r.packageCount > 0) {
      var pkgIndex = r.packageIndex > 0 ? r.packageIndex : 1;
      metaChildren.push(h('span', { class: 'meta-tag meta-package' },
        r.packageCount > 1 ? ('同订单包裹 ' + pkgIndex + '/' + r.packageCount) : ('包裹 ' + pkgIndex + '/' + r.packageCount)
      ));
    }

    var eventText = ui.formatEventAt(r.eventAt);
    var summaryText = r.summary || core.DEFAULT_SUMMARY[status] || '';
    var trackLine = h('div', { class: 'track-line' },
      '轨迹：' + summaryText + (eventText ? ' · ' + eventText : '')
    );

    var timeline;
    if (Array.isArray(r.events) && r.events.length) {
      var list = h('ol', { class: 'timeline-list' });
      r.events.forEach(function (ev) {
        list.appendChild(h('li', { class: 'timeline-item' },
          h('span', { class: 'timeline-time' }, ev.time ? ui.formatEventAt(ev.time) : '时间未提供'),
          h('span', { class: 'timeline-text' }, ev.text || '物流节点'),
          h('span', { class: 'timeline-loc' }, ev.location ? ev.location : '位置未提供')
        ));
      });
      timeline = h('div', { class: 'timeline' },
        h('div', { class: 'timeline-title' }, '物流节点'),
        list
      );
    } else {
      timeline = h('div', { class: 'timeline timeline-empty' }, '物流节点：页面未提供');
    }

    var updatedText = '更新 ' + ui.formatUpdatedAt(r.updatedAt);
    var statusLine = h('div', { class: 'status-line' },
      h('span', { class: 'status-badge status-' + status }, statusLabel),
      h('span', {
        class: 'card-updated',
        title: '最后更新：' + updatedText.replace(/^更新\s*/, '') + '（北京时间）'
      }, updatedText)
    );

    var actions = h('div', { class: 'card-actions' });
    if (status !== 'picked') {
      var markBtn = h('button', { class: 'btn btn-secondary btn-small mark-btn', type: 'button' },
        r.pickupCode ? '标已取并清码' : '标已取');
      markBtn.addEventListener('click', function () { onMarkPicked(key, !!r.pickupCode); });
      actions.appendChild(markBtn);
    }
    var deleteBtn = h('button', { class: 'btn btn-ghost btn-small delete-btn', type: 'button' }, '删除');
    deleteBtn.addEventListener('click', function () { onDeleteClick(key, deleteBtn); });
    actions.appendChild(deleteBtn);

    return h('article', { class: 'pickup-card status-' + status, dataset: { key: key } },
      h('div', { class: 'code-col' }, codeZone),
      h('div', { class: 'info-col' }, pointRow, h('div', { class: 'meta-line' }, metaChildren), trackLine, timeline),
      h('div', { class: 'action-col' }, statusLine, actions)
    );
  }

  function buildGroup(group, mode) {
    var isPickup = mode === 'pickupPoint';
    var head = h('div', { class: 'site-group-head' },
      h('h3', { class: 'site-name' + (isPickup && group.unknown ? ' is-muted' : '') }, group.label),
      h('span', { class: 'site-meta' },
        group.count + ' 条' + (state.filter === 'all' && group.pendingCount > 0 ? ' · 待取 ' + group.pendingCount : '')
      ),
      state.filter === 'all' && group.pendingCount > 0
        ? h('span', { class: 'site-pill' }, '待取优先')
        : null
    );
    var rows = h('div', { class: 'rows' }, group.items.map(function (item) {
      return buildCard(item);
    }));
    var dataset = isPickup
      ? { pickupPoint: group.pickupPoint || '', groupType: 'pickupPoint' }
      : { platform: group.platform, groupType: 'platform' };
    return h('section', { class: 'site-group', dataset: dataset }, head, rows);
  }

  function makeSwitchButton(label, targetFilter) {
    return h('button', {
      class: 'btn btn-secondary btn-small',
      type: 'button',
      on: { click: function () { setFilter(targetFilter); } }
    }, label);
  }

  function renderEmptyState() {
    els.emptyRoot.hidden = false;
    var wrap = h('div', { class: 'empty-state' });

    if (state.loadError && state.records.length === 0) {
      wrap.appendChild(h('h3', {}, '读取本机记录失败'));
      wrap.appendChild(h('p', { class: 'empty-lead' }, state.loadError || '请稍后重试。'));
      wrap.appendChild(h('button', {
        class: 'btn btn-secondary',
        type: 'button',
        on: { click: function () { reload(false); } }
      }, '重新读取'));
      els.emptyRoot.appendChild(wrap);
      return;
    }

    var counts = core.countByStatus(state.records);

    if (state.records.length === 0) {
      wrap.appendChild(h('h3', {}, '还没有取件记录'));
      wrap.appendChild(h('p', { class: 'empty-lead' }, '从工具栏「齐取」点击“一键同步三家”，或扫描当前页、粘贴物流文字生成预览后保存。'));
      wrap.appendChild(h('p', { class: 'empty-note' }, '不预置任何示例数据，仅保存在本机。'));
      els.emptyRoot.appendChild(wrap);
      return;
    }

    var title = '';
    var text = '';
    var action = null;
    if (state.filter === 'pending') {
      title = '目前没有待取件';
      if (counts.transit > 0) {
        text = '在途包裹到达取件点后会出现在这里。';
        action = { label: '查看在途', filter: 'transit' };
      } else {
        text = '已取记录不会回到待取，可查看全部记录。';
        action = { label: '查看全部', filter: 'all' };
      }
    } else if (state.filter === 'transit') {
      title = '没有在途包裹';
      if (counts.pending > 0) {
        text = '所有包裹都已到取件点或已取件。';
        action = { label: '查看待取', filter: 'pending' };
      } else {
        text = '暂时没有运输中的记录。';
        action = { label: '查看全部', filter: 'all' };
      }
    } else if (state.filter === 'picked') {
      title = '还没有已取记录';
      text = '取到包裹后点“标已取”，取件码会被清除。';
      action = { label: '查看全部', filter: 'all' };
    } else {
      title = '没有可显示的记录';
      text = '请切换筛选条件查看。';
      action = { label: '查看待取', filter: 'pending' };
    }

    wrap.appendChild(h('h3', {}, title));
    wrap.appendChild(h('p', { class: 'empty-lead' }, text));
    if (action) wrap.appendChild(makeSwitchButton(action.label, action.filter));
    els.emptyRoot.appendChild(wrap);
  }

  function render() {
    var counts = core.countByStatus(state.records);
    updateTabsAndCounts(counts);
    syncHideAllButton();
    ui.clear(els.listRoot);
    ui.clear(els.emptyRoot);
    els.emptyRoot.hidden = true;

    var groups = state.groupBy === 'pickupPoint'
      ? core.groupRecordsByPickupPoint(state.records, state.filter)
      : core.groupRecordsByPlatform(state.records, state.filter);
    if (!groups.length) {
      renderEmptyState();
      return;
    }
    var frag = document.createDocumentFragment();
    groups.forEach(function (group) {
      frag.appendChild(buildGroup(group, state.groupBy));
    });
    els.listRoot.appendChild(frag);
  }

  function bindTabs() {
    tabs = Array.prototype.slice.call(document.querySelectorAll('.filter-tab'));
    tabs.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setFilter(btn.dataset.filter);
      });
      btn.addEventListener('keydown', function (event) {
        var idx = tabs.indexOf(btn);
        var next = -1;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (idx + 1) % tabs.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (idx - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        if (next >= 0) {
          event.preventDefault();
          var targetFilter = tabs[next].dataset.filter;
          state.filter = targetFilter;
          state.pendingDeleteKey = null;
          clearDeleteTimer();
          render();
          tabs[next].focus();
        }
      });
    });
  }

  function bindGroupSwitch() {
    els.groupPlatform.addEventListener('click', function () { setGroupBy('platform'); });
    els.groupPoint.addEventListener('click', function () { setGroupBy('pickupPoint'); });
  }

  function subscribeStorage() {
    if (!(globalThis.chrome && chrome.storage && chrome.storage.onChanged)) return;
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName !== 'local' || !changes) return;
      if (Object.prototype.hasOwnProperty.call(changes, storage.STORAGE_KEY)) {
        reload(true);
      }
    });
  }

  function init() {
    cacheEls();
    bindTabs();
    bindGroupSwitch();
    els.hideAllBtn.addEventListener('click', function () {
      state.revealed = {};
      render();
      ui.showToast('已隐藏全部取件码');
    });
    subscribeStorage();
    reload(false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
