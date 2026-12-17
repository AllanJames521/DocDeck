/**
 * Markdown ⇄ 块模型 双向转换（渲染进程与测试共用，纯字符串处理，不依赖 DOM）
 *
 * 块类型：
 *  - paragraph  { type, html }
 *  - heading    { type, level(1-6), html }
 *  - quote      { type, children: [paragraph | quote] }
 *  - code       { type, lang, code }
 *  - image      { type, src, alt, width('100%'), align('left'|'center'|'right') }
 *  - list       { type, ordered, items: [{ html, checked: null|boolean }] }
 *  - table      { type, headers: [html], rows: [[html]] }
 *  - hr         { type }
 */
import MarkdownIt from '../../vendor/markdown-it.mjs';

export const md = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: false,
  typographer: false
});

export const LANGS = [
  { value: 'plaintext', label: '纯文本（不高亮）' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'python', label: 'Python' },
  { value: 'java', label: 'Java' },
  { value: 'c', label: 'C' },
  { value: 'cpp', label: 'C++' },
  { value: 'csharp', label: 'C#' },
  { value: 'go', label: 'Go' },
  { value: 'rust', label: 'Rust' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'scss', label: 'SCSS' },
  { value: 'sql', label: 'SQL' },
  { value: 'bash', label: 'Bash / Shell' },
  { value: 'json', label: 'JSON' },
  { value: 'xml', label: 'XML' },
  { value: 'yaml', label: 'YAML' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'php', label: 'PHP' },
  { value: 'ruby', label: 'Ruby' },
  { value: 'kotlin', label: 'Kotlin' },
  { value: 'swift', label: 'Swift' },
  { value: 'objectivec', label: 'Objective-C' },
  { value: 'lua', label: 'Lua' },
  { value: 'r', label: 'R' },
  { value: 'perl', label: 'Perl' },
  { value: 'powershell', label: 'PowerShell' },
  { value: 'dockerfile', label: 'Dockerfile' },
  { value: 'diff', label: 'Diff' },
  { value: 'ini', label: 'INI / TOML' },
  { value: 'graphql', label: 'GraphQL' },
  { value: 'dart', label: 'Dart' },
  { value: 'scala', label: 'Scala' },
  { value: 'protobuf', label: 'Protobuf' }
];

const LANG_ALIASES = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  python3: 'python',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  yml: 'yaml',
  cs: 'csharp',
  'c++': 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  h: 'c',
  md: 'markdown',
  rb: 'ruby',
  kt: 'kotlin',
  ps1: 'powershell',
  pwsh: 'powershell',
  docker: 'dockerfile',
  html: 'html',
  htm: 'html',
  svg: 'xml',
  toml: 'ini',
  text: 'plaintext',
  txt: 'plaintext'
};

export function normalizeLang(lang) {
  const l = String(lang || '').trim().toLowerCase();
  if (!l) return 'plaintext';
  return LANG_ALIASES[l] || l;
}

/** highlight.js 使用的语言 id（HTML 使用 xml 语法） */
export function hljsLang(lang) {
  const l = normalizeLang(lang);
  if (l === 'html') return 'xml';
  return l;
}

export function langLabel(lang) {
  const l = normalizeLang(lang);
  const hit = LANGS.find((x) => x.value === l);
  return hit ? hit.label : l;
}

/* ------------------------------------------------------------------ */
/* HTML 词法分析                                                        */
/* ------------------------------------------------------------------ */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  times: '×',
  divide: '÷',
  laquo: '«',
  raquo: '»'
};

export function decodeEntities(str) {
  return String(str).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch (e) {
          return m;
        }
      }
      return m;
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : m;
  });
}

export function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(raw))) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5] || '');
  }
  return attrs;
}

export function tokenizeHtml(html) {
  const src = String(html || '');
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      tokens.push({ type: 'text', value: src.slice(i) });
      break;
    }
    if (lt > i) tokens.push({ type: 'text', value: src.slice(i, lt) });
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) {
      const end = src.indexOf('>', lt);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/.exec(src.slice(lt));
    if (!m) {
      tokens.push({ type: 'text', value: '<' });
      i = lt + 1;
      continue;
    }
    const rawAttrs = m[3] || '';
    tokens.push({
      type: m[1] ? 'close' : 'open',
      tag: m[2].toLowerCase(),
      attrs: m[1] ? {} : parseAttrs(rawAttrs),
      selfClose: !m[1] && /\/\s*$/.test(rawAttrs)
    });
    i = lt + m[0].length;
  }
  return tokens;
}

/* ------------------------------------------------------------------ */
/* 行内 HTML 白名单清洗（Markdown → 编辑器模型）                          */
/* ------------------------------------------------------------------ */

const ALLOWED_INLINE = new Set(['strong', 'em', 's', 'u', 'code', 'a', 'br', 'img']);

function normalizeTag(tag) {
  switch (tag) {
    case 'b':
      return 'strong';
    case 'i':
      return 'em';
    case 'del':
    case 'strike':
      return 's';
    default:
      return tag;
  }
}

function isSafeHref(href) {
  const h = String(href || '').trim();
  if (!h) return false;
  if (/^(https?:|mailto:)/i.test(h)) return true;
  if (/^#/.test(h)) return true;
  return false;
}

function isSafeImgSrc(src) {
  const s = String(src || '').trim();
  if (!s) return false;
  if (/^(https?:|data:image\/)/i.test(s)) return true;
  // 相对路径（工作区资源 assets/...）
  if (/^[a-z0-9_\-./%]+\.[a-z0-9]+$/i.test(s) && !s.startsWith('/')) return true;
  return false;
}

/** 清洗任意行内 HTML，只保留白名单标签与属性；<img> 统一改写为 data-src 形式 */
export function sanitizeInlineHtml(html) {
  const tokens = tokenizeHtml(html);
  let out = '';
  let skipDepth = 0;
  const openStack = []; // 记录已输出开标签的节点，保证关闭标签成对
  const skipTags = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'textarea', 'select']);
  for (const tk of tokens) {
    if (tk.type === 'text') {
      if (!skipDepth) out += tk.value;
      continue;
    }
    const tag = normalizeTag(tk.tag);
    if (skipTags.has(tk.tag)) {
      if (tk.type === 'open' && !tk.selfClose) skipDepth += 1;
      else if (tk.type === 'close' && skipDepth > 0) skipDepth -= 1;
      continue;
    }
    if (skipDepth) continue;
    if (tag === 'br') {
      if (tk.type === 'open') out += '<br>';
      continue;
    }
    if (tag === 'img') {
      if (tk.type === 'open') {
        const src = tk.attrs['data-src'] || tk.attrs.src || '';
        if (isSafeImgSrc(src)) {
          const alt = tk.attrs.alt || '';
          out += `<img data-src="${escapeAttr(src)}" alt="${escapeAttr(alt)}">`;
        }
      }
      continue;
    }
    if (!ALLOWED_INLINE.has(tag)) continue; // 非白名单标签：去壳留内容
    if (tk.type === 'open') {
      if (tk.selfClose) continue;
      if (tag === 'a') {
        const href = tk.attrs.href || '';
        if (isSafeHref(href)) {
          out += `<a href="${escapeAttr(href)}">`;
          openStack.push({ tag, emitted: true });
        } else {
          openStack.push({ tag, emitted: false });
        }
      } else {
        out += `<${tag}>`;
        openStack.push({ tag, emitted: true });
      }
    } else {
      // 关闭标签：弹出最近的同名开标签；成对输出时再写入闭合标签
      let idx = -1;
      for (let k = openStack.length - 1; k >= 0; k -= 1) {
        if (openStack[k].tag === tag) {
          idx = k;
          break;
        }
      }
      if (idx === -1) continue;
      while (openStack.length > idx) {
        const top = openStack.pop();
        if (top.emitted) out += `</${top.tag}>`;
      }
    }
  }
  while (openStack.length) {
    const top = openStack.pop();
    if (top.emitted) out += `</${top.tag}>`;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Markdown → 块                                                       */
/* ------------------------------------------------------------------ */

function findClose(tokens, start, openType, closeType) {
  let depth = 0;
  for (let j = start; j < tokens.length; j += 1) {
    if (tokens[j].type === openType) depth += 1;
    else if (tokens[j].type === closeType) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return tokens.length - 1;
}

function renderInlineToken(token) {
  if (!token || !Array.isArray(token.children) || token.children.length === 0) return '';
  return md.renderer.renderInline(token.children, md.options, {});
}

function inlineToHtml(token) {
  return sanitizeInlineHtml(renderInlineToken(token)).trim();
}

function standaloneImage(token) {
  if (!token || !Array.isArray(token.children)) return null;
  const meaningful = token.children.filter((c) => !(c.type === 'text' && !c.content.trim()));
  if (meaningful.length === 1 && meaningful[0].type === 'image') return meaningful[0];
  return null;
}

function parseImageMeta(title) {
  const meta = { width: '100%', align: 'center' };
  const raw = String(title || '');
  if (raw.startsWith('docdeck:')) {
    for (const part of raw.slice('docdeck:'.length).split(';')) {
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

function imageBlockFromToken(token) {
  const src = token.attrGet('src') || '';
  const title = token.attrGet('title') || '';
  const meta = parseImageMeta(title);
  return {
    type: 'image',
    src,
    alt: token.content || '',
    width: meta.width,
    align: meta.align
  };
}

function parseTokenRange(tokens, start, end) {
  const blocks = [];
  let i = start;
  while (i < end) {
    const t = tokens[i];
    switch (t.type) {
      case 'heading_open': {
        const inline = tokens[i + 1];
        const level = Math.min(6, Math.max(1, parseInt(t.tag.slice(1), 10) || 1));
        blocks.push({ type: 'heading', level, html: inlineToHtml(inline) });
        i += 3;
        break;
      }
      case 'paragraph_open': {
        const inline = tokens[i + 1];
        const img = standaloneImage(inline);
        if (img) {
          blocks.push(imageBlockFromToken(img));
        } else {
          const html = inlineToHtml(inline);
          if (html) blocks.push({ type: 'paragraph', html });
        }
        i += 3;
        break;
      }
      case 'blockquote_open': {
        const close = findClose(tokens, i, 'blockquote_open', 'blockquote_close');
        const inner = parseTokenRange(tokens, i + 1, close);
        const children = [];
        for (const b of inner) {
          if (b.type === 'paragraph' || b.type === 'quote') children.push(b);
          else if (b.type === 'heading') children.push({ type: 'paragraph', html: b.html });
          else if (b.type === 'code') children.push({ type: 'paragraph', html: plainTextToHtml(b.code) });
          else if (b.type === 'list') {
            for (const it of b.items) children.push({ type: 'paragraph', html: it.html || '' });
          } else if (b.type === 'image') {
            children.push({ type: 'paragraph', html: plainTextToHtml(b.alt || b.src || '图片') });
          }
        }
        if (children.length) blocks.push({ type: 'quote', children });
        i = close + 1;
        break;
      }
      case 'fence':
      case 'code_block': {
        const info = String(t.info || '').trim();
        const lang = info ? normalizeLang(info.split(/\s+/)[0]) : 'plaintext';
        blocks.push({ type: 'code', lang, code: String(t.content || '').replace(/\n$/, '') });
        i += 1;
        break;
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const ordered = t.type === 'ordered_list_open';
        const close = findClose(tokens, i, t.type, ordered ? 'ordered_list_close' : 'bullet_list_close');
        const items = [];
        let j = i + 1;
        while (j < close) {
          if (tokens[j].type === 'list_item_open') {
            const itemClose = findClose(tokens, j, 'list_item_open', 'list_item_close');
            const inlines = [];
            let nestedLevel = 0;
            for (let k = j + 1; k < itemClose; k += 1) {
              if (tokens[k].type === 'bullet_list_open' || tokens[k].type === 'ordered_list_open') nestedLevel += 1;
              else if (tokens[k].type === 'bullet_list_close' || tokens[k].type === 'ordered_list_close') nestedLevel = Math.max(0, nestedLevel - 1);
              else if (tokens[k].type === 'inline') inlines.push({ token: tokens[k], nested: nestedLevel > 0 });
            }
            if (inlines.length) {
              let html = inlineToHtml(inlines[0].token);
              let checked = null;
              const m = /^\[([ xX])\]\s+/.exec(html);
              if (m) {
                checked = m[1].toLowerCase() === 'x';
                html = html.slice(m[0].length);
              }
              for (let n = 1; n < inlines.length; n += 1) {
                const extra = inlineToHtml(inlines[n].token);
                if (extra) html += `<br>${inlines[n].nested ? '· ' : ''}${extra}`;
              }
              items.push({ html, checked });
            } else {
              items.push({ html: '', checked: null });
            }
            j = itemClose + 1;
          } else {
            j += 1;
          }
        }
        if (items.length) blocks.push({ type: 'list', ordered, items });
        i = close + 1;
        break;
      }
      case 'table_open': {
        const close = findClose(tokens, i, 'table_open', 'table_close');
        const headers = [];
        const rows = [];
        let row = null;
        let inHead = false;
        for (let k = i + 1; k < close; k += 1) {
          const tk = tokens[k];
          if (tk.type === 'thead_open') inHead = true;
          else if (tk.type === 'thead_close') inHead = false;
          else if (tk.type === 'tr_open') row = [];
          else if (tk.type === 'tr_close') {
            if (row) {
              if (inHead) headers.push(...row);
              else rows.push(row);
            }
            row = null;
          } else if (tk.type === 'inline' && row) {
            row.push(inlineToHtml(tk));
          }
        }
        if (!headers.length && rows.length) headers.push(...rows.shift());
        const cols = Math.max(headers.length, ...rows.map((r) => r.length), 1);
        while (headers.length < cols) headers.push('');
        const normRows = rows.map((r) => {
          const c = r.slice(0, cols);
          while (c.length < cols) c.push('');
          return c;
        });
        if (headers.length) blocks.push({ type: 'table', headers, rows: normRows });
        i = close + 1;
        break;
      }
      case 'hr':
        blocks.push({ type: 'hr' });
        i += 1;
        break;
      case 'html_block': {
        const clean = sanitizeInlineHtml(String(t.content || '')).trim();
        if (clean) blocks.push({ type: 'paragraph', html: clean });
        i += 1;
        break;
      }
      default:
        i += 1;
    }
  }
  return blocks;
}

export function parseMarkdown(source) {
  const src = String(source == null ? '' : source).replace(/\r\n?/g, '\n');
  if (!src.trim()) return [];
  let tokens;
  try {
    tokens = md.parse(src, {});
  } catch (e) {
    // 解析异常时降级为纯文本段落，保证内容不丢失
    return src.split(/\n{2,}/).filter((s) => s.trim()).map((s) => ({ type: 'paragraph', html: plainTextToHtml(s) }));
  }
  return parseTokenRange(tokens, 0, tokens.length);
}

/* ------------------------------------------------------------------ */
/* 块 → Markdown                                                       */
/* ------------------------------------------------------------------ */

export function plainTextToHtml(text) {
  return escapeHtml(String(text == null ? '' : text)).replace(/\n/g, '<br>');
}

export function htmlToPlainText(html) {
  const tokens = tokenizeHtml(html);
  let out = '';
  let skip = 0;
  for (const tk of tokens) {
    if (tk.type === 'text') {
      if (!skip) out += decodeEntities(tk.value);
    } else if (tk.type === 'open' && (tk.tag === 'script' || tk.tag === 'style')) {
      if (!tk.selfClose) skip += 1;
    } else if (tk.type === 'close' && (tk.tag === 'script' || tk.tag === 'style')) {
      skip = Math.max(0, skip - 1);
    } else if (tk.type === 'open' && tk.tag === 'br') {
      out += '\n';
    }
  }
  return out.replace(/\u00a0/g, ' ');
}

function escapeMdText(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/([\\`*_[\]<>~|])/g, '\\$1');
}

function escapeAlt(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\r?\n/g, ' ');
}

function wrapCodeSpan(text) {
  const raw = String(text).replace(/\n/g, ' ');
  if (!raw) return '``';
  const runs = raw.match(/`+/g) || [];
  const maxRun = runs.reduce((m, r) => Math.max(m, r.length), 0);
  const fence = '`'.repeat(maxRun + 1);
  const needsPad = /^`|`$/.test(raw) || (/^ /.test(raw) && / $/.test(raw));
  return needsPad ? `${fence} ${raw} ${fence}` : `${fence}${raw}${fence}`;
}

/** 行内 HTML → Markdown 行内源码 */
export function htmlToMarkdown(html) {
  const tokens = tokenizeHtml(html);
  let out = '';
  const stack = [];

  const finalize = (item) => {
    const content = out.slice(item.start);
    out = out.slice(0, item.start);
    if (item.kind === 'marker') {
      if (!content) return;
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(content);
      const core = m[2];
      if (!core) {
        out += content;
        return;
      }
      out += `${m[1]}${item.marker}${core}${item.marker}${m[3]}`;
    } else if (item.kind === 'underline') {
      if (content) out += `<u>${content.replace(/<\/?u>/g, '')}</u>`;
      else out += content;
    } else if (item.kind === 'code') {
      out += wrapCodeSpan(content);
    } else if (item.kind === 'link') {
      out += `[${content}](${item.href})`;
    } else {
      out += content;
    }
  };

  for (const tk of tokens) {
    if (tk.type === 'text') {
      const decoded = decodeEntities(tk.value).replace(/\u00a0/g, ' ');
      const inCode = stack.some((s) => s.kind === 'code');
      out += inCode ? decoded : escapeMdText(decoded);
      continue;
    }
    if (tk.type === 'open' || tk.type === 'close') {
      const tag = normalizeTag(tk.tag);
      if (tag === 'br') {
        if (tk.type === 'open') out += '<br>';
        continue;
      }
      if (tag === 'img') {
        if (tk.type === 'open') {
          const src = tk.attrs['data-src'] || tk.attrs.src || '';
          const alt = tk.attrs.alt || '';
          if (src) out += `![${escapeAlt(alt)}](${src})`;
        }
        continue;
      }
      if (tk.type === 'open') {
        if (tk.selfClose) continue;
        if (tag === 'strong') {
          stack.push({ tag, kind: 'marker', marker: '**', start: out.length });
        } else if (tag === 'em') {
          stack.push({ tag, kind: 'marker', marker: '*', start: out.length });
        } else if (tag === 's') {
          stack.push({ tag, kind: 'marker', marker: '~~', start: out.length });
        } else if (tag === 'u') {
          stack.push({ tag, kind: 'underline', start: out.length });
        } else if (tag === 'code') {
          stack.push({ tag, kind: 'code', start: out.length });
        } else if (tag === 'a') {
          const href = tk.attrs.href || '';
          if (isSafeHref(href)) stack.push({ tag, kind: 'link', href, start: out.length });
        }
      } else {
        // 关闭标签：找到最近的同类未闭合项，依次收尾
        let idx = -1;
        for (let k = stack.length - 1; k >= 0; k -= 1) {
          if (stack[k].tag === tag) {
            idx = k;
            break;
          }
        }
        if (idx >= 0) {
          while (stack.length > idx) finalize(stack.pop());
        }
      }
    }
  }
  while (stack.length) finalize(stack.pop());
  return out;
}

function escapeLineStart(mdText) {
  if (!mdText) return mdText;
  return mdText.replace(/^(\s*)(#{1,6}\s|>|[-+]\s|\d+[.)]\s)/, (m, sp, marker) => `${sp}\\${marker}`);
}

function longestBacktickRun(text) {
  const runs = String(text).match(/`+/g) || [];
  return runs.reduce((m, r) => Math.max(m, r.length), 0);
}

export function serializeQuoteBlock(quote) {
  const lines = [];
  const children = quote.children || [];
  children.forEach((child, idx) => {
    if (idx > 0) lines.push('>');
    let mdText;
    if (child.type === 'quote') mdText = serializeQuoteBlock(child);
    else mdText = htmlToMarkdown(child.html || '').trim();
    for (const line of mdText.split('\n')) {
      lines.push(line ? `> ${line}` : '>');
    }
  });
  return lines.join('\n') || '>';
}

function cellToMd(html) {
  return htmlToMarkdown(html || '').replace(/\|/g, '\\|').replace(/\n/g, '<br>').trim();
}

export function serializeBlock(b) {
  if (!b || !b.type) return '';
  switch (b.type) {
    case 'paragraph': {
      const text = htmlToMarkdown(b.html || '').trim();
      return text ? escapeLineStart(text) : '';
    }
    case 'heading': {
      const level = Math.min(6, Math.max(1, b.level || 1));
      const text = htmlToMarkdown(b.html || '').trim();
      return `${'#'.repeat(level)} ${text}`.trimEnd();
    }
    case 'quote':
      return serializeQuoteBlock(b);
    case 'code': {
      const code = String(b.code == null ? '' : b.code).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
      const fence = '`'.repeat(Math.max(3, longestBacktickRun(code) + 1));
      const lang = b.lang && b.lang !== 'plaintext' ? b.lang : '';
      return `${fence}${lang}\n${code ? `${code}\n` : ''}${fence}`;
    }
    case 'image': {
      const widthNum = parseInt(b.width, 10) || 100;
      const align = ['left', 'center', 'right'].includes(b.align) ? b.align : 'center';
      const metaNeeded = widthNum !== 100 || align !== 'center';
      const title = metaNeeded ? ` "docdeck:w=${widthNum};align=${align}"` : '';
      return `![${escapeAlt(b.alt || '')}](${b.src || ''}${title})`;
    }
    case 'list': {
      const items = b.items || [];
      return items
        .map((it, i) => {
          const mdText = escapeLineStart(htmlToMarkdown(it.html || '').trim());
          if (it.checked === true) return `- [x] ${mdText}`.trimEnd();
          if (it.checked === false) return `- [ ] ${mdText}`.trimEnd();
          const prefix = b.ordered ? `${i + 1}. ` : '- ';
          return `${prefix}${mdText}`.trimEnd();
        })
        .join('\n');
    }
    case 'table': {
      const headers = b.headers || [];
      const rows = b.rows || [];
      const cols = Math.max(headers.length, 1);
      const head = [];
      for (let i = 0; i < cols; i += 1) head.push(cellToMd(headers[i] || ''));
      const lines = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`];
      for (const row of rows) {
        const cells = [];
        for (let i = 0; i < cols; i += 1) cells.push(cellToMd(row[i] || ''));
        lines.push(`| ${cells.join(' | ')} |`);
      }
      return lines.join('\n');
    }
    case 'hr':
      return '---';
    default:
      return '';
  }
}

export function serializeBlocks(blocks) {
  const parts = (blocks || []).map(serializeBlock).filter((s) => s !== '' && s !== null && s !== undefined);
  return parts.length ? `${parts.join('\n\n')}\n` : '';
}

/** 递归收集文档纯文本 */
export function blocksToPlainText(blocks) {
  const out = [];
  const pushHtml = (html) => {
    const t = htmlToPlainText(html || '');
    if (t) out.push(t);
  };
  const walk = (list) => {
    for (const b of list || []) {
      if (!b) continue;
      if (b.type === 'paragraph' || b.type === 'heading') pushHtml(b.html);
      else if (b.type === 'quote') walk(b.children);
      else if (b.type === 'code') out.push(b.code || '');
      else if (b.type === 'list') for (const it of b.items || []) pushHtml(it.html);
      else if (b.type === 'table') {
        for (const h of b.headers || []) pushHtml(h);
        for (const r of b.rows || []) for (const c of r || []) pushHtml(c);
      } else if (b.type === 'image') out.push(b.alt || '');
    }
  };
  walk(blocks);
  return out.join('\n');
}

/** 将块转换为可供导出复用的标准 Markdown（与 serializeBlocks 等价，便于外部调用） */
export function blocksToMarkdown(blocks) {
  return serializeBlocks(blocks);
}
