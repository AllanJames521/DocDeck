/**
 * 应用入口：状态管理、工作区与文档流程、菜单动作分发、自动保存与草稿、
 * 设置对话框、快捷键一览、拖拽调整侧栏等。
 */
import { icon, LOGO_SVG } from './icons.js';
import { escapeHtml as esc, formatBytes, formatDateTime, clamp, debounce } from './lib/dom.js';
import { toast, openModal, addButtons, showPrompt, showConfirm, showChoice, openPopupMenu } from './dialogs.js';
import { Sidebar } from './sidebar.js';
import { BlockEditor } from './editor/editor.js';
import { EditorToolbar } from './editor/toolbar.js';
import { copyWholeDocument } from './editor/clipboard.js';
import { blocksToPlainText } from './lib/markdown.js';
import { renderOnboarding, renderEmptyView } from './welcome.js';
import { openLightbox } from './lightbox.js';

const api = window.docdeck;
const $ = (sel) => document.querySelector(sel);
const RENDER_T0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
const PERF_ON = (() => {
  try {
    return new URLSearchParams(location.search).has('perf');
  } catch (e) {
    return false;
  }
})();
const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

const state = {
  config: null,
  workspace: null,
  meta: { version: '', platform: '', versions: {}, paths: {} },
  doc: null, // { rel, name, dirty, status, hash, mtimeMs, size, corrupt, external, saveError }
  initialDrafts: [],
  activeHeading: null,
  autoSaveTimer: null,
  draftTimer: null,
  outlineTimer: null,
  closing: false,
  dragWidth: null
};

let sidebar = null;
let editor = null;
let mdToolbar = null;
let outlineItems = [];
let outlineSig = '';
const BG_NAME_RE = /^bg-[a-z0-9-]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

function backgroundUrl(name) {
  return typeof name === 'string' && BG_NAME_RE.test(name) ? `app://docdeck/bg/${encodeURIComponent(name)}` : '';
}

/* ============================== 基础工具 ============================== */

function getConfig() {
  return state.config;
}

function docNameOf(rel) {
  const base = String(rel || '').split('/').pop() || '';
  return base.replace(/\.md$/i, '');
}

function parentDirOf(rel) {
  const i = String(rel || '').lastIndexOf('/');
  return i > 0 ? rel.slice(0, i) : '';
}

function groupLabelOf(rel) {
  const p = parentDirOf(rel);
  return p ? p.replace(/\//g, ' / ') : '根目录';
}

function findDocInTree(ws, rel) {
  if (!ws || !ws.tree || !rel) return false;
  let found = false;
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (found) return;
      if (n.type === 'doc' && n.rel === rel) {
        found = true;
        return;
      }
      if (n.type === 'group' && n.children) walk(n.children);
    }
  };
  walk(ws.tree.children);
  return found;
}

/* ============================== 配置与主题 ============================== */

function resolvedTheme() {
  const t = state.config && state.config.theme;
  if (t === 'light' || t === 'dark') return t;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function updateThemeButton() {
  const btn = $('#btn-theme');
  if (!btn || !state.config) return;
  const t = state.config.theme;
  const name = t === 'dark' ? '深色' : t === 'light' ? '浅色' : '跟随系统';
  btn.innerHTML = icon(t === 'dark' ? 'moon' : t === 'light' ? 'sun' : 'monitor', 17);
  btn.title = `主题：${name}（点击切换）`;
  btn.setAttribute('aria-label', `主题：${name}`);
}

function applyConfigToDom() {
  const c = state.config;
  if (!c) return;
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme();

  const fontMap = {
    system: 'var(--font-ui)',
    sans: 'var(--font-ui)',
    serif: 'var(--font-serif)',
    mono: 'var(--font-mono)'
  };
  root.style.setProperty('--editor-font', fontMap[c.editorFont] || fontMap.system);
  root.style.setProperty('--editor-size', `${clamp(Number(c.editorFontSize) || 16, 12, 30)}px`);
  root.style.setProperty('--editor-lh', String(clamp(Number(c.editorLineHeight) || 1.75, 1.2, 2.6)));
  root.style.setProperty('--editor-width', `${clamp(Number(c.editorWidth) || 860, 560, 1400)}px`);
  root.style.setProperty('--sidebar-width', `${clamp(Number(c.sidebarWidth) || 280, 200, 480)}px`);

  const app = $('#app');
  if (app) app.classList.toggle('sidebar-collapsed', Boolean(c.sidebarCollapsed));

  // 应用背景图：仅作为独立图层叠加在主题色之下/之上，并叠加主题色遮罩保证可读性
  const bgUrl = backgroundUrl(c.backgroundImage);
  const bgLayer = $('#app-bg');
  const mask = clamp(Number(c.backgroundMask), 0, 90);
  root.style.setProperty('--bg-mask-alpha', String((Number.isFinite(mask) ? mask : 45) / 100));
  if (bgUrl) {
    root.classList.add('has-app-bg');
    if (app) app.classList.add('has-app-bg');
    if (bgLayer) {
      bgLayer.style.backgroundImage = `url("${bgUrl}")`;
      bgLayer.classList.add('is-on');
    }
  } else {
    root.classList.remove('has-app-bg');
    if (app) app.classList.remove('has-app-bg');
    if (bgLayer) {
      bgLayer.classList.remove('is-on');
      bgLayer.style.backgroundImage = '';
    }
  }
  updateThemeButton();
}

async function updateConfig(patch, opts = {}) {
  Object.assign(state.config, patch);
  applyConfigToDom();
  if (opts.localOnly) return;
  try {
    const next = await api.settings.update(patch);
    if (next && typeof next === 'object') state.config = { ...state.config, ...next };
  } catch (e) {
    if (!opts.silent) toast(`保存设置失败：${e.message || '未知错误'}`, 'error');
  }
}

const persistExpanded = debounce(() => {
  if (!state.config) return;
  api.settings
    .update({ expanded: { ...(state.config.expanded || {}) } })
    .catch(() => {});
}, 420);

function onSetExpanded(rel, open) {
  state.config.expanded = { ...(state.config.expanded || {}), [rel]: Boolean(open) };
  persistExpanded();
}

/* ============================== 状态栏与保存状态 ============================== */

function updateStatusWorkspace() {
  const el = $('#status-ws');
  if (!el) return;
  if (state.workspace) {
    el.textContent = `工作区：${state.workspace.name || state.workspace.root}`;
    el.title = state.workspace.root || '';
  } else {
    el.textContent = '未选择存储目录';
    el.title = '';
  }
}

function updateSaveUI() {
  const d = state.doc;
  const dot = $('#status-dot');
  const saveText = $('#status-save');
  const btn = $('#btn-save');
  if (!dot || !btn) return;
  const label = btn.querySelector('.save-label');
  if (!d) {
    dot.className = 'status-dot';
    saveText.textContent = '未打开文档';
    saveText.title = '';
    btn.disabled = true;
    btn.classList.remove('is-dirty');
    if (label) label.textContent = '保存';
    document.title = '文档舱 DocDeck';
    return;
  }
  btn.disabled = false;
  let cls = 'is-saved';
  let text = '已保存';
  if (d.status === 'saving') {
    cls = 'is-saving';
    text = '正在保存…';
  } else if (d.status === 'error') {
    cls = 'is-error';
    text = `保存失败：${d.saveError || '未知错误'}`;
  } else if (d.dirty) {
    cls = 'is-dirty';
    text = '有未保存的修改';
  }
  dot.className = `status-dot ${cls}`;
  saveText.textContent = text;
  saveText.title = text;
  const busy = d.status === 'saving';
  btn.classList.toggle('is-dirty', Boolean(d.dirty) && !busy);
  if (label) label.textContent = busy ? '保存中…' : d.dirty ? '保存' : '已保存';
  const titleEl = $('#doc-title');
  if (titleEl) titleEl.textContent = d.name + (d.dirty ? ' •' : '');
  document.title = `${d.name}${d.dirty ? ' •' : ''} · 文档舱 DocDeck`;
}

/* ============================== 字数统计与大纲 ============================== */

function plainForCount(mdText) {
  return String(mdText || '')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~]/g, ' ');
}

function countStats(mdText) {
  const text = plainForCount(mdText);
  const cjkRe = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
  const cjk = (text.match(cjkRe) || []).length;
  const rest = text.replace(cjkRe, ' ');
  const words = (rest.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g) || []).length;
  const chars = text.replace(/\s+/g, '').length;
  return { words: cjk + words, chars };
}

function updateCounts() {
  const countEl = $('#status-count');
  const readEl = $('#status-read');
  if (!countEl || !readEl) return;
  if (!state.doc) {
    countEl.textContent = '';
    readEl.textContent = '';
    return;
  }
  const stats = countStats(blocksToPlainText(editor.getBlocks()));
  countEl.textContent = `字数 ${stats.words} · 字符 ${stats.chars}`;
  readEl.textContent = stats.words > 0 ? `预计阅读 ${Math.max(1, Math.round(stats.words / 350))} 分钟` : '空文档';
}

function renderOutline() {
  const outline = $('#outline');
  if (!outline) return;
  const cfg = state.config || {};
  const show = Boolean(cfg.outlineOpen) && Boolean(state.doc);
  outline.classList.toggle('is-hidden', !show);
  state.activeHeading = null;
  const toggleBtn = $('#status-outline-toggle');
  if (toggleBtn) toggleBtn.classList.toggle('is-on', Boolean(cfg.outlineOpen));

  if (!state.doc) {
    outlineItems = [];
    if (outlineSig !== '') {
      outlineSig = '';
      outline.innerHTML = '';
    }
    return;
  }
  const items = editor.getOutline();
  const sig = `${items.length}|${items.map((it) => `${it.id}:${it.level}:${it.text}`).join('\u0001')}`;
  if (sig === outlineSig) {
    // 大纲内容未变化：复用已有 DOM，仅同步滚动激活项
    if (outlineItems.length && outlineItems.every((x) => x.el && x.el.isConnected)) {
      syncOutlineActive();
      return;
    }
  }
  outlineSig = sig;
  const head = `<div class="outline-head">${icon('list', 13)}<span>大纲</span></div>`;
  if (!items.length) {
    outline.innerHTML = `${head}<div class="outline-empty">为文档添加标题（H1–H6）后，这里会自动生成大纲，点击即可跳转。</div>`;
    outlineItems = [];
    return;
  }
  outline.innerHTML = `${head}<div class="outline-list">${items
    .map(
      (it) =>
        `<button type="button" class="outline-item" data-id="${esc(it.id)}" data-level="${it.level}" title="${esc(it.text || '未命名标题')}">${esc(it.text || '未命名标题')}</button>`
    )
    .join('')}</div>`;
  outlineItems = items
    .map((it) => ({ id: it.id, el: editor.mount.querySelector(`.blk[data-id="${CSS.escape(it.id)}"]`) }))
    .filter((x) => x.el);
  syncOutlineActive();
}

function syncOutlineActive() {
  if (!outlineItems.length) return;
  const sc = $('#editor-scroll');
  if (!sc) return;
  const threshold = sc.getBoundingClientRect().top + 130;
  let active = outlineItems[0].id;
  for (const it of outlineItems) {
    if (it.el.getBoundingClientRect().top <= threshold) active = it.id;
    else break;
  }
  if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4) {
    active = outlineItems[outlineItems.length - 1].id;
  }
  if (active === state.activeHeading) return;
  state.activeHeading = active;
  const outline = $('#outline');
  if (!outline) return;
  outline.querySelectorAll('.outline-item').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.id === active);
  });
}

function scheduleOutlineRefresh() {
  clearTimeout(state.outlineTimer);
  state.outlineTimer = setTimeout(() => {
    if (!state.doc) return;
    renderOutline();
    updateCounts();
  }, 170);
}

/* ============================== 文档横幅 ============================== */

function bannerHtml(type, text, actions = []) {
  const ico = type === 'error' ? 'alert' : type === 'info' ? 'info' : 'alert';
  return `<div class="doc-banner is-${type}">
    <span class="doc-banner-ico">${icon(ico, 16)}</span>
    <span class="doc-banner-text">${esc(text)}</span>
    ${actions.length ? `<span class="doc-banner-actions">${actions.map((a) => `<button type="button" class="btn btn-${a.variant || 'ghost'}" data-banner-act="${a.id}">${esc(a.label)}</button>`).join('')}</span>` : ''}
  </div>`;
}

function renderBanner() {
  const host = $('#doc-banner-host');
  if (!host) return;
  const d = state.doc;
  if (!d) {
    host.innerHTML = '';
    return;
  }
  let html = '';
  if (d.external === 'deleted') {
    html = bannerHtml('error', '该文件已在应用外部被删除。你可以重新保存以还原它，或关闭此文档。', [
      { id: 'resave', label: '重新保存', variant: 'primary' },
      { id: 'close-doc', label: '关闭文档', variant: 'ghost' }
    ]);
  } else if (d.external === 'changed') {
    html = bannerHtml('warn', '该文件在应用外部被修改，当前编辑区内容与磁盘不一致。', [
      { id: 'reload', label: '重新加载磁盘内容', variant: 'primary' },
      { id: 'keep', label: '保留当前内容', variant: 'ghost' }
    ]);
  } else if (d.corrupt) {
    html = bannerHtml('error', '此文件包含无法识别的二进制内容，可能已损坏。继续编辑并保存可能会破坏原文件，建议先复制备份。', []);
  }
  host.innerHTML = html;
  host.querySelectorAll('[data-banner-act]').forEach((btn) => {
    btn.addEventListener('click', () => onBannerAction(btn.dataset.bannerAct));
  });
}

async function onBannerAction(act) {
  const d = state.doc;
  if (!d) return;
  if (act === 'reload') {
    await reloadOpenDocFromDisk();
  } else if (act === 'keep') {
    d.external = null;
    renderBanner();
    toast('已保留当前内容；下次保存时会覆盖磁盘上的版本', 'info', 2400);
  } else if (act === 'resave') {
    const ok = await saveCurrentDoc({ silent: true });
    if (ok) toast('已重新保存到磁盘', 'success', 1800);
  } else if (act === 'close-doc') {
    await closeCurrentDoc();
  }
}

/* ============================== 标题区渲染 ============================== */

function renderDocChrome() {
  const d = state.doc;
  const titleEl = $('#doc-title');
  const pathEl = $('#doc-path');
  if (titleEl && pathEl) {
    if (!d) {
      titleEl.textContent = '';
      pathEl.textContent = '';
      pathEl.title = '';
    } else {
      titleEl.textContent = d.name + (d.dirty ? ' •' : '');
      titleEl.title = d.name;
      pathEl.textContent = `位于 ${groupLabelOf(d.rel)}`;
      pathEl.title = d.rel;
    }
  }
  updateSaveUI();
  renderBanner();
  renderOutline();
  updateCounts();
}

/* ============================== 自动保存与草稿 ============================== */

function scheduleAutoSave() {
  clearTimeout(state.autoSaveTimer);
  const d = state.doc;
  if (!d) return;
  if (!state.config.autoSave) return;
  const delay = clamp(Number(state.config.autoSaveDelay) || 1200, 400, 10000);
  state.autoSaveTimer = setTimeout(() => {
    const cur = state.doc;
    if (cur && cur.dirty && !cur.savingPromise) saveCurrentDoc({ auto: true });
  }, delay);
}

function scheduleDraft() {
  clearTimeout(state.draftTimer);
  if (!state.doc) return;
  state.draftTimer = setTimeout(async () => {
    const d = state.doc;
    if (!d || !d.dirty) return;
    try {
      await api.drafts.put(d.rel, editor.getMarkdown());
    } catch (e) {
      /* 草稿写入失败不影响编辑 */
    }
  }, 1000);
}

function handleEditorChange() {
  const d = state.doc;
  if (!d) return;
  if (!d.dirty) {
    d.dirty = true;
    if (d.status !== 'saving') d.status = 'dirty';
  } else if (d.status !== 'saving') {
    d.status = 'dirty';
  }
  updateSaveUI();
  scheduleOutlineRefresh();
  scheduleAutoSave();
  scheduleDraft();
}

function markDocDirty() {
  const d = state.doc;
  if (!d) return;
  d.dirty = true;
  if (d.status !== 'saving') d.status = 'dirty';
  updateSaveUI();
  scheduleOutlineRefresh();
  scheduleAutoSave();
  scheduleDraft();
}

async function doSave(d, opts) {
  const content = editor.getMarkdown();
  d.savingPromise = true;
  if (d.status !== 'saving') d.status = 'saving';
  updateSaveUI();
  clearTimeout(state.autoSaveTimer);
  try {
    const res = await api.docs.save(d.rel, content);
    if (state.doc !== d) return true;
    d.hash = res.hash;
    d.mtimeMs = res.mtimeMs;
    d.size = res.size;
    d.saveError = '';
    d.corrupt = false;
    d.external = null;
    const after = editor.getMarkdown();
    if (after === content) {
      d.dirty = false;
      d.status = 'saved';
    } else {
      d.dirty = true;
      d.status = 'dirty';
    }
    renderBanner();
    if (!opts.auto && !opts.silent) toast('已保存', 'success', 1500);
    if (d.dirty) scheduleAutoSave();
    return true;
  } catch (e) {
    if (state.doc !== d) return false;
    d.status = 'error';
    d.saveError = (e && e.message) || '保存失败';
    if (!opts.auto && !opts.silent) toast(`保存失败：${d.saveError}`, 'error', 4200);
    else if (opts.auto) toast(`自动保存失败：${d.saveError}`, 'error', 4200);
    return false;
  } finally {
    d.savingPromise = null;
    d.saving = false;
    updateSaveUI();
  }
}

function saveCurrentDoc(opts = {}) {
  const d = state.doc;
  if (!d) return Promise.resolve(false);
  if (d._saveChain) {
    return d._saveChain.then(() => (state.doc === d && d.dirty ? saveCurrentDoc(opts) : true));
  }
  const p = doSave(d, opts).finally(() => {
    if (d._saveChain === p) d._saveChain = null;
  });
  d._saveChain = p;
  return p;
}

/* ============================== 提示：未保存修改 ============================== */

function askUnsaved({ title, message }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      m.close(v);
      resolve(v);
    };
    const m = openModal({
      title,
      width: 452,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve('cancel');
        }
      }
    });
    m.bodyEl.innerHTML = `
      <p class="confirm-message">${esc(message)}</p>
      <p class="modal-desc" style="margin-bottom:0">选择“保存”将把修改写入磁盘；选择“不保存”将放弃本次修改。</p>`;
    addButtons(m.footerEl, [
      { label: '取消', variant: 'ghost', id: 'unsaved-cancel', onClick: () => done('cancel') },
      { label: '不保存', variant: 'ghost', id: 'unsaved-discard', onClick: () => done('discard') },
      { label: '保存', variant: 'primary', id: 'unsaved-save', onClick: () => done('save') }
    ]);
    setTimeout(() => {
      const b = m.footerEl.querySelector('.js-unsaved-save');
      if (b) b.focus();
    }, 40);
  });
}

/** 在离开当前文档 / 工作区 / 退出前处理未保存修改。返回 true 表示可以继续。 */
async function resolveUnsaved(title, message) {
  const d = state.doc;
  if (!d || !d.dirty) return true;
  const decision = await askUnsaved({ title, message });
  if (decision === 'cancel') return false;
  if (decision === 'save') {
    const ok = await saveCurrentDoc({ silent: true });
    if (!ok) {
      toast('保存失败，已取消本次操作', 'error', 3200);
      return false;
    }
    return true;
  }
  // discard
  clearTimeout(state.autoSaveTimer);
  clearTimeout(state.draftTimer);
  try {
    await api.drafts.clear(d.rel);
  } catch (e) { /* ignore */ }
  d.dirty = false;
  d.status = 'saved';
  updateSaveUI();
  return true;
}

/* ============================== 遮罩视图 ============================== */

function hideOverlay() {
  const view = $('#overlay-view');
  if (view) {
    view.hidden = true;
    view.innerHTML = '';
  }
  const main = $('#main-doc');
  if (main) main.hidden = false;
}

function showOnboarding(errorMessage = '') {
  const view = $('#overlay-view');
  const main = $('#main-doc');
  if (main) main.hidden = true;
  if (!view) return;
  view.hidden = false;
  renderOnboarding(view, {
    config: state.config,
    errorMessage,
    onChoose: () => chooseWorkspaceFolder(),
    onOpenRecent: (p) => openWorkspaceAt(p)
  });
  view.scrollTop = 0;
}

function showEmptyState() {
  const main = $('#main-doc');
  if (main) main.hidden = true;
  if (!state.workspace) {
    showOnboarding('');
    return;
  }
  const view = $('#overlay-view');
  if (!view) return;
  view.hidden = false;
  renderEmptyView(view, {
    workspace: state.workspace,
    onNewDoc: () => createDoc(''),
    onNewGroup: () => createGroup(''),
    onOpenExplorer: () => openExplorer('')
  });
  view.scrollTop = 0;
}

/* ============================== 关闭当前文档 ============================== */

function clearDocTimers() {
  clearTimeout(state.autoSaveTimer);
  clearTimeout(state.draftTimer);
  clearTimeout(state.outlineTimer);
}

function closeDocState({ closeMain = true } = {}) {
  clearDocTimers();
  state.doc = null;
  try {
    editor.setContent('');
  } catch (e) { /* ignore */ }
  if (closeMain) api.docs.close().catch(() => {});
  if (sidebar) sidebar.setActiveDoc(null);
  renderDocChrome();
}

async function closeCurrentDoc() {
  const d = state.doc;
  if (!d) return;
  const ok = await resolveUnsaved('关闭文档', `“${d.name}”有尚未保存的修改，关闭前需要处理。`);
  if (!ok) return;
  try {
    await api.drafts.clear(d.rel);
  } catch (e) { /* ignore */ }
  closeDocState();
  showEmptyState();
}

/* ============================== 打开 / 切换文档 ============================== */

function clearDocTimersForOpen() {
  clearTimeout(state.autoSaveTimer);
  clearTimeout(state.draftTimer);
}

async function openDoc(rel, { skipConfirm = false } = {}) {
  if (!rel || !state.workspace) return false;
  if (state.doc && state.doc.rel === rel) {
    try {
      editor.focus();
    } catch (e) { /* ignore */ }
    return true;
  }
  if (!skipConfirm && state.doc) {
    const can = await resolveUnsaved('切换文档', `“${state.doc.name}”有尚未保存的修改，切换文档前需要处理。`);
    if (!can) return false;
  }
  clearDocTimersForOpen();
  try {
    const d = await api.docs.read(rel);
    state.doc = {
      rel: d.rel,
      name: docNameOf(d.rel),
      dirty: false,
      status: 'saved',
      hash: d.hash,
      mtimeMs: d.mtimeMs,
      size: d.size,
      corrupt: Boolean(d.corrupt),
      external: null,
      saveError: '',
      savingPromise: null,
      _saveChain: null
    };
    editor.setContent(d.content || '');
    hideOverlay();
    sidebar.setActiveDoc(rel);
    updateConfig({ lastDoc: rel }, { silent: true });
    renderDocChrome();
    const sc = $('#editor-scroll');
    if (sc) sc.scrollTop = 0;
    requestAnimationFrame(() => {
      if (state.doc && state.doc.rel === rel) {
        try {
          editor.focus();
        } catch (e) { /* ignore */ }
      }
    });
    return true;
  } catch (e) {
    toast(e.message || '打开文档失败', 'error');
    refreshWorkspace({ silent: true });
    return false;
  }
}

async function reloadOpenDocFromDisk({ silent = false } = {}) {
  const d = state.doc;
  if (!d) return;
  try {
    const r = await api.docs.read(d.rel);
    clearDocTimers();
    d.hash = r.hash;
    d.mtimeMs = r.mtimeMs;
    d.size = r.size;
    d.dirty = false;
    d.status = 'saved';
    d.external = null;
    d.corrupt = Boolean(r.corrupt);
    d.saveError = '';
    editor.setContent(r.content || '');
    api.drafts.clear(d.rel).catch(() => {});
    renderDocChrome();
    if (!silent) toast('已重新加载磁盘上的内容', 'success', 1800);
  } catch (e) {
    if (e && e.code === 'NOT_FOUND') {
      d.external = 'deleted';
      renderBanner();
      toast('文件已不存在，无法重新加载', 'error');
    } else {
      toast(e.message || '重新加载失败', 'error');
    }
  }
}

async function resyncOpenDocTracking() {
  try {
    if (state.doc) await api.docs.read(state.doc.rel);
    else await api.docs.close();
  } catch (e) { /* ignore */ }
}

/* ============================== 工作区 ============================== */

async function refreshWorkspace({ silent = false } = {}) {
  if (!state.workspace) return;
  try {
    const ws = await api.workspace.refresh();
    state.workspace = ws;
    sidebar.updateWorkspace(ws);
    updateStatusWorkspace();
  } catch (e) {
    if (!silent) toast(e.message || '刷新工作区失败', 'error');
  }
}

async function enterWorkspace(ws, { initial = false, lastDoc = null } = {}) {
  state.workspace = ws;
  sidebar.setWorkspace(ws);
  updateStatusWorkspace();
  let opened = false;
  if (initial && lastDoc && findDocInTree(ws, lastDoc)) {
    opened = await openDoc(lastDoc, { skipConfirm: true });
  }
  if (!opened) showEmptyState();
}

function resetToFreshWorkspaceState() {
  clearDocTimers();
  state.doc = null;
  state.workspace = null;
  try {
    editor.setContent('');
  } catch (e) { /* ignore */ }
  api.docs.close().catch(() => {});
  sidebar.setActiveDoc(null);
  renderDocChrome();
}

async function chooseWorkspaceFolder() {
  let picked;
  try {
    picked = await api.workspace.chooseFolder({ title: '选择存储文件夹' });
  } catch (e) {
    toast(e.message || '打开文件夹选择框失败', 'error');
    return;
  }
  if (!picked || picked.canceled) return;
  const target = picked.path;
  if (state.workspace && state.workspace.root) {
    if (target.toLowerCase() === state.workspace.root.toLowerCase()) {
      toast('新旧存储文件夹相同，无需切换', 'info', 2000);
      return;
    }
    const choice = await showChoice({
      title: '切换存储文件夹',
      message: `新文件夹：${target}\n当前工作区：${state.workspace.root}`,
      options: [
        {
          id: 'copy',
          label: '迁移数据到新文件夹（推荐）',
          description: '把当前工作区的全部文档、分组与图片复制到新文件夹；原文件夹内容保持不变，可随时切回。'
        },
        {
          id: 'empty',
          label: '直接使用新文件夹',
          description: '不复制任何数据。若新文件夹中已有 Markdown 文档，将直接显示。'
        }
      ]
    });
    if (!choice) return;
    await openWorkspaceAt(target, copyFrom_choice(choice) ? { copyFrom: state.workspace.root } : {});
  } else {
    await openWorkspaceAt(target, {});
  }
}

function copyFrom_choice(choice) {
  return choice === 'copy';
}

async function openWorkspaceAt(root, { copyFrom = null } = {}) {
  if (state.doc && state.doc.dirty) {
    const decision = await askUnsaved({
      title: copyFrom ? '迁移并切换工作区' : '切换工作区',
      message: `“${state.doc.name}”有尚未保存的修改，切换前需要处理。`
    });
    if (decision === 'cancel') return false;
    if (decision === 'save') {
      const ok = await saveCurrentDoc({ silent: true });
      if (!ok) {
        toast('保存失败，已取消切换', 'error', 3000);
        return false;
      }
    } else {
      clearDocTimers();
      try {
        await api.drafts.clear(state.doc.rel);
      } catch (e) { /* ignore */ }
    }
  }
  try {
    const res = await api.workspace.open({ root, copyFrom: copyFrom || null });
    clearDocTimers();
    state.doc = null;
    state.workspace = res.workspace;
    state.config.workspaceRoot = state.workspace.root;
    state.config.lastDoc = null;
    state.config.expanded = {};
    state.initialDrafts = [];
    editor.setContent('');
    api.docs.close().catch(() => {});
    sidebar.setWorkspace(state.workspace);
    sidebar.setActiveDoc(null);
    updateStatusWorkspace();
    renderDocChrome();
    showEmptyState();
    const copied = res.copied;
    if (copyFrom && copied) {
      toast(`已切换并迁移 ${copied.files || 0} 个文件（${formatBytes(copied.bytes || 0)}）`, 'success', 3200);
    } else {
      toast('已切换工作区', 'success', 1800);
    }
    return true;
  } catch (e) {
    toast(e.message || '打开工作区失败', 'error', 4200);
    return false;
  }
}

async function switchWorkspace() {
  await chooseWorkspaceFolder();
}

async function backupWorkspace() {
  if (!state.workspace) return;
  try {
    const res = await api.workspace.backup();
    if (!res || res.canceled) return;
    toast(`${res.text}，保存在：${res.path}`, 'success', 4600);
  } catch (e) {
    toast(`备份失败：${e.message || '未知错误'}`, 'error', 4600);
  }
}

async function restoreWorkspace() {
  if (!state.workspace) return;
  const can = await resolveUnsaved(
    '恢复备份',
    state.doc ? `“${state.doc.name}”有尚未保存的修改，恢复备份前需要处理。` : ''
  );
  if (!can) return;
  let pick;
  try {
    pick = await api.workspace.restorePick();
  } catch (e) {
    toast(e.message || '选择备份文件夹失败', 'error');
    return;
  }
  if (!pick || pick.canceled) return;
  const ok = await showConfirm({
    title: '从备份恢复工作区',
    message: '将用备份文件夹中的内容覆盖当前工作区的同名文件。',
    details: `备份来源：${pick.path}\n当前工作区：${state.workspace.root}\n\n备份中不存在的文件不会被删除；同名文件将被备份版本覆盖。建议先对当前工作区做一次备份。`,
    confirmText: '覆盖恢复',
    cancelText: '取消',
    danger: true
  });
  if (!ok) return;
  try {
    const res = await api.workspace.restoreApply(pick.path);
    await refreshWorkspace({ silent: true });
    if (state.doc) {
      if (findDocInTree(state.workspace, state.doc.rel)) await reloadOpenDocFromDisk({ silent: true });
      else {
        closeDocState();
        showEmptyState();
      }
    }
    toast(`${res.text}，已从备份恢复`, 'success', 3600);
  } catch (e) {
    toast(`恢复失败：${e.message || '未知错误'}`, 'error', 4600);
  }
}

async function openExplorer(rel = '') {
  if (!state.workspace) return;
  try {
    await api.workspace.openExplorer(rel || '');
  } catch (e) {
    toast(e.message || '无法打开文件夹', 'error');
  }
}

/* ============================== 新建 / 重命名 / 移动 / 复制 / 删除 ============================== */

function validateNameClient(v, { allowReserved = false } = {}) {
  const s = String(v || '').trim();
  if (!s) return '名称不能为空';
  if (s.length > 80) return '名称过长，请控制在 80 个字符以内';
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(s)) return '名称不能包含 \\ / : * ? " < > | 等字符';
  if (s.startsWith('.') || s.endsWith('.')) return '名称不能以点开头或结尾';
  if (!allowReserved && s.toLowerCase() === 'assets') return '“assets” 是保留的图片资源目录名称，请换一个名称';
  return '';
}

async function createDoc(parentRel = '') {
  if (!state.workspace) return;
  const name = await showPrompt({
    title: '新建文档',
    message: parentRel ? `将在分组“${parentRel.replace(/\//g, ' / ')}”中创建，文档以 Markdown 文件（.md）保存。` : '文档将以 Markdown 文件（.md）保存在工作区根目录。',
    label: '文档名称',
    value: '未命名文档',
    placeholder: '例如：项目周报',
    confirmText: '创建',
    validate: (v) => validateNameClient(v, { allowReserved: true })
  });
  if (name == null) return;
  try {
    const res = await api.docs.create(parentRel || '', name);
    await refreshWorkspace({ silent: true });
    if (parentRel) sidebar.setExpanded(parentRel, true);
    await openDoc(res.rel);
    toast(`已创建文档“${res.name}”`, 'success', 1800);
  } catch (e) {
    toast(e.message || '创建文档失败', 'error');
  }
}

async function createGroup(parentRel = '') {
  if (!state.workspace) return;
  const name = await showPrompt({
    title: '新建分组',
    message: parentRel ? `将在“${parentRel.replace(/\//g, ' / ')}”中创建子分组。` : '分组对应存储目录中的文件夹，可多级嵌套。',
    label: '分组名称',
    value: '',
    placeholder: '例如：工作笔记',
    confirmText: '创建',
    validate: (v) => validateNameClient(v)
  });
  if (name == null) return;
  try {
    const res = await api.groups.create(parentRel || '', name);
    await refreshWorkspace({ silent: true });
    if (parentRel) sidebar.setExpanded(parentRel, true);
    toast(`已创建分组“${res.name}”`, 'success', 1800);
  } catch (e) {
    toast(e.message || '创建分组失败', 'error');
  }
}

function handleDocRelocated(oldRel, newRel) {
  const d = state.doc;
  if (!d || !oldRel || oldRel === newRel) return;
  if (d.rel !== oldRel && !d.rel.startsWith(`${oldRel}/`)) return;
  const old = d.rel;
  const next = newRel + old.slice(oldRel.length);
  d.rel = next;
  d.name = docNameOf(next);
  api.drafts.clear(old).catch(() => {});
  if (d.dirty) scheduleDraft();
  if (sidebar) sidebar.setActiveDoc(next);
  updateConfig({ lastDoc: next }, { silent: true });
  renderDocChrome();
}

async function renameNode(node) {
  if (!node) return;
  const isDoc = node.type === 'doc';
  const current = isDoc ? docNameOf(node.rel) : node.name;
  const name = await showPrompt({
    title: isDoc ? '重命名文档' : '重命名分组',
    label: '新名称',
    value: current,
    placeholder: isDoc ? '文档名称（无需输入 .md）' : '分组名称',
    confirmText: '重命名',
    validate: (v) => validateNameClient(v, { allowReserved: isDoc })
  });
  if (name == null || name === current) return;
  try {
    const res = await api.nodes.rename(node.rel, name);
    handleDocRelocated(node.rel, res.rel);
    await refreshWorkspace({ silent: true });
    toast(`已重命名为“${res.name}”`, 'success', 1800);
  } catch (e) {
    toast(e.message || '重命名失败', 'error');
  }
}

function moveNodeFlow(node) {
  return new Promise((resolve) => {
    if (!node) {
      resolve(false);
      return;
    }
    const currentParent = parentDirOf(node.rel);
    const m = openModal({ title: `移动“${node.name}”`, width: 440, onClose: () => resolve(false) });
    const body = m.bodyEl;
    body.innerHTML = `<p class="modal-desc">选择要移动到的目标分组：</p><div class="move-list" id="move-list"><div class="move-hint">正在读取分组…</div></div>`;
    let selected = null;

    const renderList = (groups) => {
      const listEl = body.querySelector('#move-list');
      if (!listEl) return;
      const options = [{ rel: '', name: '根目录', depth: 0 }, ...groups.filter((g) => g.rel !== node.rel && !g.rel.startsWith(`${node.rel}/`))];
      listEl.innerHTML = options
        .map((o) => {
          const dis = o.rel === currentParent;
          return `<button type="button" class="move-item${dis ? ' is-current' : ''}" data-rel="${esc(o.rel)}" ${dis ? 'disabled' : ''}>
            <span class="move-ico">${icon(o.rel ? 'folder' : 'layers', 15)}</span>
            <span class="move-name">${esc(o.name)}</span>
            ${dis ? '<span class="move-current">当前位置</span>' : o.rel ? `<span class="move-path">${esc(o.rel)}</span>` : ''}
          </button>`;
        })
        .join('');
      listEl.querySelectorAll('.move-item:not([disabled])').forEach((btn) => {
        btn.addEventListener('click', () => {
          selected = btn.dataset.rel;
          listEl.querySelectorAll('.move-item').forEach((b) => b.classList.toggle('is-selected', b === btn));
          const okBtn = m.footerEl.querySelector('.js-move-ok');
          if (okBtn) okBtn.disabled = false;
        });
        btn.addEventListener('dblclick', () => {
          selected = btn.dataset.rel;
          confirmMove();
        });
      });
    };

    let finished = false;
    const confirmMove = async () => {
      if (finished || selected == null) return;
      finished = true;
      const target = selected;
      m.close(true);
      try {
        const res = await api.nodes.move(node.rel, target);
        handleDocRelocated(node.rel, res.rel);
        await refreshWorkspace({ silent: true });
        toast(`已移动到${target ? `“${target.replace(/\//g, ' / ')}”` : '根目录'}`, 'success', 1800);
        resolve(true);
      } catch (e) {
        if (e && e.code === 'NAME_CONFLICT') {
          toast('目标分组中已存在同名项目，请先重命名后再移动', 'error', 3600);
        } else {
          toast(e.message || '移动失败', 'error');
        }
        resolve(false);
      }
    };

    addButtons(m.footerEl, [
      { label: '取消', variant: 'ghost', onClick: () => m.close(false) },
      { label: '移动到此处', variant: 'primary', id: 'move-ok', disabled: true, onClick: () => confirmMove() }
    ]);
    api.workspace
      .listGroups()
      .then((groups) => renderList(groups || []))
      .catch((e) => {
        const listEl = body.querySelector('#move-list');
        if (listEl) listEl.innerHTML = `<div class="move-hint">读取分组失败：${esc(e.message || '未知错误')}</div>`;
      });
  });
}

function findNodeByRel(rel, typeHint = null) {
  const ws = state.workspace;
  if (!ws || !ws.tree) return null;
  let found = null;
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (found) return;
      if (n.rel === rel && (!typeHint || n.type === typeHint)) {
        found = n;
        return;
      }
      if (n.type === 'group' && n.children) walk(n.children);
    }
  };
  walk(ws.tree.children);
  return found;
}

async function duplicateDoc(node) {
  if (!node) return;
  try {
    const res = await api.docs.duplicate(node.rel);
    await refreshWorkspace({ silent: true });
    toast(`已创建副本“${res.name}”`, 'success', 2200);
  } catch (e) {
    toast(e.message || '创建副本失败', 'error');
  }
}

function revealNode(node) {
  if (!node) return;
  const dir = node.type === 'doc' ? parentDirOf(node.rel) : node.rel;
  openExplorer(dir);
}

function closeDocIfInside(rel) {
  const d = state.doc;
  if (!d) return false;
  if (d.rel === rel || d.rel.startsWith(`${rel}/`)) {
    clearDocTimers();
    state.doc = null;
    try {
      editor.setContent('');
    } catch (e) { /* ignore */ }
    api.docs.close().catch(() => {});
    sidebar.setActiveDoc(null);
    renderDocChrome();
    return true;
  }
  return false;
}

async function deleteNode(node) {
  if (!node) return;
  const isDoc = node.type === 'doc';
  const permanent = state.config.deleteMode === 'permanent';
  let details = '';
  try {
    const s = await api.nodes.summary(node.rel);
    if (s.type === 'group') {
      details = `分组“${s.name}”中包含 ${s.docs} 篇文档、${s.groups} 个子分组，以及约 ${formatBytes(s.bytes)} 的内容。`;
    } else {
      details = `文档“${s.name}”，大小 ${formatBytes(s.bytes)}。`;
    }
  } catch (e) {
    details = isDoc ? `文档“${node.name}”。` : `分组“${node.name}”及其包含的全部内容。`;
  }
  details += permanent
    ? '\n当前删除方式为“永久删除”，文件将被直接移除且无法恢复，请再次确认。'
    : '\n删除后文件会被移入系统回收站，可在回收站中找回。';
  const ok = await showConfirm({
    title: `删除${isDoc ? '文档' : '分组'}`,
    message: `确定要删除${isDoc ? '文档' : '分组'}“${node.name}”吗？`,
    details,
    confirmText: permanent ? '永久删除' : '移到回收站',
    cancelText: '取消',
    danger: true
  });
  if (!ok) return;
  try {
    await removeNodeInternal(node, permanent);
  } catch (e) {
    if (e && e.code === 'TRASH_FAILED') {
      const sure = await showConfirm({
        title: '无法移入回收站',
        message: '系统回收站当前不可用，是否改为永久删除？',
        details: '永久删除后无法恢复。',
        confirmText: '永久删除',
        cancelText: '取消',
        danger: true
      });
      if (!sure) return;
      try {
        await removeNodeInternal(node, true);
      } catch (e2) {
        toast(e2.message || '删除失败', 'error');
      }
      return;
    }
    toast(e.message || '删除失败', 'error');
  }
}

async function removeNodeInternal(node, permanent) {
  await api.nodes.remove(node.rel, permanent);
  const closed = closeDocIfInside(node.rel);
  await refreshWorkspace({ silent: true });
  if (closed) showEmptyState();
  toast(permanent ? `已永久删除“${node.name}”` : `已将“${node.name}”移到回收站`, 'success', 2400);
}

/* ============================== 导出 ============================== */

async function exportDoc(format, node = null, opts = {}) {
  const fmt = ['md', 'html', 'pdf'].includes(format) ? format : 'md';
  const d = state.doc;
  let rel;
  let content;
  let name;
  if (node && node.rel && (!d || node.rel !== d.rel)) {
    let r;
    try {
      r = await api.docs.read(node.rel);
    } catch (e) {
      toast(e.message || '读取文档失败', 'error');
      await resyncOpenDocTracking();
      return;
    }
    await resyncOpenDocTracking();
    rel = r.rel;
    content = r.content;
    name = docNameOf(node.rel);
  } else {
    if (!d) {
      toast('请先打开要导出的文档', 'info', 2000);
      return;
    }
    rel = d.rel;
    content = editor.getMarkdown();
    name = d.name;
  }
  try {
    const payload = { format: fmt, rel, content };
    if (fmt === 'md') payload.copyAssets = true;
    if (opts && opts.targetPath) payload.targetPath = opts.targetPath;
    const res = await api.exporter.run(payload);
    if (!res || res.canceled) return;
    let msg = `已导出“${name}”为 ${fmt.toUpperCase()}：${res.path}`;
    let type = 'success';
    if (fmt === 'md' && Array.isArray(res.missing) && res.missing.length) {
      msg += `（${res.missing.length} 张图片未找到，未复制）`;
      type = 'warn';
    }
    toast(msg, type, 3800);
    return res;
  } catch (e) {
    toast(`导出失败：${(e && e.message) || '未知错误'}`, 'error', 5200);
    return null;
  }
}

/* ============================== 设置对话框 ============================== */

const FONT_OPTIONS = [
  ['system', '系统默认'],
  ['serif', '衬线字体（宋体风格）'],
  ['mono', '等宽字体']
];
const DELAY_OPTIONS = [
  ['600', '0.6 秒'],
  ['1000', '1 秒'],
  ['1200', '1.2 秒（推荐）'],
  ['2000', '2 秒'],
  ['3000', '3 秒'],
  ['5000', '5 秒']
];

function openSettings() {
  const c = state.config;
  const hasWs = Boolean(state.workspace);
  const bgUrl = backgroundUrl(c.backgroundImage);
  const bgMask = Number.isFinite(Number(c.backgroundMask)) ? clamp(Math.round(Number(c.backgroundMask)), 0, 90) : 45;
  const m = openModal({ title: '设置', width: 600, className: 'modal-settings' });
  const segBtn = (seg, val, label, ico) =>
    `<button type="button" data-val="${val}" class="${c[seg] === val ? 'is-active' : ''}">${icon(ico, 14)}${label}</button>`;

  m.bodyEl.innerHTML = `
    <div class="settings">
      <section class="settings-section">
        <div class="settings-section-title">${icon('sun', 13)}<span>外观</span></div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">主题</div>
            <div class="settings-row-desc">选择浅色、深色，或跟随系统外观自动切换</div>
          </div>
          <div class="settings-row-ctrl">
            <div class="seg" data-seg="theme">
              ${segBtn('theme', 'light', '浅色', 'sun')}
              ${segBtn('theme', 'dark', '深色', 'moon')}
              ${segBtn('theme', 'system', '跟随系统', 'monitor')}
            </div>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">编辑器字体</div>
            <div class="settings-row-desc">正文使用的字体族</div>
          </div>
          <div class="settings-row-ctrl">
            <select class="select-input" id="set-font" aria-label="编辑器字体">
              ${FONT_OPTIONS.map(([v, label]) => `<option value="${v}" ${c.editorFont === v ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">正文字号</div>
            <div class="settings-row-desc">编辑区正文的基础字号</div>
          </div>
          <div class="settings-row-ctrl">
            <input type="range" class="settings-range" id="set-size" min="13" max="22" step="1" value="${Number(c.editorFontSize) || 16}" aria-label="正文字号">
            <span class="settings-range-val" id="set-size-val">${Number(c.editorFontSize) || 16} px</span>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">正文行高</div>
            <div class="settings-row-desc">较大的行高更利于长时间阅读与写作</div>
          </div>
          <div class="settings-row-ctrl">
            <input type="range" class="settings-range" id="set-lh" min="1.4" max="2.2" step="0.05" value="${Number(c.editorLineHeight) || 1.75}" aria-label="正文行高">
            <span class="settings-range-val" id="set-lh-val">${(Number(c.editorLineHeight) || 1.75).toFixed(2)}</span>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">编辑区宽度</div>
            <div class="settings-row-desc">正文区域的最大宽度，较窄的版心更易于阅读</div>
          </div>
          <div class="settings-row-ctrl">
            <input type="range" class="settings-range" id="set-width" min="620" max="1100" step="10" value="${Number(c.editorWidth) || 860}" aria-label="编辑区宽度">
            <span class="settings-range-val" id="set-width-val">${Number(c.editorWidth) || 860} px</span>
          </div>
        </div>
      </section>

      <section class="settings-section">
        <div class="settings-section-title">${icon('image', 13)}<span>背景图</span></div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">自定义软件背景图</div>
            <div class="settings-row-desc">选择本地图片作为软件背景，图片仅保存在本机，不依赖网络；不改变浅色 / 深色主题的配色体系</div>
          </div>
          <div class="settings-row-ctrl">
            <button type="button" class="btn btn-ghost" id="set-bg-choose">${bgUrl ? '更换图片…' : '选择图片…'}</button>
            <button type="button" class="btn btn-ghost" id="set-bg-remove" ${bgUrl ? '' : 'disabled'}>移除</button>
          </div>
        </div>
        <div class="settings-bg-preview${bgUrl ? ' is-on' : ''}" id="set-bg-preview">
          ${bgUrl ? `<img src="${esc(bgUrl)}" alt="背景图预览" draggable="false">` : `<span class="settings-bg-empty">${icon('image', 22)}<span>尚未设置背景图</span></span>`}
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">遮罩强度</div>
            <div class="settings-row-desc">在背景图上叠加主题色遮罩，数值越大背景越淡、文字越清晰（0% – 90%）</div>
          </div>
          <div class="settings-row-ctrl">
            <input type="range" class="settings-range" id="set-bg-mask" min="0" max="90" step="5" value="${bgMask}" aria-label="背景遮罩强度" ${bgUrl ? '' : 'disabled'}>
            <span class="settings-range-val" id="set-bg-mask-val">${bgMask}%</span>
          </div>
        </div>
        <div class="settings-note">背景图会以等比铺满（cover）方式显示在独立图层上，适配任意窗口尺寸且不会遮挡编辑区；侧栏与编辑区使用半透明主题底色，保证文字清晰可读。</div>
      </section>

      <section class="settings-section">
        <div class="settings-section-title">${icon('save', 13)}<span>编辑与保存</span></div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">自动保存</div>
            <div class="settings-row-desc">停止输入一小段时间后自动写入磁盘；关闭后请使用 Ctrl+S 手动保存</div>
          </div>
          <div class="settings-row-ctrl">
            <label class="switch"><input type="checkbox" id="set-autosave" ${c.autoSave ? 'checked' : ''} aria-label="自动保存"><span class="switch-track"></span></label>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">自动保存间隔</div>
            <div class="settings-row-desc">停止输入后等待多久执行自动保存</div>
          </div>
          <div class="settings-row-ctrl">
            <select class="select-input" id="set-delay" aria-label="自动保存间隔" ${c.autoSave ? '' : 'disabled'}>
              ${DELAY_OPTIONS.map(([v, label]) => `<option value="${v}" ${String(c.autoSaveDelay) === v ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">代码块显示行号</div>
            <div class="settings-row-desc">在代码块左侧显示行号（开启自动换行时不显示）</div>
          </div>
          <div class="settings-row-ctrl">
            <label class="switch"><input type="checkbox" id="set-lines" ${c.codeLineNumbers ? 'checked' : ''} aria-label="代码块显示行号"><span class="switch-track"></span></label>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">代码块自动换行</div>
            <div class="settings-row-desc">长代码行在编辑区内换行显示，而不是水平滚动</div>
          </div>
          <div class="settings-row-ctrl">
            <label class="switch"><input type="checkbox" id="set-wrap" ${c.codeWrap ? 'checked' : ''} aria-label="代码块自动换行"><span class="switch-track"></span></label>
          </div>
        </div>
      </section>

      <section class="settings-section">
        <div class="settings-section-title">${icon('shield', 13)}<span>数据与安全</span></div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">删除方式</div>
            <div class="settings-row-desc" id="set-delete-note">${
              c.deleteMode === 'permanent'
                ? '删除将直接移除文件，无法从回收站恢复，请谨慎使用'
                : '删除的文件会进入系统回收站，可在需要时找回'
            }</div>
          </div>
          <div class="settings-row-ctrl">
            <div class="seg" data-seg="deleteMode">
              <button type="button" data-val="trash" class="${c.deleteMode !== 'permanent' ? 'is-active' : ''}">${icon('trash', 14)}移到回收站</button>
              <button type="button" data-val="permanent" class="${c.deleteMode === 'permanent' ? 'is-active' : ''}">${icon('alert', 14)}永久删除</button>
            </div>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">存储目录</div>
            <div class="settings-row-desc mono" id="set-ws-root">${esc(hasWs ? state.workspace.root : '尚未选择存储文件夹')}</div>
          </div>
          <div class="settings-row-ctrl">
            <button type="button" class="btn btn-ghost" id="set-open-folder" ${hasWs ? '' : 'disabled'}>打开文件夹</button>
            <button type="button" class="btn btn-ghost" id="set-switch-ws">切换目录…</button>
          </div>
        </div>
        <div class="settings-stat-grid" id="set-stats">
          <div class="settings-stat"><b>—</b><span>篇文档</span></div>
          <div class="settings-stat"><b>—</b><span>个分组</span></div>
          <div class="settings-stat"><b>—</b><span>张图片</span></div>
          <div class="settings-stat"><b>—</b><span>占用空间</span></div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">备份工作区</div>
            <div class="settings-row-desc">把当前工作区的全部文档、分组与图片完整复制到你选择的位置</div>
          </div>
          <div class="settings-row-ctrl">
            <button type="button" class="btn btn-ghost" id="set-backup" ${hasWs ? '' : 'disabled'}>立即备份…</button>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">从备份恢复</div>
            <div class="settings-row-desc">选择一个由备份生成的文件夹，用其中的文件覆盖当前工作区的同名文件</div>
          </div>
          <div class="settings-row-ctrl">
            <button type="button" class="btn btn-ghost" id="set-restore" ${hasWs ? '' : 'disabled'}>选择备份文件夹…</button>
          </div>
        </div>
        <div class="settings-note">所有文档都以普通 Markdown 文件保存在存储目录中，图片保存在 assets 子目录并以相对路径引用；卸载软件不会删除你的数据。</div>
      </section>

      <section class="settings-section">
        <div class="settings-section-title">${icon('info', 13)}<span>关于</span></div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-label">文档舱 DocDeck v${esc(state.meta.version || '1.0.0')}</div>
            <div class="settings-row-desc">本地优先的桌面文档管理与写作工具，完全离线运行</div>
          </div>
          <div class="settings-row-ctrl">
            <button type="button" class="btn btn-ghost" id="set-shortcuts">快捷键一览</button>
            <button type="button" class="btn btn-ghost" id="set-about">关于</button>
          </div>
        </div>
      </section>
    </div>`;

  const body = m.bodyEl;

  // 分段选择（主题 / 删除方式）
  body.querySelectorAll('.seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-val]');
      if (!btn) return;
      const key = seg.dataset.seg;
      const val = btn.dataset.val;
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === btn));
      updateConfig({ [key]: val });
      if (key === 'deleteMode') {
        const note = body.querySelector('#set-delete-note');
        if (note) {
          note.textContent =
            val === 'permanent' ? '删除将直接移除文件，无法从回收站恢复，请谨慎使用' : '删除的文件会进入系统回收站，可在需要时找回';
        }
      }
    });
  });

  // 字体
  const fontSel = body.querySelector('#set-font');
  fontSel.addEventListener('change', () => updateConfig({ editorFont: fontSel.value }));

  // 滑块
  const bindRange = (inputSel, valSel, key, fmt) => {
    const input = body.querySelector(inputSel);
    const out = body.querySelector(valSel);
    if (!input) return;
    input.addEventListener('input', () => {
      const val = Number(input.value);
      out.textContent = fmt(val);
      state.config[key] = val;
      applyConfigToDom();
    });
    input.addEventListener('change', () => {
      const val = Number(input.value);
      updateConfig({ [key]: val });
    });
  };
  bindRange('#set-size', '#set-size-val', 'editorFontSize', (v) => `${v} px`);
  bindRange('#set-lh', '#set-lh-val', 'editorLineHeight', (v) => v.toFixed(2));
  bindRange('#set-width', '#set-width-val', 'editorWidth', (v) => `${v} px`);

  // 背景图设置
  const bgPreview = body.querySelector('#set-bg-preview');
  const bgChooseBtn = body.querySelector('#set-bg-choose');
  const bgRemoveBtn = body.querySelector('#set-bg-remove');
  const bgMaskInput = body.querySelector('#set-bg-mask');
  const bgMaskVal = body.querySelector('#set-bg-mask-val');
  const refreshBgUI = () => {
    const url = backgroundUrl(state.config.backgroundImage);
    if (bgPreview) {
      bgPreview.classList.toggle('is-on', Boolean(url));
      bgPreview.innerHTML = url
        ? `<img src="${esc(url)}" alt="背景图预览" draggable="false">`
        : `<span class="settings-bg-empty">${icon('image', 22)}<span>尚未设置背景图</span></span>`;
    }
    if (bgChooseBtn) bgChooseBtn.textContent = url ? '更换图片…' : '选择图片…';
    if (bgRemoveBtn) bgRemoveBtn.disabled = !url;
    if (bgMaskInput) bgMaskInput.disabled = !url;
  };
  if (bgChooseBtn) {
    bgChooseBtn.addEventListener('click', async () => {
      bgChooseBtn.disabled = true;
      try {
        const res = await api.background.choose();
        if (res && !res.canceled && res.name) {
          state.config.backgroundImage = res.name;
          applyConfigToDom();
          refreshBgUI();
          toast('已应用背景图', 'success', 1800);
        }
      } catch (e) {
        toast(`设置背景图失败：${(e && e.message) || '未知错误'}`, 'error', 3400);
      } finally {
        bgChooseBtn.disabled = false;
      }
    });
  }
  if (bgRemoveBtn) {
    bgRemoveBtn.addEventListener('click', async () => {
      bgRemoveBtn.disabled = true;
      try {
        await api.background.clear();
        state.config.backgroundImage = null;
        applyConfigToDom();
        refreshBgUI();
        toast('已移除背景图', 'info', 1600);
      } catch (e) {
        refreshBgUI();
        toast(`移除背景图失败：${(e && e.message) || '未知错误'}`, 'error', 3000);
      }
    });
  }
  if (bgMaskInput) {
    bgMaskInput.addEventListener('input', () => {
      const val = clamp(Number(bgMaskInput.value) || 0, 0, 90);
      if (bgMaskVal) bgMaskVal.textContent = `${val}%`;
      state.config.backgroundMask = val;
      applyConfigToDom();
    });
    bgMaskInput.addEventListener('change', () => {
      const val = clamp(Number(bgMaskInput.value) || 0, 0, 90);
      updateConfig({ backgroundMask: val });
    });
  }

  // 开关与下拉
  const autoSave = body.querySelector('#set-autosave');
  const delaySel = body.querySelector('#set-delay');
  autoSave.addEventListener('change', () => {
    updateConfig({ autoSave: autoSave.checked });
    delaySel.disabled = !autoSave.checked;
    if (autoSave.checked && state.doc && state.doc.dirty) scheduleAutoSave();
  });
  delaySel.addEventListener('change', () => {
    updateConfig({ autoSaveDelay: Number(delaySel.value) });
    if (state.doc && state.doc.dirty) scheduleAutoSave();
  });
  const linesSw = body.querySelector('#set-lines');
  linesSw.addEventListener('change', () => {
    updateConfig({ codeLineNumbers: linesSw.checked });
    editor.applyCodePrefs();
  });
  const wrapSw = body.querySelector('#set-wrap');
  wrapSw.addEventListener('change', () => {
    updateConfig({ codeWrap: wrapSw.checked });
    editor.applyCodePrefs();
  });

  // 操作按钮
  body.querySelector('#set-open-folder').addEventListener('click', () => openExplorer(''));
  body.querySelector('#set-switch-ws').addEventListener('click', () => {
    m.close(null);
    setTimeout(() => switchWorkspace(), 60);
  });
  body.querySelector('#set-backup').addEventListener('click', () => {
    m.close(null);
    setTimeout(() => backupWorkspace(), 60);
  });
  body.querySelector('#set-restore').addEventListener('click', () => {
    m.close(null);
    setTimeout(() => restoreWorkspace(), 60);
  });
  body.querySelector('#set-shortcuts').addEventListener('click', () => openShortcuts());
  body.querySelector('#set-about').addEventListener('click', () => openAbout());

  if (hasWs) {
    api.workspace
      .stats()
      .then((s) => {
        const host = body.querySelector('#set-stats');
        if (!host || !m.el.isConnected) return;
        host.innerHTML = `
          <div class="settings-stat"><b>${s.docs}</b><span>篇文档</span></div>
          <div class="settings-stat"><b>${s.groups}</b><span>个分组</span></div>
          <div class="settings-stat"><b>${s.assets}</b><span>张图片</span></div>
          <div class="settings-stat"><b>${esc(formatBytes(s.totalBytes))}</b><span>占用空间</span></div>`;
      })
      .catch(() => {});
  }

  addButtons(m.footerEl, [{ label: '完成', variant: 'primary', id: 'settings-done', onClick: () => m.close(true) }]);
  return m.closed;
}

/* ============================== 快捷键一览与关于 ============================== */

const SHORTCUT_GROUPS = [
  {
    title: '文件与工作区',
    items: [
      ['新建文档', 'Ctrl N'],
      ['新建分组', 'Ctrl Shift N'],
      ['保存文档', 'Ctrl S'],
      ['重命名当前文档', 'F2'],
      ['搜索文档', 'Ctrl F'],
      ['导出为 Markdown', 'Ctrl Shift E'],
      ['设置', 'Ctrl ,'],
      ['快捷键一览', 'Ctrl /']
    ]
  },
  {
    title: '段落格式',
    items: [
      ['转换为正文', 'Ctrl Alt 0'],
      ['标题 1 / 2 / 3', 'Ctrl Alt 1–3'],
      ['标题 4 / 5 / 6', 'Ctrl Alt 4–6'],
      ['引用', 'Ctrl Shift Q'],
      ['代码块', 'Ctrl Alt C'],
      ['无序列表', 'Ctrl Shift 8'],
      ['有序列表', 'Ctrl Shift 7'],
      ['任务列表', 'Ctrl Shift 9'],
      ['插入图片', 'Ctrl Shift I'],
      ['插入表格', 'Ctrl Shift T']
    ]
  },
  {
    title: '行内样式',
    items: [
      ['加粗', 'Ctrl B'],
      ['斜体', 'Ctrl I'],
      ['下划线', 'Ctrl U'],
      ['删除线', 'Ctrl Shift X'],
      ['行内代码', 'Ctrl E'],
      ['插入链接', 'Ctrl K']
    ]
  },
  {
    title: '编辑与视图',
    items: [
      ['撤销', 'Ctrl Z'],
      ['重做', 'Ctrl Y'],
      ['全选当前块', 'Ctrl A'],
      ['复制整篇文档', 'Ctrl Shift C'],
      ['切换侧边栏', 'Ctrl \\'],
      ['切换大纲', 'Ctrl Shift \\'],
      ['退出代码块', 'Ctrl Enter'],
      ['代码块缩进 / 反缩进', 'Tab / Shift Tab'],
      ['表格跳到下一格', 'Tab'],
      ['打开块菜单', '/']
    ]
  }
];

function openShortcuts() {
  const m = openModal({ title: '快捷键一览', width: 660 });
  m.bodyEl.innerHTML = `<div class="shortcut-grid">${SHORTCUT_GROUPS.map(
    (g) =>
      `<div class="shortcut-group-title">${esc(g.title)}</div>${g.items
        .map(
          ([name, keys]) =>
            `<div class="shortcut-row"><span class="shortcut-name">${esc(name)}</span><span class="shortcut-keys">${keys
              .split(' ')
              .map((k) => `<kbd>${esc(k)}</kbd>`)
              .join('')}</span></div>`
        )
        .join('')}`
  ).join('')}</div>
  <div class="settings-note" style="margin-top:14px">在空段落行首输入 <kbd>#</kbd>、<kbd>##</kbd>、<kbd>&gt;</kbd>、<kbd>-</kbd>、<kbd>1.</kbd>、<kbd>[]</kbd> 或 <kbd>\`\`\`</kbd> 后跟空格，可快速转换为对应块；macOS 上请用 Cmd 代替 Ctrl。</div>`;
  addButtons(m.footerEl, [{ label: '知道了', variant: 'primary', id: 'shortcuts-ok', onClick: () => m.close(true) }]);
  return m.closed;
}

function openAbout() {
  const m = openModal({ title: '关于文档舱', width: 460 });
  const v = state.meta.versions || {};
  const plat = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[state.meta.platform] || state.meta.platform || '未知';
  m.bodyEl.innerHTML = `
    <div class="about">
      <div class="about-logo">${LOGO_SVG}</div>
      <div class="about-name">文档舱 DocDeck</div>
      <div class="about-ver">版本 v${esc(state.meta.version || '1.0.0')}</div>
      <div class="about-desc">一款本地优先的桌面文档管理与写作工具。文档以通用的 Markdown 文件保存在你选择的文件夹里，支持块级编辑、语法高亮、图片管理与 Markdown / HTML / PDF 导出，全程离线可用。</div>
      <div class="about-meta">
        <span>运行平台<b>${esc(plat)}</b></span>
        <span>Electron<b>${esc(v.electron || '-')}</b></span>
        <span>Chromium<b>${esc(v.chrome || '-')}</b></span>
        <span>Node.js<b>${esc(v.node || '-')}</b></span>
        <span>界面语言<b>简体中文</b></span>
        <span>资源协议<b>app://docdeck</b></span>
      </div>
      <div class="about-foot">数据完全保存在本地 · 不收集任何使用信息<br>© 2026 DocDeck</div>
    </div>`;
  addButtons(m.footerEl, [{ label: '关闭', variant: 'primary', id: 'about-ok', onClick: () => m.close(true) }]);
  return m.closed;
}

/* ============================== 菜单动作分发 ============================== */

const DOC_REQUIRED = new Set([
  'save',
  'export-md',
  'export-html',
  'export-pdf',
  'undo',
  'redo',
  'select-all',
  'rename-doc',
  'fmt-paragraph',
  'fmt-h1',
  'fmt-h2',
  'fmt-h3',
  'fmt-h4',
  'fmt-h5',
  'fmt-h6',
  'fmt-bold',
  'fmt-italic',
  'fmt-underline',
  'fmt-strike',
  'fmt-inline-code',
  'fmt-quote',
  'fmt-codeblock',
  'fmt-ul',
  'fmt-ol',
  'fmt-task',
  'fmt-hr',
  'fmt-image',
  'fmt-table',
  'insert-link',
  'copy-all'
]);

const MENU_HANDLERS = {
  'new-doc': () => createDoc(sidebar ? sidebar.currentGroupForCreate() : ''),
  'new-group': () => createGroup(sidebar ? sidebar.currentGroupForCreate() : ''),
  save: () => {
    if (state.doc && !state.doc.dirty) {
      toast('文档已是最新，无需保存', 'info', 1400);
      return;
    }
    return saveCurrentDoc();
  },
  'export-md': () => exportDoc('md'),
  'export-html': () => exportDoc('html'),
  'export-pdf': () => exportDoc('pdf'),
  'switch-workspace': () => switchWorkspace(),
  'backup-workspace': () => backupWorkspace(),
  settings: () => openSettings(),
  undo: () => {
    editor.undo();
    if (state.doc) scheduleOutlineRefresh();
  },
  redo: () => {
    editor.redo();
    if (state.doc) scheduleOutlineRefresh();
  },
  'select-all': () => editor.selectAll(),
  'copy-all': () => copyAllDocument(),
  'insert-link': () => editor.openLinkDialog({ mode: 'insert' }),
  search: () => {
    if (state.workspace) sidebar.focusSearch();
    else toast('请先选择存储文件夹', 'info', 1800);
  },
  'rename-doc': () => {
    if (state.doc) renameNode({ type: 'doc', rel: state.doc.rel, name: state.doc.name });
  },
  'toggle-sidebar': () => updateConfig({ sidebarCollapsed: !state.config.sidebarCollapsed }),
  'toggle-outline': () => {
    updateConfig({ outlineOpen: !state.config.outlineOpen });
    renderOutline();
  },
  'theme-light': () => updateConfig({ theme: 'light' }),
  'theme-dark': () => updateConfig({ theme: 'dark' }),
  'theme-system': () => updateConfig({ theme: 'system' }),
  shortcuts: () => openShortcuts(),
  'open-workspace-folder': () => {
    if (state.workspace) openExplorer('');
    else toast('请先选择存储文件夹', 'info', 1800);
  },
  about: () => openAbout()
};

function onMenuAction(payload) {
  const id = payload && payload.id;
  if (!id) return;
  try {
    if (DOC_REQUIRED.has(id) && !state.doc) {
      toast('请先打开或新建一篇文档', 'info', 1800);
      return;
    }
    if (id.startsWith('fmt-')) {
      const kind = id.slice(4);
      if (kind === 'bold' || kind === 'italic' || kind === 'underline' || kind === 'strike') {
        editor.toggleInline(kind);
      } else if (kind === 'inline-code') {
        editor.toggleInline('code');
      } else {
        const map = {
          paragraph: 'paragraph',
          quote: 'quote',
          codeblock: 'code',
          ul: 'ul',
          ol: 'ol',
          task: 'task',
          hr: 'hr',
          image: 'image',
          table: 'table'
        };
        const cmd = map[kind] || (/^h[1-6]$/.test(kind) ? kind : null);
        if (cmd) editor.setBlockType(cmd);
      }
      return;
    }
    const fn = MENU_HANDLERS[id];
    if (fn) fn();
  } catch (e) {
    console.error('[docdeck] 菜单动作执行失败：', e);
    toast('操作失败，请重试', 'error');
  }
}

/* ============================== 应用事件 ============================== */

async function onCloseRequest() {
  if (state.closing) return;
  const d = state.doc;
  if (!d || !d.dirty) {
    api.app.closeResponse('close');
    return;
  }
  state.closing = true;
  try {
    const decision = await askUnsaved({
      title: '退出文档舱',
      message: `“${d.name}”有尚未保存的修改，是否在退出前保存？`
    });
    if (decision === 'cancel') return;
    if (decision === 'save') {
      const ok = await saveCurrentDoc({ silent: true });
      if (!ok) {
        toast('保存失败，已取消退出', 'error', 3200);
        return;
      }
    } else if (decision === 'discard') {
      try {
        await api.drafts.clear(d.rel);
      } catch (e) { /* ignore */ }
    }
    api.app.closeResponse('close');
  } finally {
    state.closing = false;
  }
}

const onFsChangedDebounced = debounce(async () => {
  if (!state.workspace) return;
  await refreshWorkspace({ silent: true });
}, 300);

function onFsChanged() {
  onFsChangedDebounced();
}

function onExternalChange(payload) {
  const rel = payload && payload.rel;
  const d = state.doc;
  if (!d || !rel || d.rel !== rel) return;
  if (d.external === 'deleted') return;
  d.external = 'changed';
  renderBanner();
  toast('检测到文件被外部修改，请选择重新加载或保留当前内容', 'warn', 3600);
}

function onExternalDeleted(payload) {
  const rel = payload && payload.rel;
  const d = state.doc;
  if (!d || !rel || d.rel !== rel) return;
  d.external = 'deleted';
  renderBanner();
  toast('当前文档已在应用外部被删除', 'error', 3600);
}

/* ============================== 草稿恢复 ============================== */

async function checkDrafts(drafts) {
  if (!Array.isArray(drafts) || !drafts.length) return;
  const list = drafts.filter((dr) => dr && dr.rel && typeof dr.content === 'string');
  for (const dr of list.slice(0, 3)) {
    const existing = state.doc && state.doc.rel === dr.rel;
    if (existing && !state.doc.dirty && editor.getMarkdown() === dr.content) {
      api.drafts.clear(dr.rel).catch(() => {});
      continue;
    }
    const when = dr.updatedAt ? formatDateTime(dr.updatedAt) : '未知时间';
    const stats = countStats(dr.content);
    const ok = await showConfirm({
      title: '发现未保存的草稿',
      message: `“${docNameOf(dr.rel)}”在 ${when} 有一次未保存的编辑（约 ${stats.words} 字），是否恢复？`,
      details: existing
        ? '该草稿来自上次异常退出时的自动暂存，恢复后可继续编辑；选择“恢复草稿”会替换当前编辑区内容，选择“暂不恢复”会保留草稿到下次启动。'
        : `对应文档：${dr.rel}\n恢复后将打开该文档并填入草稿内容；“暂不恢复”会保留草稿到下次启动。`,
      confirmText: '恢复草稿',
      cancelText: '暂不恢复'
    });
    if (!ok) continue;
    if (!state.doc || state.doc.rel !== dr.rel) {
      const opened = await openDoc(dr.rel, { skipConfirm: true });
      if (!opened) {
        toast('无法恢复草稿：对应的文档可能已被移动或删除', 'error', 3600);
        try {
          await api.drafts.clear(dr.rel);
        } catch (e) { /* ignore */ }
        continue;
      }
    }
    editor.setContent(dr.content);
    markDocDirty();
    toast('已恢复草稿，请检查内容后保存', 'success', 2800);
  }
}

/* ============================== 界面初始化 ============================== */

function initSidebar() {
  sidebar = new Sidebar({
    rootEl: $('#sidebar'),
    ctx: {
      getConfig,
      actions: {
        onNewDoc: (parentRel) => createDoc(parentRel || ''),
        onNewGroup: (parentRel) => createGroup(parentRel || ''),
        onOpenDoc: (rel) => openDoc(rel),
        onOpenSettings: () => openSettings(),
        onOpenExplorer: (rel) => openExplorer(rel || ''),
        onSwitchWorkspace: () => switchWorkspace(),
        onRename: (node) => renameNode(node),
        onMoveRequest: (node) => moveNodeFlow(node),
        onDuplicateDoc: (node) => duplicateDoc(node),
        onReveal: (node) => revealNode(node),
        onExportDoc: (node, format) => exportDoc(format, node),
        onDelete: (node) => deleteNode(node),
        onSearch: (query) => api.docs.search(query),
        onDropMove: async (rel, target) => {
          const res = await api.nodes.move(rel, target || '');
          handleDocRelocated(rel, res.rel);
          await refreshWorkspace({ silent: true });
          toast(`已移动到${target ? `“${target.replace(/\//g, ' / ')}”` : '根目录'}`, 'success', 1800);
        },
        setExpanded: (rel, open) => onSetExpanded(rel, open)
      }
    }
  });
}

function initEditor() {
  editor = new BlockEditor({
    mount: $('#editor-mount'),
    scrollEl: $('#editor-scroll'),
    ctx: {
      api,
      getConfig,
      updateConfig: (patch) => updateConfig(patch),
      previewImage: ({ src, alt }) => openLightbox({ src, alt })
    },
    onChange: handleEditorChange
  });
  const tbHost = $('#md-toolbar');
  if (tbHost) mdToolbar = new EditorToolbar({ host: tbHost, editor });
}

async function copyAllDocument() {
  if (!state.doc) {
    toast('请先打开或新建一篇文档', 'info', 1800);
    return;
  }
  try {
    const res = await copyWholeDocument(editor);
    toast(`已复制整篇文档（${res.blocks} 个内容块，约 ${res.chars} 字符）`, 'success', 2200);
  } catch (e) {
    toast((e && e.message) || '复制失败，请重试', 'error', 3000);
  }
}

function loadHighlightLib() {
  if (globalThis.hljs) return;
  const s = document.createElement('script');
  s.src = 'vendor/highlight.min.js';
  s.async = true;
  s.onload = () => {
    try {
      if (editor && typeof editor.refreshCodeHighlights === 'function') editor.refreshCodeHighlights();
    } catch (e) {
      console.error('[docdeck] 代码高亮刷新失败：', e);
    }
  };
  s.onerror = () => console.warn('[docdeck] 代码高亮库加载失败，代码块将以纯文本显示');
  document.head.appendChild(s);
}

function bindStaticUI() {
  $('#btn-toggle-sidebar').innerHTML = icon('panelLeft', 17);
  $('#btn-save').innerHTML = `${icon('save', 15)}<span class="save-label">保存</span>`;
  $('#btn-export').innerHTML = `${icon('download', 15)}<span>导出</span>`;
  $('#btn-more').innerHTML = icon('more', 17);
  $('#status-outline-toggle').innerHTML = `${icon('panelRight', 13)}<span>大纲</span>`;

  $('#btn-toggle-sidebar').addEventListener('click', () => {
    updateConfig({ sidebarCollapsed: !state.config.sidebarCollapsed });
  });
  $('#btn-save').addEventListener('click', () => {
    if (!state.doc) return;
    saveCurrentDoc();
  });
  $('#btn-export').addEventListener('click', async (e) => {
    const anchor = e.currentTarget;
    const rect = anchor.getBoundingClientRect();
    const fmt = await openPopupMenu({
      x: rect.left,
      y: rect.bottom + 6,
      minWidth: 200,
      items: [
        { id: 'md', label: '导出为 Markdown', icon: 'download', hint: '.md' },
        { id: 'html', label: '导出为 HTML', icon: 'download', hint: '.html' },
        { id: 'pdf', label: '导出为 PDF', icon: 'download', hint: '.pdf' }
      ]
    });
    if (fmt) exportDoc(fmt);
  });
  $('#btn-theme').addEventListener('click', async (e) => {
    const anchor = e.currentTarget;
    const rect = anchor.getBoundingClientRect();
    const cur = state.config.theme;
    const pick = await openPopupMenu({
      x: rect.left,
      y: rect.bottom + 6,
      minWidth: 168,
      items: [
        { id: 'light', label: '浅色', icon: 'sun', hint: cur === 'light' ? '当前' : '' },
        { id: 'dark', label: '深色', icon: 'moon', hint: cur === 'dark' ? '当前' : '' },
        { id: 'system', label: '跟随系统', icon: 'monitor', hint: cur === 'system' ? '当前' : '' }
      ]
    });
    if (pick) updateConfig({ theme: pick });
  });
  $('#btn-more').addEventListener('click', async (e) => {
    if (!state.doc) return;
    const anchor = e.currentTarget;
    const rect = anchor.getBoundingClientRect();
    const pick = await openPopupMenu({
      x: rect.left,
      y: rect.bottom + 6,
      minWidth: 190,
      items: [
        { id: 'rename', label: '重命名…', icon: 'pencil', hint: 'F2' },
        { id: 'duplicate', label: '创建副本', icon: 'copy' },
        { id: 'reveal', label: '在文件夹中显示', icon: 'external' },
        { separator: true },
        { id: 'delete', label: '删除文档…', icon: 'trash', danger: true }
      ]
    });
    if (!pick || !state.doc) return;
    const node = { type: 'doc', rel: state.doc.rel, name: state.doc.name };
    if (pick === 'rename') renameNode(node);
    else if (pick === 'duplicate') duplicateDoc(node);
    else if (pick === 'reveal') revealNode(node);
    else if (pick === 'delete') deleteNode(node);
  });
  $('#status-outline-toggle').addEventListener('click', () => {
    updateConfig({ outlineOpen: !state.config.outlineOpen });
    renderOutline();
  });

  // 大纲点击跳转
  $('#outline').addEventListener('click', (e) => {
    const btn = e.target.closest('.outline-item');
    if (!btn) return;
    state.activeHeading = btn.dataset.id;
    $('#outline')
      .querySelectorAll('.outline-item')
      .forEach((b) => b.classList.toggle('is-active', b === btn));
    editor.scrollToBlock(btn.dataset.id);
  });

  // 编辑区滚动 → 大纲高亮
  let scrollRaf = 0;
  $('#editor-scroll').addEventListener(
    'scroll',
    () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        syncOutlineActive();
      });
    },
    { passive: true }
  );

  // 侧栏宽度拖拽
  const resizer = $('#resizer-left');
  let dragging = false;
  let startX = 0;
  let startW = 0;
  const onMove = (e) => {
    if (!dragging) return;
    const w = clamp(startW + (e.clientX - startX), 210, 460);
    state.dragWidth = w;
    document.documentElement.style.setProperty('--sidebar-width', `${w}px`);
  };
  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing');
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (state.dragWidth != null) {
      const w = Math.round(state.dragWidth);
      state.dragWidth = null;
      updateConfig({ sidebarWidth: w });
    }
  };
  resizer.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || state.config.sidebarCollapsed) return;
    e.preventDefault();
    dragging = true;
    startX = e.clientX;
    startW = $('#sidebar').getBoundingClientRect().width || 280;
    resizer.classList.add('is-dragging');
    document.body.classList.add('is-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  resizer.addEventListener('dblclick', () => {
    state.dragWidth = null;
    updateConfig({ sidebarWidth: 280 });
  });

  // 跟随系统主题变化
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMq = () => {
      if (state.config && state.config.theme === 'system') {
        document.documentElement.dataset.theme = resolvedTheme();
        const bg = resolvedTheme() === 'dark' ? '#17181c' : '#ffffff';
        void bg;
      }
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
    else if (typeof mq.addListener === 'function') mq.addListener(onMq);
  } catch (e) { /* ignore */ }

  window.addEventListener('error', (e) => {
    console.error('[docdeck] 渲染进程异常：', e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('[docdeck] 未处理的 Promise 异常：', (e.reason && e.reason.stack) || e.reason);
  });
}

/* ============================== 启动 ============================== */

function showFatal(message) {
  const view = $('#overlay-view');
  if (!view) return;
  view.hidden = false;
  if ($('#main-doc')) $('#main-doc').hidden = true;
  view.innerHTML = `<div class="empty-card"><div class="empty-ico">${LOGO_SVG}</div><h2>启动失败</h2><p class="empty-desc">${esc(message || '未知错误')}</p></div>`;
}

async function init() {
  bindStaticUI();

  let boot;
  const bootT0 = perfNow();
  try {
    boot = await api.app.bootstrap();
  } catch (e) {
    showFatal(`无法连接到应用主进程：${(e && e.message) || e}`);
    window.__docdeckBootError = String((e && e.stack) || e);
    return;
  }
  const bootstrapMs = Math.round(perfNow() - bootT0);

  state.meta = {
    version: boot.version || '1.0.0',
    platform: boot.platform || '',
    versions: boot.versions || {},
    paths: boot.paths || {}
  };
  window.__docdeckVersion = state.meta.version;
  state.config = boot.config || {};
  if (!state.config.expanded || typeof state.config.expanded !== 'object') state.config.expanded = {};
  state.initialDrafts = Array.isArray(boot.drafts) ? boot.drafts : [];

  applyConfigToDom();
  initSidebar();
  initEditor();

  api.app.onMenuAction(onMenuAction);
  api.app.onCloseRequest(onCloseRequest);
  api.app.onFsChanged(onFsChanged);
  api.app.onExternalChange(onExternalChange);
  api.app.onExternalDeleted(onExternalDeleted);

  const bootWs = boot.workspace;
  if (bootWs && !bootWs.missing && !bootWs.error && bootWs.root) {
    await enterWorkspace(bootWs, { initial: true, lastDoc: state.config.lastDoc || null });
    if (state.workspace) await checkDrafts(state.initialDrafts);
    if (boot.workspaceError) toast(boot.workspaceError, 'warn', 4200);
  } else {
    state.workspace = null;
    sidebar.setWorkspace(null);
    updateStatusWorkspace();
    let msg = '';
    if (bootWs && bootWs.missing && bootWs.root) {
      msg = `上次使用的存储文件夹不可用：${bootWs.root}${bootWs.error ? `（${bootWs.error}）` : ''}。请重新选择存储文件夹。`;
    } else if (boot.workspaceError) {
      msg = boot.workspaceError;
    }
    renderDocChrome();
    showOnboarding(msg);
  }

  if (new URLSearchParams(location.search).has('smoke')) {
    window.__docdeckTest = {
      state,
      get editor() {
        return editor;
      },
      get sidebar() {
        return sidebar;
      },
      get toolbar() {
        return mdToolbar;
      },
      copyAllDocument,
      backgroundUrl,
      updateConfig,
      applyConfigToDom,
      openWorkspaceAt,
      openDoc,
      saveCurrentDoc,
      exportDoc,
      deleteNode,
      renameNode,
      createDoc,
      createGroup,
      moveNodeFlow,
      refreshWorkspace,
      renderOutline,
      updateCounts,
      checkDrafts,
      reloadOpenDocFromDisk,
      openSettings,
      openShortcuts,
      openAbout,
      getMarkdown: () => editor.getMarkdown()
    };
  }

  window.__docdeckReady = true;
  if (PERF_ON) {
    console.log(`[perf] renderer interactive +${Math.round(perfNow() - RENDER_T0)}ms (bootstrap ${bootstrapMs}ms)`);
  }
  // 启动完成后再异步加载语法高亮库，避免阻塞首屏
  setTimeout(loadHighlightLib, 60);
}

init().catch((e) => {
  console.error('[docdeck] 初始化失败：', e);
  window.__docdeckBootError = String((e && e.stack) || e);
  showFatal((e && e.message) || String(e));
});
