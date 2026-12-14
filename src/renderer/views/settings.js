/**
 * 设置页：涨跌配色、刷新间隔、胶囊开关/样式/背景、数据文件、备份导入导出、页脚。
 */

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const POLL_OPTIONS = [
  { value: 1000, label: '1 秒' },
  { value: 2000, label: '2 秒' },
  { value: 3000, label: '3 秒' },
  { value: 5000, label: '5 秒' },
  { value: 10000, label: '10 秒' },
  { value: 15000, label: '15 秒' },
  { value: 30000, label: '30 秒' },
  { value: 60000, label: '60 秒' },
];

const CAPSULE_FONT_SIZES = [10, 11, 12, 13, 14, 16];
const CAPSULE_SQUARE_SIZES = [6, 8, 10, 12, 14];

const MAX_CAPSULE_CODES = 8;

/** 'HH:MM' → 分钟数；非法返回 null */
const toMinutes = (value) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * 自动刷新时段配置：总开关 + 上午/下午两段。
 * 关掉开关 = 不限时段，全天按间隔刷新（旧行为）。
 */
function renderPollWindowRow(settings, actions) {
  const saved = settings.pollWindow ?? {};
  const cur = {
    enabled: saved.enabled !== false,
    morningStart: saved.morningStart ?? '09:15',
    morningEnd: saved.morningEnd ?? '11:30',
    afternoonStart: saved.afternoonStart ?? '13:00',
    afternoonEnd: saved.afternoonEnd ?? '15:30',
  };

  const row = el('div', 'setting-row');
  row.appendChild(el('div', 'label', '自动刷新时段'));
  const ctrl = el('div', 'control');
  const hint = el('span', 'hint');

  const inputs = [];
  const setHint = (text, isError = false) => {
    hint.textContent = text;
    hint.classList.toggle('is-error', isError);
  };

  /** 校验后提交：时段倒置或为空一律打回，不写盘，避免主进程回落成默认值让用户困惑 */
  const commit = (key, input) => {
    const next = { ...cur, [key]: input.value };
    const invalid = !input.value
      || toMinutes(next.morningStart) >= toMinutes(next.morningEnd)
      || toMinutes(next.afternoonStart) >= toMinutes(next.afternoonEnd);
    if (invalid) {
      input.value = cur[key];
      setHint('结束时间需晚于开始时间', true);
      return;
    }
    Object.assign(cur, next);
    setHint(cur.enabled ? '其余时间不请求行情，手动刷新仍可用' : '已关闭限流：全天按上面的间隔刷新');
    actions.updateSettings({ pollWindow: { ...cur } });
  };

  const toggle = el('label', 'ma-toggle');
  const cb = el('input');
  cb.type = 'checkbox';
  cb.checked = cur.enabled;
  cb.onchange = () => {
    cur.enabled = cb.checked;
    for (const input of inputs) input.disabled = !cur.enabled;
    setHint(cur.enabled ? '其余时间不请求行情，手动刷新仍可用' : '已关闭限流：全天按上面的间隔刷新');
    actions.updateSettings({ pollWindow: { ...cur } });
  };
  toggle.appendChild(cb);
  toggle.appendChild(el('span', '', '仅在设定时段内刷新'));
  ctrl.appendChild(toggle);

  const mkTime = (key, label) => {
    if (label) ctrl.appendChild(el('span', 'hint', label));
    const input = el('input');
    input.type = 'time';
    input.value = cur[key];
    input.disabled = !cur.enabled;
    input.title = 'HH:MM';
    input.onchange = () => commit(key, input);
    ctrl.appendChild(input);
    inputs.push(input);
  };

  mkTime('morningStart', '上午');
  mkTime('morningEnd', '至');
  mkTime('afternoonStart', '下午');
  mkTime('afternoonEnd', '至');

  setHint(cur.enabled ? '其余时间不请求行情，手动刷新仍可用' : '已关闭限流：全天按上面的间隔刷新');
  ctrl.appendChild(hint);

  row.appendChild(ctrl);
  return row;
}

export function renderSettings(root, state, actions) {
  root.replaceChildren();

  const wrap = el('div', 'settings');

  // 顶栏
  const top = el('div', 'topbar');
  top.appendChild(el('div', 'brand', '设置'));
  top.appendChild(el('div', 'topbar-spacer'));
  const back = el('button', 'btn', '返回看板');
  back.onclick = () => actions.setView('board');
  top.appendChild(back);
  wrap.appendChild(top);

  const body = el('div');
  body.style.padding = '0';

  const settings = state.data.settings;

  /* 涨跌配色 */
  const colorRow = el('div', 'setting-row');
  colorRow.appendChild(el('div', 'label', '涨跌配色'));
  const colorCtrl = el('div', 'control');

  const colorSelect = el('select');
  for (const [value, label] of [['red-up', '红涨绿跌'], ['green-up', '绿涨红跌']]) {
    const opt = el('option', '', label);
    opt.value = value;
    if (settings.colorMode === value) opt.selected = true;
    colorSelect.appendChild(opt);
  }
  colorSelect.onchange = () => actions.updateSettings({ colorMode: colorSelect.value });
  colorCtrl.appendChild(colorSelect);
  colorRow.appendChild(colorCtrl);
  body.appendChild(colorRow);

  /* 刷新间隔 */
  const pollRow = el('div', 'setting-row');
  pollRow.appendChild(el('div', 'label', '刷新间隔'));
  const pollCtrl = el('div', 'control');

  const pollSelect = el('select');
  for (const o of POLL_OPTIONS) {
    const opt = el('option', '', o.label);
    opt.value = String(o.value);
    if (settings.pollMs === o.value) opt.selected = true;
    pollSelect.appendChild(opt);
  }
  pollSelect.onchange = () => actions.updateSettings({ pollMs: Number(pollSelect.value) });
  pollCtrl.appendChild(pollSelect);
  pollCtrl.appendChild(el('span', 'hint', '仅在下面配置的时段内生效'));
  pollRow.appendChild(pollCtrl);
  body.appendChild(pollRow);

  /* 自动刷新时段 */
  body.appendChild(renderPollWindowRow(settings, actions));

  /* 胶囊开关 */
  const capRow = el('div', 'setting-row');
  capRow.appendChild(el('div', 'label', '悬浮胶囊'));
  const capCtrl = el('div', 'control');

  const capToggle = el('label', 'ma-toggle');
  const capCb = el('input');
  capCb.type = 'checkbox';
  capCb.checked = Boolean(settings.capsule.enabled);
  capCb.onchange = () => actions.updateSettings({ capsule: { enabled: capCb.checked } });
  capToggle.appendChild(capCb);
  capToggle.appendChild(el('span', '', '在桌面角落常驻显示'));
  capCtrl.appendChild(capToggle);
  capRow.appendChild(capCtrl);
  body.appendChild(capRow);

  /* 胶囊显示样式 */
  const modeRow = el('div', 'setting-row');
  modeRow.appendChild(el('div', 'label', '胶囊样式'));
  const modeCtrl = el('div', 'control');

  const modeSelect = el('select');
  for (const [value, label] of [['detail', '明细：名称 + 现价 + 涨跌幅'], ['blocks', '方块：涨跌幅方块，不显示名称']]) {
    const opt = el('option', '', label);
    opt.value = value;
    if ((settings.capsule.mode ?? 'detail') === value) opt.selected = true;
    modeSelect.appendChild(opt);
  }
  modeSelect.onchange = () => actions.updateSettings({ capsule: { mode: modeSelect.value } });
  modeCtrl.appendChild(modeSelect);
  modeCtrl.appendChild(el('span', 'hint', '方块模式：1% 一格，右键胶囊可快速切换'));
  modeRow.appendChild(modeCtrl);
  body.appendChild(modeRow);

  /* 胶囊背景：默认透明，可指定底色 */
  const bgRow = el('div', 'setting-row');
  bgRow.appendChild(el('div', 'label', '胶囊背景'));
  const bgCtrl = el('div', 'control');

  const bg = settings.capsule.bg ?? 'transparent';
  const bgInput = el('input');
  bgInput.type = 'color';
  bgInput.value = /^#[0-9a-f]{6}$/i.test(bg) ? bg : '#161c24';
  bgInput.disabled = bg === 'transparent';
  bgInput.onchange = () => actions.updateSettings({ capsule: { bg: bgInput.value } });

  const clearLabel = el('label', 'ma-toggle');
  const clearCb = el('input');
  clearCb.type = 'checkbox';
  clearCb.checked = bg === 'transparent';
  clearCb.onchange = () => {
    bgInput.disabled = clearCb.checked;
    actions.updateSettings({ capsule: { bg: clearCb.checked ? 'transparent' : bgInput.value } });
  };
  clearLabel.appendChild(clearCb);
  clearLabel.appendChild(el('span', '', '透明（默认）'));

  bgCtrl.appendChild(bgInput);
  bgCtrl.appendChild(clearLabel);
  bgCtrl.appendChild(el('span', 'hint', `显示哪些股票：在自选列表里右键设置，最多 ${MAX_CAPSULE_CODES} 只`));
  bgRow.appendChild(bgCtrl);
  body.appendChild(bgRow);

  /* 胶囊字号 / 方格大小 */
  const sizeRow = el('div', 'setting-row');
  sizeRow.appendChild(el('div', 'label', '胶囊大小'));
  const sizeCtrl = el('div', 'control');

  const fontSelect = el('select');
  for (const size of CAPSULE_FONT_SIZES) {
    const opt = el('option', '', `${size}px`);
    opt.value = String(size);
    if ((settings.capsule.fontSize ?? 11) === size) opt.selected = true;
    fontSelect.appendChild(opt);
  }
  fontSelect.onchange = () => actions.updateSettings({ capsule: { fontSize: Number(fontSelect.value) } });

  const squareSelect = el('select');
  for (const size of CAPSULE_SQUARE_SIZES) {
    const opt = el('option', '', `${size}px`);
    opt.value = String(size);
    if ((settings.capsule.squareSize ?? 8) === size) opt.selected = true;
    squareSelect.appendChild(opt);
  }
  squareSelect.onchange = () => actions.updateSettings({ capsule: { squareSize: Number(squareSelect.value) } });

  sizeCtrl.appendChild(el('span', 'hint', '字号'));
  sizeCtrl.appendChild(fontSelect);
  sizeCtrl.appendChild(el('span', 'hint', '方格'));
  sizeCtrl.appendChild(squareSelect);
  sizeRow.appendChild(sizeCtrl);
  body.appendChild(sizeRow);

  /* 数据文件 */
  const dataRow = el('div', 'setting-row');
  dataRow.appendChild(el('div', 'label', '数据文件'));
  const dataCtrl = el('div', 'control');

  const openBtn = el('button', 'btn', '打开所在文件夹');
  openBtn.onclick = () => actions.openDataFolder();
  dataCtrl.appendChild(openBtn);

  const pathText = el('div', 'path-text', state.dataPath || '（未知路径）');
  dataCtrl.appendChild(pathText);
  dataRow.appendChild(dataCtrl);
  body.appendChild(dataRow);

  /* 备份 */
  const backupRow = el('div', 'setting-row');
  backupRow.appendChild(el('div', 'label', '备份'));
  const backupCtrl = el('div', 'control');

  const exportBtn = el('button', 'btn', '导出备份');
  exportBtn.onclick = () => actions.exportBackup();
  backupCtrl.appendChild(exportBtn);

  const importBtn = el('button', 'btn', '导入备份');
  importBtn.onclick = () => actions.importBackup();
  backupCtrl.appendChild(importBtn);

  backupCtrl.appendChild(el('span', 'hint', '导入为覆盖模式，会替换当前全部数据'));
  backupRow.appendChild(backupCtrl);
  body.appendChild(backupRow);

  wrap.appendChild(body);

  /* 页脚 */
  const footer = el('div', 'footer-note');
  footer.appendChild(el('div', '', '行情来自腾讯（前复权），仅供参考，不构成投资建议。'));
  footer.appendChild(el('div', '', '休市判定按周一至周五与常规时段，不含法定节假日。'));
  footer.appendChild(el('div', '', `版本 ${state.version || '0.1.0'}`));
  wrap.appendChild(footer);

  root.appendChild(wrap);
}
