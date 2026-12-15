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

test('非法号段代码不出现在结果中', async () => {
  const s = createSearch({ poolPath: POOL });
  assert.deepEqual(await s.search('830799'), []);
  assert.deepEqual(await s.search('900901'), []);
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

test('ETF / LOF 可按代码与名称搜到', async () => {
  const s = createSearch({ poolPath: POOL });
  const byCode = await s.search('510300');
  assert.equal(byCode[0].id, 'sh510300');
  assert.equal(byCode[0].market, 'sh');
  assert.ok(byCode[0].name.includes('沪深300ETF'));
  assert.equal(byCode[0].inPool, true);

  const byName = await s.search('沪深300ETF');
  assert.ok(byName.length > 0);
  assert.ok(byName.every((c) => c.code.length === 6));

  const lof = await s.search('161725');
  assert.ok(lof.some((c) => c.id === 'sz161725'), '深市 LOF 应能搜到');
});

test('拼音首字母与全拼搜索', async () => {
  const s = createSearch({ poolPath: POOL });
  const byInitials = await s.search('gzmt');
  assert.equal(byInitials[0].code, '600519', 'gzmt → 贵州茅台');

  const byFull = await s.search('guizhoumaotai');
  assert.equal(byFull[0].code, '600519', '全拼 → 贵州茅台');

  const wka = await s.search('wka');
  assert.ok(wka.some((c) => c.code === '000002'), 'wka → 万 科A');
});

test('拼音 + 数字混输（如 hs300）也能命中 ETF', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('hs300');
  assert.ok(r.some((c) => c.code === '510300'), 'hs300 应命中 沪深300ETF');
  const r2 = await s.search('hs300etf');
  assert.ok(r2.some((c) => c.code === '510300'));
});

test('sh 这类前缀不会被当成代码前缀而全量命中', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('sh');
  assert.ok(r.length <= 12);
  const all = await s.search('sz');
  assert.ok(all.length <= 12);
});

test('指数：名称 / 拼音 / 前缀代码 / 裸代码都能搜到', async () => {
  const s = createSearch({ poolPath: POOL });

  const byName = await s.search('上证指数');
  assert.equal(byName[0].id, 'sh000001');
  assert.equal(byName[0].kind, 'index');
  assert.equal(byName[0].market, 'sh');

  const byPy = await s.search('szzs');
  assert.equal(byPy[0].id, 'sh000001', 'szzs → 上证指数');

  const byPrefixed = await s.search('sh000001');
  assert.equal(byPrefixed[0].id, 'sh000001', '写了 sh 前缀应把上证指数排第一');
  assert.ok(byPrefixed.some((c) => c.id === 'sz000001'), '同号股票仍应出现在候选里');

  const byBare = await s.search('000001');
  assert.equal(byBare[0].id, 'sz000001', '裸 000001 优先深市平安银行');
  assert.ok(byBare.some((c) => c.id === 'sh000001' && c.kind === 'index'), '同号指数也要能给到');

  const szIdx = await s.search('399001');
  assert.equal(szIdx[0].id, 'sz399001');
  assert.equal(szIdx[0].kind, 'index');

  const csi = await s.search('hs300');
  assert.equal(csi[0].id, 'sh000300', 'hs300 首选沪深300指数');

  const bj = await s.search('北证50');
  assert.ok(bj.some((c) => c.id === 'bj899050' && c.kind === 'index'));
});

test('同号指数与股票 id 不同，互不覆盖', async () => {
  const s = createSearch({ poolPath: POOL });
  const r = await s.search('000001', 20);
  const stock = r.find((c) => c.id === 'sz000001');
  const index = r.find((c) => c.id === 'sh000001');
  assert.ok(stock && index);
  assert.equal(stock.name, '平安银行');
  assert.equal(index.name, '上证指数');
});
