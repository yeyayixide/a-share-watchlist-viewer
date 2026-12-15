'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { createAuctionRecorder, applyAuctionPoints } = require('../src/main/auction.js');
const { isAuctionTime } = require('../src/shared/constants.js');

const at = (y, m, d, h, mi, s = 0) => new Date(y, m - 1, d, h, mi, s, 0);
const q = (id, price) => new Map([[id, { id, price }]]);

test('isAuctionTime：9:15–9:25 为真，之外与周末为假', () => {
  const day = [2026, 12, 15]; // 周二
  assert.equal(isAuctionTime(at(...day, 9, 14)), false);
  assert.equal(isAuctionTime(at(...day, 9, 15)), true);
  assert.equal(isAuctionTime(at(...day, 9, 25)), true);
  assert.equal(isAuctionTime(at(...day, 9, 26)), false);
  assert.equal(isAuctionTime(at(...day, 9, 30)), false);
  assert.equal(isAuctionTime(at(2026, 12, 19, 9, 20)), false, '周六');
});

test('记录竞价快照：按时分聚合，同一分钟取最后价格', () => {
  let now = at(2026, 12, 15, 9, 15, 30);
  const rec = createAuctionRecorder({ now: () => now });

  rec.record(q('sh600519', 1500));
  now = at(2026, 12, 15, 9, 15, 50);
  rec.record(q('sh600519', 1502)); // 同一分钟覆盖
  now = at(2026, 12, 15, 9, 18, 10);
  rec.record(q('sh600519', 1510));

  const pts = rec.pointsFor('sh600519', '2026-12-15');
  assert.deepEqual(pts.map((p) => [p.t, p.price]), [['09:15', 1502], ['09:18', 1510]]);
  assert.equal(pts[0].volume, 0, '竞价点没有成交量柱，给 0 避免图表出现 NaN');
});

test('非竞价时段不记录', () => {
  const rec = createAuctionRecorder({ now: () => at(2026, 12, 15, 9, 40) });
  rec.record(q('sh600519', 1510));
  assert.deepEqual(rec.pointsFor('sh600519', '2026-12-15'), []);
});

test('无效价格一律跳过（竞价初期常见 0 / null）', () => {
  const rec = createAuctionRecorder({ now: () => at(2026, 12, 15, 9, 16) });
  rec.record(new Map([
    ['sh600519', { id: 'sh600519', price: 0 }],
    ['sz000001', { id: 'sz000001', price: null }],
    ['sz300750', { id: 'sz300750', price: NaN }],
    ['sh601398', { id: 'sh601398', price: 5.2 }],
  ]));
  assert.deepEqual(rec.pointsFor('sh600519', '2026-12-15'), []);
  assert.deepEqual(rec.pointsFor('sz000001', '2026-12-15'), []);
  assert.deepEqual(rec.pointsFor('sz300750', '2026-12-15'), []);
  assert.equal(rec.pointsFor('sh601398', '2026-12-15').length, 1);
});

test('跨交易日自动清空，且不匹配日期不返回', () => {
  let now = at(2026, 12, 15, 9, 16);
  const rec = createAuctionRecorder({ now: () => now });
  rec.record(q('sh600519', 1500));

  assert.equal(rec.pointsFor('sh600519', '2026-12-15').length, 1);
  assert.deepEqual(rec.pointsFor('sh600519', '2026-12-14'), [], '日期不匹配不返回');

  now = at(2026, 12, 16, 9, 16); // 次日
  rec.record(q('sh600519', 1600));
  assert.deepEqual(rec.pointsFor('sh600519', '2026-12-15'), [], '旧交易日记录已清空');
  const next = rec.pointsFor('sh600519', '2026-12-16');
  assert.deepEqual(next.map((p) => p.price), [1600]);
});

/* ------------------------------------------------------- 并入分时数据 */

test('applyAuctionPoints：序列已是当日 → 竞价点前置', () => {
  const chart = { date: '2026-12-15', prevClose: 1500, points: [{ t: '09:30', price: 1512 }], bars: [] };
  const pre = [{ t: '09:15', price: 1505 }, { t: '09:18', price: 1510 }];
  const out = applyAuctionPoints(chart, pre, '2026-12-15', 1499);

  assert.deepEqual(out.points.map((p) => p.t), ['09:15', '09:18', '09:30']);
  assert.equal(out.prevClose, 1500, '当日序列保留自己的昨收');
  assert.equal(chart.points.length, 1, '不修改原对象');
});

test('applyAuctionPoints：序列还是昨日（竞价进行中）→ 只画今日竞价并改用实时昨收', () => {
  const stale = { date: '2026-12-14', prevClose: 1480, points: [{ t: '09:30', price: 1490 }], bars: [] };
  const pre = [{ t: '09:15', price: 1505 }];
  const out = applyAuctionPoints(stale, pre, '2026-12-15', 1502.5);

  assert.equal(out.date, '2026-12-15');
  assert.equal(out.prevClose, 1502.5, '用实时快照昨收，而非昨日序列的昨收');
  assert.deepEqual(out.points.map((p) => p.t), ['09:15']);
});

test('applyAuctionPoints：没有竞价点则原样返回', () => {
  const chart = { date: '2026-12-15', points: [] };
  assert.equal(applyAuctionPoints(chart, [], '2026-12-15', 1500), chart);
});
