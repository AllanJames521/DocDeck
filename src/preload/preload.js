'use strict';

/**
 * 预加载脚本：只向渲染进程暴露经过收窄的 API（window.docdeck）。
 * 该脚本运行在 sandbox 中，仅可使用 electron 的 contextBridge / ipcRenderer。
 */
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res || res.ok !== true) {
    const info = (res && res.error) || {};
    const err = new Error(info.message || '操作失败，请重试');
    err.code = info.code || 'ERROR';
    throw err;
  }
  return res.data;
}

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const listener = (_event, payload) => {
    try {
      cb(payload);
    } catch (e) {
      console.error('[docdeck] 事件处理出错：', e);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('docdeck', {
  app: {
    bootstrap: () => call('app:bootstrap'),
    closeResponse: (action) => ipcRenderer.send('app:close-response', action),
    onMenuAction: (cb) => subscribe('evt:menu-action', cb),
    onCloseRequest: (cb) => subscribe('evt:close-request', cb),
    onFsChanged: (cb) => subscribe('evt:fs-changed', cb),
    onExternalChange: (cb) => subscribe('evt:external-change', cb),
    onExternalDeleted: (cb) => subscribe('evt:external-deleted', cb)
  },
  settings: {
    update: (patch) => call('config:update', patch)
  },
  background: {
    choose: () => call('bg:choose'),
    clear: () => call('bg:clear')
  },
  workspace: {
    chooseFolder: (opts) => call('ws:choose-folder', opts),
    validate: (dir) => call('ws:validate', dir),
    open: (payload) => call('ws:open', payload),
    refresh: () => call('ws:refresh'),
    stats: () => call('ws:stats'),
    listGroups: () => call('ws:list-groups'),
    openExplorer: (rel) => call('ws:open-explorer', rel),
    backup: () => call('ws:backup'),
    restorePick: () => call('ws:restore-pick'),
    restoreApply: (sourceDir) => call('ws:restore-apply', sourceDir)
  },
  groups: {
    create: (parent, name) => call('group:create', { parent, name })
  },
  nodes: {
    rename: (rel, name) => call('node:rename', { rel, name }),
    move: (rel, target) => call('node:move', { rel, target }),
    remove: (rel, permanent) => call('node:delete', { rel, permanent }),
    summary: (rel) => call('node:summary', { rel })
  },
  docs: {
    create: (parent, name) => call('doc:create', { parent, name }),
    read: (rel) => call('doc:read', { rel }),
    save: (rel, content) => call('doc:save', { rel, content }),
    duplicate: (rel) => call('doc:duplicate', { rel }),
    search: (query) => call('doc:search', { query }),
    close: () => call('doc:close'),
    info: (rel) => call('doc:info', { rel })
  },
  assets: {
    choose: () => call('asset:choose'),
    importBytes: (name, bytes, mime) => call('asset:import-bytes', { name, bytes, mime }),
    importPath: (p) => call('asset:import-path', { path: p })
  },
  drafts: {
    list: () => call('drafts:list'),
    put: (rel, content) => call('draft:put', { rel, content }),
    get: (rel) => call('draft:get', { rel }),
    clear: (rel) => call('draft:clear', { rel })
  },
  exporter: {
    run: (payload) => call('export:run', payload)
  },
  openExternal: (url) => call('shell:open-external', url)
});
