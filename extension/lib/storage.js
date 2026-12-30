/*
 * 齐取 · 存储适配层（chrome.storage.local）
 * 只读写 STORAGE_KEY 下的脱敏记录数组；不保存原文，不使用同步存储区域。
 * 纯逻辑全部委托给 QiquCore；本文件可注入 chromeApi 以便 Node 合成测试。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../core/qiqu-core.js'), function () {
      return typeof globalThis !== 'undefined' ? globalThis : {};
    });
  } else {
    root.QiquStorage = factory(root.QiquCore, function () { return root; });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core, getRoot) {
  'use strict';

  var STORAGE_KEY = core.STORAGE_KEY;

  function getArea(chromeApi) {
    var api = chromeApi || getRoot().chrome;
    if (!api || !api.storage || !api.storage.local) {
      var err = new Error('当前环境不支持本机存储（chrome.storage.local）。');
      err.code = 'STORAGE_UNAVAILABLE';
      throw err;
    }
    return api.storage.local;
  }

  async function loadRecords(chromeApi) {
    var area = getArea(chromeApi);
    var result = await area.get(STORAGE_KEY);
    var raw = result && Object.prototype.hasOwnProperty.call(result, STORAGE_KEY) ? result[STORAGE_KEY] : [];
    return core.sanitizeRecords(raw);
  }

  async function writeRecords(records, chromeApi) {
    var area = getArea(chromeApi);
    var payload = {};
    payload[STORAGE_KEY] = core.sanitizeRecords(records);
    await area.set(payload);
    return payload[STORAGE_KEY];
  }

  function mergeOptions(options) {
    var opts = options || {};
    return {
      chromeApi: opts.chromeApi,
      now: opts.now === undefined ? new Date() : opts.now
    };
  }

  // 校验全部草稿后才读取/写入；单次写入。返回 {added, updated, unchanged, results, records}
  async function saveDrafts(drafts, options) {
    if (!Array.isArray(drafts) || drafts.length === 0) {
      var emptyErr = new Error('没有可保存的记录。');
      emptyErr.code = 'EMPTY_DRAFTS';
      throw emptyErr;
    }
    var opts = mergeOptions(options);
    // 先全部构建校验：任何一条无效都不写入
    var built = drafts.map(function (draft) {
      return core.buildRecord(draft, { now: opts.now });
    });

    var records = await loadRecords(opts.chromeApi);
    var results = [];
    var added = 0, updated = 0, unchanged = 0;
    for (var i = 0; i < built.length; i++) {
      var res = core.mergeRecord(records, built[i], { now: opts.now });
      records = res.records;
      results.push({
        action: res.action,
        key: res.key,
        record: res.record
      });
      if (res.action === 'added') added++;
      else if (res.action === 'updated') updated++;
      else unchanged++;
      if (records.length > core.MAX_RECORDS) {
        var limitErr = new Error('本机记录数量已达上限（' + core.MAX_RECORDS + ' 条），请先删除不需要的记录。');
        limitErr.code = 'STORAGE_LIMIT';
        throw limitErr;
      }
    }
    if (added > 0 || updated > 0) {
      await writeRecords(records, opts.chromeApi);
    }
    return {
      added: added,
      updated: updated,
      unchanged: unchanged,
      results: results,
      records: records
    };
  }

  async function markPicked(key, options) {
    var opts = mergeOptions(options);
    var records = await loadRecords(opts.chromeApi);
    var res = core.markRecordPicked(records, key, { now: opts.now });
    if (res.changed) {
      await writeRecords(res.records, opts.chromeApi);
    }
    return res;
  }

  async function removeRecord(key, options) {
    var opts = mergeOptions(options);
    var records = await loadRecords(opts.chromeApi);
    var res = core.deleteRecord(records, key);
    if (res.changed) {
      await writeRecords(res.records, opts.chromeApi);
    }
    return res;
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    loadRecords: loadRecords,
    writeRecords: writeRecords,
    saveDrafts: saveDrafts,
    markPicked: markPicked,
    removeRecord: removeRecord
  };
});
