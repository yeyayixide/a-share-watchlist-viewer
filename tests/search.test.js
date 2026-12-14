'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { join } = require('node:path');

const { createSearch } = require('../src/main/search.js');

const POOL = join(__dirname, '..', 'assets', 'a-stocks.json');

test('代码精确匹配排在最前', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('600519');
  assert.equal(r[0].id, 'sh600519');
  assert.equal(r[0].code, '600519');
  assert.equal(r[0].name, '贵州茅台');
  assert.equal(r[0].inPool, true);
});

test('代码前缀匹配', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('3007');
  assert.ok(r.length > 0);
  assert.ok(r.every((c) => c.code.startsWith('3007')));
});

test('名称包含匹配', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('茅台');
  assert.ok(r.some((c) => c.code === '600519'));
});

test('空查询返回空数组', async () => {
  const s = createSearch({ poolPath: POOL });
  assert.deepEqual(await s.search(''), []);
  assert.deepEqual(await s.search('   '), []);
  assert.deepEqual(await s.search(null), []);
});

test('结果最多 limit 条，默认 12', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('60');
  assert.ok(r.length <= 12, `默认应 <=12，实际 ${r.length}`);
  const r3 = await s.search('60', 3);
  assert.ok(r3.length <= 3);
});

test('带交易所前缀的输入也能搜到', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('sh600519');
  assert.equal(r[0].id, 'sh600519');
});

test('标的池缺失时降级为纯代码候选而不崩溃', async () => {
  const s = createSearch({ poolPath: join(__dirname, 'nonexistent-pool.json') });
  const r = await s.search('600519');
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 'sh600519');
  assert.equal(r[0].inPool, false);
  assert.equal(r[0].name, '600519');
});

test('非 A 股代码不出现在结果中', async () => {
  const s = createSearch({ poolPath: POOL });
  assert.deepEqual(await s.search('510300'), []);
  assert.deepEqual(await s.search('830799'), []);
});

test('无匹配时返回空数组', async () => {
  const s = createSearch({ poolPath: POOL });
  assert.deepEqual(await s.search('zzzzz'), []);
});

test('每条结果都带 market 与 id 一致性', async () => {
  const s = createSearch({ poolPath: POOL });
  for (const c of await s.search('000001')) {
    assert.equal(c.id, c.market + c.code);
    assert.ok(['sh', 'sz', 'bj'].includes(c.market));
  }
});

test('标的池只加载一次（多次搜索复用）', async () => {
  const s = createSearch({ poolPath: POOL });
  await s.search('茅台');
  await s.search('平安');
  assert.equal(s.loadCount(), 1);
});

test('名称去空格后仍能匹配（如「万 科A」）', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('万科');
  assert.ok(r.some((c) => c.code === '000002'), '应能搜到万 科A');
});
