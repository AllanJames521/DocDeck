'use strict';

const { Menu, shell, app } = require('electron');

const isMac = process.platform === 'darwin';

/**
 * 构建应用菜单。所有业务动作通过 send(actionId) 转发给渲染进程处理，
 * 撤销 / 重做 / 全选等也由渲染进程的编辑器统一接管，保证行为一致。
 */
function buildAppMenu({ getWindow, getTheme, isDev }) {
  const send = (id, payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('evt:menu-action', { id, ...(payload || {}) });
  };
  const item = (label, id, accelerator, extra = {}) => ({
    label,
    accelerator,
    click: () => send(id),
    ...extra
  });

  const theme = getTheme();
  const fmt = (label, id, accelerator) => item(label, id, accelerator);

  const template = [];
  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 DocDeck' },
        { type: 'separator' },
        item('设置…', 'settings', 'Cmd+,'),
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 DocDeck' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 DocDeck' }
      ]
    });
  }

  template.push({
    label: '文件',
    submenu: [
      item('新建文档', 'new-doc', 'CmdOrCtrl+N'),
      item('新建分组', 'new-group', 'CmdOrCtrl+Shift+N'),
      { type: 'separator' },
      item('保存', 'save', 'CmdOrCtrl+S'),
      { type: 'separator' },
      {
        label: '导出',
        submenu: [
          item('导出为 Markdown…', 'export-md', 'CmdOrCtrl+Shift+E'),
          item('导出为 HTML…', 'export-html'),
          item('导出为 PDF…', 'export-pdf')
        ]
      },
      { type: 'separator' },
      item('切换工作区…', 'switch-workspace'),
      item('备份工作区…', 'backup-workspace'),
      { type: 'separator' },
      item('设置…', 'settings', 'CmdOrCtrl+,'),
      { type: 'separator' },
      { role: 'quit', label: '退出', accelerator: isMac ? 'Cmd+Q' : 'Alt+F4' }
    ]
  });

  template.push({
    label: '编辑',
    submenu: [
      item('撤销', 'undo', 'CmdOrCtrl+Z'),
      item('重做', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'),
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      item('全选当前块', 'select-all', 'CmdOrCtrl+A'),
      item('复制整篇文档', 'copy-all', 'CmdOrCtrl+Shift+C'),
      { type: 'separator' },
      item('搜索文档…', 'search', 'CmdOrCtrl+F'),
      item('重命名当前文档…', 'rename-doc', 'F2')
    ]
  });

  template.push({
    label: '格式',
    submenu: [
      fmt('正文', 'fmt-paragraph', 'CmdOrCtrl+Alt+0'),
      { type: 'separator' },
      fmt('标题 1', 'fmt-h1', 'CmdOrCtrl+Alt+1'),
      fmt('标题 2', 'fmt-h2', 'CmdOrCtrl+Alt+2'),
      fmt('标题 3', 'fmt-h3', 'CmdOrCtrl+Alt+3'),
      fmt('标题 4', 'fmt-h4', 'CmdOrCtrl+Alt+4'),
      fmt('标题 5', 'fmt-h5', 'CmdOrCtrl+Alt+5'),
      fmt('标题 6', 'fmt-h6', 'CmdOrCtrl+Alt+6'),
      { type: 'separator' },
      fmt('加粗', 'fmt-bold', 'CmdOrCtrl+B'),
      fmt('斜体', 'fmt-italic', 'CmdOrCtrl+I'),
      fmt('下划线', 'fmt-underline', 'CmdOrCtrl+U'),
      fmt('删除线', 'fmt-strike', 'CmdOrCtrl+Shift+X'),
      fmt('行内代码', 'fmt-inline-code', 'CmdOrCtrl+E'),
      { type: 'separator' },
      fmt('引用', 'fmt-quote', 'CmdOrCtrl+Shift+Q'),
      fmt('代码块', 'fmt-codeblock', 'CmdOrCtrl+Alt+C'),
      fmt('无序列表', 'fmt-ul', 'CmdOrCtrl+Shift+8'),
      fmt('有序列表', 'fmt-ol', 'CmdOrCtrl+Shift+7'),
      fmt('任务列表', 'fmt-task', 'CmdOrCtrl+Shift+9'),
      fmt('分割线', 'fmt-hr'),
      fmt('图片…', 'fmt-image', 'CmdOrCtrl+Shift+I'),
      fmt('链接…', 'insert-link', 'CmdOrCtrl+K'),
      fmt('表格', 'fmt-table', 'CmdOrCtrl+Shift+T')
    ]
  });

  template.push({
    label: '视图',
    submenu: [
      item('切换侧边栏', 'toggle-sidebar', 'CmdOrCtrl+\\'),
      item('切换大纲', 'toggle-outline', 'CmdOrCtrl+Shift+\\'),
      { type: 'separator' },
      {
        label: '主题',
        submenu: [
          item('浅色', 'theme-light', null, { type: 'radio', checked: theme === 'light' }),
          item('深色', 'theme-dark', null, { type: 'radio', checked: theme === 'dark' }),
          item('跟随系统', 'theme-system', null, { type: 'radio', checked: theme === 'system' })
        ]
      },
      { type: 'separator' },
      { role: 'resetZoom', label: '实际大小' },
      { role: 'zoomIn', label: '放大' },
      { role: 'zoomOut', label: '缩小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '全屏' },
      ...(isDev ? [
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ] : [
        { type: 'separator' },
        item('开发者工具', 'toggle-devtools', 'CmdOrCtrl+Shift+Alt+I')
      ])
    ]
  });

  template.push({
    role: 'help',
    label: '帮助',
    submenu: [
      item('快捷键一览', 'shortcuts', 'CmdOrCtrl+/'),
      item('打开工作区文件夹', 'open-workspace-folder'),
      { type: 'separator' },
      item('关于文档舱', 'about')
    ]
  });

  return Menu.buildFromTemplate(template);
}

module.exports = { buildAppMenu };
