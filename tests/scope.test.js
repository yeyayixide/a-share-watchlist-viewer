'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { computePollIds } = require('../src/main/scope.js');

// 「全部」= 未分类（categoryIds 为空）；属于分类的股票只在对应分类页里
const stocks = [
  { id: 'sh600519', code: '600519', sort: 1, categoryIds: [] },
  { id: 'sz000001', code: '000001', sort: 2, categoryIds: ['c1'] },
  { id: 'sz300750', code: '300750', sort: 3, categoryIds: ['c1'] },
  { id: 'sh688981', code: '688981', sort: 4, categoryIds: [] },
];

const make = (settings = {}) => ({ stocks, settings: { capsule: { codes: [] }, ...settings } });

test('all 页面 → 只轮询未分类 + 胶囊默认第一只（已包含）', () => {
  assert.deepEqual(computePollIds(make(), 'all'), ['sh600519', 'sh688981']);
});

test('分类页面 → 只轮询该分类 + 胶囊默认的第一只', () => {
  const ids = computePollIds(make(), 'c1');
  assert.deepEqual(ids.sort(), ['sh600519', 'sz000001', 'sz300750'].sort());
});

test('多分类股票在两个分类页都会纳入轮询', () => {
  const multi = [
    { id: 'sh600519', code: '600519', sort: 1, categoryIds: ['c1', 'c2'] },
    { id: 'sz000001', code: '000001', sort: 2, categoryIds: ['c1'] },
  ];
  const data = { stocks: multi, settings: { capsule: { codes: [] }, topbar: { codes: [] } } };
  assert.deepEqual(computePollIds(data, 'c2'), ['sh600519']);
  assert.deepEqual(computePollIds(data, 'all'), ['sh600519'], '全部无未分类，仅胶囊默认第一只');
});

test('胶囊配置在别的分类里也要纳入轮询', () => {
  const ids = computePollIds(make({ capsule: { codes: ['sz300750'] } }), 'all');
  assert.deepEqual(ids.sort(), ['sh600519', 'sh688981', 'sz300750'].sort());
});

test('顶栏自选条的标的即使在别的分类也纳入轮询', () => {
  const ids = computePollIds(make({ topbar: { codes: ['sz300750'] } }), 'all');
  assert.deepEqual(ids.sort(), ['sh600519', 'sh688981', 'sz300750'].sort());
});

test('同一只不重复计入', () => {
  const ids = computePollIds(make({ topbar: { codes: ['sh600519'] } }), 'all');
  assert.equal(ids.filter((id) => id === 'sh600519').length, 1);
  assert.equal(ids.length, 2);
});

test('空数据返回空数组', () => {
  assert.deepEqual(computePollIds({ stocks: [], settings: { capsule: { codes: [] } } }, 'all'), []);
});
