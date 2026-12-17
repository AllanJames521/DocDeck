'use strict';

const WELCOME_DOC = `# 欢迎使用文档舱

**文档舱 DocDeck** 是一款本地优先的桌面文档工具：所有文档都以通用的 Markdown 文件保存在你选择的文件夹里，随时可以用其他工具打开、备份或迁移。

> 写作不必复杂。左侧管理分组与文档，中间专注写作，右侧随时查看大纲。

## 快速上手

- 在左侧目录树中右键分组，可以**新建文档**、**新建子分组**，也可以拖拽调整位置
- 在正文里输入 \`/\` 唤出插入菜单，快速插入标题、引用、代码块、图片或表格
- 选中文字后按 \`Ctrl+B\` 加粗、\`Ctrl+I\` 斜体、\`Ctrl+E\` 行内代码
- 文档会自动保存，也可以随时按 \`Ctrl+S\` 手动保存

## 代码块

在代码块左上角可以选择语言，代码会实时进行语法高亮：

\`\`\`javascript
function greet(name) {
  const message = \`你好，\${name}！\`;
  console.log(message);
  return message;
}

greet("文档舱");
\`\`\`

## 引用与图片

> 好的工具应当安静地待在后台，让你专注于内容本身。
> 选中图片后，可以调整它的宽度与对齐方式。

![文档舱界面示意](assets/welcome-illustration.svg)

## 待办清单

- [x] 选择存储根目录，初始化工作区
- [x] 新建第一个分组与文档
- [ ] 把这篇欢迎文档改写成你自己的第一篇笔记
- [ ] 试着把文档导出为 HTML，用浏览器打开看看

---

提示：随时可以在左下角的「设置」中更换存储目录、切换主题或调整自动保存间隔。
`;

const WELCOME_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="720" height="340" viewBox="0 0 720 340" role="img" aria-label="文档舱界面示意">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#e8f0ff"/>
      <stop offset="1" stop-color="#f7f9ff"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#3370ff"/>
      <stop offset="1" stop-color="#5b8cff"/>
    </linearGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="130%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#1f3f8f" flood-opacity="0.12"/>
    </filter>
  </defs>

  <rect width="720" height="340" rx="18" fill="url(#bg)"/>

  <!-- 左侧：目录树 -->
  <g filter="url(#shadow)">
    <rect x="28" y="26" width="156" height="288" rx="12" fill="#ffffff"/>
  </g>
  <circle cx="48" cy="50" r="6" fill="#3370ff"/>
  <rect x="60" y="45" width="56" height="9" rx="4.5" fill="#1f2329"/>
  <text x="164" y="54" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="10" fill="#8f959e" text-anchor="end">分组</text>
  <rect x="42" y="72" width="128" height="28" rx="8" fill="#eaf1ff"/>
  <rect x="52" y="81" width="10" height="10" rx="2.5" fill="#3370ff"/>
  <rect x="68" y="83" width="48" height="6" rx="3" fill="#3370ff"/>
  <rect x="58" y="112" width="10" height="8" rx="2" fill="#f2b53d"/>
  <path d="M58 114c0-1.1.9-2 2-2h3l2 2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2z" fill="#f5c04a"/>
  <rect x="76" y="113" width="52" height="6" rx="3" fill="#646a73"/>
  <rect x="76" y="128" width="66" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="76" y="146" width="46" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="58" y="166" width="16" height="6" rx="2" fill="#8fb0ff"/>
  <rect x="80" y="166" width="44" height="6" rx="3" fill="#646a73"/>
  <rect x="58" y="184" width="16" height="6" rx="2" fill="#c9cdd4"/>
  <rect x="80" y="184" width="58" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="58" y="202" width="16" height="6" rx="2" fill="#c9cdd4"/>
  <rect x="80" y="202" width="38" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="42" y="236" width="128" height="1" fill="#eef0f3"/>
  <circle cx="52" cy="262" r="6" fill="none" stroke="#8f959e" stroke-width="1.6"/>
  <rect x="66" y="258" width="40" height="7" rx="3.5" fill="#8f959e"/>
  <rect x="42" y="286" width="128" height="16" rx="8" fill="#f3f5f8"/>
  <rect x="50" y="291" width="60" height="6" rx="3" fill="#c9cdd4"/>

  <!-- 中间：编辑区 -->
  <g filter="url(#shadow)">
    <rect x="200" y="26" width="352" height="288" rx="12" fill="#ffffff"/>
  </g>
  <rect x="224" y="44" width="120" height="10" rx="5" fill="#1f2329"/>
  <rect x="474" y="44" width="54" height="12" rx="6" fill="#eaf1ff"/>
  <rect x="484" y="48" width="34" height="4" rx="2" fill="#3370ff"/>
  <rect x="224" y="74" width="304" height="1" fill="#eef0f3"/>

  <rect x="224" y="94" width="170" height="16" rx="6" fill="#1f2329"/>
  <rect x="224" y="122" width="292" height="7" rx="3.5" fill="#c9cdd4"/>
  <rect x="224" y="137" width="268" height="7" rx="3.5" fill="#c9cdd4"/>
  <rect x="224" y="152" width="196" height="7" rx="3.5" fill="#dde1e6"/>
  <rect x="224" y="168" width="40" height="7" rx="3.5" fill="#3370ff"/>
  <rect x="268" y="168" width="76" height="7" rx="3.5" fill="#dde1e6"/>

  <rect x="224" y="190" width="4" height="30" rx="2" fill="#3370ff"/>
  <rect x="238" y="192" width="262" height="7" rx="3.5" fill="#8f959e"/>
  <rect x="238" y="207" width="210" height="7" rx="3.5" fill="#b6bbc3"/>

  <rect x="224" y="232" width="304" height="62" rx="9" fill="#1e2433"/>
  <circle cx="240" cy="247" r="3" fill="#ff6b6b"/>
  <circle cx="252" cy="247" r="3" fill="#f7c948"/>
  <circle cx="264" cy="247" r="3" fill="#4cd07d"/>
  <rect x="284" y="244" width="42" height="6" rx="3" fill="#45506b"/>
  <rect x="240" y="262" width="26" height="6" rx="3" fill="#c792ea"/>
  <rect x="272" y="262" width="62" height="6" rx="3" fill="#82aaff"/>
  <rect x="340" y="262" width="38" height="6" rx="3" fill="#c3e88d"/>
  <rect x="240" y="276" width="88" height="6" rx="3" fill="#c792ea"/>
  <rect x="334" y="276" width="110" height="6" rx="3" fill="#f78c6c"/>

  <!-- 右侧：大纲 -->
  <g filter="url(#shadow)">
    <rect x="572" y="26" width="120" height="288" rx="12" fill="#ffffff"/>
  </g>
  <text x="590" y="54" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="11" font-weight="600" fill="#646a73">大纲</text>
  <rect x="590" y="74" width="78" height="7" rx="3.5" fill="#1f2329"/>
  <rect x="590" y="94" width="56" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="598" y="110" width="62" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="598" y="126" width="48" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="590" y="146" width="66" height="7" rx="3.5" fill="#1f2329"/>
  <rect x="598" y="166" width="54" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="590" y="186" width="58" height="7" rx="3.5" fill="#1f2329"/>
  <rect x="598" y="206" width="64" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="590" y="226" width="46" height="7" rx="3.5" fill="#1f2329"/>
  <rect x="598" y="246" width="58" height="6" rx="3" fill="#c9cdd4"/>
  <rect x="590" y="272" width="84" height="22" rx="11" fill="#eaf1ff"/>
  <rect x="602" y="280" width="60" height="6" rx="3" fill="#3370ff"/>

  <!-- 装饰标签 -->
  <rect x="200" y="308" width="128" height="22" rx="11" fill="url(#accent)"/>
  <text x="264" y="323" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="11" fill="#ffffff" text-anchor="middle">本地优先 · 离线可用</text>
  <rect x="338" y="308" width="104" height="22" rx="11" fill="#ffffff"/>
  <text x="390" y="323" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="11" fill="#646a73" text-anchor="middle">Markdown 存储</text>
  <text x="590" y="323" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="10" fill="#8f959e">编辑 · 组织 · 导出</text>
</svg>
`;

module.exports = { WELCOME_DOC, WELCOME_SVG };
