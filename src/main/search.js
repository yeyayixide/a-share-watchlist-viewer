'use strict';

/**
 * 标的搜索：本地 A 股标的池（约 5581 条）加代码直构候选。
 *
 * 排序：代码完全相等 > 代码前缀 > 名称包含 > 名称首字。
 * 池文件读不到时降级为「仅按代码构造候选」，不崩溃。
 */

const { readFile } = require('node:fs/promises');
const { normalizeCode } = require('../shared/codes.js');

const DEFAULT_LIMIT = 12;

/** 名称里的空格在池里存在（如「万 科A」），比较时两侧都剥掉 */
const stripSpaces = (s) => s.replace(/\s+/g, '');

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
            const n = normalizeCode(typeof r?.code === 'string' ? r.code : '');
            if (!n) return null; // 非 A 股（ETF、B 股等）不进池
            return {
              id: n.id,
              code: n.code,
              market: n.market,
              name: typeof r.name === 'string' ? r.name.trim() : n.code,
              key: stripSpaces(typeof r.name === 'string' ? r.name : ''),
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
    const qName = stripSpaces(q);

    const list = await loadPool();

    // 代码直构候选：6 位纯数字但池中未命中时也能给出（能否加入由行情校验决定）
    const direct = normalizeCode(q);

    const scored = [];
    for (const item of list) {
      let score = 0;
      if (item.code === qBare) score = 100;
      else if (item.code.startsWith(qBare)) score = 80;
      else if (item.key.includes(qName)) score = 60;
      else if (item.key.startsWith(qName)) score = 70;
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
      inPool: true,
    }));

    // 池中没有精确命中，但输入本身是合法 A 股代码 → 补一条待校验候选
    if (direct && !out.some((c) => c.id === direct.id)) {
      out.unshift({ id: direct.id, code: direct.code, name: direct.code, market: direct.market, inPool: false });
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
