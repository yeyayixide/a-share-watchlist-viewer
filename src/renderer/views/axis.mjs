/**
 * 分时时间轴：固定 9:15 → 15:30 的整帧，盘中未走完的部分留白，不随数据条数拉伸。
 *
 * 午休 11:30–13:00 折叠掉（与国内主流分时图一致），因此 11:30 与 13:00 是同一点。
 * 单位 = 「折叠后的当日第几分钟」，全帧共 285 个单位。
 *
 * 独立成 .mjs 是为了 node:test 能直接 import（package.json 是 commonjs）。
 */

export const SESSION_OPEN = 9 * 60 + 15;    // 9:15 集合竞价开始
export const SESSION_CLOSE = 15 * 60 + 30;  // 15:30 盘后固定价格交易结束
export const LUNCH_OPEN = 11 * 60 + 30;
export const LUNCH_CLOSE = 13 * 60;
export const LUNCH_MIN = LUNCH_CLOSE - LUNCH_OPEN;              // 90
export const AXIS_UNITS = SESSION_CLOSE - SESSION_OPEN - LUNCH_MIN; // 285
export const LUNCH_UNIT = LUNCH_OPEN - SESSION_OPEN;            // 135

/** "HH:MM" → 折叠后的时间轴单位；非法返回 null，越界钳到两端 */
export function hhmmToUnits(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim());
  if (!m) return null;
  const min = Number(m[1]) * 60 + Number(m[2]);
  let u;
  if (min <= LUNCH_OPEN) u = min - SESSION_OPEN;
  else if (min < LUNCH_CLOSE) u = LUNCH_UNIT;      // 午休夹缝归到 11:30
  else u = min - SESSION_OPEN - LUNCH_MIN;
  return Math.min(AXIS_UNITS, Math.max(0, u));
}

/** 固定刻度：开盘前、整点、午休分界、尾盘与盘后 */
export const AXIS_LABELS = [
  ['9:15', 0],
  ['10:15', 60],
  ['11:30 / 13:00', LUNCH_UNIT],
  ['14:00', 195],
  ['15:00', 255],
  ['15:30', AXIS_UNITS],
];
