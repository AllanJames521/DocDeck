# 文档舱 DocDeck

本地优先的跨平台桌面文档管理与写作工具，基于 Electron 构建。所有文档都以纯 Markdown 文件的形式保存在你选择的本地文件夹（工作区）中，不依赖网络、不锁定数据格式；界面为块级编辑器，所见即所得地编辑标题、列表、任务、表格、代码块与图片。

- 运行环境：Electron 37（Chromium 内核），渲染层为原生 ES Module，无打包器、无前端框架
- 完全离线：不发起任何网络请求，CSP 禁止外部脚本与内联事件
- 简体中文界面

# 效果图
![项目效果图](效果图/截图1.png)
![项目效果图](效果图/截图2.png)
![项目效果图](效果图/截图3.png)


## 快速开始

```bash
cd docdeck
npm install
npm start
```

首次启动会看到引导页，选择一个空文件夹或已有文档的文件夹作为工作区即可开始。空工作区会自动生成一篇欢迎文档与示例图片 `assets/welcome-illustration.svg`。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm start` | 启动应用 |
| `npm run dev` | 以开发模式启动（附加 `--dev` 标志）；再加 `--devtools` 可打开独立开发者工具：`npm run dev -- --devtools` |
| `npm test` | 运行单元测试（Markdown 序列化 / 转义 / 元数据等） |
| `npm run smoke` | 端到端冒烟测试：以隔离的用户数据目录驱动真实界面走完主要流程 |
| `npm run smoke -- --shots` | 冒烟测试同时在 `shots/` 输出各阶段界面截图（窗口会显示） |
| `npm run test:all` | 依次执行单元测试与冒烟测试 |
| `npm run vendor` | 重新从 `node_modules` 复制前端第三方库到 `src/renderer/vendor` |
| `npm run icons` | 纯 Node 重新生成全部平台图标（`build/`） |
| `npm run pack` | 使用 electron-builder 生成未打包的目录版本（`dist/win-unpacked`） |
| `npm run dist` | 打包 Windows 安装包（NSIS） |
| `npm run dist:mac` / `npm run dist:linux` | 分别打包 macOS（dmg/zip）与 Linux（AppImage/deb） |

> Windows 上 `npm test` 使用 `node --test test/*.test.mjs`，避免旧版 Node 将目录当作模块解析。

## 功能概览

### 工作区

- 选择、校验、持久化与切换存储根目录；切换时原目录中的数据保持原样，不会被删除或改动
- 顶栏与侧边栏展示当前工作区路径，一键在系统文件管理器中打开
- 侧边栏可拖拽调宽，可折叠；折叠状态与宽度会记住
- 监听工作区外部变化（其他程序新增、修改、删除文件）并刷新目录树；当前打开的文档被外部修改或删除时会给出横幅提示，可选择重新加载或保留当前内容

### 分组与文档

- 分组支持多级嵌套：新建、重命名、删除（二次确认，连同其中文档一并处理）、拖拽移动（可拖到任意分组或根目录）
- 分组展开/折叠状态按工作区记忆
- 文档支持新建、重命名、打开、删除（二次确认，优先移入系统回收站，失败时可选择永久删除）、跨分组拖拽移动
- 侧边栏搜索：按文件名或正文内容搜索，结果高亮并可直接打开
- 未保存修改在关闭标签、切换文档、关闭窗口前都会提示；异常退出后下次启动可恢复未保存草稿
- 新建/重命名时校验非法字符、保留名与重名

### 块级编辑器

- 块类型：标题 H1–H6（可点击块手柄或 `Ctrl+Alt+数字` 切换）、段落、引用、无序/有序/任务列表、代码块、表格、分割线、图片
- 行内格式：**加粗**、*斜体*、<u>下划线</u>、~~删除线~~、`行内代码`、链接
- Markdown 快捷输入：行首输入 `#`、`>`、`-`、`1.`、`[]`、```` ``` ```` 后跟空格即可转换块类型
- 空行按 `/` 打开块面板，可搜索并插入任意块
- 代码块：语言选择、实时语法高亮（highlight.js）、复制代码、行号开关、自动换行开关、Tab / Shift+Tab 缩进与反缩进、`Ctrl+Enter` 退出代码块
- 图片：工具栏插入或从系统拖拽、剪贴板粘贴，自动复制到工作区 `assets/` 目录并以相对路径引用；支持宽度调整、左/中/右对齐、替换、删除与双击放大预览（灯箱）
- 表格：增删行列、表头编辑、单元格间 Tab 导航
- 撤销 / 重做、全选当前块、字数与字符统计
- 右侧大纲面板：实时列出标题，点击跳转，滚动时高亮当前章节
- 自动保存（可在设置中开关并调整间隔）与手动保存（`Ctrl+S`）；保存采用原子写入，避免写坏文件

### 导出

- 导出为 Markdown：复制文档及其引用的图片资源，保留目录结构
- 导出为 HTML：单文件，图片内嵌为 data URL，代码保留语法高亮样式
- 导出为 PDF：通过系统打印为 PDF，保留排版与图片
- 均使用系统保存对话框；同名文件会二次确认是否覆盖；失败时给出明确错误提示

### 设置

- 主题：浅色 / 深色 / 跟随系统
- 自动保存开关与间隔（秒）
- 编辑器字体、字号、行高、最大宽度
- 备份与恢复：将整个工作区打包备份，或从备份文件恢复到指定目录
- 快捷键一览与关于对话框

### 安全与可靠性

- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`
- 最小化 preload 暴露面，仅通过 `contextBridge` 暴露白名单 API
- 自定义 `app://` 协议加载页面与工作区图片，配合严格 CSP
- 所有 IPC 参数在主进程校验；文件读写前做路径穿越防护（只允许工作区内的合法路径）
- 导出 HTML 时对正文与语言名做 HTML 转义
- 原子写入（临时文件 + rename）、草稿持久化与恢复

## 快捷键

| 分类 | 快捷键 |
| --- | --- |
| 文件 | `Ctrl+N` 新建文档 · `Ctrl+Shift+N` 新建分组 · `Ctrl+S` 保存 · `Ctrl+Shift+E` 导出 Markdown · `Ctrl+F` 搜索 |
| 应用 | `Ctrl+,` 设置 · `Ctrl+/` 快捷键一览 · `Ctrl+\` 切换侧边栏 · `Ctrl+Shift+\` 切换大纲 |
| 块格式 | `Ctrl+Alt+0` 正文 · `Ctrl+Alt+1..6` 标题 1–6 · `Ctrl+Shift+Q` 引用 · `Ctrl+Alt+C` 代码块 · `Ctrl+Shift+8/7/9` 无序/有序/任务列表 · `Ctrl+Shift+I` 图片 · `Ctrl+Shift+T` 表格 |
| 行内格式 | `Ctrl+B` 加粗 · `Ctrl+I` 斜体 · `Ctrl+U` 下划线 · `Ctrl+Shift+X` 删除线 · `Ctrl+E` 行内代码 |
| 编辑 | `Ctrl+Z` 撤销 · `Ctrl+Y` 重做 · `Ctrl+A` 全选当前块 · `Enter` 退出代码块 |

macOS 上请用 `Cmd` 代替 `Ctrl`。

## 工作区数据格式

```
我的工作区/
├─ 分组名称/
│  ├─ 文档标题.md
│  └─ 子分组/
│     └─ 另一篇文档.md
└─ assets/                 # 文档引用的图片资源
   ├─ 图片-20260101-120000.png
   └─ 欢迎插图.svg
```

- 目录名即分组名，文件名（去掉 `.md`）即文档标题，直接使用资源管理器也能管理与迁移
- 文档为标准 Markdown（标题、列表、任务列表、表格、围栏代码块、引用、分割线、图片、链接）
- 图片使用相对路径引用：`![说明](assets/文件名.png)`
- 编辑器为图片附加的宽度与对齐信息以查询片段保存，例如 `![说明](assets/文件名.png "docdeck:w=60;align=left")`，不影响其他 Markdown 阅读器；宽度单位为百分比，对齐可取 `left` / `center` / `right`
- 应用配置（工作区路径、主题、自动保存、字体、窗口与侧边栏状态等）保存在系统用户数据目录，不写入工作区

## 目录结构

```
docdeck/
├─ build/                     # 图标资源（png / ico / icns / icons）
├─ scripts/
│  ├─ copy-vendor.js          # 复制 markdown-it 与 highlight.js 到渲染层 vendor
│  ├─ make-icons.js           # 纯 Node 绘制并输出各平台图标
│  ├─ run-smoke.js            # 冒烟测试启动器（隔离 userData、收集日志）
│  └─ smoke-runner.js         # 在主进程内驱动真实界面的冒烟流程
├─ src/
│  ├─ main/                   # 主进程
│  │  ├─ main.js              # 应用生命周期、窗口、app:// 协议、单实例
│  │  ├─ ipc.js               # IPC 路由与参数校验
│  │  ├─ config.js            # 配置读写
│  │  ├─ workspace.js         # 工作区校验、切换、树结构
│  │  ├─ fsutil.js            # 原子写入、路径安全、文件名校验
│  │  ├─ exporter.js          # Markdown / HTML / PDF 导出
│  │  ├─ watcher.js           # 工作区文件监听
│  │  ├─ welcome.js           # 欢迎文档与示例图
│  │  └─ menu.js              # 应用菜单与快捷键
│  ├─ preload/preload.js      # contextBridge 白名单 API
│  └─ renderer/               # 渲染层（原生 ES Module）
│     ├─ index.html
│     ├─ styles/              # base / layout / sidebar / editor / settings
│     ├─ vendor/              # markdown-it.mjs、highlight.min.js
│     └─ js/
│        ├─ app.js            # 应用状态与整体编排
│        ├─ sidebar.js        # 目录树、搜索、拖拽
│        ├─ dialogs.js        # 模态框、确认框、输入框
│        ├─ lightbox.js       # 图片大图预览
│        ├─ welcome.js        # 引导页
│        ├─ icons.js          # 内联 SVG 图标
│        ├─ lib/              # dom 工具、markdown 序列化与渲染
│        └─ editor/           # BlockEditor：块模型、光标、代码块
└─ test/markdown.test.mjs     # 单元测试
```

## 兼容模式说明

在无 GPU、远程桌面或受限沙盒环境中，Chromium 的 GPU/沙盒进程可能无法启动，导致窗口空白。遇到这种情况可手动启用兼容模式：

```bash
# 方式一：环境变量
set DOCDECK_COMPAT=1 && npm start        # Windows cmd
DOCDECK_COMPAT=1 npm start               # macOS / Linux / Git Bash

# 方式二：命令行参数
npm start -- --no-sandbox --disable-gpu
```

应用也内置了加载看门狗：如果页面在 6 秒内没有加载完成，会自动以 `--no-sandbox --disable-gpu` 重新启动一次（`DOCDECK_RELAUNCHED=1` 防止循环，`DOCDECK_NO_RELAUNCH=1` 可关闭该行为）。正常桌面环境无需任何设置。

## 测试说明

- `npm test`：对 Markdown 解析、序列化、HTML 转义、图片元数据、文件名安全等纯逻辑做单元测试
- `npm run smoke`：启动真实 Electron 窗口（使用临时用户数据目录，不影响本机配置），依次验证引导页、工作区打开与校验、欢迎文档渲染、新建分组/文档、输入与草稿、手动保存、块面板、代码高亮与行号、任务列表、表格、分割线、引用、图片导入/宽度/对齐/灯箱、导出三种格式、搜索、拖拽移动对话框、重命名、主题切换、设置、快捷键与关于对话框、删除文档与分组等约 24 个环节，全部通过后输出 `SMOKE PASSED` 并以退出码 0 结束；渲染进程出现任何控制台错误都会判定失败
- `npm run smoke -- --shots`：在 `shots/` 输出编号截图，便于人工核对界面

## 打包

打包前请确认已执行过 `npm run vendor` 且 `build/` 下存在图标（可随时用 `npm run icons` 重新生成）。

```bash
npm run pack        # 解包目录，便于本地验证
npm run dist        # Windows NSIS 安装包
npm run dist:mac    # macOS dmg + zip（需在 macOS 上执行）
npm run dist:linux  # Linux AppImage + deb（建议在 Linux 上执行）
```

打包产物输出到 `dist/`，安装包命名形如 `DocDeck-1.0.0-win-x64-setup.exe`。`package.json` 的 `build.files` 仅包含 `src/`、`package.json` 与运行所需的 `markdown-it`、`highlight.js` 等依赖。

> 网络受限或离线环境：electron-builder 默认需要联网下载 Electron 发行包与签名工具，若下载超时，可复用 `node_modules` 中已安装的 Electron 目录：
>
> ```bash
> npx electron-builder --dir -c.electronDist=node_modules/electron/dist
> ```
>
> 该方式已验证可成功产出 `dist/win-unpacked/DocDeck.exe`（未配置代码签名证书时会跳过签名）。

## 许可

MIT
