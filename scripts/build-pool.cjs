'use strict';

/**
 * 生成标的池 assets/a-stocks.json。
 *
 * 内容 = 现有 A 股池（若存在则沿用其名称）+ 新浪 ETF/LOF 列表
 *       + 每个名称的拼音首字母（py）与全拼（pyf），供搜索用。
 *
 * 用法：node scripts/build-pool.cjs
 * 依赖：pinyin-pro（仅构建期使用，运行时不依赖）
 */

const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { pinyin } = require('pinyin-pro');

const ROOT = join(__dirname, '..');
const POOL_PATH = join(ROOT, 'assets', 'a-stocks.json');

const SINA_NODE = (node, page) =>
  `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${page}&num=100&sort=symbol&asc=1&node=${node}`;

const FETCH_HEADERS = { 'user-agent': 'Mozilla/5.0', referer: 'https://finance.sina.com.cn/' };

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

(async () => {
  // 1) 现有池（A 股）
  let base = [];
  try {
    const raw = JSON.parse(await readFile(POOL_PATH, 'utf8'));
    base = raw
      .filter((r) => r && typeof r.code === 'string' && /^\d{6}$/.test(r.code))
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

  // 3) 合并（按 6 位代码，A 股优先）
  const map = new Map();
  for (const r of [...funds, ...base]) {
    if (r.code && r.name) map.set(r.code, r.name);
  }

  // 4) 附拼音
  const out = [];
  for (const [code, name] of map) {
    const { py, pyf } = toPinyin(name);
    out.push({ code, name, py, pyf });
  }
  out.sort((a, b) => a.code.localeCompare(b.code));

  await writeFile(POOL_PATH, JSON.stringify(out), 'utf8');
  console.log(`写入 ${out.length} 条：A 股 ${base.length}，基金 ${funds.length}（ETF ${etfs.length} / LOF ${lofs.length}）`);
  console.log('样例:', JSON.stringify(out.find((x) => x.code === '600519')), JSON.stringify(out.find((x) => x.code === '510300')));
})().catch((e) => {
  console.error('生成失败:', e);
  process.exit(1);
});
