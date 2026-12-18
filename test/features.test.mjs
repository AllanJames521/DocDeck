import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  parseMarkdown,
  serializeBlocks,
  sanitizeInlineHtml,
  htmlToMarkdown,
  normalizeColor,
  contrastText,
  validateLinkUrl,
  buildHeadingMetaComment,
  DEFAULT_HEADING_HL
} from '../src/renderer/js/lib/markdown.js';

const require = createRequire(import.meta.url);
const exporter = require('../src/main/exporter.js');
const { ConfigStore } = require('../src/main/config.js');

test('标题对齐与行高亮元数据往返不丢失', () => {
  const src = '# 居中高亮 <!-- docdeck:align=center;hl=1;hlc=#fff3b0 -->\n\n## 居右 <!-- docdeck:align=right -->\n\n### 普通标题\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].align, 'center');
  assert.equal(blocks[0].highlight, true);
  assert.equal(blocks[0].highlightColor, '#fff3b0');
  assert.equal(blocks[0].html, '居中高亮');
  assert.equal(blocks[1].align, 'right');
  assert.equal(blocks[1].highlight, false);
  assert.equal(blocks[2].align, 'left');
  assert.equal(blocks[2].highlight, false);
  assert.equal(serializeBlocks(blocks), src);
  // 默认标题不写元数据注释
  assert.equal(buildHeadingMetaComment({ align: 'left', highlight: false }), '');
});

test('非法标题元数据被忽略并回退默认值', () => {
  const blocks = parseMarkdown('# 标题 <!-- docdeck:align=diagonal;hl=yes;hlc=red -->\n');
  assert.equal(blocks[0].align, 'left');
  assert.equal(blocks[0].highlight, false);
  assert.equal(blocks[0].highlightColor, DEFAULT_HEADING_HL);
});

test('文字颜色：span / font 清洗与序列化', () => {
  assert.equal(normalizeColor('#ABC'), '#aabbcc');
  assert.equal(normalizeColor('rgb(229, 72, 77)'), '#e5484d');
  assert.equal(normalizeColor('red'), '');
  assert.equal(contrastText('#fff3b0'), '#1c2230');
  assert.equal(contrastText('#1c2230'), '#ffffff');

  // 仅保留 color，其余 style 属性丢弃
  const clean = sanitizeInlineHtml('<span style="color:#e5484d;background:url(x)">红</span><font color="#f00">字</font>');
  assert.equal(clean, '<span style="color:#e5484d">红</span><span style="color:#ff0000">字</span>');
  // 无颜色的 span 去壳保留文字
  assert.equal(sanitizeInlineHtml('<span style="background:red">x</span>'), 'x');

  const blocks = parseMarkdown('前<span style="color:#e5484d">红字</span>后\n');
  assert.match(blocks[0].html, /<span style="color:#e5484d">红字<\/span>/);
  const md = serializeBlocks(blocks);
  assert.match(md, /<span style="color:#e5484d">红字<\/span>/);
  assert.equal(htmlToMarkdown('<span style="color:#e5484d">红</span>字'), '<span style="color:#e5484d">红</span>字');
});

test('链接地址校验：仅允许 http(s) 与 mailto', () => {
  assert.equal(validateLinkUrl('https://example.com/a?b=1').ok, true);
  assert.equal(validateLinkUrl('http://example.com').ok, true);
  assert.equal(validateLinkUrl('mailto:name@example.com').ok, true);
  assert.equal(validateLinkUrl('javascript:alert(1)').ok, false);
  assert.equal(validateLinkUrl('data:text/html,hi').ok, false);
  assert.equal(validateLinkUrl('file:///etc/passwd').ok, false);
  assert.equal(validateLinkUrl('ftp://example.com').ok, false);
  assert.equal(validateLinkUrl('example.com').ok, false);
  assert.equal(validateLinkUrl('https://exa mple.com').ok, false);
  assert.equal(validateLinkUrl('').ok, false);
});

test('导出 HTML：标题对齐 / 高亮样式与原始 HTML 限制', () => {
  const html = exporter.renderMarkdownToHtml(
    '# 居中标题 <!-- docdeck:align=center;hl=1;hlc=#fff3b0 -->\n\n## 右对齐 <!-- docdeck:align=right -->\n'
  );
  assert.match(html, /<h1 class="dd-heading dd-align-center dd-heading-hl" style="background-color:#fff3b0;color:#1c2230">/);
  assert.match(html, /<h2 class="dd-heading dd-align-right">/);
  assert.ok(!html.includes('docdeck:align'), '元数据注释不应出现在导出结果中');
  assert.ok(exporter.EXPORT_CSS.includes('.dd-align-center'));
  assert.ok(exporter.EXPORT_CSS.includes('.dd-heading-hl'));

  const dangerous = exporter.renderMarkdownToHtml('<script>alert(1)</script>\n\n<iframe src="https://x.y"></iframe>\n\n<span style="color:#e5484d">安全</span>\n');
  assert.ok(!dangerous.includes('<script>'));
  assert.ok(!dangerous.includes('<iframe'));
  assert.ok(dangerous.includes('<span style="color:#e5484d">安全</span>'));
});

test('段落与列表项缩进：元数据往返与导出保留', () => {
  const src = '缩进段落 <!-- docdeck:indent=2 -->\n\n- 一级 <!-- docdeck:indent=1 -->\n- [x] 完成任务 <!-- docdeck:indent=2 -->\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].type, 'paragraph');
  assert.equal(blocks[0].indent, 2);
  assert.equal(blocks[0].html, '缩进段落');
  assert.equal(blocks[1].items[0].indent, 1);
  assert.equal(blocks[1].items[1].indent, 2);
  assert.equal(blocks[1].items[1].checked, true);
  assert.equal(serializeBlocks(blocks), src);

  // 普通段落不带缩进注释
  const plain = parseMarkdown('普通段落\n');
  assert.equal(plain[0].indent, undefined);
  assert.equal(serializeBlocks(plain), '普通段落\n');

  // 导出 HTML 保留缩进且不泄露注释
  const html = exporter.renderMarkdownToHtml(src);
  assert.match(html, /<p style="margin-left:4em">缩进段落<\/p>/);
  assert.match(html, /<li style="margin-left:2em">一级<\/li>/);
  assert.match(html, /<li class="task-item" style="margin-left:4em">/);
  assert.ok(!html.includes('docdeck:indent'));
});

test('配置存储：背景图名称白名单与遮罩范围限制', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docdeck-config-'));
  try {
    const store = new ConfigStore(dir);
    store.load();
    assert.equal(store.get().backgroundImage, null);
    assert.equal(store.get().backgroundMask, 45);

    store.update({ backgroundMask: 200 });
    assert.equal(store.get().backgroundMask, 90);
    store.update({ backgroundMask: -20 });
    assert.equal(store.get().backgroundMask, 0);

    store.update({ backgroundImage: '../../etc/passwd' });
    assert.equal(store.get().backgroundImage, null);
    store.update({ backgroundImage: 'bg-a1b2c3d4.png' });
    assert.equal(store.get().backgroundImage, 'bg-a1b2c3d4.png');
    store.update({ backgroundImage: null });
    assert.equal(store.get().backgroundImage, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
