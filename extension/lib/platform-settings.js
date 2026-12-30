/*
 * 齐取 · 同步平台选择与按平台权限范围辅助模块
 * 仅持久化用户勾选参与同步的平台白名单（默认三站全选），存储于 chrome.storage.local。
 * 不新增任何浏览器权限；按平台筛选权限时严格返回 QiquSyncCore.PERMISSION_ORIGINS 的子集。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquPlatformSettings = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'qiqu.platformSettings.v1';
  var DEFAULT_PLATFORM_IDS = ['taobao', 'jd', 'pdd'];

  var PLATFORM_META = {
    taobao: {
      id: 'taobao',
      label: '淘宝',
      fullLabel: '淘宝 / 天猫',
      desc: '同步当前浏览器已登录的淘宝、天猫待收货物流与取件码'
    },
    jd: {
      id: 'jd',
      label: '京东',
      fullLabel: '京东',
      desc: '同步当前浏览器已登录的京东待收货订单与物流取件信息'
    },
    pdd: {
      id: 'pdd',
      label: '拼多多',
      fullLabel: '拼多多',
      desc: '网页端风控较严，如担心触发登录或验证提醒可按需关闭',
      risky: true
    }
  };

  var FALLBACK_HOST_PATTERNS = {
    taobao: /(?:^|\.)(?:taobao|tmall|cainiao)\.(?:com|hk|cn)$/i,
    jd: /(?:^|\.)(?:jd|jdl|jdwl|360buy)\.(?:com|hk|cn)$/i,
    pdd: /(?:^|\.)(?:pinduoduo|yangkeduo)\.(?:com|cn)$/i
  };

  function getPlatformIds(syncCore) {
    if (syncCore && Array.isArray(syncCore.PLATFORM_IDS) && syncCore.PLATFORM_IDS.length) {
      return syncCore.PLATFORM_IDS.slice();
    }
    return DEFAULT_PLATFORM_IDS.slice();
  }

  function platformLabel(pid) {
    return (PLATFORM_META[pid] && PLATFORM_META[pid].label) || String(pid || '');
  }

  function formatLabels(ids, sep) {
    var list = Array.isArray(ids) ? ids : [];
    return list.map(platformLabel).filter(Boolean).join(sep || '、');
  }

  function createDefaultSettings(syncCore) {
    var enabled = {};
    getPlatformIds(syncCore).forEach(function (pid) {
      enabled[pid] = true;
    });
    return { version: 1, enabled: enabled, updatedAt: '' };
  }

  function normalizeSettings(raw, syncCore) {
    var ids = getPlatformIds(syncCore);
    var enabled = {};
    var src = raw && typeof raw === 'object' && raw.enabled && typeof raw.enabled === 'object'
      ? raw.enabled
      : null;
    ids.forEach(function (pid) {
      enabled[pid] = src && typeof src[pid] === 'boolean' ? src[pid] : true;
    });
    return {
      version: 1,
      enabled: enabled,
      updatedAt: raw && typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
    };
  }

  function getDefaultSelectedIds(syncCore) {
    return getPlatformIds(syncCore);
  }

  function getSelectedIds(settings, syncCore) {
    var norm = normalizeSettings(settings, syncCore);
    return getPlatformIds(syncCore).filter(function (pid) {
      return norm.enabled[pid] === true;
    });
  }

  function getSkippedIds(settings, syncCore) {
    var norm = normalizeSettings(settings, syncCore);
    return getPlatformIds(syncCore).filter(function (pid) {
      return norm.enabled[pid] !== true;
    });
  }

  function getLocalStorage(chromeApi) {
    var api = chromeApi || (typeof chrome !== 'undefined' ? chrome : null);
    if (api && api.storage && api.storage.local && typeof api.storage.local.get === 'function') {
      return api.storage.local;
    }
    return null;
  }

  function createEmptySettings(syncCore, errorMessage) {
    var enabled = {};
    getPlatformIds(syncCore).forEach(function (pid) {
      enabled[pid] = false;
    });
    return {
      version: 1,
      enabled: enabled,
      updatedAt: '',
      loadError: errorMessage || '读取平台设置失败'
    };
  }

  async function loadSettings(chromeApi, syncCore) {
    var local = getLocalStorage(chromeApi);
    if (!local) return createEmptySettings(syncCore, '本机存储不可用');
    try {
      var res = await local.get(STORAGE_KEY);
      var raw = res && Object.prototype.hasOwnProperty.call(res, STORAGE_KEY) ? res[STORAGE_KEY] : null;
      return normalizeSettings(raw, syncCore);
    } catch (e) {
      return createEmptySettings(syncCore, (e && e.message) || '读取平台设置失败');
    }
  }

  async function saveSettings(enabledMap, chromeApi, syncCore) {
    var local = getLocalStorage(chromeApi);
    var next = normalizeSettings({
      version: 1,
      enabled: enabledMap,
      updatedAt: new Date().toISOString()
    }, syncCore);
    if (!local || typeof local.set !== 'function') {
      throw new Error('本机存储不可用');
    }
    var payload = {};
    payload[STORAGE_KEY] = next;
    await local.set(payload);
    return next;
  }

  function parseOriginPattern(origin) {
    if (typeof origin !== 'string' || !origin) return null;
    var m = origin.match(/^(?:https?|\*):\/\/(\*\.)?([^/*]+)(?:\/(.*))?$/i);
    if (!m) return null;
    var isWildcard = !!m[1];
    var host = m[2].toLowerCase();
    var pathRaw = (m[3] || '').replace(/\*+/g, '');
    var path = '/' + pathRaw.replace(/^\/+/, '');
    return { isWildcard: isWildcard, host: host, path: path };
  }

  function hostMatchesPattern(hostname, parsed) {
    if (!hostname || !parsed) return false;
    var lower = hostname.toLowerCase();
    if (lower === parsed.host) return true;
    if (parsed.isWildcard && lower.length > parsed.host.length + 1) {
      return lower.slice(-(parsed.host.length + 1)) === '.' + parsed.host;
    }
    return false;
  }

  function originMatchesSite(syncCore, pid, origin, parsed) {
    var sites = syncCore && syncCore.SITES;
    var site = sites && sites[pid];
    if (site) {
      if (Array.isArray(site.permissionOrigins) && site.permissionOrigins.indexOf(origin) !== -1) return true;
      if (Array.isArray(site.origins) && site.origins.indexOf(origin) !== -1) return true;
      if (typeof site.startUrl === 'string' && parsed) {
        try {
          if (hostMatchesPattern(new URL(site.startUrl).hostname, parsed)) return true;
        } catch (e) { /* ignore */ }
      }
    }
    if (parsed && site && Array.isArray(site.domains)) return site.domains.indexOf(parsed.host) !== -1;
    return false;
  }

  function originsForPlatforms(syncCore, selectedIds) {
    var allOrigins = syncCore && Array.isArray(syncCore.PERMISSION_ORIGINS)
      ? syncCore.PERMISSION_ORIGINS.slice()
      : [];
    if (!allOrigins.length) return [];
    var allIds = getPlatformIds(syncCore);
    var wanted = Array.isArray(selectedIds)
      ? allIds.filter(function (pid) { return selectedIds.indexOf(pid) !== -1; })
      : [];
    if (!wanted.length) return [];
    if (wanted.length === allIds.length) return allOrigins.slice();

    var out = [];
    var seen = {};
    allOrigins.forEach(function (origin) {
      if (seen[origin]) return;
      var parsed = parseOriginPattern(origin);
      var matchedOwners = [];
      allIds.forEach(function (pid) {
        if (originMatchesSite(syncCore, pid, origin, parsed)) matchedOwners.push(pid);
      });
      if (!matchedOwners.length && parsed) {
        allIds.forEach(function (pid) {
          var rx = FALLBACK_HOST_PATTERNS[pid];
          if (rx && rx.test(parsed.host)) matchedOwners.push(pid);
        });
      }
      var belongsToWanted = matchedOwners.some(function (pid) {
        return wanted.indexOf(pid) !== -1;
      });
      if (belongsToWanted) {
        seen[origin] = true;
        out.push(origin);
      }
    });
    return out;
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_PLATFORM_IDS: DEFAULT_PLATFORM_IDS,
    PLATFORM_META: PLATFORM_META,
    getPlatformIds: getPlatformIds,
    platformLabel: platformLabel,
    formatLabels: formatLabels,
    createDefaultSettings: createDefaultSettings,
    normalizeSettings: normalizeSettings,
    getDefaultSelectedIds: getDefaultSelectedIds,
    getSelectedIds: getSelectedIds,
    getSkippedIds: getSkippedIds,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    originsForPlatforms: originsForPlatforms
  };
});
