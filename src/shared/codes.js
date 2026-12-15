'use strict';

/**
 * A 股与场内基金（ETF/LOF）代码规范化与市场推导（纯函数，无 IO）。
 *
 * 号段是权威：用户写错交易所前缀时以号段为准并纠正。
 * 支持：沪深京 A 股 + 沪市基金（50/51/52/53/55/56/58）+ 深市基金（15/16），其它一律返回 null。
 */

/** 号段 → 市场。顺序无关，两字符前缀互不重叠。 */
const PREFIX_TO_MARKET = [
  ['60', 'sh'], // 上交所主板
  ['68', 'sh'], // 科创板
  ['50', 'sh'], // 上交所 LOF / 封闭式基金
  ['51', 'sh'], // 上交所 ETF
  ['52', 'sh'], // 上交所 ETF（新号段）
  ['53', 'sh'], // 上交所 ETF
  ['55', 'sh'], // 上交所 ETF
  ['56', 'sh'], // 上交所 ETF
  ['58', 'sh'], // 上交所 ETF（含科创 50 等）
  ['00', 'sz'], // 深交所主板
  ['30', 'sz'], // 创业板
  ['15', 'sz'], // 深交所 ETF（159xxx）
  ['16', 'sz'], // 深交所 LOF（16xxxx）
  ['92', 'bj'], // 北交所
];

/** 是否场内基金（用于价格 3 位小数、成交量单位等差异处理） */
function isFundCode(code) {
  const c = String(code ?? '').replace(/^(sh|sz|bj)/i, '');
  return /^5\d{5}$/.test(c) || /^1[5-8]\d{4}$/.test(c);
}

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

module.exports = { normalizeCode, marketOf, isAShareCode, isFundCode, PREFIX_TO_MARKET };
