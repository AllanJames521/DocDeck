/** 光标 / 选区偏移与行内 HTML 编解码辅助 */
import { decodeEntities } from '../lib/markdown.js';
import { assetUrl, escapeHtml } from '../lib/dom.js';

export function nodeTextLen(node) {
  if (!node) return 0;
  if (node.nodeType === 3) return node.textContent.length;
  if (node.nodeType === 1) {
    const tag = node.tagName;
    if (tag === 'BR') return 1;
    if (tag === 'IMG') return 0;
    let n = 0;
    for (const c of node.childNodes) n += nodeTextLen(c);
    return n;
  }
  return 0;
}

export function textLength(el) {
  return nodeTextLen(el);
}

function fragmentTextLen(frag) {
  let n = 0;
  for (const c of frag.childNodes) n += nodeTextLen(c);
  return n;
}

/** 计算 DOM 位置 (node, offset) 在 el 纯文本中的偏移量（BR 计为 1 个字符） */
export function offsetFromPoint(el, node, nodeOffset) {
  if (!el) return 0;
  if (node === el) {
    let total = 0;
    for (let i = 0; i < nodeOffset && i < el.childNodes.length; i += 1) {
      total += nodeTextLen(el.childNodes[i]);
    }
    return total;
  }
  if (!el.contains(node)) return 0;
  try {
    const r = document.createRange();
    r.selectNodeContents(el);
    r.setEnd(node, nodeOffset);
    return fragmentTextLen(r.cloneContents());
  } catch (e) {
    return 0;
  }
}

/** 读取当前选区在 el 内的字符偏移；选区不在 el 内时返回 null */
export function getOffsets(el) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
  const start = offsetFromPoint(el, range.startContainer, range.startOffset);
  const end = offsetFromPoint(el, range.endContainer, range.endOffset);
  return { start: Math.min(start, end), end: Math.max(start, end), collapsed: start === end };
}

/** 定位纯文本偏移量对应的 DOM 位置 */
export function pointAtOffset(el, target) {
  let remaining = Math.max(0, target);
  let result = null;
  const visit = (node) => {
    if (result) return;
    if (node.nodeType === 3) {
      const len = node.textContent.length;
      if (remaining <= len) {
        result = { node, offset: remaining };
        return;
      }
      remaining -= len;
      return;
    }
    if (node.nodeType === 1) {
      if (node.tagName === 'BR') {
        if (remaining <= 0) {
          const parent = node.parentNode;
          result = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) };
          return;
        }
        remaining -= 1;
        return;
      }
      if (node.tagName === 'IMG') return;
      for (const c of node.childNodes) {
        visit(c);
        if (result) return;
      }
    }
  };
  visit(el);
  if (!result) result = { node: el, offset: el.childNodes.length };
  return result;
}

/** 根据纯文本偏移量范围创建 DOM Range */
export function rangeFromOffsets(el, start, end) {
  if (!el) return null;
  const total = textLength(el);
  const s = Math.max(0, Math.min(total, Math.min(start, end)));
  const e = Math.max(0, Math.min(total, Math.max(start, end)));
  const a = pointAtOffset(el, s);
  const b = pointAtOffset(el, e);
  const range = document.createRange();
  try {
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return range;
  } catch (err) {
    return null;
  }
}

/** 读取偏移范围内的纯文本 */
export function textInOffsets(el, start, end) {
  const range = rangeFromOffsets(el, start, end);
  if (!range) return '';
  return range.toString();
}

/** 返回 el 内每一行起始位置的字符偏移（<br> 视作换行） */
export function lineStartOffsets(el) {
  const offsets = [0];
  let pos = 0;
  const visit = (node) => {
    if (node.nodeType === 3) {
      pos += node.textContent.length;
      return;
    }
    if (node.nodeType === 1) {
      if (node.tagName === 'BR') {
        pos += 1;
        offsets.push(pos);
        return;
      }
      if (node.tagName === 'IMG') return;
      for (const c of node.childNodes) visit(c);
    }
  };
  visit(el);
  return offsets;
}

/** 将光标放到 el 内指定字符偏移处 */
export function placeCaretOffset(el, offset = 0, options = {}) {
  if (!el) return;
  el.focus({ preventScroll: Boolean(options.preventScroll) });
  const total = textLength(el);
  let target = offset;
  if (target === 'start') target = 0;
  else if (target === 'end' || target === undefined || target === null) target = total;
  target = Math.max(0, Math.min(total, target));

  const range = document.createRange();
  let remaining = target;
  let placed = false;
  const visit = (node) => {
    if (placed) return;
    if (node.nodeType === 3) {
      const len = node.textContent.length;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        placed = true;
        return;
      }
      remaining -= len;
      return;
    }
    if (node.nodeType === 1) {
      if (node.tagName === 'BR') {
        if (remaining <= 0) {
          const parent = node.parentNode;
          const idx = Array.prototype.indexOf.call(parent.childNodes, node);
          range.setStart(parent, idx);
          range.collapse(true);
          placed = true;
          return;
        }
        remaining -= 1;
        // 若 BR 后面没有内容，光标应落在 BR 之后
        return;
      }
      if (node.tagName === 'IMG') return;
      for (const c of node.childNodes) {
        visit(c);
        if (placed) return;
      }
    }
  };
  visit(el);
  if (!placed) {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function selectAllIn(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 光标前的文本 */
export function textBeforeCaret(el, offset) {
  const html = el.innerHTML || '';
  // 借助 Range 取前半部分纯文本
  const range = document.createRange();
  range.selectNodeContents(el);
  let endNode = el;
  let endOffset = 0;
  // 通过遍历定位 offset 对应的 DOM 位置由 placeCaretOffset 完成，这里直接克隆前半段
  const sel = window.getSelection();
  if (sel && sel.rangeCount && el.contains(sel.getRangeAt(0).startContainer)) {
    const r = sel.getRangeAt(0);
    endNode = r.startContainer;
    endOffset = r.startOffset;
  } else {
    return '';
  }
  try {
    range.setEnd(endNode, endOffset);
  } catch (e) {
    return '';
  }
  return range.toString().replace(/\u00a0/g, ' ');
}

/** 当前选区（光标）的屏幕矩形，用于定位斜杠菜单等浮层 */
export function getCaretRect() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0).cloneRange();
  let rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0)) {
    const span = document.createElement('span');
    span.textContent = '\u200b';
    range.insertNode(span);
    rect = span.getBoundingClientRect();
    const parent = span.parentNode;
    parent.removeChild(span);
    // 合并相邻文本节点
    try {
      parent.normalize();
    } catch (e) { /* ignore */ }
  }
  return rect;
}

/** 把 sanitize 后的 html 还原为编辑器可显示的 html（为 img 补上 app:// 地址） */
export function hydrateInline(html) {
  return String(html || '').replace(/<img\b([^>]*?)>/gi, (m, attrs) => {
    const srcMatch = /data-src="([^"]*)"/i.exec(attrs);
    if (!srcMatch) return m;
    const raw = decodeEntities(srcMatch[1]);
    const altMatch = /\balt="([^"]*)"/i.exec(attrs);
    const alt = altMatch ? altMatch[1] : '';
    return `<img data-src="${srcMatch[1]}" src="${escapeHtml(assetUrl(raw))}" alt="${alt}" contenteditable="false">`;
  });
}

/** 反向处理：读取 contenteditable 的 innerHTML 时去掉运行时 src，只保留 data-src */
export function dehydrateInline(html) {
  return String(html || '').replace(/<img\b([^>]*?)>/gi, (m, attrs) => {
    const dataSrc = /data-src="([^"]*)"/i.exec(attrs);
    if (!dataSrc) return '';
    const alt = /\balt="([^"]*)"/i.exec(attrs);
    return `<img data-src="${dataSrc[1]}"${alt ? ` alt="${alt[1]}"` : ''}>`;
  });
}

/** 在光标处把元素内容切成左右两半（会改动 el，使 el 只保留右半部分） */
export function splitAtCaret(el, offset) {
  placeCaretOffset(el, offset);
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return { leftHtml: '', rightHtml: el.innerHTML };
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return { leftHtml: '', rightHtml: el.innerHTML };
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  const frag = before.extractContents();
  const tmp = document.createElement('div');
  tmp.appendChild(frag);
  return { leftHtml: tmp.innerHTML, rightHtml: el.innerHTML };
}

export function insertHtmlAtCaret(html) {
  document.execCommand('insertHTML', false, html);
}

export function isImageFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(file.name || '');
}
