/*
 * 齐取 · 平台设置与隐私指引页面脚本
 * 负责持久化读写三站同步开关（chrome.storage.local）与只读展示各平台当前站点授权状态。
 * 不触发 permissions.request，不访问购物站点，不使用 innerHTML。
 */
(function () {
  'use strict';

  var syncCore = globalThis.QiquSyncCore;
  var platformSettings = globalThis.QiquPlatformSettings;

  var els = {};
  var currentSettings = null;
  var saving = false;

  function cacheEls() {
    els.toggles = {
      taobao: document.getElementById('toggle-taobao'),
      jd: document.getElementById('toggle-jd'),
      pdd: document.getElementById('toggle-pdd')
    };
    els.rows = {
      taobao: document.querySelector('[data-platform-row="taobao"]'),
      jd: document.querySelector('[data-platform-row="jd"]'),
      pdd: document.querySelector('[data-platform-row="pdd"]')
    };
    els.permBadges = {
      taobao: document.getElementById('perm-taobao'),
      jd: document.getElementById('perm-jd'),
      pdd: document.getElementById('perm-pdd')
    };
    els.resetBtn = document.getElementById('reset-default-btn');
    els.emptyWarning = document.getElementById('empty-warning');
    els.saveError = document.getElementById('save-error');
    els.selectionSummary = document.getElementById('selection-summary');
    els.saveStatus = document.getElementById('save-status');
    els.extVersion = document.getElementById('ext-version');
    els.openSyncLink = document.getElementById('open-sync-link');
  }

  function setSaveStatus(text, isError) {
    if (!els.saveStatus) return;
    els.saveStatus.textContent = text || '';
    els.saveStatus.classList.toggle('is-error', !!isError);
  }

  function showSaveError(text) {
    if (!els.saveError) return;
    if (!text) {
      els.saveError.hidden = true;
      els.saveError.textContent = '';
      return;
    }
    els.saveError.textContent = text;
    els.saveError.hidden = false;
  }

  function renderVersion() {
    if (!els.extVersion) return;
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
        var manifest = chrome.runtime.getManifest();
        if (manifest && manifest.version) {
          els.extVersion.textContent = String(manifest.version);
        }
      }
    } catch (e) { /* ignore */ }
  }

  function renderSettings(settings) {
    if (!platformSettings) return;
    var norm = platformSettings.normalizeSettings(settings, syncCore);
    currentSettings = norm;
    var ids = platformSettings.getPlatformIds(syncCore);
    ids.forEach(function (pid) {
      var checked = norm.enabled[pid] === true;
      if (els.toggles[pid]) els.toggles[pid].checked = checked;
      if (els.rows[pid]) els.rows[pid].classList.toggle('is-disabled-choice', !checked);
    });
    var selected = platformSettings.getSelectedIds(norm, syncCore);
    var skipped = platformSettings.getSkippedIds(norm, syncCore);
    if (els.emptyWarning) els.emptyWarning.hidden = selected.length > 0;
    if (els.selectionSummary) {
      if (!selected.length) {
        els.selectionSummary.textContent = '当前未选择任何同步平台（一键同步将被拦截）';
      } else if (!skipped.length) {
        els.selectionSummary.textContent = '当前已选 ' + selected.length + ' 个平台：' + platformSettings.formatLabels(selected, '、') + '（默认全选）';
      } else {
        els.selectionSummary.textContent = '当前已选 ' + selected.length + ' 个平台：' + platformSettings.formatLabels(selected, '、') + '；已跳过：' + platformSettings.formatLabels(skipped, '、');
      }
    }
    if (els.resetBtn) {
      els.resetBtn.disabled = saving || skipped.length === 0;
    }
  }

  async function refreshPermissionBadges() {
    if (!platformSettings || typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.contains !== 'function') {
      return;
    }
    var ids = platformSettings.getPlatformIds(syncCore);
    await Promise.all(ids.map(async function (pid) {
      var badge = els.permBadges[pid];
      if (!badge) return;
      var origins = platformSettings.originsForPlatforms(syncCore, [pid]);
      if (!origins.length) {
        badge.textContent = '按需授权';
        badge.classList.remove('is-granted');
        return;
      }
      try {
        var ok = !!(await chrome.permissions.contains({ origins: origins }));
        badge.textContent = ok ? '已授权' : '未授权（按需申请）';
        badge.classList.toggle('is-granted', ok);
      } catch (e) {
        badge.textContent = '按需授权';
        badge.classList.remove('is-granted');
      }
    }));
  }

  function readEnabledFromUi() {
    var enabled = {};
    var ids = platformSettings.getPlatformIds(syncCore);
    ids.forEach(function (pid) {
      enabled[pid] = els.toggles[pid] ? !!els.toggles[pid].checked : true;
    });
    return enabled;
  }

  async function persistEnabled(enabledMap, okText) {
    if (!platformSettings || saving) return;
    saving = true;
    showSaveError('');
    setSaveStatus('保存中…', false);
    if (els.resetBtn) els.resetBtn.disabled = true;
    try {
      var saved = await platformSettings.saveSettings(enabledMap, chrome, syncCore);
      renderSettings(saved);
      setSaveStatus(okText || '已保存到本机', false);
    } catch (err) {
      showSaveError('保存平台设置失败：' + ((err && err.message) || '本机存储不可用') + '，请重试。');
      setSaveStatus('保存失败', true);
      if (currentSettings) renderSettings(currentSettings);
    } finally {
      saving = false;
      if (currentSettings) renderSettings(currentSettings);
    }
  }

  function onToggleChange() {
    persistEnabled(readEnabledFromUi(), '已自动保存到本机');
  }

  function onResetDefaultClick() {
    var defaults = platformSettings.createDefaultSettings(syncCore);
    persistEnabled(defaults.enabled, '已恢复默认（全选三站）');
  }

  async function onOpenSyncClick(event) {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') return;
    event.preventDefault();
    var url = chrome.runtime.getURL('sync.html');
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
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  function subscribeChanges() {
    if (typeof chrome === 'undefined') return;
    if (chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function' && platformSettings) {
      chrome.storage.onChanged.addListener(function (changes, areaName) {
        if (areaName !== 'local' || !changes[platformSettings.STORAGE_KEY]) return;
        renderSettings(changes[platformSettings.STORAGE_KEY].newValue);
        setSaveStatus('已同步最新本机设置', false);
      });
    }
    if (chrome.permissions) {
      if (chrome.permissions.onAdded && typeof chrome.permissions.onAdded.addListener === 'function') {
        chrome.permissions.onAdded.addListener(function () { refreshPermissionBadges(); });
      }
      if (chrome.permissions.onRemoved && typeof chrome.permissions.onRemoved.addListener === 'function') {
        chrome.permissions.onRemoved.addListener(function () { refreshPermissionBadges(); });
      }
    }
  }

  function bindEvents() {
    Object.keys(els.toggles).forEach(function (pid) {
      if (els.toggles[pid]) els.toggles[pid].addEventListener('change', onToggleChange);
    });
    if (els.resetBtn) els.resetBtn.addEventListener('click', onResetDefaultClick);
    if (els.openSyncLink) els.openSyncLink.addEventListener('click', onOpenSyncClick);
  }

  async function init() {
    cacheEls();
    renderVersion();
    if (!platformSettings) {
      showSaveError('平台设置模块未加载，请重新打开扩展。');
      return;
    }
    bindEvents();
    subscribeChanges();
    var loaded = await platformSettings.loadSettings(chrome, syncCore);
    renderSettings(loaded);
    await refreshPermissionBadges();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
