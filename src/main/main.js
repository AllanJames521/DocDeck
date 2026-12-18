'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  protocol,
  ipcMain,
  dialog,
  shell,
  nativeTheme,
  screen
} = require('electron');

const { ConfigStore } = require('./config');
const { WorkspaceManager } = require('./workspace');
const { WorkspaceWatcher } = require('./watcher');
const { buildAppMenu } = require('./menu');
const { registerIpc } = require('./ipc');
const { resolveInside, sha256 } = require('./fsutil');

const APP_SCHEME = 'app';
const APP_HOST = 'docdeck';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const PRELOAD_PATH = path.join(__dirname, '..', 'preload', 'preload.js');

const SMOKE = process.env.DOCDECK_SMOKE === '1';
const IS_DEV = process.argv.includes('--dev') || !app.isPackaged;
const PERF = process.env.DOCDECK_PERF === '1';
const PROCESS_START = Date.now();

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'none'"
].join('; ');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json'
};

// 必须在 app ready 之前注册自定义协议权限
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true
    }
  }
]);

if (SMOKE) {
  app.disableHardwareAcceleration();
  // 冒烟测试通常在无独立显卡的虚拟机上运行，强制走软件渲染并关闭 GPU 沙盒
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

// 兼容模式：部分虚拟机 / 远程桌面 / 受限会话中 Chromium 沙盒或 GPU 进程无法启动，
// 此时页面无法加载。可通过环境变量或 --no-sandbox 参数启用兼容模式（软件渲染）。
const COMPAT_MODE =
  process.env.DOCDECK_COMPAT === '1' ||
  process.env.DOCDECK_NO_SANDBOX === '1' ||
  process.env.DOCDECK_DISABLE_GPU === '1' ||
  process.argv.includes('--no-sandbox') ||
  process.argv.includes('--disable-gpu');
if (COMPAT_MODE) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

// 冒烟测试模式下若未显式指定用户数据目录，则使用隔离的临时目录，避免污染真实配置
if (SMOKE && !process.env.DOCDECK_USER_DATA) {
  try {
    app.setPath('userData', path.join(require('os').tmpdir(), `docdeck-smoke-${process.pid}`));
  } catch (e) { /* ignore */ }
}

// 允许通过环境变量覆盖用户数据目录（用于测试隔离，不影响正常使用）
if (process.env.DOCDECK_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.DOCDECK_USER_DATA));
  } catch (e) {
    console.warn('[docdeck] 设置 userData 失败：', e.message);
  }
}

let mainWindow = null;
let configStore = null;
let workspaceMgr = null;
let watcher = null;
let ipcApi = null;
let boundsTimer = null;

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function sendEvent(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/** 注册 app:// 协议：统一承载渲染层静态资源与工作区图片资源，保持同源与严格 CSP */
function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== APP_HOST) return new Response('Not Found', { status: 404 });
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch (e) {
        return new Response('Bad Request', { status: 400 });
      }

      if (pathname === '/' || pathname === '/renderer' || pathname === '/renderer/') {
        pathname = '/renderer/index.html';
      }

      if (pathname.startsWith('/renderer/')) {
        const sub = pathname.slice('/renderer/'.length);
        if (!sub || sub.includes('\0')) return new Response('Not Found', { status: 404 });
        let full;
        try {
          full = resolveInside(RENDERER_DIR, sub);
        } catch (e) {
          return new Response('Forbidden', { status: 403 });
        }
        let data;
        try {
          data = await fsp.readFile(full);
        } catch (e) {
          return new Response('Not Found', { status: 404 });
        }
        const headers = {
          'content-type': mimeOf(full),
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff'
        };
        if (full.toLowerCase().endsWith('.html')) headers['content-security-policy'] = CSP;
        return new Response(data, { status: 200, headers });
      }

      if (pathname.startsWith('/bg/')) {
        const name = pathname.slice('/bg/'.length);
        if (!/^bg-[a-z0-9-]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(name)) return new Response('Forbidden', { status: 403 });
        const dir = path.join(app.getPath('userData'), 'backgrounds');
        let data;
        try {
          data = await fsp.readFile(path.join(dir, name));
        } catch (e) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(data, {
          status: 200,
          headers: {
            'content-type': mimeOf(name),
            'cache-control': 'private, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff'
          }
        });
      }

      if (pathname.startsWith('/asset/')) {
        const rel = pathname.slice('/asset/'.length);
        if (!workspaceMgr || !workspaceMgr.root) return new Response('Not Found', { status: 404 });
        if (!rel.startsWith('assets/')) return new Response('Forbidden', { status: 403 });
        let full;
        try {
          full = workspaceMgr.abs(rel); // 内部会做路径穿越校验
        } catch (e) {
          return new Response('Forbidden', { status: 403 });
        }
        let data;
        try {
          data = await fsp.readFile(full);
        } catch (e) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(data, {
          status: 200,
          headers: {
            'content-type': mimeOf(full),
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
          }
        });
      }

      return new Response('Not Found', { status: 404 });
    } catch (e) {
      console.error('[protocol] 处理请求失败：', e);
      return new Response('Internal Error', { status: 500 });
    }
  });
}

function computeWindowBounds(saved) {
  const width = 1320;
  const height = 860;
  const out = { width, height, x: undefined, y: undefined };
  if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) {
    out.width = Math.max(1000, Math.min(4000, Math.round(saved.width)));
    out.height = Math.max(660, Math.min(3000, Math.round(saved.height)));
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      const displays = screen.getAllDisplays();
      const visible = displays.some((d) => {
        const a = d.workArea;
        return saved.x >= a.x - 80 && saved.y >= a.y - 20 && saved.x < a.x + a.width - 120 && saved.y < a.y + a.height - 80;
      });
      if (visible) {
        out.x = Math.round(saved.x);
        out.y = Math.round(saved.y);
      }
    }
  }
  return out;
}

function persistWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || SMOKE) return;
  try {
    const isMax = mainWindow.isMaximized();
    const b = isMax ? (mainWindow.getNormalBounds ? mainWindow.getNormalBounds() : mainWindow.getBounds()) : mainWindow.getBounds();
    configStore.update({
      windowBounds: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: isMax }
    });
  } catch (e) { /* ignore */ }
}

function scheduleBoundsSave() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(persistWindowBounds, 350);
}

function applyMenu() {
  const menu = buildAppMenu({
    getWindow: () => mainWindow,
    getTheme: () => configStore.get().theme,
    isDev: IS_DEV
  });
  Menu.setApplicationMenu(menu);
}

let relaunching = false;
function relaunchInCompatMode(reason) {
  if (SMOKE || COMPAT_MODE || relaunching || process.env.DOCDECK_RELAUNCHED === '1' || process.env.DOCDECK_NO_RELAUNCH === '1') return;
  relaunching = true;
  console.warn(`[docdeck] ${reason}，正在以兼容模式（软件渲染）重新启动…`);
  try {
    process.env.DOCDECK_RELAUNCHED = '1';
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.__docdeckForceClose = true;
    const args = process.argv.slice(1).filter((a) => a !== '--no-sandbox' && a !== '--disable-gpu');
    app.relaunch({ args: args.concat(['--no-sandbox', '--disable-gpu']) });
  } catch (e) {
    console.error('[docdeck] 以兼容模式重启失败：', e);
  }
  app.exit(0);
}

function createWindow() {
  const cfg = configStore.get();
  const bounds = computeWindowBounds(cfg.windowBounds);
  const dark = cfg.theme === 'dark' || (cfg.theme === 'system' && nativeTheme.shouldUseDarkColors);
  const iconPath = path.join(__dirname, '..', '..', 'build', 'icon.png');

  const winOptions = {
    ...bounds,
    minWidth: 1000,
    minHeight: 660,
    show: false,
    title: '文档舱 DocDeck',
    backgroundColor: dark ? '#17181c' : '#ffffff',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: true
    }
  };
  if (fs.existsSync(iconPath)) winOptions.icon = iconPath;
  mainWindow = new BrowserWindow(winOptions);
  mainWindow.__docdeckForceClose = false;

  if (cfg.windowBounds && cfg.windowBounds.maximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    if (PERF) console.log(`[perf] window ready-to-show +${Date.now() - PROCESS_START}ms`);
    // 冒烟测试默认不显示窗口；设置 DOCDECK_SMOKE_SHOW=1 时显示，便于截图核对界面
    if (!SMOKE || process.env.DOCDECK_SMOKE_SHOW === '1') mainWindow.show();
  });

  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('maximize', scheduleBoundsSave);
  mainWindow.on('unmaximize', scheduleBoundsSave);

  // 关闭保护：由渲染进程检查未保存内容并给出“保存/不保存/取消”选择
  mainWindow.on('close', (e) => {
    if (SMOKE || mainWindow.__docdeckForceClose) return;
    if (mainWindow.webContents.isDestroyed() || mainWindow.webContents.isCrashed()) return;
    e.preventDefault();
    mainWindow.webContents.send('evt:close-request');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('render-process-gone', () => {
    if (mainWindow) mainWindow.__docdeckForceClose = true;
  });

  // 禁止页面跳转到外部地址；外部链接交给系统浏览器
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/renderer/`)) e.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-attach-webview', (e) => e.preventDefault());

  // F12 打开开发者工具
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('did-fail-load', (e, code, desc, url) => {
    console.error(`[docdeck] 页面加载失败（${code} ${desc}）：${url}`);
  });
  mainWindow.webContents.on('console-message', (...args) => {
    let level = null;
    let message = '';
    for (const a of args) {
      if (a && typeof a === 'object' && 'message' in a && 'level' in a) {
        level = a.level;
        message = a.message;
        break;
      }
    }
    if (level == null) {
      level = args[1];
      message = String(args[2] == null ? '' : args[2]);
    }
    if (level === 3 || level === 'error' || level === 2 || level === 'warning') {
      console.warn(`[renderer:${level}] ${message}`);
    }
  });

  const queries = [];
  if (SMOKE) queries.push('smoke=1');
  if (PERF) queries.push('perf=1');
  const pageQuery = queries.length ? `?${queries.join('&')}` : '';
  mainWindow.loadURL(`${APP_ORIGIN}/renderer/index.html${pageQuery}`);

  // 加载看门狗：若页面在限定时间内未能加载完成（沙盒 / GPU 进程不可用等），
  // 自动以兼容模式（软件渲染）重启一次，避免在没有独立显卡的环境中直接崩溃。
  let pageLoaded = false;
  mainWindow.webContents.once('did-finish-load', () => {
    pageLoaded = true;
    clearTimeout(loadWatchdog);
    if (PERF) console.log(`[perf] did-finish-load +${Date.now() - PROCESS_START}ms`);
  });
  const loadWatchdog = setTimeout(() => {
    if (pageLoaded) return;
    relaunchInCompatMode('页面加载超时');
  }, 6000);

  if (SMOKE) {
    mainWindow.webContents.once('did-finish-load', () => {
      const runnerPath = path.join(__dirname, '..', '..', 'scripts', 'smoke-runner.js');
      try {
        // eslint-disable-next-line global-require, import/no-dynamic-require
        require(runnerPath)({
          app,
          getWindow: () => mainWindow,
          workspace: workspaceMgr,
          config: configStore
        });
      } catch (e) {
        console.error('[smoke] 无法启动冒烟测试：', e);
        app.exit(1);
      }
    });
  }

  if (IS_DEV && process.argv.includes('--devtools')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

async function checkOpenDocExternallyChanged() {
  const rel = workspaceMgr && workspaceMgr.openDoc && workspaceMgr.openDoc.rel;
  if (!rel || !workspaceMgr.root) return;
  try {
    const buf = await fsp.readFile(workspaceMgr.abs(rel));
    if (sha256(buf) !== workspaceMgr.openDoc.hash) {
      sendEvent('evt:external-change', { rel });
    }
  } catch (e) {
    if (e && e.code === 'ENOENT') sendEvent('evt:external-deleted', { rel });
  }
}

function startWatcher(root) {
  if (!watcher) return;
  watcher.start(root);
}

function boot() {
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  configStore = new ConfigStore(userData);
  configStore.load();
  nativeTheme.themeSource = configStore.get().theme || 'system';

  workspaceMgr = new WorkspaceManager({ shell });
  watcher = new WorkspaceWatcher(() => {
    sendEvent('evt:fs-changed', { at: Date.now() });
    checkOpenDocExternallyChanged().catch(() => {});
  });

  registerAppProtocol();
  registerIpc({
    config: configStore,
    workspace: workspaceMgr,
    userDataDir: userData,
    getWindow: () => mainWindow,
    onWorkspaceOpened: (root) => startWatcher(root),
    onConfigChanged: (next, patch) => {
      if (patch && patch.theme) applyMenu();
    }
  });
  applyMenu();

  // 若配置中的根目录仍可用，则先启动监听
  const root = configStore.get().workspaceRoot;
  if (root && fs.existsSync(root)) {
    const st = fs.statSync(root);
    if (st.isDirectory()) {
      workspaceMgr.setRoot(root);
      startWatcher(root);
    }
  }

  // 默认拒绝所有权限请求（本应用不需要摄像头/麦克风/通知等）
  const { session } = require('electron');
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  createWindow();
}

/* ------------------------------ 应用生命周期 ------------------------------ */

const gotLock = SMOKE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    boot();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (watcher) watcher.stop();
    if (process.platform !== 'darwin' || SMOKE) app.quit();
  });

  app.on('before-quit', () => {
    if (watcher) watcher.stop();
    if (configStore) configStore.save();
  });

  app.on('web-contents-created', (event, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
  });
}

// 防止未捕获异常导致静默退出：记录日志后继续运行（主进程）
process.on('uncaughtException', (err) => {
  console.error('[docdeck] 未捕获异常：', err);
  try {
    const logFile = path.join(app.getPath('userData'), 'error.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${err && err.stack ? err.stack : err}\n`);
  } catch (e) { /* ignore */ }
});
