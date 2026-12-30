(function () {
  'use strict';

  var core = globalThis.QiquCore || {};
  var storage = globalThis.QiquStorage;
  var PREF_KEY = 'qiqu_dashboard_prefs_v1';
  var PLAT_ORDER = ['taobao', 'tmall', 'jd', 'pdd'];
  var POINT_NOISE = /(菜鸟驿站|妈妈驿站|兔喜生活|兔喜|丰巢智能柜|丰巢快递柜|丰巢柜|丰巢|快递柜|智能柜|自提柜|自提点|代收点|服务站|驿站|营业部|超市|门店)/g;

  function readPrefs() {
    var def = { theme: 'system', sortMode: 'platform', pickedOpen: false, guideDismissed: false };
    try {
      var raw = globalThis.localStorage && localStorage.getItem(PREF_KEY);
      if (!raw) return def;
      var p = JSON.parse(raw);
      if (p && (p.theme === 'system' || p.theme === 'light' || p.theme === 'dark')) def.theme = p.theme;
      if (p && (p.sortMode === 'platform' || p.sortMode === 'location')) def.sortMode = p.sortMode;
      if (p && typeof p.pickedOpen === 'boolean') def.pickedOpen = p.pickedOpen;
      if (p && typeof p.guideDismissed === 'boolean') def.guideDismissed = p.guideDismissed;
    } catch (e) {}
    return def;
  }

  function savePrefs(prefs) {
    try { if (globalThis.localStorage) localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (e) {}
  }

  function applyTheme(mode) {
    if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
    else delete document.documentElement.dataset.theme;
  }

  var state = { records: [], query: '', platform: 'all', loadError: '', loadSeq: 0, prefs: readPrefs() };
  applyTheme(state.prefs.theme);
  var els = {}, toastTimer = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function icon(id) {
    var sprite = document.querySelector('.svg-sprite');
    var ns = sprite && sprite.namespaceURI;
    var s = ns ? document.createElementNS(ns, 'svg') : document.createElement('svg');
    s.setAttribute('class', 'ic');
    s.setAttribute('aria-hidden', 'true');
    var u = ns ? document.createElementNS(ns, 'use') : document.createElement('use');
    u.setAttribute('href', '#' + id);
    s.appendChild(u);
    return s;
  }

  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }

  function showToast(msg, isErr) {
    if (!els.toast) return;
    clear(els.toast);
    if (toastTimer) clearTimeout(toastTimer);
    var item = el('div', 'toast-item' + (isErr ? ' is-err' : ''), msg);
    els.toast.appendChild(item);
    requestAnimationFrame(function () { item.classList.add('is-show'); });
    toastTimer = setTimeout(function () {
      item.classList.remove('is-show');
      setTimeout(function () { if (item.parentNode === els.toast) els.toast.removeChild(item); }, 200);
    }, 2200);
  }

  async function copyText(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    try {
      var ta = el('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'copy-helper';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) { return false; }
  }

  function platKey(r) { return r && r.platform ? String(r.platform) : 'other'; }
  function platLabel(p) { return core.platformLabel ? core.platformLabel(p) : (p || '其他'); }
  function fmtIso(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    if (core.formatBeijingDateTime) return core.formatBeijingDateTime(d).slice(0, 16);
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
  function fmtEvt(v) { return typeof v === 'string' && v.length >= 16 ? v.slice(0, 16) : (v || ''); }
  function timeVal(r) {
    return Date.parse(r.updatedAt || '') || Date.parse(String(r.eventAt || '').replace(' ', 'T')) || 0;
  }

  function normPoint(s) {
    return String(s || '').replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    }).toLowerCase().replace(/[\s()（）【】\[\]<>《》·,，。:：;；\-_/]+/g, '');
  }

  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    var map = Object.create(null), hit = 0, i;
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
    for (i = 0; i < a.length - 1; i++) { var g = a.slice(i, i + 2); map[g] = (map[g] || 0) + 1; }
    for (i = 0; i < b.length - 1; i++) { var k = b.slice(i, i + 2); if (map[k] > 0) { hit++; map[k]--; } }
    return (2 * hit) / (a.length + b.length - 2);
  }

  function pointSim(a, b) {
    var na = normPoint(a), nb = normPoint(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    var sa = na.replace(POINT_NOISE, ''), sb = nb.replace(POINT_NOISE, '');
    var x = sa.length >= 2 && sb.length >= 2 ? sa : na;
    var y = sa.length >= 2 && sb.length >= 2 ? sb : nb;
    var sc = dice(x, y);
    if (x.length >= 3 && y.length >= 3 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) sc = Math.max(sc, 0.75);
    return sc;
  }

  function groupRecords(list) {
    if (state.prefs.sortMode === 'location') {
      var withPt = [], noPt = [], clusters = [];
      list.forEach(function (r) { if ((r.pickupPoint || '').trim()) withPt.push(r); else noPt.push(r); });
      withPt.sort(function (a, b) { return timeVal(b) - timeVal(a); });
      withPt.forEach(function (r) {
        var pt = r.pickupPoint.trim(), best = null, bestSc = 0;
        clusters.forEach(function (c) {
          c.pts.forEach(function (cp) {
            var sc = pointSim(pt, cp);
            if (sc > bestSc) { bestSc = sc; best = c; }
          });
        });
        if (best && bestSc >= 0.42) {
          best.items.push(r);
          if (best.pts.indexOf(pt) === -1) best.pts.push(pt);
        } else {
          clusters.push({ pts: [pt], items: [r], maxT: timeVal(r) });
        }
      });
      clusters.sort(function (a, b) { return (b.items.length - a.items.length) || (b.maxT - a.maxT) || a.pts[0].localeCompare(b.pts[0], 'zh-CN'); });
      var out = clusters.map(function (c) {
        var label = c.pts.slice().sort(function (a, b) { return a.length - b.length; })[0];
        return { label: label, items: c.items, fuzzy: c.pts.length > 1, unknown: false };
      });
      if (noPt.length) out.push({ label: '未提供取件位置', items: noPt.sort(function (a, b) { return timeVal(b) - timeVal(a); }), fuzzy: false, unknown: true });
      return out;
    }
    var buckets = Object.create(null);
    list.forEach(function (r) { var k = platKey(r); (buckets[k] = buckets[k] || []).push(r); });
    return Object.keys(buckets).sort(function (a, b) {
      var ia = PLAT_ORDER.indexOf(a), ib = PLAT_ORDER.indexOf(b);
      if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return platLabel(a).localeCompare(platLabel(b), 'zh-CN');
    }).map(function (k) {
      return { label: platLabel(k), items: buckets[k].sort(function (a, b) { return timeVal(b) - timeVal(a); }), fuzzy: false, unknown: false };
    });
  }

  function makeCopyBtn(text, label, toastMsg, cls) {
    var b = el('button', cls);
    b.type = 'button';
    b.appendChild(icon('i-copy'));
    var sp = el('span', '', label);
    b.appendChild(sp);
    b.addEventListener('click', async function () {
      var ok = await copyText(text);
      showToast(ok ? toastMsg : '复制失败，请手动选中复制', !ok);
      if (ok) {
        sp.textContent = '已复制';
        b.classList.add('is-copied');
        setTimeout(function () { if (sp.isConnected) { sp.textContent = label; b.classList.remove('is-copied'); } }, 1400);
      }
    });
    return b;
  }

  function buildMeta(r, allowTrackCopy) {
    var row = el('div', 'meta-row');
    row.appendChild(el('span', 'tag tag-plat', platLabel(r.platform)));
    if (r.carrier) row.appendChild(el('span', 'tag', r.carrier));
    var tn = (r.trackingNo || '').trim();
    if (tn) {
      if (allowTrackCopy) row.appendChild(makeCopyBtn(tn, tn, '运单号已复制', 'tag tag-copy'));
      else row.appendChild(el('span', 'tag tag-mono', tn));
    }
    if (r.packageCount > 0) row.appendChild(el('span', 'tag', '包裹 ' + (r.packageIndex > 0 ? r.packageIndex : 1) + '/' + r.packageCount));
    return row;
  }

  function buildFoot(r) {
    var foot = el('div', 'card-foot');
    var sum = (r.summary || (core.DEFAULT_SUMMARY && core.DEFAULT_SUMMARY[r.status]) || '').trim();
    var ev = fmtEvt(r.eventAt);
    foot.appendChild(el('span', 'card-summary', sum + (ev ? ' · ' + ev : '')));
    var up = fmtIso(r.updatedAt);
    if (up) foot.appendChild(el('span', 'card-time', '更新 ' + up));
    return foot;
  }

  function buildPendingCard(r) {
    var card = el('article', 'card card-pending');
    var code = (r.pickupCode || '').trim(), pt = (r.pickupPoint || '').trim(), tn = (r.trackingNo || '').trim();
    var box = el('div', 'code-box' + (code ? '' : ' is-empty'));
    var main = el('div', 'code-main');
    main.appendChild(el('span', 'code-kicker', code ? '取件码' : '取件信息'));
    main.appendChild(el('strong', 'code-val', code || '无取件码'));
    box.appendChild(main);
    if (code) box.appendChild(makeCopyBtn(code, '复制', '取件码已复制', 'btn btn-primary btn-sm copy-btn'));
    else if (tn) box.appendChild(makeCopyBtn(tn, '复制单号', '运单号已复制', 'btn btn-soft btn-sm copy-btn'));
    card.appendChild(box);

    var loc = el('div', 'loc-row');
    var locMain = el('div', 'loc-main');
    locMain.appendChild(icon('i-pin'));
    locMain.appendChild(el('span', 'loc-text' + (pt ? '' : ' is-muted'), pt || '取件位置未提供'));
    loc.appendChild(locMain);
    if (pt) loc.appendChild(makeCopyBtn(pt, '复制位置', '取件位置已复制', 'btn btn-ghost btn-sm'));
    card.appendChild(loc);
    card.appendChild(buildMeta(r, true));
    card.appendChild(buildFoot(r));
    return card;
  }

  function buildCompactCard(r, isPicked) {
    var card = el('article', 'card ' + (isPicked ? 'card-picked' : 'card-transit'));
    card.appendChild(buildMeta(r, !isPicked));
    var pt = (r.pickupPoint || '').trim();
    if (pt) {
      var loc = el('div', 'compact-loc');
      loc.appendChild(icon('i-pin'));
      loc.appendChild(el('span', '', pt));
      card.appendChild(loc);
    }
    card.appendChild(buildFoot(r));
    return card;
  }

  function renderStage(host, list, mode, emptyText) {
    clear(host);
    if (!list.length) { host.appendChild(el('p', 'stage-empty', emptyText)); return; }
    var frag = document.createDocumentFragment();
    groupRecords(list).forEach(function (g) {
      var wrap = el('div', 'group-block');
      var head = el('div', 'group-head');
      head.appendChild(el('h3', 'group-title' + (g.unknown ? ' is-muted' : ''), g.label));
      head.appendChild(el('span', 'group-cnt', g.items.length + ' 件'));
      if (g.fuzzy) head.appendChild(el('span', 'group-fuzzy', '相近地点合并'));
      wrap.appendChild(head);
      var grid = el('div', mode === 'pending' ? 'card-grid' : 'card-grid is-compact');
      g.items.forEach(function (r) {
        grid.appendChild(mode === 'pending' ? buildPendingCard(r) : buildCompactCard(r, mode === 'picked'));
      });
      wrap.appendChild(grid);
      frag.appendChild(wrap);
    });
    host.appendChild(frag);
  }

  function renderChips() {
    clear(els.platformBar);
    var counts = Object.create(null);
    state.records.forEach(function (r) { var k = platKey(r); counts[k] = (counts[k] || 0) + 1; });
    var keys = Object.keys(counts).sort(function (a, b) {
      var ia = PLAT_ORDER.indexOf(a), ib = PLAT_ORDER.indexOf(b);
      return ia !== ib ? (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) : platLabel(a).localeCompare(platLabel(b), 'zh-CN');
    });
    if (state.platform !== 'all' && !counts[state.platform]) state.platform = 'all';
    [['all', '全部平台', state.records.length]].concat(keys.map(function (k) { return [k, platLabel(k), counts[k]]; })).forEach(function (item) {
      var active = state.platform === item[0];
      var btn = el('button', 'chip' + (active ? ' is-active' : ''), item[1] + ' ' + item[2]);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.addEventListener('click', function () { state.platform = item[0]; render(); });
      els.platformBar.appendChild(btn);
    });
  }

  function syncControls() {
    els.themeBtns.forEach(function (b) {
      var on = b.dataset.themeOpt === state.prefs.theme;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    [els.sortPlatform, els.sortLocation].forEach(function (b) {
      var on = b.dataset.sort === state.prefs.sortMode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    els.sortNote.classList.toggle('is-highlight', state.prefs.sortMode === 'location');
    els.guideCard.hidden = !!state.prefs.guideDismissed;
    els.pickedPanel.hidden = !state.prefs.pickedOpen;
    els.pickedToggle.setAttribute('aria-expanded', state.prefs.pickedOpen ? 'true' : 'false');
    els.pickedToggle.classList.toggle('is-open', state.prefs.pickedOpen);
    els.pickedToggleText.textContent = state.prefs.pickedOpen ? '收起' : '展开查看';
    els.searchClear.hidden = !state.query;
  }

  function render() {
    syncControls();
    renderChips();
    var maxMs = 0, maxIso = '';
    state.records.forEach(function (r) { var ms = Date.parse(r.updatedAt || ''); if (ms > maxMs) { maxMs = ms; maxIso = r.updatedAt; } });
    els.lastUpdated.textContent = maxIso ? ('最近记录更新：' + fmtIso(maxIso)) : '最近记录更新：暂无记录';

    var totals = core.countByStatus ? core.countByStatus(state.records) : { pending: 0, transit: 0, picked: 0 };
    els.statPending.textContent = String(totals.pending || 0);
    els.statTransit.textContent = String(totals.transit || 0);
    els.statPicked.textContent = String(totals.picked || 0);

    els.errorBar.hidden = !state.loadError;
    els.errorBar.textContent = state.loadError ? ('读取本机存储失败：' + state.loadError) : '';

    var tokens = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    var filtered = state.records.filter(function (r) {
      if (state.platform !== 'all' && platKey(r) !== state.platform) return false;
      if (!tokens.length) return true;
      var hay = [r.pickupCode, r.pickupPoint, r.trackingNo, r.carrier, r.summary, platLabel(r.platform), r.platform].join(' ').toLowerCase();
      return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
    });

    clear(els.globalEmpty);
    var isFiltered = state.platform !== 'all' || tokens.length > 0;
    if (!state.records.length || !filtered.length) {
      els.globalEmpty.hidden = false;
      els.secPending.hidden = els.secTransit.hidden = els.secPicked.hidden = true;
      var box = el('div', 'empty-card');
      box.appendChild(icon('i-box'));
      if (!state.records.length) {
        box.appendChild(el('h3', '', '还没有本机快递记录'));
        box.appendChild(el('p', '', '不预置示例数据，所有记录仅存本机。点击“一键同步”读取当前浏览器已登录账号的待收货包裹。'));
        var act = el('div', 'empty-actions');
        var aSync = el('a', 'btn btn-primary', '打开同步页'); aSync.href = 'sync.html'; aSync.target = '_blank'; aSync.rel = 'noopener';
        var aMng = el('a', 'btn btn-soft', '打开清单管理'); aMng.href = 'manage.html'; aMng.target = '_blank'; aMng.rel = 'noopener';
        act.appendChild(aSync); act.appendChild(aMng); box.appendChild(act);
      } else {
        box.appendChild(el('h3', '', '没有匹配的快递记录'));
        box.appendChild(el('p', '', '尝试更换搜索关键词或切换到“全部平台”。'));
        var clr = el('button', 'btn btn-soft', '清除筛选'); clr.type = 'button';
        clr.addEventListener('click', function () { state.query = ''; state.platform = 'all'; els.searchInput.value = ''; render(); });
        box.appendChild(clr);
      }
      els.globalEmpty.appendChild(box);
      return;
    }

    els.globalEmpty.hidden = true;
    els.secPending.hidden = els.secTransit.hidden = els.secPicked.hidden = false;
    var pending = [], transit = [], picked = [];
    filtered.forEach(function (r) {
      if (r.status === 'pending') pending.push(r);
      else if (r.status === 'transit') transit.push(r);
      else if (r.status === 'picked') picked.push(r);
    });
    els.cntPending.textContent = isFiltered ? (pending.length + ' / ' + totals.pending) : String(pending.length);
    els.cntTransit.textContent = isFiltered ? (transit.length + ' / ' + totals.transit) : String(transit.length);
    els.cntPicked.textContent = isFiltered ? (picked.length + ' / ' + totals.picked) : String(picked.length);
    renderStage(els.listPending, pending, 'pending', transit.length ? '当前没有待取件，' + transit.length + ' 件包裹正在运输中。' : '当前没有待取件。');
    renderStage(els.listTransit, transit, 'transit', '暂无运输中包裹。');
    renderStage(els.listPicked, picked, 'picked', '暂无已取件记录。');
  }

  async function load(silent) {
    var seq = ++state.loadSeq;
    if (!storage || typeof storage.loadRecords !== 'function') {
      state.loadError = '未加载存储模块（lib/storage.js）'; render(); return;
    }
    try {
      var list = await storage.loadRecords();
      if (seq !== state.loadSeq) return;
      state.records = Array.isArray(list) ? list : [];
      state.loadError = '';
    } catch (e) {
      if (seq !== state.loadSeq) return;
      state.loadError = (e && e.message) || '请稍后重试';
      if (!silent) showToast('读取记录失败', true);
    }
    render();
  }

  function init() {
    ['last-updated', 'stat-pending', 'stat-transit', 'stat-picked', 'search-input', 'search-clear', 'sort-platform', 'sort-location', 'platform-bar', 'sort-note', 'error-bar', 'global-empty', 'sec-pending', 'sec-transit', 'sec-picked', 'cnt-pending', 'cnt-transit', 'cnt-picked', 'list-pending', 'list-transit', 'list-picked', 'picked-toggle', 'picked-toggle-text', 'picked-panel', 'guide-card', 'guide-open-btn', 'guide-close-btn', 'toast'].forEach(function (id) {
      var camel = id.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
      els[camel] = document.getElementById(id);
    });
    els.themeBtns = Array.prototype.slice.call(document.querySelectorAll('[data-theme-opt]'));
    els.themeBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        state.prefs.theme = b.dataset.themeOpt; applyTheme(state.prefs.theme); savePrefs(state.prefs); syncControls();
      });
    });
    [els.sortPlatform, els.sortLocation].forEach(function (b) {
      b.addEventListener('click', function () {
        state.prefs.sortMode = b.dataset.sort; savePrefs(state.prefs); render();
      });
    });
    els.searchInput.addEventListener('input', function () { state.query = els.searchInput.value; render(); });
    els.searchClear.addEventListener('click', function () { state.query = ''; els.searchInput.value = ''; els.searchInput.focus(); render(); });
    els.pickedToggle.addEventListener('click', function () { state.prefs.pickedOpen = !state.prefs.pickedOpen; savePrefs(state.prefs); syncControls(); });
    els.guideCloseBtn.addEventListener('click', function () { state.prefs.guideDismissed = true; savePrefs(state.prefs); syncControls(); });
    els.guideOpenBtn.addEventListener('click', function () { state.prefs.guideDismissed = !state.prefs.guideDismissed; savePrefs(state.prefs); syncControls(); });
    Array.prototype.slice.call(document.querySelectorAll('[data-jump]')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = document.getElementById(btn.dataset.jump);
        if (btn.dataset.jump === 'sec-picked' && !state.prefs.pickedOpen) { state.prefs.pickedOpen = true; savePrefs(state.prefs); syncControls(); }
        if (target && !target.hidden) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    if (globalThis.chrome && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area === 'local' && changes && storage && Object.prototype.hasOwnProperty.call(changes, storage.STORAGE_KEY)) load(true);
      });
    }
    load(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
