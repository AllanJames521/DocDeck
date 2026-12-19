/**
 * 编辑器顶部 Markdown 操作工具栏：
 *  - 缩进 / 反缩进、加粗、斜体、下划线、删除线、行内代码、文字颜色
 *  - 标题上下文：对齐方式、行高亮开关与高亮颜色
 *  - 插入链接、一键复制整篇文档
 * 按钮通过 editor 暴露的格式 API 作用于当前选区 / 光标，激活态随选区实时更新。
 */
import { icon } from '../icons.js';
import { escapeHtml } from '../lib/dom.js';
import { toast } from '../dialogs.js';
import { normalizeColor, DEFAULT_HEADING_HL } from '../lib/markdown.js';
import { copyWholeDocument } from './clipboard.js';

const TEXT_COLORS = ['#1c2230', '#e5484d', '#d9480f', '#c98a00', '#2f9e44', '#0c8599', '#2f6bff', '#7048e8', '#c2255c', '#8b94a7'];
const HEADING_HL_COLORS = ['#fff3b0', '#dbeafe', '#dcfce7', '#fee2e2', '#ede9fe', '#fce7f3'];

export class EditorToolbar {
  constructor({ host, editor }) {
    this.host = host;
    this.editor = editor;
    this._popover = null;
    this._popCleanup = null;
    this._raf = 0;
    this._bound = false;
    this.render();
    this.bind();
    this.refresh();
  }

  render() {
    const btn = (cmd, iconName, title, extra = '') =>
      `<button type="button" class="md-tb-btn${extra}" data-cmd="${cmd}" title="${title}" aria-label="${title}">${icon(iconName, 16)}</button>`;
    this.host.innerHTML = `
      <div class="md-tb-group" role="group" aria-label="缩进">
        ${btn('indent', 'indent', '增加缩进')}
        ${btn('outdent', 'outdent', '减少缩进')}
      </div>
      <span class="md-tb-sep" aria-hidden="true"></span>
      <div class="md-tb-group" role="group" aria-label="文字样式">
        ${btn('bold', 'bold', '加粗（Ctrl+B）')}
        ${btn('italic', 'italic', '斜体（Ctrl+I）')}
        ${btn('underline', 'underline', '下划线（Ctrl+U）')}
        ${btn('strike', 'strike', '删除线（Ctrl+Shift+X）')}
        ${btn('code', 'code', '行内代码（Ctrl+E）')}
        <button type="button" class="md-tb-btn md-tb-color" data-action="text-color" title="文字颜色" aria-label="文字颜色">
          <span class="md-color-a">A</span>
          <span class="md-color-bar" id="md-color-bar"></span>
          ${icon('chevronDown', 11)}
        </button>
      </div>
      <span class="md-tb-sep" aria-hidden="true"></span>
      <div class="md-tb-group" role="group" aria-label="链接">
        ${btn('link', 'link', '插入链接（Ctrl+K）')}
      </div>
      <span class="md-tb-sep md-tb-heading-sep" data-group="heading" aria-hidden="true" hidden></span>
      <div class="md-tb-group md-tb-heading" data-group="heading" role="group" aria-label="标题设置" hidden>
        <button type="button" class="md-tb-btn" data-heading-align="left" title="标题居左" aria-label="标题居左">${icon('alignLeft', 16)}</button>
        <button type="button" class="md-tb-btn" data-heading-align="center" title="标题居中" aria-label="标题居中">${icon('alignCenter', 16)}</button>
        <button type="button" class="md-tb-btn" data-heading-align="right" title="标题居右" aria-label="标题居右">${icon('alignRight', 16)}</button>
        <button type="button" class="md-tb-btn" data-heading-align="justify" title="标题两端对齐" aria-label="标题两端对齐">${icon('alignJustify', 16)}</button>
        <button type="button" class="md-tb-btn md-tb-hl" data-action="heading-hl" title="切换标题行高亮" aria-label="切换标题行高亮">${icon('highlight', 15)}<span>高亮</span></button>
        <button type="button" class="md-tb-btn md-tb-color" data-action="heading-hl-color" title="标题高亮颜色" aria-label="标题高亮颜色">
          <span class="md-color-bar md-hl-bar" id="md-hl-bar"></span>
          ${icon('chevronDown', 11)}
        </button>
      </div>
      <div class="md-tb-spacer"></div>
      <div class="md-mode-switch" role="group" aria-label="编辑与预览切换">
        <button type="button" class="md-mode-btn is-active" data-mode="edit" aria-pressed="true" title="编辑模式：可正常编辑">${icon('pencil', 13)}<span>编辑</span></button>
        <button type="button" class="md-mode-btn" data-mode="preview" aria-pressed="false" title="预览模式：只读不可编辑">${icon('eye', 13)}<span>预览</span></button>
      </div>
      <button type="button" class="md-tb-copy" data-action="copy-all" title="一键复制整篇文档（Ctrl+Shift+C），粘贴到外部保留结构与格式">
        ${icon('copy', 14)}<span>复制全文</span>
      </button>`;
  }

  bind() {
    if (this._bound) return;
    this._bound = true;
    const host = this.host;
    // 阻止按钮按下时抢走编辑器焦点 / 选区（颜色输入框除外）
    host.addEventListener('mousedown', (e) => {
      const btn = e.target.closest('button');
      if (btn) e.preventDefault();
    });
    host.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      this.handleClick(btn);
    });
    const schedule = () => this.scheduleRefresh();
    document.addEventListener('selectionchange', schedule);
    document.addEventListener('docdeck:previewchange', schedule);
    const mount = this.editor.mount;
    if (mount) {
      ['keyup', 'mouseup', 'focusin', 'input'].forEach((ev) => mount.addEventListener(ev, schedule, true));
    }
  }

  scheduleRefresh() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.refresh();
    });
  }

  refresh() {
    if (!this.host) return;
    const st = this.editor.getFormatState();
    const ed = st.inEditable;
    const preview = this.editor.isPreview();
    this.host.classList.toggle('is-disabled', !ed);
    this.host.classList.toggle('is-preview', preview);
    this.host.querySelectorAll('[data-mode]').forEach((b) => {
      const on = (b.dataset.mode === 'preview') === preview;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const setActive = (sel, on) => {
      const el = this.host.querySelector(sel);
      if (el) {
        el.classList.toggle('is-active', Boolean(on));
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    };
    ['indent', 'outdent', 'bold', 'italic', 'underline', 'strike', 'code', 'link'].forEach((cmd) => {
      const el = this.host.querySelector(`[data-cmd="${cmd}"]`);
      if (el) el.disabled = !ed;
    });
    setActive('[data-cmd="bold"]', st.bold);
    setActive('[data-cmd="italic"]', st.italic);
    setActive('[data-cmd="underline"]', st.underline);
    setActive('[data-cmd="strike"]', st.strike);
    setActive('[data-cmd="code"]', st.code);
    setActive('[data-cmd="link"]', st.link);
    const colorBtn = this.host.querySelector('[data-action="text-color"]');
    if (colorBtn) {
      colorBtn.disabled = !ed;
      colorBtn.classList.toggle('has-color', Boolean(st.color));
      const bar = this.host.querySelector('#md-color-bar');
      if (bar) bar.style.background = st.color || 'currentColor';
    }
    // 标题上下文
    this.host.querySelectorAll('[data-group="heading"]').forEach((el) => {
      el.hidden = !st.inHeading;
    });
    if (st.inHeading) {
      this.host.querySelectorAll('[data-heading-align]').forEach((b) => {
        const on = b.dataset.headingAlign === st.headingAlign;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      const hlBtn = this.host.querySelector('[data-action="heading-hl"]');
      if (hlBtn) {
        hlBtn.classList.toggle('is-active', st.headingHighlight);
        hlBtn.setAttribute('aria-pressed', st.headingHighlight ? 'true' : 'false');
      }
      const hlBar = this.host.querySelector('#md-hl-bar');
      if (hlBar) hlBar.style.background = st.headingHighlightColor || DEFAULT_HEADING_HL;
    }
  }

  handleClick(btn) {
    if (btn.dataset.mode) {
      this.editor.setPreview(btn.dataset.mode === 'preview');
      this.scheduleRefresh();
      return;
    }
    const cmd = btn.dataset.cmd;
    const action = btn.dataset.action;
    const st = this.editor.getFormatState();
    if (cmd) {
      if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline' || cmd === 'strike' || cmd === 'code') {
        this.editor.toggleInline(cmd);
        this.scheduleRefresh();
        return;
      }
      if (cmd === 'indent') {
        this.editor.indentSelection(false);
        this.scheduleRefresh();
        return;
      }
      if (cmd === 'outdent') {
        this.editor.indentSelection(true);
        this.scheduleRefresh();
        return;
      }
      if (cmd === 'link') {
        this.editor.openLinkDialog({ mode: 'insert' });
        return;
      }
    }
    if (action === 'copy-all') {
      this.copyAll();
      return;
    }
    if (action === 'text-color') {
      const target = this.editor.captureEditableTarget();
      if (!target) {
        toast('请先在正文中选中文字或放置光标', 'info', 1800);
        return;
      }
      this.openColorPopover(btn, {
        title: '文字颜色',
        current: st.color,
        colors: TEXT_COLORS,
        resetLabel: '恢复默认颜色',
        onPick: (color) => {
          this.editor.applyTextColor(color, target);
          this.scheduleRefresh();
        },
        onReset: () => {
          this.editor.clearTextColor(target);
          this.scheduleRefresh();
        }
      });
      return;
    }
    if (action === 'heading-hl') {
      if (!st.inHeading || !st.headingId) return;
      this.editor.setHeadingProps(st.headingId, { highlight: !st.headingHighlight });
      this.scheduleRefresh();
      return;
    }
    if (action === 'heading-hl-color') {
      if (!st.inHeading || !st.headingId) return;
      const headingId = st.headingId;
      this.openColorPopover(btn, {
        title: '标题高亮颜色',
        current: st.headingHighlightColor || DEFAULT_HEADING_HL,
        colors: HEADING_HL_COLORS,
        resetLabel: '默认高亮色',
        onPick: (color) => {
          this.editor.setHeadingProps(headingId, { highlight: true, highlightColor: color });
          this.scheduleRefresh();
        },
        onReset: () => {
          this.editor.setHeadingProps(headingId, { highlightColor: DEFAULT_HEADING_HL });
          this.scheduleRefresh();
        }
      });
      return;
    }
    if (btn.dataset.headingAlign) {
      if (!st.inHeading || !st.headingId) return;
      this.editor.setHeadingProps(st.headingId, { align: btn.dataset.headingAlign });
      this.scheduleRefresh();
    }
  }

  async copyAll() {
    if (this._copying) return;
    this._copying = true;
    try {
      const res = await copyWholeDocument(this.editor);
      toast(`已复制整篇文档（${res.blocks} 个内容块，约 ${res.chars} 字符）`, 'success', 2200);
    } catch (e) {
      toast((e && e.message) || '复制失败，请重试', 'error');
    } finally {
      this._copying = false;
    }
  }

  closePopover() {
    if (this._popCleanup) {
      try {
        this._popCleanup();
      } catch (e) { /* ignore */ }
      this._popCleanup = null;
    }
    if (this._popover) {
      const p = this._popover;
      this._popover = null;
      p.classList.remove('is-open');
      setTimeout(() => p.remove(), 120);
    }
  }

  openColorPopover(anchor, { title = '颜色', current = '', colors = TEXT_COLORS, resetLabel = '恢复默认', onPick, onReset } = {}) {
    this.closePopover();
    const pop = document.createElement('div');
    pop.className = 'md-color-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', title);
    const cur = normalizeColor(current);
    const inputDefault = cur || colors[0] || '#2f6bff';
    pop.innerHTML = `
      <div class="md-color-pop-title">${escapeHtml(title)}</div>
      <div class="md-color-grid" role="group" aria-label="预设颜色">
        ${colors
          .map(
            (c) =>
              `<button type="button" class="md-color-swatch${cur && cur === c.toLowerCase() ? ' is-active' : ''}" data-color="${c}" style="--swatch:${c}" title="${c}" aria-label="颜色 ${c}"><span></span></button>`
          )
          .join('')}
      </div>
      <div class="md-color-custom">
        <span class="md-color-custom-label">自定义颜色</span>
        <input type="color" class="md-color-input" value="${inputDefault}" aria-label="自定义颜色">
      </div>
      <div class="md-color-pop-foot">
        <button type="button" class="md-color-reset" data-color-reset>${escapeHtml(resetLabel)}</button>
      </div>`;
    document.body.appendChild(pop);
    pop.addEventListener('mousedown', (e) => {
      if (!e.target.closest('input[type="color"]')) e.preventDefault();
    });
    pop.addEventListener('click', (e) => {
      const sw = e.target.closest('[data-color]');
      if (sw) {
        const c = sw.dataset.color;
        this.closePopover();
        if (onPick) onPick(c);
        return;
      }
      if (e.target.closest('[data-color-reset]')) {
        this.closePopover();
        if (onReset) onReset();
      }
    });
    const colorInput = pop.querySelector('input[type="color"]');
    colorInput.addEventListener('change', () => {
      const c = normalizeColor(colorInput.value);
      if (c) {
        this.closePopover();
        if (onPick) onPick(c);
      }
    });
    const rect = anchor.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    let left = rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - pr.width - 10));
    let top = rect.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) top = Math.max(8, rect.top - pr.height - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    requestAnimationFrame(() => pop.classList.add('is-open'));
    const onDocDown = (e) => {
      if (!pop.contains(e.target) && !anchor.contains(e.target)) this.closePopover();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closePopover();
      }
    };
    setTimeout(() => {
      document.addEventListener('mousedown', onDocDown, true);
      document.addEventListener('keydown', onKey, true);
    }, 0);
    this._popCleanup = () => {
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
    this._popover = pop;
  }
}
