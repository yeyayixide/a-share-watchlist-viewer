'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { createPoller, computeInterval, computeQuoteStatus } = require('../src/main/poller.js');

test('computeInterval：全部可见且开市按 pollMs', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, trading: true, mainVisible: true, capsuleVisible: true, failures: 0 }),
    15000,
  );
});

test('computeInterval：主窗隐藏但胶囊可见 ×2', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, trading: true, mainVisible: false, capsuleVisible: true, failures: 0 }),
    30000,
  );
});

test('computeInterval：休市 ×4', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, trading: false, mainVisible: true, capsuleVisible: true, failures: 0 }),
    60000,
  );
});

test('computeInterval：两个窗口都隐藏则暂停', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, trading: true, mainVisible: false, capsuleVisible: false, failures: 0 }),
    null,
  );
});

test('computeInterval：多个条件取最大倍数而非相乘', () => {
  // 隐藏(×2) + 休市(×4) → 取 ×4 = 60000，不是 ×8
  assert.equal(
    computeInterval({ pollMs: 15000, trading: false, mainVisible: false, capsuleVisible: true, failures: 0 }),
    60000,
  );
});

test('computeInterval：失败退避 ×2 / ×4，上限 60 秒', () => {
  const base = { pollMs: 15000, trading: true, mainVisible: true, capsuleVisible: true };
  assert.equal(computeInterval({ ...base, failures: 1 }), 15000, '失败 1 次不放大');
  assert.equal(computeInterval({ ...base, failures: 2 }), 30000);
  assert.equal(computeInterval({ ...base, failures: 3 }), 60000);
  assert.equal(
    computeInterval({ pollMs: 60000, trading: false, mainVisible: true, capsuleVisible: true, failures: 5 }),
    60000,
    '不应超过 60 秒上限',
  );
});

test('computeQuoteStatus：四态与优先级', () => {
  const q = { price: 10 };
  assert.equal(computeQuoteStatus(null, false, true), 'missing');
  assert.equal(computeQuoteStatus(null, true, true), 'stale', '曾成功但现在拿不到');
  assert.equal(computeQuoteStatus(q, true, false), 'closed', '有数据但休市');
  assert.equal(computeQuoteStatus(q, true, true), 'live');
});

test('computeQuoteStatus：休市与旧数据不并存，拿不到数据只标 stale', () => {
  // 拿不到数据时无从判断是否休市，只能标 stale
  assert.equal(computeQuoteStatus(null, true, false), 'stale');
});

test('成功后失败计数复位', async () => {
  let fail = true;
  const p = createPoller({
    fetchQuotes: async () => {
      if (fail) throw new Error('x');
      return new Map();
    },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date('2026-12-14T02:00:00Z'),
  });
  p.setVisible(true, true);
  await p.refreshNow();
  assert.equal(p.getState().consecutiveFailures, 1);
  fail = false;
  await p.refreshNow();
  assert.equal(p.getState().consecutiveFailures, 0);
});

test('refreshNow 失败时不广播空结果', async () => {
  const seen = [];
  const p = createPoller({
    fetchQuotes: async () => { throw new Error('x'); },
    getIds: () => ['sh600519'],
    onQuotes: (q) => seen.push(q),
    now: () => new Date(),
  });
  p.setVisible(true, true);
  await p.refreshNow();
  assert.equal(seen.length, 0, '失败不应广播');
});

test('无自选时不发请求', async () => {
  let called = 0;
  const p = createPoller({
    fetchQuotes: async () => { called++; return new Map(); },
    getIds: () => [],
    onQuotes: () => {},
    now: () => new Date(),
  });
  await p.refreshNow();
  assert.equal(called, 0);
});

test('同一轮内复用快照缓存，不重复请求', async () => {
  let called = 0;
  let clock = 0;
  const p = createPoller({
    fetchQuotes: async () => { called++; return new Map([['sh600519', { id: 'sh600519', price: 10 }]]); },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date('2026-12-14T02:00:00Z'),
    nowMs: () => clock,
  });
  p.setVisible(true, true);
  await p.refreshNow();
  await p.refreshNow();
  assert.equal(called, 1, 'TTL 内应复用');
  clock = 20000;
  await p.refreshNow();
  assert.equal(called, 2, '超过间隔应重新取');
});

test('stop 后不再调度', async () => {
  let called = 0;
  const p = createPoller({
    fetchQuotes: async () => { called++; return new Map(); },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date(),
  });
  p.setVisible(true, true);
  p.start();
  p.stop();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(called, 0);
});

test('start 立即拉一次，不必等满一个间隔', async () => {
  let called = 0;
  const p = createPoller({
    fetchQuotes: async () => { called++; return new Map([['sh600519', { id: 'sh600519', price: 10 }]]); },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date(),
  });
  p.setVisible(true, true);
  p.start();
  await new Promise((r) => setTimeout(r, 50));
  p.stop();
  assert.equal(called, 1, '启动后应立即请求一次，否则首屏一直显示 --');
});

test('getState 返回 quotes / lastSuccessAt / consecutiveFailures', async () => {
  const p = createPoller({
    fetchQuotes: async () => new Map([['sh600519', { id: 'sh600519', price: 10 }]]),
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date('2026-12-14T02:00:00Z'),
  });
  p.setVisible(true, true);
  await p.refreshNow();
  const st = p.getState();
  assert.equal(st.quotes.get('sh600519').price, 10);
  assert.equal(typeof st.lastSuccessAt, 'string');
  assert.equal(st.consecutiveFailures, 0);
});

test('失败时保留上一次成功的行情（供渲染层标 stale）', async () => {
  let fail = false;
  const p = createPoller({
    fetchQuotes: async () => {
      if (fail) throw new Error('x');
      return new Map([['sh600519', { id: 'sh600519', price: 10 }]]);
    },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date(),
  });
  p.setVisible(true, true);
  await p.refreshNow();
  fail = true;
  // 第二次必须绕过轮内缓存才真正发请求；规格 5.4 要求前台恢复/手动刷新立即补拉
  await p.refreshNow({ force: true });
  assert.equal(p.getState().quotes.get('sh600519').price, 10, '旧数据应保留供上层判定 stale');
  assert.equal(p.getState().consecutiveFailures, 1);
});

test('fetchOnce 不广播、不改失败计数', async () => {
  let calls = 0;
  let broadcast = 0;
  const p = createPoller({
    fetchQuotes: async () => { calls++; return new Map([['sh600519', { id: 'sh600519', price: 10 }]]); },
    getIds: () => [],
    onQuotes: () => { broadcast++; },
    now: () => new Date(),
  });
  const got = await p.fetchOnce(['sh600519']);
  assert.equal(got.get('sh600519').price, 10);
  assert.equal(calls, 1);
  assert.equal(broadcast, 0, 'fetchOnce 不应广播');
  assert.equal(p.getState().consecutiveFailures, 0);
});

test('fetchOnce 失败返回空 Map 而不抛错', async () => {
  const p = createPoller({
    fetchQuotes: async () => { throw new Error('boom'); },
    getIds: () => [],
    onQuotes: () => {},
    now: () => new Date(),
  });
  const got = await p.fetchOnce(['sh600519']);
  assert.equal(got.size, 0);
  assert.equal(p.getState().consecutiveFailures, 0, '不应影响轮询的失败计数');
});

test('seedQuote 立即让新加的股票有行情，不必等下一轮', async () => {
  const p = createPoller({
    fetchQuotes: async () => new Map(),
    getIds: () => [],
    onQuotes: () => {},
    now: () => new Date(),
  });
  p.seedQuote('sh600519', { id: 'sh600519', price: 1547.13, name: '贵州茅台' });

  const st = p.getState();
  assert.equal(st.quotes.get('sh600519').price, 1547.13);
  assert.equal(st.hasEverSucceeded, true, '有行情后不应再判为 missing');
});

test('seedQuote 忽略非法入参', async () => {
  const p = createPoller({
    fetchQuotes: async () => new Map(),
    getIds: () => [],
    onQuotes: () => {},
    now: () => new Date(),
  });
  p.seedQuote('', { price: 1 });
  p.seedQuote('sh600519', null);
  assert.equal(p.getState().quotes.size, 0);
  assert.equal(p.getState().hasEverSucceeded, false);
});
test('force 刷新绕过轮内缓存', async () => {
  let called = 0;
  const p = createPoller({
    fetchQuotes: async () => { called++; return new Map([['sh600519', { id: 'sh600519', price: 10 }]]); },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date(),
    nowMs: () => 0,
  });
  p.setVisible(true, true);
  await p.refreshNow();
  await p.refreshNow();
  assert.equal(called, 1, '非 force 命中缓存');
  await p.refreshNow({ force: true });
  assert.equal(called, 2, 'force 应真正发请求');
});
