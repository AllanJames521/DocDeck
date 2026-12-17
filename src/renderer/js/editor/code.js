/** 代码高亮辅助（依赖 vendor/highlight.min.js 提供的全局 hljs） */
import { LANGS, normalizeLang, hljsLang, langLabel } from '../lib/markdown.js';
import { escapeHtml } from '../lib/dom.js';

function getHljs() {
  return globalThis.hljs || null;
}

export function isSupportedLang(lang) {
  const hljs = getHljs();
  const l = normalizeLang(lang);
  if (!hljs || l === 'plaintext') return false;
  return Boolean(hljs.getLanguage(hljsLang(l)));
}

/** 返回高亮后的 HTML；任何不支持或异常情况都降级为纯文本转义 */
export function highlightCode(code, lang, options = {}) {
  const text = String(code == null ? '' : code);
  const hljs = getHljs();
  const l = normalizeLang(lang);
  if (!hljs || l === 'plaintext' || text.length > (options.maxLength || 80000)) {
    return escapeHtml(text);
  }
  const id = hljsLang(l);
  if (!hljs.getLanguage(id)) return escapeHtml(text);
  try {
    return hljs.highlight(text, { language: id, ignoreIllegals: true }).value;
  } catch (e) {
    return escapeHtml(text);
  }
}

export function buildLangOptions(selected) {
  const norm = normalizeLang(selected);
  const known = LANGS.some((x) => x.value === norm);
  const opts = LANGS.map(
    (x) => `<option value="${x.value}"${x.value === norm ? ' selected' : ''}>${escapeHtml(x.label)}</option>`
  );
  if (!known && selected) {
    opts.unshift(`<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}（暂不支持高亮，按纯文本显示）</option>`);
  }
  return opts.join('');
}

export { langLabel, normalizeLang };
