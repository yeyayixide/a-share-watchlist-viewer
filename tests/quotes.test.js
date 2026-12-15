'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const {
  parseTencentSnapshot,
  parseEastmoneyStock,
  fetchSnapshots,
  decodeGbk,
  toNum,
} = require('../src/main/quotes.js');
const { parseMinute, parseKline } = require('../src/main/kline.js');

const fixture = (name) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

test('解析腾讯快照基本字段', () => {
  const m = parseTencentSnapshot(fixture('tencent-snapshot.txt'));
  const q = m.get('sh600519');
  assert.equal(q.id, 'sh600519');
  assert.equal(q.code, '600519');
  assert.equal(q.name, '贵州茅台', 'GBK 必须正确解码');
  assert.equal(q.price, 1547.13);
  assert.equal(q.prevClose, 1542.00);
  assert.equal(q.change, 5.13);
  assert.equal(q.changePct, 0.33);
  assert.equal(q.quoteTime, '2026-12-14T11:17:18+08:00');
  assert.equal(q.source, 'tencent');
});

test('科创板成交量单位是股，其他板块是手', () => {
  const m = parseTencentSnapshot(fixture('tencent-snapshot.txt'));
  assert.equal(m.get('sh600519').volume, 16463 * 100, '沪主板按手 ×100');
  assert.equal(m.get('sz000001').volume, 1253019 * 100, '深主板按手 ×100');
  assert.equal(m.get('bj920000').volume, 7084 * 100, '北交所按手 ×100');
  assert.equal(m.get('sh688981').volume, 19696432, '科创板已是股，不再 ×100');
});

test('成交额统一为元', () => {
  const m = parseTencentSnapshot(fixture('tencent-snapshot.txt'));
  assert.equal(m.get('sh600519').amount, 254116 * 10000, '[37] 单位万元');
});

test('北交所字段少一位仍能解析', () => {
  const m = parseTencentSnapshot(fixture('tencent-snapshot.txt'));
  const q = m.get('bj920000');
  assert.equal(q.name, '安徽凤凰');
  assert.equal(q.price, 9.86);
  assert.equal(q.changePct, 3.46);
});

test('停牌空字段解析为 null 而非 0', () => {
  const fields = new Array(40).fill('');
  fields[1] = '贵州茅台';
  fields[2] = '600519';
  fields[4] = '1542.00';
  const q = parseTencentSnapshot(`v_sh600519="${fields.join('~')}";`).get('sh600519');
  assert.equal(q.price, null);
  assert.equal(q.changePct, null);
  assert.notEqual(q.price, 0);
  assert.equal(q.prevClose, 1542.00, '非空字段仍应正常解析');
});

test('整行非法时该股不出现在结果中', () => {
  // 有效行必须是真实形态（88 字段），空响应体才是"非法行"
  const fields = new Array(88).fill('');
  fields[1] = '贵州茅台';
  fields[2] = '600519';
  fields[3] = '1546.91';
  fields[4] = '1542.00';
  fields[30] = '20261214111718';
  const m = parseTencentSnapshot(`v_sh600519="${fields.join('~')}";v_sz000001="";`);
  assert.equal(m.has('sz000001'), false, '空响应体不应出现');
  assert.equal(m.has('sh600519'), true, '有效行应出现');
});

test('字段数明显不足的残缺行被丢弃', () => {
  const m = parseTencentSnapshot('v_sh600519="1~贵州茅台~600519";');
  assert.equal(m.has('sh600519'), false);
});

test('非法号段（B 股等）被忽略，场内 ETF 正常解析', () => {
  assert.equal(parseTencentSnapshot('v_sh900901="1~云赛B股~900901~1.0~1.0~1.0";').has('sh900901'), false);

  const fields = new Array(88).fill('');
  fields[1] = '沪深300ETF华泰柏瑞';
  fields[2] = '510300';
  fields[3] = '4.056';
  fields[4] = '4.070';
  fields[6] = '1381537';
  fields[30] = '20261215095932';
  fields[31] = '-0.014';
  fields[32] = '-0.34';
  fields[33] = '4.062';
  fields[34] = '4.048';
  fields[37] = '56052';
  const q = parseTencentSnapshot(`v_sh510300="${fields.join('~')}";`).get('sh510300');
  assert.ok(q, 'ETF 应被解析');
  assert.equal(q.name, '沪深300ETF华泰柏瑞');
  assert.equal(q.price, 4.056, '基金三位小数不截断');
  assert.equal(q.changePct, -0.34);
  assert.equal(q.volume, 1381537 * 100, '基金成交量按手 ×100');
  assert.equal(q.amount, 56052 * 10000);
});

test('指数快照可解析，且与同号股票互不混淆', () => {
  const idx = new Array(88).fill('');
  idx[1] = '上证指数';
  idx[2] = '000001';
  idx[3] = '3624.52';
  idx[4] = '3632.59';
  idx[5] = '3615.52';
  idx[6] = '189699383';
  idx[30] = '20261215101521';
  idx[31] = '-8.07';
  idx[32] = '-0.22';
  idx[33] = '3629.14';
  idx[34] = '3615.52';
  idx[37] = '25141735';
  const stock = new Array(88).fill('');
  stock[1] = '平安银行';
  stock[2] = '000001';
  stock[3] = '11.50';
  stock[4] = '11.40';
  stock[6] = '1000';
  stock[30] = '20261215101521';

  const m = parseTencentSnapshot(`v_sh000001="${idx.join('~')}";v_sz000001="${stock.join('~')}";`);
  const q = m.get('sh000001');
  assert.ok(q, '上证指数应被解析');
  assert.equal(q.id, 'sh000001');
  assert.equal(q.name, '上证指数');
  assert.equal(q.price, 3624.52);
  assert.equal(q.prevClose, 3632.59);
  assert.equal(q.change, -8.07);
  assert.equal(q.changePct, -0.22);
  assert.equal(q.high, 3629.14);
  assert.equal(q.low, 3615.52);
  assert.equal(q.amount, 25141735 * 10000);
  assert.equal(m.get('sz000001').name, '平安银行', '同号股票不受影响');
});

test('指数分钟序列（09:30 起）与无前复权 K 线可解析', () => {
  const minuteJson = {
    data: {
      sh000001: {
        data: { date: '20261215', data: ['0930 3615.52 4007114 4847902399.20', '0931 3617.00 4100000 4900000000.00'] },
        qt: { sh000001: ['1', '上证指数', '000001', '3615.52', '3632.59'] },
      },
    },
  };
  const m = parseMinute(minuteJson, 'sh000001');
  assert.equal(m.date, '2026-12-15');
  assert.equal(m.prevClose, 3632.59);
  assert.equal(m.points[0].t, '09:30');
  assert.equal(m.points[0].price, 3615.52);
  assert.equal(m.points[1].volume, 4100000 - 4007114);

  const klineJson = {
    data: {
      sh000001: {
        day: [
          ['2026-12-08', '3600.10', '3639.59', '3644.41', '3583.17', '463646977.000'],
          ['2026-12-09', '3639.59', '3624.52', '3640.00', '3610.00', '450000000.000'],
        ],
      },
    },
  };
  const k = parseKline(klineJson, 'sh000001', 'day');
  assert.equal(k.adjusted, false, '指数无前复权数据，如实标注不复权');
  assert.equal(k.bars.length, 2);
  assert.equal(k.bars[0].close, 3639.59);
  assert.equal(k.bars[1].date, '2026-12-09');
});

test('空/垃圾输入返回空 Map 而不抛错', () => {
  for (const bad of ['', '   ', 'garbage', null, undefined]) {
    const m = parseTencentSnapshot(bad);
    assert.equal(m.size, 0, `输入 ${JSON.stringify(bad)} 应得空 Map`);
  }
});

test('东财单只备源解析（价格按 f59 小数位还原）', () => {
  const q = parseEastmoneyStock(JSON.parse(fixture('eastmoney-stock.json')), 'sh600519');
  assert.equal(q.name, '贵州茅台');
  assert.equal(q.price, 1548.00, 'f43=154800 / 10^f59(2)');
  assert.equal(q.prevClose, 1542.00);
  assert.equal(q.open, 1535.00);
  assert.equal(q.high, 1549.89);
  assert.equal(q.low, 1533.01);
  assert.equal(q.change, 6.00);
  assert.equal(q.changePct, 0.39);
  assert.equal(q.source, 'eastmoney');
});

test('东财停牌 - 缺失字段为 null', () => {
  const q = parseEastmoneyStock({ data: { f57: '600519', f58: '贵州茅台', f59: 2, f43: '-' } }, 'sh600519');
  assert.equal(q.price, null);
});

test('toNum：空串与非法值返回 null，绝不回落 0', () => {
  assert.equal(toNum(''), null);
  assert.equal(toNum('  '), null);
  assert.equal(toNum(null), null);
  assert.equal(toNum(undefined), null);
  assert.equal(toNum('abc'), null);
  assert.equal(toNum('-'), null);
  assert.equal(toNum('0'), 0, '真实的 0 应保留为 0');
  assert.equal(toNum('1.5'), 1.5);
});

test('decodeGbk 能解出中文', () => {
  // "贵州茅台" 的 GBK 字节
  const bytes = Buffer.from([0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8]);
  assert.equal(decodeGbk(bytes), '贵州茅台');
});

test('主源失败时切东财单只备源', async () => {
  const calls = [];
  const deps = {
    fetchBuf: async (url) => {
      calls.push(url);
      if (url.includes('qt.gtimg.cn')) throw new Error('tencent down');
      return Buffer.from(fixture('eastmoney-stock.json'), 'utf8');
    },
  };
  const m = await fetchSnapshots(['sh600519'], deps);
  assert.ok(calls.some((u) => u.includes('push2.eastmoney.com')));
  assert.equal(m.get('sh600519').source, 'eastmoney');
  assert.equal(m.get('sh600519').price, 1548.00);
});

test('主源成功时不请求备源', async () => {
  const calls = [];
  const deps = {
    fetchBuf: async (url) => {
      calls.push(url);
      return Buffer.from(fixture('tencent-snapshot.txt'), 'utf8');
    },
  };
  await fetchSnapshots(['sh600519', 'sz000001'], deps);
  assert.equal(calls.filter((u) => u.includes('eastmoney')).length, 0);
  assert.equal(calls.filter((u) => u.includes('qt.gtimg.cn')).length, 1);
});

test('超过 60 只按批请求主源', async () => {
  const calls = [];
  const ids = Array.from({ length: 125 }, (_, i) => `sh6005${String(i).padStart(2, '0')}`);
  const deps = {
    fetchBuf: async (url) => { calls.push(url); return Buffer.from('', 'utf8'); },
  };
  await fetchSnapshots(ids, deps);
  const tencentCalls = calls.filter((u) => u.includes('qt.gtimg.cn'));
  assert.equal(tencentCalls.length, 3, '125 只应分成 ceil(125/60)=3 批');
  // 每批 URL 中的代码数不超过 60
  for (const u of tencentCalls) {
    const codes = u.split('q=')[1].split(',');
    assert.ok(codes.length <= 60, `单批 ${codes.length} 只超过上限`);
  }
});

test('空列表不发请求', async () => {
  const calls = [];
  await fetchSnapshots([], { fetchBuf: async (u) => { calls.push(u); return Buffer.alloc(0); } });
  assert.equal(calls.length, 0);
});
