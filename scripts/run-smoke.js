'use strict';

/**
 * 冒烟测试启动脚本：以隔离的用户数据目录启动 Electron（DOCDECK_SMOKE=1），
 * 由 scripts/smoke-runner.js 在渲染进程中执行端到端界面流程，并汇总结果。
 *
 * 用法：npm run smoke
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');

let electronPath;
try {
  // eslint-disable-next-line global-require
  electronPath = require('electron');
} catch (e) {
  console.error('未找到 electron 依赖，请先在项目目录执行 npm install');
  process.exit(1);
}
if (typeof electronPath !== 'string') {
  console.error('无法定位 Electron 可执行文件');
  process.exit(1);
}

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'docdeck-smoke-run-'));
const userData = path.join(tmpBase, 'userData');
fs.mkdirSync(userData, { recursive: true });
const logFile = path.join(tmpBase, 'smoke.log');

const env = {
  ...process.env,
  DOCDECK_SMOKE: '1',
  DOCDECK_USER_DATA: userData,
  DOCDECK_SMOKE_LOG: logFile
};
delete env.ELECTRON_RUN_AS_NODE;
// 可选：PASS --shots 或设置 DOCDECK_SMOKE_SHOT_DIR 以输出各阶段界面截图（用于视觉检查）
if (process.env.DOCDECK_SMOKE_SHOT_DIR || process.argv.includes('--shots')) {
  env.DOCDECK_SMOKE_SHOT_DIR = process.env.DOCDECK_SMOKE_SHOT_DIR || path.join(root, 'shots');
  env.DOCDECK_SMOKE_SHOW = '1';
}

// 冒烟测试环境通常没有 GPU 且可能运行在受限会话中，使用软件渲染并关闭 Chromium 沙盒
const child = spawn(electronPath, ['.', '--no-sandbox', '--disable-gpu'], {
  cwd: root,
  env,
  stdio: 'ignore',
  windowsHide: false
});

let exited = false;
const timer = setTimeout(() => {
  if (exited) return;
  console.log('[run-smoke] 冒烟测试超过 170 秒仍未结束，正在强制终止…');
  try {
    child.kill();
  } catch (e) { /* ignore */ }
}, 170000);

function readLog() {
  try {
    return fs.readFileSync(logFile, 'utf8');
  } catch (e) {
    return '';
  }
}

child.on('error', (err) => {
  clearTimeout(timer);
  console.error('[run-smoke] 无法启动 Electron：', err.message);
  process.exit(1);
});

child.on('exit', (code) => {
  exited = true;
  clearTimeout(timer);
  const text = readLog();
  if (text.trim()) console.log(text.trim());
  const passed = code === 0 && /SMOKE PASSED/.test(text);
  console.log('');
  console.log(passed ? '[run-smoke] 冒烟测试通过 ✔' : `[run-smoke] 冒烟测试未通过（退出码 ${code}）`);
  if (!passed) {
    console.log(`[run-smoke] 用户数据目录：${userData}`);
    console.log(`[run-smoke] 日志文件：${logFile}`);
  } else {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch (e) { /* ignore */ }
  }
  process.exit(passed ? 0 : 1);
});
