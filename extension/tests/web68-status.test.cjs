'use strict';

const assert = require('assert');
const core = require('../core/qiqu-core.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS:', name);
}

/* -------------------- 1. 代收点已取出却仍待收货 -> picked -------------------- */

test('1.1 代收点已取出但订单仍显示待收货且带旧码，应归 picked 并清码', () => {
  const text = [
    '待收货',
    '卖家已发货，等待买家确认收货',
    '中通快递 75800000000001',
    '取件码：3-2-108',
    '2026-04-10 18:25:00 您的快件已从【测试小区东门菜鸟驿站】取出，感谢使用',
    '2026-04-10 10:15:00 快件已到达【测试小区东门菜鸟驿站】，请凭取件码 3-2-108 及时取件',
    '2026-04-10 08:10:00 【测试区网点】派送员测试员甲正在为您派送'
  ].join('\n');
  const res = core.parseShipmentText(text, { platformHint: 'taobao' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.draft.status, 'picked');
  assert.strictEqual(res.draft.summary, '已取件');
  assert.strictEqual(res.draft.eventAt, '2026-04-10 18:25:00');
  assert.strictEqual(res.draft.pickupCode, '');
  assert.strictEqual(res.draft.pickupPoint, '测试小区东门菜鸟驿站');
  const rec = core.buildRecord(res.draft, { now: '2026-04-10T11:00:00.000Z' });
  assert.strictEqual(rec.status, 'picked');
  assert.strictEqual(rec.pickupCode, '');
  assert.strictEqual(rec.summary, '已取件');
});

test('1.2 待确认收货页面出现已签收且已在代收点取出，归 picked', () => {
  const text = [
    '待确认收货',
    '圆通速递 YT100000000001',
    '2026-04-10 19:00:00 【已签收】您的快件已在【测试小区代收点】取出'
  ].join('\n');
  const res = core.parseShipmentText(text, { platformHint: 'pdd' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.draft.status, 'picked');
  assert.strictEqual(res.draft.summary, '已取件');
  assert.strictEqual(res.draft.eventAt, '2026-04-10 19:00:00');
});

test('1.3 已签收且签收人凭取件码签收，归 picked 并清除旧码', () => {
  const text = [
    '待收货',
    '顺丰速运 SF100000000001',
    '取件码：654321',
    '2026-04-10 18:40:00 已签收，签收人凭取件码签收',
    '2026-04-10 11:00:00 快件已存入【测试丰巢快递柜】，取件码：654321'
  ].join('\n');
  const res = core.parseShipmentText(text, { platformHint: 'jd' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.draft.status, 'picked');
  assert.strictEqual(res.draft.pickupCode, '');
});

test('1.4 驿站已出库归 picked，而仓库已出库仍归 transit', () => {
  const stationOut = core.parseShipmentText([
    '待收货',
    '极兔速递 JT100000000001',
    '2026-04-10 18:10:00 【测试小区菜鸟驿站】已出库，感谢使用'
  ].join('\n'));
  assert.strictEqual(stationOut.ok, true);
  assert.strictEqual(stationOut.draft.status, 'picked');

  const warehouseOut = core.parseShipmentText([
    '待收货',
    '京东物流 JD100000000001',
    '2026-04-10 08:10:00 仓库已出库，正在发往【测试市分拨中心】'
  ].join('\n'));
  assert.strictEqual(warehouseOut.ok, true);
  assert.strictEqual(warehouseOut.draft.status, 'transit');
});

test('1.5 多行物流节点（徽标-时间-详情 与 时间-徽标-详情）准确配对时间且归 picked', () => {
  const badgeFirst = core.parseShipmentText([
    '待收货',
    '圆通速递 YT100000000002',
    '已签收',
    '2026-04-10 18:20:00',
    '您的快件已从【测试小区菜鸟驿站】取出',
    '待取件',
    '2026-04-10 10:00:00',
    '快件已到达【测试小区菜鸟驿站】，取件码：3-2-108'
  ].join('\n'));
  assert.strictEqual(badgeFirst.ok, true);
  assert.strictEqual(badgeFirst.draft.status, 'picked');
  assert.strictEqual(badgeFirst.draft.eventAt, '2026-04-10 18:20:00');
  assert.strictEqual(badgeFirst.warnings.some((w) => w.indexOf('已取件之后') !== -1), false);

  const timeFirst = core.parseShipmentText([
    '圆通速递 YT100000000002',
    '2026-04-10 18:20:00',
    '已签收',
    '您的快件已从【测试小区菜鸟驿站】取出',
    '2026-04-10 10:00:00',
    '待取件',
    '快件已到达【测试小区菜鸟驿站】，取件码：3-2-108'
  ].join('\n'));
  assert.strictEqual(timeFirst.ok, true);
  assert.strictEqual(timeFirst.draft.status, 'picked');
  assert.strictEqual(timeFirst.draft.eventAt, '2026-04-10 18:20:00');
  assert.strictEqual(timeFirst.warnings.some((w) => w.indexOf('已取件之后') !== -1), false);
});

test('1.6 误判防护：提醒取出、入库待取、超时未取归 pending；快递员上门取件归 transit', () => {
  const promptTake = core.parseShipmentText([
    '圆通速递 YT100000000003',
    '2026-04-10 12:00:00 快件已到达【测试丰巢快递柜】，请凭取件码 3-2-108 到丰巢快递柜取出您的包裹'
  ].join('\n'));
  assert.strictEqual(promptTake.ok, true);
  assert.strictEqual(promptTake.draft.status, 'pending');

  const shelved = core.parseShipmentText([
    '圆通速递 YT100000000004',
    '2026-04-10 12:00:00 您的快件已在【测试小区菜鸟驿站】入库，请及时取件'
  ].join('\n'));
  assert.strictEqual(shelved.ok, true);
  assert.strictEqual(shelved.draft.status, 'pending');

  const overdue = core.parseShipmentText([
    '圆通速递 YT100000000005',
    '2026-04-10 12:00:00 您的快件超时未取，请尽快取件'
  ].join('\n'));
  assert.strictEqual(overdue.ok, true);
  assert.strictEqual(overdue.draft.status, 'pending');

  const courierCollect = core.parseShipmentText([
    '顺丰速运 SF100000000002',
    '2026-04-10 08:00:00 快递员已取件，正在发往【测试市分拨中心】'
  ].join('\n'));
  assert.strictEqual(courierCollect.ok, true);
  assert.strictEqual(courierCollect.draft.status, 'transit');
  assert.strictEqual(courierCollect.draft.summary, '已揽收');
});

/* -------------------- 2. 驿站代签实际待取件 -> pending -------------------- */

test('2.1 驿站代签/代签收/签收人为驿站均归 pending（已签收，待取件）', () => {
  const proxy1 = core.parseShipmentText([
    '中通快递 75800000000002',
    '2026-04-10 14:20:00 快件已由【测试小区菜鸟驿站】代签'
  ].join('\n'));
  assert.strictEqual(proxy1.ok, true);
  assert.strictEqual(proxy1.draft.status, 'pending');
  assert.strictEqual(proxy1.draft.summary, '已签收，待取件');
  assert.strictEqual(proxy1.draft.pickupPoint, '测试小区菜鸟驿站');

  const proxy2 = core.parseShipmentText([
    '中通快递 75800000000003',
    '2026-04-10 14:25:00 快件已被【测试小区兔喜超市】代签收，请凭取件码 5-1-209 取件'
  ].join('\n'));
  assert.strictEqual(proxy2.ok, true);
  assert.strictEqual(proxy2.draft.status, 'pending');
  assert.strictEqual(proxy2.draft.summary, '已签收，待取件');
  assert.strictEqual(proxy2.draft.pickupCode, '5-1-209');
  assert.strictEqual(proxy2.draft.pickupPoint, '测试小区兔喜超市');

  const proxy3 = core.parseShipmentText([
    '中通快递 75800000000004',
    '2026-04-10 14:30:00 已签收，签收人：测试小区菜鸟驿站'
  ].join('\n'));
  assert.strictEqual(proxy3.ok, true);
  assert.strictEqual(proxy3.draft.status, 'pending');
  assert.strictEqual(proxy3.draft.summary, '已签收，待取件');
  assert.strictEqual(proxy3.draft.pickupPoint, '测试小区菜鸟驿站');

  const proxy4 = core.parseShipmentText([
    '中通快递 75800000000005',
    '2026-04-10 14:35:00 已签收，请凭取件码 3-2-108 取件'
  ].join('\n'));
  assert.strictEqual(proxy4.ok, true);
  assert.strictEqual(proxy4.draft.status, 'pending');
  assert.strictEqual(proxy4.draft.summary, '已签收，待取件');
  assert.strictEqual(proxy4.draft.pickupCode, '3-2-108');
});

/* -------------------- 3. 中国邮政有位置无取件码 -> pending -------------------- */

test('3.1 中国邮政仅有存放位置且无取件码，归 pending 并识别承运商与取件点', () => {
  const res = core.parseShipmentText([
    '中国邮政',
    '运单号：9800000000001',
    '存放位置：测试小区东门邮政服务站（无取件码，凭手机号领取）'
  ].join('\n'));
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.draft.carrier, '邮政EMS');
  assert.strictEqual(res.draft.status, 'pending');
  assert.strictEqual(res.draft.pickupPoint, '测试小区东门邮政服务站');
  assert.strictEqual(res.draft.pickupCode, '');
});

test('3.2 中国邮政投递放置于邮政营业厅（无取件码）覆盖早期安排投递，归 pending', () => {
  const res = core.parseShipmentText([
    '中国邮政快递包裹',
    '运单号：9800000000002',
    '2026-04-10 15:20:00 邮件已放置于【测试街道邮政营业厅】',
    '2026-04-10 09:00:00 【测试区揽投部】安排投递，投递员：测试员甲'
  ].join('\n'));
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.draft.carrier, '邮政EMS');
  assert.strictEqual(res.draft.status, 'pending');
  assert.strictEqual(res.draft.summary, '快件已到取件点，待取件');
  assert.strictEqual(res.draft.pickupPoint, '测试街道邮政营业厅');
  assert.strictEqual(res.draft.pickupCode, '');
  assert.strictEqual(res.draft.eventAt, '2026-04-10 15:20:00');
});

test('3.3 中国邮政带时间的取件位置节点与 validateDraft 兜底均归 pending；已取出则归 picked', () => {
  const nodeLoc = core.parseShipmentText([
    '中国邮政',
    '运单号：9800000000003',
    '2026-04-10 15:20:00 【测试小区东门邮政服务站】',
    '2026-04-10 09:00:00 【测试区揽投部】安排投递，投递员：测试员甲'
  ].join('\n'));
  assert.strictEqual(nodeLoc.ok, true);
  assert.strictEqual(nodeLoc.draft.status, 'pending');
  assert.strictEqual(nodeLoc.draft.pickupPoint, '测试小区东门邮政服务站');
  assert.strictEqual(nodeLoc.draft.pickupCode, '');

  const validated = core.validateDraft({
    carrier: '中国邮政',
    trackingNo: '9800000000004',
    pickupPoint: '测试村邮站'
  });
  assert.strictEqual(validated.ok, true);
  assert.strictEqual(validated.value.carrier, '邮政EMS');
  assert.strictEqual(validated.value.status, 'pending');
  assert.strictEqual(validated.value.pickupCode, '');

  const postPicked = core.parseShipmentText([
    '待收货',
    '中国邮政',
    '运单号：9800000000005',
    '存放位置：测试街道邮政营业厅',
    '2026-04-10 18:10:00 邮件已从【测试街道邮政营业厅】取出'
  ].join('\n'));
  assert.strictEqual(postPicked.ok, true);
  assert.strictEqual(postPicked.draft.status, 'picked');
  assert.strictEqual(postPicked.draft.eventAt, '2026-04-10 18:10:00');
});

/* -------------------- 4. 只有派送员不能认定 pending -------------------- */

test('4.1 仅有派送员/投递员信息或派送途中提及网点/驿站，均归 transit（派送中）', () => {
  const courierOnly = core.parseShipmentText([
    '顺丰速运 SF100000000003',
    '2026-04-10 09:15:00 派送员：测试员甲'
  ].join('\n'));
  assert.strictEqual(courierOnly.ok, true);
  assert.strictEqual(courierOnly.draft.status, 'transit');
  assert.strictEqual(courierOnly.draft.summary, '派送中');
  assert.strictEqual(courierOnly.draft.pickupPoint, '');

  const branchDelivering = core.parseShipmentText([
    '中通快递 75800000000006',
    '2026-04-10 09:15:00 快递已到达【测试路快递服务站】，派送员测试员甲正在为您派送'
  ].join('\n'));
  assert.strictEqual(branchDelivering.ok, true);
  assert.strictEqual(branchDelivering.draft.status, 'transit');
  assert.strictEqual(branchDelivering.draft.summary, '派送中');
  assert.strictEqual(branchDelivering.draft.pickupPoint, '');

  const postCourierOnly = core.parseShipmentText([
    '中国邮政',
    '运单号：9800000000006',
    '2026-04-10 09:15:00 【测试路邮政服务站】投递员测试员乙正在投递中'
  ].join('\n'));
  assert.strictEqual(postCourierOnly.ok, true);
  assert.strictEqual(postCourierOnly.draft.status, 'transit');
  assert.strictEqual(postCourierOnly.draft.summary, '派送中');
  assert.strictEqual(postCourierOnly.draft.pickupPoint, '');

  const postHubDispatch = core.parseShipmentText([
    '中国邮政',
    '运单号：9800000000007',
    '2026-04-10 09:15:00 【测试区揽投部】安排投递，投递员：测试员乙'
  ].join('\n'));
  assert.strictEqual(postHubDispatch.ok, true);
  assert.strictEqual(postHubDispatch.draft.status, 'transit');
  assert.strictEqual(postHubDispatch.draft.summary, '派送中');
  assert.strictEqual(postHubDispatch.draft.pickupPoint, '');

  const hypothetical = core.parseShipmentText([
    '圆通速递 YT100000000006',
    '2026-04-10 09:15:00 快递员正在派送，如需放驿站或菜鸟驿站代收请联系'
  ].join('\n'));
  assert.strictEqual(hypothetical.ok, true);
  assert.strictEqual(hypothetical.draft.status, 'transit');
  assert.strictEqual(hypothetical.draft.summary, '派送中');
  assert.strictEqual(hypothetical.draft.pickupPoint, '');

  const waitSign = core.parseShipmentText([
    '圆通速递 YT100000000007',
    '2026-04-10 09:15:00 快递已到达【测试路快递服务站】，待签收'
  ].join('\n'));
  assert.strictEqual(waitSign.ok, true);
  assert.strictEqual(waitSign.draft.status, 'transit');
  assert.strictEqual(waitSign.draft.summary, '派送中');

  const hubStock = core.parseShipmentText([
    '圆通速递 YT100000000008',
    '2026-04-10 09:15:00 快件已到达【测试市处理中心】，已入库'
  ].join('\n'));
  assert.strictEqual(hubStock.ok, true);
  assert.strictEqual(hubStock.draft.status, 'transit');
  assert.strictEqual(hubStock.draft.summary, '运输中');

  const futureEta = core.parseShipmentText([
    '圆通速递 YT100000000009',
    '2026-04-10 09:15:00 快件已到达【测试市处理中心】，预计今日送达菜鸟驿站'
  ].join('\n'));
  assert.strictEqual(futureEta.ok, true);
  assert.strictEqual(futureEta.draft.status, 'transit');
});

/* -------------------- 5. 避免历史节点和旧码覆盖最新状态 -------------------- */

test('5.1 最新在途/重派节点不被历史入柜待取节点和旧取件码覆盖', () => {
  const text = [
    '顺丰速运 SF100000000004',
    '2026-04-11 09:00:00 快递员已从【丰巢东门柜】取出，正在重新派送',
    '2026-04-10 14:00:00 快件已入柜【丰巢东门柜】，取件码：654321'
  ].join('\n');
  const res = core.parseShipmentText(text);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.draft.status, 'transit');
  assert.strictEqual(res.draft.summary, '派送中');
  assert.strictEqual(res.draft.eventAt, '2026-04-11 09:00:00');
  assert.strictEqual(res.draft.pickupCode, '');
});

test('5.2 短时间格式（MM-DD HH:mm）正序/倒序均按最新节点裁决且清除旧码', () => {
  const asc = core.parseShipmentText([
    '顺丰速运 SF100000000005',
    '04-10 14:00 快件已入柜【丰巢东门柜】，取件码：654321',
    '04-11 09:00 快递员已从【丰巢东门柜】取出，正在重新派送'
  ].join('\n'));
  assert.strictEqual(asc.ok, true);
  assert.strictEqual(asc.draft.status, 'transit');
  assert.strictEqual(asc.draft.eventAt, '');
  assert.strictEqual(asc.draft.pickupCode, '');

  const desc = core.parseShipmentText([
    '顺丰速运 SF100000000005',
    '04-11 09:00 快递员已从【丰巢东门柜】取出，正在重新派送',
    '04-10 14:00 快件已入柜【丰巢东门柜】，取件码：654321'
  ].join('\n'));
  assert.strictEqual(desc.ok, true);
  assert.strictEqual(desc.draft.status, 'transit');
  assert.strictEqual(desc.draft.pickupCode, '');
});

test('5.3 显式失效旧码不干扰新取件码提取；两个有效冲突码仍拒绝', () => {
  const replaced = core.parseShipmentText([
    '极兔速递 JT100000000002',
    '2026-04-11 10:00:00 快件已重新入库【测试小区南门驿站】，取件码：5-1-209',
    '2026-04-10 14:00:00 原取件码：3-2-108（已失效）'
  ].join('\n'));
  assert.strictEqual(replaced.ok, true);
  assert.strictEqual(replaced.draft.status, 'pending');
  assert.strictEqual(replaced.draft.pickupCode, '5-1-209');

  const conflict = core.parseShipmentText([
    '极兔速递 JT100000000003',
    '取件码：3-2-108',
    '取件码：5-1-209'
  ].join('\n'));
  assert.strictEqual(conflict.ok, false);
  assert.strictEqual(conflict.error.code, 'MULTIPLE_PICKUP_CODES');
});

test('5.4 mergeRecord：旧待取记录和旧取件码不能覆盖已取或更新的在途记录', () => {
  const now = '2026-04-11T02:00:00.000Z';
  // 5.4a pending -> picked 清码，随后旧 pending 不能复活
  let state = core.mergeRecord([], {
    platform: 'taobao',
    carrier: '中通快递',
    trackingNo: '75800000000009',
    pickupPoint: '测试小区菜鸟驿站',
    pickupCode: '3-2-108',
    status: 'pending',
    summary: '快件已到取件点，待取件',
    eventAt: '2026-04-10 10:00:00'
  }, { now }).records;

  state = core.mergeRecord(state, {
    platform: 'taobao',
    carrier: '中通快递',
    trackingNo: '75800000000009',
    pickupPoint: '测试小区菜鸟驿站',
    status: 'picked',
    summary: '已取件',
    eventAt: '2026-04-10 18:00:00'
  }, { now }).records;
  assert.strictEqual(state[0].status, 'picked');
  assert.strictEqual(state[0].pickupCode, '');

  state = core.mergeRecord(state, {
    platform: 'taobao',
    carrier: '中通快递',
    trackingNo: '75800000000009',
    pickupPoint: '测试小区菜鸟驿站',
    pickupCode: '3-2-108',
    status: 'pending',
    summary: '待取件',
    eventAt: '2026-04-10 10:00:00'
  }, { now }).records;
  assert.strictEqual(state[0].status, 'picked');
  assert.strictEqual(state[0].pickupCode, '');

  // 5.4b pending(Day1, 654321) -> newer transit(Day2) 清除旧码；旧 pending 再合入也不回填旧码
  let state2 = core.mergeRecord([], {
    platform: 'jd',
    carrier: '顺丰速运',
    trackingNo: 'SF100000000009',
    pickupPoint: '丰巢东门柜',
    pickupCode: '654321',
    status: 'pending',
    summary: '快件已到取件点，待取件',
    eventAt: '2026-04-10 14:00:00'
  }, { now }).records;

  state2 = core.mergeRecord(state2, {
    platform: 'jd',
    carrier: '顺丰速运',
    trackingNo: 'SF100000000009',
    status: 'transit',
    summary: '派送中',
    eventAt: '2026-04-11 09:00:00'
  }, { now }).records;
  assert.strictEqual(state2[0].status, 'transit');
  assert.strictEqual(state2[0].pickupCode, '');

  state2 = core.mergeRecord(state2, {
    platform: 'jd',
    carrier: '顺丰速运',
    trackingNo: 'SF100000000009',
    pickupPoint: '丰巢东门柜',
    pickupCode: '654321',
    status: 'pending',
    summary: '快件已到取件点，待取件',
    eventAt: '2026-04-10 14:00:00'
  }, { now }).records;
  assert.strictEqual(state2[0].status, 'transit');
  assert.strictEqual(state2[0].pickupCode, '');
});

/* -------------------- 6. 原接口、Schema 与安全约束回归 -------------------- */

test('6.1 保持原存储 schema、公开接口返回形态、促销与脱敏安全约束', () => {
  assert.strictEqual(core.STORAGE_KEY, 'qiqu.records.v1');
  assert.deepStrictEqual(core.RECORD_FIELDS, [
    'platform', 'carrier', 'trackingNo', 'pickupPoint', 'pickupCode',
    'status', 'summary', 'eventAt', 'events', 'packageIndex', 'packageCount', 'updatedAt'
  ]);
  assert.deepStrictEqual(core.CANONICAL_SUMMARIES, {
    pending: ['待取件', '快件已到取件点，待取件', '已签收，待取件'],
    transit: ['运输中', '派送中', '已揽收'],
    picked: ['已取件']
  });

  const evs = core.extractStatusEvents('2026-04-10 14:00:00 已签收');
  assert.strictEqual(evs.length, 1);
  assert.deepStrictEqual(Object.keys(evs[0]).sort(), ['category', 'index', 'subtype', 'time']);

  // 促销文案不误判为已取或待取
  const promo = core.parseShipmentText([
    '中通快递 75800000000010',
    '恭喜您已领取5元优惠券，红包待领取',
    '2026-04-10 08:00:00 运输中'
  ].join('\n'));
  assert.strictEqual(promo.ok, true);
  assert.strictEqual(promo.draft.status, 'transit');

  // 明确早于待取的用户已取件仍保留 LATER_PENDING_AFTER_PICKUP 告警
  const laterWarn = core.parseShipmentText([
    '圆通速递 YT100000000010',
    '2026-04-10 10:00:00 已取件',
    '2026-04-10 15:00:00 待取件'
  ].join('\n'));
  assert.strictEqual(laterWarn.ok, true);
  assert.strictEqual(laterWarn.draft.status, 'picked');
  assert.strictEqual(laterWarn.warnings.some((w) => w.indexOf('已取件之后') !== -1), true);

  // 物流节点脱敏移除投递员姓名
  const cleaned = core.sanitizeLogisticsText('【测试区揽投部】安排投递，投递员：测试员甲');
  assert.strictEqual(cleaned.indexOf('测试员甲'), -1);
});

console.log('ALL PASSED:', passed);
