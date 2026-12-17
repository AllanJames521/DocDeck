'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const ILLEGAL_CHARS = /[\\/:*?"<>|\u0000-\u001f]/;
const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 统一相对路径分隔符为 '/' 并去除首尾斜杠 */
function normalizeRel(rel) {
  if (typeof rel !== 'string') return '';
  return rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * 将工作区相对路径解析为绝对路径，并确保结果位于 root 之内（防路径穿越）。
 * 传入 '' 时返回 root 本身。
 */
function resolveInside(root, rel) {
  const norm = normalizeRel(rel);
  const segs = norm.split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s === '.')) {
    throw new Error('非法路径');
  }
  const base = path.resolve(root);
  const full = path.resolve(base, ...segs);
  const back = path.relative(base, full);
  if (back !== '' && (back.startsWith('..') || path.isAbsolute(back))) {
    throw new Error('非法路径');
  }
  return full;
}

/**
 * 校验分组 / 文档名称（文件系统规则 + Windows 保留名）。
 * 返回 { ok, name } 或 { ok:false, error }
 */
function validateName(rawName, options = {}) {
  if (typeof rawName !== 'string') return { ok: false, error: '名称不能为空' };
  let name = rawName.trim();
  if (options.stripMdExt) {
    name = name.replace(/\.md$/i, '').trim();
  }
  if (!name) return { ok: false, error: '名称不能为空' };
  if (name === '.' || name === '..') return { ok: false, error: '名称不能为 . 或 ..' };
  if (name.startsWith('.')) return { ok: false, error: '名称不能以点号（.）开头' };
  if (ILLEGAL_CHARS.test(name)) {
    return { ok: false, error: '名称不能包含以下字符：\\ / : * ? " < > |' };
  }
  if (/[. ]$/.test(name)) return { ok: false, error: '名称不能以空格或点号结尾' };
  if (name.length > 100) return { ok: false, error: '名称不能超过 100 个字符' };
  if (RESERVED_WIN.test(name)) return { ok: false, error: '该名称为系统保留名称，请更换' };
  return { ok: true, name };
}

/** 大小写不敏感地检查目录下是否已存在同名条目（Windows / macOS 默认不区分大小写） */
async function existsIgnoreCase(dir, name) {
  let entries;
  try {
    entries = await fsp.readdir(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
  const lower = name.toLowerCase();
  return entries.some((n) => n.toLowerCase() === lower);
}

/** 生成不与现有条目冲突的路径：base.md → base (2).md → base (3).md */
async function uniquePath(dir, baseName, ext = '') {
  let candidate = baseName + ext;
  let i = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await existsIgnoreCase(dir, candidate)) {
    candidate = `${baseName} (${i})${ext}`;
    i += 1;
  }
  return path.join(dir, candidate);
}

/** 原子写入：先写同目录临时文件并落盘，再重命名替换目标文件 */
async function atomicWriteFile(file, data) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let fh = null;
  try {
    fh = await fsp.open(tmp, 'w');
    await fh.writeFile(data);
    await fh.close();
    fh = null;
    await fsp.rename(tmp, file);
  } catch (e) {
    if (fh) await fh.close().catch(() => {});
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function randomId(len = 6) {
  return crypto.randomBytes(len).toString('hex');
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

/** 递归复制目录（合并覆盖），返回复制统计 */
async function copyDirMerge(src, dest, options = {}) {
  const skipHidden = options.skipHidden !== false;
  let files = 0;
  let bytes = 0;
  async function walk(from, to) {
    await fsp.mkdir(to, { recursive: true });
    const entries = await fsp.readdir(from, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db') continue;
      if (skipHidden && ent.name.startsWith('.')) continue;
      const s = path.join(from, ent.name);
      const d = path.join(to, ent.name);
      if (ent.isDirectory()) {
        await walk(s, d);
      } else if (ent.isFile()) {
        await fsp.copyFile(s, d);
        files += 1;
        bytes += (await fsp.stat(s)).size;
        if (options.onProgress && files % 20 === 0) options.onProgress({ files, bytes });
      }
    }
  }
  if (options.isCancelled && options.isCancelled()) throw new Error('操作已取消');
  await walk(src, dest);
  return { files, bytes };
}

module.exports = {
  normalizeRel,
  toPosix,
  resolveInside,
  validateName,
  existsIgnoreCase,
  uniquePath,
  atomicWriteFile,
  sha256,
  randomId,
  formatBytes,
  copyDirMerge
};
