/** 首次引导页与“未打开文档”空状态 */
import { icon, LOGO_SVG } from './icons.js';
import { escapeHtml as esc } from './lib/dom.js';

export function renderOnboarding(el, { config, errorMessage, onChoose, onOpenRecent }) {
  const recents = (config.recentRoots || []).filter((p) => p && p !== config.workspaceRoot);
  const missing = errorMessage || (config.workspaceRoot && el.dataset.missing === '1' ? '' : '');
  const features = [
    { icon: 'shield', title: '本地优先', desc: '文档与图片只保存在你的电脑上，不依赖账号与网络' },
    { icon: 'heading', title: '块级编辑', desc: '标题、引用、列表、图片、表格与代码块，写作如行云流水' },
    { icon: 'code', title: '语法高亮', desc: '支持 JavaScript、Python、Go、SQL 等 30+ 种语言，实时高亮' },
    { icon: 'download', title: '随时导出', desc: '一键导出 Markdown、自包含 HTML 或 PDF，方便分享与归档' }
  ];
  el.innerHTML = `
    <div class="onboard-wrap">
      <div class="onboard-bg" aria-hidden="true"><span></span><span></span><span></span></div>
      <div class="onboard-card">
        <div class="onboard-brand">${LOGO_SVG}<div><div class="onboard-name">文档舱</div><div class="onboard-en">DocDeck · 本地文档工作台</div></div></div>
        <h1>把知识，安放在自己的文件夹里</h1>
        <p class="onboard-sub">一款本地优先的桌面文档工具。文档以通用的 Markdown 文件保存，随时可以用其他工具打开、备份或迁移。</p>
        <div class="onboard-features">
          ${features
            .map(
              (f) => `<div class="feature">
                <div class="feature-ico">${icon(f.icon, 18)}</div>
                <div><div class="feature-title">${esc(f.title)}</div><div class="feature-desc">${esc(f.desc)}</div></div>
              </div>`
            )
            .join('')}
        </div>
        ${missing ? `<div class="onboard-alert">${icon('alert', 16)}<span>${esc(missing)}</span></div>` : ''}
        <div class="onboard-actions">
          <button type="button" class="btn btn-primary btn-lg" id="onboard-choose">${icon('folderOpen', 18)} 选择存储文件夹</button>
          <span class="onboard-hint">未配置存储目录时无法开始使用；软件不会擅自读取其他位置的文件。</span>
        </div>
        ${
          recents.length
            ? `<div class="onboard-recent">
                <div class="onboard-recent-title">最近使用的存储目录</div>
                ${recents
                  .slice(0, 5)
                  .map(
                    (p) => `<button type="button" class="recent-item" data-recent="${esc(p)}" title="${esc(p)}">
                      ${icon('clock', 15)}<span class="recent-path">${esc(p)}</span>${icon('chevronRight', 14)}
                    </button>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>
      <div class="onboard-foot">版本 ${esc(window.__docdeckVersion || '1.0.0')} · 数据完全保存在本地 · 支持 Windows / macOS / Linux</div>
    </div>`;
  el.querySelector('#onboard-choose').addEventListener('click', () => onChoose());
  el.querySelectorAll('[data-recent]').forEach((btn) => {
    btn.addEventListener('click', () => onOpenRecent(btn.dataset.recent));
  });
}

export function renderEmptyView(el, { workspace, onNewDoc, onNewGroup, onOpenExplorer }) {
  let docs = 0;
  let groups = 0;
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (n.type === 'doc') docs += 1;
      else {
        groups += 1;
        walk(n.children);
      }
    }
  };
  walk(workspace && workspace.tree ? workspace.tree.children : []);
  el.innerHTML = `
    <div class="empty-card">
      <div class="empty-ico">${LOGO_SVG}</div>
      <h2>工作区已就绪</h2>
      <p class="empty-desc">当前存储目录：<span class="empty-path" title="${esc(workspace ? workspace.root : '')}">${esc(workspace ? workspace.root : '')}</span></p>
      <p class="empty-stats">已有 <b>${groups}</b> 个分组、<b>${docs}</b> 篇文档</p>
      <div class="empty-actions">
        <button type="button" class="btn btn-primary" id="empty-new-doc">${icon('filePlus', 16)} 新建文档</button>
        <button type="button" class="btn btn-soft" id="empty-new-group">${icon('folderPlus', 16)} 新建分组</button>
        <button type="button" class="btn btn-ghost" id="empty-open-folder">${icon('external', 15)} 打开文件夹</button>
      </div>
      <div class="empty-tips">
        <div class="empty-tip">${icon('info', 14)} 在左侧目录树点击文档即可打开；右键可重命名、移动或删除。</div>
        <div class="empty-tip">${icon('info', 14)} 在正文中输入 <kbd>/</kbd> 可快速插入标题、引用、代码块、图片或表格。</div>
      </div>
    </div>`;
  const nd = el.querySelector('#empty-new-doc');
  const ng = el.querySelector('#empty-new-group');
  const of = el.querySelector('#empty-open-folder');
  if (nd) nd.addEventListener('click', () => onNewDoc());
  if (ng) ng.addEventListener('click', () => onNewGroup());
  if (of) of.addEventListener('click', () => onOpenExplorer());
}
