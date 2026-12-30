/*
 * 齐取 · 页面适配层
 * 这里只负责在用户点击后，读取“当前活动标签页已渲染的可见文字”和当前选区。
 * 不点击页面、不滚动、不展开、不读取输入值/cookie/本地存储/URL 参数、不访问网络。
 * collectPage 与 readSelection 会被 chrome.scripting.executeScript 序列化后注入页面，
 * 因此两个函数必须完全自包含（不引用本文件外层变量）。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquAdapters = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function collectPage() {
    'use strict';
    var MAX_MAIN = 30000;
    var MAX_CARD = 5000;
    var MAX_CARDS = 12;
    var MAX_SCAN_ELEMENTS = 8000;

    function cleanText(value) {
      if (typeof value !== 'string') return '';
      return value
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    function elementVisible(el) {
      if (!el || el.nodeType !== 1) return false;
      try {
        var style = window.getComputedStyle(el);
        if (!style) return false;
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        if (style.opacity !== '' && parseFloat(style.opacity) === 0) return false;
        var rect = el.getBoundingClientRect();
        if (!rect || rect.width < 1 || rect.height < 1) return false;
      } catch (e) {
        return false;
      }
      return true;
    }

    function strongSignal(text) {
      return /(取件码|取货码|取件号|提货码|领取码|自提码|运单号|运单编号|快递单号|物流单号|包裹单号|JD[A-Za-z0-9]{8,}|SF\d{10,}|YT\d{10,}|JT\d{10,})/.test(text);
    }

    function depthOf(el) {
      var d = 0;
      var cur = el;
      while (cur && cur.parentElement && d < 60) {
        d++;
        cur = cur.parentElement;
      }
      return d;
    }

    // 找出“同级多个卡片，每个卡片都含一个强标识”的重复区块；仅在整页无法作为单件解析时，
    // 上层才会用这些区块分别解析。检测失败时返回空数组，由上层拒绝整页合并。
    function findCardBlocks(body) {
      var SKIP = {
        SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, SVG: 1, PATH: 1, OPTION: 1,
        HEAD: 1, LINK: 1, META: 1, BR: 1, HR: 1, IMG: 1, INPUT: 1, TEXTAREA: 1,
        SELECT: 1, BUTTON: 1, CANVAS: 1, VIDEO: 1, AUDIO: 1, IFRAME: 1
      };
      var all = body.getElementsByTagName('*');
      var limit = Math.min(all.length, MAX_SCAN_ELEMENTS);
      var groups = [];
      var groupMap = new Map();

      for (var i = 0; i < limit; i++) {
        var el = all[i];
        if (!el || !el.tagName || SKIP[el.tagName]) continue;
        if (/^(NAV|HEADER|FOOTER)$/.test(el.tagName)) continue;
        var tc = el.textContent || '';
        if (tc.length < 25 || tc.length > 9000) continue;
        if (!strongSignal(tc)) continue;
        if (el.closest) {
          try {
            if (el.closest('nav,header,footer')) continue;
          } catch (e) { /* ignore */ }
        }
        var parent = el.parentElement;
        if (!parent) continue;
        var entry = groupMap.get(parent);
        if (!entry) {
          entry = { items: [], depth: depthOf(parent) };
          groupMap.set(parent, entry);
          groups.push(entry);
        }
        entry.items.push(el);
      }

      var cardSets = [];
      for (var g = 0; g < groups.length; g++) {
        var group = groups[g];
        if (group.items.length < 2) continue;
        var texts = [];
        var total = 0;
        for (var j = 0; j < group.items.length && texts.length < MAX_CARDS; j++) {
          var node = group.items[j];
          if (!elementVisible(node)) continue;
          var raw = node.innerText || node.textContent || '';
          var text = cleanText(raw);
          if (text.length < 25) continue;
          if (text.length > MAX_CARD) text = text.slice(0, MAX_CARD);
          if (!strongSignal(text)) continue;
          texts.push(text);
          total += text.length;
        }
        if (texts.length >= 2) {
          cardSets.push({ texts: texts, count: texts.length, depth: group.depth, total: total });
        }
      }

      if (!cardSets.length) return [];
      cardSets.sort(function (a, b) {
        return (b.count - a.count) || (b.depth - a.depth) || (a.total - b.total);
      });
      return cardSets[0].texts;
    }

    var body = document.body;
    if (!body) {
      return { mainText: '', cards: [], truncated: false };
    }

    var rawMain = '';
    try {
      rawMain = body.innerText || body.textContent || '';
    } catch (e) {
      rawMain = '';
    }
    var mainText = cleanText(rawMain);
    var truncated = false;
    if (mainText.length > MAX_MAIN) {
      mainText = mainText.slice(0, MAX_MAIN);
      truncated = true;
    }

    var cards = [];
    try {
      cards = findCardBlocks(body);
    } catch (e2) {
      cards = [];
    }

    return { mainText: mainText, cards: cards, truncated: truncated };
  }

  function readSelection() {
    'use strict';
    try {
      var sel = window.getSelection ? window.getSelection() : null;
      if (!sel) return '';
      var text = sel.toString() || '';
      return text.slice(0, 60000);
    } catch (e) {
      return '';
    }
  }

  return {
    collectPage: collectPage,
    readSelection: readSelection
  };
});
