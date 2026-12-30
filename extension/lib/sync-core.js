/*
 * 齐取 v2 · 多站同步纯逻辑（浏览器扩展页面与页面驱动共用）
 * 只做 URL/文案/安全控件判定，不发请求、不读写存储、不接触 Cookie/认证信息。
 * 所有 URL 只取 https + hostname + pathname 做白名单校验，不记录、不返回查询参数或 hash。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquSyncCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PERMISSION_ORIGINS = [
    'https://*.taobao.com/*',
    'https://*.jd.com/*',
    'https://*.yangkeduo.com/*',
    'https://*.pinduoduo.com/*'
  ];

  var PLATFORM_IDS = ['taobao', 'jd', 'pdd'];

  // 只存控制标记/锁/同步页标签页 ID，不含任何页面 URL、订单号、取件码或原文。
  var SESSION_KEYS = {
    LOCK: 'qiqu.sync.lock',
    AUTOSTART: 'qiqu.sync.autostart',
    TAB: 'qiqu.sync.tab'
  };

  // 淘宝真实物流页：只在确切主机 + 大小写敏感路径上放行，仅 https 且默认端口。
  var TAOBAO_MARKET_LOGISTICS_HOST = 'market.m.taobao.com';
  var TAOBAO_MARKET_LOGISTICS_PATH_RE = /^\/app\/dinamic\/pc-trade-logistics\/home\.html$/;
  var TAOBAO_MARKET_LOGISTICS_BASE = 'https://market.m.taobao.com/app/dinamic/pc-trade-logistics/home.html?orderId=';
  var TAOBAO_ORDER_ID_RE = /^\d{18,19}$/;

  var SITES = {
    taobao: {
      id: 'taobao',
      label: '淘宝',
      domains: ['taobao.com'],
      startUrl: 'https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm',
      listHosts: ['buyertrade.taobao.com'],
      listPathRe: /^\/trade\/itemlist\/list_bought_items\.htm$/,
      detailRules: [
        { hosts: ['detail.i56.taobao.com'], exact: true, pathRe: /^\/trace\/trace_detail\.htm$/ },
        { hosts: [TAOBAO_MARKET_LOGISTICS_HOST], exact: true, pathRe: TAOBAO_MARKET_LOGISTICS_PATH_RE },
        {
          hosts: ['buyertrade.taobao.com', 'trade.taobao.com', 'wuliu.taobao.com', 'h5.m.taobao.com', 'm.taobao.com'],
          pathRe: /^\/(?:trade\/detail\/|user\/order_detail\.htm$|user\/logistics|wuliu\/|logistics\/)/i
        }
      ],
      loginHosts: ['login.taobao.com', 'passport.taobao.com', 'login.tmall.com', 'passport.tmall.com'],
      loginPathRe: /^\/(?:member\/login|login|signin|passport)(?:[./_-]|$)/i,
      captchaHosts: ['sec.taobao.com', 'baxia.taobao.com', 'punish.taobao.com'],
      captchaPathRe: /(?:_____tmd_____|^\/punish|^\/sec\/|^\/captcha|^\/verify)/i
    },
    jd: {
      id: 'jd',
      label: '京东',
      domains: ['jd.com'],
      startUrl: 'https://order.jd.com/center/list.action',
      listHosts: ['order.jd.com'],
      listPathRe: /^\/center\/list\.action$/,
      detailRules: [
        { hosts: ['details.jd.com'], exact: true, pathRe: /^\/normal\/item\.action$/ },
        { hosts: ['wl.jd.com'], pathRe: /^\/track(?:\.action)?(?:\/|$)/i },
        { hosts: ['track.jd.com'], pathRe: /^\/(?:track|tracking|waybill|detail|$)/i },
        { hosts: ['order.jd.com'], pathRe: /^\/center\/(?:orderDetail|order_detail|detail|order\/)/i },
        { hosts: ['m.jd.com'], pathRe: /^\/order\/(?:orderDetail|detail|track|logistics)/i }
      ],
      loginHosts: ['passport.jd.com', 'passport.m.jd.com', 'plogin.m.jd.com', 'login.jd.com'],
      loginPathRe: /^\/(?:uc\/login|login|newlogin|passport)(?:[./_-]|$)/i,
      captchaHosts: ['cfe.m.jd.com', 'verify.jd.com', 'aq.jd.com'],
      captchaPathRe: /(?:^\/captcha|^\/verify|^\/risk|^\/challenge)/i
    },
    pdd: {
      id: 'pdd',
      label: '拼多多',
      domains: ['yangkeduo.com', 'pinduoduo.com'],
      startUrl: 'https://mobile.yangkeduo.com/orders.html',
      listHosts: ['mobile.yangkeduo.com'],
      listPathRe: /^\/orders\.html$/,
      detailRules: [
        {
          hosts: ['mobile.yangkeduo.com', 'www.yangkeduo.com', 'mobile.pinduoduo.com', 'www.pinduoduo.com'],
          pathRe: /^\/(?:goods_express\.html|order_detail\.html|logistics\.html)$/i
        }
      ],
      loginHosts: ['mms.pinduoduo.com', 'passport.yangkeduo.com', 'passport.pinduoduo.com'],
      loginPathRe: /^\/(?:login|signin|passport)(?:[./_-]|$)/i,
      captchaHosts: ['verify.pinduoduo.com', 'captcha.pinduoduo.com'],
      captchaPathRe: /(?:^\/captcha|^\/verify|^\/risk|^\/antispam|anti_content)/i
    }
  };

  var LOGIN_TEXT_RE = /(?:请先登录|请登录后|登录后查看|登录后继续|登录已过期|登录已失效|登录状态已失效|请重新登录|账号登录|密码登录|短信登录|扫码登录|手机验证码登录|欢迎登录|亲，请登录|立即登录)/;
  var CAPTCHA_TEXT_RE = /(?:请完成验证|请完成安全验证|安全验证|人机验证|滑块验证|拖动滑块|滑动验证|请按住滑块|请完成下方验证|点击完成验证|访问验证|行为验证|验证码验证|操作过于频繁|检测到异常访问)/;
  var PERMISSION_TEXT_RE = /(?:没有权限|无权限|暂无权限|权限不足|访问受限|拒绝访问|禁止访问|403\s*Forbidden|Access\s+Denied)/i;
  var EMPTY_TEXT_RE = /(?:(?:没有|暂无|未找到|没找到|没有找到|未查询到|无)\s*(?:任何|相关的?|相应的?|符合条件的?|匹配的?)?\s*(?:待(?:确认)?收货(?:\/使用)?的?|该状态下的?)?\s*订单|暂无订单|没有订单|暂时没有订单|当前暂无订单|暂无相关订单|没有找到相关订单|没有找到订单|无相关订单|没有符合条件的(?:宝贝|商品|订单)|(?:暂无|暂时没有|没有找到)符合条件的(?:宝贝|商品|订单)|最近没有下过订单|还没有.{0,8}订单|暂无待收货|空空如也)/;

  // 明确“暂无物流信息/暂无物流详情/暂无物流记录/暂无物流轨迹”等才属于已检查无物流；
  // 单独的“暂无”或“暂无取件码/暂无物流单号”都不能当作无物流。
  var EXPLICIT_NO_LOGISTICS_RE = /(?:(?:暂无|暂时没有|暂时无|没有|尚无|查无|无)(?:相关|任何)?(?:快递|包裹)?物流(?!(?:单号|单|运单|取件码|快递员|电话))(?:\s*(?:信息|详情|记录|轨迹|数据|跟踪))?|(?:物流|包裹物流|快递物流)(?:信息|详情|记录|轨迹)\s*(?:暂无|为空|暂时没有|没有))/;

  var DANGEROUS_ACTION_RE = /(?:确认收货|确认签收|确认验货|确认付款|立即付款|去支付|付款|支付|取消订单|取消申请|取消|删除订单|删除|申请退款|退款|退货|售后|修改订单|修改地址|联系客服|再次购买|加入购物车|提交订单|评价|晒单|查看发票|催发货|延期收货|拒收)/;

  var SAFE_DETAIL_LABELS = [
    '查看物流', '物流详情', '查看物流详情', '查看包裹物流', '物流跟踪',
    '查看跟踪', '京东物流跟踪', '跟踪物流', '查看配送信息', '查看运单',
    '跟踪', '订单跟踪', '物流信息'
  ];
  var SAFE_CLOSE_LABELS = ['关闭', '关闭弹窗', '关闭详情', '收起', '返回', '返回列表', '返回订单', '返回上一页'];
  var SAFE_NEXT_LABELS = ['下一页', '下页', 'next', 'nextpage', '›', '»', '>'];
  var SAFE_MORE_LABELS = ['加载更多', '加载更多订单', '查看更多订单', '点击加载更多', '显示更多订单'];

  function cleanText(value) {
    if (typeof value !== 'string') return '';
    return value
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function oneLine(value) {
    return cleanText(String(value == null ? '' : value)).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // 去除空白、统一大小写，用作安全控件精确比对；不用于宽松包含判断。
  function compactLabel(value) {
    return oneLine(value).replace(/\s+/g, '').toLowerCase();
  }

  var CONTROL_ARROW_CHARS = '>＞›»→〉⟩❯❮‹«←<＜▶▷▸►▻◀◁◂◄⇨⇒➜➤➔➣➥➦⟶⟹↗↘➡';
  var CONTROL_ARROW_TRAIL_RE = new RegExp('[' + CONTROL_ARROW_CHARS + ']+$');
  var CONTROL_ARROW_LEAD_RE = new RegExp('^[' + CONTROL_ARROW_CHARS + ']+');
  // 真实站点按钮常在文字前后夹带图标字体（私用区字符）或几何箭头，仅剥离这些装饰字形，不放过任何中文/字母额外文案。
  var CONTROL_ICON_LEAD_RE = /^[\uE000-\uF8FF\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]+/;
  var CONTROL_ICON_TRAIL_RE = /[\uE000-\uF8FF\u2190-\u21FF\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]+$/;

  function normalizeControlLabel(value) {
    var s = oneLine(value);
    s = s.replace(CONTROL_ARROW_TRAIL_RE, '').trim();
    s = s.replace(CONTROL_ARROW_LEAD_RE, '').trim();
    s = s.replace(CONTROL_ICON_TRAIL_RE, '').trim();
    s = s.replace(CONTROL_ICON_LEAD_RE, '').trim();
    return s;
  }

  function hostMatches(host, base) {
    return host === base || host.slice(-(base.length + 1)) === '.' + base;
  }

  function parseHttpsUrl(urlString) {
    if (typeof urlString !== 'string' || !urlString) return null;
    var parsed;
    try {
      parsed = new URL(urlString);
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    var hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname) return null;
    return {
      hostname: hostname,
      pathname: parsed.pathname || '/'
    };
  }

  function inDomains(hostname, domains) {
    for (var i = 0; i < domains.length; i++) {
      if (hostMatches(hostname, domains[i])) return true;
    }
    return false;
  }

  function hostInList(hostname, hosts) {
    for (var i = 0; i < hosts.length; i++) {
      if (hostname === hosts[i] || hostMatches(hostname, hosts[i])) return true;
    }
    return false;
  }

  function urlKind(platform, urlString) {
    var site = SITES[platform];
    if (!site) return 'unsupported';
    var parsed = parseHttpsUrl(urlString);
    if (!parsed) return 'unsupported';
    if (!inDomains(parsed.hostname, site.domains)) return 'unsupported';
    if (hostInList(parsed.hostname, site.loginHosts) || site.loginPathRe.test(parsed.pathname)) return 'login';
    if (hostInList(parsed.hostname, site.captchaHosts) || site.captchaPathRe.test(parsed.pathname)) return 'captcha';
    if (site.listHosts.indexOf(parsed.hostname) !== -1 && site.listPathRe.test(parsed.pathname)) return 'list';
    for (var i = 0; i < site.detailRules.length; i++) {
      var rule = site.detailRules[i];
      var hostOk = rule.exact ? rule.hosts.indexOf(parsed.hostname) !== -1 : hostInList(parsed.hostname, rule.hosts);
      if (hostOk && rule.pathRe.test(parsed.pathname)) return 'detail';
    }
    return 'unsupported';
  }

  function isListUrl(platform, urlString) {
    return urlKind(platform, urlString) === 'list';
  }

  function isPlatformHost(platform, urlString) {
    var site = SITES[platform];
    if (!site) return false;
    var parsed = parseHttpsUrl(urlString);
    return !!parsed && inDomains(parsed.hostname, site.domains);
  }

  function isDetailUrl(platform, urlString) {
    return urlKind(platform, urlString) === 'detail';
  }

  // 淘宝订单号必须保持纯数字字符串（绝不经 Number 转换），避免 18/19 位订单号精度丢失。
  function isValidTaobaoOrderId(orderId) {
    return typeof orderId === 'string' && TAOBAO_ORDER_ID_RE.test(orderId);
  }

  function buildTaobaoOrderLogisticsUrl(orderId) {
    if (!isValidTaobaoOrderId(orderId)) return '';
    var url = TAOBAO_MARKET_LOGISTICS_BASE + orderId;
    if (!isDetailUrl('taobao', url)) return '';
    return url;
  }

  // 只把明确的空操作 javascript: 地址视为无目标链接；其它 javascript: 一律不可信。
  function isBenignNoOpHref(href) {
    var s = String(href == null ? '' : href).trim();
    if (!s || s.charAt(0) === '#') return true;
    return /^javascript:\s*(?:(?:void\s*(?:\(\s*0\s*\)|0))|(?:return\s+false)|;)?\s*;?$/i.test(s);
  }

  // 只返回固定页面类型（logistics/order），不返回 URL 或路径原文，供调试诊断区分可信订单页/物流页。
  function classifyDetailPage(platform, urlString) {
    if (urlKind(platform, urlString) !== 'detail') return '';
    var parsed = parseHttpsUrl(urlString);
    if (!parsed) return '';
    if (platform === 'taobao') {
      if (parsed.hostname === 'wuliu.taobao.com' || parsed.hostname === 'detail.i56.taobao.com' ||
        (parsed.hostname === TAOBAO_MARKET_LOGISTICS_HOST && TAOBAO_MARKET_LOGISTICS_PATH_RE.test(parsed.pathname)) ||
        /^\/(?:user\/logistics|\/?logistics\/|wuliu\/|trace\/trace_detail\.htm$)/i.test(parsed.pathname)) {
        return 'logistics';
      }
      return 'order';
    }
    if (platform === 'jd') {
      if (parsed.hostname === 'wl.jd.com' || parsed.hostname === 'track.jd.com') return 'logistics';
      return 'order';
    }
    if (platform === 'pdd') {
      if (/^\/(?:goods_express|logistics)\.html$/i.test(parsed.pathname)) return 'logistics';
      return 'order';
    }
    return '';
  }

  function isLoginOrCaptchaUrl(platform, urlString) {
    var kind = urlKind(platform, urlString);
    return kind === 'login' || kind === 'captcha';
  }

  // 只接受页面中指向同平台、可信只读物流/订单详情路径的链接；解析后的完整地址仅留在内存中。
  function resolveTrustedDetailUrl(platform, href, baseUrl) {
    if (typeof href !== 'string') return '';
    var raw = href.trim();
    if (!raw || raw.charAt(0) === '#' || /^javascript:/i.test(raw) || /^data:/i.test(raw) || /^blob:/i.test(raw)) return '';
    var resolved;
    try {
      resolved = new URL(raw, baseUrl);
    } catch (e) {
      return '';
    }
    if (!isDetailUrl(platform, resolved.href)) return '';
    return resolved.href;
  }

  // 分页/筛选直链只接受同平台精确列表主机 + 精确列表路径，查询参数仅短暂留在内存。
  function resolveTrustedListUrl(platform, href, baseUrl) {
    if (typeof href !== 'string') return '';
    var raw = href.trim();
    if (!raw || raw.charAt(0) === '#' || /^javascript:/i.test(raw) || /^data:/i.test(raw) || /^blob:/i.test(raw)) return '';
    var resolved;
    try {
      resolved = new URL(raw, baseUrl);
    } catch (e) {
      return '';
    }
    if (!isListUrl(platform, resolved.href)) return '';
    return resolved.href;
  }

  function detectPageState(platform, urlString, visibleText) {
    var kind = urlKind(platform, urlString);
    if (kind === 'login') return 'login';
    if (kind === 'captcha') return 'captcha';
    var text = cleanText(typeof visibleText === 'string' ? visibleText : '').slice(0, 60000);
    if (CAPTCHA_TEXT_RE.test(text)) return 'captcha';
    if (LOGIN_TEXT_RE.test(text)) return 'login';
    if (PERMISSION_TEXT_RE.test(text)) return 'permission_denied';
    return 'ok';
  }

  function looksLikeEmptyList(visibleText) {
    var text = cleanText(typeof visibleText === 'string' ? visibleText : '').slice(0, 30000);
    return EMPTY_TEXT_RE.test(text);
  }

  function isExplicitNoLogisticsText(visibleText) {
    var text = oneLine(typeof visibleText === 'string' ? visibleText : '');
    if (!text) return false;
    return EXPLICIT_NO_LOGISTICS_RE.test(text);
  }

  function looksLikeNonEmptyOrderPage(visibleText) {
    var text = oneLine(visibleText);
    if (!text || text.length < 8) return false;
    if (EMPTY_TEXT_RE.test(text)) return false;
    return /(?:(?:子单号|订单号|订单编号)\s*[:：]?\s*\d{6,}|查看物流|(?:实付款|合计)\s*[:：]?\s*[￥¥\d]|\d+件商品)/.test(text);
  }

  // 待收货筛选标签精确匹配：待收货 / 待收货(2) / 待收货（2） / 待收货/使用 / 待收货/自提 / 待确认收货 / 待收货2。
  function isPendingReceiptFilterLabel(text) {
    var s = compactLabel(text);
    if (!s) return false;
    if (!/^(?:待收货(?:\/(?:使用|自提))?|待确认收货)(?:(?:\(|（)\d+(?:\)|）)|(?:\[\d+\])|(?:【\d+】)|\d+)?$/.test(s)) return false;
    // “待确认收货”是筛选标签，不是“确认收货”动作按钮。
    return !DANGEROUS_ACTION_RE.test(s.replace(/^待确认收货/, '待收货'));
  }

  // 从精确“待收货(2)”筛选标签提取页面声明数量；无数量或非精确标签返回 0。
  function pendingReceiptFilterCount(text) {
    var s = compactLabel(text);
    if (!isPendingReceiptFilterLabel(s)) return 0;
    var m = /^(?:待收货(?:\/(?:使用|自提))?|待确认收货)(?:[\(（\[【](\d+)[\)）\]】]|(\d+))?$/.exec(s);
    if (!m) return 0;
    var n = parseInt(m[1] || m[2] || '0', 10);
    return n > 0 && n <= 9999 ? n : 0;
  }

  function hasPendingCardSignal(text) {
    var s = compactLabel(text);
    if (!s) return false;
    if (/(?:交易成功|交易关闭|已完成|已收货|已签收|已取消|已退款|待付款|待发货)/.test(s)) {
      // 卡片里可能有“确认收货”按钮或历史状态；明确待收货仍是待收货卡片，但不能只凭历史词判断。
      return /(?:待收货|待确认收货)(?!地址)/.test(s);
    }
    return /(?:待收货|待确认收货)(?!地址)/.test(s);
  }

  function isDangerousControlText(text) {
    return DANGEROUS_ACTION_RE.test(oneLine(text));
  }

  function isSafeDetailControlLabel(text) {
    var raw = oneLine(text);
    if (!raw || isDangerousControlText(raw)) return '';
    var normalized = compactLabel(normalizeControlLabel(raw));
    for (var i = 0; i < SAFE_DETAIL_LABELS.length; i++) {
      if (normalized === compactLabel(SAFE_DETAIL_LABELS[i])) return SAFE_DETAIL_LABELS[i];
    }
    return '';
  }

  function isSafeCloseControlLabel(text, ariaLabel) {
    var candidates = [normalizeControlLabel(text), normalizeControlLabel(ariaLabel)];
    for (var c = 0; c < candidates.length; c++) {
      var raw = candidates[c];
      if (!raw) continue;
      if (isDangerousControlText(raw)) continue;
      var normalized = compactLabel(raw);
      if (normalized === '×' || normalized === '✕' || normalized === 'x') return '关闭';
      if (normalized === compactLabel('关闭窗口')) return '关闭';
      for (var i = 0; i < SAFE_CLOSE_LABELS.length; i++) {
        if (normalized === compactLabel(SAFE_CLOSE_LABELS[i])) return SAFE_CLOSE_LABELS[i];
      }
    }
    return '';
  }

  function isSafeNextPageLabel(text) {
    var s = compactLabel(normalizeControlLabel(text));
    if (!s || isDangerousControlText(s)) return false;
    for (var i = 0; i < SAFE_NEXT_LABELS.length; i++) {
      if (s === compactLabel(SAFE_NEXT_LABELS[i])) return true;
    }
    return false;
  }

  function isSafeLoadMoreLabel(text) {
    var s = compactLabel(normalizeControlLabel(text));
    if (!s || isDangerousControlText(s)) return false;
    if (/商品|推荐|优惠|活动|红包/.test(s)) return false;
    for (var i = 0; i < SAFE_MORE_LABELS.length; i++) {
      if (s === compactLabel(SAFE_MORE_LABELS[i])) return true;
    }
    return false;
  }

  function isSafePackageTabLabel(text) {
    var s = compactLabel(text);
    if (!s || isDangerousControlText(s)) return false;
    return /^(?:包裹|快件|运单)\d+(?:\/\d+)?$/.test(s) ||
      /^第\d+个(?:包裹|快件)$/.test(s) ||
      /^包裹[一二三四五六七八九十]+$/.test(s);
  }

  /* -------------------- v6 外卖订单识别（仅淘宝/京东正式待收货） -------------------- */
  // 只用于内存中的卡片级判定：不保存、不上传正文。普通商品名（外卖袋/盒/券）、
  // 零食、闪购/秒送/即时配送、单独“骑手”字样和普通快递都不足以判定为外卖。
  var TAKEOUT_PRODUCT_SUFFIX_RE = /^(?:订单|单|配送)?(?:券|代金券|优惠券|抵扣券|红包|袋|包装袋|包装盒|包装箱|包装|盒|餐盒|杯|纸袋|贴纸|标签|小票|打印纸|打印机|打印|文具|餐具|服装|工作服|衣服|骑手服|制服|头盔|保温袋|保温箱|保温|箱|包|雨衣|工牌|玩具|模型|摆件|手机壳|鼠标垫|海报|广告|招牌|灯箱|菜单|立牌|收银|货架|柜台|柜|餐车|推车|椅|桌|台|口|窗口|设备|机|神器|装备|软件|教程|卡|会员|账号|月卡|年卡|会员卡|同款|专用|款|周边|定制|配件|零件|用品|工具|材料|超市|便利店|买药|药店|水果|生鲜|买菜)/;
  var TAKEOUT_TYPE_TOKEN_RE = /(?:take[-_]?out|take[-_]?away|waimai|food[-_]?delivery|fooddelivery)/i;
  var TAKEOUT_ELEME_TOKEN_RE = /(?:^|[^a-z0-9])eleme(?:$|[^a-z0-9])/i;
  var TAKEOUT_TYPE_PRODUCT_GUARD_RE = /(?:coupon|券|bag|袋|box|盒|pack|包装)/i;
  var TAKEOUT_SERVICE_TERM_RE = /(?:京东外卖|淘宝外卖|天猫外卖|饿了么外卖|美团外卖|外卖订单|外卖专送|外卖配送订单|外卖配送单|外卖配送中|外卖配送员|餐饮外卖|饿了么|(?:(?:订单|交易|服务|业务|配送|履约)(?:类型|方式|分类|标签)|订单分类|订单标签|服务标签)(?:为|是|[:：])?外卖|(?:类型|分类|标签)(?:为|是|[:：])外卖)/g;
  var TAKEOUT_DELIVERY_TERM_RE = /(?:骑手(?:已|正在)?(?:接单|取餐|取货|到店|离店|到商家|前往商家|前往门店|配送中|配送|送餐中|送餐|已送达|送达)|配送骑手(?:已|正在)?(?:接单|取餐|配送中|送餐中|已送达|送达)|送餐员(?:已|正在)?(?:接单|取餐|送餐中|配送中|已送达|送达)?|正在送餐|送餐中|骑手送餐|(?:商家|门店)?(?:已|待|正在|完成)?出餐(?:中|完成|完毕|时间|状态|进度)?|(?:已|待|正在)?备餐(?:中|完成|完毕)?|餐品(?:已|正在)?(?:制作|备餐|出餐|配送|送达))/g;
  var TAKEOUT_EXACT_LABELS = {
    '外卖': true,
    '外卖订单': true,
    '外卖单': true,
    '外卖专送': true,
    '外卖配送': true,
    '京东外卖': true,
    '淘宝外卖': true,
    '天猫外卖': true,
    '饿了么': true,
    '饿了么外卖': true,
    '美团外卖': true
  };

  function hasGuardedTakeoutTerm(compactText, termRe) {
    var s = String(compactText || '');
    var m;
    termRe.lastIndex = 0;
    while ((m = termRe.exec(s)) !== null) {
      var after = s.slice(termRe.lastIndex);
      if (!TAKEOUT_PRODUCT_SUFFIX_RE.test(after)) return true;
      if (m.index === termRe.lastIndex) termRe.lastIndex++;
    }
    return false;
  }

  function isTakeoutOrderText(platform, text) {
    if (platform !== 'taobao' && platform !== 'jd') return false;
    var s = oneLine(text);
    if (!s) return false;
    var compact = s.replace(/\s+/g, '').toLowerCase();
    if (hasGuardedTakeoutTerm(compact, TAKEOUT_SERVICE_TERM_RE)) return true;
    if (hasGuardedTakeoutTerm(compact, TAKEOUT_DELIVERY_TERM_RE)) return true;
    return false;
  }

  // 结构化类型/服务标签/属性值：类名中的 takeout/waimai/eleme、data-* 值、
  // aria/title 文案或卡片内独立的小标签文字（例如仅一个“外卖”徽标）。
  function isTakeoutStructuredValue(value) {
    var raw = oneLine(value);
    if (!raw) return false;
    if (TAKEOUT_TYPE_TOKEN_RE.test(raw) || TAKEOUT_ELEME_TOKEN_RE.test(raw)) {
      if (!TAKEOUT_TYPE_PRODUCT_GUARD_RE.test(raw)) return true;
    }
    var compact = raw.replace(/\s+/g, '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(TAKEOUT_EXACT_LABELS, compact)) return true;
    if (hasGuardedTakeoutTerm(compact, TAKEOUT_SERVICE_TERM_RE)) return true;
    if (hasGuardedTakeoutTerm(compact, TAKEOUT_DELIVERY_TERM_RE)) return true;
    return false;
  }

  function isTakeoutOrder(platform, text, structuredHints) {
    if (platform !== 'taobao' && platform !== 'jd') return false;
    if (structuredHints) {
      var values = [];
      if (Array.isArray(structuredHints)) {
        values = structuredHints;
      } else if (typeof structuredHints === 'object') {
        var keys = ['typeTokens', 'labels', 'attributes'];
        for (var k = 0; k < keys.length; k++) {
          var list = structuredHints[keys[k]];
          if (Array.isArray(list)) values = values.concat(list);
        }
      }
      for (var i = 0; i < values.length; i++) {
        if (isTakeoutStructuredValue(values[i])) return true;
      }
    }
    return isTakeoutOrderText(platform, text);
  }

  // 供测试/调用方核对权限清单，不包含全站匹配、http、cookies/debugger 等。
  function permissionOriginForHost(hostname) {
    var h = String(hostname || '').toLowerCase();
    if (hostMatches(h, 'taobao.com')) return 'https://*.taobao.com/*';
    if (hostMatches(h, 'jd.com')) return 'https://*.jd.com/*';
    if (hostMatches(h, 'yangkeduo.com')) return 'https://*.yangkeduo.com/*';
    if (hostMatches(h, 'pinduoduo.com')) return 'https://*.pinduoduo.com/*';
    return '';
  }

  return {
    PERMISSION_ORIGINS: PERMISSION_ORIGINS,
    PLATFORM_IDS: PLATFORM_IDS,
    SESSION_KEYS: SESSION_KEYS,
    SITES: SITES,
    LOGIN_TEXT_RE: LOGIN_TEXT_RE,
    CAPTCHA_TEXT_RE: CAPTCHA_TEXT_RE,
    PERMISSION_TEXT_RE: PERMISSION_TEXT_RE,
    EMPTY_TEXT_RE: EMPTY_TEXT_RE,
    EXPLICIT_NO_LOGISTICS_RE: EXPLICIT_NO_LOGISTICS_RE,
    DANGEROUS_ACTION_RE: DANGEROUS_ACTION_RE,
    SAFE_DETAIL_LABELS: SAFE_DETAIL_LABELS,
    SAFE_CLOSE_LABELS: SAFE_CLOSE_LABELS,

    cleanText: cleanText,
    oneLine: oneLine,
    compactLabel: compactLabel,
    normalizeControlLabel: normalizeControlLabel,
    parseHttpsUrl: parseHttpsUrl,
    urlKind: urlKind,
    isListUrl: isListUrl,
    isDetailUrl: isDetailUrl,
    isValidTaobaoOrderId: isValidTaobaoOrderId,
    buildTaobaoOrderLogisticsUrl: buildTaobaoOrderLogisticsUrl,
    isBenignNoOpHref: isBenignNoOpHref,
    classifyDetailPage: classifyDetailPage,
    isPlatformHost: isPlatformHost,
    isLoginOrCaptchaUrl: isLoginOrCaptchaUrl,
    resolveTrustedDetailUrl: resolveTrustedDetailUrl,
    resolveTrustedListUrl: resolveTrustedListUrl,
    detectPageState: detectPageState,
    looksLikeEmptyList: looksLikeEmptyList,
    isExplicitNoLogisticsText: isExplicitNoLogisticsText,
    looksLikeNonEmptyOrderPage: looksLikeNonEmptyOrderPage,
    isPendingReceiptFilterLabel: isPendingReceiptFilterLabel,
    pendingReceiptFilterCount: pendingReceiptFilterCount,
    hasPendingCardSignal: hasPendingCardSignal,
    isDangerousControlText: isDangerousControlText,
    isSafeDetailControlLabel: isSafeDetailControlLabel,
    isSafeCloseControlLabel: isSafeCloseControlLabel,
    isSafeNextPageLabel: isSafeNextPageLabel,
    isSafeLoadMoreLabel: isSafeLoadMoreLabel,
    isSafePackageTabLabel: isSafePackageTabLabel,
    isTakeoutOrderText: isTakeoutOrderText,
    isTakeoutStructuredValue: isTakeoutStructuredValue,
    isTakeoutOrder: isTakeoutOrder,
    permissionOriginForHost: permissionOriginForHost
  };
});
