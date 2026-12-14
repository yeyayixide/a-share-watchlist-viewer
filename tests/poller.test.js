'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { createPoller, computeInterval, computeQuoteStatus } = require('../src/main/poller.js');
const { isPollingWindow, msUntilPollingWindow, normalizePollWindow } = require('../src/shared/constants.js');

test('computeInterval：全部可见且在刷新时段按 pollMs', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, inWindow: true, mainVisible: true, capsuleVisible: true, failures: 0 }),
    15000,
  );
});

test('computeInterval：主窗隐藏但胶囊可见 ×2', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, inWindow: true, mainVisible: false, capsuleVisible: true, failures: 0 }),
    30000,
  );
});

test('computeInterval：非刷新时段完全停发', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, inWindow: false, mainVisible: true, capsuleVisible: true, failures: 0 }),
    null,
  );
  assert.equal(
    computeInterval({ pollMs: 15000, inWindow: false, mainVisible: false, capsuleVisible: true, failures: 0 }),
    null,
    '非刷新时段即使胶囊可见也不发请求',
  );
});

test('computeInterval：两个窗口都隐藏则暂停', () => {
  assert.equal(
    computeInterval({ pollMs: 15000, inWindow: true, mainVisible: false, capsuleVisible: false, failures: 0 }),
    null,
  );
});

test('computeInterval：隐藏 + 失败退避相乘', () => {
  // 隐藏(×2) × 失败 3 次(×4) = ×8 → 120000，钳到 60000
  assert.equal(
    computeInterval({ pollMs: 15000, inWindow: true, mainVisible: false, capsuleVisible: true, failures: 3 }),
    60000,
  );
});

test('computeInterval：失败退避 ×2 / ×4，上限 60 秒', () => {
  const base = { pollMs: 15000, inWindow: true, mainVisible: true, capsuleVisible: true };
  assert.equal(computeInterval({ ...base, failures: 1 }), 15000, '失败 1 次不放大');
  assert.equal(computeInterval({ ...base, failures: 2 }), 30000);
  assert.equal(computeInterval({ ...base, failures: 3 }), 60000);
  assert.equal(
    computeInterval({ pollMs: 60000, inWindow: true, mainVisible: true, capsuleVisible: true, failures: 5 }),
    60000,
    '不应超过 60 秒上限',
  );
});

/* ------------------------------------------------------------ 刷新时段判定 */

const at = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi, 0, 0);

test('isPollingWindow：9:15–11:30 与 13:00–15:30 为真', () => {
  const day = [2026, 12, 14]; // 周一
  const truthy = [[9, 15], [9, 20], [9, 25], [9, 26], [9, 30], [10, 0], [11, 30], [13, 0], [14, 0], [15, 0], [15, 30]];
  for (const [h, mi] of truthy) {
    assert.equal(isPollingWindow(at(...day, h, mi)), true, `${h}:${mi} 应刷新`);
  }
  const falsy = [[9, 14], [11, 31], [12, 0], [12, 59], [15, 31], [16, 0], [20, 0], [0, 0]];
  for (const [h, mi] of falsy) {
    assert.equal(isPollingWindow(at(...day, h, mi)), false, `${h}:${mi} 不应刷新`);
  }
});

test('isPollingWindow：周末不刷新', () => {
  assert.equal(isPollingWindow(at(2026, 12, 19, 10, 0)), false, '周六');
  assert.equal(isPollingWindow(at(2026, 12, 20, 14, 0)), false, '周日');
});

test('msUntilPollingWindow：时段内为 0，盘前/午休/收盘后指向下一个起点', () => {
  assert.equal(msUntilPollingWindow(at(2026, 12, 14, 10, 0)), 0, '时段内');

  // 周一 08:00 → 09:15，75 分钟
  assert.equal(msUntilPollingWindow(at(2026, 12, 14, 8, 0)), 75 * 60 * 1000);
  // 周一 12:00 → 13:00，60 分钟
  assert.equal(msUntilPollingWindow(at(2026, 12, 14, 12, 0)), 60 * 60 * 1000);
  // 周一 16:00 → 次日 09:15，17 小时 15 分
  assert.equal(msUntilPollingWindow(at(2026, 12, 14, 16, 0)), (17 * 60 + 15) * 60 * 1000);
  // 周五 16:00 → 下周一 09:15，65 小时 15 分
  assert.equal(msUntilPollingWindow(at(2026, 12, 18, 16, 0)), (65 * 60 + 15) * 60 * 1000);
  // 周六 10:00 → 下周一 09:15，47 小时 15 分
  assert.equal(msUntilPollingWindow(at(2026, 12, 19, 10, 0)), (47 * 60 + 15) * 60 * 1000);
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

test('定时轮询：刷新时段内按 pollMs 持续拉取', async () => {
  let calls = 0;
  const frozen = at(2026, 12, 14, 10, 0); // 周一 10:00，时段内
  const p = createPoller({
    fetchQuotes: async (ids) => {
      calls++;
      return new Map(ids.map((id) => [id, { id, price: 10 }]));
    },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => frozen,
    nowMs: () => frozen.getTime(),
  });
  p.setPollMs(20);
  p.setVisible(true, true);
  p.start();
  await new Promise((r) => setTimeout(r, 300));
  p.stop();
  assert.ok(calls >= 4, `时段内应持续轮询，实际 ${calls} 次`);
});

test('定时轮询：非刷新时段只首取一次，之后彻底停发', async () => {
  let calls = 0;
  const frozen = at(2026, 12, 14, 22, 0); // 周一 22:00，收盘后
  const p = createPoller({
    fetchQuotes: async (ids) => {
      calls++;
      return new Map(ids.map((id) => [id, { id, price: 10 }]));
    },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => frozen,
    nowMs: () => frozen.getTime(),
  });
  p.setPollMs(20);
  p.setVisible(true, true);
  p.start();
  await new Promise((r) => setTimeout(r, 300));
  p.stop();
  assert.equal(calls, 1, `只有启动首取那一次，实际 ${calls} 次`);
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

/* ------------------------------------------------------- 可配置时段（设置页） */

test('normalizePollWindow：非法字段逐项回落默认，倒置整段回落', () => {
  const d = normalizePollWindow(undefined);
  assert.deepEqual(d, {
    enabled: true,
    morningStart: '09:15',
    morningEnd: '11:30',
    afternoonStart: '13:00',
    afternoonEnd: '15:30',
  });

  assert.equal(normalizePollWindow({ morningStart: 'abc' }).morningStart, '09:15', '非法时间回落');
  assert.equal(normalizePollWindow({ morningStart: '25:00' }).morningStart, '09:15', '越界回落');

  const inverted = normalizePollWindow({ morningStart: '11:30', morningEnd: '09:15' });
  assert.equal(inverted.morningStart, '09:15', '倒置整段回落');
  assert.equal(inverted.morningEnd, '11:30');

  const equal = normalizePollWindow({ afternoonStart: '13:00', afternoonEnd: '13:00' });
  assert.equal(equal.afternoonEnd, '15:30', '相等也算非法');

  assert.equal(normalizePollWindow({ enabled: false }).enabled, false, '仅显式 false 关闭');
  assert.equal(normalizePollWindow({ enabled: 'no' }).enabled, true, '非 false 一律视为开启');
});

test('isPollingWindow：自定义时段生效', () => {
  const win = { enabled: true, morningStart: '10:00', morningEnd: '10:30', afternoonStart: '14:00', afternoonEnd: '14:10' };
  assert.equal(isPollingWindow(at(2026, 12, 14, 10, 0), win), true);
  assert.equal(isPollingWindow(at(2026, 12, 14, 10, 30), win), true);
  assert.equal(isPollingWindow(at(2026, 12, 14, 10, 31), win), false);
  assert.equal(isPollingWindow(at(2026, 12, 14, 9, 30), win), false, '默认的 9:30 已被配置排除');
  assert.equal(isPollingWindow(at(2026, 12, 14, 14, 10), win), true);
  assert.equal(isPollingWindow(at(2026, 12, 14, 15, 0), win), false);
});

test('isPollingWindow：关闭限流后全天刷新（含夜间与周末）', () => {
  const off = { enabled: false };
  assert.equal(isPollingWindow(at(2026, 12, 14, 23, 0), off), true);
  assert.equal(isPollingWindow(at(2026, 12, 19, 3, 0), off), true, '周六也刷');
  // 但默认配置下仍然不刷
  assert.equal(isPollingWindow(at(2026, 12, 14, 23, 0)), false);
});

test('msUntilPollingWindow：跟随自定义时段起点', () => {
  const win = { enabled: true, morningStart: '10:00', morningEnd: '11:00', afternoonStart: '14:00', afternoonEnd: '15:00' };
  // 08:00 → 10:00 = 120 分钟
  assert.equal(msUntilPollingWindow(at(2026, 12, 14, 8, 0), win), 120 * 60 * 1000);
  // 12:00 → 14:00 = 120 分钟
  assert.equal(msUntilPollingWindow(at(2026, 12, 14, 12, 0), win), 120 * 60 * 1000);
});

test('setWindow：关闭限流后立即恢复轮询', async () => {
  let calls = 0;
  const frozen = at(2026, 12, 14, 22, 0); // 收盘后
  const p = createPoller({
    fetchQuotes: async (ids) => {
      calls++;
      return new Map(ids.map((id) => [id, { id, price: 10 }]));
    },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => frozen,
    nowMs: () => frozen.getTime(),
  });
  p.setPollMs(20);
  p.setVisible(true, true);
  p.setWindow({ enabled: false });
  p.start();
  await new Promise((r) => setTimeout(r, 300));
  p.stop();
  assert.ok(calls >= 4, `关闭限流后应持续轮询，实际 ${calls} 次`);
});

test('setWindow：切回限流时段后立刻停下', async () => {
  let calls = 0;
  const frozen = at(2026, 12, 14, 22, 0);
  const p = createPoller({
    fetchQuotes: async (ids) => {
      calls++;
      return new Map(ids.map((id) => [id, { id, price: 10 }]));
    },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => frozen,
    nowMs: () => frozen.getTime(),
  });
  p.setPollMs(20);
  p.setVisible(true, true);
  p.setWindow({ enabled: false });
  p.start();
  await new Promise((r) => setTimeout(r, 150));
  const before = calls;
  p.setWindow({ enabled: true });
  await new Promise((r) => setTimeout(r, 300));
  p.stop();
  assert.ok(before > 0, '前段应在轮询');
  assert.equal(calls, before, `切回限流后不再新增，实际多了 ${calls - before} 次`);
});
