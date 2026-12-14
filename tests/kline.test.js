'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const { parseMinute, parseKline, calcMA, createChartCache } = require('../src/main/kline.js');

const fixture = (name) => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));

test('分时透传序列所属交易日（竞价时段会返回上一交易日）', () => {
  const json = fixture('tencent-minute.json');
  const { date } = parseMinute(json, 'sh600519');
  const raw = json.data.sh600519.data.date;
  assert.match(raw, /^\d{8}$/);
  assert.equal(date, `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`);
  assert.equal(parseMinute({}, 'sh600519').date, null, '无数据时日期为 null');
});

test('分时成交量做差分转单分钟增量', () => {
  const { points } = parseMinute(fixture('tencent-minute.json'), 'sh600519');
  assert.ok(points.length > 10);
  assert.equal(points[0].volume, 379, '第一根保留累计值');
  assert.equal(points[1].volume, 1672 - 379, '其后取差值');
  assert.ok(points.slice(1).every((p) => p.volume >= 0), '差分结果不应为负');
});

test('分时累计成交量单调递增（前置条件验证）', () => {
  const raw = fixture('tencent-minute.json').data.sh600519.data.data;
  const cum = raw.map((row) => Number(row.split(' ')[2]));
  for (let i = 1; i < cum.length; i++) {
    assert.ok(cum[i] >= cum[i - 1], `第 ${i} 根累计量回退`);
  }
});

test('分时解析价格、时间与昨收', () => {
  const { points, prevClose } = parseMinute(fixture('tencent-minute.json'), 'sh600519');
  assert.equal(points[0].t, '09:30');
  assert.equal(points[0].price, 1535.00);
  assert.equal(prevClose, 1542.00);
});

test('分时时间格式化为 HH:MM', () => {
  const { points } = parseMinute(fixture('tencent-minute.json'), 'sh600519');
  for (const p of points) {
    assert.match(p.t, /^\d{2}:\d{2}$/);
  }
});

test('日K解析开收高低顺序正确', () => {
  const { bars, adjusted } = parseKline(fixture('tencent-kline-day.json'), 'sh600519', 'day');
  assert.equal(adjusted, true, '腾讯返回 qfqday，应为前复权');
  assert.ok(bars.length > 100);
  const b = bars[0];
  assert.ok(b.high >= Math.max(b.open, b.close), `high 应最大: ${JSON.stringify(b)}`);
  assert.ok(b.low <= Math.min(b.open, b.close), `low 应最小: ${JSON.stringify(b)}`);
});

test('全部日K都满足高低约束', () => {
  const { bars } = parseKline(fixture('tencent-kline-day.json'), 'sh600519', 'day');
  for (const b of bars) {
    assert.ok(b.high >= Math.max(b.open, b.close), `坏数据 ${b.date}`);
    assert.ok(b.low <= Math.min(b.open, b.close), `坏数据 ${b.date}`);
  }
});

test('周K解析', () => {
  const { bars, adjusted } = parseKline(fixture('tencent-kline-week.json'), 'sh600519', 'week');
  assert.equal(adjusted, true);
  assert.ok(bars.length > 50);
  assert.match(bars[0].date, /^\d{4}-\d{2}-\d{2}$/);
});

test('qfq 键缺失时回落不复权并如实标注', () => {
  const raw = { data: { sh600519: { day: [['2026-12-04', '1', '2', '3', '0.5', '100']] } } };
  const { adjusted, bars } = parseKline(raw, 'sh600519', 'day');
  assert.equal(adjusted, false);
  assert.equal(bars.length, 1);
  assert.equal(bars[0].open, 1);
  assert.equal(bars[0].close, 2);
  assert.equal(bars[0].high, 3);
  assert.equal(bars[0].low, 0.5);
});

test('K线为空时不抛错', () => {
  const { bars, adjusted } = parseKline({ data: { sh600519: {} } }, 'sh600519', 'day');
  assert.deepEqual(bars, []);
  assert.equal(adjusted, false);
});

test('K线输入非法时不抛错', () => {
  for (const bad of [null, undefined, {}, { data: null }]) {
    const { bars } = parseKline(bad, 'sh600519', 'day');
    assert.deepEqual(bars, []);
  }
});

test('MA 计算：前 n-1 位为 null', () => {
  const ma = calcMA([1, 2, 3, 4, 5], 3);
  assert.deepEqual(ma, [null, null, 2, 3, 4]);
});

test('K线数据不足 n 根时 MA 全为 null 而不报错', () => {
  assert.deepEqual(calcMA([1, 2], 5), [null, null]);
});

test('MA 空数组返回空数组', () => {
  assert.deepEqual(calcMA([], 5), []);
});

test('分时非法输入返回空点集', () => {
  for (const bad of [null, {}, { data: {} }, { data: { sh600519: {} } }]) {
    const { points, prevClose } = parseMinute(bad, 'sh600519');
    assert.deepEqual(points, []);
    assert.equal(prevClose, null);
  }
});

test('createChartCache 在 TTL 内复用结果', async () => {
  let calls = 0;
  let clock = 0;
  const cache = createChartCache({
    fetchChart: async () => { calls++; return { period: 'day', bars: [], adjusted: true, prevClose: null, points: [] }; },
    now: () => clock,
  });
  await cache.get('sh600519', 'day');
  await cache.get('sh600519', 'day');
  assert.equal(calls, 1, 'TTL 内应复用');
  clock = 5 * 60 * 1000 + 1;
  await cache.get('sh600519', 'day');
  assert.equal(calls, 2, '超过日K TTL(5min) 应重新取');
});

test('createChartCache 不同周期独立缓存', async () => {
  let calls = 0;
  const cache = createChartCache({
    fetchChart: async (id, period) => { calls++; return { period, bars: [], adjusted: true, prevClose: null, points: [] }; },
    now: () => 0,
  });
  await cache.get('sh600519', 'day');
  await cache.get('sh600519', 'week');
  assert.equal(calls, 2);
});

test('createChartCache 取数失败不缓存失败结果', async () => {
  let calls = 0;
  const cache = createChartCache({
    fetchChart: async () => { calls++; throw new Error('boom'); },
    now: () => 0,
  });
  await assert.rejects(() => cache.get('sh600519', 'day'), /boom/);
  await assert.rejects(() => cache.get('sh600519', 'day'), /boom/);
  assert.equal(calls, 2, '失败不应被缓存');
});
