/** 图片大图预览遮罩 */
import { icon } from './icons.js';
import { escapeHtml } from './lib/dom.js';

export function openLightbox({ src, alt = '' }) {
  const root = document.getElementById('lightbox-root') || document.body;
  const overlay = document.createElement('div');
  overlay.className = 'lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', '图片预览');
  overlay.innerHTML = `
    <button type="button" class="lightbox-close" aria-label="关闭预览">${icon('x', 20)}</button>
    <figure class="lightbox-figure">
      <img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" draggable="false">
      <figcaption>${escapeHtml(alt || '图片预览')} <span class="lightbox-tip">点击图片可放大 / 还原 · Esc 关闭</span></figcaption>
    </figure>`;
  root.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('is-open'));

  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    overlay.classList.remove('is-open');
    setTimeout(() => overlay.remove(), 180);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('.lightbox-close')) close();
  });
  const img = overlay.querySelector('img');
  img.addEventListener('click', (e) => {
    e.stopPropagation();
    img.classList.toggle('is-zoomed');
    overlay.classList.toggle('is-zoomed', img.classList.contains('is-zoomed'));
  });
  img.addEventListener('error', () => {
    const fig = overlay.querySelector('figcaption');
    if (fig) fig.textContent = '图片加载失败，文件可能已被移动或删除';
  });
}
