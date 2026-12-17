/** 全局提示、模态对话框、确认框与弹出菜单 */
import { icon } from './icons.js';
import { div, escapeHtml } from './lib/dom.js';

/* ------------------------------ Toast ------------------------------ */

function toastRoot() {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = div('toast-root');
    root.id = 'toast-root';
    document.body.appendChild(root);
  }
  return root;
}

export function toast(message, type = 'info', duration) {
  const root = toastRoot();
  while (root.children.length >= 4) root.firstElementChild.remove();
  const el = div(`toast toast-${type}`);
  const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warn' ? 'alert' : 'info';
  el.innerHTML = `<span class="toast-icon">${icon(iconName, 16)}</span><span class="toast-msg">${escapeHtml(message)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const ttl = duration ?? (type === 'error' ? 4800 : 2600);
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 240);
  }, ttl);
  return el;
}

/* ------------------------------ 层级管理（Esc 关闭最上层） ------------------------------ */

const layers = [];

document.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Escape' || layers.length === 0) return;
    const top = layers[layers.length - 1];
    if (top && top.dismissible) {
      e.preventDefault();
      e.stopImmediatePropagation();
      top.close();
    }
  },
  true
);

function pushLayer(layer) {
  layers.push(layer);
}

function removeLayer(layer) {
  const idx = layers.indexOf(layer);
  if (idx >= 0) layers.splice(idx, 1);
}

/* ------------------------------ 模态框 ------------------------------ */

let modalSeq = 0;

/**
 * 打开一个基础模态框。
 * @returns {{el: HTMLElement, bodyEl: HTMLElement, footerEl: HTMLElement, close: (result?:any)=>void, closed: Promise<any>}}
 */
export function openModal({ title = '', width = 460, className = '', dismissible = true, onClose = null } = {}) {
  modalSeq += 1;
  const overlay = div('modal-overlay');
  const modal = div(`modal ${className}`.trim());
  modal.style.width = `${width}px`;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  const titleId = `modal-title-${modalSeq}`;
  modal.setAttribute('aria-labelledby', titleId);

  const head = div('modal-head');
  head.innerHTML = `<h3 class="modal-title" id="${titleId}">${escapeHtml(title)}</h3>`;
  if (dismissible) {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn modal-close';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.innerHTML = icon('x', 16);
    head.appendChild(closeBtn);
  }
  const bodyEl = div('modal-body');
  const footerEl = div('modal-foot');
  modal.append(head, bodyEl, footerEl);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  let resolveClosed;
  const closed = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  let done = false;
  const close = (result = null) => {
    if (done) return;
    done = true;
    removeLayer(layer);
    overlay.classList.remove('is-open');
    overlay.style.pointerEvents = 'none';
    if (typeof onClose === 'function') {
      try {
        onClose(result);
      } catch (e) { /* ignore */ }
    }
    setTimeout(() => overlay.remove(), 180);
    resolveClosed(result);
  };
  const layer = { dismissible, close: () => close(null) };
  pushLayer(layer);

  if (dismissible) {
    head.querySelector('.modal-close').addEventListener('click', () => close(null));
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) close(null);
    });
  }
  requestAnimationFrame(() => overlay.classList.add('is-open'));
  return { el: modal, bodyEl, footerEl, close, closed };
}

/** 向 footer 添加按钮 */
export function addButtons(footerEl, buttons) {
  footerEl.innerHTML = '';
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-${b.variant || 'ghost'}${b.id ? ` js-${b.id}` : ''}`;
    btn.textContent = b.label;
    if (b.disabled) btn.disabled = true;
    btn.addEventListener('click', () => {
      if (typeof b.onClick === 'function') b.onClick();
    });
    footerEl.appendChild(btn);
  }
}

/* ------------------------------ 输入对话框 ------------------------------ */

/**
 * 名称输入框。validate(value) 返回错误文案（合法时返回空字符串）。
 * 返回 Promise<string|null>：确认时为去除首尾空格后的值，取消为 null。
 */
export async function showPrompt({
  title,
  message = '',
  label = '名称',
  value = '',
  placeholder = '',
  confirmText = '确定',
  cancelText = '取消',
  validate = null,
  liveValidate = true
}) {
  const m = openModal({ title, width: 440 });
  const inputId = `prompt-input-${modalSeq}`;
  m.bodyEl.innerHTML = `
    ${message ? `<p class="modal-desc">${escapeHtml(message)}</p>` : ''}
    <label class="field" for="${inputId}">
      <span class="field-label">${escapeHtml(label)}</span>
      <input class="text-input" id="${inputId}" type="text" maxlength="120" autocomplete="off" spellcheck="false"
        value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}">
    </label>
    <div class="field-error" hidden></div>
  `;
  const input = m.bodyEl.querySelector('input');
  const errEl = m.bodyEl.querySelector('.field-error');

  const validateNow = () => {
    const v = input.value.trim();
    let err = '';
    if (validate) err = validate(v) || '';
    else if (!v) err = '名称不能为空';
    return { ok: !err, error: err, value: v };
  };
  const showError = (msg) => {
    if (msg) {
      errEl.textContent = msg;
      errEl.hidden = false;
      input.classList.add('is-invalid');
    } else {
      errEl.hidden = true;
      input.classList.remove('is-invalid');
    }
  };
  const submit = () => {
    const r = validateNow();
    if (!r.ok) {
      showError(r.error);
      input.focus();
      return;
    }
    m.close(r.value);
  };

  addButtons(m.footerEl, [
    { label: cancelText, variant: 'ghost', onClick: () => m.close(null) },
    { label: confirmText, variant: 'primary', id: 'prompt-submit', onClick: submit }
  ]);

  input.addEventListener('input', () => {
    if (!liveValidate) return;
    const r = validateNow();
    showError(input.value.trim() ? r.error : '');
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
  setTimeout(() => {
    input.focus();
    input.select();
  }, 40);
  return m.closed;
}

/* ------------------------------ 确认对话框 ------------------------------ */

export async function showConfirm({
  title,
  message,
  details = '',
  confirmText = '确定',
  cancelText = '取消',
  danger = false
}) {
  const m = openModal({ title, width: 440 });
  m.bodyEl.innerHTML = `
    <p class="confirm-message">${escapeHtml(message)}</p>
    ${details ? `<div class="confirm-details">${escapeHtml(details)}</div>` : ''}
  `;
  addButtons(m.footerEl, [
    { label: cancelText, variant: 'ghost', onClick: () => m.close(false) },
    { label: confirmText, variant: danger ? 'danger' : 'primary', id: 'confirm-ok', onClick: () => m.close(true) }
  ]);
  setTimeout(() => {
    const ok = m.footerEl.querySelector('.js-confirm-ok');
    if (ok) ok.focus();
  }, 40);
  return (await m.closed) === true;
}

/**
 * 多选一对话框。options: [{id, label, description, variant}]
 * 返回选中的 id，取消返回 null。
 */
export async function showChoice({ title, message = '', options = [], cancelText = '取消' }) {
  const m = openModal({ title, width: 460 });
  m.bodyEl.innerHTML = `${message ? `<p class="modal-desc">${escapeHtml(message)}</p>` : ''}<div class="choice-list"></div>`;
  const list = m.bodyEl.querySelector('.choice-list');
  for (const opt of options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `choice-item${opt.variant ? ` choice-${opt.variant}` : ''}`;
    btn.innerHTML = `<span class="choice-label">${escapeHtml(opt.label)}</span>${opt.description ? `<span class="choice-desc">${escapeHtml(opt.description)}</span>` : ''}`;
    btn.addEventListener('click', () => m.close(opt.id));
    list.appendChild(btn);
  }
  addButtons(m.footerEl, [{ label: cancelText, variant: 'ghost', onClick: () => m.close(null) }]);
  return m.closed;
}

/* ------------------------------ 弹出菜单 ------------------------------ */

/**
 * 弹出式菜单。items: [{id, label, icon, hint, danger, disabled, separator}]
 * 返回点击项的 id，关闭返回 null。
 */
export function openPopupMenu({ x = 0, y = 0, items = [], anchor = null, minWidth = 188, align = 'left', className = '' }) {
  return new Promise((resolve) => {
    const menu = div(`popup-menu ${className}`.trim());
    menu.style.minWidth = `${minWidth}px`;
    menu.setAttribute('role', 'menu');
    let finished = false;
    const buttons = [];

    const finish = (id) => {
      if (finished) return;
      finished = true;
      removeLayer(layer);
      document.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
      menu.classList.remove('is-open');
      setTimeout(() => menu.remove(), 130);
      resolve(id);
    };
    const layer = { dismissible: true, close: () => finish(null) };

    for (const it of items) {
      if (it.separator) {
        menu.appendChild(div('popup-sep'));
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `popup-item${it.danger ? ' is-danger' : ''}`;
      btn.setAttribute('role', 'menuitem');
      if (it.disabled) btn.disabled = true;
      btn.innerHTML = `${it.icon ? `<span class="popup-icon">${icon(it.icon, 15)}</span>` : '<span class="popup-icon"></span>'}<span class="popup-label">${escapeHtml(it.label)}</span>${it.hint ? `<span class="popup-hint">${escapeHtml(it.hint)}</span>` : ''}`;
      btn.addEventListener('click', () => finish(it.id));
      btn.addEventListener('mousemove', () => {
        if (!btn.disabled) {
          buttons.forEach((b) => b.classList.toggle('is-active', b === btn));
        }
      });
      menu.appendChild(btn);
      if (!it.disabled) buttons.push(btn);
    }

    document.body.appendChild(menu);

    // 计算位置（避免超出窗口）
    const rect = menu.getBoundingClientRect();
    let left = x;
    let top = y;
    if (anchor && align === 'below') {
      const ar = anchor.getBoundingClientRect();
      left = ar.left;
      top = ar.bottom + 6;
    } else if (anchor && align === 'right') {
      const ar = anchor.getBoundingClientRect();
      left = ar.right - rect.width;
      top = ar.bottom + 6;
    }
    left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - rect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    requestAnimationFrame(() => menu.classList.add('is-open'));

    pushLayer(layer);

    const onDocDown = (e) => {
      if (!menu.contains(e.target)) finish(null);
    };
    const onDismiss = () => finish(null);
    setTimeout(() => {
      document.addEventListener('mousedown', onDocDown, true);
      window.addEventListener('resize', onDismiss);
      window.addEventListener('blur', onDismiss);
    }, 0);

    menu.addEventListener('keydown', (e) => {
      const active = buttons.findIndex((b) => b.classList.contains('is-active'));
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = buttons[(active + 1 + buttons.length) % buttons.length];
        buttons.forEach((b) => b.classList.toggle('is-active', b === next));
        if (next) next.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const next = buttons[(active - 1 + buttons.length) % buttons.length];
        buttons.forEach((b) => b.classList.toggle('is-active', b === next));
        if (next) next.focus();
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        buttons[active].click();
      }
    });
    // 焦点移入菜单便于键盘操作
    setTimeout(() => {
      const first = buttons[0];
      if (first) first.focus({ preventScroll: true });
    }, 20);
  });
}
