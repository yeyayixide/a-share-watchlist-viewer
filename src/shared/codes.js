'use strict';

/**
 * A 股、场内基金（ETF/LOF）与交易所指数代码规范化与市场推导（纯函数，无 IO）。
 *
 * 号段是权威：用户写错交易所前缀时以号段为准并纠正。
 * 支持：沪深京 A 股 + 沪市基金（50/51/52/53/55/56/58）+ 深市基金（15/16）+ 指数
 *   （沪 000xxx/950xxx、深 399xxx、北 899xxx），其它一律返回 null。
 *
 * 指数与股票存在同号冲突（sh000001 上证指数 vs sz000001 平安银行）：
 * 写全交易所前缀时先判指数号段；不带前缀时 000001 仍按深市股票处理。
 */

/** 号段 → 市场。顺序无关，两字符前缀互不重叠（899 为三字符，单独先判）。 */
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
  ['39', 'sz'], // 深证系列指数（399xxx）
  ['15', 'sz'], // 深交所 ETF（159xxx）
  ['16', 'sz'], // 深交所 LOF（16xxxx）
  ['899', 'bj'], // 北证系列指数（899xxx）
  ['92', 'bj'], // 北交所
];

/** 指数号段判定：bare 6 位代码是否属于该市场的指数 */
function isIndexInMarket(bare, market) {
  if (typeof bare !== 'string') return false;
  if (market === 'sh') return /^(000|950)\d{3}$/.test(bare);
  if (market === 'sz') return /^399\d{3}$/.test(bare);
  if (market === 'bj') return /^899\d{3}$/.test(bare);
  return false;
}

/** 是否指数代码（带前缀按前缀判，裸代码只认无歧义的 399/899 号段） */
function isIndexCode(input) {
  const t = String(input ?? '').trim().toLowerCase();
  const m = /^(sh|sz|bj)(\d{6})$/.exec(t);
  if (m) return isIndexInMarket(m[2], m[1]);
  return /^(399|899)\d{3}$/.test(t.replace(/^(sh|sz|bj)/, ''));
}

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
  for (const [prefix, market] of PREFIX_TO_MARKET) {
    if (code.startsWith(prefix)) return market;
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
  const t = input.trim().toLowerCase();

  // 带全前缀且命中该市场的指数号段 → 指数（如 sh000001 上证指数，不能按 00 号段推成深市股票）
  const prefixed = /^(sh|sz|bj)(\d{6})$/.exec(t);
  if (prefixed && isIndexInMarket(prefixed[2], prefixed[1])) {
    return { id: prefixed[1] + prefixed[2], code: prefixed[2], market: prefixed[1] };
  }

  // 剥掉可选的交易所前缀；前缀内容不参与判定，号段才是权威
  const bare = t.replace(/^(sh|sz|bj)/, '');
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

module.exports = { normalizeCode, marketOf, isAShareCode, isFundCode, isIndexCode, PREFIX_TO_MARKET };
