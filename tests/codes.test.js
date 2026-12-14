'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { normalizeCode, marketOf, isAShareCode } = require('../src/shared/codes.js');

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
  for (const bad of ['', '60051', '6005190', '510300', '830799', 'abcdef', null, undefined, 600519]) {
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

test('marketOf / isAShareCode', () => {
  assert.equal(marketOf('600519'), 'sh');
  assert.equal(marketOf('300750'), 'sz');
  assert.equal(marketOf('920000'), 'bj');
  assert.equal(marketOf('510300'), null);
  assert.equal(isAShareCode('600519'), true);
  assert.equal(isAShareCode('510300'), false);
});
