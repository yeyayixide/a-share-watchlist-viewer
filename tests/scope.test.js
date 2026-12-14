'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { computePollIds } = require('../src/main/scope.js');

const stocks = [
  { id: 'sh600519', code: '600519', sort: 1, categoryId: null },
  { id: 'sz000001', code: '000001', sort: 2, categoryId: 'c1' },
  { id: 'sz300750', code: '300750', sort: 3, categoryId: 'c1' },
  { id: 'sh688981', code: '688981', sort: 4, categoryId: null },
];

const make = (capsule = {}) => ({ stocks, settings: { capsule } });

test('all 页面 + 未配置胶囊 → 全部自选（胶囊默认第一只已包含）', () => {
  assert.deepEqual(computePollIds(make({ codes: [] }), 'all'), ['sh600519', 'sz000001', 'sz300750', 'sh688981']);
});

test('分类页面 → 只轮询该分类 + 胶囊默认的第一只', () => {
  const ids = computePollIds(make({ codes: [] }), 'c1');
  assert.deepEqual(ids.sort(), ['sh600519', 'sz000001', 'sz300750'].sort());
});

test('未分类页面 → 只轮询 categoryId 为 null 的', () => {
  const ids = computePollIds(make({ codes: [] }), '__uncategorized__');
  assert.deepEqual(ids.sort(), ['sh600519', 'sh688981'].sort());
});

test('胶囊配置在别的分类里也要纳入轮询', () => {
  const ids = computePollIds(make({ codes: ['sz300750'] }), '__uncategorized__');
  assert.deepEqual(ids.sort(), ['sh600519', 'sh688981', 'sz300750'].sort());
});

test('同一只不重复计入', () => {
  const ids = computePollIds(make({ codes: ['sh600519'] }), 'all');
  assert.equal(ids.filter((id) => id === 'sh600519').length, 1);
  assert.equal(ids.length, 4);
});

test('空数据返回空数组', () => {
  assert.deepEqual(computePollIds({ stocks: [], settings: { capsule: { codes: [] } } }, 'all'), []);
});
