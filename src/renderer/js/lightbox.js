/** 图片大图预览遮罩：支持滚轮缩放、加减按钮缩放与拖动平移 */
import { icon } from './icons.js';
import { escapeHtml } from './lib/dom.js';

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const ZOOM_STEP = 0.25;

export function openLightbox({ src, alt = '' }) {
  const root = document.getElementById('lightbox-root') || document.body;
  const prev = root.querySelector('.lightbox');
  if (prev) prev.remove();

  const overlay = document.createElement('div');
  overlay.className = 'lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', '图片预览');
  overlay.innerHTML = `
    <button type="button" class="lightbox-close" aria-label="关闭预览" title="关闭（Esc）">${icon('x', 20)}</button>
    <div class="lightbox-toolbar" role="toolbar" aria-label="图片缩放">
      <button type="button" class="lightbox-tool" data-zoom="out" title="缩小（-）" aria-label="缩小">${icon('minus', 16)}</button>
      <button type="button" class="lightbox-zoom-val" data-zoom="reset" title="点击恢复适应窗口（0）" aria-label="当前缩放比例，点击恢复 100%">100%</button>
      <button type="button" class="lightbox-tool" data-zoom="in" title="放大（+）" aria-label="放大">${icon('plus', 16)}</button>
      <span class="lightbox-tool-sep" aria-hidden="true"></span>
      <button type="button" class="lightbox-tool" data-zoom="fit" title="适应窗口（0）" aria-label="适应窗口">${icon('maximize', 15)}</button>
    </div>
    <div class="lightbox-stage">
      <img class="lightbox-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" draggable="false">
    </div>
    <div class="lightbox-foot">
      <span class="lightbox-cap">${escapeHtml(alt || '图片预览')}</span>
      <span class="lightbox-tip">滚轮缩放 · 点 + / − 缩放 · 拖动平移 · Esc 关闭</span>
    </div>`;
  root.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('is-open'));

  const stage = overlay.querySelector('.lightbox-stage');
  const img = overlay.querySelector('.lightbox-img');
  const pctEl = overlay.querySelector('.lightbox-zoom-val');
  const zoomOut = overlay.querySelector('[data-zoom="out"]');
  const zoomIn = overlay.querySelector('[data-zoom="in"]');
  const capEl = overlay.querySelector('.lightbox-cap');

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let drag = null;

  const clampPan = () => {
    if (scale <= MIN_SCALE + 0.001) {
      tx = 0;
      ty = 0;
      return;
    }
    const maxX = Math.max(0, (img.offsetWidth * scale - stage.clientWidth) / 2);
    const maxY = Math.max(0, (img.offsetHeight * scale - stage.clientHeight) / 2);
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
  };

  const apply = () => {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    const zoomed = scale > MIN_SCALE + 0.001;
    img.classList.toggle('is-zoomed', zoomed);
    overlay.classList.toggle('is-zoomed', zoomed);
    pctEl.textContent = `${Math.round(scale * 100)}%`;
    zoomOut.disabled = scale <= MIN_SCALE + 0.001;
    zoomIn.disabled = scale >= MAX_SCALE - 0.001;
  };

  const zoomTo = (next, clientX, clientY) => {
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
    if (Math.abs(s - scale) < 0.001) return;
    const rect = stage.getBoundingClientRect();
    const px = typeof clientX === 'number' ? clientX - (rect.left + rect.width / 2) : 0;
    const py = typeof clientY === 'number' ? clientY - (rect.top + rect.height / 2) : 0;
    const k = s / scale;
    tx = px - (px - tx) * k;
    ty = py - (py - ty) * k;
    scale = s;
    clampPan();
    apply();
  };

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
      return;
    }
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomTo(scale + ZOOM_STEP);
      return;
    }
    if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomTo(scale - ZOOM_STEP);
      return;
    }
    if (e.key === '0') {
      e.preventDefault();
      zoomTo(MIN_SCALE);
    }
  };
  document.addEventListener('keydown', onKey, true);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('.lightbox-close')) {
      close();
      return;
    }
    const zbtn = e.target.closest('[data-zoom]');
    if (!zbtn) return;
    const z = zbtn.dataset.zoom;
    if (z === 'in') zoomTo(scale + ZOOM_STEP);
    else if (z === 'out') zoomTo(scale - ZOOM_STEP);
    else zoomTo(MIN_SCALE);
  });

  overlay.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
      const factor = Math.exp(-e.deltaY * unit * 0.0015);
      zoomTo(scale * factor, e.clientX, e.clientY);
    },
    { passive: false }
  );

  img.addEventListener('dblclick', (e) => {
    e.preventDefault();
    if (scale > MIN_SCALE + 0.001) zoomTo(MIN_SCALE);
    else zoomTo(2, e.clientX, e.clientY);
  });

  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || scale <= MIN_SCALE + 0.001) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, tx, ty };
    try {
      stage.setPointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }
    stage.classList.add('is-panning');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    tx = drag.tx + (e.clientX - drag.x);
    ty = drag.ty + (e.clientY - drag.y);
    clampPan();
    apply();
  });
  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    drag = null;
    stage.classList.remove('is-panning');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  img.addEventListener('dragstart', (e) => e.preventDefault());
  img.addEventListener('error', () => {
    if (capEl) capEl.textContent = '图片加载失败，文件可能已被移动或删除';
    img.classList.add('is-error');
  });
  img.addEventListener('load', () => {
    clampPan();
    apply();
  });
  apply();
}
