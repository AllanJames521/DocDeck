'use strict';

/**
 * 冒烟测试执行器（主进程侧）
 * 仅在 DOCDECK_SMOKE=1 时由 src/main/main.js 在页面 did-finish-load 后调用。
 * 通过 webContents.executeJavaScript 驱动真实界面流程：
 *   引导页 → 选择存储目录 → 打开欢迎文档 → 新建分组/文档 → 编辑与保存 → 草稿 →
 *   各类型块（标题/代码/任务/表格/引用/分割线/图片/大图预览）→ 导出 MD/HTML/PDF →
 *   搜索 → 移动 → 重命名 → 主题 → 设置 → 删除（永久）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = function runSmoke({ app, getWindow }) {
  const logFile = process.env.DOCDECK_SMOKE_LOG || '';
  const lines = [];
  const log = (msg) => {
    const line = `[smoke] ${msg}`;
    lines.push(line);
    console.log(line);
    if (logFile) {
      try {
        fs.appendFileSync(logFile, `${line}\n`);
      } catch (e) { /* ignore */ }
    }
  };

  let finished = false;
  const finish = (code, summary) => {
    if (finished) return;
    finished = true;
    log(summary);
    setTimeout(() => app.exit(code), 120);
  };

  const hardTimer = setTimeout(() => {
    log('测试执行超时（150 秒），强制结束');
    finish(1, 'SMOKE FAILED (timeout)');
  }, 150000);

  const run = async () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('主窗口不存在');
    const wc = win.webContents;
    const consoleErrors = [];

    wc.on('console-message', (...args) => {
      let level = null;
      let message = '';
      for (const a of args) {
        if (a && typeof a === 'object' && 'message' in a && 'level' in a) {
          level = a.level;
          message = a.message;
          break;
        }
      }
      if (level == null) {
        level = args[1];
        message = String(args[2] == null ? '' : args[2]);
      }
      const isErr = level === 3 || level === 'error';
      if (isErr) consoleErrors.push(String(message));
      if (process.env.DOCDECK_SMOKE_VERBOSE === '1') log(`console(${level}): ${message}`);
    });
    wc.on('render-process-gone', (_e, details) => {
      log(`渲染进程异常退出：${JSON.stringify(details)}`);
      finish(1, 'SMOKE FAILED (renderer gone)');
    });

    const js = (code) => wc.executeJavaScript(`(async () => { ${code} })()`, true);
    const fire = (code) => wc.executeJavaScript(`(() => { ${code} })()`, true);

    const waitUntil = async (fn, timeout, label) => {
      const t0 = Date.now();
      let lastErr = null;
      while (Date.now() - t0 < timeout) {
        try {
          const v = await fn();
          if (v) return v;
        } catch (e) {
          lastErr = e;
        }
        await sleep(80);
      }
      throw new Error(`等待超时：${label}${lastErr ? `（${lastErr.message}）` : ''}`);
    };
    const waitFor = (expr, timeout, label) =>
      waitUntil(() => wc.executeJavaScript(`Boolean(${expr})`, true), timeout || 8000, label || expr);
    const assert = (cond, msg) => {
      if (!cond) throw new Error(`断言失败：${msg}`);
    };

    // 可选：设置 DOCDECK_SMOKE_SHOT_DIR 时在各阶段截图，便于人工核对界面
    const shotsDir = process.env.DOCDECK_SMOKE_SHOT_DIR || '';
    const shot = async (name) => {
      if (!shotsDir) return;
      try {
        fs.mkdirSync(shotsDir, { recursive: true });
        await sleep(260);
        const img = await wc.capturePage();
        const file = path.join(shotsDir, `${name}.png`);
        fs.writeFileSync(file, img.toPNG());
        log(`截图：${file}`);
      } catch (e) {
        log(`截图失败（${name}）：${e.message}`);
      }
    };

    // 临时工作区与导出目录
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'docdeck-smoke-'));
    const wsRoot = path.join(base, 'workspace');
    const outRoot = path.join(base, 'exports');
    fs.mkdirSync(wsRoot, { recursive: true });
    fs.mkdirSync(outRoot, { recursive: true });
    log(`临时目录：${base}`);

    /* ---------- 1. 启动与首次引导页 ---------- */
    await waitFor('window.__docdeckReady === true || !!window.__docdeckBootError', 30000, '渲染进程就绪');
    const bootErr = await js('return window.__docdeckBootError || "";');
    assert(!bootErr, `渲染进程启动报错：${bootErr}`);
    await waitFor(
      "document.querySelector('#overlay-view').hidden === false && !!document.querySelector('#onboard-choose')",
      6000,
      '首次引导页'
    );
    await shot('01-onboarding-light');
    await js("await window.__docdeckTest.updateConfig({ theme: 'dark' }); return true;");
    await shot('01-onboarding-dark');
    await js("await window.__docdeckTest.updateConfig({ theme: 'light' }); return true;");
    log('PASS 首次启动显示引导页（未选择存储目录）');

    // 测试辅助：按标题定位当前打开的模态框（关闭动画期间旧弹窗仍会短暂留在 DOM 中）
    await js(`
      window.__smokeModal = (title) => {
        const list = Array.from(document.querySelectorAll('.modal'));
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const t = list[i].querySelector('.modal-title');
          if (t && t.textContent === title) return list[i];
        }
        return null;
      };
      return true;
    `);

    /* ---------- 2. 选择存储目录 ---------- */
    const opened = await js(`return await window.__docdeckTest.openWorkspaceAt(${JSON.stringify(wsRoot)});`);
    assert(opened === true, 'openWorkspaceAt 应返回 true');
    assert(fs.existsSync(path.join(wsRoot, 'assets')), '应创建 assets 目录');
    assert(fs.existsSync(path.join(wsRoot, '欢迎使用文档舱.md')), '空工作区应生成欢迎文档');
    const cfgRoot = await js('return (window.__docdeckTest.state.config.workspaceRoot) || "";');
    assert(
      path.resolve(String(cfgRoot)).toLowerCase() === path.resolve(wsRoot).toLowerCase(),
      `工作区根目录应持久化到配置，实际：${cfgRoot}`
    );
    await waitFor("!!document.querySelector('#empty-new-doc')", 6000, '工作区就绪空状态');
    await waitFor(
      "!!document.querySelector('#tree-root .tree-row[data-rel=\"欢迎使用文档舱.md\"]')",
      6000,
      '目录树显示欢迎文档'
    );
    await waitFor(
      "!!document.querySelector('#ws-card') && document.querySelector('#ws-card .ws-path').title.indexOf('docdeck-smoke') >= 0",
      3000,
      '侧栏工作区卡片显示路径'
    );
    log('PASS 选择存储目录：初始化 assets、生成欢迎文档、路径展示与配置持久化');

    /* ---------- 3. 打开欢迎文档 ---------- */
    await fire("document.querySelector('#tree-root .tree-row[data-rel=\"欢迎使用文档舱.md\"]').click();");
    await waitFor(
      "document.querySelector('#main-doc').hidden === false && document.querySelector('#doc-title').textContent.indexOf('欢迎使用文档舱') === 0",
      8000,
      '打开欢迎文档'
    );
    await waitFor("document.querySelectorAll('#editor-mount .blk').length >= 5", 5000, '欢迎文档块渲染');
    await waitFor("document.querySelectorAll('#outline .outline-item').length >= 2", 5000, '大纲生成');
    await waitFor(
      '(() => { const img = document.querySelector(".blk-image img"); return !!(img && img.complete && img.naturalWidth > 0); })()',
      6000,
      '欢迎文档图片经自定义协议加载'
    );
    await waitFor("document.querySelector('#status-count').textContent.indexOf('字数') >= 0", 4000, '字数统计');
    const layout = await js(`
      const sb = document.querySelector('#sidebar').getBoundingClientRect();
      const em = document.querySelector('#editor-mount');
      const er = em.getBoundingClientRect();
      return { sbw: Math.round(sb.width), sbh: Math.round(sb.height), emw: Math.round(er.width), fs: getComputedStyle(em).fontSize, title: document.title };
    `);
    assert(layout.sbw >= 230 && layout.sbh > 300, `侧栏布局异常：${JSON.stringify(layout)}`);
    assert(layout.emw >= 420, `编辑区宽度异常：${JSON.stringify(layout)}`);
    assert(layout.fs === '16px', `编辑器默认字号应为 16px，实际 ${layout.fs}`);
    await shot('03-welcome-light');
    log(`PASS 打开欢迎文档：块渲染、图片加载、大纲、字数统计、布局（侧栏 ${layout.sbw}px / 编辑区 ${layout.emw}px）`);

    /* ---------- 4. 关闭自动保存 → 新建分组 → 分组内新建文档 ---------- */
    await js("await window.__docdeckTest.updateConfig({ autoSave: false }); return true;");

    await fire("document.querySelector('#btn-new-group').click();");
    await waitFor("!!window.__smokeModal('新建分组')", 4000, '新建分组对话框');
    await js(`
      const m = window.__smokeModal('新建分组');
      const input = m.querySelector('.text-input');
      input.value = '测试分组';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      m.querySelector('.js-prompt-submit').click();
      return true;
    `);
    await waitFor("!!document.querySelector('#tree-root .tree-row[data-rel=\"测试分组\"]')", 6000, '目录树出现新分组');
    assert(fs.existsSync(path.join(wsRoot, '测试分组')), '磁盘应创建分组文件夹');
    await shot('02-empty-light');
    log('PASS 新建分组（界面与磁盘一致）');

    await fire("document.querySelector('#tree-root .tree-row[data-rel=\"测试分组\"] [data-act=\"new-doc\"]').click();");
    await waitFor("!!window.__smokeModal('新建文档')", 4000, '新建文档对话框');
    const preset = await js("return window.__smokeModal('新建文档').querySelector('.text-input').value;");
    assert(preset === '未命名文档', `新建文档默认名应为“未命名文档”，实际：${preset}`);
    await js(`
      const m = window.__smokeModal('新建文档');
      const input = m.querySelector('.text-input');
      input.value = '冒烟测试';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      m.querySelector('.js-prompt-submit').click();
      return true;
    `);
    await waitFor("document.querySelector('#doc-title').textContent.indexOf('冒烟测试') === 0", 8000, '创建并打开新文档');
    const rel1 = await js('return (window.__docdeckTest.state.doc && window.__docdeckTest.state.doc.rel) || "";');
    assert(rel1 === '测试分组/冒烟测试.md', `新文档应创建在分组内，实际：${rel1}`);
    assert(fs.existsSync(path.join(wsRoot, '测试分组', '冒烟测试.md')), '磁盘应创建 冒烟测试.md');
    await waitFor(
      "!!document.querySelector('#tree-root .tree-row[data-rel=\"测试分组/冒烟测试.md\"]')",
      4000,
      '目录树显示新文档'
    );
    await waitFor("document.querySelector('#doc-path').textContent.indexOf('测试分组') >= 0", 3000, '标题栏显示所在分组');
    log('PASS 在分组内新建文档并自动打开（路径与位置提示正确）');

    /* ---------- 5. 输入、未保存提示、草稿、保存 ---------- */
    await js(`
      const el = document.querySelector('#editor-mount .blk-editable');
      el.focus();
      el.innerHTML = '这是冒烟测试的第一段。<strong>加粗</strong>与<code>行内代码</code>。';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await waitFor('window.__docdeckTest.state.doc && window.__docdeckTest.state.doc.dirty === true', 3000, '编辑后进入未保存状态');
    await waitFor("document.querySelector('#status-save').textContent.indexOf('未保存') >= 0", 3000, '状态栏提示未保存');
    await waitFor("document.querySelector('#btn-save').classList.contains('is-dirty')", 2000, '保存按钮高亮');
    await waitUntil(
      async () => {
        const n = await js('return (await window.docdeck.drafts.list()).length;');
        return n > 0 ? n : 0;
      },
      6000,
      '草稿写入'
    );
    log('PASS 输入内容：未保存状态提示、保存按钮高亮与草稿暂存');

    await fire("document.querySelector('#btn-save').click();");
    await waitFor(
      "window.__docdeckTest.state.doc && window.__docdeckTest.state.doc.dirty === false && window.__docdeckTest.state.doc.status === 'saved'",
      5000,
      '手动保存完成'
    );
    let disk = fs.readFileSync(path.join(wsRoot, '测试分组', '冒烟测试.md'), 'utf8');
    assert(disk.indexOf('这是冒烟测试的第一段。') >= 0, `磁盘文件应包含段落：${disk}`);
    assert(disk.indexOf('**加粗**') >= 0, `加粗应序列化为 Markdown：${disk}`);
    assert(disk.indexOf('`行内代码`') >= 0, `行内代码应序列化为 Markdown：${disk}`);
    const draftsAfterSave = await js('return (await window.docdeck.drafts.list()).length;');
    assert(draftsAfterSave === 0, '保存成功后应清理草稿');
    await waitFor("document.querySelector('#status-save').textContent === '已保存'", 3000, '状态栏显示已保存');
    log('PASS 手动保存：Markdown 序列化正确、草稿清理、状态更新');

    /* ---------- 6. 标题块与大纲 ---------- */
    await js(`
      const ed = window.__docdeckTest.editor;
      ed.beginStructure();
      ed.blocks.push(ed.makeParagraph(''));
      ed.endStructure({ notify: true });
      const id = ed.blocks[ed.blocks.length - 1].id;
      ed.runCommand('h2', id);
      return id;
    `);
    await waitFor("document.querySelectorAll('.blk-heading[data-level=\"2\"]').length === 1", 3000, 'H2 标题块');
    await js(`
      const el = document.querySelector('.blk-heading[data-level="2"] .blk-editable');
      el.innerHTML = '二级标题';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await waitFor(
      "document.querySelectorAll('#outline .outline-item').length === 1 && document.querySelector('#outline .outline-item').textContent.indexOf('二级标题') >= 0",
      4000,
      '大纲更新'
    );
    await fire("document.querySelector('#outline .outline-item').click();");
    await waitFor("document.querySelector('#outline .outline-item').classList.contains('is-active')", 2000, '大纲点击高亮');
    log('PASS 标题块 H2 与大纲联动');

    // 块菜单（斜杠菜单）视觉与结构检查
    await js(`
      const ed = window.__docdeckTest.editor;
      const first = ed.blocks[0];
      ed.openBlockPanel({ x: 420, y: 210, targetId: first.id, withSearch: true, restoreFocusTo: first.id });
      return true;
    `);
    await waitFor("document.querySelectorAll('.slash-menu .slash-item').length >= 10", 3000, '块菜单打开');
    await shot('03b-block-panel');
    const panelInfo = await js(`
      const menu = document.querySelector('.slash-menu');
      const input = menu.querySelector('.slash-input');
      input.value = '代码';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { count: menu.querySelectorAll('.slash-item').length, first: menu.querySelector('.slash-item .slash-label').textContent };
    `);
    assert(panelInfo.count >= 1 && panelInfo.first.indexOf('代码') >= 0, `块菜单筛选应命中代码块：${JSON.stringify(panelInfo)}`);
    await js("window.__docdeckTest.editor.closeBlockPanel(true); return true;");
    await waitFor("!document.querySelector('.slash-menu')", 3000, '块菜单关闭');
    log('PASS 块菜单（斜杠菜单）：打开、搜索筛选、关闭');

    /* ---------- 7. 代码块：输入、语言、高亮、行号开关 ---------- */
    const codeId = await js(`
      const ed = window.__docdeckTest.editor;
      ed.beginStructure();
      ed.blocks.push(ed.makeParagraph(''));
      ed.endStructure({ notify: true });
      const id = ed.blocks[ed.blocks.length - 1].id;
      ed.runCommand('code', id);
      return id;
    `);
    await waitFor(`!!document.querySelector('.blk-code[data-id="${codeId}"] .code-input')`, 3000, '代码块渲染');
    await js(`
      const wrap = document.querySelector('.blk-code[data-id="${codeId}"]');
      const ta = wrap.querySelector('.code-input');
      ta.value = 'function hello(name) {\\n  const msg = "hi " + name;\\n  return msg;\\n}';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      const sel = wrap.querySelector('select[data-lang-select]');
      sel.value = 'javascript';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    `);
    await waitFor(
      `(() => { const w = document.querySelector('.blk-code[data-id="${codeId}"]'); return !!(w && w.querySelector('.hljs-keyword') && w.querySelector('.hljs-string')); })()`,
      5000,
      '代码实时语法高亮'
    );
    const codeBtns = await js(`
      const w = document.querySelector('.blk-code[data-id="${codeId}"]');
      return {
        copy: !!w.querySelector('[data-code-action="copy"]'),
        wrap: !!w.querySelector('[data-code-action="wrap"]'),
        lines: !!w.querySelector('[data-code-action="lines"]'),
        gutterVisible: !w.querySelector('.code-gutter').hidden,
        lang: w.querySelector('select[data-lang-select]').value
      };
    `);
    assert(codeBtns.copy && codeBtns.wrap && codeBtns.lines, `代码块应包含复制/行号/换行按钮：${JSON.stringify(codeBtns)}`);
    assert(codeBtns.gutterVisible, '默认应显示行号');
    assert(codeBtns.lang === 'javascript', '语言下拉应为 javascript');

    await fire(`document.querySelector('.blk-code[data-id="${codeId}"] [data-code-action="lines"]').click();`);
    await waitFor('window.__docdeckTest.state.config.codeLineNumbers === false', 3000, '行号开关设置持久化');
    await waitFor(`document.querySelector('.blk-code[data-id="${codeId}"] .code-gutter').hidden === true`, 3000, '隐藏行号');
    await fire(`document.querySelector('.blk-code[data-id="${codeId}"] [data-code-action="lines"]').click();`);
    await waitFor(`document.querySelector('.blk-code[data-id="${codeId}"] .code-gutter').hidden === false`, 3000, '恢复行号');
    await waitFor('window.__docdeckTest.state.config.codeLineNumbers === true', 3000, '行号设置恢复');
    log('PASS 代码块：文本输入、语言切换、实时高亮、复制/行号/换行按钮、行号开关');

    /* ---------- 8. 任务列表 ---------- */
    const taskId = await js(`
      const ed = window.__docdeckTest.editor;
      ed.beginStructure();
      ed.blocks.push(ed.makeParagraph(''));
      ed.endStructure({ notify: true });
      const id = ed.blocks[ed.blocks.length - 1].id;
      ed.runCommand('task', id);
      return id;
    `);
    await waitFor(`!!document.querySelector('.blk-list[data-id="${taskId}"] .list-text')`, 3000, '任务列表渲染');
    await js(`
      const el = document.querySelector('.blk-list[data-id="${taskId}"] .list-text');
      el.innerHTML = '待办事项一';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await fire(`document.querySelector('.blk-list[data-id="${taskId}"] .task-check').click();`);
    await waitFor("window.__docdeckTest.editor.getMarkdown().indexOf('- [x] 待办事项一') >= 0", 3000, '任务勾选');
    log('PASS 任务列表：输入与勾选状态');

    /* ---------- 9. 表格 ---------- */
    const tableId = await js(`
      const ed = window.__docdeckTest.editor;
      ed.beginStructure();
      ed.blocks.push(ed.makeParagraph(''));
      ed.endStructure({ notify: true });
      const before = new Set(ed.blocks.map((b) => b.id));
      ed.runCommand('table', ed.blocks[ed.blocks.length - 1].id);
      const tb = ed.blocks.find((b) => b.type === 'table' && !before.has(b.id));
      return tb ? tb.id : '';
    `);
    assert(tableId, '应插入表格块');
    await waitFor(`!!document.querySelector('.blk-table[data-id="${tableId}"] th[data-row="-1"][data-col="0"]')`, 3000, '表格渲染');
    await js(`
      const th = document.querySelector('.blk-table[data-id="${tableId}"] th[data-row="-1"][data-col="0"]');
      th.innerHTML = '列名A';
      th.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await waitFor("window.__docdeckTest.editor.getMarkdown().indexOf('| 列名A |') >= 0", 3000, '表格内容序列化');
    log('PASS 表格：插入、编辑表头、序列化');

    /* ---------- 10. 分割线与引用 ---------- */
    await js(`
      const ed = window.__docdeckTest.editor;
      ed.beginStructure();
      ed.blocks.push(ed.makeParagraph(''));
      ed.endStructure({ notify: true });
      const id = ed.blocks[ed.blocks.length - 1].id;
      ed.runCommand('hr', id);
      return true;
    `);
    await waitFor("!!document.querySelector('.blk-hr')", 3000, '分割线块');

    const quoteId = await js(`
      const ed = window.__docdeckTest.editor;
      ed.beginStructure();
      ed.blocks.push(ed.makeParagraph(''));
      ed.endStructure({ notify: true });
      const id = ed.blocks[ed.blocks.length - 1].id;
      ed.runCommand('quote', id);
      return id;
    `);
    await waitFor(`!!document.querySelector('.blk-quote[data-id="${quoteId}"] .blk-editable')`, 3000, '引用块渲染');
    await js(`
      const el = document.querySelector('.blk-quote[data-id="${quoteId}"] .blk-editable');
      el.innerHTML = '引用内容';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    log('PASS 分割线与引用块');

    /* ---------- 11. 图片：导入 assets、插入、宽度/对齐、大图预览 ---------- */
    const imported = await js(`
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return await window.docdeck.assets.importBytes('smoke.png', bytes, 'image/png');
    `);
    assert(imported && imported.rel && imported.rel.indexOf('assets/') === 0, '图片应导入 assets 目录');
    assert(fs.existsSync(path.join(wsRoot, imported.rel)), '导入的图片文件应存在于 assets 目录');
    const imageId = await js(`
      const ed = window.__docdeckTest.editor;
      const last = ed.blocks[ed.blocks.length - 1];
      ed.insertImages([{ src: ${JSON.stringify(imported.rel)}, alt: '冒烟图片' }], { anchorId: last.id });
      const img = ed.blocks.find((b) => b.type === 'image');
      return img ? img.id : '';
    `);
    assert(imageId, '应插入图片块');
    await waitFor(
      `(() => { const img = document.querySelector('.blk-image[data-id="${imageId}"] img'); return !!(img && img.complete && img.naturalWidth > 0); })()`,
      6000,
      '插入的图片渲染'
    );
    await fire(`document.querySelector('.blk-image[data-id="${imageId}"] [data-img-width="60"]').click();`);
    await waitFor("window.__docdeckTest.editor.getMarkdown().indexOf('docdeck:w=60') >= 0", 3000, '设置图片宽度');
    await fire(`document.querySelector('.blk-image[data-id="${imageId}"] [data-img-align="left"]').click();`);
    await waitFor("window.__docdeckTest.editor.getMarkdown().indexOf('docdeck:w=60;align=left') >= 0", 3000, '设置图片对齐');

    await fire(`document.querySelector('.blk-image[data-id="${imageId}"] img').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));`);
    await waitFor("!!document.querySelector('#lightbox-root .lightbox')", 3000, '图片大图预览');
    await fire("document.querySelector('.lightbox-close').click();");
    await waitFor("!document.querySelector('#lightbox-root .lightbox')", 3000, '关闭大图预览');
    log('PASS 图片：导入到 assets、插入、宽度/对齐调整、大图预览');

    /* ---------- 12. 保存并校验 Markdown ---------- */
    await fire("document.querySelector('#btn-save').click();");
    await waitFor("window.__docdeckTest.state.doc && window.__docdeckTest.state.doc.dirty === false", 6000, '保存全部块');
    disk = fs.readFileSync(path.join(wsRoot, '测试分组', '冒烟测试.md'), 'utf8');
    const expects = [
      ['标题', '## 二级标题'],
      ['代码块', '```javascript'],
      ['代码内容', 'function hello(name) {'],
      ['任务列表', '- [x] 待办事项一'],
      ['表格', '| 列名A |'],
      ['引用', '> 引用内容'],
      ['分割线', '\n---\n'],
      ['图片元数据', `![冒烟图片](${imported.rel} "docdeck:w=60;align=left")`]
    ];
    for (const [label, frag] of expects) {
      assert(disk.indexOf(frag) >= 0, `${label} 应正确序列化（期望包含 ${JSON.stringify(frag)}）\n实际内容：\n${disk}`);
    }
    await shot('04-blocks-light');
    await js("await window.__docdeckTest.updateConfig({ theme: 'dark' }); return true;");
    await waitFor("document.documentElement.dataset.theme === 'dark'", 2500, '深色主题截图');
    await shot('05-blocks-dark');
    await js("await window.__docdeckTest.updateConfig({ theme: 'light' }); return true;");
    await waitFor("document.documentElement.dataset.theme === 'light'", 2500, '浅色主题截图');
    log('PASS 保存全部块类型：Markdown 序列化（标题/代码/任务/表格/引用/分割线/图片元数据）');

    /* ---------- 13. 导出 Markdown / HTML / PDF ---------- */
    const mdOut = path.join(outRoot, 'md', '冒烟测试.md');
    let res = await js(`return await window.__docdeckTest.exportDoc('md', null, { targetPath: ${JSON.stringify(mdOut)} });`);
    assert(res && res.canceled === false && fs.existsSync(mdOut), 'Markdown 导出文件应存在');
    const mdContent = fs.readFileSync(mdOut, 'utf8');
    assert(mdContent.indexOf('待办事项一') >= 0, '导出的 Markdown 应包含正文');
    assert(fs.existsSync(path.join(outRoot, 'md', imported.rel)), '导出 Markdown 应把引用的图片复制到 assets 相对目录');
    log('PASS 导出 Markdown：文件与引用的图片资源均已写入');

    const htmlOut = path.join(outRoot, 'html', '冒烟测试.html');
    res = await js(`return await window.__docdeckTest.exportDoc('html', null, { targetPath: ${JSON.stringify(htmlOut)} });`);
    assert(res && fs.existsSync(htmlOut), 'HTML 导出文件应存在');
    const htmlContent = fs.readFileSync(htmlOut, 'utf8');
    assert(/<html[\s>]/i.test(htmlContent), '导出的 HTML 应为完整文档');
    assert(htmlContent.indexOf('待办事项一') >= 0, 'HTML 应包含正文内容');
    assert(htmlContent.indexOf('data:image/png;base64,') >= 0, 'HTML 导出应将图片内嵌为 data URI');
    assert(htmlContent.indexOf('hljs-keyword') >= 0, 'HTML 导出应包含代码高亮');
    log('PASS 导出 HTML：自包含样式、代码高亮与内嵌图片');

    const pdfOut = path.join(outRoot, 'pdf', '冒烟测试.pdf');
    res = await js(`return await window.__docdeckTest.exportDoc('pdf', null, { targetPath: ${JSON.stringify(pdfOut)} });`);
    assert(res && fs.existsSync(pdfOut), 'PDF 导出文件应存在');
    const pdfBuf = fs.readFileSync(pdfOut);
    assert(pdfBuf.length > 800 && pdfBuf.slice(0, 5).toString('latin1') === '%PDF-', 'PDF 文件头应正确');
    log(`PASS 导出 PDF：${pdfBuf.length} 字节`);

    /* ---------- 14. 搜索 ---------- */
    await js(`
      const el = document.querySelector('#search-input');
      el.value = '冒烟';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    `);
    await waitFor("document.querySelectorAll('#search-results .search-item').length >= 1", 6000, '搜索结果出现');
    const firstResultRel = await js("return document.querySelector('#search-results .search-item').dataset.rel;");
    assert(firstResultRel === '测试分组/冒烟测试.md', `搜索结果应命中冒烟测试，实际：${firstResultRel}`);
    await fire("document.querySelector('#search-clear').click();");
    await waitFor(
      "document.querySelector('#search-results').hidden === true && document.querySelector('#tree-root').hidden === false",
      3000,
      '清除搜索恢复目录树'
    );
    log('PASS 搜索文档（文件名 / 正文）与清除搜索');

    /* ---------- 15. 移动文档到根目录 ---------- */
    await fire("window.__docdeckTest.moveNodeFlow({ type: 'doc', rel: '测试分组/冒烟测试.md', name: '冒烟测试' });");
    await waitFor("document.querySelectorAll('#move-list .move-item').length >= 2", 5000, '移动对话框分组列表');
    await fire("document.querySelector('#move-list .move-item[data-rel=\"\"]').click();");
    await shot('08-move-dialog');
    await waitFor(
      "document.querySelector('.js-move-ok') && document.querySelector('.js-move-ok').disabled === false",
      2000,
      '移动按钮可用'
    );
    await fire("document.querySelector('.js-move-ok').click();");
    await waitFor(
      "window.__docdeckTest.state.doc && window.__docdeckTest.state.doc.rel === '冒烟测试.md'",
      5000,
      '移动后文档路径同步'
    );
    await waitUntil(
      async () => fs.existsSync(path.join(wsRoot, '冒烟测试.md')) && !fs.existsSync(path.join(wsRoot, '测试分组', '冒烟测试.md')),
      4000,
      '磁盘文件移动'
    );
    await waitFor("!!document.querySelector('#tree-root .tree-row[data-rel=\"冒烟测试.md\"]')", 4000, '目录树反映移动结果');
    log('PASS 移动文档（含当前打开文档路径同步）');

    /* ---------- 16. 重命名当前文档 ---------- */
    await fire("window.__docdeckTest.renameNode({ type: 'doc', rel: '冒烟测试.md', name: '冒烟测试' });");
    await waitFor("!!window.__smokeModal('重命名文档')", 4000, '重命名对话框');
    const renameVal = await js("return window.__smokeModal('重命名文档').querySelector('.text-input').value;");
    assert(renameVal === '冒烟测试', `重命名对话框应预填当前名称，实际：${renameVal}`);
    await js(`
      const m = window.__smokeModal('重命名文档');
      const input = m.querySelector('.text-input');
      input.value = '冒烟测试-改';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      m.querySelector('.js-prompt-submit').click();
      return true;
    `);
    await waitFor(
      "window.__docdeckTest.state.doc && window.__docdeckTest.state.doc.rel === '冒烟测试-改.md'",
      5000,
      '重命名后状态同步'
    );
    await waitFor("document.querySelector('#doc-title').textContent.indexOf('冒烟测试-改') === 0", 3000, '标题栏更新');
    assert(
      fs.existsSync(path.join(wsRoot, '冒烟测试-改.md')) && !fs.existsSync(path.join(wsRoot, '冒烟测试.md')),
      '重命名后磁盘文件应更新'
    );
    log('PASS 重命名当前文档（磁盘、状态、界面同步）');

    /* ---------- 17. 主题切换 ---------- */
    await js("await window.__docdeckTest.updateConfig({ theme: 'dark' }); return true;");
    await waitFor("document.documentElement.dataset.theme === 'dark'", 2500, '深色主题');
    await js("await window.__docdeckTest.updateConfig({ theme: 'light' }); return true;");
    await waitFor("document.documentElement.dataset.theme === 'light'", 2500, '浅色主题');
    log('PASS 主题切换（浅色 / 深色）');

    /* ---------- 18. 设置对话框 ---------- */
    await fire("document.querySelector('#btn-settings').click();");
    await waitFor("!!window.__smokeModal('设置') && !!window.__smokeModal('设置').querySelector('.settings')", 4000, '设置对话框');
    await waitFor(
      "(() => { const b = document.querySelector('#set-stats .settings-stat b'); return !!b && b.textContent !== '—' && b.textContent !== ''; })()",
      5000,
      '工作区统计加载'
    );
    await js(`
      const r = document.querySelector('#set-size');
      r.value = '18';
      r.dispatchEvent(new Event('input', { bubbles: true }));
      r.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    `);
    await waitFor(
      "getComputedStyle(document.documentElement).getPropertyValue('--editor-size').trim() === '18px'",
      2500,
      '字号实时生效'
    );
    await waitFor('window.__docdeckTest.state.config.editorFontSize === 18', 2500, '字号设置持久化');
    await js(`
      const r = document.querySelector('#set-size');
      r.value = '16';
      r.dispatchEvent(new Event('input', { bubbles: true }));
      r.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    `);
    await waitFor('window.__docdeckTest.state.config.editorFontSize === 16', 2500, '字号恢复');
    await shot('06-settings-light');
    await fire("document.querySelector('.js-settings-done').click();");
    await waitFor("!window.__smokeModal('设置')", 3000, '关闭设置对话框');
    log('PASS 设置对话框：打开、工作区统计、字号实时生效与持久化');

    /* ---------- 18b. 快捷键一览与关于对话框 ---------- */
    await fire("window.__docdeckTest.openShortcuts();");
    await waitFor("!!window.__smokeModal('快捷键一览')", 4000, '快捷键一览对话框');
    await shot('09-shortcuts');
    await fire("window.__smokeModal('快捷键一览').querySelector('.js-shortcuts-ok').click();");
    await waitFor("!window.__smokeModal('快捷键一览')", 3000, '关闭快捷键一览');
    await fire("window.__docdeckTest.openAbout();");
    await waitFor("!!window.__smokeModal('关于文档舱')", 4000, '关于对话框');
    await shot('10-about');
    await fire("window.__smokeModal('关于文档舱').querySelector('.js-about-ok').click();");
    await waitFor("!window.__smokeModal('关于文档舱')", 3000, '关闭关于对话框');
    log('PASS 快捷键一览与关于对话框');

    /* ---------- 19. 删除文档（永久删除，二次确认） ---------- */
    await js("await window.__docdeckTest.updateConfig({ deleteMode: 'permanent' }); return true;");
    await fire("window.__docdeckTest.deleteNode({ type: 'doc', rel: '冒烟测试-改.md', name: '冒烟测试-改' });");
    await waitFor("!!window.__smokeModal('删除文档')", 5000, '删除确认对话框');
    const details = await js("return (window.__smokeModal('删除文档').querySelector('.confirm-details') || {}).textContent || '';");
    assert(details.indexOf('永久删除') >= 0, `删除确认应说明永久删除风险：${details}`);
    await fire("window.__smokeModal('删除文档').querySelector('.js-confirm-ok').click();");
    await waitFor('window.__docdeckTest.state.doc === null', 5000, '删除后关闭编辑状态');
    await waitFor(
      "document.querySelector('#main-doc').hidden === true && !!document.querySelector('#overlay-view #empty-new-doc')",
      4000,
      '删除后回到空状态'
    );
    await waitUntil(async () => !fs.existsSync(path.join(wsRoot, '冒烟测试-改.md')), 4000, '磁盘文件删除');
    assert(fs.existsSync(path.join(wsRoot, '测试分组')), '删除文档不应影响所在分组');
    await shot('07-empty-after-delete');
    log('PASS 删除文档：二次确认、永久删除生效、编辑区回到空状态');

    /* ---------- 20. 删除分组 ---------- */
    await fire("window.__docdeckTest.deleteNode({ type: 'group', rel: '测试分组', name: '测试分组' });");
    await waitFor("!!window.__smokeModal('删除分组')", 5000, '删除分组确认对话框');
    await fire("window.__smokeModal('删除分组').querySelector('.js-confirm-ok').click();");
    await waitUntil(async () => !fs.existsSync(path.join(wsRoot, '测试分组')), 4000, '分组文件夹删除');
    await waitFor("!document.querySelector('#tree-root .tree-row[data-rel=\"测试分组\"]')", 4000, '目录树移除分组');
    log('PASS 删除分组：二次确认与磁盘移除');

    /* ---------- 21. 控制台错误检查 ---------- */
    await sleep(300);
    if (consoleErrors.length) {
      throw new Error(`渲染进程出现 ${consoleErrors.length} 条控制台错误：\n${consoleErrors.join('\n')}`);
    }
    log('PASS 渲染进程无控制台错误');
  };

  run()
    .then(() => {
      clearTimeout(hardTimer);
      finish(0, 'SMOKE PASSED');
    })
    .catch((err) => {
      clearTimeout(hardTimer);
      log(`错误：${(err && err.stack) || err}`);
      finish(1, 'SMOKE FAILED');
    });
};
