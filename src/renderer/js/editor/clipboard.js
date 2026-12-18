/**
 * 全文档复制：把整篇文档同时写入剪贴板的 text/plain（Markdown 源码）与
 * text/html（渲染后的富文本），粘贴到外部 Markdown 编辑器或富文本环境均可保留结构与基本格式。
 */
import { md, serializeBlocks } from '../lib/markdown.js';
import { assetUrl } from '../lib/dom.js';

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

/** 把本地工作区图片（app:// 或 assets/ 相对路径）内嵌为 data URL，避免外部粘贴时丢图 */
async function inlineLocalImages(html) {
  const re = /<img\b([^>]*?)\bsrc="([^"]+)"([^>]*)>/gi;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(html))) {
    out += html.slice(last, m.index);
    const before = m[1];
    const rawSrc = m[2].replace(/&amp;/g, '&');
    const after = m[3];
    let nextSrc = rawSrc;
    const local = /^assets\//i.test(rawSrc) || /^app:\/\/docdeck\/asset\//i.test(rawSrc) || /^\.?\/?assets\//i.test(rawSrc);
    if (local && !/^data:/i.test(rawSrc)) {
      try {
        const url = /^app:\/\//i.test(rawSrc) ? rawSrc : assetUrl(rawSrc);
        const res = await fetch(url);
        if (res.ok) {
          const blob = await res.blob();
          nextSrc = await blobToDataUrl(blob);
        }
      } catch (e) {
        /* 图片读取失败时保留原地址 */
      }
    } else if (/^data:/i.test(rawSrc)) {
      nextSrc = rawSrc;
    }
    out += `<img${before}src="${nextSrc.replace(/"/g, '&quot;')}"${after}>`;
    last = m.index + m[0].length;
  }
  out += html.slice(last);
  return out;
}

/** 构建剪贴板双格式载荷：{ plain: Markdown, html: 富文本片段 } */
export async function buildClipboardPayload(blocks) {
  const plain = serializeBlocks(blocks || []);
  let html = md.render(plain);
  // 任务列表转成可视复选框符号
  html = html.replace(/<li>\[([ xX])\]\s*/g, (m, mark) => `<li>${mark.toLowerCase() === 'x' ? '☑' : '☐'} `);
  html = await inlineLocalImages(html);
  const wrapped = `<meta charset="utf-8"><div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:16px;line-height:1.75;color:#1f2329;">${html}</div>`;
  return { plain, html: wrapped };
}

/** 写入系统剪贴板，返回是否成功 */
export async function writeClipboard(payload) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem === 'function') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([payload.plain], { type: 'text/plain' }),
          'text/html': new Blob([payload.html], { type: 'text/html' })
        })
      ]);
      return true;
    }
  } catch (e) {
    /* 回退到 execCommand */
  }
  try {
    let written = false;
    const onCopy = (ev) => {
      if (!ev.clipboardData) return;
      ev.clipboardData.setData('text/plain', payload.plain);
      ev.clipboardData.setData('text/html', payload.html);
      ev.preventDefault();
      written = true;
    };
    document.addEventListener('copy', onCopy, true);
    const res = document.execCommand('copy');
    document.removeEventListener('copy', onCopy, true);
    if (written || res) return true;
  } catch (e) {
    /* 继续回退 */
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(payload.plain);
      return true;
    }
  } catch (e) {
    /* ignore */
  }
  return false;
}

/** 一键复制整篇文档（含全部块级结构） */
export async function copyWholeDocument(editor) {
  if (!editor) throw new Error('编辑器尚未就绪');
  const blocks = editor.getBlocks();
  const payload = await buildClipboardPayload(blocks);
  const ok = await writeClipboard(payload);
  if (!ok) throw new Error('复制失败，请检查剪贴板权限');
  return { chars: payload.plain.length, blocks: blocks.length };
}
