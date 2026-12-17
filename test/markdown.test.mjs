import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdown,
  serializeBlocks,
  htmlToMarkdown,
  sanitizeInlineHtml,
  blocksToPlainText
} from '../src/renderer/js/lib/markdown.js';

test('段落与行内格式往返', () => {
  const src = '# 标题一\n\n这是**加粗**、*斜体*、~~删除线~~、`code` 和 [链接](https://example.com) 的段落。\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[1].type, 'paragraph');
  assert.match(blocks[1].html, /<strong>加粗<\/strong>/);
  assert.match(blocks[1].html, /<em>斜体<\/em>/);
  assert.match(blocks[1].html, /<s>删除线<\/s>/);
  assert.match(blocks[1].html, /<code>code<\/code>/);
  assert.match(blocks[1].html, /<a href="https:\/\/example.com">链接<\/a>/);
  const out = serializeBlocks(blocks);
  assert.equal(out, src);
  assert.deepEqual(parseMarkdown(out), blocks);
});

test('下划线使用 <u> 保留', () => {
  const blocks = [{ type: 'paragraph', html: '前<u>下划线</u>后' }];
  const md = serializeBlocks(blocks);
  assert.equal(md.trim(), '前<u>下划线</u>后');
  const back = parseMarkdown(md);
  assert.equal(back[0].html, '前<u>下划线</u>后');
});

test('特殊字符转义往返不丢失', () => {
  const text = '价格 5 * 3 = 15，a_b_c，<tag>，反引号 ` 与 &amp; 以及 # 井号';
  const blocks = [{ type: 'paragraph', html: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }];
  const md = serializeBlocks(blocks);
  const back = parseMarkdown(md);
  assert.equal(blocksToPlainText(back), text);
  assert.equal(serializeBlocks(back), md);
});

test('代码块保留语言与反引号', () => {
  const blocks = [{ type: 'code', lang: 'python', code: 'def f():\n    return "```"\n' }];
  const md = serializeBlocks(blocks);
  assert.match(md, /^````python\n/);
  const back = parseMarkdown(md);
  assert.equal(back[0].type, 'code');
  assert.equal(back[0].lang, 'python');
  assert.equal(back[0].code, 'def f():\n    return "```"');
});

test('引用块（含多段与嵌套）', () => {
  const src = '> 第一段\n>\n> 第二段\n>\n> > 嵌套引用\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].type, 'quote');
  assert.equal(blocks[0].children.length, 3);
  assert.equal(blocks[0].children[2].type, 'quote');
  const out = serializeBlocks(blocks);
  assert.equal(out, src);
});

test('列表与任务列表', () => {
  const src = '- 第一项\n- 第二项 **重点**\n\n1. 有序一\n2. 有序二\n\n- [x] 已完成\n- [ ] 未完成\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].ordered, false);
  assert.equal(blocks[0].items.length, 2);
  assert.equal(blocks[1].ordered, true);
  assert.equal(blocks[1].items[1].html, '有序二');
  assert.equal(blocks[2].items[0].checked, true);
  assert.equal(blocks[2].items[1].checked, false);
  assert.equal(serializeBlocks(blocks), src);
});

test('图片块与布局元数据', () => {
  const src = '![示意图](assets/2026-12/a.png "docdeck:w=60;align=left")\n\n![默认](assets/2026-12/b.png)\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].type, 'image');
  assert.equal(blocks[0].width, '60%');
  assert.equal(blocks[0].align, 'left');
  assert.equal(blocks[1].width, '100%');
  assert.equal(blocks[1].align, 'center');
  assert.equal(serializeBlocks(blocks), src);
});

test('表格往返', () => {
  const src = '| 名称 | 说明 |\n| --- | --- |\n| 甲 | **重点** |\n| 乙 | 含 \\| 竖线 |\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].type, 'table');
  assert.deepEqual(blocks[0].headers, ['名称', '说明']);
  assert.equal(blocks[0].rows.length, 2);
  assert.equal(blocks[0].rows[0][1], '<strong>重点</strong>');
  const out = serializeBlocks(blocks);
  const back = parseMarkdown(out);
  assert.deepEqual(back[0].headers, blocks[0].headers);
  assert.equal(blocksToPlainText(back), blocksToPlainText(blocks));
});

test('分割线与空文档', () => {
  assert.deepEqual(parseMarkdown(''), []);
  assert.equal(serializeBlocks([]), '');
  const blocks = parseMarkdown('段落\n\n---\n\n段落二\n');
  assert.equal(blocks[1].type, 'hr');
  assert.equal(serializeBlocks(blocks), '段落\n\n---\n\n段落二\n');
});

test('危险 HTML 被清洗', () => {
  const clean = sanitizeInlineHtml('<strong onclick="alert(1)">粗</strong><script>alert(2)</script><img src="javascript:alert(3)"><a href="javascript:alert(4)">bad</a><a href="https://a.com">ok</a>');
  // 危险的 javascript: 链接会被去壳（丢弃 <a> 标签本身，保留文字）
  assert.equal(clean, '<strong>粗</strong>bad<a href="https://a.com">ok</a>');
  const blocks = parseMarkdown('hi <script>alert(1)</script> **ok**\n\n<img src=x onerror=alert(1)>\n');
  const joined = JSON.stringify(blocks);
  assert.ok(!joined.includes('script'));
  assert.ok(!joined.includes('onerror'));
});

test('外部 Markdown 兼容：常见写法可解析', () => {
  const src = '## 二级标题\n\n> 引用一行\n\n```js\nconst a = 1;\n```\n\n- [ ] 待办\n\n1. 一\n2. 二\n';
  const blocks = parseMarkdown(src);
  assert.equal(blocks[0].tag, undefined);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'quote');
  assert.equal(blocks[2].lang, 'javascript');
  assert.equal(blocks[3].items[0].checked, false);
  assert.equal(blocks[4].ordered, true);
});

test('行内 HTML→Markdown：代码与嵌套', () => {
  assert.equal(htmlToMarkdown('<strong>a <em>b</em></strong>'), '**a *b***');
  assert.equal(htmlToMarkdown('<code>a`b</code>'), '``a`b``');
  assert.equal(htmlToMarkdown('x<br>y'), 'x<br>y');
  assert.equal(htmlToMarkdown('<a href="https://x.y">链接</a>'), '[链接](https://x.y)');
});
