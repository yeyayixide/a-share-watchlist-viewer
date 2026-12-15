'use strict';

/**
 * 生成标的池 assets/a-stocks.json。
 *
 * 内容 = 现有 A 股池（若存在则沿用其名称）
 *       + 新浪 ETF/LOF 列表
 *       + 腾讯快照枚举出的交易所指数（沪 000xxx、深 399xxx、北 899xxx）
 *       + 每个名称的拼音首字母（py）与全拼（pyf），供搜索用。
 *
 * 指数条目额外带 market 与 kind:'index'：指数与股票有同号冲突（sh000001 vs sz000001），
 * 搜索时必须靠 market 区分，不能按 6 位号段反推。
 *
 * 用法：node scripts/build-pool.cjs
 * 依赖：pinyin-pro（仅构建期使用，运行时不依赖）
 */

const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { pinyin } = require('pinyin-pro');
const { decodeGbk, defaultFetchBuf } = require('../src/main/quotes.js');

const ROOT = join(__dirname, '..');
const POOL_PATH = join(ROOT, 'assets', 'a-stocks.json');

const SINA_NODE = (node, page) =>
  `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${page}&num=100&sort=symbol&asc=1&node=${node}`;

const FETCH_HEADERS = { 'user-agent': 'Mozilla/5.0', referer: 'https://finance.sina.com.cn/' };

/** 指数枚举号段：base 为 6 位代码的前缀 */
const INDEX_RANGES = [
  ['sh000', 'sh', 1, 999],
  ['sz399', 'sz', 1, 999],
  ['bj899', 'bj', 1, 999],
];

/** 名称 → { py: 首字母, pyf: 全拼 }，只保留 a-z */
function toPinyin(name) {
  const first = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array' });
  const full = pinyin(name, { toneType: 'none', type: 'array' });
  const clean = (arr) => arr.map((s) => String(s).toLowerCase()).join('').replace(/[^a-z]/g, '');
  return { py: clean(first), pyf: clean(full) };
}

async function fetchSinaNode(node) {
  const out = [];
  for (let page = 1; page <= 40; page++) {
    const res = await fetch(SINA_NODE(node, page), { headers: FETCH_HEADERS, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`${node} 第 ${page} 页 HTTP ${res.status}`);
    let arr;
    try {
      arr = JSON.parse(await res.text());
    } catch {
      break;
    }
    if (!Array.isArray(arr) || arr.length === 0) break;
    out.push(...arr);
    if (arr.length < 100) break;
  }
  return out;
}

/**
 * 用腾讯批量快照按号段枚举指数：有返回且名称非空的代码即有效指数。
 * 名称直接取腾讯返回（与运行期行情源一致）。
 */
async function fetchIndexes(log = console.log) {
  const out = [];
  for (const [base, market, from, to] of INDEX_RANGES) {
    const codes = [];
    for (let i = from; i <= to; i++) codes.push(base + String(i).padStart(3, '0'));
    let hit = 0;
    for (let i = 0; i < codes.length; i += 60) {
      const batch = codes.slice(i, i + 60);
      let text = null;
      for (let attempt = 0; attempt < 3 && text === null; attempt++) {
        try {
          text = decodeGbk(await defaultFetchBuf(`https://qt.gtimg.cn/q=${batch.join(',')}`));
        } catch (e) {
          if (attempt === 2) log(`  指数批次失败（${base} ${i}）: ${e?.message}`);
        }
      }
      if (text === null) continue;
      const re = /v_([a-z]{2}\d{6})="([^"]*)"/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (!m[2]) continue;
        const f = m[2].split('~');
        if (f.length < 35 || !f[1] || !f[1].trim()) continue;
        out.push({ code: m[1].slice(2), market, name: f[1].trim(), kind: 'index' });
        hit++;
      }
    }
    log(`  指数 ${base}xxx：${hit} 条`);
  }
  return out;
}

(async () => {
  // 1) 现有池（A 股/基金：无 market 字段；指数条目丢弃后重建，避免重复累积）
  let base = [];
  try {
    const raw = JSON.parse(await readFile(POOL_PATH, 'utf8'));
    base = raw
      .filter((r) => r && r.kind !== 'index' && !r.market && typeof r.code === 'string' && /^\d{6}$/.test(r.code))
      .map((r) => ({ code: r.code, name: String(r.name ?? r.code).trim() }));
  } catch (e) {
    console.warn('现有池读取失败，将只生成基金部分:', e?.message);
  }

  // 2) 基金
  const etfs = await fetchSinaNode('etf_hq_fund');
  const lofs = await fetchSinaNode('lof_hq_fund');
  const funds = [...etfs, ...lofs]
    .filter((r) => r && typeof r.symbol === 'string' && /^(sh|sz)\d{6}$/.test(r.symbol))
    .map((r) => ({ code: r.symbol.slice(2), name: String(r.name ?? '').trim() }));

  // 3) 指数
  console.log('枚举交易所指数…');
  const indexes = await fetchIndexes();

  // 4) 合并（股票/基金按 6 位代码去重，A 股优先；指数按 市场+代码 独立去重）
  const map = new Map();
  for (const r of [...funds, ...base]) {
    if (r.code && r.name) map.set(r.code, r.name);
  }
  const indexMap = new Map();
  for (const r of indexes) {
    if (r.code && r.name) indexMap.set(r.market + r.code, r);
  }

  // 5) 附拼音
  const out = [];
  for (const [code, name] of map) {
    const { py, pyf } = toPinyin(name);
    out.push({ code, name, py, pyf });
  }
  for (const r of indexMap.values()) {
    const { py, pyf } = toPinyin(r.name);
    out.push({ code: r.code, name: r.name, market: r.market, kind: 'index', py, pyf });
  }
  // 同代码时股票在前、指数在后；其余按代码排序
  out.sort((a, b) => a.code.localeCompare(b.code) || Number(Boolean(a.kind === 'index')) - Number(Boolean(b.kind === 'index')));

  await writeFile(POOL_PATH, JSON.stringify(out), 'utf8');
  console.log(`写入 ${out.length} 条：A 股 ${base.length}，基金 ${funds.length}（ETF ${etfs.length} / LOF ${lofs.length}），指数 ${indexMap.size}`);
  console.log('样例:', JSON.stringify(out.find((x) => x.code === '600519')), JSON.stringify(out.find((x) => x.market === 'sh' && x.code === '000001')));
})().catch((e) => {
  console.error('生成失败:', e);
  process.exit(1);
});
