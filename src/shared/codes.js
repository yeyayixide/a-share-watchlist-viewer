'use strict';

/**
 * A 股代码规范化与市场推导（纯函数，无 IO）。
 *
 * 号段是权威：用户写错交易所前缀时以号段为准并纠正。
 * 只接受沪深京三市的 A 股号段，其它一律返回 null。
 */

/** 号段 → 市场。顺序无关，两字符前缀互不重叠。 */
const PREFIX_TO_MARKET = [
  ['60', 'sh'], // 上交所主板
  ['68', 'sh'], // 科创板
  ['00', 'sz'], // 深交所主板
  ['30', 'sz'], // 创业板
  ['92', 'bj'], // 北交所
];

const CODE_RE = /^\d{6}$/;

/**
 * 从 6 位纯数字代码推导市场。
 * @param {string} code
 * @returns {'sh'|'sz'|'bj'|null}
 */
function marketOf(code) {
  if (typeof code !== 'string' || !CODE_RE.test(code)) return null;
  const two = code.slice(0, 2);
  for (const [prefix, market] of PREFIX_TO_MARKET) {
    if (two === prefix) return market;
  }
  return null;
}

/**
 * 规范化用户输入。接受 `600519` / `sh600519` / `SH600519` / 含空白。
 * @param {unknown} input
 * @returns {{ id: string, code: string, market: 'sh'|'sz'|'bj' } | null}
 */
function normalizeCode(input) {
  if (typeof input !== 'string') return null;

  // 剥掉可选的交易所前缀；前缀内容不参与判定，号段才是权威
  const bare = input.trim().toLowerCase().replace(/^(sh|sz|bj)/, '');
  if (!CODE_RE.test(bare)) return null;

  const market = marketOf(bare);
  if (!market) return null;

  return { id: market + bare, code: bare, market };
}

/**
 * @param {unknown} input
 * @returns {boolean}
 */
function isAShareCode(input) {
  return normalizeCode(input) !== null;
}

module.exports = { normalizeCode, marketOf, isAShareCode, PREFIX_TO_MARKET };
