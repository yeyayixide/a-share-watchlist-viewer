'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { normalizeData, defaultData, normalizeNote, SCHEMA_VERSION } = require('../src/main/model.js');
const { MAX_CAPSULE_CODES, MAX_TOPBAR_CODES } = require('../src/shared/constants.js');

const stock = (over = {}) => ({
  id: 'sh600519',
  code: '600519',
  name: '贵州茅台',
  categoryIds: [],
  note: '',
  sort: 1,
  addedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

test('空/非法输入返回空态', () => {
  for (const bad of [null, undefined, 42, 'x', []]) {
    const { data } = normalizeData(bad);
    assert.deepEqual(data.stocks, [], `stocks 应为空: ${JSON.stringify(bad)}`);
    assert.deepEqual(data.categories, []);
    assert.equal(data.schemaVersion, SCHEMA_VERSION);
  }
});

test('defaultData 结构完整', () => {
  const d = defaultData();
  assert.equal(d.schemaVersion, 1);
  assert.deepEqual(d.stocks, []);
  assert.deepEqual(d.categories, []);
  assert.equal(d.settings.pollMs, 1000);
  assert.equal(d.settings.colorMode, 'red-up');
  assert.deepEqual(d.settings.capsule, { enabled: true, mode: 'detail', bg: 'transparent', fontSize: 11, squareSize: 8, codes: [] });
});

test('单条非法只丢该条，其余保留', () => {
  const { data, dropped } = normalizeData({
    stocks: [
      stock(),
      { id: 'bad', code: '830799' }, // 非法号段
      stock({ id: 'sz000001', code: '000001', name: '平安银行', sort: 2 }),
    ],
    categories: [],
    settings: {},
  });
  assert.equal(data.stocks.length, 2);
  assert.equal(dropped, 1);
});

test('重复 id 保留第一条', () => {
  const { data } = normalizeData({
    stocks: [stock({ name: '甲' }), stock({ name: '乙', sort: 2 })],
  });
  assert.equal(data.stocks.length, 1);
  assert.equal(data.stocks[0].name, '甲');
});

test('schemaVersion 高于当前时抛出', () => {
  assert.throws(() => normalizeData({ schemaVersion: 99, stocks: [], categories: [] }), /schemaVersion/);
});

test('note 剥控制字符、保留换行、截断 200 字', () => {
  assert.equal(normalizeNote('a\u0000b\nc'), 'ab\nc');
  assert.equal(normalizeNote('x'.repeat(300)).length, 200);
  assert.equal(normalizeNote(null), '');
  assert.equal(normalizeNote(undefined), '');
  assert.equal(normalizeNote(123), '');
});

test('sort 非法时按数组下标重排', () => {
  const { data } = normalizeData({
    stocks: [
      stock({ sort: 'oops' }),
      stock({ id: 'sz000001', code: '000001', name: 'B', sort: null }),
    ],
  });
  assert.deepEqual(data.stocks.map((s) => s.sort), [1, 2]);
});

test('分类被引用但不存在时股票转为未分类', () => {
  const { data } = normalizeData({
    categories: [],
    stocks: [stock({ categoryIds: ['c_gone'] })],
  });
  assert.deepEqual(data.stocks[0].categoryIds, []);
});

test('分类存在时归属保留（可多分类）', () => {
  const { data } = normalizeData({
    categories: [{ id: 'c_1', name: '核心', sort: 1 }, { id: 'c_2', name: '观察', sort: 2 }],
    stocks: [stock({ categoryIds: ['c_1', 'c_2', 'c_1'] })],
  });
  assert.deepEqual(data.stocks[0].categoryIds, ['c_1', 'c_2']);
});

test('旧版单值 categoryId 读入时升级为 categoryIds', () => {
  const { data } = normalizeData({
    categories: [{ id: 'c_1', name: '核心', sort: 1 }],
    stocks: [stock({ categoryId: 'c_1', categoryIds: undefined })],
  });
  assert.deepEqual(data.stocks[0].categoryIds, ['c_1']);
  assert.equal('categoryId' in data.stocks[0], false);
  const none = normalizeData({ stocks: [stock({ categoryId: null, categoryIds: undefined })] }).data;
  assert.deepEqual(none.stocks[0].categoryIds, []);
});

test('场内基金（ETF/LOF）可入自选，B 股等仍被丢弃', () => {
  const { data } = normalizeData({
    stocks: [
      { id: 'sh510300', code: '510300', name: '沪深300ETF' },
      { id: 'sz159915', code: '159915', name: '创业板ETF' },
      { id: 'sh900901', code: '900901', name: 'B股' },
    ],
  });
  assert.deepEqual(data.stocks.map((s) => s.id), ['sh510300', 'sz159915']);
});

test('指数可入自选（带前缀 id 与同号股票区分）', () => {
  const { data } = normalizeData({
    stocks: [
      { id: 'sh000001', code: 'sh000001', name: '上证指数' },
      { id: 'sz399001', code: '399001', name: '深证成指' },
      { id: 'bj899050', code: '899050', name: '北证50' },
      { id: 'sz000001', code: '000001', name: '平安银行' },
    ],
  });
  assert.deepEqual(data.stocks.map((s) => s.id), ['sh000001', 'sz399001', 'bj899050', 'sz000001']);
  assert.equal(data.stocks[0].name, '上证指数');

  // 往返规范化（store.mutate 每次都会走 normalizeData）：指数 id 不得被 code 号段改写
  const again = normalizeData({ stocks: [{ id: 'sh000001', code: '000001', name: '上证指数' }] }).data;
  assert.equal(again.stocks[0].id, 'sh000001');
  assert.equal(again.stocks[0].code, '000001');
  const stock = normalizeData({ stocks: [{ id: 'sz000001', code: '000001', name: '平安银行' }] }).data;
  assert.equal(stock.stocks[0].id, 'sz000001');
});

test('topbar.codes 过滤掉不在自选中的 id，且不超过上限', () => {
  const many = Array.from({ length: 8 }, (_, i) => stock({
    id: `sh60051${i}`,
    code: `60051${i}`,
    sort: i,
  }));
  const { data } = normalizeData({
    stocks: [stock(), ...many],
    settings: { topbar: { codes: ['sh600519', 'sz999999', ...many.map((s) => s.id)] } },
  });
  assert.equal(data.settings.topbar.codes.includes('sz999999'), false);
  assert.ok(data.settings.topbar.codes.length <= MAX_TOPBAR_CODES);
  assert.equal(data.settings.topbar.codes[0], 'sh600519');
  assert.deepEqual(normalizeData({}).data.settings.topbar, { codes: [] });
});

test('pollWindow：缺省补齐、非法回落、合法保留', () => {
  const d0 = normalizeData({}).data.settings.pollWindow;
  assert.deepEqual(d0, {
    enabled: true,
    morningStart: '09:15',
    morningEnd: '11:30',
    afternoonStart: '13:00',
    afternoonEnd: '15:30',
  });

  const custom = normalizeData({
    settings: { pollWindow: { enabled: false, morningStart: '09:00', morningEnd: '12:00' } },
  }).data.settings.pollWindow;
  assert.equal(custom.enabled, false);
  assert.equal(custom.morningStart, '09:00');
  assert.equal(custom.morningEnd, '12:00');
  assert.equal(custom.afternoonStart, '13:00', '未提供的字段补默认');

  const bad = normalizeData({
    settings: { pollWindow: { morningStart: '13:00', morningEnd: '09:00' } },
  }).data.settings.pollWindow;
  assert.equal(bad.morningStart, '09:15', '倒置回落默认');
  assert.equal(bad.morningEnd, '11:30');
});

test('pollMs 非法回落默认 1000，合法值保留', () => {
  assert.equal(normalizeData({ settings: { pollMs: 777 } }).data.settings.pollMs, 1000);
  assert.equal(normalizeData({ settings: { pollMs: 30000 } }).data.settings.pollMs, 30000);
});

test('colorMode 白名单', () => {
  assert.equal(normalizeData({ settings: { colorMode: 'green-up' } }).data.settings.colorMode, 'green-up');
  assert.equal(normalizeData({ settings: { colorMode: 'nonsense' } }).data.settings.colorMode, 'red-up');
});

test('capsule.mode 白名单，缺省为 detail', () => {
  assert.equal(normalizeData({ settings: { capsule: { mode: 'blocks' } } }).data.settings.capsule.mode, 'blocks');
  assert.equal(normalizeData({ settings: { capsule: { mode: 'nonsense' } } }).data.settings.capsule.mode, 'detail');
  assert.equal(normalizeData({}).data.settings.capsule.mode, 'detail');
});

test('capsule.bg 只接受 transparent 或 #rrggbb，缺省透明', () => {
  assert.equal(normalizeData({ settings: { capsule: { bg: '#1a2b3c' } } }).data.settings.capsule.bg, '#1a2b3c');
  assert.equal(normalizeData({ settings: { capsule: { bg: 'transparent' } } }).data.settings.capsule.bg, 'transparent');
  assert.equal(normalizeData({ settings: { capsule: { bg: 'red' } } }).data.settings.capsule.bg, 'transparent');
  assert.equal(normalizeData({ settings: { capsule: { bg: '#12' } } }).data.settings.capsule.bg, 'transparent');
  assert.equal(normalizeData({}).data.settings.capsule.bg, 'transparent');
});

test('capsule.codes 过滤掉不在自选中的 id，且不超过上限', () => {
  const many = Array.from({ length: 12 }, (_, i) => stock({
    id: `sh60051${String(i).padStart(1, '0')}`,
    code: `60051${i}`,
    sort: i,
  }));
  const { data } = normalizeData({
    stocks: [stock(), ...many],
    settings: { capsule: { enabled: true, codes: ['sh600519', 'sz000001', ...many.map((s) => s.id)] } },
  });
  assert.equal(data.settings.capsule.codes.includes('sz000001'), false, '不在自选的应被过滤');
  assert.ok(data.settings.capsule.codes.length <= MAX_CAPSULE_CODES);
  assert.equal(data.settings.capsule.codes[0], 'sh600519');
});

test('分类置顶字段：缺省 false，只认布尔 true', () => {
  const { data } = normalizeData({
    categories: [
      { id: 'c_1', name: 'A', sort: 1 },
      { id: 'c_2', name: 'B', sort: 2, pinned: true },
      { id: 'c_3', name: 'C', sort: 3, pinned: 'yes' },
    ],
  });
  assert.equal(data.categories.find((c) => c.id === 'c_1').pinned, false);
  assert.equal(data.categories.find((c) => c.id === 'c_2').pinned, true);
  assert.equal(data.categories.find((c) => c.id === 'c_3').pinned, false);
});

test('分类名剥控制字符并限长', () => {
  const { data } = normalizeData({
    categories: [{ id: 'c_1', name: '  核心\u0000持仓  ', sort: 1 }],
  });
  assert.equal(data.categories[0].name, '核心持仓');
});

test('空名分类被丢弃', () => {
  const { data, dropped } = normalizeData({
    categories: [{ id: 'c_1', name: '   ', sort: 1 }],
  });
  assert.equal(data.categories.length, 0);
  assert.equal(dropped, 1);
});
