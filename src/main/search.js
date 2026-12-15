'use strict';

/**
 * 标的搜索：本地标的池（A 股 + 场内 ETF/LOF，约 7600 条）加代码直构候选。
 *
 * 排序：代码完全相等 > 名称完全相等 > 代码前缀 > 名称前缀 > 首字母/全拼精确
 *       > 拼音前缀 > 名称包含 > 拼音包含。
 * 标的池由 scripts/build-pool.cjs 生成，每条带 py（首字母）与 pyf（全拼）。
 * 池文件读不到时降级为「仅按代码构造候选」，不崩溃。
 */

const { readFile } = require('node:fs/promises');
const { normalizeCode, isIndexCode } = require('../shared/codes.js');

const DEFAULT_LIMIT = 12;

/** 名称里的空格在池里存在（如「万 科A」），比较时两侧都剥掉 */
const stripSpaces = (s) => s.replace(/\s+/g, '');
/** 拼音字段统一小写、去空白 */
const normPinyin = (s) => (typeof s === 'string' ? s.toLowerCase().replace(/\s+/g, '') : '');

/**
 * @param {{ poolPath: string, logger?: object }} opts
 */
function createSearch({ poolPath, logger } = {}) {
  let pool = null; // Array<{ code, name, id, market, key }>
  let loading = null;
  let loads = 0;

  const warn = (...args) => { try { logger?.warn?.(...args); } catch { /* 静默 */ } };

  async function loadPool() {
    if (pool) return pool;
    if (loading) return loading;

    loading = (async () => {
      loads++;
      try {
        const text = await readFile(poolPath, 'utf8');
        const raw = JSON.parse(text);
        if (!Array.isArray(raw)) throw new Error('标的池不是数组');
        pool = raw
          .map((r) => {
            // 指数条目带 market（如 sh000001 上证指数，不能按 00 号段推成 sz000001）
            const market = typeof r?.market === 'string' ? r.market.trim().toLowerCase() : '';
            const rawCode = typeof r?.code === 'string' ? r.code.trim() : '';
            const n = normalizeCode(market ? market + rawCode : rawCode);
            if (!n) return null; // 非法号段（B 股、非标准代码等）不进池
            const name = typeof r.name === 'string' ? r.name.trim() : n.code;
            return {
              id: n.id,
              code: n.code,
              market: n.market,
              kind: isIndexCode(n.id) ? 'index' : 'security',
              name,
              key: stripSpaces(name).toLowerCase(),
              py: normPinyin(r.py),
              pyf: normPinyin(r.pyf),
            };
          })
          .filter(Boolean);
        return pool;
      } catch (e) {
        warn(`标的池加载失败，降级为纯代码候选: ${e?.message}`);
        pool = [];
        return pool;
      } finally {
        loading = null;
      }
    })();

    return loading;
  }

  /**
   * @param {string} query
   * @param {number} [limit]
   * @returns {Promise<Array<{ id, code, name, market, inPool }>>}
   */
  async function search(query, limit = DEFAULT_LIMIT) {
    if (typeof query !== 'string') return [];
    const q = query.trim();
    if (q === '') return [];

    const max = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
    const qLower = q.toLowerCase();
    const qBare = qLower.replace(/^(sh|sz|bj)/, '');
    const qName = stripSpaces(q).toLowerCase();
    // 仅纯数字才参与代码匹配；否则像「sh」剥离前缀后成空串会全量命中
    const qDigits = /^\d+$/.test(qBare) ? qBare : null;
    // 用户显式写了交易所前缀（如 sh000001）：同号冲突时优先匹配该市场的条目
    const qMarket = /^(sh|sz|bj)/.exec(qLower)?.[1] ?? null;
    // 仅纯字母参与拼音匹配
    const qAlpha = /^[a-z]+$/.test(qLower) ? qLower : null;
    // 字母 + 数字混输（如 hs300 / hs300etf）：前半按拼音、后半按名称里的数字字母原样匹配
    const mixed = /^([a-z]+)(\d[0-9a-z]*)$/.exec(qLower);

    const list = await loadPool();

    // 代码直构候选：6 位纯数字但池中未命中时也能给出（能否加入由行情校验决定）
    const direct = normalizeCode(q);

    const scored = [];
    for (const item of list) {
      let score = 0;
      if (qDigits) {
        if (item.code === qDigits) score = 100;
        else if (item.code.startsWith(qDigits)) score = 80;
        if (score > 0 && qMarket && item.market === qMarket) score += 5;
      }
      if (score === 0 && qName) {
        if (item.key === qName) score = 90;
        else if (item.key.startsWith(qName)) score = 70;
        else if (item.key.includes(qName)) score = 60;
      }
      if (score === 0 && qAlpha) {
        if (item.py === qAlpha) score = 76;
        else if (item.pyf === qAlpha) score = 74;
        else if (item.py.startsWith(qAlpha)) score = 68;
        else if (item.pyf.startsWith(qAlpha)) score = 64;
        else if (item.py.includes(qAlpha)) score = 50;
      }
      if (score === 0 && mixed) {
        const [, letters, rest] = mixed;
        if (item.key.includes(rest) && (item.py.startsWith(letters) || item.pyf.startsWith(letters))) score = 66;
      }
      if (score === 0) continue;
      scored.push({ item, score });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.item.code.localeCompare(b.item.code);
    });

    const out = scored.slice(0, max).map(({ item }) => ({
      id: item.id,
      code: item.code,
      name: item.name,
      market: item.market,
      kind: item.kind,
      inPool: true,
    }));

    // 池中没有精确命中，但输入本身是合法代码 → 补一条待校验候选
    if (direct && !out.some((c) => c.id === direct.id)) {
      out.unshift({ id: direct.id, code: direct.code, name: direct.code, market: direct.market, kind: isIndexCode(direct.id) ? 'index' : 'security', inPool: false });
      if (out.length > max) out.length = max;
    }

    return out;
  }

  return {
    search,
    loadCount: () => loads,
    /** 供测试与主进程预热 */
    warm: () => loadPool(),
  };
}

module.exports = { createSearch, DEFAULT_LIMIT, stripSpaces };
