const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 分时时间轴：固定 9:15 → 15:30，午休 11:30–13:00 折叠。
 * chart.js 是 ESM，用动态 import 在 CJS 测试里加载。
 */
test('分时时间轴 9:15–15:30（午休折叠）', async (t) => {
  const { hhmmToUnits, AXIS_UNITS } = await import('../src/renderer/views/axis.mjs');

  await t.test('全帧跨度 285 个单位', () => {
    assert.equal(AXIS_UNITS, 285);
  });

  await t.test('关键刻度落在固定位置', () => {
    assert.equal(hhmmToUnits('9:15'), 0);
    assert.equal(hhmmToUnits('9:30'), 15);
    assert.equal(hhmmToUnits('10:15'), 60);
    assert.equal(hhmmToUnits('11:30'), 135);
    assert.equal(hhmmToUnits('14:00'), 195);
    assert.equal(hhmmToUnits('15:00'), 255);
    assert.equal(hhmmToUnits('15:30'), 285);
  });

  await t.test('午休两侧同一点，夹缝归到 11:30', () => {
    assert.equal(hhmmToUnits('11:30'), hhmmToUnits('13:00'));
    assert.equal(hhmmToUnits('12:00'), 135);
  });

  await t.test('越界钳到两端，非法返回 null', () => {
    assert.equal(hhmmToUnits('9:00'), 0);
    assert.equal(hhmmToUnits('16:00'), 285);
    assert.equal(hhmmToUnits('--'), null);
    assert.equal(hhmmToUnits(''), null);
    assert.equal(hhmmToUnits(undefined), null);
  });
});
