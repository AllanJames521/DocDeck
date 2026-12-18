'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const MarkdownIt = require('markdown-it');
const hljs = require('highlight.js');

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
};

const HLJS_ALIAS = {
  html: 'xml',
  plaintext: 'plaintext',
  ts: 'typescript',
  js: 'javascript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  yml: 'yaml',
  cs: 'csharp',
  'c++': 'cpp'
};

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

function parseDocdeckMeta(title) {
  const meta = { width: '100%', align: 'center' };
  const raw = String(title || '');
  if (raw.startsWith('docdeck:')) {
    for (const part of raw.slice(8).split(';')) {
      const [k, v] = part.split('=');
      if (!k || v === undefined) continue;
      if (k.trim() === 'w') {
        const n = parseInt(v, 10);
        if (Number.isFinite(n)) meta.width = `${Math.min(100, Math.max(10, n))}%`;
      } else if (k.trim() === 'align' && ['left', 'center', 'right'].includes(v.trim())) {
        meta.align = v.trim();
      }
    }
  }
  return meta;
}

const DEFAULT_HEADING_HL = '#fff3b0';
const HEADING_ALIGNS = ['left', 'center', 'right', 'justify'];
const HEADING_META_COMMENT_RE = /^<!--\s*docdeck:([^>]*?)-->\s*$/;
const INDENT_META_RE = /^<!--\s*docdeck:indent=(\d+)\s*-->$/;

function trimTokenTailSpace(token) {
  if (!token || !Array.isArray(token.children) || !token.children.length) return;
  const last = token.children[token.children.length - 1];
  if (last && last.type === 'text' && typeof last.content === 'string') {
    last.content = last.content.replace(/[ \t\u3000]+$/, '');
  }
}

/** 从 inline token 中提取段落缩进元数据并移除注释节点（最大 8 级） */
function extractInlineIndent(token) {
  if (!token || !Array.isArray(token.children)) return 0;
  const idx = token.children.findIndex((c) => c.type === 'html_inline' && INDENT_META_RE.test(String(c.content || '').trim()));
  if (idx < 0) return 0;
  const m = INDENT_META_RE.exec(String(token.children[idx].content || '').trim());
  token.children.splice(idx, 1);
  trimTokenTailSpace(token);
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) ? Math.min(8, Math.max(0, n)) : 0;
}

function normalizeColor(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (!s) return '';
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s
      .slice(1)
      .split('')
      .map((c) => c + c)
      .join('')}`;
  }
  const m = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/.exec(s);
  if (m) {
    const rgb = [m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, parseInt(n, 10))));
    return `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  }
  return '';
}

function parseHeadingMetaComment(text) {
  const meta = { align: 'left', highlight: false, highlightColor: DEFAULT_HEADING_HL };
  const m = HEADING_META_COMMENT_RE.exec(String(text || '').trim());
  if (!m) return meta;
  for (const part of m[1].split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (key === 'align' && HEADING_ALIGNS.includes(val.toLowerCase())) meta.align = val.toLowerCase();
    else if (key === 'hl') meta.highlight = val === '1' || val.toLowerCase() === 'true';
    else if (key === 'hlc') {
      const c = normalizeColor(val);
      if (c) meta.highlightColor = c;
    }
  }
  return meta;
}

function contrastText(bg) {
  const c = normalizeColor(bg);
  if (!c) return '';
  const lin = [1, 3, 5].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return L > 0.42 ? '#1c2230' : '#ffffff';
}

/** 允许保留的原始行内 HTML：仅 <u>、<br>、带纯色样式的 <span>、DocDeck 标题元数据注释 */
function isAllowedRawTag(tag) {
  if (/^<br\s*\/?>$/i.test(tag)) return true;
  if (/^<\/?u>$/i.test(tag)) return true;
  if (/^<span\s+style=["']color:\s*#[0-9a-f]{3,6};?\s*["']>$/i.test(tag)) return true;
  if (/^<\/span>$/i.test(tag)) return true;
  if (/^<!--\s*docdeck:[a-z0-9=;#_\-\s.]+-->$/i.test(tag)) return true;
  return false;
}

/** 仅允许 <u>、<br>、颜色 <span>、标题元数据注释等受控原始内联标签，其余 '<' 一律转义，避免外部 Markdown 注入脚本 */
function restrictRawHtml(markdown) {
  const src = String(markdown || '');
  let out = '';
  let last = 0;
  let m;
  const re = /<[^>]*>/g;
  while ((m = re.exec(src))) {
    out += src.slice(last, m.index).replace(/</g, '&lt;');
    const tag = m[0];
    out += isAllowedRawTag(tag) ? tag : tag.replace(/</g, '&lt;');
    last = m.index + tag.length;
  }
  out += src.slice(last).replace(/</g, '&lt;');
  return out;
}

/**
 * 把 Markdown 渲染为适合静态导出的 HTML 片段。
 * resolveImage(src) 可返回替代的图片地址（如 data URI）
 */
function renderMarkdownToHtml(markdown, options = {}) {
  const resolveImage = options.resolveImage || ((s) => s);
  const md = new MarkdownIt({ html: true, linkify: true, breaks: false, typographer: false });

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const info = String(token.info || '').trim();
    const langRaw = info ? info.split(/\s+/)[0].toLowerCase() : '';
    const lang = HLJS_ALIAS[langRaw] || langRaw;
    const code = token.content || '';
    let highlighted;
    let usedLang = '';
    if (lang && lang !== 'plaintext') {
      const hljsId = lang === 'html' ? 'xml' : lang;
      if (hljs.getLanguage(hljsId)) {
        try {
          highlighted = hljs.highlight(code, { language: hljsId, ignoreIllegals: true }).value;
          usedLang = langRaw || lang;
        } catch (e) {
          highlighted = escapeHtml(code);
        }
      }
    }
    if (highlighted === undefined) highlighted = escapeHtml(code);
    const label = usedLang ? `<span class="code-lang">${escapeHtml(usedLang)}</span>` : '';
    return `<div class="code-block">${label}<pre><code class="hljs${usedLang ? ` language-${escapeAttr(usedLang)}` : ''}">${highlighted}</code></pre></div>\n`;
  };

  md.renderer.rules.code_block = (tokens, idx) => {
    const code = tokens[idx].content || '';
    return `<div class="code-block"><pre><code class="hljs">${escapeHtml(code)}</code></pre></div>\n`;
  };

  md.renderer.rules.image = (tokens, idx, opts, env, self) => {
    const token = tokens[idx];
    const rawSrc = token.attrGet('src') || '';
    const title = token.attrGet('title') || '';
    const alt = self.renderInlineAsText(token.children || [], opts, env) || '';
    const meta = parseDocdeckMeta(title);
    let src = rawSrc;
    try {
      src = resolveImage(rawSrc) || rawSrc;
    } catch (e) {
      src = rawSrc;
    }
    const cls = `md-img align-${meta.align}`;
    const style = meta.width !== '100%' ? ` style="width:${meta.width}"` : '';
    return `<span class="${cls}"${style}><img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" loading="lazy"></span>`;
  };

  md.renderer.rules.heading_open = (tokens, idx) => {
    const token = tokens[idx];
    const inline = tokens[idx + 1];
    const meta = { align: 'left', highlight: false, highlightColor: DEFAULT_HEADING_HL };
    if (inline && Array.isArray(inline.children)) {
      const mi = inline.children.findIndex((c) => c.type === 'html_inline' && HEADING_META_COMMENT_RE.test(String(c.content || '').trim()));
      if (mi >= 0) {
        const parsed = parseHeadingMetaComment(inline.children[mi].content);
        meta.align = parsed.align;
        meta.highlight = parsed.highlight;
        meta.highlightColor = parsed.highlightColor;
        inline.children.splice(mi, 1);
        trimTokenTailSpace(inline);
      }
    }
    let cls = 'dd-heading';
    if (meta.align !== 'left') cls += ` dd-align-${meta.align}`;
    let style = '';
    if (meta.highlight) {
      cls += ' dd-heading-hl';
      style = ` style="background-color:${meta.highlightColor};color:${contrastText(meta.highlightColor)}"`;
    }
    return `<${token.tag} class="${cls}"${style}>`;
  };

  md.renderer.rules.heading_close = (tokens, idx) => `</${tokens[idx].tag}>\n`;

  md.renderer.rules.paragraph_open = (tokens, idx) => {
    const token = tokens[idx];
    const inline = tokens[idx + 1];
    const indent = extractInlineIndent(inline);
    if (token.hidden) return '';
    return indent ? `<p style="margin-left:${indent * 2}em">` : '<p>';
  };
  md.renderer.rules.paragraph_close = (tokens, idx) => (tokens[idx].hidden ? '' : '</p>\n');

  md.renderer.rules.list_item_open = (tokens, idx) => {
    let j = idx + 1;
    while (j < tokens.length && tokens[j].type !== 'inline' && tokens[j].type !== 'list_item_close') j += 1;
    const indent = tokens[j] && tokens[j].type === 'inline' ? extractInlineIndent(tokens[j]) : 0;
    return indent ? `<li style="margin-left:${indent * 2}em">` : '<li>';
  };

  md.renderer.rules.link_open = (tokens, idx) => {
    const token = tokens[idx];
    const href = token.attrGet('href') || '';
    const external = /^https?:/i.test(href);
    return `<a href="${escapeAttr(href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>`;
  };

  let html = md.render(restrictRawHtml(markdown), {});
  // 任务列表渲染为可视复选框（保留缩进内联样式）
  html = html.replace(/<li( style="[^"]*")?>\[([ xX])\]\s*/g, (m, style, mark) => {
    const checked = mark.toLowerCase() === 'x';
    return `<li class="task-item"${style || ''}><span class="task-check${checked ? ' checked' : ''}" aria-hidden="true"></span>`;
  });
  return html;
}

const EXPORT_CSS = `
:root {
  --bg: #ffffff;
  --text: #1f2329;
  --muted: #6b7280;
  --border: #e5e7eb;
  --soft: #f5f6f8;
  --accent: #3370ff;
  --code-bg: #f6f8fa;
  --code-text: #24292f;
  --hl-keyword: #cf222e;
  --hl-string: #0a3069;
  --hl-comment: #6e7781;
  --hl-number: #0550ae;
  --hl-title: #8250df;
  --hl-type: #953800;
  --hl-attr: #0550ae;
  --hl-tag: #116329;
  --hl-meta: #57606a;
  --hl-add: #116329;
  --hl-add-bg: #dafbe1;
  --hl-del: #82071e;
  --hl-del-bg: #ffebe9;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #17181c;
    --text: #e6e8ec;
    --muted: #9aa1ad;
    --border: #2c2f36;
    --soft: #1f2228;
    --accent: #6b9bff;
    --code-bg: #14171d;
    --code-text: #c9d1d9;
    --hl-keyword: #ff7b72;
    --hl-string: #a5d6ff;
    --hl-comment: #8b949e;
    --hl-number: #79c0ff;
    --hl-title: #d2a8ff;
    --hl-type: #ffa657;
    --hl-attr: #79c0ff;
    --hl-tag: #7ee787;
    --hl-meta: #8b949e;
    --hl-add: #aff5b4;
    --hl-add-bg: #033a16;
    --hl-del: #ffdcd7;
    --hl-del-bg: #67060c;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  font-size: 16px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
}
.doc {
  max-width: 860px;
  margin: 0 auto;
  padding: 56px 48px 96px;
  word-wrap: break-word;
}
.doc > :first-child { margin-top: 0; }
h1, h2, h3, h4, h5, h6 { line-height: 1.35; font-weight: 700; margin: 1.6em 0 0.6em; letter-spacing: -0.01em; }
.dd-align-left { text-align: left; }
.dd-align-center { text-align: center; }
.dd-align-right { text-align: right; }
.dd-align-justify { text-align: justify; }
.dd-heading-hl { padding: 0.14em 0.5em; border-radius: 8px; }
h1.dd-heading-hl, h2.dd-heading-hl { border-bottom-color: color-mix(in srgb, currentColor 20%, transparent); }
h1 { font-size: 2em; padding-bottom: 0.3em; border-bottom: 1px solid var(--border); }
h2 { font-size: 1.55em; padding-bottom: 0.25em; border-bottom: 1px solid var(--border); }
h3 { font-size: 1.28em; }
h4 { font-size: 1.1em; }
h5 { font-size: 1em; }
h6 { font-size: 0.92em; color: var(--muted); }
p { margin: 0.75em 0; }
a { color: var(--accent); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); }
a:hover { border-bottom-color: var(--accent); }
strong { font-weight: 700; }
u { text-decoration: underline; text-underline-offset: 3px; }
code {
  font-family: "JetBrains Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "Liberation Mono", "Microsoft YaHei", monospace;
  font-size: 0.88em;
  background: var(--soft);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 0.12em 0.38em;
}
blockquote {
  margin: 1em 0;
  padding: 0.35em 1.1em;
  border-left: 3px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
  border-radius: 0 8px 8px 0;
  color: var(--muted);
}
blockquote > :first-child { margin-top: 0.3em; }
blockquote > :last-child { margin-bottom: 0.3em; }
blockquote blockquote { margin: 0.6em 0; }
ul, ol { margin: 0.7em 0; padding-left: 1.6em; }
li { margin: 0.28em 0; }
li > p { margin: 0.2em 0; }
li.task-item { list-style: none; margin-left: -1.45em; display: flex; align-items: flex-start; gap: 0.5em; }
li.task-item > .task-check {
  flex: none;
  width: 1.05em; height: 1.05em;
  margin-top: 0.33em;
  border: 1.5px solid color-mix(in srgb, var(--muted) 65%, transparent);
  border-radius: 4px;
  background: var(--bg);
  display: inline-block;
  position: relative;
}
li.task-item > .task-check.checked { background: var(--accent); border-color: var(--accent); }
li.task-item > .task-check.checked::after {
  content: "";
  position: absolute;
  left: 0.3em; top: 0.1em;
  width: 0.28em; height: 0.55em;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg);
}
hr { border: none; border-top: 1px solid var(--border); margin: 2em 0; }
table { border-collapse: collapse; width: 100%; margin: 1.1em 0; font-size: 0.95em; display: table; }
th, td { border: 1px solid var(--border); padding: 0.5em 0.85em; text-align: left; vertical-align: top; }
th { background: var(--soft); font-weight: 600; }
tr:nth-child(even) td { background: color-mix(in srgb, var(--soft) 55%, transparent); }
.md-img { display: block; max-width: 100%; margin: 1.4em auto; }
.md-img img { display: block; width: 100%; height: auto; border-radius: 10px; }
.md-img.align-center { margin-left: auto; margin-right: auto; }
.md-img.align-left { margin-left: 0; margin-right: auto; }
.md-img.align-right { margin-left: auto; margin-right: 0; }
.md-img[style*="width"] { width: 100%; }
.code-block {
  position: relative;
  margin: 1.1em 0;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
}
.code-block .code-lang {
  position: absolute;
  top: 8px; right: 14px;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
  font-family: "Segoe UI", sans-serif;
  user-select: none;
}
.code-block pre {
  margin: 0;
  padding: 16px 18px;
  overflow-x: auto;
  font-size: 13.5px;
  line-height: 1.65;
  tab-size: 2;
}
.code-block pre code {
  background: none; border: none; padding: 0;
  font-size: inherit;
  color: var(--code-text);
  white-space: pre;
  font-family: "JetBrains Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "Liberation Mono", "Microsoft YaHei", monospace;
}
.hljs { color: var(--code-text); background: transparent; }
.hljs-keyword, .hljs-doctag, .hljs-template-tag, .hljs-template-variable, .hljs-variable.language_, .hljs-selector-tag { color: var(--hl-keyword); }
.hljs-string, .hljs-regexp, .hljs-meta .hljs-string { color: var(--hl-string); }
.hljs-comment, .hljs-quote { color: var(--hl-comment); font-style: italic; }
.hljs-number, .hljs-literal, .hljs-symbol, .hljs-bullet, .hljs-link { color: var(--hl-number); }
.hljs-title, .hljs-section, .hljs-title.function_, .hljs-title.class_ { color: var(--hl-title); }
.hljs-type, .hljs-built_in, .hljs-class .hljs-title { color: var(--hl-type); }
.hljs-attr, .hljs-attribute, .hljs-property, .hljs-selector-attr, .hljs-selector-class, .hljs-selector-id, .hljs-variable, .hljs-params { color: var(--hl-attr); }
.hljs-tag, .hljs-name, .hljs-selector-pseudo { color: var(--hl-tag); }
.hljs-meta, .hljs-subst { color: var(--hl-meta); }
.hljs-addition { color: var(--hl-add); background: var(--hl-add-bg); }
.hljs-deletion { color: var(--hl-del); background: var(--hl-del-bg); }
.hljs-emphasis { font-style: italic; }
.hljs-strong { font-weight: 700; }
@media print {
  :root {
    --bg: #ffffff; --text: #1f2329; --muted: #6b7280; --border: #e5e7eb; --soft: #f5f6f8; --accent: #3370ff;
    --code-bg: #f6f8fa; --code-text: #24292f;
    --hl-keyword: #cf222e; --hl-string: #0a3069; --hl-comment: #6e7781; --hl-number: #0550ae; --hl-title: #8250df;
    --hl-type: #953800; --hl-attr: #0550ae; --hl-tag: #116329; --hl-meta: #57606a;
    --hl-add: #116329; --hl-add-bg: #dafbe1; --hl-del: #82071e; --hl-del-bg: #ffebe9;
  }
  body { background: #ffffff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .doc { max-width: none; padding: 0; }
  .code-block, blockquote, table, .md-img, pre, tr { break-inside: avoid; }
  h1, h2, h3, h4 { break-after: avoid; }
  a { color: var(--text); border-bottom: none; }
}
`;

function buildStandaloneHtml({ title, bodyHtml, extraCss = '' }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="generator" content="DocDeck">
<title>${escapeHtml(title || '文档')}</title>
<style>${EXPORT_CSS}${extraCss}</style>
</head>
<body>
<article class="doc">
${bodyHtml}
</article>
</body>
</html>
`;
}

function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function isRemoteOrData(src) {
  return /^(https?:|data:|blob:)/i.test(src);
}

/** 解析文档中的图片引用为工作区内的绝对路径（仅限工作区内且存在） */
function resolveLocalImage(root, docRel, src) {
  if (!src || isRemoteOrData(src)) return null;
  let rel = String(src).replace(/^\.\//, '');
  let baseDir;
  if (rel.startsWith('assets/')) {
    baseDir = path.resolve(root);
  } else {
    const docDir = path.dirname(path.resolve(root, ...docRel.split('/')));
    baseDir = docDir;
  }
  const full = path.resolve(baseDir, ...decodeURIComponentSafe(rel).split('/'));
  const back = path.relative(path.resolve(root), full);
  if (back.startsWith('..') || path.isAbsolute(back)) return null;
  return full;
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return s;
  }
}

/** 把工作区内图片转换为 data URI，供自包含 HTML / PDF 使用 */
function makeImageEmbedder(root, docRel) {
  return (src) => {
    if (!src || isRemoteOrData(src)) return src;
    const full = resolveLocalImage(root, docRel, src);
    if (!full) return src;
    try {
      const buf = fs.readFileSync(full);
      return `data:${mimeOf(full)};base64,${buf.toString('base64')}`;
    } catch (e) {
      return src; // 文件缺失时保留原路径，导出内容不崩溃
    }
  };
}

/** 构建自包含 HTML（图片内嵌为 base64） */
function buildExportHtml({ root, docRel, markdown }) {
  const title = path.basename(docRel).replace(/\.md$/i, '');
  const bodyHtml = renderMarkdownToHtml(markdown, { resolveImage: makeImageEmbedder(root, docRel) });
  return { title, html: buildStandaloneHtml({ title, bodyHtml }) };
}

/** 从 Markdown 内容中提取引用的本地资源相对路径（assets/...） */
function collectAssetRefs(markdown) {
  const refs = new Set();
  const re = /!\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  let m;
  while ((m = re.exec(markdown))) {
    const src = m[1];
    if (!isRemoteOrData(src) && /^assets\//.test(src)) refs.add(src);
  }
  const re2 = /<img\b[^>]*\bsrc\s*=\s*["'](assets\/[^"']+)["']/gi;
  while ((m = re2.exec(markdown))) refs.add(m[1]);
  return [...refs];
}

/** 导出 Markdown：按需把引用的图片复制到导出目录下的 assets/ 中（保持相对路径不变） */
async function exportMarkdownFile({ root, content, targetPath, copyAssets = true }) {
  const dir = path.dirname(targetPath);
  let copied = 0;
  const missing = [];
  if (copyAssets) {
    for (const ref of collectAssetRefs(content)) {
      const srcFull = path.resolve(root, ...ref.split('/'));
      const back = path.relative(path.resolve(root), srcFull);
      if (back.startsWith('..') || path.isAbsolute(back)) continue;
      const destFull = path.resolve(dir, ...ref.split('/'));
      try {
        // eslint-disable-next-line no-await-in-loop
        const st = await fsp.stat(srcFull);
        if (st.isFile()) {
          // eslint-disable-next-line no-await-in-loop
          await fsp.mkdir(path.dirname(destFull), { recursive: true });
          // eslint-disable-next-line no-await-in-loop
          await fsp.copyFile(srcFull, destFull);
          copied += 1;
        }
      } catch (e) {
        if (e.code === 'ENOENT') missing.push(ref);
      }
    }
  }
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(targetPath, content, 'utf8');
  return { path: targetPath, copied, missing };
}

async function exportHtmlFile({ root, docRel, markdown, targetPath }) {
  const { html } = buildExportHtml({ root, docRel, markdown });
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  await fsp.writeFile(targetPath, html, 'utf8');
  return { path: targetPath, bytes: Buffer.byteLength(html, 'utf8') };
}

module.exports = {
  renderMarkdownToHtml,
  buildStandaloneHtml,
  buildExportHtml,
  collectAssetRefs,
  exportMarkdownFile,
  exportHtmlFile,
  makeImageEmbedder,
  parseDocdeckMeta,
  restrictRawHtml,
  parseHeadingMetaComment,
  normalizeColor,
  contrastText,
  EXPORT_CSS
};
