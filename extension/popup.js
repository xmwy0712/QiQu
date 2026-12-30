/*
 * 齐取 · 扩展弹窗
 * 流程：用户点击后校验当前标签页 hostname；按需注入只读函数；本机解析；可编辑预览；用户确认后写入 storage.local。
 * 页面扫描/选区读取结果只保存在当前弹窗内存，绝不直接写入存储；写入的只有白名单字段。
 */
(function () {
  'use strict';

  var core = globalThis.QiquCore;
  var adapters = globalThis.QiquAdapters;
  var syncCore = globalThis.QiquSyncCore;
  var platformSettings = globalThis.QiquPlatformSettings;
  var storage = globalThis.QiquStorage;
  var ui = globalThis.QiquUI;
  var h = ui.h;

  var els = {};
  var state = {
    platform: null,
    tabId: null,
    busy: null,
    items: [],
    itemRefs: [],
    previewNotice: [],
    previewErrors: [],
    saveError: '',
    seq: 0,
    syncBusy: false,
    debugBusy: false,
    settingsReady: !platformSettings,
    settingsError: '',
    selectedPlatforms: platformSettings ? platformSettings.getDefaultSelectedIds(syncCore) : ['taobao', 'jd', 'pdd']
  };

  var SCAN_LABEL = '扫描本页';
  var SELECTION_LABEL = '读取选中';
  var PARSE_LABEL = '生成预览';

  function makeUserError(message) {
    var err = new Error(message);
    err.userMessage = message;
    return err;
  }

  function copyDraft(d) {
    return {
      platform: d.platform || 'other',
      carrier: d.carrier || '',
      trackingNo: d.trackingNo || '',
      pickupCode: d.pickupCode || '',
      pickupPoint: d.pickupPoint || '',
      status: d.status || 'pending',
      summary: d.summary || '',
      eventAt: d.eventAt || '',
      events: Array.isArray(d.events) ? d.events.map(function (ev) {
        return {
          time: ev && ev.time ? ev.time : '',
          text: ev && ev.text ? ev.text : '',
          location: ev && ev.location ? ev.location : ''
        };
      }) : [],
      packageIndex: Number(d.packageIndex) || 0,
      packageCount: Number(d.packageCount) || 0
    };
  }

  function syncButtons() {
    var busy = state.busy;
    var canPage = !!state.platform;
    els.scanBtn.disabled = !!busy || !canPage;
    els.selectionBtn.disabled = !!busy || !canPage;
    els.parseBtn.disabled = !!busy;
    els.cancelPreviewBtn.disabled = !!busy;
    els.saveBtn.disabled = !!busy || state.items.length === 0;

    els.scanBtn.textContent = busy === 'scan' ? '正在扫描…' : SCAN_LABEL;
    els.selectionBtn.textContent = busy === 'selection' ? '读取中…' : SELECTION_LABEL;
    els.parseBtn.textContent = busy === 'parse' ? '解析中…' : PARSE_LABEL;
    els.saveBtn.textContent = busy === 'save'
      ? '保存中…'
      : ('确认保存' + (state.items.length ? '（' + state.items.length + ' 条）' : ''));

    els.scanBtn.classList.toggle('is-loading', busy === 'scan');
    els.selectionBtn.classList.toggle('is-loading', busy === 'selection');
    els.parseBtn.classList.toggle('is-loading', busy === 'parse');
    els.saveBtn.classList.toggle('is-loading', busy === 'save');
    els.previewPanel.setAttribute('aria-busy', busy === 'save' ? 'true' : 'false');
  }

  function clearMessage() {
    els.message.hidden = true;
    ui.clear(els.message);
  }

  function showError(title, message, extra) {
    ui.clear(els.message);
    var body = h('div', { class: 'alert-body' },
      h('p', { class: 'alert-title' }, title || '未能完成'),
      h('p', { class: 'alert-text' }, message || '请稍后重试。')
    );
    if (extra) {
      body.appendChild(h('p', { class: 'alert-extra' }, extra));
    }
    body.appendChild(h('button', {
      class: 'alert-link',
      type: 'button',
      on: {
        click: function () {
          els.pastePanel.scrollIntoView({ block: 'center', behavior: 'smooth' });
          els.pasteInput.focus();
        }
      }
    }, '改用粘贴'));
    els.message.appendChild(body);
    els.message.hidden = false;
    ui.scrollToNode(els.message);
  }

  function setPageState(platform, mode) {
    // mode: 'checking' | 'ready' | 'unsupported' | 'error'
    var badge = els.pageBadge;
    var hint = els.pageHint;
    badge.classList.remove('is-checking', 'is-supported', 'is-unsupported');
    if (mode === 'checking') {
      badge.textContent = '检查页面…';
      badge.classList.add('is-checking');
      hint.textContent = '正在识别当前标签页…';
    } else if (platform) {
      badge.textContent = core.platformLabel(platform) + ' · 可读取';
      badge.classList.add('is-supported');
      hint.textContent = '在单件物流详情页扫描当前页，或选中文字后读取。';
    } else if (mode === 'error') {
      badge.textContent = '当前页不可用';
      badge.classList.add('is-unsupported');
      hint.textContent = '无法读取当前标签页，可粘贴物流文字导入。';
    } else {
      badge.textContent = '不在支持范围';
      badge.classList.add('is-unsupported');
      hint.textContent = '当前页不会被读取，请粘贴单件物流文字。';
    }
  }

  async function refreshCurrentTab() {
    setPageState(null, 'checking');
    try {
      var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      var tab = tabs && tabs[0];
      var platform = tab ? core.matchPlatformFromUrl(tab.url || '') : null;
      state.platform = platform || null;
      state.tabId = tab && typeof tab.id === 'number' ? tab.id : null;
      if (platform) setPageState(platform, 'ready');
      else setPageState(null, 'unsupported');
    } catch (e) {
      state.platform = null;
      state.tabId = null;
      setPageState(null, 'error');
    }
    syncButtons();
  }

  async function getAllowedActiveTab() {
    var tabs;
    try {
      tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (e) {
      throw makeUserError('无法读取当前标签页。请保持物流详情页在前台重试，或复制文字后粘贴。');
    }
    var tab = tabs && tabs[0];
    if (!tab || typeof tab.id !== 'number') {
      throw makeUserError('无法读取当前标签页。请保持物流详情页在前台重试，或复制文字后粘贴。');
    }
    var platform = core.matchPlatformFromUrl(tab.url || '');
    if (!platform) {
      throw makeUserError('当前页面不在支持范围（淘宝、天猫、京东、拼多多）。请复制单件物流文字后粘贴。');
    }
    return { tabId: tab.id, platform: platform };
  }

  async function inject(tabId, func) {
    try {
      var results = await chrome.scripting.executeScript({
        target: { tabId: tabId },
        func: func
      });
      if (!results || !results.length) return null;
      return results[0].result;
    } catch (e) {
      throw makeUserError('无法读取当前页面内容（浏览器内置页、登录/支付页或页面限制）。请手动选中或复制单件物流文字后粘贴。');
    }
  }

  function resetPreviewData() {
    state.items = [];
    state.itemRefs = [];
    state.previewNotice = [];
    state.previewErrors = [];
  }

  function hidePreview() {
    ui.clear(els.previewList);
    ui.clear(els.previewNotices);
    els.previewPanel.hidden = true;
    els.previewPanel.classList.remove('has-blocking-error');
  }

  // 重新渲染少量预览卡片前，把用户已改动的内容收回 state，避免“编辑后移除另一张卡片”时丢改动。
  function captureItemsFromRefs() {
    if (!state.itemRefs.length || state.itemRefs.length !== state.items.length) return;
    state.itemRefs.forEach(function (ref, idx) {
      var item = state.items[idx];
      if (!item) return;
      var prevStatus = item.draft.status;
      var status = ref.statusEl.value;
      item.draft.platform = ref.platformEl.value;
      item.draft.carrier = ref.carrierEl.value;
      item.draft.trackingNo = ref.trackingEl.value;
      item.draft.pickupCode = ref.codeEl.disabled ? '' : ref.codeEl.value;
      item.draft.pickupPoint = ref.pointEl.value;
      if (status !== prevStatus) {
        item.draft.status = status;
        item.draft.summary = core.DEFAULT_SUMMARY[status] || '';
        item.draft.eventAt = '';
      }
    });
  }

  function onRemoveItem(index) {
    if (state.busy) return;
    captureItemsFromRefs();
    state.items.splice(index, 1);
    state.previewErrors = [];
    state.saveError = '';
    if (state.items.length === 0) {
      resetPreviewData();
      hidePreview();
      syncButtons();
      ui.showToast('已取消预览，未保存');
      return;
    }
    renderPreview();
    syncButtons();
  }

  function makeField(labelText, control, extraClass, hintNode) {
    var field = h('div', { class: 'field' + (extraClass ? ' ' + extraClass : '') },
      h('span', { class: 'field-label' }, labelText)
    );
    field.appendChild(control);
    if (hintNode) field.appendChild(hintNode);
    return field;
  }

  function buildPreviewCard(item, index) {
    var uid = 'pv' + (++state.seq);
    var draft = item.draft;

    var platformSelect = h('select', {
      class: 'input select',
      id: uid + '-platform',
      'aria-label': '平台'
    });
    core.PLATFORM_ORDER.forEach(function (pid) {
      var opt = h('option', { props: { value: pid, text: core.platformLabel(pid) } });
      platformSelect.appendChild(opt);
    });
    platformSelect.value = core.normalizePlatform(draft.platform);

    var statusSelect = h('select', {
      class: 'input select',
      id: uid + '-status',
      'aria-label': '状态'
    });
    ['pending', 'transit', 'picked'].forEach(function (st) {
      statusSelect.appendChild(h('option', { props: { value: st, text: core.STATUS_LABELS[st] } }));
    });
    statusSelect.value = draft.status;

    var carrierInput = h('input', {
      class: 'input',
      id: uid + '-carrier',
      type: 'text',
      maxlength: '20',
      placeholder: '承运商',
      autocomplete: 'off',
      spellcheck: 'false',
      list: 'carrier-options'
    });
    carrierInput.value = draft.carrier || '';

    var trackingInput = h('input', {
      class: 'input mono',
      id: uid + '-tracking',
      type: 'text',
      maxlength: '24',
      placeholder: '运单号（可留空）',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'characters'
    });
    trackingInput.value = draft.trackingNo || '';

    var codeInput = h('input', {
      class: 'input mono code-input is-masked',
      id: uid + '-code',
      type: 'text',
      maxlength: '16',
      placeholder: '取件码',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'characters'
    });
    codeInput.value = draft.pickupCode || '';

    var codeToggle = h('button', {
      class: 'btn btn-secondary btn-small code-toggle',
      type: 'button',
      'aria-label': '显示取件码',
      'aria-pressed': 'false'
    }, '显示');

    var codeHint = h('span', { class: 'field-hint', hidden: true }, '已取记录会清除取件码。');
    var codeControl = h('div', { class: 'code-control' }, codeInput, codeToggle);

    var pointInput = h('input', {
      class: 'input',
      id: uid + '-point',
      type: 'text',
      maxlength: '60',
      placeholder: '取件点',
      autocomplete: 'off',
      spellcheck: 'false'
    });
    pointInput.value = draft.pickupPoint || '';

    var summaryForShow = draft.summary || core.DEFAULT_SUMMARY[draft.status] || '';
    if (draft.status === 'picked') summaryForShow = '已取件';
    var summaryLine = h('p', { class: 'preview-summary' },
      '轨迹摘要：',
      h('span', { class: 'preview-summary-value' }, summaryForShow + (draft.eventAt ? ' · ' + ui.formatEventAt(draft.eventAt) : ''))
    );

    var errorBox = h('div', { class: 'preview-card-errors', role: 'alert', hidden: true });

    function clearCardError() {
      errorBox.hidden = true;
      ui.clear(errorBox);
      card.classList.remove('has-error');
    }

    function applyPickedState() {
      var picked = statusSelect.value === 'picked';
      if (picked) {
        codeInput.value = '';
        codeInput.disabled = true;
        codeInput.classList.add('is-masked');
        codeToggle.disabled = true;
        codeToggle.textContent = '显示';
        codeToggle.setAttribute('aria-pressed', 'false');
        codeToggle.setAttribute('aria-label', '显示取件码');
        codeInput.closest('.code-control').classList.add('is-disabled');
        codeHint.hidden = false;
      } else {
        codeInput.disabled = false;
        codeToggle.disabled = false;
        codeInput.closest('.code-control').classList.remove('is-disabled');
        codeHint.hidden = true;
      }
      clearCardError();
    }

    statusSelect.addEventListener('change', applyPickedState);
    [platformSelect, statusSelect, carrierInput, trackingInput, codeInput, pointInput].forEach(function (el) {
      el.addEventListener('input', clearCardError);
      el.addEventListener('change', clearCardError);
    });

    codeToggle.addEventListener('click', function () {
      if (codeInput.disabled) return;
      var masked = codeInput.classList.toggle('is-masked');
      codeToggle.textContent = masked ? '显示' : '隐藏';
      codeToggle.setAttribute('aria-pressed', masked ? 'false' : 'true');
      codeToggle.setAttribute('aria-label', masked ? '显示取件码' : '隐藏取件码');
    });

    var removeBtn = h('button', {
      class: 'btn btn-ghost btn-small',
      type: 'button',
      on: { click: function () { onRemoveItem(index); } }
    }, '移除');

    var cardHead = h('div', { class: 'preview-card-head' },
      h('span', { class: 'preview-card-title' }, '第 ' + (index + 1) + ' 条'),
      removeBtn
    );

    var warningsNode = null;
    if (item.warnings && item.warnings.length) {
      warningsNode = h('ul', { class: 'preview-warnings' },
        item.warnings.map(function (w) { return h('li', {}, w); })
      );
    }

    var form = h('div', { class: 'preview-form' },
      h('div', { class: 'field-row' },
        makeField('平台', platformSelect),
        makeField('状态', statusSelect)
      ),
      makeField('承运商', carrierInput),
      makeField('运单号', trackingInput),
      makeField('取件码', codeControl, null, codeHint),
      makeField('取件点', pointInput),
      summaryLine
    );

    var card = h('div', { class: 'preview-card' }, cardHead);
    if (warningsNode) card.appendChild(warningsNode);
    card.appendChild(form);
    card.appendChild(errorBox);

    // 初始状态：状态为已取时禁用并清空取件码
    var initiallyPicked = statusSelect.value === 'picked';
    if (initiallyPicked) {
      codeInput.value = '';
      codeInput.disabled = true;
      codeInput.closest('.code-control').classList.add('is-disabled');
      codeToggle.disabled = true;
      codeHint.hidden = false;
    }

    state.itemRefs[index] = {
      card: card,
      platformEl: platformSelect,
      statusEl: statusSelect,
      carrierEl: carrierInput,
      trackingEl: trackingInput,
      codeEl: codeInput,
      pointEl: pointInput,
      errorEl: errorBox,
      clearError: clearCardError
    };
    return card;
  }

  function renderPreviewNotices() {
    ui.clear(els.previewNotices);
    (state.previewNotice || []).forEach(function (msg) {
      els.previewNotices.appendChild(h('div', { class: 'notice notice-info' }, msg));
    });
    (state.previewErrors || []).forEach(function (msg) {
      els.previewNotices.appendChild(h('div', { class: 'notice notice-warn' }, msg));
    });
    if (state.saveError) {
      els.previewNotices.appendChild(h('div', { class: 'notice notice-error', role: 'alert' }, state.saveError));
    }
  }

  function renderPreview() {
    ui.clear(els.previewList);
    ui.clear(els.previewNotices);
    state.itemRefs = [];

    if (!state.items.length) {
      hidePreview();
      return;
    }

    els.previewPanel.hidden = false;
    renderPreviewNotices();

    state.items.forEach(function (item, idx) {
      els.previewList.appendChild(buildPreviewCard(item, idx));
    });
  }

  function showPreviewFromResult(draft, warnings) {
    resetPreviewData();
    state.items = [{ draft: copyDraft(draft), warnings: (warnings || []).slice(), errors: [] }];
    state.previewNotice = [];
    state.previewErrors = [];
    state.saveError = '';
    renderPreview();
    syncButtons();
    ui.scrollToNode(els.previewPanel);
  }

  function handleTextResult(text, platformHint, mode) {
    var res = core.parseShipmentText(text, { platformHint: platformHint });
    if (res.ok) {
      if (mode === 'paste') {
        els.pasteInput.value = ''; // 解析成功后不保留原文
      }
      clearMessage();
      showPreviewFromResult(res.draft, res.warnings);
      ui.showToast('已生成预览，请核对');
      return true;
    }
    showError('解析未完成', res.error.message, (res.warnings || []).join(' '));
    return false;
  }

  async function onScanClick() {
    if (state.busy) return;
    clearMessage();
    state.busy = 'scan';
    state.saveError = '';
    syncButtons();
    try {
      var target = await getAllowedActiveTab();
      var pageData = await inject(target.tabId, adapters.collectPage);
      if (!pageData || typeof pageData !== 'object' ||
        ((typeof pageData.mainText !== 'string' || !pageData.mainText.trim()) &&
          (!Array.isArray(pageData.cards) || pageData.cards.length === 0))) {
        showError('扫描未完成', '当前页面没有可读取的可见文字。请等待物流详情加载完成，或复制单件物流文字粘贴到下方解析。');
        return;
      }
      var parsed = core.draftsFromPageScan(pageData, target.platform);
      if (parsed.ok && parsed.items && parsed.items.length) {
        resetPreviewData();
        state.items = parsed.items.map(function (it) {
          return { draft: copyDraft(it.draft), warnings: (it.warnings || []).slice(), errors: [] };
        });
        var itemWarnSet = {};
        state.items.forEach(function (it) {
          (it.warnings || []).forEach(function (w) { itemWarnSet[w] = true; });
        });
        // 预览级提示只显示未出现在各卡片中的部分（如“已按候选区块分别解析”）
        state.previewNotice = (parsed.warnings || []).filter(function (w) { return !itemWarnSet[w]; });
        state.previewErrors = (parsed.errors || []).map(function (e) {
          return '第 ' + (e.index + 1) + ' 个候选区块未解析：' + (e.error && e.error.message ? e.error.message : '格式不支持');
        });
        state.saveError = '';
        renderPreview();
        syncButtons();
        ui.scrollToNode(els.previewPanel);
        ui.showToast(parsed.source === 'cards' ? '已按页面候选区块生成 ' + state.items.length + ' 条预览' : '已生成预览，请核对');
      } else {
        showError('解析未完成', (parsed.error && parsed.error.message) || '未能从当前页面解析出取件信息。请复制单件物流文字，粘贴到下方解析。', (parsed.warnings || []).join(' '));
      }
    } catch (err) {
      showError('扫描未完成', (err && err.userMessage) || (err && err.message) || '读取当前页面失败。请复制单件物流文字，粘贴到下方解析。');
    } finally {
      state.busy = null;
      syncButtons();
    }
  }

  async function onSelectionClick() {
    if (state.busy) return;
    clearMessage();
    state.busy = 'selection';
    state.saveError = '';
    syncButtons();
    try {
      var target = await getAllowedActiveTab();
      var selected = await inject(target.tabId, adapters.readSelection);
      var text = typeof selected === 'string' ? selected.trim() : '';
      if (!text) {
        showError('未选中文字', '没有读取到选中文字。请选中一件包裹的物流文字后再试，或直接粘贴。');
        return;
      }
      handleTextResult(text, target.platform, 'selection');
    } catch (err) {
      showError('读取未完成', (err && err.userMessage) || (err && err.message) || '读取选中文字失败。请复制单件物流文字，粘贴到下方解析。');
    } finally {
      state.busy = null;
      syncButtons();
    }
  }

  function onParseClick() {
    if (state.busy) return;
    var text = els.pasteInput.value;
    if (!text || !text.trim()) {
      showError('没有可解析的文字', '请先把一件包裹的物流文字粘贴到输入框，再点“生成预览”。');
      els.pasteInput.focus();
      return;
    }
    clearMessage();
    state.busy = 'parse';
    state.saveError = '';
    syncButtons();
    try {
      handleTextResult(text, 'other', 'paste');
    } finally {
      state.busy = null;
      syncButtons();
    }
  }

  function showCardErrors(ref, errors) {
    ui.clear(ref.errorEl);
    errors.forEach(function (msg) { ref.errorEl.appendChild(h('p', {}, msg)); });
    ref.errorEl.hidden = false;
    ref.card.classList.add('has-error');
  }

  async function onSaveClick() {
    if (state.busy || !state.items.length) return;
    var drafts = [];
    var firstBadRef = null;

    state.itemRefs.forEach(function (ref, idx) {
      var original = state.items[idx].draft;
      ref.clearError();
      var status = ref.statusEl.value;
      var draft = {
        platform: ref.platformEl.value,
        carrier: ref.carrierEl.value,
        trackingNo: ref.trackingEl.value,
        pickupCode: ref.codeEl.value,
        pickupPoint: ref.pointEl.value,
        status: status,
        // 状态被手动修改后，摘要、时间与物流节点按新状态重新生成，不沿用旧状态节点
        summary: status === original.status ? original.summary : '',
        eventAt: status === original.status ? original.eventAt : '',
        events: status === original.status ? (original.events || []) : [],
        packageIndex: original.packageIndex || 0,
        packageCount: original.packageCount || 0
      };
      var checked = core.validateDraft(draft);
      if (!checked.ok) {
        showCardErrors(ref, checked.errors);
        if (!firstBadRef) firstBadRef = ref;
      }
      drafts.push(checked.value);
    });

    if (firstBadRef) {
      state.saveError = '';
      renderPreviewNotices();
      ui.scrollToNode(firstBadRef.card);
      ui.showToast('请先修正标红的字段，尚未保存', { error: true });
      return;
    }

    state.busy = 'save';
    state.saveError = '';
    syncButtons();
    try {
      var res = await storage.saveDrafts(drafts, { now: new Date() });
      resetPreviewData();
      state.saveError = '';
      els.pasteInput.value = '';
      hidePreview();
      clearMessage();
      await refreshStats();
      var parts = ['新增 ' + res.added + ' 条'];
      if (res.updated) parts.push('更新 ' + res.updated + ' 条');
      if (res.unchanged) parts.push(res.unchanged + ' 条无变化');
      ui.showToast('已保存：' + parts.join('，'), { duration: 3400 });
    } catch (err) {
      // 预览保留，允许重试；不把任何未校验内容写入存储
      var msg = (err && err.code === 'STORAGE_LIMIT' && err.message)
        ? err.message
        : ('写入本机存储失败：' + ((err && err.message) || '未知错误') + '。预览仍保留，可修正后重试。');
      state.saveError = msg;
      // 只更新提示区，不重建卡片，保留用户已编辑的字段
      renderPreviewNotices();
      syncButtons();
      ui.showToast('保存失败，预览已保留', { error: true });
    } finally {
      state.busy = null;
      syncButtons();
    }
  }

  function onCancelPreviewClick() {
    if (state.busy) return;
    resetPreviewData();
    state.saveError = '';
    hidePreview();
    clearMessage();
    syncButtons();
    ui.showToast('已取消预览，未保存');
  }

  async function refreshStats() {
    try {
      var records = await storage.loadRecords();
      var counts = core.countByStatus(records);
      els.pendingCount.textContent = '待取 ' + counts.pending + ' 件';
      els.transitCount.textContent = '在途 ' + counts.transit + ' 件';
    } catch (e) {
      els.pendingCount.textContent = '待取 — 件';
      els.transitCount.textContent = '在途 — 件';
    }
  }

  async function onOpenManageClick() {
    var ok = await ui.openManager();
    if (!ok) ui.showToast('无法打开管理页，请重试', { error: true });
  }

  function syncSessionKey(key) {
    return 'qiqu.sync.tmp.' + key;
  }

  async function sessionGet(key) {
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.get === 'function') {
      var res = await chrome.storage.session.get(key);
      return res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : undefined;
    }
    var localKey = syncSessionKey(key);
    var localRes = await chrome.storage.local.get(localKey);
    return localRes && Object.prototype.hasOwnProperty.call(localRes, localKey) ? localRes[localKey] : undefined;
  }

  async function sessionSet(key, value) {
    var payload = {};
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.set === 'function') {
      payload[key] = value;
      await chrome.storage.session.set(payload);
      return;
    }
    payload[syncSessionKey(key)] = value;
    await chrome.storage.local.set(payload);
  }

  async function sessionRemove(key) {
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.remove === 'function') {
      await chrome.storage.session.remove(key);
      return;
    }
    var localKey = syncSessionKey(key);
    if (chrome.storage.local.remove) await chrome.storage.local.remove(localKey);
  }

  function showSyncMessage(text) {
    ui.clear(els.syncMessage);
    els.syncMessage.textContent = text;
    els.syncMessage.hidden = false;
  }

  function hideSyncMessage() {
    els.syncMessage.hidden = true;
    ui.clear(els.syncMessage);
  }

  function getAllPlatformIds() {
    if (platformSettings) return platformSettings.getPlatformIds(syncCore);
    return (syncCore && Array.isArray(syncCore.PLATFORM_IDS)) ? syncCore.PLATFORM_IDS.slice() : ['taobao', 'jd', 'pdd'];
  }

  function formatPlatformNames(ids, sep) {
    if (platformSettings) return platformSettings.formatLabels(ids, sep || '、');
    return (ids || []).join(sep || '、');
  }

  function renderSyncSettingsUi() {
    if (!els.syncBtn) return;
    var allIds = getAllPlatformIds();
    var selected = state.selectedPlatforms.slice();
    var skipped = allIds.filter(function (pid) { return selected.indexOf(pid) === -1; });
    els.syncBtn.disabled = state.syncBusy || !state.settingsReady;
    if (state.settingsError) {
      if (els.syncBadge) els.syncBadge.textContent = '平台设置读取失败';
      els.syncBtn.textContent = '一键同步（读取失败）';
      if (els.syncHint) els.syncHint.textContent = state.settingsError;
      return;
    }
    if (!selected.length) {
      if (els.syncBadge) els.syncBadge.textContent = '未选择同步平台';
      els.syncBtn.textContent = '一键同步（请先选平台）';
      if (els.syncHint) els.syncHint.textContent = '当前未选择任何平台，一键同步会被拦截。请点击“平台设置”至少开启一个平台。';
    } else if (!skipped.length) {
      if (els.syncBadge) els.syncBadge.textContent = formatPlatformNames(selected, ' · ');
      els.syncBtn.textContent = '一键同步三家';
      if (els.syncHint) els.syncHint.textContent = '首次点击请求三个购物站点授权，随后在独立标签页自动同步；关闭本弹窗不影响。';
    } else {
      if (els.syncBadge) {
        els.syncBadge.textContent = '已选：' + formatPlatformNames(selected, ' · ') + '（跳过' + formatPlatformNames(skipped, '、') + '）';
      }
      els.syncBtn.textContent = '一键同步已选（' + selected.length + ' 家）';
      if (els.syncHint) {
        els.syncHint.textContent = '仅请求已选平台（' + formatPlatformNames(selected, '、') + '）授权；未选平台（' + formatPlatformNames(skipped, '、') + '）将跳过且不自动访问。';
      }
    }
  }

  async function refreshPlatformSettings() {
    if (!platformSettings) {
      state.settingsReady = true;
      state.settingsError = '';
      renderSyncSettingsUi();
      return;
    }
    var local = chrome && chrome.storage && chrome.storage.local;
    if (!local || typeof local.get !== 'function') {
      state.selectedPlatforms = [];
      state.settingsError = '读取平台设置失败，已阻止本次同步。请重试或打开“平台设置”确认。';
      state.settingsReady = true;
      renderSyncSettingsUi();
      showSyncMessage(state.settingsError);
      return;
    }
    try {
      var res = await local.get(platformSettings.STORAGE_KEY);
      var raw = res && Object.prototype.hasOwnProperty.call(res, platformSettings.STORAGE_KEY)
        ? res[platformSettings.STORAGE_KEY]
        : null;
      var loaded = platformSettings.normalizeSettings(raw, syncCore);
      state.selectedPlatforms = platformSettings.getSelectedIds(loaded, syncCore);
      state.settingsError = '';
    } catch (e) {
      state.selectedPlatforms = [];
      state.settingsError = '读取平台设置失败，已阻止本次同步。请重试或打开“平台设置”确认。';
      showSyncMessage(state.settingsError);
    } finally {
      state.settingsReady = true;
      renderSyncSettingsUi();
    }
  }

  function subscribePlatformSettings() {
    if (!platformSettings || !chrome.storage || !chrome.storage.onChanged || typeof chrome.storage.onChanged.addListener !== 'function') return;
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName !== 'local' || !changes[platformSettings.STORAGE_KEY]) return;
      var next = platformSettings.normalizeSettings(changes[platformSettings.STORAGE_KEY].newValue, syncCore);
      state.selectedPlatforms = platformSettings.getSelectedIds(next, syncCore);
      state.settingsError = '';
      state.settingsReady = true;
      if (state.selectedPlatforms.length) hideSyncMessage();
      renderSyncSettingsUi();
    });
  }

  async function onOpenSettingsClick(event) {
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

  // 用户手势内直接调用 permissions.request；之后才等待授权结果，避免丢失手势。
  async function onSyncClick() {
    if (state.syncBusy) return;
    hideSyncMessage();
    hideDebugMessage();
    if (!state.settingsReady) {
      showSyncMessage('正在读取平台设置，请稍后再试。');
      return;
    }
    if (state.settingsError) {
      showSyncMessage(state.settingsError);
      return;
    }
    var selected = state.selectedPlatforms.slice();
    if (!selected.length) {
      showSyncMessage('未选择任何同步平台，已拦截本次同步。请先点击“平台设置”至少选择一个平台。');
      return;
    }
    state.syncBusy = true;
    els.syncBtn.disabled = true;
    if (!syncCore || !Array.isArray(syncCore.PERMISSION_ORIGINS)) {
      state.syncBusy = false;
      renderSyncSettingsUi();
      showSyncMessage('同步模块未加载，请重新打开扩展后再试。');
      return;
    }
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      state.syncBusy = false;
      renderSyncSettingsUi();
      showSyncMessage('当前浏览器不支持按站点授权，无法启动同步。');
      return;
    }
    var origins = platformSettings
      ? platformSettings.originsForPlatforms(syncCore, selected)
      : syncCore.PERMISSION_ORIGINS.slice();
    if (!origins.length) {
      state.syncBusy = false;
      renderSyncSettingsUi();
      showSyncMessage('无法匹配所选平台的站点授权范围，未启动同步。');
      return;
    }
    var requestPromise;
    try {
      requestPromise = chrome.permissions.request({ origins: origins });
    } catch (e) {
      state.syncBusy = false;
      renderSyncSettingsUi();
      showSyncMessage('无法请求站点授权，请重试。');
      return;
    }
    try {
      var granted = await requestPromise;
      if (!granted) {
        showSyncMessage('未授予' + formatPlatformNames(selected, '、') + '页面访问权限，未启动同步。再次点击可重新授权。');
        return;
      }
      var effectiveSelected = selected;
      if (platformSettings) {
        var latest = await platformSettings.loadSettings(chrome, syncCore);
        if (latest && latest.loadError) {
          state.selectedPlatforms = [];
          state.settingsError = '读取平台设置失败，已阻止本次同步。请重试或打开“平台设置”确认。';
          showSyncMessage(state.settingsError);
          return;
        }
        var latestIds = platformSettings.getSelectedIds(latest, syncCore);
        state.selectedPlatforms = latestIds;
        state.settingsError = '';
        effectiveSelected = selected.filter(function (pid) { return latestIds.indexOf(pid) !== -1; });
      }
      if (!effectiveSelected.length) {
        showSyncMessage('未选择任何同步平台，已拦截本次同步。请先点击“平台设置”至少选择一个平台。');
        return;
      }
      var keys = syncCore.SESSION_KEYS;
      var autostartPayload = { at: Date.now(), from: 'popup', platforms: effectiveSelected };
      var existing = null;
      var stored = await sessionGet(keys.TAB);
      if (stored && typeof stored.id === 'number' && chrome.tabs.get) {
        try {
          var tab = await chrome.tabs.get(stored.id);
          if (tab && typeof tab.id === 'number') existing = tab;
        } catch (e2) { existing = null; }
      }
      if (existing) {
        // 已打开的同步页：聚焦并通知它启动/继续；若正在运行则只聚焦，不重复开跑。
        await sessionSet(keys.AUTOSTART, autostartPayload);
        try {
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId !== undefined && chrome.windows && typeof chrome.windows.update === 'function') {
            await chrome.windows.update(existing.windowId, { focused: true });
          }
          return;
        } catch (e3) {
          existing = null;
          try { await sessionRemove(keys.TAB); } catch (e4) { /* 忽略清理失败，继续创建 */ }
        }
      }
      await sessionSet(keys.AUTOSTART, autostartPayload);
      var created = await chrome.tabs.create({
        url: chrome.runtime.getURL('sync.html'),
        active: true
      });
      if (created && typeof created.id === 'number') {
        await sessionSet(keys.TAB, { id: created.id, at: Date.now() });
      }
    } catch (err) {
      showSyncMessage('无法打开同步标签页，请确认已允许站点授权后重试。');
    } finally {
      state.syncBusy = false;
      renderSyncSettingsUi();
    }
  }

  var DEBUG_AUTOSTART_KEY = 'qiqu.debug.autostart';
  var DEBUG_TAB_KEY = 'qiqu.debug.tab';

  function hasDebugSession() {
    return !!(chrome.storage && chrome.storage.session &&
      typeof chrome.storage.session.get === 'function' &&
      typeof chrome.storage.session.set === 'function');
  }

  async function debugSessionGet(key) {
    if (!hasDebugSession()) return undefined;
    var res = await chrome.storage.session.get(key);
    return res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : undefined;
  }

  async function debugSessionSet(key, value) {
    if (!hasDebugSession()) return;
    var payload = {};
    payload[key] = value;
    await chrome.storage.session.set(payload);
  }

  async function debugSessionRemove(key) {
    if (!hasDebugSession() || typeof chrome.storage.session.remove !== 'function') return;
    await chrome.storage.session.remove(key);
  }

  function showDebugMessage(text) {
    if (!els.debugMessage) return;
    ui.clear(els.debugMessage);
    els.debugMessage.textContent = text;
    els.debugMessage.hidden = false;
  }

  function hideDebugMessage() {
    if (!els.debugMessage) return;
    els.debugMessage.hidden = true;
    ui.clear(els.debugMessage);
  }

  // 调试模式与正式同步共用精确站点授权，但使用独立页面、独立会话标记；不触碰正式清单。
  async function onDebugClick() {
    if (state.debugBusy) return;
    state.debugBusy = true;
    els.debugBtn.disabled = true;
    hideDebugMessage();
    hideSyncMessage();
    if (!syncCore || !Array.isArray(syncCore.PERMISSION_ORIGINS)) {
      state.debugBusy = false;
      els.debugBtn.disabled = false;
      showDebugMessage('调试模块未加载，请重新打开扩展后再试。');
      return;
    }
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      state.debugBusy = false;
      els.debugBtn.disabled = false;
      showDebugMessage('当前浏览器不支持按站点授权，无法启动调试模式。');
      return;
    }
    var origins = syncCore.PERMISSION_ORIGINS.slice();
    var requestPromise;
    try {
      requestPromise = chrome.permissions.request({ origins: origins });
    } catch (e) {
      state.debugBusy = false;
      els.debugBtn.disabled = false;
      showDebugMessage('无法请求站点授权，请重试。');
      return;
    }
    try {
      var granted = await requestPromise;
      if (!granted) {
        showDebugMessage('未授予淘宝、京东、拼多多页面访问权限，未启动调试模式。再次点击可重新授权。');
        return;
      }
      var baseUrl = chrome.runtime.getURL('debug.html');
      var sessionOk = hasDebugSession();
      var existing = null;
      if (sessionOk && typeof chrome.tabs.get === 'function') {
        try {
          var stored = await debugSessionGet(DEBUG_TAB_KEY);
          if (stored && typeof stored.id === 'number') {
            var tab = await chrome.tabs.get(stored.id);
            if (tab && typeof tab.id === 'number') existing = tab;
          }
        } catch (e2) { existing = null; }
      }
      if (existing) {
        try {
          if (sessionOk) await debugSessionSet(DEBUG_AUTOSTART_KEY, { at: Date.now(), from: 'popup' });
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId !== undefined && chrome.windows && typeof chrome.windows.update === 'function') {
            await chrome.windows.update(existing.windowId, { focused: true });
          }
          return;
        } catch (e3) {
          existing = null;
          try { await debugSessionRemove(DEBUG_TAB_KEY); } catch (e4) { /* ignore */ }
        }
      }
      if (sessionOk) await debugSessionSet(DEBUG_AUTOSTART_KEY, { at: Date.now(), from: 'popup' });
      var created = await chrome.tabs.create({
        url: sessionOk ? baseUrl : (baseUrl + '?autostart=1'),
        active: true
      });
      if (created && typeof created.id === 'number' && sessionOk) {
        await debugSessionSet(DEBUG_TAB_KEY, { id: created.id, at: Date.now() });
      }
    } catch (err) {
      showDebugMessage('无法打开调试标签页，请确认已允许站点授权后重试。');
    } finally {
      state.debugBusy = false;
      els.debugBtn.disabled = false;
    }
  }

  function cacheEls() {
    els.syncBadge = document.getElementById('sync-badge');
    els.openSettingsLink = document.getElementById('open-settings-link');
    els.syncBtn = document.getElementById('sync-btn');
    els.debugBtn = document.getElementById('debug-btn');
    els.syncHint = document.getElementById('sync-hint');
    els.syncMessage = document.getElementById('sync-message');
    els.debugMessage = document.getElementById('debug-message');
    els.pageBadge = document.getElementById('page-badge');
    els.pageHint = document.getElementById('page-hint');
    els.scanBtn = document.getElementById('scan-btn');
    els.selectionBtn = document.getElementById('selection-btn');
    els.message = document.getElementById('message');
    els.pastePanel = document.getElementById('paste-panel');
    els.pasteInput = document.getElementById('paste-input');
    els.parseBtn = document.getElementById('parse-btn');
    els.previewPanel = document.getElementById('preview-panel');
    els.previewNotices = document.getElementById('preview-notices');
    els.previewList = document.getElementById('preview-list');
    els.saveBtn = document.getElementById('save-btn');
    els.cancelPreviewBtn = document.getElementById('cancel-preview-btn');
    els.pendingCount = document.getElementById('pending-count');
    els.transitCount = document.getElementById('transit-count');
    els.openManageBtn = document.getElementById('open-manage-btn');
  }

  function bindEvents() {
    if (els.openSettingsLink) els.openSettingsLink.addEventListener('click', onOpenSettingsClick);
    els.syncBtn.addEventListener('click', onSyncClick);
    els.debugBtn.addEventListener('click', onDebugClick);
    els.scanBtn.addEventListener('click', onScanClick);
    els.selectionBtn.addEventListener('click', onSelectionClick);
    els.parseBtn.addEventListener('click', onParseClick);
    els.saveBtn.addEventListener('click', onSaveClick);
    els.cancelPreviewBtn.addEventListener('click', onCancelPreviewClick);
    els.openManageBtn.addEventListener('click', onOpenManageClick);
    els.pasteInput.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        onParseClick();
      }
    });
  }

  function init() {
    state.saveError = '';
    cacheEls();
    bindEvents();
    subscribePlatformSettings();
    renderSyncSettingsUi();
    refreshPlatformSettings();
    syncButtons();
    refreshCurrentTab();
    refreshStats();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
