'use strict';

/**
 * 窗口管理：主窗口 + 悬浮胶囊窗口。
 *
 * 胶囊是无边框透明置顶小窗；位置从 capsule-state.json 读，越界时钳回工作区内。
 */

const { BrowserWindow, screen, Tray, Menu, nativeImage } = require('electron');
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { dirname } = require('node:path');

const MAIN_WIDTH = 1280;
const MAIN_HEIGHT = 800;
const CAPSULE_WIDTH = 240;
const CAPSULE_HEIGHT = 56;

const BG = '#0f1319';

/**
 * @param {{ preloadPath: string, rendererDir: string, capsuleStatePath: string, trayIconPath?: string, appIconPath?: string, logger?: object }} opts
 */
function createWindows({ preloadPath, rendererDir, capsuleStatePath, trayIconPath, appIconPath, logger }) {
  let mainWin = null;
  let capsuleWin = null;
  let tray = null;
  let dragTimer = null;
  let saveTimer = null;
  let quitting = false;
  let self = null;

  const warn = (...args) => { try { logger?.warn?.(...args); } catch { /* 静默 */ } };

  // 打包后 assets 在 app.asar 内，直接给字符串路径 Windows 上可能取不到图标，
  // 统一先转成 nativeImage（createFromPath 对 asar 有适配）
  const appIcon = (() => {
    if (!appIconPath) return null;
    const img = nativeImage.createFromPath(appIconPath);
    return img.isEmpty() ? null : img;
  })();

  function webPreferences() {
    return {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    };
  }

  function readCapsulePosition() {
    try {
      const raw = JSON.parse(readFileSync(capsuleStatePath, 'utf8'));
      if (Number.isFinite(raw?.x) && Number.isFinite(raw?.y)) return { x: raw.x, y: raw.y };
    } catch { /* 首次运行或文件损坏：用默认位置 */ }
    return null;
  }

  function saveCapsulePosition(x, y) {
    try {
      mkdirSync(dirname(capsuleStatePath), { recursive: true });
      writeFileSync(capsuleStatePath, JSON.stringify({ x, y }, null, 2), 'utf8');
    } catch (e) {
      warn(`胶囊位置保存失败: ${e?.message}`);
    }
  }

  /** 把坐标钳回主显示器工作区内 */
  function clampToWorkArea(x, y) {
    const { workArea } = screen.getPrimaryDisplay();
    const maxX = workArea.x + workArea.width - CAPSULE_WIDTH;
    const maxY = workArea.y + workArea.height - CAPSULE_HEIGHT;
    return {
      x: Math.min(Math.max(x, workArea.x), maxX),
      y: Math.min(Math.max(y, workArea.y), maxY),
    };
  }

  function defaultCapsulePosition() {
    const { workArea } = screen.getPrimaryDisplay();
    return clampToWorkArea(workArea.x + workArea.width - CAPSULE_WIDTH - 24, workArea.y + 96);
  }

  function createMain() {
    if (mainWin && !mainWin.isDestroyed()) return mainWin;

    mainWin = new BrowserWindow({
      width: MAIN_WIDTH,
      height: MAIN_HEIGHT,
      minWidth: 960,
      minHeight: 600,
      title: 'A股看板',
      backgroundColor: BG,
      show: false,
      center: true, // 居中，避免大窗口在小屏上右溢出
      autoHideMenuBar: true,
      // 任务栏 / Alt-Tab 图标：与托盘保持一致（走 nativeImage，asar 内路径也能读）
      ...(appIcon ? { icon: appIcon } : {}),
      webPreferences: webPreferences(),
    });

    mainWin.loadFile(`${rendererDir}/index.html`);
    mainWin.once('ready-to-show', () => mainWin.show());

    // 主窗口可见性变化驱动轮询节奏
    const emitVisibility = () => emit('visibility');
    mainWin.on('show', emitVisibility);
    mainWin.on('hide', emitVisibility);
    mainWin.on('minimize', emitVisibility);
    mainWin.on('restore', emitVisibility);

    // 关闭按钮改为收进右下角托盘，不退出进程（托盘菜单里才有「退出」）
    mainWin.on('close', (ev) => {
      if (quitting) return;
      ev.preventDefault();
      mainWin.hide();
      emitVisibility();
    });

    mainWin.on('closed', () => { mainWin = null; });

    return mainWin;
  }

  function createCapsule() {
    if (capsuleWin && !capsuleWin.isDestroyed()) return capsuleWin;

    const pos = readCapsulePosition() ?? defaultCapsulePosition();
    const safe = clampToWorkArea(pos.x, pos.y);

    capsuleWin = new BrowserWindow({
      width: CAPSULE_WIDTH,
      height: CAPSULE_HEIGHT,
      x: safe.x,
      y: safe.y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      show: false,
      fullscreenable: false,
      maximizable: false,
      minimizable: false,
      webPreferences: webPreferences(),
    });

    // 'screen-saver' 层级：确保胶囊始终压在主窗口之上，不被遮挡
    capsuleWin.setAlwaysOnTop(true, 'screen-saver');
    capsuleWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    capsuleWin.loadFile(`${rendererDir}/capsule/capsule.html`);

    capsuleWin.on('moved', () => {
      if (!capsuleWin || capsuleWin.isDestroyed()) return;
      const [x, y] = capsuleWin.getPosition();
      // 拖动时 moved 每秒触发几十次，节流写盘
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = null; saveCapsulePosition(x, y); }, 300);
    });

    capsuleWin.on('closed', () => { capsuleWin = null; });

    return capsuleWin;
  }

  /* ------------------------------------------------------------ 托盘 */

  /**
   * 右下角通知区图标：左键唤起主窗口，右键出「显示/隐藏悬浮窗、退出」。
   * 主窗口关闭按钮走 hide，所以没有托盘就没法再打开了。
   */
  function createTray() {
    if (tray && !tray.isDestroyed()) return tray;

    const image = trayIconPath ? nativeImage.createFromPath(trayIconPath) : nativeImage.createEmpty();
    tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
    tray.setToolTip('A股看板');

    // 固定三项，不做勾选态，省掉每次右键重建菜单
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: () => self?.showMain() },
      { label: '显示悬浮窗', click: () => self?.showCapsule() },
      { label: '隐藏悬浮窗', click: () => self?.hideCapsule() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          const { app } = require('electron');
          app.quit();
        },
      },
    ]));

    tray.on('click', () => self?.showMain());
    tray.on('double-click', () => self?.showMain());
    return tray;
  }

  /* ------------------------------------------------------------ 事件广播 */

  const listeners = new Set();

  function emit(kind, payload) {
    for (const fn of listeners) {
      try { fn(kind, payload); } catch (e) { warn(`listener 抛错: ${e?.message}`); }
    }
  }

  const api = {
    createMain,
    createCapsule,
    createTray,

    /** 让「关闭窗口」真正退出而不是收进托盘（仅退出流程使用） */
    markQuitting() { quitting = true; },

    hideMain() {
      if (mainWin && !mainWin.isDestroyed()) mainWin.hide();
      emit('visibility');
    },

    destroyTray() {
      if (tray && !tray.isDestroyed()) tray.destroy();
      tray = null;
    },

    onEvent(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    showMain() {
      const win = createMain();
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    },

    showCapsule() {
      const win = createCapsule();
      win.showInactive(); // 不抢焦点
      emit('visibility');
    },

    hideCapsule() {
      if (capsuleWin && !capsuleWin.isDestroyed()) capsuleWin.hide();
      emit('visibility');
    },

    toggleCapsule() {
      if (capsuleWin && !capsuleWin.isDestroyed() && capsuleWin.isVisible()) this.hideCapsule();
      else this.showCapsule();
    },

    isCapsuleVisible() {
      return Boolean(capsuleWin && !capsuleWin.isDestroyed() && capsuleWin.isVisible());
    },

    hasTray() {
      return Boolean(tray && !tray.isDestroyed());
    },

    /**
     * 按住任意位置拖动胶囊：记录按下时光标与窗口的偏移，
     * 之后按光标位置移动窗口。不依赖渲染层 mousemove，指针移出窗口也不丢。
     */
    startCapsuleDrag() {
      const win = capsuleWin;
      if (!win || win.isDestroyed()) return;
      const cursor = screen.getCursorScreenPoint();
      const [wx, wy] = win.getPosition();
      const dx = cursor.x - wx;
      const dy = cursor.y - wy;
      this.stopCapsuleDrag();
      dragTimer = setInterval(() => {
        if (!win || win.isDestroyed()) { this.stopCapsuleDrag(); return; }
        const p = screen.getCursorScreenPoint();
        win.setPosition(p.x - dx, p.y - dy);
      }, 16);
      if (typeof dragTimer.unref === 'function') dragTimer.unref();
    },

    stopCapsuleDrag() {
      if (dragTimer) { clearInterval(dragTimer); dragTimer = null; }
    },

    /**
     * 按渲染层上报的内容高度调整胶囊窗口（宽度固定）。
     * 高度变大导致底边越出工作区时，改为向上扩展，保证整块可见。
     */
    resizeCapsule(height) {
      if (!capsuleWin || capsuleWin.isDestroyed()) return;
      const h = Math.max(24, Math.round(Number(height) || CAPSULE_HEIGHT));
      const b = capsuleWin.getBounds();
      if (b.height === h) return;
      const { workArea } = screen.getPrimaryDisplay();
      const bottom = workArea.y + workArea.height;
      const y = b.y + h > bottom ? Math.max(workArea.y, bottom - h) : b.y;
      capsuleWin.setBounds({ x: b.x, y, width: CAPSULE_WIDTH, height: h });
    },

    isMainVisible() {
      return Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isMinimized());
    },

    getVisibility() {
      return { main: this.isMainVisible(), capsule: this.isCapsuleVisible() };
    },

    /** 向所有窗口广播（channel 由调用方决定） */
    broadcast(channel, payload) {
      for (const win of [mainWin, capsuleWin]) {
        if (!win || win.isDestroyed()) continue;
        try { win.webContents.send(channel, payload); } catch (e) { warn(`广播失败: ${e?.message}`); }
      }
    },

    getMain() { return mainWin; },
    getCapsule() { return capsuleWin; },

    destroyAll() {
      for (const win of [mainWin, capsuleWin]) {
        if (win && !win.isDestroyed()) win.destroy();
      }
      mainWin = null;
      capsuleWin = null;
    },

    saveCapsulePosition,
    clampToWorkArea,
    CAPSULE_WIDTH,
    CAPSULE_HEIGHT,
  };

  // 托盘菜单的回调要反向引用这组方法，赋值后再交给调用方
  self = api;
  return api;
}
module.exports = { createWindows, MAIN_WIDTH, MAIN_HEIGHT, CAPSULE_WIDTH, CAPSULE_HEIGHT };
