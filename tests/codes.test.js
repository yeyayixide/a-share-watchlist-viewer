'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { normalizeCode, marketOf, isAShareCode, isFundCode, isIndexCode } = require('../src/shared/codes.js');

test('上交所 60/68 开头', () => {
  assert.deepEqual(normalizeCode('600519'), { id: 'sh600519', code: '600519', market: 'sh' });
  assert.deepEqual(normalizeCode('688981'), { id: 'sh688981', code: '688981', market: 'sh' });
  assert.deepEqual(normalizeCode('sh600519'), { id: 'sh600519', code: '600519', market: 'sh' });
  assert.deepEqual(normalizeCode('SH600519'), { id: 'sh600519', code: '600519', market: 'sh' });
});

test('深交所 00/30 开头', () => {
  assert.deepEqual(normalizeCode('000001'), { id: 'sz000001', code: '000001', market: 'sz' });
  assert.deepEqual(normalizeCode('300750'), { id: 'sz300750', code: '300750', market: 'sz' });
  assert.deepEqual(normalizeCode('sz000001'), { id: 'sz000001', code: '000001', market: 'sz' });
});

test('北交所 92 开头', () => {
  assert.deepEqual(normalizeCode('920000'), { id: 'bj920000', code: '920000', market: 'bj' });
  assert.deepEqual(normalizeCode('bj920000'), { id: 'bj920000', code: '920000', market: 'bj' });
});

test('非法输入返回 null', () => {
  for (const bad of ['', '60051', '6005190', '830799', '900901', 'abcdef', null, undefined, 600519]) {
    assert.equal(normalizeCode(bad), null, `应拒绝: ${JSON.stringify(bad)}`);
  }
});

test('前缀与市场不符时以号段为准并纠正（指数号段除外）', () => {
  assert.equal(normalizeCode('sz600519').id, 'sh600519');
  assert.equal(normalizeCode('sh300750').id, 'sz300750');
  assert.equal(normalizeCode('sz000300').id, 'sz000300');
});

test('指数：写全前缀时按指数号段识别，同号不冲突', () => {
  // 沪市指数 000xxx：必须带 sh 前缀，否则会被 00 号段判成深市股票
  assert.deepEqual(normalizeCode('sh000001'), { id: 'sh000001', code: '000001', market: 'sh' });
  assert.deepEqual(normalizeCode('000001'), { id: 'sz000001', code: '000001', market: 'sz' }, '裸代码仍是平安银行');
  assert.deepEqual(normalizeCode('sh000300'), { id: 'sh000300', code: '000300', market: 'sh' });
  assert.equal(normalizeCode('SH000905').id, 'sh000905');
  // 深市指数 399xxx：有无前缀都能识别
  assert.deepEqual(normalizeCode('399001'), { id: 'sz399001', code: '399001', market: 'sz' });
  assert.deepEqual(normalizeCode('sz399006'), { id: 'sz399006', code: '399006', market: 'sz' });
  assert.equal(normalizeCode('sh399001').id, 'sz399001', '指数前缀写错仍按号段纠正');
  // 北证指数 899xxx
  assert.deepEqual(normalizeCode('899050'), { id: 'bj899050', code: '899050', market: 'bj' });
  assert.equal(normalizeCode('bj899601').id, 'bj899601');
});

test('isIndexCode 区分指数与股票/基金', () => {
  assert.equal(isIndexCode('sh000001'), true);
  assert.equal(isIndexCode('sh000300'), true);
  assert.equal(isIndexCode('sz399001'), true);
  assert.equal(isIndexCode('399006'), true);
  assert.equal(isIndexCode('bj899050'), true);
  assert.equal(isIndexCode('sz000001'), false, '平安银行是指数吗？不是');
  assert.equal(isIndexCode('000001'), false);
  assert.equal(isIndexCode('sh600519'), false);
  assert.equal(isIndexCode('sh510300'), false);
  assert.equal(isIndexCode('sz300750'), false);
  assert.equal(isIndexCode('sh000001'.slice(2)), false, '裸 000001 不视为指数');
});

test('空白容忍', () => {
  assert.equal(normalizeCode('  600519  ').id, 'sh600519');
});

test('场内基金（ETF / LOF）号段', () => {
  assert.deepEqual(normalizeCode('510300'), { id: 'sh510300', code: '510300', market: 'sh' });
  assert.deepEqual(normalizeCode('sh588000'), { id: 'sh588000', code: '588000', market: 'sh' });
  assert.deepEqual(normalizeCode('159915'), { id: 'sz159915', code: '159915', market: 'sz' });
  assert.deepEqual(normalizeCode('161725'), { id: 'sz161725', code: '161725', market: 'sz' });
  assert.equal(normalizeCode('sz510300').id, 'sh510300', '前缀写错以号段为准');
});

test('isFundCode 区分基金与股票', () => {
  assert.equal(isFundCode('510300'), true);
  assert.equal(isFundCode('sh159915'), true);
  assert.equal(isFundCode('161725'), true);
  assert.equal(isFundCode('600519'), false);
  assert.equal(isFundCode('000001'), false);
  assert.equal(isFundCode('688981'), false);
});

test('marketOf / isAShareCode', () => {
  assert.equal(marketOf('600519'), 'sh');
  assert.equal(marketOf('300750'), 'sz');
  assert.equal(marketOf('920000'), 'bj');
  assert.equal(marketOf('510300'), 'sh');
  assert.equal(marketOf('399001'), 'sz', '深证指数');
  assert.equal(marketOf('899050'), 'bj', '北证指数');
  assert.equal(marketOf('830799'), null);
  assert.equal(isAShareCode('600519'), true);
  assert.equal(isAShareCode('900901'), false);
});
