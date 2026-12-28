/*
 * 齐取 v2 · 多站同步纯逻辑（浏览器扩展页面与页面驱动共用）
 * 只做 URL/文案/安全控件判定，不发请求、不读写存储、不接触 Cookie/认证信息。
 * 所有 URL 只取 https + hostname + pathname 做白名单校验，不记录、不返回查询参数或 hash。
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.QiquSyncCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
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
      listHosts: ['mobile.yangkeduo.com', 'mobile.pinduoduo.com', 'www.yangkeduo.com'],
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
  var LIST_LOADING_TEXT_RE = /(?:加载中|正在加载|载入中|请稍候|数据加载|loading)/i;
  var MODULE_LOGISTICS_CONTEXT_RE = /(?:物流|快递|运单|取件|取货|提货|自提|领件|领取地点|提取码|驿站|快递柜|代收|签收|包裹|快件|派送|运输|揽收|待取)/;
  var MODULE_SENSITIVE_CONTEXT_RE = /(?:收货地址|收件地址|收货人|收件人|联系人|姓名|联系地址|手机|电话|身份证|银行卡|验证码|密码|支付|付款|交易|确认收货|订单号|订单编号|交易号|1[3-9]\d{9})/;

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

  /* -------------------- 平台模块 v1：声明式内置规则（只收窄） -------------------- */
  // 模块数据由 Android 以 JSON 字符串传入 root.__qiquBuiltinModulesJson；
  // 本内核只用 QiquPlatformModuleCore 校验并映射到既有正则对象，绝不编译模块提供的正则。
  var KERNEL_SITES = SITES;
  var MODULE_CORE = root && root.QiquPlatformModuleCore ? root.QiquPlatformModuleCore : null;
  var BUILTIN_MODULE_IDS = ['taobao', 'jd', 'pdd'];
  var ACTIVE_MODULES = { taobao: null, jd: null, pdd: null };
  var MODULE_STATUS = {};
  var EFFECTIVE_CONFIGS = {};
  var CARRIER_NOISE_ALIASES = [
    '京东物流', '京东快递', '京东快运', '顺丰速运', '顺丰快递', '顺丰速递', '顺丰',
    '韵达快递', '韵达速递', '韵达快运', '韵达', '中通快递', '中通速递', '中通快运', '中通',
    '圆通速递', '圆通快递', '圆通', '申通快递', '申通速递', '申通', '极兔速递', '极兔快递', '极兔',
    '中国邮政EMS', 'EMS特快专递', '邮政特快专递', '邮政EMS', 'EMS', '邮政快递包裹', '邮政包裹',
    '中国邮政', '邮政', '德邦快递', '德邦物流', '德邦', '菜鸟速递', '菜鸟直送', '丹鸟',
    '丰网速运', '丰网', '百世快递', '百世快运', '百世汇通', '百世', '宅急送', '跨越速运', '跨越',
    '安能物流', '安能', '优速快递', '优速物流', '优速', '天天快递', '递四方', '4PX', '顺心捷达',
    '信丰物流', '信丰', '壹米滴答', '中铁快运'
  ];

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function cloneValue(value) {
    if (Array.isArray(value)) {
      var arr = [];
      for (var i = 0; i < value.length; i++) arr.push(cloneValue(value[i]));
      return arr;
    }
    if (isPlainObject(value)) {
      var out = {};
      var keys = Object.keys(value);
      for (var j = 0; j < keys.length; j++) out[keys[j]] = cloneValue(value[keys[j]]);
      return out;
    }
    return value;
  }

  function cloneSiteConfig(site) {
    return {
      id: site.id,
      label: site.label,
      domains: site.domains.slice(),
      startUrl: site.startUrl,
      listHosts: site.listHosts.slice(),
      listPathRe: site.listPathRe,
      detailRules: site.detailRules.map(function (rule) {
        return { hosts: rule.hosts.slice(), exact: !!rule.exact, pathRe: rule.pathRe };
      }),
      loginHosts: site.loginHosts.slice(),
      loginPathRe: site.loginPathRe,
      captchaHosts: site.captchaHosts.slice(),
      captchaPathRe: site.captchaPathRe
    };
  }

  function resolveKernelDetailRe(siteId, baseSite, moduleRule) {
    if (!MODULE_CORE || typeof MODULE_CORE.resolveDetailRuleIndex !== 'function') return null;
    var idx = MODULE_CORE.resolveDetailRuleIndex(siteId, moduleRule);
    if (idx < 0 || idx >= baseSite.detailRules.length) return null;
    var baseRule = baseSite.detailRules[idx];
    return { hosts: moduleRule.hosts.slice(), exact: moduleRule.exact === true, pathRe: baseRule.pathRe };
  }

  function narrowSiteConfig(site, mod) {
    var out = cloneSiteConfig(site);
    out.domains = mod.scope.allowedDomains.slice();
    out.listHosts = mod.scope.listHosts.slice();
    out.loginHosts = mod.scope.loginHosts.slice();
    out.captchaHosts = mod.scope.captchaHosts.slice();
    var rules = [];
    for (var i = 0; i < mod.scope.detailRules.length; i++) {
      var resolved = resolveKernelDetailRe(site.id, site, mod.scope.detailRules[i]);
      if (resolved) rules.push(resolved);
    }
    if (!rules.length) return null;
    out.detailRules = rules;
    return out;
  }

  function compactForModule(value) {
    return oneLine(value).replace(/\s+/g, '').toLowerCase();
  }

  function intersectKernelLabels(kernelLabels, moduleLabels, canonicalList) {
    var out = [];
    if (!Array.isArray(moduleLabels)) return kernelLabels.slice();
    var moduleSet = {};
    for (var i = 0; i < moduleLabels.length; i++) moduleSet[compactForModule(moduleLabels[i])] = true;
    for (var j = 0; j < canonicalList.length; j++) {
      if (moduleSet[compactForModule(canonicalList[j])]) out.push(canonicalList[j]);
    }
    return out;
  }

  function defaultExtractConfig() {
    return {
      recommendCutoffHeadings: [],
      carrierPromoNoiseWords: [],
      extraCurrentStatusKeywords: [],
      extraHistoryStatusKeywords: [],
      pickupCodeLabels: [],
      pickupPlaceLabels: [],
      emptyListLabels: [],
      detailSectionSelectors: [],
      traceSectionSelectors: [],
      waybillLabels: [],
      carrierLabels: []
    };
  }

  function buildEffectiveConfig(platform) {
    var mod = ACTIVE_MODULES[platform] || null;
    var fallbackPddMenu = platform === 'pdd' ? ['更多'] : [];
    if (!mod) {
      return {
        active: false,
        moduleId: '',
        moduleVersion: '',
        maxTargets: 5,
        scopeFilter: '',
        safeActionLabels: SAFE_DETAIL_LABELS.slice(),
        safeCloseLabels: SAFE_CLOSE_LABELS.slice(),
        safeSecondaryMenuLabels: fallbackPddMenu,
        allowSymbolClose: true,
        cardHints: { selectorHints: [], singleOrderIdGuard: true, excludeTakeout: platform !== 'pdd' },
        directLinkConfig: null,
        windowOpenConfig: null,
        spaModalConfig: null,
        extract: defaultExtractConfig()
      };
    }
    var actionLabels = intersectKernelLabels(SAFE_DETAIL_LABELS, mod.driver.safeActionLabels, SAFE_DETAIL_LABELS);
    var closeLabels = intersectKernelLabels(SAFE_CLOSE_LABELS, mod.driver.safeCloseLabels, SAFE_CLOSE_LABELS);
    var secondary = [];
    if (platform === 'pdd' && mod.driver.spaModalConfig) {
      var approved = ['更多'];
      secondary = intersectKernelLabels(approved, mod.driver.spaModalConfig.secondaryMenuLabels, approved);
    }
    var extract = defaultExtractConfig();
    if (mod.extract) {
      extract.recommendCutoffHeadings = mod.extract.recommendCutoffHeadings.slice();
      extract.carrierPromoNoiseWords = mod.extract.carrierPromoNoiseWords.slice();
      extract.extraCurrentStatusKeywords = mod.extract.extraCurrentStatusKeywords.slice();
      extract.extraHistoryStatusKeywords = mod.extract.extraHistoryStatusKeywords.slice();
      if (Array.isArray(mod.extract.pickupCodeLabels)) extract.pickupCodeLabels = mod.extract.pickupCodeLabels.slice();
      if (Array.isArray(mod.extract.pickupPlaceLabels)) extract.pickupPlaceLabels = mod.extract.pickupPlaceLabels.slice();
      if (Array.isArray(mod.extract.emptyListLabels)) extract.emptyListLabels = mod.extract.emptyListLabels.slice();
      if (Array.isArray(mod.extract.detailSectionSelectors)) extract.detailSectionSelectors = mod.extract.detailSectionSelectors.slice();
      if (Array.isArray(mod.extract.traceSectionSelectors)) extract.traceSectionSelectors = mod.extract.traceSectionSelectors.slice();
      if (Array.isArray(mod.extract.waybillLabels)) extract.waybillLabels = mod.extract.waybillLabels.slice();
      if (Array.isArray(mod.extract.carrierLabels)) extract.carrierLabels = mod.extract.carrierLabels.slice();
    }
    var hasCloseSymbol = false;
    for (var c = 0; c < closeLabels.length; c++) {
      if (closeLabels[c] === '关闭') { hasCloseSymbol = true; break; }
    }
    return {
      active: true,
      moduleId: mod.meta.id,
      moduleVersion: mod.meta.version,
      maxTargets: mod.driver.maxTargets,
      scopeFilter: mod.driver.scopeFilter,
      safeActionLabels: actionLabels,
      safeCloseLabels: closeLabels,
      safeSecondaryMenuLabels: secondary,
      allowSymbolClose: hasCloseSymbol,
      cardHints: cloneValue(mod.driver.cardHints),
      directLinkConfig: mod.driver.directLinkConfig ? cloneValue(mod.driver.directLinkConfig) : null,
      windowOpenConfig: mod.driver.windowOpenConfig ? cloneValue(mod.driver.windowOpenConfig) : null,
      spaModalConfig: mod.driver.spaModalConfig ? cloneValue(mod.driver.spaModalConfig) : null,
      extract: cloneValue(extract)
    };
  }

  function refreshEffectiveConfigs() {
    for (var i = 0; i < BUILTIN_MODULE_IDS.length; i++) {
      var id = BUILTIN_MODULE_IDS[i];
      EFFECTIVE_CONFIGS[id] = buildEffectiveConfig(id);
    }
  }

  function setGenericModuleFailure(errors) {
    for (var i = 0; i < BUILTIN_MODULE_IDS.length; i++) {
      var id = BUILTIN_MODULE_IDS[i];
      MODULE_STATUS[id] = { active: false, fallback: true, errors: errors.slice() };
    }
    ACTIVE_MODULES = { taobao: null, jd: null, pdd: null };
    SITES = KERNEL_SITES;
    refreshEffectiveConfigs();
  }

  function initializeBuiltinModules() {
    MODULE_STATUS = {};
    ACTIVE_MODULES = { taobao: null, jd: null, pdd: null };
    var raw = root && typeof root.__qiquBuiltinModulesJson === 'string' ? root.__qiquBuiltinModulesJson : '';
    if (!raw) {
      for (var n = 0; n < BUILTIN_MODULE_IDS.length; n++) {
        MODULE_STATUS[BUILTIN_MODULE_IDS[n]] = { active: false, fallback: true, errors: [] };
      }
      SITES = KERNEL_SITES;
      refreshEffectiveConfigs();
      return;
    }
    if (!MODULE_CORE || typeof MODULE_CORE.parseBuiltinBundleText !== 'function') {
      setGenericModuleFailure(['MODULE_CORE_MISSING']);
      return;
    }
    var result;
    try {
      result = MODULE_CORE.parseBuiltinBundleText(raw);
    } catch (e) {
      setGenericModuleFailure(['MODULE_BUNDLE_PARSE_FAILED']);
      return;
    }
    if (!result || typeof result !== 'object') {
      setGenericModuleFailure(['MODULE_BUNDLE_PARSE_FAILED']);
      return;
    }
    if (Array.isArray(result.errors) && result.errors.length) {
      setGenericModuleFailure(result.errors.slice(0, 8));
      return;
    }
    var activeCount = 0;
    var nextSites = {};
    for (var i = 0; i < BUILTIN_MODULE_IDS.length; i++) {
      var id = BUILTIN_MODULE_IDS[i];
      var mod = result.modules && hasOwn(result.modules, id) ? result.modules[id] : null;
      if (!mod) {
        var moduleErrors = result.rejected && result.rejected[id] ? result.rejected[id] : [];
        MODULE_STATUS[id] = {
          active: false,
          fallback: true,
          errors: Array.isArray(moduleErrors) ? moduleErrors.slice(0, 8) : []
        };
        nextSites[id] = KERNEL_SITES[id];
        continue;
      }
      var narrowed = narrowSiteConfig(KERNEL_SITES[id], mod);
      if (!narrowed) {
        MODULE_STATUS[id] = { active: false, fallback: true, errors: ['KERNEL_RULE_BIND_FAILED'] };
        nextSites[id] = KERNEL_SITES[id];
        continue;
      }
      ACTIVE_MODULES[id] = mod;
      MODULE_STATUS[id] = { active: true, fallback: false, errors: [] };
      nextSites[id] = narrowed;
      activeCount++;
    }
    SITES = activeCount > 0 ? {
      taobao: nextSites.taobao,
      jd: nextSites.jd,
      pdd: nextSites.pdd
    } : KERNEL_SITES;
    refreshEffectiveConfigs();
  }

  function getActiveModule(platform) {
    return hasOwn(ACTIVE_MODULES, platform) ? ACTIVE_MODULES[platform] : null;
  }

  function getModuleStatus(platform) {
    if (platform) {
      return hasOwn(MODULE_STATUS, platform) ? cloneValue(MODULE_STATUS[platform]) : null;
    }
    var out = {};
    for (var i = 0; i < BUILTIN_MODULE_IDS.length; i++) {
      out[BUILTIN_MODULE_IDS[i]] = cloneValue(MODULE_STATUS[BUILTIN_MODULE_IDS[i]] || { active: false, fallback: true, errors: [] });
    }
    return out;
  }

  function getEffectiveDriverConfig(platform) {
    return hasOwn(EFFECTIVE_CONFIGS, platform) ? EFFECTIVE_CONFIGS[platform] : null;
  }

  function getExtractConfig(platform) {
    var cfg = getEffectiveDriverConfig(platform);
    return cfg ? cfg.extract : defaultExtractConfig();
  }

  function getModuleExtractLabels(platform, field) {
    if (typeof platform !== 'string' || !hasOwn(EFFECTIVE_CONFIGS, platform)) return [];
    var cfg = EFFECTIVE_CONFIGS[platform];
    var extract = cfg && cfg.extract ? cfg.extract : null;
    var list = extract && Array.isArray(extract[field]) ? extract[field] : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] === 'string' && list[i] && out.indexOf(list[i]) === -1) out.push(list[i]);
    }
    return out;
  }

  function getModuleExtractSelectors(platform, field) {
    if (field !== 'detailSectionSelectors' && field !== 'traceSectionSelectors') return [];
    if (typeof platform !== 'string' || !hasOwn(EFFECTIVE_CONFIGS, platform)) return [];
    var cfg = EFFECTIVE_CONFIGS[platform];
    var extract = cfg && cfg.extract ? cfg.extract : null;
    var list = extract && Array.isArray(extract[field]) ? extract[field] : [];
    var out = [];
    for (var i = 0; i < list.length && out.length < 12; i++) {
      var sel = list[i];
      if (typeof sel !== 'string' || sel.length < 2 || sel.length > 64) continue;
      if (!/^[.#][A-Za-z][A-Za-z0-9_-]*$/.test(sel)) continue;
      if (out.indexOf(sel) === -1) out.push(sel);
    }
    return out;
  }

  function getModuleExtraSelectorHints(platform) {
    if (typeof platform !== 'string' || !hasOwn(EFFECTIVE_CONFIGS, platform)) return [];
    var mod = ACTIVE_MODULES[platform];
    if (!mod || !mod.driver || !mod.driver.cardHints || !Array.isArray(mod.driver.cardHints.selectorHints)) return [];
    var coreApi = root && root.QiquPlatformModuleCore ? root.QiquPlatformModuleCore : null;
    var spec = null;
    try {
      if (coreApi && typeof coreApi.getBuiltinSpec === 'function') spec = coreApi.getBuiltinSpec(platform);
    } catch (e) { spec = null; }
    var baseline = spec && spec.cardHints && Array.isArray(spec.cardHints.selectorHints) ? spec.cardHints.selectorHints : [];
    var hints = mod.driver.cardHints.selectorHints;
    if (hints.length <= baseline.length) return [];
    for (var i = 0; i < baseline.length; i++) {
      if (hints[i] !== baseline[i]) return [];
    }
    var out = [];
    for (var j = baseline.length; j < hints.length; j++) {
      var sel = hints[j];
      if (typeof sel !== 'string' || sel.length < 2 || sel.length > 64) continue;
      if (!/^[.#][A-Za-z][A-Za-z0-9_-]*$/.test(sel)) continue;
      if (out.indexOf(sel) === -1) out.push(sel);
    }
    return out;
  }

  function isModuleLogisticsContext(platform, text) {
    if (typeof platform !== 'string' || !hasOwn(EFFECTIVE_CONFIGS, platform)) return false;
    try {
      var href = root && root.location && typeof root.location.href === 'string' ? root.location.href : '';
      if (href && urlKind(platform, href) === 'detail') return true;
    } catch (e) { /* ignore */ }
    return MODULE_LOGISTICS_CONTEXT_RE.test(String(text == null ? '' : text));
  }

  function findModuleSuffixLabelMatches(text, labels) {
    var out = [];
    if (!Array.isArray(labels) || !labels.length) return out;
    var raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    var lines = raw.split('\n');
    for (var li = 0; li < lines.length; li++) {
      var line = oneLine(lines[li]);
      if (!line || line.length > 500) continue;
      for (var l = 0; l < labels.length; l++) {
        var label = labels[l];
        if (typeof label !== 'string' || !label) continue;
        var from = 0;
        var idx;
        while ((idx = line.indexOf(label, from)) !== -1) {
          from = idx + label.length;
          var end = from;
          var clauseStart = idx;
          while (clauseStart > 0 && !/[，,。;；|｜]/.test(line.charAt(clauseStart - 1))) clauseStart--;
          var prefix = line.slice(clauseStart, idx);
          if (MODULE_SENSITIVE_CONTEXT_RE.test(prefix)) continue;
          if (MODULE_SENSITIVE_CONTEXT_RE.test(line.slice(clauseStart, end))) continue;
          var p = end;
          var hadSpace = false;
          var sawSeparator = false;
          while (p < line.length && /\s/.test(line.charAt(p))) { p++; hadSpace = true; }
          if (line.charAt(p) === ':' || line.charAt(p) === '：' || line.charAt(p) === '=') {
            p++; sawSeparator = true;
            while (p < line.length && /\s/.test(line.charAt(p))) p++;
          } else if (line.charAt(p) === '为' || line.charAt(p) === '是') {
            p++; sawSeparator = true;
            while (p < line.length && /\s/.test(line.charAt(p))) p++;
            if (line.charAt(p) === ':' || line.charAt(p) === '：' || line.charAt(p) === '=') {
              p++;
              while (p < line.length && /\s/.test(line.charAt(p))) p++;
            }
          }
          if (!sawSeparator && !hadSpace && p < line.length && /[\u4e00-\u9fff]/.test(line.charAt(p))) continue;
          var valueText = line.slice(p).trim();
          if (!sawSeparator && hadSpace && /^[\u4e00-\u9fff]/.test(valueText) && /[:：=]/.test(valueText)) continue;
          out.push({
            label: label,
            lineIndex: li,
            line: line,
            valueText: valueText,
            valueStart: p,
            hasSeparator: sawSeparator,
            hadSpace: hadSpace,
            standalone: !valueText
          });
        }
      }
    }
    return out;
  }

  function hasModuleOrderCardSignal(text) {
    var s = String(text == null ? '' : text);
    return /(?:[¥￥]\s*\d|(?:实付|实付款|应付|订单金额|合计|总计)\s*[:：]?\s*[¥￥]?\s*\d|(?:订单号|订单编号|交易号|子单号)\s*[:：]?\s*[A-Za-z0-9]{4,})/.test(s);
  }

  function looksLikeModuleEmptyList(platform, visibleText) {
    var labels = getModuleExtractLabels(platform, 'emptyListLabels');
    if (!labels.length) return false;
    var text = cleanText(typeof visibleText === 'string' ? visibleText : '').slice(0, 30000);
    if (!text || LIST_LOADING_TEXT_RE.test(text)) return false;
    if (CAPTCHA_TEXT_RE.test(text) || LOGIN_TEXT_RE.test(text) || PERMISSION_TEXT_RE.test(text)) return false;
    if (hasModuleOrderCardSignal(text)) return false;
    for (var i = 0; i < labels.length; i++) {
      if (text.indexOf(labels[i]) !== -1) return true;
    }
    return false;
  }

  function activeModuleIds() {
    var out = [];
    for (var i = 0; i < BUILTIN_MODULE_IDS.length; i++) {
      if (ACTIVE_MODULES[BUILTIN_MODULE_IDS[i]]) out.push(BUILTIN_MODULE_IDS[i]);
    }
    return out;
  }

  function platformFromCurrentLocation() {
    try {
      var href = root && root.location && typeof root.location.href === 'string' ? root.location.href : '';
      if (!href) return '';
      var parsed = parseHttpsUrl(href);
      if (!parsed) return '';
      for (var i = 0; i < BUILTIN_MODULE_IDS.length; i++) {
        var id = BUILTIN_MODULE_IDS[i];
        if (inDomains(parsed.hostname, KERNEL_SITES[id].domains)) return id;
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  function labelPlatform(explicit) {
    if (typeof explicit === 'string' && hasOwn(EFFECTIVE_CONFIGS, explicit)) return explicit;
    return platformFromCurrentLocation();
  }

  function effectiveDetailLabelsFor(platform) {
    var p = labelPlatform(platform);
    if (p) return EFFECTIVE_CONFIGS[p].safeActionLabels;
    var actives = activeModuleIds();
    if (!actives.length) return SAFE_DETAIL_LABELS;
    var out = [];
    for (var i = 0; i < SAFE_DETAIL_LABELS.length; i++) {
      var label = SAFE_DETAIL_LABELS[i];
      var all = true;
      for (var a = 0; a < actives.length; a++) {
        if (EFFECTIVE_CONFIGS[actives[a]].safeActionLabels.indexOf(label) === -1) { all = false; break; }
      }
      if (all) out.push(label);
    }
    return out;
  }

  function effectiveCloseLabelsFor(platform) {
    var p = labelPlatform(platform);
    if (p) return EFFECTIVE_CONFIGS[p].safeCloseLabels;
    var actives = activeModuleIds();
    if (!actives.length) return SAFE_CLOSE_LABELS;
    var out = [];
    for (var i = 0; i < SAFE_CLOSE_LABELS.length; i++) {
      var label = SAFE_CLOSE_LABELS[i];
      var all = true;
      for (var a = 0; a < actives.length; a++) {
        if (EFFECTIVE_CONFIGS[actives[a]].safeCloseLabels.indexOf(label) === -1) { all = false; break; }
      }
      if (all) out.push(label);
    }
    return out;
  }

  function symbolCloseEnabledFor(platform) {
    var p = labelPlatform(platform);
    if (p) return !!EFFECTIVE_CONFIGS[p].allowSymbolClose;
    var actives = activeModuleIds();
    if (!actives.length) return true;
    for (var a = 0; a < actives.length; a++) {
      if (!EFFECTIVE_CONFIGS[actives[a]].allowSymbolClose) return false;
    }
    return true;
  }

  function effectiveSecondaryLabelsFor(platform) {
    var p = platform || platformFromCurrentLocation();
    if (!p) return [];
    return hasOwn(EFFECTIVE_CONFIGS, p) ? EFFECTIVE_CONFIGS[p].safeSecondaryMenuLabels.slice() : [];
  }

  function isSafeSecondaryMenuLabel(text, platform) {
    var raw = oneLine(text);
    if (!raw || isDangerousControlText(raw)) return '';
    var normalized = compactLabel(normalizeControlLabel(raw));
    var labels = effectiveSecondaryLabelsFor(platform);
    for (var i = 0; i < labels.length; i++) {
      if (normalized === compactLabel(labels[i])) return labels[i];
    }
    return '';
  }

  function findModuleRecommendCut(platform, text) {
    var words = getExtractConfig(platform).recommendCutoffHeadings;
    if (!words || !words.length) return -1;
    var s = String(text == null ? '' : text);
    if (!s) return -1;
    var best = -1;
    for (var i = 0; i < words.length; i++) {
      var idx = s.indexOf(words[i]);
      if (idx >= 0 && (best < 0 || idx < best)) best = idx;
    }
    return best;
  }

  function cutModuleRecommendText(platform, text) {
    var s = String(text == null ? '' : text);
    var idx = findModuleRecommendCut(platform, s);
    return idx >= 0 ? s.slice(0, idx) : s;
  }

  function isModuleRecommendHeading(platform, line) {
    var words = getExtractConfig(platform).recommendCutoffHeadings;
    if (!words || !words.length) return false;
    var normalized = compactLabel(oneLine(line));
    if (!normalized) return false;
    for (var i = 0; i < words.length; i++) {
      if (normalized === compactLabel(words[i])) return true;
    }
    return false;
  }

  function removeCarrierNoisePair(text, alias, word) {
    var s = String(text || '');
    if (!s) return s;
    var lower = s.toLowerCase();
    var aliasLower = alias.toLowerCase();
    var wordLower = word.toLowerCase();
    var out = '';
    var pos = 0;
    while (pos < s.length) {
      var idx = lower.indexOf(aliasLower, pos);
      if (idx === -1) {
        out += s.slice(pos);
        break;
      }
      out += s.slice(pos, idx);
      var after = idx + alias.length;
      var k = after;
      while (k < s.length && /\s/.test(s.charAt(k))) k++;
      if (lower.slice(k, k + wordLower.length) === wordLower) {
        out += ' ';
        pos = k + word.length;
      } else {
        out += s.slice(idx, after);
        pos = after;
      }
    }
    return out;
  }

  function stripModuleCarrierPromoNoise(platform, text) {
    var s = String(text == null ? '' : text);
    var words = getExtractConfig(platform).carrierPromoNoiseWords;
    if (!words || !words.length || !s) return s;
    for (var w = 0; w < words.length; w++) {
      var word = words[w];
      if (!word) continue;
      for (var a = 0; a < CARRIER_NOISE_ALIASES.length; a++) {
        s = removeCarrierNoisePair(s, CARRIER_NOISE_ALIASES[a], word);
      }
    }
    return s;
  }

  function findModuleStatusKeyword(platform, kind, text) {
    var cfg = getExtractConfig(platform);
    var words = kind === 'history' ? cfg.extraHistoryStatusKeywords : cfg.extraCurrentStatusKeywords;
    if (!words || !words.length) return '';
    var s = String(text == null ? '' : text);
    for (var i = 0; i < words.length; i++) {
      if (words[i] && s.indexOf(words[i]) !== -1) return words[i];
    }
    return '';
  }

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

  function looksLikeEmptyList(visibleText, platform) {
    var text = cleanText(typeof visibleText === 'string' ? visibleText : '').slice(0, 30000);
    if (EMPTY_TEXT_RE.test(text)) return true;
    if (!platform) return false;
    return looksLikeModuleEmptyList(platform, text);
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

  function isSafeDetailControlLabel(text, platform) {
    var raw = oneLine(text);
    if (!raw || isDangerousControlText(raw)) return '';
    var normalized = compactLabel(normalizeControlLabel(raw));
    var labels = effectiveDetailLabelsFor(platform);
    for (var i = 0; i < labels.length; i++) {
      if (normalized === compactLabel(labels[i])) return labels[i];
    }
    return '';
  }

  function isSafeCloseControlLabel(text, ariaLabel, platform) {
    var candidates = [normalizeControlLabel(text), normalizeControlLabel(ariaLabel)];
    var labels = effectiveCloseLabelsFor(platform);
    var symbolAllowed = symbolCloseEnabledFor(platform);
    for (var c = 0; c < candidates.length; c++) {
      var raw = candidates[c];
      if (!raw) continue;
      if (isDangerousControlText(raw)) continue;
      var normalized = compactLabel(raw);
      if (symbolAllowed && (normalized === '×' || normalized === '✕' || normalized === 'x')) return '关闭';
      if (symbolAllowed && normalized === compactLabel('关闭窗口')) return '关闭';
      for (var i = 0; i < labels.length; i++) {
        if (normalized === compactLabel(labels[i])) return labels[i];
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

  // 三站内置 JSON 以数据形式传入；无模块/校验失败/核心缺失时全部回退内核固定基线。
  initializeBuiltinModules();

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
    isSafeSecondaryMenuLabel: isSafeSecondaryMenuLabel,
    getActiveModule: getActiveModule,
    getModuleStatus: getModuleStatus,
    getEffectiveDriverConfig: getEffectiveDriverConfig,
    getExtractConfig: getExtractConfig,
    getModuleExtractLabels: getModuleExtractLabels,
    getModuleExtractSelectors: getModuleExtractSelectors,
    getModuleExtraSelectorHints: getModuleExtraSelectorHints,
    isModuleLogisticsContext: isModuleLogisticsContext,
    findModuleSuffixLabelMatches: findModuleSuffixLabelMatches,
    looksLikeModuleEmptyList: looksLikeModuleEmptyList,
    findModuleRecommendCut: findModuleRecommendCut,
    cutModuleRecommendText: cutModuleRecommendText,
    isModuleRecommendHeading: isModuleRecommendHeading,
    stripModuleCarrierPromoNoise: stripModuleCarrierPromoNoise,
    findModuleStatusKeyword: findModuleStatusKeyword,
    isTakeoutOrderText: isTakeoutOrderText,
    isTakeoutStructuredValue: isTakeoutStructuredValue,
    isTakeoutOrder: isTakeoutOrder,
    permissionOriginForHost: permissionOriginForHost
  };
});
