'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ipcMain, dialog, shell, app, BrowserWindow, nativeTheme } = require('electron');
const { validateRootDir, appError, friendlyFsError, normalizeRel, displayDocName } = require('./workspace');
const { atomicWriteFile, sha256, randomId, formatBytes } = require('./fsutil');
const exporter = require('./exporter');

function ok(data) {
  return { ok: true, data };
}

function fail(e) {
  return {
    ok: false,
    error: {
      code: (e && e.code) || 'ERROR',
      message: (e && e.message) || '操作失败'
    }
  };
}

function registerIpc({ config, workspace, userDataDir, getWindow, onWorkspaceOpened, onConfigChanged }) {
  const draftsDir = path.join(userDataDir, 'drafts');
  const bgDir = path.join(userDataDir, 'backgrounds');
  const BG_NAME_RE = /^bg-[a-z0-9-]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
  const BG_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif']);
  const MAX_BG_BYTES = 20 * 1024 * 1024;

  async function removeBgFile(name) {
    if (typeof name !== 'string' || !BG_NAME_RE.test(name)) return;
    try {
      await fsp.unlink(path.join(bgDir, name));
    } catch (e) { /* 文件不存在或被占用时忽略 */ }
  }

  const showOpen = async (opts) => {
    const win = getWindow();
    return win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts);
  };
  const showSave = async (opts) => {
    const win = getWindow();
    return win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts);
  };
  const sendEvent = (name, payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(name, payload);
  };

  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return ok(await fn(event, ...args));
      } catch (e) {
        if (!e || !e.expose) console.error(`[ipc] ${channel} 出错：`, e);
        return fail(e);
      }
    });
  };

  const draftPath = (rel) => path.join(draftsDir, `${sha256(normalizeRel(rel))}.json`);

  async function buildWorkspacePayload() {
    const root = workspace.root;
    if (!root) return null;
    const tree = await workspace.tree();
    return { ...tree };
  }

  async function listDrafts(rootOverride = null) {
    const root = rootOverride || workspace.root;
    if (!root) return [];
    let entries = [];
    try {
      entries = await fsp.readdir(draftsDir);
    } catch (e) {
      return [];
    }
    const out = [];
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        const raw = await fsp.readFile(path.join(draftsDir, name), 'utf8');
        const data = JSON.parse(raw);
        if (data && data.root === root && data.rel) {
          out.push({ rel: data.rel, updatedAt: data.updatedAt || 0, size: Buffer.byteLength(data.content || '', 'utf8'), content: data.content || '' });
        }
      } catch (e) { /* 损坏的草稿文件忽略 */ }
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out.slice(0, 5);
  }

  /* ---------------------------- 应用与配置 ---------------------------- */

  handle('app:bootstrap', async () => {
    const cfg = config.get();
    let ws = null;
    let wsError = null;
    let drafts = [];
    if (cfg.workspaceRoot) {
      const v = await validateRootDir(cfg.workspaceRoot);
      if (v.ok) {
        workspace.setRoot(v.path);
        // 目录树与草稿列表并行加载，缩短启动等待
        const draftsPromise = listDrafts(cfg.workspaceRoot).catch(() => []);
        try {
          ws = await buildWorkspacePayload();
        } catch (e) {
          wsError = e.message;
          ws = { root: cfg.workspaceRoot, name: path.basename(cfg.workspaceRoot), error: e.message, tree: { type: 'root', children: [] } };
        }
        drafts = await draftsPromise;
      } else {
        ws = { root: cfg.workspaceRoot, name: path.basename(cfg.workspaceRoot), missing: true, error: v.error, tree: { type: 'root', children: [] } };
        wsError = v.error;
        workspace.setRoot(null);
      }
    }
    return {
      config: cfg,
      version: app.getVersion(),
      platform: process.platform,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node
      },
      workspace: ws,
      workspaceError: wsError,
      drafts,
      paths: {
        documents: app.getPath('documents'),
        pictures: app.getPath('pictures')
      }
    };
  });

  handle('config:update', async (event, patch) => {
    const safePatch = patch && typeof patch === 'object' ? { ...patch } : patch;
    // 背景图只能通过 bg:choose / bg:clear 修改，避免渲染层写入任意路径
    if (safePatch && typeof safePatch === 'object') delete safePatch.backgroundImage;
    const next = config.update(safePatch);
    if (safePatch && typeof safePatch.theme === 'string' && ['system', 'light', 'dark'].includes(safePatch.theme)) {
      nativeTheme.themeSource = safePatch.theme;
    }
    if (typeof onConfigChanged === 'function') onConfigChanged(next, safePatch || {});
    return next;
  });

  /* ---------------------------- 应用背景图 ---------------------------- */

  handle('bg:choose', async () => {
    const res = await showOpen({
      title: '选择背景图片',
      defaultPath: app.getPath('pictures'),
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'] }]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { canceled: true };
    const src = res.filePaths[0];
    const rawExt = path.extname(src).slice(1).toLowerCase();
    if (!BG_EXT.has(rawExt)) throw appError('INVALID_IMAGE', '仅支持 PNG、JPG、GIF、WebP、BMP、SVG、AVIF 格式的图片');
    let st;
    try {
      st = await fsp.stat(src);
    } catch (e) {
      throw appError('READ_FAILED', '无法读取所选图片，请检查文件是否存在');
    }
    if (!st.isFile()) throw appError('INVALID_IMAGE', '请选择图片文件');
    if (st.size <= 0) throw appError('INVALID_IMAGE', '所选图片文件为空');
    if (st.size > MAX_BG_BYTES) throw appError('TOO_LARGE', `图片过大（${formatBytes(st.size)}），请选择小于 20 MB 的图片`);
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    const name = `bg-${randomId(8)}.${ext}`;
    await fsp.mkdir(bgDir, { recursive: true });
    try {
      await fsp.copyFile(src, path.join(bgDir, name));
    } catch (e) {
      const wrapped = friendlyFsError(e, '保存背景图片');
      throw appError(wrapped.code, `${wrapped.message}。请检查磁盘空间与目录权限`);
    }
    const prev = config.get().backgroundImage;
    config.update({ backgroundImage: name });
    if (prev && prev !== name) await removeBgFile(prev);
    return { canceled: false, name, size: st.size };
  });

  handle('bg:clear', async () => {
    const prev = config.get().backgroundImage;
    if (prev) {
      config.update({ backgroundImage: null });
      await removeBgFile(prev);
    }
    return { ok: true, cleared: Boolean(prev) };
  });

  /* ---------------------------- 工作区 ---------------------------- */

  handle('ws:choose-folder', async (event, opts = {}) => {
    const cfg = config.get();
    const res = await showOpen({
      title: opts.title || '选择文件夹',
      defaultPath: opts.defaultPath || cfg.workspaceRoot || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { canceled: true };
    return { canceled: false, path: res.filePaths[0] };
  });

  handle('ws:validate', async (event, dir) => validateRootDir(dir));

  handle('ws:open', async (event, payload = {}) => {
    const target = payload.root;
    const copyFrom = payload.copyFrom || null;
    const v = await validateRootDir(target);
    if (!v.ok) throw appError('INVALID_ROOT', v.error);
    const root = v.path;
    let copyResult = null;
    if (copyFrom) {
      const src = path.resolve(copyFrom);
      const srcCheck = await validateRootDir(src);
      if (!srcCheck.ok) throw appError('INVALID_SOURCE', `原工作区不可用：${srcCheck.error}`);
      const relBetween = path.relative(src, root);
      if (src === root) throw appError('INVALID_TARGET', '新旧存储目录不能相同');
      if (!relBetween.startsWith('..') && !path.isAbsolute(relBetween)) {
        throw appError('INVALID_TARGET', '新目录不能位于原工作区内部');
      }
      if (relBetween === '' || (!path.relative(root, src).startsWith('..'))) {
        throw appError('INVALID_TARGET', '新目录不能包含原工作区');
      }
      const { copyDirMerge } = require('./fsutil');
      copyResult = await copyDirMerge(src, root, { skipHidden: true });
    }
    await workspace.initWorkspace(root);
    workspace.setRoot(root);
    const recent = [root, ...config.get().recentRoots.filter((p) => p.toLowerCase() !== root.toLowerCase())].slice(0, 8);
    config.update({ workspaceRoot: root, recentRoots: recent, lastDoc: null, expanded: {} });
    if (typeof onWorkspaceOpened === 'function') onWorkspaceOpened(root);
    const ws = await buildWorkspacePayload();
    return { workspace: ws, copied: copyResult };
  });

  handle('ws:refresh', async () => {
    const ws = await buildWorkspacePayload();
    if (!ws) throw appError('NO_WORKSPACE', '尚未选择存储目录');
    return ws;
  });

  handle('ws:stats', async () => workspace.stats());
  handle('ws:list-groups', async () => workspace.listGroups());

  handle('ws:open-explorer', async (event, rel = '') => {
    const target = rel ? workspace.abs(rel) : workspace.requireRoot();
    const err = await shell.openPath(target);
    if (err) throw appError('OPEN_FAILED', `无法打开文件夹：${err}`);
    return { path: target };
  });

  handle('ws:backup', async () => {
    const cfg = config.get();
    const res = await showOpen({
      title: '选择备份保存位置',
      defaultPath: cfg.workspaceRoot ? path.dirname(cfg.workspaceRoot) : app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { canceled: true };
    const root = workspace.requireRoot();
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    let dest = path.join(res.filePaths[0], `DocDeck-备份-${stamp}`);
    let i = 2;
    while (fs.existsSync(dest)) {
      dest = path.join(res.filePaths[0], `DocDeck-备份-${stamp}-${i}`);
      i += 1;
    }
    const { copyDirMerge } = require('./fsutil');
    // 备份时复制工作区内的全部可见内容（包含 assets）
    const stats = await copyDirMerge(root, dest, { skipHidden: true });
    return { canceled: false, path: dest, files: stats.files, bytes: stats.bytes, text: `已备份 ${stats.files} 个文件（${formatBytes(stats.bytes)}）` };
  });

  handle('ws:restore-pick', async () => {
    const res = await showOpen({
      title: '选择要恢复的备份文件夹',
      defaultPath: app.getPath('documents'),
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { canceled: true };
    return { canceled: false, path: res.filePaths[0] };
  });

  handle('ws:restore-apply', async (event, sourceDir) => {
    const stats = await workspace.restoreFrom(sourceDir);
    return { files: stats.files, bytes: stats.bytes, text: `已恢复 ${stats.files} 个文件（${formatBytes(stats.bytes)}）` };
  });

  /* ---------------------------- 分组与节点 ---------------------------- */

  handle('group:create', async (event, { parent, name } = {}) => workspace.createGroup(parent || '', name));
  handle('node:rename', async (event, { rel, name } = {}) => workspace.renameNode(rel, name));
  handle('node:move', async (event, { rel, target } = {}) => workspace.moveNode(rel, target || ''));
  handle('node:delete', async (event, { rel, permanent } = {}) => {
    const mode = permanent === undefined ? config.get().deleteMode === 'permanent' : permanent === true;
    return workspace.deleteNode(rel, { permanent: mode });
  });
  handle('node:summary', async (event, { rel } = {}) => workspace.summary(rel));

  /* ---------------------------- 文档 ---------------------------- */

  handle('doc:create', async (event, { parent, name } = {}) => workspace.createDoc(parent || '', name));
  handle('doc:read', async (event, { rel } = {}) => workspace.readDoc(rel));
  handle('doc:save', async (event, { rel, content } = {}) => {
    const res = await workspace.saveDoc(rel, content);
    try {
      await fsp.unlink(draftPath(rel));
    } catch (e) { /* 无草稿时忽略 */ }
    return res;
  });
  handle('doc:duplicate', async (event, { rel } = {}) => workspace.duplicateDoc(rel));
  handle('doc:search', async (event, { query } = {}) => workspace.search(query));
  handle('doc:close', async () => {
    workspace.openDoc = { rel: null, hash: null };
    return { ok: true };
  });
  handle('doc:info', async (event, { rel } = {}) => {
    const norm = normalizeRel(rel);
    const full = workspace.abs(norm);
    const st = await fsp.stat(full).catch((e) => {
      throw friendlyFsError(e, '读取文档信息');
    });
    return {
      rel: norm,
      name: displayDocName(path.basename(full)),
      birthtimeMs: st.birthtimeMs,
      mtimeMs: st.mtimeMs,
      size: st.size
    };
  });

  /* ---------------------------- 图片资源 ---------------------------- */

  handle('asset:choose', async () => {
    const res = await showOpen({
      title: '选择图片',
      defaultPath: app.getPath('pictures'),
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] }]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { canceled: true };
    const imported = await workspace.importAssetFromFile(res.filePaths[0]);
    return { canceled: false, rel: imported.rel, bytes: imported.bytes, name: path.basename(res.filePaths[0]) };
  });

  handle('asset:import-bytes', async (event, { name, bytes, mime } = {}) => {
    if (!bytes || typeof bytes.length !== 'number') throw appError('INVALID_DATA', '没有收到图片数据');
    const buf = Buffer.from(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
    const imported = await workspace.importAssetBytes(name || 'image.png', buf, mime || '');
    return { rel: imported.rel, bytes: imported.bytes };
  });

  handle('asset:import-path', async (event, { path: srcPath } = {}) => {
    const imported = await workspace.importAssetFromFile(srcPath);
    return { rel: imported.rel, bytes: imported.bytes };
  });

  /* ---------------------------- 草稿（异常恢复） ---------------------------- */

  handle('drafts:list', async () => listDrafts());
  handle('draft:put', async (event, { rel, content } = {}) => {
    const root = workspace.root;
    if (!root || !rel) return { saved: false };
    await fsp.mkdir(draftsDir, { recursive: true });
    await atomicWriteFile(draftPath(rel), JSON.stringify({ root, rel, content, updatedAt: Date.now() }));
    return { saved: true };
  });
  handle('draft:get', async (event, { rel } = {}) => {
    try {
      const data = JSON.parse(await fsp.readFile(draftPath(rel), 'utf8'));
      return { content: data.content, updatedAt: data.updatedAt };
    } catch (e) {
      return null;
    }
  });
  handle('draft:clear', async (event, { rel } = {}) => {
    try {
      await fsp.unlink(draftPath(rel));
    } catch (e) { /* ignore */ }
    return { ok: true };
  });

  /* ---------------------------- 导出 ---------------------------- */

  const EXPORT_META = {
    md: { ext: '.md', title: '导出为 Markdown', filter: { name: 'Markdown 文档', extensions: ['md'] } },
    html: { ext: '.html', title: '导出为 HTML', filter: { name: 'HTML 网页', extensions: ['html'] } },
    pdf: { ext: '.pdf', title: '导出为 PDF', filter: { name: 'PDF 文档', extensions: ['pdf'] } }
  };

  handle('export:run', async (event, payload = {}) => {
    const format = payload.format;
    const meta = EXPORT_META[format];
    if (!meta) throw appError('INVALID_FORMAT', '不支持的导出格式');
    const rel = normalizeRel(payload.rel || '');
    if (!rel) throw appError('INVALID_PATH', '没有正在导出的文档');
    const content = typeof payload.content === 'string' ? payload.content : '';
    const baseName = displayDocName(path.basename(rel)) || '未命名文档';
    let targetPath = payload.targetPath || null;
    if (!targetPath) {
      const dialogRes = await showSave({
        title: meta.title,
        defaultPath: path.join(app.getPath('documents'), `${baseName}${meta.ext}`),
        filters: [meta.filter]
      });
      if (dialogRes.canceled || !dialogRes.filePath) return { canceled: true };
      targetPath = dialogRes.filePath;
      if (!targetPath.toLowerCase().endsWith(meta.ext)) targetPath += meta.ext;
    }
    try {
      if (format === 'md') {
        const res = await exporter.exportMarkdownFile({
          root: workspace.requireRoot(),
          content,
          targetPath,
          copyAssets: payload.copyAssets !== false
        });
        return { canceled: false, format, ...res };
      }
      if (format === 'html') {
        const res = await exporter.exportHtmlFile({
          root: workspace.requireRoot(),
          docRel: rel,
          markdown: content,
          targetPath
        });
        return { canceled: false, format, path: res.path, bytes: res.bytes };
      }
      // PDF
      const { html } = exporter.buildExportHtml({ root: workspace.requireRoot(), docRel: rel, markdown: content });
      const tmpDir = path.join(app.getPath('temp'), 'docdeck-export');
      await fsp.mkdir(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `docdeck-export-${randomId(6)}.html`);
      await fsp.writeFile(tmpFile, html, 'utf8');
      const printWin = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          spellcheck: false
        }
      });
      try {
        await printWin.loadFile(tmpFile);
        await new Promise((r) => setTimeout(r, 300));
        const pdf = await printWin.webContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
          margins: { top: 0.55, bottom: 0.55, left: 0.5, right: 0.5 },
          preferCSSPageSize: false
        });
        await fsp.mkdir(path.dirname(targetPath), { recursive: true });
        await fsp.writeFile(targetPath, pdf);
        return { canceled: false, format, path: targetPath, bytes: pdf.length };
      } finally {
        if (!printWin.isDestroyed()) printWin.destroy();
        fsp.unlink(tmpFile).catch(() => {});
      }
    } catch (e) {
      if (e && e.expose) throw e;
      const wrapped = friendlyFsError(e, '导出');
      throw appError(wrapped.code, `${wrapped.message}。请检查目标位置是否存在、是否有写入权限或磁盘空间是否充足`);
    }
  });

  /* ---------------------------- 其他 ---------------------------- */

  handle('shell:open-external', async (event, url) => {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch (e) {
      throw appError('INVALID_URL', '链接格式不正确');
    }
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
      throw appError('INVALID_URL', '仅支持打开 http / https / mailto 链接');
    }
    await shell.openExternal(parsed.href);
    return { ok: true };
  });

  handle('app:set-native-theme', async (event, theme) => {
    if (['system', 'light', 'dark'].includes(theme)) nativeTheme.themeSource = theme;
    return { ok: true };
  });

  // 渲染进程对关闭请求的应答（单向）
  ipcMain.on('app:close-response', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (action === 'close') {
      win.__docdeckForceClose = true;
      win.close();
    }
  });

  // 供主进程其他模块使用的事件发送
  return { sendEvent, listDrafts };
}

module.exports = { registerIpc };
