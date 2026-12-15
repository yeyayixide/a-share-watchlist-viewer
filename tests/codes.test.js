'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { normalizeCode, marketOf, isAShareCode, isFundCode } = require('../src/shared/codes.js');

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

test('前缀与市场不符时以号段为准并纠正', () => {
  assert.equal(normalizeCode('sz600519').id, 'sh600519');
  assert.equal(normalizeCode('sh000001').id, 'sz000001');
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
  assert.equal(marketOf('830799'), null);
  assert.equal(isAShareCode('600519'), true);
  assert.equal(isAShareCode('900901'), false);
});
