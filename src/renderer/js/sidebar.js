/** 左侧导航栏：工作区卡片、目录树、搜索、拖拽移动与右键菜单 */
import { icon, LOGO_SVG } from './icons.js';
import { escapeHtml as esc, debounce, formatShortDate } from './lib/dom.js';
import { openPopupMenu, toast } from './dialogs.js';

export class Sidebar {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.rootEl
   * @param {object} opts.ctx  { getConfig, actions }
   */
  constructor({ rootEl, ctx }) {
    this.el = rootEl;
    this.ctx = ctx;
    this.actions = ctx.actions;
    this.state = { workspace: null, activeDocRel: null, searching: false };
    this.query = '';
    this.results = [];
    this.searchSeq = 0;
    this.expanded = { ...(ctx.getConfig().expanded || {}) };
    this._buildShell();
    this._bind();
    this.renderAll();
  }

  _buildShell() {
    this.el.innerHTML = `
      <div class="sidebar-top" id="sidebar-top"></div>
      <div class="sidebar-tools">
        <div class="search-box">
          ${icon('search', 15, 'search-ico')}
          <input id="search-input" class="search-input" type="text" placeholder="搜索标题或正文" autocomplete="off" spellcheck="false" aria-label="搜索文档">
          <button type="button" class="search-clear" id="search-clear" hidden aria-label="清除搜索">${icon('x', 13)}</button>
        </div>
        <button type="button" class="tool-btn" id="btn-new-doc" title="新建文档（Ctrl+N）" aria-label="新建文档">${icon('filePlus', 17)}</button>
        <button type="button" class="tool-btn" id="btn-new-group" title="新建分组（Ctrl+Shift+N）" aria-label="新建分组">${icon('folderPlus', 17)}</button>
      </div>
      <div class="sidebar-body" id="sidebar-body">
        <div class="tree" id="tree-root" role="tree" aria-label="文档目录"></div>
        <div class="search-results" id="search-results" hidden></div>
      </div>
      <div class="sidebar-foot">
        <button type="button" class="side-foot-btn" id="btn-settings">${icon('settings', 16)}<span>设置</span></button>
        <button type="button" class="side-foot-btn side-foot-icon" id="btn-foot-explorer" title="打开工作区文件夹">${icon('external', 15)}</button>
      </div>
    `;
    this.topEl = this.el.querySelector('#sidebar-top');
    this.treeEl = this.el.querySelector('#tree-root');
    this.resultsEl = this.el.querySelector('#search-results');
    this.searchInput = this.el.querySelector('#search-input');
    this.searchClear = this.el.querySelector('#search-clear');
    this.bodyEl = this.el.querySelector('#sidebar-body');
  }

  _bind() {
    this.el.querySelector('#btn-new-doc').addEventListener('click', () => {
      if (!this.state.workspace) return;
      this.actions.onNewDoc(this.currentGroupForCreate());
    });
    this.el.querySelector('#btn-new-group').addEventListener('click', () => {
      if (!this.state.workspace) return;
      this.actions.onNewGroup(this.currentGroupForCreate());
    });
    this.el.querySelector('#btn-settings').addEventListener('click', () => this.actions.onOpenSettings());
    this.el.querySelector('#btn-foot-explorer').addEventListener('click', () => {
      if (this.state.workspace) this.actions.onOpenExplorer('');
    });

    this.searchInput.addEventListener('input', () => {
      this.query = this.searchInput.value;
      this.searchClear.hidden = this.query.length === 0;
      this._debouncedSearch();
    });
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.clearSearch(true);
      }
    });
    this.searchClear.addEventListener('click', () => this.clearSearch(true));

    // 工作区卡片按钮
    this.topEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ws-act]');
      if (btn) {
        e.stopPropagation();
        if (btn.dataset.wsAct === 'explorer') this.actions.onOpenExplorer('');
        else if (btn.dataset.wsAct === 'switch') this.actions.onSwitchWorkspace();
      }
    });

    // 目录树点击（事件委托）
    this.treeEl.addEventListener('click', (e) => {
      const actBtn = e.target.closest('[data-act]');
      const row = e.target.closest('.tree-row');
      const ws = this.state.workspace;
      if (!ws) return;
      if (actBtn) {
        e.stopPropagation();
        const act = actBtn.dataset.act;
        if (act === 'empty-pick') {
          this.actions.onSwitchWorkspace();
          return;
        }
        if (act === 'empty-new-doc') {
          this.actions.onNewDoc('');
          return;
        }
        if (act === 'empty-new-group') {
          this.actions.onNewGroup('');
          return;
        }
        if (!row) return;
        const node = this.findNode(row.dataset.rel);
        if (!node) return;
        if (act === 'toggle') {
          this.toggleGroup(node.rel);
        } else if (act === 'new-doc') {
          this.setExpanded(node.rel, true);
          this.actions.onNewDoc(node.rel);
        } else if (act === 'new-group') {
          this.setExpanded(node.rel, true);
          this.actions.onNewGroup(node.rel);
        } else if (act === 'more') {
          const rect = actBtn.getBoundingClientRect();
          this.openNodeMenu(node, { x: rect.left, y: rect.bottom + 4, anchor: actBtn, align: 'left' });
        }
        return;
      }
      if (!row) return;
      const node = this.findNode(row.dataset.rel);
      if (!node) return;
      if (node.type === 'group') this.toggleGroup(node.rel);
      else this.actions.onOpenDoc(node.rel);
    });

    this.treeEl.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.tree-row');
      if (!row) return;
      e.preventDefault();
      const node = this.findNode(row.dataset.rel);
      if (node) this.openNodeMenu(node, { x: e.clientX, y: e.clientY });
    });

    // 搜索结果点击
    this.resultsEl.addEventListener('click', (e) => {
      const item = e.target.closest('.search-item');
      if (item) {
        const rel = item.dataset.rel;
        this.clearSearch(false, true);
        this.actions.onOpenDoc(rel);
        return;
      }
      const clear = e.target.closest('[data-act="clear-search"]');
      if (clear) this.clearSearch(true);
    });

    // 拖拽移动
    this.treeEl.addEventListener('dragstart', (e) => this._onDragStart(e));
    this.treeEl.addEventListener('dragend', () => this._clearDragClasses());
    this.treeEl.addEventListener('dragover', (e) => this._onDragOver(e));
    this.treeEl.addEventListener('dragleave', (e) => this._onDragLeave(e));
    this.treeEl.addEventListener('drop', (e) => this._onDrop(e));
    this.topEl.addEventListener('dragover', (e) => this._onDragOver(e));
    this.topEl.addEventListener('dragleave', (e) => this._onDragLeave(e));
    this.topEl.addEventListener('drop', (e) => this._onDrop(e));
  }

  _debouncedSearch = debounce(() => this.runSearch(), 240);

  currentGroupForCreate() {
    // 若当前打开的文档位于某个分组中，则在文档所在分组中新建
    const rel = this.state.activeDocRel;
    if (!rel) return '';
    const i = rel.lastIndexOf('/');
    if (i > 0) return rel.slice(0, i);
    return rel === '' ? '' : '';
  }

  /* ------------------------------ 状态同步 ------------------------------ */

  setWorkspace(ws) {
    this.state.workspace = ws;
    this.expanded = { ...(this.ctx.getConfig().expanded || {}) };
    this.renderTop();
    this.renderAll();
  }

  updateWorkspace(ws) {
    this.state.workspace = ws;
    this.renderTop();
    if (this.query.trim()) {
      // 搜索结果随文件变化刷新
      this.runSearch(true);
    }
    this.renderTree();
  }

  syncExpandedFromConfig() {
    this.expanded = { ...(this.ctx.getConfig().expanded || {}) };
  }

  setActiveDoc(rel) {
    this.state.activeDocRel = rel || null;
    if (rel) {
      // 自动展开当前文档的所有祖先分组
      const parts = rel.split('/');
      for (let i = 1; i < parts.length; i += 1) {
        const prefix = parts.slice(0, i).join('/');
        if (this.expanded[prefix] !== true) {
          this.expanded[prefix] = true;
          this.actions.setExpanded(prefix, true);
        }
      }
    }
    this.renderTree();
  }

  renderAll() {
    this.renderTop();
    if (this.query.trim()) {
      this.resultsEl.hidden = false;
      this.treeEl.hidden = true;
    } else {
      this.resultsEl.hidden = true;
      this.treeEl.hidden = false;
      this.renderTree();
    }
  }

  renderTop() {
    const ws = this.state.workspace;
    if (!ws) {
      this.topEl.innerHTML = `
        <div class="ws-card ws-card-empty">
          <div class="ws-logo">${LOGO_SVG}</div>
          <div class="ws-meta"><div class="ws-name">文档舱</div><div class="ws-path">尚未选择存储目录</div></div>
        </div>`;
      return;
    }
    this.topEl.innerHTML = `
      <div class="ws-card" id="ws-card" title="工作区：${esc(ws.root)}&#10;将文档或分组拖到此处可移动到根目录">
        <div class="ws-logo">${LOGO_SVG}</div>
        <div class="ws-meta">
          <div class="ws-name" title="${esc(ws.name)}">${esc(ws.name)}</div>
          <div class="ws-path" title="${esc(ws.root)}">${esc(ws.root)}</div>
        </div>
        <div class="ws-actions">
          <button type="button" class="icon-btn ws-btn" data-ws-act="explorer" title="在文件管理器中打开存储目录" aria-label="打开存储目录">${icon('external', 15)}</button>
          <button type="button" class="icon-btn ws-btn" data-ws-act="switch" title="切换工作区" aria-label="切换工作区">${icon('folderOpen', 15)}</button>
        </div>
      </div>`;
  }

  renderTree() {
    const ws = this.state.workspace;
    if (!ws) {
      this.treeEl.innerHTML = `
        <div class="tree-welcome">
          <div class="tree-welcome-ico">${icon('layers', 30)}</div>
          <div class="tree-welcome-title">还没有工作区</div>
          <div class="tree-welcome-desc">选择一个本地文件夹作为存储根目录，所有文档都会以 Markdown 文件保存在其中。</div>
          <button type="button" class="btn btn-primary btn-sm" data-act="empty-pick">选择存储文件夹</button>
        </div>`;
      return;
    }
    const children = ws.tree && ws.tree.children ? ws.tree.children : [];
    if (!children.length) {
      this.treeEl.innerHTML = `
        <div class="tree-welcome">
          <div class="tree-welcome-ico">${icon('fileText', 30)}</div>
          <div class="tree-welcome-title">工作区是空的</div>
          <div class="tree-welcome-desc">新建一个分组来整理文档，或者直接创建你的第一篇文档。</div>
          <div class="tree-welcome-actions">
            <button type="button" class="btn btn-primary btn-sm" data-act="empty-new-doc">${icon('filePlus', 14)} 新建文档</button>
            <button type="button" class="btn btn-soft btn-sm" data-act="empty-new-group">${icon('folderPlus', 14)} 新建分组</button>
          </div>
        </div>`;
      return;
    }
    const html = children.map((n) => this._renderNode(n, 0)).join('');
    this.treeEl.innerHTML = `<div class="tree-list">${html}</div><div class="tree-drop-root" data-drop-root="1">拖到此处移动到根目录</div>`;
  }

  _renderNode(n, depth) {
    const escRel = esc(n.rel);
    if (n.type === 'group') {
      const key = this.expanded[n.rel];
      const isOpen = key === true || (key === undefined && depth === 0);
      const childHtml = isOpen
        ? n.children.length
          ? n.children.map((c) => this._renderNode(c, depth + 1)).join('')
          : `<div class="tree-empty-inline" style="--depth:${depth + 1}">空分组</div>`
        : '';
      return `<div class="tree-branch">
        <div class="tree-row tree-group" role="treeitem" aria-expanded="${isOpen}" data-type="group" data-rel="${escRel}" draggable="true" style="--depth:${depth}" title="${esc(n.name)}">
          <button type="button" class="tree-toggle${isOpen ? ' is-open' : ''}" data-act="toggle" tabindex="-1" aria-label="${isOpen ? '折叠' : '展开'}">${icon('chevronRight', 14)}</button>
          <span class="tree-ico folder">${icon(isOpen ? 'folderOpen' : 'folder', 16)}</span>
          <span class="tree-label">${esc(n.name)}</span>
          <span class="row-actions">
            <button type="button" class="row-btn" data-act="new-doc" title="新建文档" tabindex="-1" aria-label="新建文档">${icon('filePlus', 14)}</button>
            <button type="button" class="row-btn" data-act="new-group" title="新建子分组" tabindex="-1" aria-label="新建子分组">${icon('folderPlus', 14)}</button>
            <button type="button" class="row-btn" data-act="more" title="更多操作" tabindex="-1" aria-label="更多操作">${icon('more', 14)}</button>
          </span>
        </div>
        ${childHtml}
      </div>`;
    }
    const active = this.state.activeDocRel === n.rel ? ' is-active' : '';
    const tip = `${n.rel}\n修改时间：${formatShortDate(n.mtimeMs)}`;
    return `<div class="tree-row tree-doc${active}" role="treeitem" data-type="doc" data-rel="${escRel}" draggable="true" style="--depth:${depth}" title="${esc(tip)}">
      <span class="tree-toggle tree-toggle-placeholder"></span>
      <span class="tree-ico doc">${icon('fileText', 15)}</span>
      <span class="tree-label">${esc(n.name)}</span>
      <span class="row-actions">
        <button type="button" class="row-btn" data-act="more" title="更多操作" tabindex="-1" aria-label="更多操作">${icon('more', 14)}</button>
      </span>
    </div>`;
  }

  /* ------------------------------ 树数据查询 ------------------------------ */

  findNode(rel) {
    const ws = this.state.workspace;
    if (!ws || !ws.tree) return null;
    const target = String(rel || '');
    let found = null;
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.rel === target) {
          found = n;
          return;
        }
        if (n.type === 'group' && n.children) walk(n.children);
        if (found) return;
      }
    };
    walk(ws.tree.children || []);
    return found;
  }

  toggleGroup(rel) {
    const key = this.expanded[rel];
    // 与渲染逻辑保持一致：未设置时顶层分组默认展开
    const node = this.findNode(rel);
    const depth = rel.split('/').length - 1;
    const currentlyOpen = key === true || (key === undefined && depth === 0);
    this.setExpanded(rel, !currentlyOpen);
    if (node) this.renderTree();
  }

  setExpanded(rel, open) {
    this.expanded[rel] = Boolean(open);
    this.actions.setExpanded(rel, Boolean(open));
  }

  setCollapsedGroupsState(obj) {
    this.expanded = { ...obj };
    this.renderTree();
  }

  /* ------------------------------ 搜索 ------------------------------ */

  async runSearch(silent = false) {
    const q = this.query.trim();
    const seq = ++this.searchSeq;
    if (!q) {
      this.resultsEl.hidden = true;
      this.treeEl.hidden = false;
      return;
    }
    this.resultsEl.hidden = false;
    this.treeEl.hidden = true;
    if (!silent) {
      this.resultsEl.innerHTML = `<div class="search-hint">正在搜索“${esc(q)}”…</div>`;
    }
    let results = [];
    try {
      results = await this.actions.onSearch(q);
    } catch (e) {
      if (seq === this.searchSeq) this.resultsEl.innerHTML = `<div class="search-hint">搜索失败：${esc(e.message || '未知错误')}</div>`;
      return;
    }
    if (seq !== this.searchSeq) return;
    this.results = results || [];
    this.renderSearchResults(q);
  }

  renderSearchResults(q) {
    const results = this.results;
    if (!results.length) {
      this.resultsEl.innerHTML = `
        <div class="search-empty">
          ${icon('search', 26)}
          <div>没有找到与“${esc(q)}”相关的文档</div>
          <div class="search-empty-sub">可以尝试更短的关键词，或检查拼写</div>
        </div>`;
      return;
    }
    const hl = (text) => {
      const safe = esc(text || '');
      const safeQ = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      try {
        return safe.replace(new RegExp(safeQ, 'gi'), (m) => `<mark>${m}</mark>`);
      } catch (e) {
        return safe;
      }
    };
    this.resultsEl.innerHTML = `
      <div class="search-summary"><span>找到 ${results.length} 篇相关文档</span><button type="button" class="search-clear-link" data-act="clear-search">清除搜索</button></div>
      ${results
        .map(
          (r) => `<button type="button" class="search-item" data-rel="${esc(r.rel)}">
            <div class="search-item-head">${icon('fileText', 14)}<span class="search-name">${hl(r.name)}</span></div>
            <div class="search-item-path">${esc(r.group || '根目录')}${r.contentMatch && !r.nameMatch ? ' · 正文匹配' : ''}</div>
            ${r.snippet ? `<div class="search-item-snippet">${hl(r.snippet)}</div>` : ''}
          </button>`
        )
        .join('')}`;
  }

  clearSearch(focusInput = false, keepTree = false) {
    this.query = '';
    this.searchInput.value = '';
    this.searchClear.hidden = true;
    this.searchSeq += 1;
    this.resultsEl.hidden = true;
    this.treeEl.hidden = false;
    if (!keepTree) this.renderTree();
    if (focusInput) this.searchInput.focus();
  }

  focusSearch() {
    this.searchInput.focus();
    this.searchInput.select();
  }

  /* ------------------------------ 右键菜单 ------------------------------ */

  async openNodeMenu(node, pos) {
    const isGroup = node.type === 'group';
    const items = isGroup
      ? [
          { id: 'new-doc', label: '新建文档', icon: 'filePlus' },
          { id: 'new-group', label: '新建子分组', icon: 'folderPlus' },
          { separator: true },
          { id: 'rename', label: '重命名', icon: 'pencil' },
          { id: 'move', label: '移动到…', icon: 'move' },
          { id: 'reveal', label: '在文件夹中显示', icon: 'external' },
          { separator: true },
          { id: 'delete', label: '删除分组…', icon: 'trash', danger: true }
        ]
      : [
          { id: 'open', label: '打开', icon: 'fileText' },
          { id: 'rename', label: '重命名', icon: 'pencil' },
          { id: 'move', label: '移动到…', icon: 'move' },
          { id: 'duplicate', label: '创建副本', icon: 'copy' },
          { id: 'reveal', label: '在文件夹中显示', icon: 'external' },
          { separator: true },
          { id: 'export-md', label: '导出为 Markdown…', icon: 'download' },
          { id: 'export-html', label: '导出为 HTML…', icon: 'download' },
          { id: 'export-pdf', label: '导出为 PDF…', icon: 'download' },
          { separator: true },
          { id: 'delete', label: '删除文档…', icon: 'trash', danger: true }
        ];
    const choice = await openPopupMenu({ x: pos.x, y: pos.y, items, anchor: pos.anchor || null, align: pos.align || 'left', minWidth: 190 });
    if (!choice) return;
    switch (choice) {
      case 'new-doc':
        this.setExpanded(node.rel, true);
        this.actions.onNewDoc(node.rel);
        break;
      case 'new-group':
        this.setExpanded(node.rel, true);
        this.actions.onNewGroup(node.rel);
        break;
      case 'open':
        this.actions.onOpenDoc(node.rel);
        break;
      case 'rename':
        this.actions.onRename(node);
        break;
      case 'move':
        this.actions.onMoveRequest(node);
        break;
      case 'duplicate':
        this.actions.onDuplicateDoc(node);
        break;
      case 'reveal':
        this.actions.onReveal(node);
        break;
      case 'export-md':
      case 'export-html':
      case 'export-pdf':
        this.actions.onExportDoc(node, choice.slice('export-'.length));
        break;
      case 'delete':
        this.actions.onDelete(node);
        break;
      default:
        break;
    }
  }

  /* ------------------------------ 拖拽 ------------------------------ */

  _onDragStart(e) {
    const row = e.target.closest('.tree-row');
    if (!row) return;
    const node = this.findNode(row.dataset.rel);
    if (!node) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-docdeck-node', JSON.stringify({ rel: node.rel, type: node.type }));
    e.dataTransfer.setData('text/plain', node.rel);
    this._dragging = { rel: node.rel, type: node.type };
    row.classList.add('is-dragging');
  }

  _clearDragClasses() {
    this._dragging = null;
    this.el.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
    this.el.querySelectorAll('.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
  }

  _isOurDrag(e) {
    return this._dragging && e.dataTransfer && [...e.dataTransfer.types].includes('application/x-docdeck-node');
  }

  _onDragOver(e) {
    if (!this._isOurDrag(e)) return;
    const row = e.target.closest && e.target.closest('.tree-row[data-type="group"]');
    const topCard = e.target.closest && e.target.closest('.ws-card');
    const dropRoot = e.target.closest && e.target.closest('[data-drop-root]');
    const treeBg = e.target === this.treeEl || (e.target.closest && e.target.closest('.tree-list') === e.target);
    if (row || topCard || dropRoot || treeBg) {
      const drag = this._dragging;
      const targetRel = row ? row.dataset.rel : '';
      if (drag && (drag.rel === targetRel || targetRel.startsWith(`${drag.rel}/`))) return; // 不能拖入自身或子分组
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      this.el.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
      if (row) row.classList.add('drag-over');
      else if (topCard) topCard.classList.add('drag-over');
      else if (dropRoot) dropRoot.classList.add('drag-over');
      else this.treeEl.classList.add('drag-over');
    }
  }

  _onDragLeave(e) {
    const rel = e.relatedTarget;
    if (!rel || !this.el.contains(rel)) {
      this.el.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
      this.treeEl.classList.remove('drag-over');
    }
  }

  async _onDrop(e) {
    if (!this._isOurDrag(e)) return;
    e.preventDefault();
    const row = e.target.closest && e.target.closest('.tree-row[data-type="group"]');
    const topCard = e.target.closest && e.target.closest('.ws-card');
    const dropRoot = e.target.closest && e.target.closest('[data-drop-root]');
    const treeBg = e.target === this.treeEl;
    const drag = this._dragging;
    this._clearDragClasses();
    if (!drag) return;
    if (!(row || topCard || dropRoot || treeBg)) return;
    const target = row ? row.dataset.rel : '';
    if (drag.rel === target) return;
    if (target && (target === drag.rel || target.startsWith(`${drag.rel}/`))) {
      toast('不能将分组移动到自身或其子分组中', 'error');
      return;
    }
    // 已在该分组下
    const parent = drag.rel.includes('/') ? drag.rel.slice(0, drag.rel.lastIndexOf('/')) : '';
    if (parent === target) return;
    try {
      await this.actions.onDropMove(drag.rel, target);
    } catch (err) {
      toast(err.message || '移动失败', 'error');
    }
  }
}
