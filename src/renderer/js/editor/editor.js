/**
 * 块级富文本编辑器
 *  - 数据模型：blocks（见 lib/markdown.js），DOM 由 renderAll 根据模型生成
 *  - 文本块 / 列表项 / 表格单元格为 contenteditable
 *  - 代码块为 textarea + 高亮层叠加
 *  - 所有结构变化通过 endStructure() 统一重渲染并记录历史
 */
import {
  parseMarkdown,
  serializeBlocks,
  sanitizeInlineHtml,
  normalizeLang,
  htmlToPlainText,
  blocksToPlainText,
  normalizeColor,
  DEFAULT_HEADING_HL,
  HEADING_ALIGNS,
  normalizeHeadingProps,
  contrastText,
  validateLinkUrl,
  normalizeIndent,
  MAX_INDENT
} from '../lib/markdown.js';
import { assetUrl, escapeHtml, deepClone } from '../lib/dom.js';
import { icon } from '../icons.js';
import { toast, openModal, addButtons } from '../dialogs.js';
import { highlightCode, buildLangOptions } from './code.js';
import {
  textLength,
  getOffsets,
  placeCaretOffset,
  selectAllIn,
  textBeforeCaret,
  getCaretRect,
  hydrateInline,
  dehydrateInline,
  splitAtCaret,
  insertHtmlAtCaret,
  isImageFile,
  rangeFromOffsets,
  textInOffsets,
  lineStartOffsets
} from './caret.js';

let idSeq = 0;
function newId(prefix = 'b') {
  idSeq += 1;
  return `${prefix}${Date.now().toString(36).slice(-4)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

const BLOCK_COMMANDS = [
  { id: 'paragraph', label: '正文', desc: '普通段落文本', icon: 'fileText', keys: 'zhengwen paragraph text p' },
  { id: 'heading', label: '标题', desc: '可设置对齐方式与行高亮颜色', icon: 'heading', keys: 'biaoti heading title h' },
  { id: 'h1', label: '标题 1', desc: '文档大标题', icon: 'heading', keys: 'h1 biaoti title' },
  { id: 'h2', label: '标题 2', desc: '章节标题', icon: 'heading', keys: 'h2 biaoti title' },
  { id: 'h3', label: '标题 3', desc: '小节标题', icon: 'heading', keys: 'h3 biaoti title' },
  { id: 'link', label: '链接', desc: '插入可点击跳转的链接', icon: 'link', keys: 'lianjie link url chaolianjie' },
  { id: 'quote', label: '引用', desc: '引用一段文字或格言', icon: 'quote', keys: 'yinyong quote blockquote' },
  { id: 'code', label: '代码块', desc: '带语言选择与语法高亮', icon: 'code', keys: 'daima code' },
  { id: 'image', label: '图片', desc: '从本地选择图片插入', icon: 'image', keys: 'tupian image img picture' },
  { id: 'ul', label: '无序列表', desc: '圆点列表', icon: 'list', keys: 'wuxu bullet list ul' },
  { id: 'ol', label: '有序列表', desc: '带编号的列表', icon: 'listOrdered', keys: 'youxu ordered ol number' },
  { id: 'task', label: '任务列表', desc: '可勾选的待办事项', icon: 'checkSquare', keys: 'renwu task todo checkbox' },
  { id: 'table', label: '表格', desc: '插入一个 3 列的表格', icon: 'table', keys: 'biaoge table' },
  { id: 'hr', label: '分割线', desc: '一条水平分隔线', icon: 'minus', keys: 'fengexian hr divider' }
];

const HEADING_HL_COLORS = ['#fff3b0', '#dbeafe', '#dcfce7', '#fee2e2', '#ede9fe', '#fce7f3'];

function escapeAttr(str) {
  return escapeHtml(str == null ? '' : str).replace(/'/g, '&#39;');
}

function isEmptyHtml(html) {
  return String(html || '').replace(/<br\s*\/?>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;|\u00a0/g, ' ').trim() === '';
}

function htmlTextLength(html) {
  const d = document.createElement('div');
  d.innerHTML = hydrateInline(html || '');
  return textLength(d);
}

function normalizeWidth(w) {
  const n = parseInt(w, 10);
  if (Number.isFinite(n)) return `${Math.min(100, Math.max(20, n))}%`;
  return '100%';
}

export class BlockEditor {
  constructor({ mount, scrollEl, ctx, onChange }) {
    this.mount = mount;
    this.scrollEl = scrollEl || mount.closest('.editor-scroll') || mount.parentElement;
    this.ctx = ctx;
    this.onChange = onChange || (() => {});
    this.blocks = [];
    this.selectedId = null;
    this.activeId = null;
    this.history = [];
    this.hIndex = -1;
    this._historyTimer = null;
    this._composing = false;
    this._panel = null;
    this._linkPopover = null;
    this._linkPopoverAnchor = null;
    this.preview = false;
    this._bind();
    this.blocks = [this.makeParagraph()];
    this.renderAll();
    this.resetHistory();
  }

  /* ============================== 基础工具 ============================== */

  makeParagraph(html = '') {
    return { id: newId('b'), type: 'paragraph', html };
  }

  normalizeBlocks(blocks) {
    return (blocks || []).map((b) => this.normalizeBlock(b));
  }

  normalizeBlock(b) {
    if (!b || !b.type) return this.makeParagraph('');
    b.id = b.id || newId('b');
    switch (b.type) {
      case 'paragraph':
        b.html = sanitizeInlineHtml(b.html || '');
        if (normalizeIndent(b.indent)) b.indent = normalizeIndent(b.indent);
        else delete b.indent;
        break;
      case 'heading':
        b.level = Math.min(6, Math.max(1, parseInt(b.level, 10) || 1));
        b.html = sanitizeInlineHtml(b.html || '');
        normalizeHeadingProps(b);
        break;
      case 'quote':
        b.children = (b.children && b.children.length ? b.children : [{ type: 'paragraph', html: '' }])
          .map((c) => this.normalizeBlock(c))
          .filter((c) => c.type === 'paragraph' || c.type === 'quote');
        if (!b.children.length) b.children = [this.makeParagraph('')];
        break;
      case 'code':
        b.lang = normalizeLang(b.lang);
        if (typeof b.code !== 'string') b.code = '';
        break;
      case 'image':
        b.src = b.src || '';
        b.alt = b.alt || '';
        b.width = normalizeWidth(b.width);
        b.align = ['left', 'center', 'right'].includes(b.align) ? b.align : 'center';
        break;
      case 'list': {
        b.ordered = Boolean(b.ordered);
        const items = b.items && b.items.length ? b.items : [{ html: '', checked: null }];
        b.items = items.map((it) => {
          const item = {
            id: it.id || newId('li'),
            html: sanitizeInlineHtml(it.html || ''),
            checked: it.checked === true ? true : it.checked === false ? false : null
          };
          const ind = normalizeIndent(it.indent);
          if (ind) item.indent = ind;
          return item;
        });
        break;
      }
      case 'table': {
        b.headers = (b.headers && b.headers.length ? b.headers : ['列 1', '列 2', '列 3']).map((h) => sanitizeInlineHtml(h || ''));
        const cols = b.headers.length;
        b.rows = (b.rows || []).map((r) => {
          const c = (r || []).slice(0, cols).map((x) => sanitizeInlineHtml(x || ''));
          while (c.length < cols) c.push('');
          return c;
        });
        break;
      }
      case 'hr':
        break;
      default:
        return this.makeParagraph('');
    }
    return b;
  }

  setContent(markdown) {
    let parsed = [];
    try {
      parsed = parseMarkdown(String(markdown == null ? '' : markdown));
    } catch (e) {
      parsed = [{ type: 'paragraph', html: escapeHtml(String(markdown || '')).replace(/\n/g, '<br>') }];
    }
    this.blocks = parsed.length ? this.normalizeBlocks(parsed) : [this.makeParagraph()];
    this.selectedId = null;
    this.activeId = null;
    if (this.preview) this.setPreview(false);
    this.renderAll();
    this.resetHistory();
  }

  /* ============================== 编辑 / 预览形态 ============================== */

  isPreview() {
    return this.preview === true;
  }

  /** 切换编辑 / 预览（只读）形态：预览下不可编辑、隐藏图片等块的悬浮操作栏 */
  setPreview(on) {
    const next = Boolean(on);
    if (next === this.preview) return;
    if (next) {
      this.flushActive();
      this.flushHistoryCommit();
      this.closeLinkPopover();
      this.closeBlockPanel();
      const ae = document.activeElement;
      if (ae && this.mount.contains(ae) && typeof ae.blur === 'function') ae.blur();
      this.selectedId = null;
      this.mount.querySelectorAll('.blk.is-selected').forEach((el) => el.classList.remove('is-selected'));
    }
    this.preview = next;
    this.mount.classList.toggle('is-preview', next);
    this._applyPreviewDom();
    try {
      document.dispatchEvent(new CustomEvent('docdeck:previewchange', { detail: { preview: next } }));
    } catch (e) {
      /* ignore */
    }
  }

  /** 将只读状态同步到编辑区内所有可编辑节点 */
  _applyPreviewDom() {
    const on = this.preview === true;
    this.mount.querySelectorAll('.blk-editable, .list-text').forEach((el) => {
      el.contentEditable = on ? 'false' : 'true';
    });
    this.mount.querySelectorAll('.blk-table th, .blk-table td').forEach((el) => {
      el.contentEditable = on ? 'false' : 'true';
    });
    this.mount.querySelectorAll('textarea.code-input').forEach((ta) => {
      ta.readOnly = on;
      ta.tabIndex = on ? -1 : 0;
    });
    this.mount.querySelectorAll('select[data-lang-select]').forEach((sel) => {
      sel.disabled = on;
    });
  }

  getBlocks() {
    this.flushActive();
    return this.blocks;
  }

  getMarkdown() {
    this.flushActive();
    return serializeBlocks(this.blocks);
  }

  isEmpty() {
    return this.blocks.length === 0 || (this.blocks.length === 1 && this.blocks[0].type === 'paragraph' && isEmptyHtml(this.blocks[0].html));
  }

  locateBlock(id, blocks = this.blocks, parentQuote = null) {
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (b.id === id) return { block: b, arr: blocks, index: i, parentQuote };
      if (b.type === 'quote') {
        const hit = this.locateBlock(id, b.children, b);
        if (hit) return hit;
      }
    }
    return null;
  }

  findListItem(itemId) {
    for (let bi = 0; bi < this.blocks.length; bi += 1) {
      const b = this.blocks[bi];
      if (b.type === 'list') {
        const index = b.items.findIndex((it) => it.id === itemId);
        if (index >= 0) return { block: b, item: b.items[index], index, blockIndex: bi };
      }
    }
    return null;
  }

  topQuoteOf(quote) {
    let cur = quote;
    for (let guard = 0; guard < 20; guard += 1) {
      const loc = this.locateBlock(cur.id);
      if (!loc || !loc.parentQuote) return cur;
      cur = loc.parentQuote;
    }
    return cur;
  }

  findUnitEl(id) {
    if (!id) return null;
    const sel = window.CSS && CSS.escape ? CSS.escape(id) : id;
    return this.mount.querySelector(`[data-unit][data-id="${sel}"]`);
  }

  activeEditable() {
    const ae = document.activeElement;
    if (!ae || !this.mount.contains(ae)) return null;
    if (ae.dataset && ae.dataset.unit && ae.tagName !== 'TEXTAREA') return ae;
    return null;
  }

  activeUnit() {
    const ae = document.activeElement;
    if (!ae || !this.mount.contains(ae) || !ae.dataset || !ae.dataset.unit) return null;
    return ae;
  }

  syncFromDom(el, unit) {
    if (!el || !el.dataset) return;
    if (unit === 'code' || el.tagName === 'TEXTAREA') {
      const loc = this.locateBlock(el.dataset.id);
      if (loc && loc.block.type === 'code') loc.block.code = el.value;
      return;
    }
    if (unit === 'text') {
      const loc = this.locateBlock(el.dataset.id);
      if (loc) loc.block.html = dehydrateInline(el.innerHTML);
      return;
    }
    if (unit === 'list-item') {
      const f = this.findListItem(el.dataset.id);
      if (f) f.item.html = dehydrateInline(el.innerHTML);
      return;
    }
    if (unit === 'cell') {
      this.syncCellFromDom(el);
    }
  }

  syncCellFromDom(el) {
    const tableId = el.dataset.table;
    const row = parseInt(el.dataset.row, 10);
    const col = parseInt(el.dataset.col, 10);
    const loc = this.locateBlock(tableId);
    if (!loc || loc.block.type !== 'table') return;
    const tb = loc.block;
    const html = dehydrateInline(el.innerHTML || '');
    if (row === -1) {
      if (col >= 0 && col < tb.headers.length) tb.headers[col] = html;
    } else if (tb.rows[row] && col >= 0 && col < tb.rows[row].length) {
      tb.rows[row][col] = html;
    }
  }

  flushActive() {
    const el = this.activeUnit();
    if (el) this.syncFromDom(el, el.dataset.unit);
  }

  notifyChange() {
    this.onChange();
  }

  /* ============================== 渲染 ============================== */

  renderAll(opts = {}) {
    this.closeLinkPopover();
    const frag = document.createDocumentFragment();
    for (const b of this.blocks) frag.appendChild(this.renderBlock(b));
    this.mount.replaceChildren(frag);
    if (this.selectedId) this.setSelected(this.selectedId, false);
    if (opts.select) this.setSelected(opts.select, true);
    if (this.preview) this._applyPreviewDom();
    if (opts.focus) this.applyFocus(opts.focus);
  }

  renderBlock(b) {
    switch (b.type) {
      case 'heading':
        return this.renderTextBlock(b, 'h', b.level);
      case 'quote':
        return this.renderQuoteBlock(b);
      case 'code':
        return this.renderCodeBlock(b);
      case 'image':
        return this.renderImageBlock(b);
      case 'hr':
        return this.renderHrBlock(b);
      case 'list':
        return this.renderListBlock(b);
      case 'table':
        return this.renderTableBlock(b);
      case 'paragraph':
      default:
        return this.renderTextBlock(b, 'p');
    }
  }

  renderTextBlock(b, kind, level) {
    const wrap = document.createElement('div');
    wrap.className = `blk blk-text ${kind === 'h' ? 'blk-heading' : 'blk-p'}`;
    wrap.dataset.id = b.id;
    wrap.dataset.type = b.type || 'paragraph';
    if (kind === 'h') {
      wrap.dataset.level = String(level || 1);
      const align = HEADING_ALIGNS.includes(b.align) ? b.align : 'left';
      wrap.dataset.align = align;
      if (b.highlight === true) {
        const hlColor = normalizeColor(b.highlightColor) || DEFAULT_HEADING_HL;
        wrap.classList.add('is-hl');
        wrap.dataset.hl = '1';
        wrap.style.setProperty('--heading-hl', hlColor);
        wrap.style.setProperty('--heading-hl-fg', contrastText(hlColor));
      } else {
        wrap.dataset.hl = '0';
      }
    } else {
      const ind = normalizeIndent(b.indent);
      if (ind) {
        wrap.dataset.indent = String(ind);
        wrap.style.marginLeft = `${ind * 2}em`;
      }
    }
    const gutter = document.createElement('div');
    gutter.className = 'blk-gutter';
    gutter.innerHTML = `<button type="button" class="gutter-btn" data-gutter="1" tabindex="-1" title="插入内容" aria-label="打开块菜单">${icon('plus', 14)}</button>`;
    const ed = document.createElement('div');
    ed.className = 'blk-editable';
    ed.contentEditable = 'true';
    ed.spellcheck = false;
    ed.dataset.unit = 'text';
    ed.dataset.id = b.id;
    if (kind === 'p') ed.setAttribute('data-placeholder', '输入文字，或按 / 插入标题、代码块、图片…');
    ed.innerHTML = hydrateInline(b.html || '');
    wrap.append(gutter, ed);
    return wrap;
  }

  renderQuoteBlock(b) {
    const el = document.createElement('div');
    el.className = 'blk blk-quote';
    el.dataset.id = b.id;
    el.dataset.type = 'quote';
    const inner = document.createElement('div');
    inner.className = 'quote-inner';
    for (const c of b.children) inner.appendChild(this.renderBlock(c));
    el.appendChild(inner);
    return el;
  }

  lineNumbersText(count) {
    const arr = [];
    for (let i = 1; i <= Math.max(1, count); i += 1) arr.push(String(i));
    return arr.join('\n');
  }

  renderListBlock(b) {
    const isTask = b.items.some((it) => it.checked !== null);
    const wrap = document.createElement('div');
    wrap.className = 'blk blk-list';
    wrap.dataset.id = b.id;
    wrap.dataset.type = 'list';
    wrap.dataset.ordered = b.ordered ? '1' : '0';
    wrap.dataset.task = isTask ? '1' : '0';
    const list = document.createElement('div');
    list.className = 'list-items';
    b.items.forEach((it, idx) => {
      const row = document.createElement('div');
      row.className = 'list-item';
      row.dataset.itemId = it.id;
      const ind = normalizeIndent(it.indent);
      if (ind) {
        row.dataset.indent = String(ind);
        row.style.marginLeft = `${ind * 1.6}em`;
      }
      if (isTask && it.checked === true) row.classList.add('is-checked');
      const marker = document.createElement('div');
      marker.className = 'list-marker';
      if (isTask) {
        const checked = it.checked === true;
        marker.innerHTML = `<button type="button" class="task-check${checked ? ' is-checked' : ''}" data-task-toggle="${it.id}" role="checkbox" aria-checked="${checked}" title="切换完成状态"><span class="task-check-mark"></span></button>`;
      } else if (b.ordered) {
        marker.innerHTML = `<span class="list-num">${idx + 1}.</span>`;
      } else {
        marker.innerHTML = '<span class="list-dot"></span>';
      }
      const ed = document.createElement('div');
      ed.className = 'list-text';
      ed.contentEditable = 'true';
      ed.spellcheck = false;
      ed.dataset.unit = 'list-item';
      ed.dataset.id = it.id;
      ed.setAttribute('data-placeholder', '列表项');
      ed.innerHTML = hydrateInline(it.html || '');
      row.append(marker, ed);
      list.appendChild(row);
    });
    wrap.appendChild(list);
    return wrap;
  }

  renderCodeBlock(b) {
    const cfg = this.ctx.getConfig();
    const wrap = document.createElement('div');
    wrap.className = 'blk blk-code';
    wrap.dataset.id = b.id;
    wrap.dataset.type = 'code';
    wrap.dataset.wrap = cfg.codeWrap ? 'true' : 'false';

    const head = document.createElement('div');
    head.className = 'code-head';
    head.innerHTML = `<div class="code-head-left">
        <span class="code-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <select class="code-lang" data-lang-select title="选择代码语言" aria-label="代码语言">${buildLangOptions(b.lang)}</select>
      </div>
      <div class="code-actions">
        <button type="button" class="code-btn" data-code-action="copy" title="复制全部代码">${icon('copy', 13)}<span>复制</span></button>
        <button type="button" class="code-btn${cfg.codeLineNumbers ? ' is-on' : ''}" data-code-action="lines" title="显示 / 隐藏行号">行号</button>
        <button type="button" class="code-btn${cfg.codeWrap ? ' is-on' : ''}" data-code-action="wrap" title="自动换行">换行</button>
        <button type="button" class="code-btn code-btn-danger" data-code-action="delete" title="删除代码块" aria-label="删除代码块">${icon('trash', 13)}</button>
      </div>`;

    const body = document.createElement('div');
    body.className = 'code-body';
    const gutter = document.createElement('div');
    gutter.className = 'code-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    gutter.textContent = this.lineNumbersText(b.code ? b.code.split('\n').length : 1);
    gutter.hidden = !cfg.codeLineNumbers || cfg.codeWrap;

    const area = document.createElement('div');
    area.className = 'code-area';
    const pre = document.createElement('pre');
    pre.className = 'code-hl';
    pre.setAttribute('aria-hidden', 'true');
    const codeEl = document.createElement('code');
    codeEl.className = 'hljs';
    this.fillCodeElement(codeEl, b);
    pre.appendChild(codeEl);

    const ta = document.createElement('textarea');
    ta.className = 'code-input';
    ta.dataset.unit = 'code';
    ta.dataset.id = b.id;
    ta.spellcheck = false;
    ta.wrap = cfg.codeWrap ? 'soft' : 'off';
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('autocorrect', 'off');
    ta.setAttribute('aria-label', '代码内容');
    ta.value = b.code;
    ta.rows = 1;

    area.append(pre, ta);
    body.append(gutter, area);
    wrap.append(head, body);
    return wrap;
  }

  fillCodeElement(codeEl, block) {
    const hl = highlightCode(block.code, block.lang);
    let content = hl || '';
    if (block.code === '') content = '\u200b';
    else if (block.code.endsWith('\n')) content += ' ';
    codeEl.innerHTML = content;
  }

  renderImageBlock(b) {
    const fig = document.createElement('figure');
    fig.className = 'blk blk-image';
    fig.dataset.id = b.id;
    fig.dataset.type = 'image';
    fig.dataset.align = b.align;
    fig.tabIndex = 0;
    fig.setAttribute('aria-label', `图片：${b.alt || b.src}`);
    const width = normalizeWidth(b.width);
    const url = assetUrl(b.src);
    fig.innerHTML = `
      <div class="img-frame" style="width:${width}">
        <img src="${escapeHtml(url)}" alt="${escapeHtml(b.alt || '')}" draggable="false">
        <div class="img-missing">${icon('imageOff', 26)}<span>图片加载失败<br><small>${escapeHtml(b.src || '')}</small></span></div>
      </div>
      <div class="img-toolbar" role="toolbar" aria-label="图片设置">
        <div class="img-tool-group" title="显示宽度">
          ${[40, 60, 80, 100]
            .map(
              (w) =>
                `<button type="button" class="img-tool${width === `${w}%` ? ' is-active' : ''}" data-img-width="${w}">${w}%</button>`
            )
            .join('')}
        </div>
        <span class="img-tool-sep"></span>
        <div class="img-tool-group" title="对齐方式">
          <button type="button" class="img-tool${b.align === 'left' ? ' is-active' : ''}" data-img-align="left">左对齐</button>
          <button type="button" class="img-tool${b.align === 'center' ? ' is-active' : ''}" data-img-align="center">居中</button>
          <button type="button" class="img-tool${b.align === 'right' ? ' is-active' : ''}" data-img-align="right">右对齐</button>
        </div>
        <span class="img-tool-sep"></span>
        <div class="img-tool-group">
          <button type="button" class="img-tool" data-img-action="replace">替换</button>
          <button type="button" class="img-tool" data-img-action="preview">查看大图</button>
          <button type="button" class="img-tool img-tool-danger" data-img-action="delete">删除</button>
        </div>
      </div>`;
    if (this.selectedId === b.id) fig.classList.add('is-selected');
    return fig;
  }

  renderHrBlock(b) {
    const el = document.createElement('div');
    el.className = 'blk blk-hr';
    el.dataset.id = b.id;
    el.dataset.type = 'hr';
    el.tabIndex = 0;
    el.setAttribute('role', 'separator');
    el.setAttribute('aria-label', '分割线');
    el.innerHTML = `<div class="hr-line"></div><button type="button" class="hr-remove" data-hr-remove title="删除分割线" tabindex="-1">${icon('x', 12)}</button>`;
    if (this.selectedId === b.id) el.classList.add('is-selected');
    return el;
  }

  makeCell(cellEl, tableId, row, col, html) {
    cellEl.contentEditable = 'true';
    cellEl.spellcheck = false;
    cellEl.dataset.unit = 'cell';
    cellEl.dataset.table = tableId;
    cellEl.dataset.row = String(row);
    cellEl.dataset.col = String(col);
    if (row === -1) cellEl.setAttribute('data-placeholder', '表头');
    cellEl.innerHTML = hydrateInline(html || '');
  }

  renderTableBlock(b) {
    const wrap = document.createElement('div');
    wrap.className = 'blk blk-table';
    wrap.dataset.id = b.id;
    wrap.dataset.type = 'table';
    wrap.innerHTML = `<div class="table-toolbar">
        <span class="table-toolbar-label">${icon('table', 13)} 表格</span>
        <button type="button" data-table-action="add-row">+ 行</button>
        <button type="button" data-table-action="add-col">+ 列</button>
        <button type="button" data-table-action="del-row">− 行</button>
        <button type="button" data-table-action="del-col">− 列</button>
        <button type="button" data-table-action="delete" class="is-danger">删除表格</button>
      </div>`;
    const tableWrap = document.createElement('div');
    tableWrap.className = 'table-wrap';
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const trh = document.createElement('tr');
    b.headers.forEach((h, ci) => {
      const th = document.createElement('th');
      this.makeCell(th, b.id, -1, ci, h);
      trh.appendChild(th);
    });
    thead.appendChild(trh);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    b.rows.forEach((row, ri) => {
      const tr = document.createElement('tr');
      row.forEach((c, ci) => {
        const td = document.createElement('td');
        this.makeCell(td, b.id, ri, ci, c);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    wrap.appendChild(tableWrap);
    return wrap;
  }

  /* ============================== 焦点与选中 ============================== */

  setSelected(id, focusFigure = false) {
    this.selectedId = id || null;
    this.mount.querySelectorAll('.blk.is-selected').forEach((el) => el.classList.remove('is-selected'));
    if (!id) return;
    const sel = window.CSS && CSS.escape ? CSS.escape(id) : id;
    const el = this.mount.querySelector(`.blk[data-id="${sel}"]`);
    if (el) {
      el.classList.add('is-selected');
      if (focusFigure && typeof el.focus === 'function') el.focus({ preventScroll: true });
    }
  }

  scrollIntoViewEl(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch (e) { /* ignore */ }
  }

  applyFocus(target) {
    if (!target) return;
    if (target.select) {
      this.setSelected(target.select, true);
      const sel = window.CSS && CSS.escape ? CSS.escape(target.select) : target.select;
      const el = this.mount.querySelector(`.blk[data-id="${sel}"]`);
      if (el) this.scrollIntoViewEl(el);
      return;
    }
    let el = null;
    if (target.cell) {
      el = this.mount.querySelector(
        `[data-unit="cell"][data-table="${CSS.escape(target.cell.table)}"][data-row="${target.cell.row}"][data-col="${target.cell.col}"]`
      );
    } else if (target.id) {
      el = this.findUnitEl(target.id);
    }
    if (!el) {
      if (target.id) {
        const sel = CSS.escape(target.id);
        const blk = this.mount.querySelector(`.blk[data-id="${sel}"]`);
        if (blk && target.id) {
          // 目标可能是代码块等暂未找到的元素
          const inner = blk.querySelector('[data-unit]');
          if (inner) el = inner;
        }
      }
      if (!el) return;
    }
    if (el.tagName === 'TEXTAREA') {
      el.focus({ preventScroll: true });
      let p;
      if (typeof target.pos === 'number') p = target.pos;
      else if (target.pos === 'start' || target.pos === 'code-start') p = 0;
      else p = el.value.length;
      p = Math.max(0, Math.min(el.value.length, p));
      el.setSelectionRange(p, p);
      this.scrollIntoViewEl(el);
      return;
    }
    if (target.pos === 'select') selectAllIn(el);
    else {
      const pos = typeof target.pos === 'number' ? target.pos : target.pos === 'end' ? 'end' : 'start';
      placeCaretOffset(el, pos, { preventScroll: true });
    }
    this.scrollIntoViewEl(el);
  }

  focus() {
    if (!this.blocks.length) this.blocks = [this.makeParagraph()];
    const first = this.defaultFocusForBlock(this.blocks[0], 'end');
    if (first) this.applyFocus(first);
    else this.renderAll();
  }

  selectAll() {
    const ae = document.activeElement;
    if (ae && ae.tagName === 'TEXTAREA' && ae.dataset && ae.dataset.unit === 'code') {
      ae.focus();
      ae.select();
      return;
    }
    if (ae && this.mount.contains(ae) && ae.isContentEditable) {
      selectAllIn(ae);
      return;
    }
    const first = this.mount.querySelector('[data-unit="text"], [data-unit="list-item"], [data-unit="cell"]');
    if (first) selectAllIn(first);
  }

  defaultFocusForBlock(block, pos = 'start') {
    if (!block) return null;
    if (block.type === 'paragraph' || block.type === 'heading') return { id: block.id, pos };
    if (block.type === 'list') {
      const item = pos === 'start' ? block.items[0] : block.items[block.items.length - 1];
      return item ? { id: item.id, pos } : null;
    }
    if (block.type === 'quote') {
      const child = pos === 'start' ? block.children[0] : block.children[block.children.length - 1];
      return child ? this.defaultFocusForBlock(child, pos) : null;
    }
    if (block.type === 'code') return { id: block.id, pos: pos === 'start' ? 'code-start' : 'code-end' };
    if (block.type === 'table') {
      const row = pos === 'start' ? -1 : Math.max(-1, block.rows.length - 1);
      const col = pos === 'start' ? 0 : block.headers.length - 1;
      return { cell: { table: block.id, row, col }, pos };
    }
    return { select: block.id };
  }

  focusableList() {
    return [...this.mount.querySelectorAll('[data-unit], .blk-image, .blk-hr')].filter((el) => {
      if (el.dataset.unit === 'cell') return false; // 表格单元格通过方向键在表格内移动
      if (el.closest('.blk-code') && !el.matches('textarea')) return false;
      return true;
    });
  }

  focusAdjacent(el, dir, pos) {
    const list = this.focusableList();
    const idx = list.indexOf(el);
    if (idx < 0) return false;
    const next = list[idx + dir];
    if (!next) return false;
    if (next.classList.contains('blk-image') || next.classList.contains('blk-hr')) {
      this.setSelected(next.dataset.id, true);
      return true;
    }
    if (next.tagName === 'TEXTAREA') {
      next.focus({ preventScroll: true });
      const p = pos === 'start' ? 0 : next.value.length;
      next.setSelectionRange(p, p);
      this.scrollIntoViewEl(next);
      return true;
    }
    placeCaretOffset(next, pos === 'start' ? 'start' : 'end', { preventScroll: true });
    this.scrollIntoViewEl(next);
    return true;
  }

  /* ============================== 历史记录 ============================== */

  snapshot() {
    return { blocks: deepClone(this.blocks), caret: this.captureCaret() };
  }

  captureCaret() {
    const ae = document.activeElement;
    if (ae && this.mount.contains(ae) && ae.dataset) {
      const unit = ae.dataset.unit;
      if (unit === 'code') return { kind: 'code', id: ae.dataset.id, start: ae.selectionStart, end: ae.selectionEnd };
      if (unit === 'text' || unit === 'list-item') {
        const offs = getOffsets(ae);
        if (offs) return { kind: 'text', id: ae.dataset.id, offset: offs.start };
      }
      if (unit === 'cell') {
        const offs = getOffsets(ae);
        if (offs) return { kind: 'cell', table: ae.dataset.table, row: parseInt(ae.dataset.row, 10), col: parseInt(ae.dataset.col, 10), offset: offs.start };
      }
    }
    if (this.selectedId) return { kind: 'select', id: this.selectedId };
    return null;
  }

  caretToFocus(c) {
    if (!c) return null;
    if (c.kind === 'select') return { select: c.id };
    if (c.kind === 'code') return { id: c.id, pos: c.start };
    if (c.kind === 'cell') return { cell: { table: c.table, row: c.row, col: c.col }, pos: c.offset };
    return { id: c.id, pos: c.offset };
  }

  resetHistory() {
    clearTimeout(this._historyTimer);
    this._historyTimer = null;
    this.history = [this.snapshot()];
    this.hIndex = 0;
  }

  pushSnapshot(snap) {
    this.history = this.history.slice(0, this.hIndex + 1);
    this.history.push(snap);
    if (this.history.length > 200) this.history.shift();
    this.hIndex = this.history.length - 1;
  }

  scheduleHistoryCommit() {
    clearTimeout(this._historyTimer);
    this._historyTimer = setTimeout(() => {
      this._historyTimer = null;
      this.commitTypingHistory();
    }, 650);
  }

  commitTypingHistory() {
    if (!this.history.length) {
      this.resetHistory();
      return;
    }
    const snap = this.snapshot();
    const last = this.history[this.hIndex];
    if (last && JSON.stringify(last.blocks) === JSON.stringify(snap.blocks)) {
      last.caret = snap.caret;
      return;
    }
    this.pushSnapshot(snap);
  }

  flushHistoryCommit() {
    if (this._historyTimer) {
      clearTimeout(this._historyTimer);
      this._historyTimer = null;
    }
    this.commitTypingHistory();
  }

  pushHistory() {
    const snap = this.snapshot();
    const last = this.history[this.hIndex];
    if (last && JSON.stringify(last.blocks) === JSON.stringify(snap.blocks)) {
      last.caret = snap.caret;
      return;
    }
    this.pushSnapshot(snap);
  }

  undo() {
    this.flushHistoryCommit();
    if (this.hIndex <= 0) return;
    this.hIndex -= 1;
    this.applyHistorySnapshot(this.history[this.hIndex]);
  }

  redo() {
    this.flushHistoryCommit();
    if (this.hIndex >= this.history.length - 1) return;
    this.hIndex += 1;
    this.applyHistorySnapshot(this.history[this.hIndex]);
  }

  applyHistorySnapshot(snap) {
    this.blocks = deepClone(snap.blocks);
    this.selectedId = null;
    const target = this.caretToFocus(snap.caret);
    this.renderAll({ focus: target });
    this.notifyChange();
  }

  beginStructure() {
    this.flushHistoryCommit();
  }

  endStructure({ notify = true, focus = null, select = null } = {}) {
    this.renderAll({ focus, select });
    this.pushHistory();
    if (notify) this.notifyChange();
  }

  /* ============================== 事件绑定 ============================== */

  _bind() {
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onInput = this._onInput.bind(this);
    this._onClick = this._onClick.bind(this);
    this._onDblClick = this._onDblClick.bind(this);
    this._onChange = this._onChange.bind(this);
    this._onPaste = this._onPaste.bind(this);
    this._onFocusIn = this._onFocusIn.bind(this);
    this._onCompositionStart = () => { this._composing = true; };
    this._onCompositionEnd = () => { this._composing = false; this.afterUserEdit(); };
    this._onScroll = (e) => {
      const t = e.target;
      if (t && t.dataset && t.dataset.unit === 'code') {
        const pre = t.closest('.code-area') && t.closest('.code-area').querySelector('.code-hl');
        if (pre) pre.scrollLeft = t.scrollLeft;
      }
    };
    this._onError = (e) => {
      const t = e.target;
      if (t && t.tagName === 'IMG') {
        const fig = t.closest('.blk-image');
        if (fig) fig.classList.add('is-error');
      }
    };
    this._onLoad = (e) => {
      const t = e.target;
      if (t && t.tagName === 'IMG') {
        const fig = t.closest('.blk-image');
        if (fig) fig.classList.remove('is-error');
      }
    };
    this._onDragOver = (e) => {
      if (this.preview) return;
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        this.mount.classList.add('is-dragover');
      }
    };
    this._onDragLeave = (e) => {
      if (!this.mount.contains(e.relatedTarget)) this.mount.classList.remove('is-dragover');
    };
    this._onDrop = (e) => {
      this.mount.classList.remove('is-dragover');
      if (this.preview) return;
      if (!e.dataTransfer) return;
      const files = [...(e.dataTransfer.files || [])];
      if (!files.length) return;
      e.preventDefault();
      // 以落点所在块作为插入锚点
      try {
        const targetEl = document.elementFromPoint(e.clientX, e.clientY);
        const blk = targetEl && targetEl.closest ? targetEl.closest('.blk') : null;
        if (blk && blk.dataset.id && this.mount.contains(blk)) {
          this.activeId = blk.dataset.id;
        }
      } catch (err) { /* ignore */ }
      if (files.some(isImageFile)) {
        this.handleImageFiles(files);
      } else {
        toast('仅支持拖入图片文件', 'info');
      }
    };

    this.mount.addEventListener('keydown', this._onKeyDown);
    this.mount.addEventListener('input', this._onInput);
    this.mount.addEventListener('click', this._onClick);
    this.mount.addEventListener('dblclick', this._onDblClick);
    this.mount.addEventListener('change', this._onChange);
    this.mount.addEventListener('paste', this._onPaste);
    this.mount.addEventListener('focusin', this._onFocusIn);
    this.mount.addEventListener('compositionstart', this._onCompositionStart);
    this.mount.addEventListener('compositionend', this._onCompositionEnd);
    this.mount.addEventListener('scroll', this._onScroll, true);
    this.mount.addEventListener('error', this._onError, true);
    this.mount.addEventListener('load', this._onLoad, true);
    this.mount.addEventListener('dragover', this._onDragOver);
    this.mount.addEventListener('dragleave', this._onDragLeave);
    this.mount.addEventListener('drop', this._onDrop);

    // 点击外部清理选中 / 关闭浮层
    this._onDocMouseDown = (e) => {
      if (this._linkPopover && !this._linkPopover.contains(e.target)) {
        if (!(e.target.closest && e.target.closest('a[href]') && this.mount.contains(e.target))) {
          this.closeLinkPopover();
        }
      }
      if (!this.mount.contains(e.target)) {
        if (this.selectedId) this.setSelected(null);
      }
      if (this._panel && !this._panel.contains(e.target) && !e.target.closest('.blk-gutter')) {
        this.closeBlockPanel();
      }
    };
    document.addEventListener('mousedown', this._onDocMouseDown, true);
  }

  _onFocusIn(e) {
    const t = e.target;
    if (t && t.dataset && t.dataset.id && t.dataset.unit !== 'cell') {
      this.activeId = t.dataset.id;
    } else if (t && t.dataset && t.dataset.unit === 'cell') {
      this.activeId = t.dataset.table;
    }
    if (this.selectedId) {
      const figure = t.closest && t.closest('.blk-image, .blk-hr');
      if (!figure) this.setSelected(null);
    }
  }

  afterUserEdit() {
    this.notifyChange();
    this.scheduleHistoryCommit();
  }

  /* ============================== 输入与变更 ============================== */

  _onInput(e) {
    if (this.preview) return;
    const t = e.target;
    const unit = t && t.dataset ? t.dataset.unit : null;
    if (!unit) return;
    if (unit === 'code') {
      this.syncCodeFromTextarea(t);
      this.afterUserEdit();
      return;
    }
    if (unit === 'text') {
      if ((t.innerHTML === '<br>' || t.innerHTML === '<div><br></div>') && !this._composing) {
        t.innerHTML = '';
        placeCaretOffset(t, 0, { preventScroll: true });
      }
      const loc = this.locateBlock(t.dataset.id);
      if (loc) loc.block.html = dehydrateInline(t.innerHTML);
      this.afterUserEdit();
      return;
    }
    if (unit === 'list-item') {
      if (t.innerHTML === '<br>' && !this._composing) {
        t.innerHTML = '';
        placeCaretOffset(t, 0, { preventScroll: true });
      }
      const f = this.findListItem(t.dataset.id);
      if (f) f.item.html = dehydrateInline(t.innerHTML);
      this.afterUserEdit();
      return;
    }
    if (unit === 'cell') {
      this.syncCellFromDom(t);
      this.afterUserEdit();
    }
  }

  syncCodeFromTextarea(ta) {
    const loc = this.locateBlock(ta.dataset.id);
    if (!loc || loc.block.type !== 'code') return;
    loc.block.code = ta.value;
    const wrap = ta.closest('.blk-code');
    if (wrap) {
      const codeEl = wrap.querySelector('.code-hl code');
      if (codeEl) this.fillCodeElement(codeEl, loc.block);
      const lines = ta.value ? ta.value.split('\n').length : 1;
      const gutter = wrap.querySelector('.code-gutter');
      if (gutter) gutter.textContent = this.lineNumbersText(lines);
    }
  }

  _onChange(e) {
    if (this.preview) return;
    const t = e.target;
    if (t && t.matches && t.matches('select[data-lang-select]')) {
      const wrap = t.closest('.blk-code');
      if (!wrap) return;
      const loc = this.locateBlock(wrap.dataset.id);
      if (!loc || loc.block.type !== 'code') return;
      const scroller = this.scrollEl;
      const keepTop = scroller ? scroller.scrollTop : 0;
      const keepLeft = scroller ? scroller.scrollLeft : 0;
      this.beginStructure();
      loc.block.lang = t.value;
      const codeEl = wrap.querySelector('.code-hl code');
      if (codeEl) this.fillCodeElement(codeEl, loc.block);
      // 仅更新代码内容与历史记录，不重建整个文档 DOM，保持当前滚动位置不变
      this.pushHistory();
      this.notifyChange();
      const ta = wrap.querySelector('.code-input');
      if (ta) ta.focus({ preventScroll: true });
      if (scroller) {
        scroller.scrollTop = keepTop;
        scroller.scrollLeft = keepLeft;
        requestAnimationFrame(() => {
          if (!scroller.isConnected) return;
          scroller.scrollTop = keepTop;
          scroller.scrollLeft = keepLeft;
        });
      }
    }
  }

  /** 语法高亮库异步加载完成后，重新渲染全部代码块的高亮层 */
  refreshCodeHighlights() {
    this.mount.querySelectorAll('.blk-code').forEach((wrap) => {
      const loc = this.locateBlock(wrap.dataset.id);
      const codeEl = wrap.querySelector('.code-hl code');
      if (loc && loc.block.type === 'code' && codeEl) this.fillCodeElement(codeEl, loc.block);
    });
  }

  applyCodePrefs() {
    const cfg = this.ctx.getConfig();
    this.mount.querySelectorAll('.blk-code').forEach((wrap) => {
      wrap.dataset.wrap = cfg.codeWrap ? 'true' : 'false';
      const gutter = wrap.querySelector('.code-gutter');
      if (gutter) gutter.hidden = !cfg.codeLineNumbers || cfg.codeWrap;
      const ta = wrap.querySelector('.code-input');
      if (ta) ta.wrap = cfg.codeWrap ? 'soft' : 'off';
      const linesBtn = wrap.querySelector('[data-code-action="lines"]');
      if (linesBtn) linesBtn.classList.toggle('is-on', Boolean(cfg.codeLineNumbers));
      const wrapBtn = wrap.querySelector('[data-code-action="wrap"]');
      if (wrapBtn) wrapBtn.classList.toggle('is-on', Boolean(cfg.codeWrap));
    });
  }

  /* ============================== 点击交互 ============================== */

  _onClick(e) {
    const t = e.target;
    if (!t || !t.closest) return;

    // 链接：Ctrl/Cmd+点击直接打开；普通点击弹出链接操作面板
    const link = t.closest('a[href]');
    if (link && this.mount.contains(link)) {
      e.preventDefault();
      const href = link.getAttribute('href') || '';
      if (this.preview || e.ctrlKey || e.metaKey) {
        this.closeLinkPopover();
        this.openExternalLink(href);
      } else {
        this.openLinkPopover(link, href);
      }
      return;
    }

    // 预览（只读）形态下屏蔽所有编辑类点击交互；图片双击放大仍可用
    if (this.preview) return;

    // 任务勾选
    const taskBtn = t.closest('[data-task-toggle]');
    if (taskBtn) {
      const f = this.findListItem(taskBtn.dataset.taskToggle);
      if (!f) return;
      this.beginStructure();
      const checked = !(f.item.checked === true);
      f.item.checked = checked;
      taskBtn.classList.toggle('is-checked', checked);
      taskBtn.setAttribute('aria-checked', String(checked));
      const row = taskBtn.closest('.list-item');
      if (row) row.classList.toggle('is-checked', checked);
      this.endStructure({ notify: true });
      return;
    }

    // 代码块操作
    const codeBtn = t.closest('[data-code-action]');
    if (codeBtn) {
      const wrap = codeBtn.closest('.blk-code');
      if (!wrap) return;
      const loc = this.locateBlock(wrap.dataset.id);
      if (!loc || loc.block.type !== 'code') return;
      const action = codeBtn.dataset.codeAction;
      if (action === 'copy') {
        navigator.clipboard
          .writeText(loc.block.code || '')
          .then(() => toast('已复制代码', 'success', 1600))
          .catch(() => toast('复制失败，请手动选择代码后复制', 'error'));
        return;
      }
      if (action === 'lines') {
        this.ctx.updateConfig({ codeLineNumbers: !this.ctx.getConfig().codeLineNumbers });
        this.applyCodePrefs();
        return;
      }
      if (action === 'wrap') {
        this.ctx.updateConfig({ codeWrap: !this.ctx.getConfig().codeWrap });
        this.applyCodePrefs();
        return;
      }
      if (action === 'delete') {
        this.removeBlockById(wrap.dataset.id);
        return;
      }
      return;
    }

    // 表格操作
    const tableBtn = t.closest('[data-table-action]');
    if (tableBtn) {
      const wrap = tableBtn.closest('.blk-table');
      if (!wrap) return;
      const loc = this.locateBlock(wrap.dataset.id);
      if (!loc || loc.block.type !== 'table') return;
      this.handleTableAction(loc, tableBtn.dataset.tableAction);
      return;
    }

    // 图片操作
    const imgBtn = t.closest('[data-img-width], [data-img-align], [data-img-action]');
    if (imgBtn) {
      const fig = imgBtn.closest('.blk-image');
      if (!fig) return;
      const loc = this.locateBlock(fig.dataset.id);
      if (!loc || loc.block.type !== 'image') return;
      this.handleImageAction(loc, imgBtn);
      return;
    }

    // 分割线删除
    const hrRemove = t.closest('[data-hr-remove]');
    if (hrRemove) {
      const hr = hrRemove.closest('.blk-hr');
      if (hr) this.removeBlockById(hr.dataset.id);
      return;
    }

    // 块左侧 + 按钮
    const gutterBtn = t.closest('[data-gutter]');
    if (gutterBtn) {
      const blk = gutterBtn.closest('.blk');
      if (blk && blk.dataset.id) {
        e.preventDefault();
        const rect = gutterBtn.getBoundingClientRect();
        this.openBlockPanel({ x: rect.left, y: rect.bottom + 6, targetId: blk.dataset.id, withSearch: true, restoreFocusTo: null });
      }
      return;
    }

    // 选中图片 / 分割线
    const imgBlk = t.closest('.blk-image');
    if (imgBlk) {
      this.setSelected(imgBlk.dataset.id, false);
      return;
    }
    const hrBlk = t.closest('.blk-hr');
    if (hrBlk) {
      this.setSelected(hrBlk.dataset.id, false);
      hrBlk.focus({ preventScroll: true });
      return;
    }
    if (this.selectedId) this.setSelected(null);
  }

  _onDblClick(e) {
    const link = e.target.closest && e.target.closest('a[href]');
    if (link && this.mount.contains(link)) {
      e.preventDefault();
      this.closeLinkPopover();
      this.openExternalLink(link.getAttribute('href') || '');
      return;
    }
    const img = e.target.closest && e.target.closest('.blk-image img');
    if (img) {
      const fig = img.closest('.blk-image');
      const loc = fig ? this.locateBlock(fig.dataset.id) : null;
      if (loc && loc.block.type === 'image' && this.ctx.previewImage) {
        this.ctx.previewImage({ src: assetUrl(loc.block.src), alt: loc.block.alt || '' });
      }
    }
  }

  async handleImageAction(loc, btn) {
    const b = loc.block;
    if (btn.dataset.imgWidth) {
      const w = parseInt(btn.dataset.imgWidth, 10);
      this.beginStructure();
      b.width = `${w}%`;
      this.endStructure({ notify: true, select: b.id });
      return;
    }
    if (btn.dataset.imgAlign) {
      this.beginStructure();
      b.align = btn.dataset.imgAlign;
      this.endStructure({ notify: true, select: b.id });
      return;
    }
    const action = btn.dataset.imgAction;
    if (action === 'delete') {
      this.removeBlockById(b.id);
      return;
    }
    if (action === 'preview') {
      if (this.ctx.previewImage) this.ctx.previewImage({ src: assetUrl(b.src), alt: b.alt || '' });
      return;
    }
    if (action === 'replace') {
      try {
        const res = await this.ctx.api.assets.choose();
        if (!res || res.canceled) return;
        this.beginStructure();
        b.src = res.rel;
        if (!b.alt) b.alt = (res.name || '').replace(/\.[^.]+$/, '');
        this.endStructure({ notify: true, select: b.id });
      } catch (err) {
        toast(err.message || '替换图片失败', 'error');
      }
    }
  }

  handleTableAction(loc, action) {
    const tb = loc.block;
    this.beginStructure();
    if (action === 'add-row') {
      tb.rows.push(tb.headers.map(() => ''));
      this.endStructure({ notify: true, focus: { cell: { table: tb.id, row: tb.rows.length - 1, col: 0 }, pos: 'end' } });
      return;
    }
    if (action === 'del-row') {
      if (!tb.rows.length) {
        this.endStructure({ notify: false, focus: { cell: { table: tb.id, row: -1, col: 0 }, pos: 'end' } });
        return;
      }
      tb.rows.pop();
      this.endStructure({ notify: true, focus: { cell: { table: tb.id, row: Math.max(-1, tb.rows.length - 1), col: 0 }, pos: 'start' } });
      return;
    }
    if (action === 'add-col') {
      tb.headers.push('');
      tb.rows.forEach((r) => r.push(''));
      this.endStructure({ notify: true, focus: { cell: { table: tb.id, row: -1, col: tb.headers.length - 1 }, pos: 'end' } });
      return;
    }
    if (action === 'del-col') {
      if (tb.headers.length > 1) {
        tb.headers.pop();
        tb.rows.forEach((r) => r.pop());
      }
      this.endStructure({ notify: true, focus: { cell: { table: tb.id, row: -1, col: 0 }, pos: 'end' } });
      return;
    }
    if (action === 'delete') {
      loc.arr.splice(loc.index, 1);
      if (loc.arr === this.blocks && this.blocks.length === 0) this.blocks.push(this.makeParagraph());
      let focus = null;
      const next = this.blocks[Math.min(loc.index, this.blocks.length - 1)];
      if (next) focus = this.defaultFocusForBlock(next, 'start');
      this.endStructure({ notify: true, focus });
    }
  }

  /* ============================== 键盘处理 ============================== */

  _onKeyDown(e) {
    if (this.preview) return;
    if (e.isComposing || this._composing) return;
    const t = e.target;
    if (!t) return;
    const unit = t.dataset ? t.dataset.unit : null;
    if (unit === 'code') {
      this.handleCodeKeyDown(e, t);
      return;
    }
    if (unit === 'text' || unit === 'list-item' || unit === 'cell') {
      this.handleRichKeyDown(e, t, unit);
      return;
    }
    if (t.classList && (t.classList.contains('blk-image') || t.classList.contains('blk-hr'))) {
      this.handleBlockKeyDown(e, t);
    }
  }

  handleBlockKeyDown(e, el) {
    const id = el.dataset.id;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.removeBlockById(id);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const loc = this.locateBlock(id);
      if (!loc) return;
      this.beginStructure();
      const p = this.makeParagraph();
      loc.arr.splice(loc.index + 1, 0, p);
      this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const list = this.focusableList();
      const idx = list.indexOf(el);
      const next = list[idx + (e.key === 'ArrowUp' ? -1 : 1)];
      if (!next) return;
      if (next.classList.contains('blk-image') || next.classList.contains('blk-hr')) {
        this.setSelected(next.dataset.id, true);
      } else if (next.tagName === 'TEXTAREA') {
        next.focus();
        const p = e.key === 'ArrowUp' ? next.value.length : 0;
        next.setSelectionRange(p, p);
      } else {
        placeCaretOffset(next, e.key === 'ArrowUp' ? 'end' : 'start');
      }
      return;
    }
    if (e.key === 'Escape') el.blur();
  }

  handleRichKeyDown(e, el, unit) {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;

    if (mod && !e.altKey) {
      const k = key.toLowerCase();
      if (k === 'a' && !e.shiftKey) {
        e.preventDefault();
        selectAllIn(el);
        return;
      }
      if (k === 'b') {
        e.preventDefault();
        this.toggleInline('bold');
        return;
      }
      if (k === 'i') {
        e.preventDefault();
        this.toggleInline('italic');
        return;
      }
      if (k === 'u') {
        e.preventDefault();
        this.toggleInline('underline');
        return;
      }
      if (k === 'e') {
        e.preventDefault();
        this.toggleInline('code');
        return;
      }
      if (k === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.openLinkDialog({ mode: 'insert' });
        return;
      }
      if (k === 'x' && e.shiftKey) {
        e.preventDefault();
        this.toggleInline('strike');
        return;
      }
    }
    if (mod && e.altKey && /^[0-6]$/.test(key)) {
      e.preventDefault();
      this.setBlockType(key === '0' ? 'paragraph' : `h${key}`);
      return;
    }

    if (key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        this.insertLineBreak(el);
      } else if (mod) {
        this.exitContainer(el, unit);
      } else {
        this.handleEnter(el, unit);
      }
      return;
    }

    if (key === 'Backspace') {
      if (mod || e.altKey) return;
      const offs = getOffsets(el);
      if (!offs || !offs.collapsed || offs.start !== 0) return;
      e.preventDefault();
      this.handleBackspaceAtStart(el, unit);
      return;
    }

    if (key === 'Tab') {
      if (unit === 'cell') {
        e.preventDefault();
        this.moveCellFocus(el, e.shiftKey ? -1 : 1, { createRow: !e.shiftKey });
      }
      return;
    }

    if (key === ' ' && !mod && !e.altKey) {
      if (this.handleSpaceShortcut(el, unit)) e.preventDefault();
      return;
    }

    if (key === '/' && !mod && !e.altKey) {
      if (unit === 'text' && textLength(el) === 0) {
        e.preventDefault();
        const loc = this.locateBlock(el.dataset.id);
        if (loc && loc.block.type === 'paragraph' && !loc.parentQuote) {
          this.openSlashMenu(el);
        }
      }
      return;
    }

    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
      this.handleArrow(e, el);
      return;
    }

    if (key === 'Escape') {
      el.blur();
    }
  }

  handleArrow(e, el) {
    const unit = el.dataset.unit;
    if (unit === 'cell') return;
    const offs = getOffsets(el);
    if (!offs || !offs.collapsed) return;
    const len = textLength(el);
    const key = e.key;
    if ((key === 'ArrowLeft' || key === 'ArrowUp') && offs.start === 0) {
      if (this.focusAdjacent(el, -1, 'end')) e.preventDefault();
    } else if ((key === 'ArrowRight' || key === 'ArrowDown') && offs.end === len) {
      if (this.focusAdjacent(el, 1, 'start')) e.preventDefault();
    }
  }

  insertLineBreak(el) {
    if (!el) return;
    document.execCommand('insertLineBreak');
    this.syncFromDom(el, el.dataset.unit);
    this.afterUserEdit();
  }

  handleSpaceShortcut(el, unit) {
    if (unit !== 'text') return false;
    const loc = this.locateBlock(el.dataset.id);
    if (!loc || loc.block.type !== 'paragraph') return false;
    const offs = getOffsets(el);
    if (!offs || !offs.collapsed) return false;
    const full = (el.textContent || '').replace(/\u00a0/g, ' ');
    const before = textBeforeCaret(el, offs.start);
    if (before !== full) return false; // 只处理光标在行尾的情形
    const rules = [
      [/^(#{1,6})$/, (m) => `h${m[1].length}`],
      [/^>$/, () => 'quote'],
      [/^[-*+]$/, () => 'ul'],
      [/^1\.$/, () => 'ol'],
      [/^\[\]$/, () => 'task'],
      [/^```$/, () => 'code']
    ];
    for (const [re, toCmd] of rules) {
      const m = re.exec(full);
      if (m) {
        this.convertBlock(loc.block.id, toCmd(m), { freshHtml: '' });
        return true;
      }
    }
    return false;
  }

  /* ============================== 回车 / 退格 / 转换 ============================== */

  handleEnter(el, unit) {
    if (unit === 'cell') {
      this.moveCellFocus(el, 1, { createRow: true });
      return;
    }
    this.syncFromDom(el, unit);

    if (unit === 'list-item') {
      this.handleListEnter(el);
      return;
    }

    const loc = this.locateBlock(el.dataset.id);
    if (!loc) return;
    const block = loc.block;

    // Markdown 语法快捷转换（代码围栏 / 分割线）
    if (block.type === 'paragraph' && !loc.parentQuote) {
      const txt = (el.textContent || '').replace(/\u00a0/g, ' ');
      const fence = /^```([a-zA-Z0-9+#_-]*)$/.exec(txt);
      if (fence) {
        this.beginStructure();
        const nb = { id: block.id, type: 'code', lang: normalizeLang(fence[1] || 'plaintext'), code: '' };
        loc.arr[loc.index] = nb;
        this.endStructure({ notify: true, focus: { id: nb.id, pos: 'code-start' } });
        return;
      }
      if (/^(---|\*\*\*|___)$/.test(txt)) {
        this.beginStructure();
        loc.arr[loc.index] = { id: block.id, type: 'hr' };
        const p = this.makeParagraph();
        loc.arr.splice(loc.index + 1, 0, p);
        this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
        return;
      }
    }

    let offs = getOffsets(el);
    if (!offs) return;
    if (!offs.collapsed) {
      document.execCommand('delete');
      this.syncFromDom(el, unit);
      offs = getOffsets(el) || { start: 0, end: 0, collapsed: true };
    }
    const { leftHtml, rightHtml } = splitAtCaret(el, offs.start);
    this.beginStructure();
    block.html = dehydrateInline(leftHtml);
    const newBlock = { id: newId('b'), type: 'paragraph', html: dehydrateInline(rightHtml) };
    loc.arr.splice(loc.index + 1, 0, newBlock);
    this.endStructure({ notify: true, focus: { id: newBlock.id, pos: 'start' } });
  }

  handleListEnter(el) {
    const f = this.findListItem(el.dataset.id);
    if (!f) return;
    const list = f.block;
    const isTask = list.items.some((it) => it.checked !== null);
    let offs = getOffsets(el);
    if (offs && !offs.collapsed) {
      document.execCommand('delete');
      this.syncFromDom(el, 'list-item');
      offs = getOffsets(el) || { start: 0, end: 0, collapsed: true };
    }
    if (textLength(el) === 0) {
      const listLoc = this.locateBlock(list.id);
      if (!listLoc) return;
      this.beginStructure();
      list.items.splice(f.index, 1);
      const p = this.makeParagraph();
      if (list.items.length === 0) {
        listLoc.arr.splice(listLoc.index, 1, p);
      } else {
        listLoc.arr.splice(listLoc.index + 1, 0, p);
      }
      this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
      return;
    }
    const start = offs ? offs.start : textLength(el);
    const { leftHtml, rightHtml } = splitAtCaret(el, start);
    this.beginStructure();
    f.item.html = dehydrateInline(leftHtml);
    const newItem = { id: newId('li'), html: dehydrateInline(rightHtml), checked: isTask ? false : null };
    list.items.splice(f.index + 1, 0, newItem);
    this.endStructure({ notify: true, focus: { id: newItem.id, pos: 'start' } });
  }

  handleBackspaceAtStart(el, unit) {
    if (unit === 'cell') return;
    this.syncFromDom(el, unit);

    if (unit === 'list-item') {
      const f = this.findListItem(el.dataset.id);
      if (!f) return;
      const list = f.block;
      const listLoc = this.locateBlock(list.id);
      if (!listLoc) return;
      if (list.items.length === 1) {
        this.beginStructure();
        const p = { id: newId('b'), type: 'paragraph', html: f.item.html };
        listLoc.arr[listLoc.index] = p;
        this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
        return;
      }
      if (f.index === 0) {
        if (isEmptyHtml(f.item.html)) {
          this.beginStructure();
          list.items.splice(0, 1);
          const first = list.items[0];
          this.endStructure({ notify: true, focus: { id: first.id, pos: 'start' } });
        }
        return;
      }
      const prev = list.items[f.index - 1];
      this.beginStructure();
      const caretPos = htmlTextLength(prev.html);
      prev.html = (prev.html || '') + (f.item.html || '');
      list.items.splice(f.index, 1);
      this.endStructure({ notify: true, focus: { id: prev.id, pos: caretPos } });
      return;
    }

    const loc = this.locateBlock(el.dataset.id);
    if (!loc) return;
    const block = loc.block;

    if (block.type === 'heading') {
      this.convertBlock(block.id, 'paragraph');
      return;
    }

    if (loc.parentQuote) {
      const quote = loc.parentQuote;
      const pqLoc = this.locateBlock(quote.id);
      if (!pqLoc) return;
      this.beginStructure();
      if (quote.children.length > 1) {
        quote.children.splice(loc.index, 1);
        const p = { id: newId('b'), type: 'paragraph', html: block.html };
        pqLoc.arr.splice(pqLoc.index + 1, 0, p);
        this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
      } else {
        const p = { id: block.id, type: 'paragraph', html: block.html };
        pqLoc.arr[pqLoc.index] = p;
        this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
      }
      return;
    }

    if (block.type !== 'paragraph') return;

    const idx = loc.index;
    if (isEmptyHtml(block.html)) {
      if (idx === 0) return;
      const prev = this.blocks[idx - 1];
      this.beginStructure();
      this.blocks.splice(idx, 1);
      let focus = null;
      if (prev.type === 'paragraph' || prev.type === 'heading') focus = { id: prev.id, pos: htmlTextLength(prev.html) };
      else if (prev.type === 'list') {
        const last = prev.items[prev.items.length - 1];
        focus = last ? { id: last.id, pos: htmlTextLength(last.html) } : null;
      } else if (prev.type === 'quote') focus = this.lastFocusInBlock(prev);
      else if (prev.type === 'code') focus = { id: prev.id, pos: 'code-end' };
      else focus = { select: prev.id };
      this.endStructure({ notify: true, focus });
      return;
    }

    if (idx === 0) return;
    const prev = this.blocks[idx - 1];

    if (prev.type === 'paragraph' || prev.type === 'heading') {
      this.beginStructure();
      const caretPos = htmlTextLength(prev.html);
      prev.html = (prev.html || '') + block.html;
      this.blocks.splice(idx, 1);
      this.endStructure({ notify: true, focus: { id: prev.id, pos: caretPos } });
      return;
    }
    if (prev.type === 'list') {
      const last = prev.items[prev.items.length - 1];
      if (!last) return;
      this.beginStructure();
      const caretPos = htmlTextLength(last.html);
      last.html = (last.html || '') + block.html;
      this.blocks.splice(idx, 1);
      this.endStructure({ notify: true, focus: { id: last.id, pos: caretPos } });
      return;
    }
    if (prev.type === 'quote') {
      const target = this.lastParagraphInQuote(prev);
      if (!target) return;
      this.beginStructure();
      const caretPos = htmlTextLength(target.html);
      target.html = (target.html || '') + block.html;
      this.blocks.splice(idx, 1);
      this.endStructure({ notify: true, focus: { id: target.id, pos: caretPos } });
    }
  }

  lastParagraphInQuote(quote) {
    if (!quote || !quote.children || !quote.children.length) return null;
    const last = quote.children[quote.children.length - 1];
    if (last.type === 'paragraph') return last;
    if (last.type === 'quote') return this.lastParagraphInQuote(last);
    return null;
  }

  lastFocusInBlock(block) {
    if (!block) return null;
    if (block.type === 'quote') {
      const p = this.lastParagraphInQuote(block);
      return p ? { id: p.id, pos: 'end' } : null;
    }
    return this.defaultFocusForBlock(block, 'end');
  }

  exitContainer(el, unit) {
    this.syncFromDom(el, unit);
    if (unit === 'cell') {
      const tbl = el.closest('.blk-table');
      if (tbl) {
        const loc = this.locateBlock(tbl.dataset.id);
        if (loc) {
          this.beginStructure();
          const p = this.makeParagraph();
          loc.arr.splice(loc.index + 1, 0, p);
          this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
        }
      }
      return;
    }
    if (unit === 'list-item') {
      const f = this.findListItem(el.dataset.id);
      if (!f) return;
      const listLoc = this.locateBlock(f.block.id);
      if (!listLoc) return;
      this.beginStructure();
      const p = this.makeParagraph();
      listLoc.arr.splice(listLoc.index + 1, 0, p);
      this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
      return;
    }
    const loc = this.locateBlock(el.dataset.id);
    if (!loc) return;
    let topLoc = loc;
    if (loc.parentQuote) {
      const tq = this.topQuoteOf(loc.parentQuote);
      topLoc = this.locateBlock(tq.id) || loc;
    }
    this.beginStructure();
    const p = this.makeParagraph();
    topLoc.arr.splice(topLoc.index + 1, 0, p);
    this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
  }

  moveCellFocus(cellEl, dir, { createRow = false } = {}) {
    const tableId = cellEl.dataset.table;
    const r = parseInt(cellEl.dataset.row, 10);
    const c = parseInt(cellEl.dataset.col, 10);
    const loc = this.locateBlock(tableId);
    if (!loc || loc.block.type !== 'table') return;
    const tb = loc.block;
    const cols = tb.headers.length;
    if (dir > 0 && r === tb.rows.length && c === cols - 1) {
      if (!createRow) return;
      this.beginStructure();
      tb.rows.push(tb.headers.map(() => ''));
      this.endStructure({ notify: true, focus: { cell: { table: tb.id, row: tb.rows.length - 1, col: 0 }, pos: 'start' } });
      return;
    }
    let pos = null;
    if (dir > 0) {
      if (r === -1) {
        if (c < cols - 1) pos = { row: -1, col: c + 1 };
        else if (tb.rows.length) pos = { row: 0, col: 0 };
      } else if (r === tb.rows.length - 1 && c === cols - 1) pos = null;
      else if (c < cols - 1) pos = { row: r, col: c + 1 };
      else pos = { row: r + 1, col: 0 };
    } else if (r === -1) {
      pos = c > 0 ? { row: -1, col: c - 1 } : null;
    } else if (c > 0) {
      pos = { row: r, col: c - 1 };
    } else {
      pos = r - 1 === -1 ? { row: -1, col: cols - 1 } : { row: r - 1, col: cols - 1 };
    }
    if (!pos) return;
    const el = this.mount.querySelector(
      `[data-unit="cell"][data-table="${CSS.escape(tableId)}"][data-row="${pos.row}"][data-col="${pos.col}"]`
    );
    if (el) {
      this.scrollIntoViewEl(el);
      placeCaretOffset(el, dir > 0 ? 'start' : 'end');
    }
  }

  /* ============================== 代码块按键 ============================== */

  handleCodeKeyDown(e, ta) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Tab') {
      e.preventDefault();
      this.codeIndent(ta, e.shiftKey);
      return;
    }
    if (e.key === 'Enter' && mod) {
      e.preventDefault();
      this.exitCodeBlock(ta);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.codeNewline(ta);
      return;
    }
    if (e.key === 'Backspace' && ta.value === '') {
      e.preventDefault();
      const loc = this.locateBlock(ta.dataset.id);
      if (loc) this.convertBlock(loc.block.id, 'paragraph', { freshHtml: '' });
      return;
    }
    if (e.key === 'Escape') {
      ta.blur();
    }
  }

  codeIndent(ta, outdent) {
    const s = ta.selectionStart;
    const en = ta.selectionEnd;
    const value = ta.value;
    if (!outdent) {
      ta.setRangeText('  ', s, en, 'end');
    } else {
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      let remove = 0;
      if (value.startsWith('  ', lineStart)) remove = 2;
      else if (value[lineStart] === '\t') remove = 1;
      if (remove) {
        const newStart = Math.max(lineStart, s - remove);
        const newEnd = Math.max(lineStart, en - remove);
        ta.setRangeText('', lineStart, lineStart + remove, 'preserve');
        ta.setSelectionRange(newStart, newEnd);
      }
    }
    this.syncCodeFromTextarea(ta);
    this.afterUserEdit();
  }

  codeNewline(ta) {
    const s = ta.selectionStart;
    const en = ta.selectionEnd;
    const value = ta.value;
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    const line = value.slice(lineStart, s);
    const indentMatch = /^[ \t]*/.exec(line);
    let indent = indentMatch ? indentMatch[0] : '';
    const trimmed = line.replace(/\s+$/, '');
    if (/[{[(:>]$/.test(trimmed)) indent += '  ';
    ta.setRangeText(`\n${indent}`, s, en, 'end');
    this.syncCodeFromTextarea(ta);
    this.afterUserEdit();
  }

  exitCodeBlock(ta) {
    this.syncCodeFromTextarea(ta);
    const loc = this.locateBlock(ta.dataset.id);
    if (!loc) return;
    this.beginStructure();
    const p = this.makeParagraph();
    loc.arr.splice(loc.index + 1, 0, p);
    this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
  }

  /* ============================== 行内格式与块转换 ============================== */

  toggleInline(kind) {
    const el = this.activeEditable();
    if (!el) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== el) return;

    if (kind === 'bold' || kind === 'italic' || kind === 'underline' || kind === 'strike') {
      const cmd = { bold: 'bold', italic: 'italic', underline: 'underline', strike: 'strikeThrough' }[kind];
      document.execCommand('styleWithCSS', false, false);
      document.execCommand(cmd);
      this.syncFromDom(el, el.dataset.unit);
      this.afterUserEdit();
      return;
    }
    if (kind === 'code') {
      if (range.collapsed) {
        toast('请先选中要设置为行内代码的文字', 'info', 1800);
        return;
      }
      const node = range.commonAncestorContainer;
      const baseEl = node.nodeType === 3 ? node.parentElement : node;
      let codeEl = baseEl ? baseEl.closest('code') : null;
      if (codeEl && el.contains(codeEl)) {
        const text = document.createTextNode(codeEl.textContent || '');
        codeEl.replaceWith(text);
        const r2 = document.createRange();
        r2.selectNodeContents(text);
        sel.removeAllRanges();
        sel.addRange(r2);
      } else {
        const frag = range.extractContents();
        // 去掉选区里已有的格式标签影响：直接包裹
        const code = document.createElement('code');
        code.appendChild(frag);
        range.insertNode(code);
        const r2 = document.createRange();
        r2.selectNodeContents(code);
        sel.removeAllRanges();
        sel.addRange(r2);
      }
      this.syncFromDom(el, el.dataset.unit);
      this.afterUserEdit();
    }
  }

  insertLink(url) {
    const el = this.activeEditable();
    if (!el) {
      toast('请先在正文中选中文字或放置光标', 'info');
      return;
    }
    const v = validateLinkUrl(url);
    if (!v.ok) {
      toast(v.error, 'error');
      return;
    }
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (range && !range.collapsed) {
      document.execCommand('createLink', false, v.url);
    } else {
      insertHtmlAtCaret(`<a href="${escapeAttr(v.url)}">${escapeHtml(v.url)}</a>`);
    }
    this.syncFromDom(el, el.dataset.unit);
    this.afterUserEdit();
  }

  /* ============================== 行内颜色 / 缩进 / 格式状态 ============================== */

  /** 记录当前可编辑区及其选区（用于弹出颜色面板等会转移焦点的场景） */
  captureEditableTarget() {
    const el = this.activeEditable();
    if (!el) return null;
    const offs = getOffsets(el);
    return { el, unit: el.dataset.unit, id: el.dataset.id, offsets: offs ? { ...offs } : null };
  }

  restoreEditableTarget(target, { select = true } = {}) {
    if (!target || !target.el || !target.el.isConnected) return null;
    const el = target.el;
    el.focus({ preventScroll: true });
    if (target.offsets) {
      const r = rangeFromOffsets(el, target.offsets.start, select ? target.offsets.end : target.offsets.start);
      if (r) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
    return el;
  }

  applyTextColor(color, target = null) {
    const c = normalizeColor(color);
    if (!c) {
      toast('颜色格式不正确', 'error');
      return;
    }
    const el = target ? this.restoreEditableTarget(target) : this.activeEditable();
    if (!el) {
      toast('请先在正文中选中文字或放置光标', 'info', 1800);
      return;
    }
    if (!target) el.focus({ preventScroll: true });
    document.execCommand('styleWithCSS', false, true);
    document.execCommand('foreColor', false, c);
    document.execCommand('styleWithCSS', false, false);
    this.syncFromDom(el, el.dataset.unit);
    this.afterUserEdit();
  }

  clearTextColor(target = null) {
    const el = target ? this.restoreEditableTarget(target) : this.activeEditable();
    if (!el) return;
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const spans = [...el.querySelectorAll('span[style*="color"], font[color]')].filter((sp) => !range || range.intersectsNode(sp));
    if (!spans.length) return;
    for (const sp of spans) {
      const parent = sp.parentNode;
      if (!parent) continue;
      while (sp.firstChild) parent.insertBefore(sp.firstChild, sp);
      parent.removeChild(sp);
      try {
        parent.normalize();
      } catch (e) { /* ignore */ }
    }
    this.syncFromDom(el, el.dataset.unit);
    this.afterUserEdit();
  }

  /**
   * 增加 / 减少当前段落或列表项的左缩进（0–8 级）。
   * 缩进保存在块模型的 indent 属性中，以行尾元数据注释随 Markdown 持久化，渲染与导出均保留缩进。
   */
  indentSelection(outdent = false) {
    const el = this.activeEditable();
    if (!el) {
      toast('请先在正文中放置光标或选中文本', 'info', 1800);
      return;
    }
    const unit = el.dataset.unit;
    if (unit !== 'text' && unit !== 'list-item') {
      toast('当前区域暂不支持缩进', 'info', 1600);
      return;
    }
    const delta = outdent ? -1 : 1;
    const caret = this.captureCaret();
    const focus = caret ? this.caretToFocus(caret) : null;
    if (unit === 'text') {
      const loc = this.locateBlock(el.dataset.id);
      if (!loc || loc.block.type !== 'paragraph' || loc.parentQuote) {
        toast('标题与引用暂不支持缩进', 'info', 1800);
        return;
      }
      const cur = normalizeIndent(loc.block.indent);
      const next = Math.min(MAX_INDENT, Math.max(0, cur + delta));
      if (next === cur) return;
      this.beginStructure();
      if (next) loc.block.indent = next;
      else delete loc.block.indent;
      this.endStructure({ notify: true, focus });
      return;
    }
    const f = this.findListItem(el.dataset.id);
    if (!f) return;
    const cur = normalizeIndent(f.item.indent);
    const next = Math.min(MAX_INDENT, Math.max(0, cur + delta));
    if (next === cur) return;
    this.beginStructure();
    if (next) f.item.indent = next;
    else delete f.item.indent;
    this.endStructure({ notify: true, focus });
  }

  /** 返回当前选区/光标处的格式状态，供工具栏展示激活态 */
  getFormatState() {
    const base = {
      inEditable: false,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      code: false,
      link: false,
      color: '',
      inHeading: false,
      headingId: null,
      headingAlign: 'left',
      headingHighlight: false,
      headingHighlightColor: DEFAULT_HEADING_HL
    };
    if (this.preview) return base;
    const el = this.activeEditable();
    if (!el) return base;
    base.inEditable = true;
    try {
      base.bold = document.queryCommandState('bold');
      base.italic = document.queryCommandState('italic');
      base.underline = document.queryCommandState('underline');
      base.strike = document.queryCommandState('strikeThrough');
    } catch (e) { /* ignore */ }
    const sel = window.getSelection();
    let node = null;
    if (sel && sel.rangeCount && el.contains(sel.getRangeAt(0).startContainer)) {
      node = sel.getRangeAt(0).startContainer;
    } else {
      node = el;
    }
    const anchor = node.nodeType === 3 ? node.parentElement : node;
    if (anchor) {
      const codeEl = anchor.closest('code');
      base.code = Boolean(codeEl && el.contains(codeEl));
      const a = anchor.closest('a[href]');
      base.link = Boolean(a && el.contains(a));
      const span = anchor.closest('span[style*="color"], font[color]');
      if (span && el.contains(span)) {
        base.color =
          span.tagName === 'FONT'
            ? normalizeColor(span.getAttribute('color'))
            : normalizeColor(span.style && span.style.color);
      }
    }
    const loc = this.locateBlock(el.dataset.id);
    if (loc && loc.block.type === 'heading') {
      base.inHeading = true;
      base.headingId = loc.block.id;
      base.headingAlign = loc.block.align || 'left';
      base.headingHighlight = loc.block.highlight === true;
      base.headingHighlightColor = loc.block.highlightColor || DEFAULT_HEADING_HL;
    }
    return base;
  }

  getPlainText() {
    this.flushActive();
    return blocksToPlainText(this.blocks);
  }

  /** 更新标题块的对齐 / 高亮属性并保持光标位置 */
  setHeadingProps(id, patch) {
    const loc = this.locateBlock(id);
    if (!loc || loc.block.type !== 'heading') return false;
    const caret = this.captureCaret();
    const focus = caret ? this.caretToFocus(caret) : null;
    this.beginStructure();
    Object.assign(loc.block, patch || {});
    normalizeHeadingProps(loc.block);
    this.endStructure({ notify: true, focus: focus || { id: loc.block.id, pos: 'end' } });
    return true;
  }

  /* ============================== 链接交互 ============================== */

  openExternalLink(raw) {
    const v = validateLinkUrl(raw);
    if (!v.ok) {
      toast(v.error || '链接地址不合法', 'error');
      return;
    }
    Promise.resolve(this.ctx.api.openExternal(v.url)).catch((err) => toast((err && err.message) || '无法打开链接', 'error'));
  }

  closeLinkPopover() {
    if (this._linkPopoverCleanup) {
      try {
        this._linkPopoverCleanup();
      } catch (e) { /* ignore */ }
      this._linkPopoverCleanup = null;
    }
    if (this._linkPopover) {
      const p = this._linkPopover;
      this._linkPopover = null;
      p.classList.remove('is-open');
      setTimeout(() => p.remove(), 130);
    }
    this._linkPopoverAnchor = null;
  }

  openLinkPopover(link, href) {
    if (!link || !link.isConnected) return;
    this.closeLinkPopover();
    const pop = document.createElement('div');
    pop.className = 'link-popover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '链接操作');
    pop.innerHTML = `
      <div class="link-popover-url" title="${escapeAttr(href)}">${icon('link', 13)}<span>${escapeHtml(href)}</span></div>
      <div class="link-popover-actions">
        <button type="button" class="link-pop-btn is-primary" data-link-action="open" title="在系统默认浏览器中打开">${icon('external', 13)}<span>打开链接</span></button>
        <button type="button" class="link-pop-btn" data-link-action="edit" title="编辑链接文本与地址">${icon('pencil', 13)}<span>编辑</span></button>
        <button type="button" class="link-pop-btn" data-link-action="copy" title="复制链接地址">${icon('copy', 13)}<span>复制</span></button>
        <button type="button" class="link-pop-btn is-danger" data-link-action="remove" title="移除链接并保留文字">${icon('trash', 13)}<span>移除</span></button>
      </div>
      <div class="link-popover-hint">双击或按住 Ctrl / Cmd 点击可直接在浏览器打开</div>`;
    document.body.appendChild(pop);
    pop.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault();
    });
    pop.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-link-action]');
      if (!btn) return;
      const action = btn.dataset.linkAction;
      if (action === 'open') {
        this.closeLinkPopover();
        this.openExternalLink(href);
      } else if (action === 'edit') {
        this.closeLinkPopover();
        this.openLinkDialog({ mode: 'edit', text: link.textContent || '', url: href, linkEl: link });
      } else if (action === 'copy') {
        navigator.clipboard
          .writeText(href)
          .then(() => toast('已复制链接地址', 'success', 1600))
          .catch(() => toast('复制失败', 'error'));
        this.closeLinkPopover();
      } else if (action === 'remove') {
        this.closeLinkPopover();
        this.removeLinkElement(link);
      }
    });
    const rect = link.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - pr.width - 10));
    let top = rect.bottom + 8;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, rect.top - pr.height - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    requestAnimationFrame(() => pop.classList.add('is-open'));
    const onScroll = () => this.closeLinkPopover();
    if (this.scrollEl) this.scrollEl.addEventListener('scroll', onScroll, { passive: true, once: true });
    this._linkPopEsp = this._linkPopEsp || ((e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeLinkPopover();
      }
    });
    document.addEventListener('keydown', this._linkPopEsp, true);
    this._linkPopover = pop;
    this._linkPopoverAnchor = link;
    this._linkPopoverCleanup = () => {
      if (this.scrollEl) this.scrollEl.removeEventListener('scroll', onScroll);
      document.removeEventListener('keydown', this._linkPopEsp, true);
    };
  }

  removeLinkElement(linkEl) {
    if (!linkEl || !linkEl.isConnected) return;
    const ed = linkEl.closest('[data-unit]');
    const parent = linkEl.parentNode;
    if (!parent) return;
    while (linkEl.firstChild) parent.insertBefore(linkEl.firstChild, linkEl);
    parent.removeChild(linkEl);
    try {
      parent.normalize();
    } catch (e) { /* ignore */ }
    if (ed) {
      this.syncFromDom(ed, ed.dataset.unit);
      this.afterUserEdit();
    }
  }

  /** 插入 / 编辑链接对话框 */
  openLinkDialog(opts = {}) {
    const mode = opts.mode === 'edit' ? 'edit' : 'insert';
    const capture = { el: this.activeEditable(), unit: null, offsets: null, selectedText: '' };
    if (capture.el) {
      capture.unit = capture.el.dataset.unit;
      const o = getOffsets(capture.el);
      if (o) capture.offsets = o;
      if (o && !o.collapsed) capture.selectedText = textInOffsets(capture.el, o.start, o.end);
    }
    const initText = opts.text !== undefined ? String(opts.text) : capture.selectedText || '';
    const initUrl = opts.url !== undefined ? String(opts.url) : '';
    const m = openModal({ title: mode === 'edit' ? '编辑链接' : '插入链接', width: 480, className: 'modal-link' });
    m.bodyEl.innerHTML = `
      <label class="field" for="link-text-input">
        <span class="field-label">显示文本</span>
        <input class="text-input" id="link-text-input" type="text" maxlength="200" autocomplete="off" spellcheck="false"
          placeholder="例如：访问示例网站" value="${escapeAttr(initText)}">
      </label>
      <label class="field" for="link-url-input">
        <span class="field-label">目标地址（URL）</span>
        <input class="text-input" id="link-url-input" type="text" maxlength="2048" autocomplete="off" spellcheck="false"
          placeholder="https://example.com" value="${escapeAttr(initUrl)}">
      </label>
      <div class="field-error" id="link-error" hidden></div>
      <div class="settings-note" style="margin-top:12px">仅支持以 <code>http://</code>、<code>https://</code> 或 <code>mailto:</code> 开头的链接；保存后可在正文中点击链接，在系统默认浏览器中打开。</div>`;
    const textInput = m.bodyEl.querySelector('#link-text-input');
    const urlInput = m.bodyEl.querySelector('#link-url-input');
    const errEl = m.bodyEl.querySelector('#link-error');
    const showError = (msg) => {
      if (msg) {
        errEl.textContent = msg;
        errEl.hidden = false;
        urlInput.classList.add('is-invalid');
      } else {
        errEl.hidden = true;
        urlInput.classList.remove('is-invalid');
      }
    };
    const submit = () => {
      const textVal = textInput.value.trim();
      if (!textVal) {
        showError('请输入链接显示文本');
        textInput.classList.add('is-invalid');
        textInput.focus();
        return;
      }
      textInput.classList.remove('is-invalid');
      const v = validateLinkUrl(urlInput.value);
      if (!v.ok) {
        showError(v.error);
        urlInput.focus();
        return;
      }
      m.close({ action: 'save', text: textVal, url: v.url });
    };
    textInput.addEventListener('input', () => textInput.classList.remove('is-invalid'));
    urlInput.addEventListener('input', () => {
      const raw = urlInput.value.trim();
      if (!raw) {
        showError('');
        return;
      }
      const v = validateLinkUrl(raw);
      showError(v.ok ? '' : v.error);
    });
    textInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        urlInput.focus();
      }
    });
    urlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    const buttons = [];
    if (mode === 'edit') {
      buttons.push({ label: '删除链接', variant: 'ghost', id: 'link-delete', onClick: () => m.close({ action: 'delete' }) });
    }
    buttons.push({ label: '取消', variant: 'ghost', onClick: () => m.close(null) });
    buttons.push({ label: mode === 'edit' ? '保存' : '插入', variant: 'primary', id: 'link-submit', onClick: submit });
    addButtons(m.footerEl, buttons);
    if (mode === 'edit') {
      const del = m.footerEl.querySelector('.js-link-delete');
      if (del) del.classList.add('is-danger-link');
    }
    setTimeout(() => {
      textInput.focus();
      textInput.select();
    }, 40);
    m.closed.then((res) => {
      if (!res) return;
      if (res.action === 'delete') {
        this.removeLinkElement(opts.linkEl);
        return;
      }
      if (res.action !== 'save') return;
      if (mode === 'edit') {
        const a = opts.linkEl;
        if (a && a.isConnected) {
          a.setAttribute('href', res.url);
          a.textContent = res.text;
          const ed = a.closest('[data-unit]');
          if (ed) {
            this.syncFromDom(ed, ed.dataset.unit);
            this.afterUserEdit();
          }
        } else {
          toast('原链接已不存在，请重新插入', 'info');
        }
        return;
      }
      this.insertLinkAt({ capture, targetId: opts.targetId, text: res.text, url: res.url });
    });
  }

  insertLinkAt({ capture = {}, targetId = null, text = '', url = '' } = {}) {
    const linkHtml = `<a href="${escapeAttr(url)}">${escapeHtml(text)}</a>`;
    const el = capture.el;
    if (el && el.isConnected) {
      const unit = capture.unit || el.dataset.unit;
      const total = textLength(el);
      const offs = capture.offsets || { start: total, end: total, collapsed: true };
      const start = Math.max(0, Math.min(total, offs.start));
      const end = Math.max(0, Math.min(total, offs.end));
      const range = rangeFromOffsets(el, start, end);
      if (range) {
        el.focus({ preventScroll: true });
        const a = document.createElement('a');
        a.setAttribute('href', url);
        a.textContent = text;
        if (!range.collapsed) range.deleteContents();
        range.insertNode(a);
        const after = document.createRange();
        after.setStartAfter(a);
        after.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(after);
        this.syncFromDom(el, unit);
        this.afterUserEdit();
        return;
      }
    }
    const loc = targetId ? this.locateBlock(targetId) : null;
    if (loc && !loc.parentQuote && (loc.block.type === 'paragraph' || loc.block.type === 'heading')) {
      this.beginStructure();
      loc.block.html = `${loc.block.html || ''}${linkHtml}`;
      this.endStructure({ notify: true, focus: { id: loc.block.id, pos: 'end' } });
      return;
    }
    const p = { id: newId('b'), type: 'paragraph', html: linkHtml };
    this.insertBlockNearTarget(p, targetId);
  }

  /* ============================== 标题设置对话框 ============================== */

  openHeadingDialog(targetId = null) {
    const loc = targetId ? this.locateBlock(targetId) : null;
    const existing = loc && loc.block.type === 'heading' ? loc.block : null;
    const priorCaret = existing ? this.captureCaret() : null;
    const priorFocus = priorCaret ? this.caretToFocus(priorCaret) : null;
    const sel = {
      level: existing ? existing.level : 2,
      align: existing ? existing.align || 'left' : 'left',
      highlight: existing ? existing.highlight === true : false,
      highlightColor: existing ? existing.highlightColor || DEFAULT_HEADING_HL : DEFAULT_HEADING_HL
    };
    const alignOpts = [
      ['left', '居左'],
      ['center', '居中'],
      ['right', '居右'],
      ['justify', '两端']
    ];
    const m = openModal({ title: existing ? '标题设置' : '插入标题', width: 500, className: 'modal-heading' });
    m.bodyEl.innerHTML = `
      <div class="heading-dialog">
        <div class="field">
          <span class="field-label">标题级别</span>
          <div class="seg hd-level" role="group" aria-label="标题级别">
            ${[1, 2, 3, 4, 5, 6].map((lv) => `<button type="button" data-level="${lv}" class="${sel.level === lv ? 'is-active' : ''}">H${lv}</button>`).join('')}
          </div>
        </div>
        <div class="field">
          <span class="field-label">对齐方式</span>
          <div class="seg hd-align" role="group" aria-label="标题对齐方式">
            ${alignOpts.map(([val, label]) => `<button type="button" data-align="${val}" class="${sel.align === val ? 'is-active' : ''}">${label}</button>`).join('')}
          </div>
        </div>
        <div class="field">
          <div class="hd-hl-head">
            <div>
              <span class="field-label" style="margin:0">标题行高亮</span>
              <div class="hd-hl-desc">开启后为标题所在行添加背景高亮，默认关闭</div>
            </div>
            <label class="switch"><input type="checkbox" id="hd-hl-switch" ${sel.highlight ? 'checked' : ''} aria-label="开启标题行高亮"><span class="switch-track"></span></label>
          </div>
          <div class="hd-hl-colors" id="hd-hl-colors">
            <span class="hd-hl-color-label">高亮颜色</span>
            <div class="hd-swatches" role="group" aria-label="高亮颜色">
              ${HEADING_HL_COLORS.map((c) => `<button type="button" class="hd-swatch hd-hl-swatch${sel.highlightColor.toLowerCase() === c ? ' is-active' : ''}" data-hl-color="${c}" style="--swatch:${c}" title="${c}" aria-label="高亮颜色 ${c}"></button>`).join('')}
              <label class="hd-swatch-custom" title="自定义高亮颜色"><input type="color" id="hd-hl-color" value="${sel.highlightColor}" aria-label="自定义高亮颜色"></label>
            </div>
          </div>
        </div>
        <div class="field">
          <span class="field-label">预览</span>
          <div class="hd-preview" id="hd-preview"><div class="hd-preview-title" id="hd-preview-title">标题预览</div></div>
        </div>
      </div>`;
    const body = m.bodyEl;
    const preview = body.querySelector('#hd-preview');
    const previewTitle = body.querySelector('#hd-preview-title');
    const hlColors = body.querySelector('#hd-hl-colors');
    const colorInput = body.querySelector('#hd-hl-color');
    const sizes = { 1: '1.9em', 2: '1.5em', 3: '1.25em', 4: '1.08em', 5: '1em', 6: '0.92em' };
    const renderPreview = () => {
      previewTitle.style.fontSize = sizes[sel.level] || '1.25em';
      previewTitle.style.textAlign = sel.align === 'justify' ? 'justify' : sel.align;
      if (sel.highlight) {
        previewTitle.style.backgroundColor = sel.highlightColor;
        previewTitle.style.color = contrastText(sel.highlightColor);
      } else {
        previewTitle.style.backgroundColor = '';
        previewTitle.style.color = '';
      }
      hlColors.classList.toggle('is-disabled', !sel.highlight);
      colorInput.disabled = !sel.highlight;
      body.querySelectorAll('.hd-hl-swatch').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.hlColor.toLowerCase() === sel.highlightColor.toLowerCase());
        b.disabled = !sel.highlight;
      });
    };
    renderPreview();
    body.querySelector('.hd-level').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-level]');
      if (!btn) return;
      sel.level = parseInt(btn.dataset.level, 10);
      body.querySelectorAll('.hd-level button').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderPreview();
    });
    body.querySelector('.hd-align').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-align]');
      if (!btn) return;
      sel.align = btn.dataset.align;
      body.querySelectorAll('.hd-align button').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderPreview();
    });
    const hlSwitch = body.querySelector('#hd-hl-switch');
    hlSwitch.addEventListener('change', () => {
      sel.highlight = hlSwitch.checked;
      renderPreview();
    });
    body.querySelector('.hd-swatches').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-hl-color]');
      if (!btn || btn.disabled) return;
      sel.highlightColor = btn.dataset.hlColor.toLowerCase();
      colorInput.value = sel.highlightColor;
      if (!sel.highlight) {
        sel.highlight = true;
        hlSwitch.checked = true;
      }
      renderPreview();
    });
    colorInput.addEventListener('input', () => {
      sel.highlightColor = normalizeColor(colorInput.value) || sel.highlightColor;
      if (!sel.highlight) {
        sel.highlight = true;
        hlSwitch.checked = true;
      }
      renderPreview();
    });
    addButtons(m.footerEl, [
      { label: '取消', variant: 'ghost', onClick: () => m.close(null) },
      { label: existing ? '保存设置' : '插入标题', variant: 'primary', id: 'heading-apply', onClick: () => m.close({ ...sel }) }
    ]);
    setTimeout(() => {
      const b = m.footerEl.querySelector('.js-heading-apply');
      if (b) b.focus();
    }, 40);
    m.closed.then((res) => {
      if (!res) return;
      const cur = targetId ? this.locateBlock(targetId) : null;
      if (cur && cur.block.type === 'heading') {
        this.beginStructure();
        cur.block.level = res.level;
        cur.block.align = res.align;
        cur.block.highlight = res.highlight;
        cur.block.highlightColor = res.highlightColor;
        normalizeHeadingProps(cur.block);
        this.endStructure({ notify: true, focus: priorFocus || { id: cur.block.id, pos: 'end' } });
        return;
      }
      if (cur) {
        this.beginStructure();
        const old = cur.block;
        const html = old.type === 'paragraph' || old.type === 'heading' ? old.html || '' : this.flattenBlockTextHtml(old);
        const nb = {
          id: old.id,
          type: 'heading',
          level: res.level,
          html,
          align: res.align,
          highlight: res.highlight,
          highlightColor: res.highlightColor
        };
        normalizeHeadingProps(nb);
        cur.arr[cur.index] = nb;
        this.endStructure({ notify: true, focus: { id: nb.id, pos: 'end' } });
        return;
      }
      this.beginStructure();
      const hb = {
        id: newId('b'),
        type: 'heading',
        level: res.level,
        html: '',
        align: res.align,
        highlight: res.highlight,
        highlightColor: res.highlightColor
      };
      normalizeHeadingProps(hb);
      this.blocks.push(hb);
      this.endStructure({ notify: true, focus: { id: hb.id, pos: 'start' } });
    });
  }

  setBlockType(cmdId) {
    const ae = document.activeElement;
    let id = null;
    if (ae && this.mount.contains(ae) && ae.dataset) {
      if (ae.dataset.unit === 'list-item') {
        const f = this.findListItem(ae.dataset.id);
        id = f ? f.block.id : null;
      } else if (ae.dataset.unit === 'cell') {
        id = ae.dataset.table;
      } else {
        id = ae.dataset.id || null;
      }
    }
    if (!id && this.activeId) id = this.activeId;
    if (!id) return false;
    if (cmdId === 'code' || cmdId === 'image' || cmdId === 'table' || cmdId === 'hr') {
      this.runCommand(cmdId, id);
    } else {
      this.convertBlock(id, cmdId);
    }
    return true;
  }

  flattenBlockTextHtml(block) {
    if (!block) return '';
    if (block.type === 'paragraph' || block.type === 'heading') return block.html || '';
    if (block.type === 'list') return block.items.map((it) => it.html || '').join('<br>');
    if (block.type === 'quote') return block.children.map((c) => (c.type === 'quote' ? this.flattenQuoteHtml(c) : c.html || '')).join('<br>');
    if (block.type === 'code') return escapeHtml(block.code || '').replace(/\n/g, '<br>');
    if (block.type === 'image') return escapeHtml(`[图片：${block.alt || block.src || ''}]`);
    if (block.type === 'table') {
      const lines = [block.headers, ...block.rows].map((row) => row.map((c) => htmlToPlainText(c)).join(' | '));
      return escapeHtml(lines.join('\n')).replace(/\n/g, '<br>');
    }
    return '';
  }

  flattenQuoteHtml(quote) {
    return quote.children
      .map((c) => (c.type === 'quote' ? this.flattenQuoteHtml(c) : c.html || ''))
      .join('<br>');
  }

  convertBlock(blockId, cmdId, opts = {}) {
    const loc = this.locateBlock(blockId);
    if (!loc) return;
    const block = loc.block;
    const { freshHtml = null, lang = null } = opts;
    let newBlock = null;

    if (cmdId === 'paragraph') {
      if (block.type === 'paragraph') return;
      newBlock = { id: block.id, type: 'paragraph', html: freshHtml !== null ? freshHtml : this.flattenBlockTextHtml(block) };
    } else if (/^h[1-6]$/.test(cmdId)) {
      const level = parseInt(cmdId[1], 10);
      if (block.type === 'heading' && block.level === level) return;
      newBlock = {
        id: block.id,
        type: 'heading',
        level,
        html: freshHtml !== null ? freshHtml : block.type === 'paragraph' || block.type === 'heading' ? block.html : this.flattenBlockTextHtml(block),
        align: block.type === 'heading' ? block.align || 'left' : 'left',
        highlight: block.type === 'heading' ? block.highlight === true : false,
        highlightColor: block.type === 'heading' ? block.highlightColor || DEFAULT_HEADING_HL : DEFAULT_HEADING_HL
      };
    } else if (cmdId === 'quote') {
      if (block.type === 'quote') return;
      const children = [];
      if (block.type === 'list') {
        block.items.forEach((it) => children.push({ id: newId('b'), type: 'paragraph', html: it.html || '' }));
      } else if (block.type === 'code') {
        const lines = (block.code || '').split('\n');
        children.push({ id: newId('b'), type: 'paragraph', html: lines.map((l) => escapeHtml(l)).join('<br>') });
      } else {
        children.push({ id: newId('b'), type: 'paragraph', html: freshHtml !== null ? freshHtml : this.flattenBlockTextHtml(block) });
      }
      if (!children.length) children.push({ id: newId('b'), type: 'paragraph', html: '' });
      newBlock = { id: block.id, type: 'quote', children };
    } else if (cmdId === 'code') {
      if (block.type === 'code') return;
      let code = '';
      if (freshHtml === null) {
        if (block.type === 'list') code = block.items.map((it) => htmlToPlainText(it.html)).join('\n');
        else if (block.type === 'quote') code = block.children.map((c) => htmlToPlainText(this.flattenQuoteHtml(c.type === 'quote' ? c : { html: c.html }))).join('\n');
        else code = htmlToPlainText(block.html || '');
      }
      newBlock = { id: block.id, type: 'code', lang: normalizeLang(lang || 'plaintext'), code };
    } else if (cmdId === 'ul' || cmdId === 'ol' || cmdId === 'task') {
      const ordered = cmdId === 'ol';
      const isTask = cmdId === 'task';
      if (block.type === 'list') {
        newBlock = {
          id: block.id,
          type: 'list',
          ordered,
          items: block.items.map((it) => ({
            id: it.id,
            html: it.html,
            checked: isTask ? (it.checked !== null ? it.checked : false) : null
          }))
        };
      } else {
        let items = [];
        if (freshHtml !== null) {
          items = [{ id: newId('li'), html: freshHtml, checked: isTask ? false : null }];
        } else if (block.type === 'quote') {
          const htmls = [];
          const collect = (q) => q.children.forEach((c) => (c.type === 'quote' ? collect(c) : htmls.push(c.html || '')));
          collect(block);
          items = htmls.map((h) => ({ id: newId('li'), html: h, checked: isTask ? false : null }));
        } else if (block.type === 'code') {
          items = (block.code || '').split('\n').map((line) => ({ id: newId('li'), html: escapeHtml(line), checked: isTask ? false : null }));
        } else if (block.type === 'paragraph' || block.type === 'heading') {
          items = (block.html || '').split(/<br\s*\/?>/i).map((h) => ({ id: newId('li'), html: h, checked: isTask ? false : null }));
        } else {
          items = [{ id: newId('li'), html: '', checked: isTask ? false : null }];
        }
        if (!items.length) items = [{ id: newId('li'), html: '', checked: isTask ? false : null }];
        newBlock = { id: block.id, type: 'list', ordered, items };
      }
    } else return;

    this.beginStructure();
    loc.arr[loc.index] = newBlock;
    let focus;
    if (newBlock.type === 'code') focus = { id: newBlock.id, pos: 'code-end' };
    else if (newBlock.type === 'list') focus = { id: newBlock.items[0].id, pos: 'start' };
    else if (newBlock.type === 'quote') focus = { id: newBlock.children[0].id, pos: 'start' };
    else focus = { id: newBlock.id, pos: 'start' };
    this.endStructure({ notify: true, focus });
  }

  /* ============================== 块菜单 / 斜杠菜单 ============================== */

  blockPanelItems(query = '') {
    const q = query.trim().toLowerCase();
    if (!q) return BLOCK_COMMANDS;
    return BLOCK_COMMANDS.filter((c) => `${c.label} ${c.desc} ${c.keys} ${c.id}`.toLowerCase().includes(q));
  }

  openSlashMenu(el) {
    if (this._panel) return;
    const rect = getCaretRect();
    const elRect = el.getBoundingClientRect();
    const x = rect ? rect.left : elRect.left;
    const y = (rect ? rect.bottom : elRect.top) + 8;
    const targetId = el.dataset.id;
    this.openBlockPanel({ x, y, targetId, withSearch: true, restoreFocusTo: targetId });
  }

  openBlockPanel({ x = 0, y = 0, targetId = null, withSearch = true, restoreFocusTo = null }) {
    if (this._panel) this.closeBlockPanel();
    const panel = document.createElement('div');
    panel.className = 'slash-menu';
    panel.innerHTML = `
      ${withSearch ? `<div class="slash-search">${icon('search', 15)}<input class="slash-input" type="text" placeholder="输入以筛选，回车确认…" autocomplete="off" spellcheck="false"></div>` : ''}
      <div class="slash-list" role="listbox"></div>
      <div class="slash-empty" hidden>没有匹配的插入类型</div>
      <div class="slash-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 插入</span><span><kbd>Esc</kbd> 关闭</span></div>`;
    document.body.appendChild(panel);
    const listEl = panel.querySelector('.slash-list');
    const inputEl = panel.querySelector('.slash-input');
    const emptyEl = panel.querySelector('.slash-empty');
    let items = [];
    let active = 0;

    const renderList = (query) => {
      items = this.blockPanelItems(query);
      active = 0;
      emptyEl.hidden = items.length > 0;
      listEl.innerHTML = items
        .map(
          (c, i) => `<button type="button" class="slash-item${i === 0 ? ' is-active' : ''}" data-cmd="${c.id}" role="option">
            <span class="slash-ico">${icon(c.icon, 16)}</span>
            <span class="slash-text"><span class="slash-label">${escapeHtml(c.label)}</span><span class="slash-desc">${escapeHtml(c.desc)}</span></span>
          </button>`
        )
        .join('');
    };
    renderList('');

    const setActive = (idx) => {
      if (!items.length) return;
      active = (idx + items.length) % items.length;
      [...listEl.children].forEach((el, i) => el.classList.toggle('is-active', i === active));
      const cur = listEl.children[active];
      if (cur) cur.scrollIntoView({ block: 'nearest' });
    };

    const pick = (cmdId) => {
      const target = targetId;
      this.closeBlockPanel();
      this.runCommand(cmdId, target);
    };

    panel.addEventListener('mousedown', (e) => {
      // 防止点击菜单时编辑器失焦
      e.preventDefault();
    });
    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.slash-item');
      if (btn) pick(btn.dataset.cmd);
    });
    listEl.addEventListener('mousemove', (e) => {
      const btn = e.target.closest('.slash-item');
      if (!btn) return;
      const idx = [...listEl.children].indexOf(btn);
      if (idx >= 0 && idx !== active) setActive(idx);
    });

    const onInputKey = (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive(active + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive(active - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[active]) pick(items[active].id);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeBlockPanel(true);
      }
    };
    if (inputEl) {
      inputEl.addEventListener('input', () => renderList(inputEl.value));
      inputEl.addEventListener('keydown', onInputKey);
    } else {
      panel.tabIndex = -1;
      panel.addEventListener('keydown', onInputKey);
    }

    // 定位
    const rect = panel.getBoundingClientRect();
    let left = x;
    let top = y;
    left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 12));
    if (top + rect.height > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - rect.height - 12);
    }
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    requestAnimationFrame(() => panel.classList.add('is-open'));

    this._panel = panel;
    this._panelRestore = restoreFocusTo || targetId;
    this._panelKeyHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeBlockPanel(true);
      }
    };
    document.addEventListener('keydown', this._panelKeyHandler, true);

    if (inputEl) {
      setTimeout(() => inputEl.focus(), 20);
    } else {
      setTimeout(() => panel.focus(), 20);
    }
  }

  closeBlockPanel(restoreFocus = false) {
    if (!this._panel) return;
    const panel = this._panel;
    this._panel = null;
    document.removeEventListener('keydown', this._panelKeyHandler, true);
    panel.classList.remove('is-open');
    setTimeout(() => panel.remove(), 120);
    if (restoreFocus) {
      const id = this._panelRestore;
      const unit = id ? this.findUnitEl(id) : null;
      if (unit) {
        if (unit.tagName === 'TEXTAREA') unit.focus();
        else placeCaretOffset(unit, 'start');
      }
    }
  }

  runCommand(cmdId, targetId) {
    const loc = targetId ? this.locateBlock(targetId) : null;
    const block = loc ? loc.block : null;
    if (cmdId === 'heading') {
      this.openHeadingDialog(targetId);
      return;
    }
    if (cmdId === 'link') {
      this.openLinkDialog({ mode: 'insert', targetId });
      return;
    }
    if (cmdId === 'image') {
      this.openImagePickerFor(targetId);
      return;
    }
    if (cmdId === 'table') {
      const tableBlock = { id: newId('b'), type: 'table', headers: ['列 1', '列 2', '列 3'], rows: [['', '', ''], ['', '', '']] };
      this.insertBlockNearTarget(tableBlock, targetId);
      return;
    }
    if (cmdId === 'hr') {
      if (block && !loc.parentQuote && block.type === 'paragraph' && isEmptyHtml(block.html)) {
        this.beginStructure();
        loc.arr[loc.index] = { id: block.id, type: 'hr' };
        const p = this.makeParagraph();
        loc.arr.splice(loc.index + 1, 0, p);
        this.endStructure({ notify: true, focus: { id: p.id, pos: 'start' } });
        return;
      }
      this.insertBlockNearTarget({ id: newId('b'), type: 'hr' }, targetId);
      return;
    }
    if (block) this.convertBlock(block.id, cmdId);
  }

  insertBlockNearTarget(newBlock, targetId) {
    const loc = targetId ? this.locateBlock(targetId) : null;
    this.beginStructure();
    let topIdx = -1;
    if (loc) {
      const top = loc.parentQuote ? this.topQuoteOf(loc.parentQuote) : loc.block;
      topIdx = this.blocks.findIndex((b) => b.id === top.id);
    }
    let focus = null;
    const isTargetEmpty = loc && !loc.parentQuote && loc.block.type === 'paragraph' && isEmptyHtml(loc.block.html);
    let at;
    if (isTargetEmpty) {
      this.blocks.splice(topIdx, 1, newBlock);
      at = topIdx + 1;
    } else {
      at = topIdx >= 0 ? topIdx + 1 : this.blocks.length;
      this.blocks.splice(at, 0, newBlock);
      at += 1;
    }
    if (newBlock.type === 'hr') {
      if (at >= this.blocks.length || !['paragraph', 'heading'].includes(this.blocks[at].type)) {
        const p = this.makeParagraph();
        this.blocks.splice(at, 0, p);
        focus = { id: p.id, pos: 'start' };
      } else {
        focus = this.defaultFocusForBlock(this.blocks[at], 'start');
      }
    } else if (newBlock.type === 'table') {
      if (at >= this.blocks.length || this.blocks[at].type !== 'paragraph') {
        this.blocks.splice(at, 0, this.makeParagraph());
      }
      focus = { cell: { table: newBlock.id, row: -1, col: 0 }, pos: 'start' };
    } else {
      focus = this.defaultFocusForBlock(newBlock, 'start');
    }
    this.endStructure({ notify: true, focus });
  }

  /* ============================== 图片插入 ============================== */

  async openImagePickerFor(targetId) {
    try {
      const res = await this.ctx.api.assets.choose();
      if (!res || res.canceled) return;
      const alt = (res.name || '').replace(/\.[^.]+$/, '');
      this.insertImages([{ src: res.rel, alt }], { anchorId: targetId || this.activeId });
    } catch (e) {
      toast(e.message || '插入图片失败', 'error');
    }
  }

  async handleImageFiles(files) {
    const list = [...files].filter(isImageFile).slice(0, 12);
    if (!list.length) return;
    if (files.length > 12) toast('一次最多插入 12 张图片，已插入前 12 张', 'info');
    const imported = [];
    for (const f of list) {
      try {
        const buf = await f.arrayBuffer();
        const res = await this.ctx.api.assets.importBytes(f.name || 'image.png', new Uint8Array(buf), f.type || '');
        imported.push({ src: res.rel, alt: (f.name || 'image').replace(/\.[^.]+$/, '') });
      } catch (e) {
        toast(e.message || '图片导入失败', 'error');
      }
    }
    if (imported.length) this.insertImages(imported, { anchorId: this.activeId });
  }

  insertImages(list, opts = {}) {
    if (!list || !list.length) return;
    const imgs = list.map((it) => ({
      id: newId('b'),
      type: 'image',
      src: it.src,
      alt: it.alt || '',
      width: '100%',
      align: 'center'
    }));
    const anchorId = opts.anchorId || this.activeId;
    let topIdx = -1;
    if (anchorId) {
      topIdx = this.blocks.findIndex((b) => b.id === anchorId);
      if (topIdx < 0) {
        const loc = this.locateBlock(anchorId);
        if (loc) {
          const top = loc.parentQuote ? this.topQuoteOf(loc.parentQuote) : loc.block;
          topIdx = this.blocks.findIndex((b) => b.id === top.id);
        }
      }
    }
    this.beginStructure();
    let insertAt;
    const targetEmptyPara = topIdx >= 0 && this.blocks[topIdx].type === 'paragraph' && isEmptyHtml(this.blocks[topIdx].html);
    if (targetEmptyPara) {
      this.blocks.splice(topIdx, 1, ...imgs);
      insertAt = topIdx;
    } else {
      insertAt = topIdx >= 0 ? topIdx + 1 : this.blocks.length;
      this.blocks.splice(insertAt, 0, ...imgs);
    }
    const afterIdx = insertAt + imgs.length;
    let focus;
    if (afterIdx >= this.blocks.length) {
      const p = this.makeParagraph();
      this.blocks.push(p);
      focus = { id: p.id, pos: 'start' };
    } else if (this.blocks[afterIdx].type === 'paragraph' && (targetEmptyPara || isEmptyHtml(this.blocks[afterIdx].html))) {
      focus = { id: this.blocks[afterIdx].id, pos: 'start' };
    } else if (this.blocks[afterIdx].type === 'paragraph') {
      focus = { id: this.blocks[afterIdx].id, pos: 'start' };
    } else {
      const p = this.makeParagraph();
      this.blocks.splice(afterIdx, 0, p);
      focus = { id: p.id, pos: 'start' };
    }
    this.endStructure({ notify: true, focus });
    const last = imgs[imgs.length - 1];
    const el = this.mount.querySelector(`.blk[data-id="${CSS.escape(last.id)}"]`);
    if (el) this.scrollIntoViewEl(el);
  }

  removeBlockById(id) {
    const loc = this.locateBlock(id);
    if (!loc) return;
    this.beginStructure();
    loc.arr.splice(loc.index, 1);
    if (loc.parentQuote && loc.parentQuote.children.length === 0) {
      const pq = this.locateBlock(loc.parentQuote.id);
      if (pq) pq.arr.splice(pq.index, 1);
    }
    if (this.blocks.length === 0) this.blocks.push(this.makeParagraph());
    this.selectedId = null;
    this.activeId = null;
    let focus = null;
    const container = loc.parentQuote ? loc.parentQuote.children : this.blocks;
    const candidate = container[loc.index] || container[loc.index - 1] || this.blocks[0];
    if (candidate) focus = this.defaultFocusForBlock(candidate, 'start');
    this.endStructure({ notify: true, focus });
  }

  /* ============================== 粘贴 ============================== */

  _onPaste(e) {
    if (this.preview) {
      e.preventDefault();
      return;
    }
    const t = e.target;
    const unit = t && t.dataset ? t.dataset.unit : null;
    if (unit === 'code') return; // 代码框使用原生纯文本粘贴
    if (unit !== 'text' && unit !== 'list-item' && unit !== 'cell') return;
    const cd = e.clipboardData;
    if (!cd) return;

    const files = [...(cd.files || [])];
    if (files.some(isImageFile)) {
      e.preventDefault();
      this.handleImageFiles(files);
      return;
    }

    const html = cd.getData('text/html');
    const text = cd.getData('text/plain');

    // 富文本块级粘贴（仅顶层文本块）
    if (unit === 'text' && html && !t.closest('.blk-quote') && /<(p|div|h[1-6]|li|ul|ol|blockquote|pre|table|tr|td|section|article)[\s>]/i.test(html)) {
      e.preventDefault();
      const blocks = this.blocksFromExternalHtml(html, text);
      if (blocks.length) {
        this.insertExternalBlocks(blocks, t);
        return;
      }
    }

    if (html) {
      e.preventDefault();
      const clean = sanitizeInlineHtml(html);
      if (clean.replace(/<[^>]+>/g, '').trim() || clean.includes('<img')) {
        insertHtmlAtCaret(clean);
      } else if (text) {
        insertHtmlAtCaret(escapeHtml(text).replace(/\r?\n/g, '<br>'));
      }
      this.syncFromDom(t, unit);
      this.afterUserEdit();
    } else if (text) {
      e.preventDefault();
      insertHtmlAtCaret(escapeHtml(text).replace(/\r?\n/g, '<br>'));
      this.syncFromDom(t, unit);
      this.afterUserEdit();
    }
  }

  blocksFromExternalHtml(html, fallbackText = '') {
    let doc;
    try {
      doc = new DOMParser().parseFromString(html, 'text/html');
    } catch (e) {
      doc = null;
    }
    if (!doc || !doc.body) {
      return String(fallbackText || '')
        .split(/\n{2,}/)
        .filter((s) => s.trim())
        .map((p) => ({ type: 'paragraph', html: escapeHtml(p).replace(/\n/g, '<br>') }));
    }
    const out = [];
    const inlineOf = (node) => sanitizeInlineHtml(node.innerHTML || '');
    const listFrom = (el, ordered) => {
      const items = [];
      for (const li of [...el.children].filter((c) => c.tagName === 'LI')) {
        let checked = null;
        const cb = li.querySelector(':scope > input[type="checkbox"]');
        if (cb) {
          checked = cb.hasAttribute('checked');
          cb.remove();
        }
        let html = inlineOf(li);
        if (checked === null) {
          const m = /^\[([ xX])\]\s+/.exec(htmlToPlainText(html));
          if (m) {
            checked = m[1].toLowerCase() === 'x';
            html = html.replace(/^\[[ xX]\]\s+/, '');
          }
        }
        items.push({ html, checked });
      }
      return items.length ? { type: 'list', ordered, items } : null;
    };
    const walk = (parent) => {
      for (const node of parent.childNodes) {
        if (node.nodeType === 3) {
          const txt = node.textContent.trim();
          if (txt) out.push({ type: 'paragraph', html: escapeHtml(txt) });
          continue;
        }
        if (node.nodeType !== 1) continue;
        const tag = node.tagName.toLowerCase();
        if (['script', 'style', 'meta', 'link', 'head', 'title', 'noscript'].includes(tag)) continue;
        if (/^h[1-6]$/.test(tag)) {
          const html = inlineOf(node);
          if (html.trim()) out.push({ type: 'heading', level: parseInt(tag[1], 10), html });
        } else if (tag === 'p') {
          const imgs = [...node.querySelectorAll('img')];
          const textOnly = (node.textContent || '').replace(/\s+/g, '');
          if (imgs.length === 1 && !textOnly) {
            const src = imgs[0].getAttribute('src') || '';
            if (/^https?:/i.test(src)) out.push({ type: 'image', src, alt: imgs[0].getAttribute('alt') || '', width: '100%', align: 'center' });
          } else {
            const html = inlineOf(node);
            if (html.trim()) out.push({ type: 'paragraph', html });
          }
        } else if (['div', 'section', 'article', 'main', 'header', 'footer', 'figure'].includes(tag)) {
          const hasBlockChild = [...node.children].some((c) => /^(p|div|h[1-6]|ul|ol|li|blockquote|pre|table|section|article)$/i.test(c.tagName));
          if (hasBlockChild) walk(node);
          else {
            const html = inlineOf(node);
            if (html.trim()) out.push({ type: 'paragraph', html });
          }
        } else if (tag === 'blockquote') {
          walk(node);
        } else if (tag === 'pre') {
          const code = node.textContent || '';
          const codeEl = node.querySelector('code');
          const cls = `${(codeEl && codeEl.className) || ''} ${node.className || ''}`;
          const m = /(?:language|lang)-([a-z0-9+#_-]+)/i.exec(cls);
          out.push({ type: 'code', lang: m ? normalizeLang(m[1]) : 'plaintext', code: code.replace(/\n$/, '') });
        } else if (tag === 'ul' || tag === 'ol') {
          const l = listFrom(node, tag === 'ol');
          if (l) out.push(l);
        } else if (tag === 'table') {
          const rows = [...node.querySelectorAll('tr')]
            .map((tr) => [...tr.children].filter((c) => /^(TD|TH)$/i.test(c.tagName)).map((c) => sanitizeInlineHtml(c.innerHTML)))
            .filter((r) => r.length);
          if (rows.length) out.push({ type: 'table', headers: rows[0], rows: rows.slice(1) });
        } else if (tag === 'img') {
          const src = node.getAttribute('src') || '';
          if (/^https?:/i.test(src)) out.push({ type: 'image', src, alt: node.getAttribute('alt') || '', width: '100%', align: 'center' });
        } else if (tag === 'br' || tag === 'hr') {
          /* ignore */
        } else {
          const html = inlineOf(node);
          if (html.trim()) out.push({ type: 'paragraph', html });
        }
      }
    };
    walk(doc.body);
    return out.filter((b) => !(b.type === 'paragraph' && !(b.html || '').trim()));
  }

  insertExternalBlocks(blocks, targetEl) {
    const loc = this.locateBlock(targetEl.dataset.id);
    if (!loc) return;
    const normalized = this.normalizeBlocks(blocks);
    if (!normalized.length) return;
    this.beginStructure();
    let inserted;
    const targetEmpty = loc.block.type === 'paragraph' && isEmptyHtml(loc.block.html) && loc.arr === this.blocks;
    if (targetEmpty) {
      loc.arr.splice(loc.index, 1, ...normalized);
      inserted = normalized;
    } else {
      loc.arr.splice(loc.index + 1, 0, ...normalized);
      inserted = normalized;
    }
    const last = normalized[normalized.length - 1];
    let focus;
    if (last.type === 'paragraph') {
      focus = { id: last.id, pos: 'end' };
    } else if (last.type === 'heading' || last.type === 'list' || last.type === 'code') {
      focus = this.defaultFocusForBlock(last, 'end');
    } else {
      const p = this.makeParagraph();
      const lastLoc = this.locateBlock(last.id);
      (lastLoc ? lastLoc.arr : this.blocks).splice((lastLoc ? lastLoc.index : this.blocks.length - 1) + 1, 0, p);
      focus = { id: p.id, pos: 'start' };
    }
    this.endStructure({ notify: true, focus });
  }

  /* ============================== 对外查询 ============================== */

  getOutline() {
    const list = [];
    for (const b of this.blocks) {
      if (b.type === 'heading') {
        list.push({ id: b.id, level: b.level, text: htmlToPlainText(b.html || '').trim() || '未命名标题' });
      }
    }
    return list;
  }

  getContextInfo() {
    const ae = document.activeElement;
    if (!ae || !this.mount.contains(ae) || !ae.dataset) return null;
    const unit = ae.dataset.unit;
    if (unit === 'code') {
      const loc = this.locateBlock(ae.dataset.id);
      return { type: 'code', lang: loc ? loc.block.lang : 'plaintext' };
    }
    if (unit === 'list-item') return { type: 'list' };
    if (unit === 'cell') return { type: 'table' };
    const loc = this.locateBlock(ae.dataset.id);
    if (!loc) return null;
    if (loc.parentQuote) return { type: 'quote' };
    if (loc.block.type === 'heading') return { type: 'heading', level: loc.block.level };
    return { type: 'paragraph' };
  }

  /** 滚动定位到指定标题（大纲点击） */
  scrollToBlock(id) {
    const sel = CSS.escape(id);
    const el = this.mount.querySelector(`.blk[data-id="${sel}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    el.classList.add('is-flash');
    setTimeout(() => el.classList.remove('is-flash'), 1100);
  }
}

export { BLOCK_COMMANDS };
