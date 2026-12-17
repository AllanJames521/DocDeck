// 将前端第三方库复制到 src/renderer/vendor，保证渲染层不依赖打包器即可运行
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendor = path.join(root, 'src', 'renderer', 'vendor');
fs.mkdirSync(vendor, { recursive: true });

const files = [
  ['node_modules/@highlightjs/cdn-assets/highlight.min.js', 'highlight.min.js'],
  // 使用浏览器 ESM 打包版本（自包含 mdurl / uc.micro 等依赖，渲染层无需打包器）
  ['node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs', 'markdown-it.mjs']
];

for (const [src, dest] of files) {
  fs.copyFileSync(path.join(root, src), path.join(vendor, dest));
  console.log('copied ->', dest);
}
