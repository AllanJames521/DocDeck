'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const {
  normalizeRel,
  resolveInside,
  validateName,
  existsIgnoreCase,
  uniquePath,
  atomicWriteFile,
  sha256,
  randomId,
  copyDirMerge
} = require('./fsutil');
const { WELCOME_DOC, WELCOME_SVG } = require('./welcome');

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.avif'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const HIDDEN_NAMES = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);

function appError(code, message) {
  const e = new Error(message);
  e.code = code;
  e.expose = true;
  return e;
}

function friendlyFsError(e, action = '操作') {
  const map = {
    EACCES: '没有访问权限',
    EPERM: '没有访问权限或文件被系统保护',
    ENOENT: '文件或文件夹不存在',
    EBUSY: '文件正被其他程序占用',
    ENOSPC: '磁盘空间不足',
    EROFS: '所在磁盘为只读',
    ENAMETOOLONG: '名称或路径过长',
    ENOTEMPTY: '文件夹不为空',
    EEXIST: '已存在同名项目'
  };
  const reason = map[e && e.code] || (e && e.message) || '未知错误';
  return appError((e && e.code) || 'FS_ERROR', `${action}失败：${reason}`);
}

function joinRel(parent, name) {
  const p = normalizeRel(parent);
  return p ? `${p}/${name}` : name;
}

function dirnameRel(rel) {
  const norm = normalizeRel(rel);
  const i = norm.lastIndexOf('/');
  return i >= 0 ? norm.slice(0, i) : '';
}

function basenameRel(rel) {
  const norm = normalizeRel(rel);
  const i = norm.lastIndexOf('/');
  return i >= 0 ? norm.slice(i + 1) : norm;
}

function isHiddenName(name) {
  return name.startsWith('.') || HIDDEN_NAMES.has(name.toLowerCase());
}

function displayDocName(fileName) {
  return fileName.replace(/\.md$/i, '');
}

/** 校验存储根目录是否可用（存在、为文件夹、可读可写） */
async function validateRootDir(dir) {
  if (!dir || typeof dir !== 'string') return { ok: false, error: '未选择文件夹' };
  const full = path.resolve(dir);
  let st;
  try {
    st = await fsp.stat(full);
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: false, error: '所选文件夹不存在，请重新选择' };
    return { ok: false, error: `无法访问所选文件夹：${friendlyFsError(e).message}` };
  }
  if (!st.isDirectory()) return { ok: false, error: '所选路径不是文件夹' };
  try {
    await fsp.access(full, fs.constants.R_OK | fs.constants.W_OK);
  } catch (e) {
    return { ok: false, error: '没有该文件夹的读写权限，请更换文件夹' };
  }
  const probe = path.join(full, `.docdeck-write-test-${process.pid}-${randomId(3)}`);
  try {
    await fsp.writeFile(probe, 'ok');
    await fsp.unlink(probe);
  } catch (e) {
    return { ok: false, error: `该文件夹不可写（${friendlyFsError(e).message}），请更换文件夹` };
  }
  return { ok: true, path: full };
}

/**
 * 扫描工作区目录树。返回 { tree, errors, truncated }
 * tree 节点：group { type:'group', name, rel, mtimeMs, children: [] } / doc { type:'doc', name, rel, nameFile, mtimeMs, size }
 */
async function scanTree(root, options = {}) {
  const maxNodes = options.maxNodes || 20000;
  const maxDepth = options.maxDepth || 24;
  const errors = [];
  let count = 0;
  let truncated = false;

  async function readDir(dirAbs, rel, depth) {
    const nodes = [];
    if (depth > maxDepth) return nodes;
    let entries;
    try {
      entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch (e) {
      errors.push({ rel, error: friendlyFsError(e, '读取文件夹').message });
      return nodes;
    }
    for (const ent of entries) {
      if (count >= maxNodes) {
        truncated = true;
        break;
      }
      const name = ent.name;
      if (isHiddenName(name)) continue;
      if (ent.isSymbolicLink()) continue;
      const childRel = joinRel(rel, name);
      if (ent.isDirectory()) {
        if (rel === '' && name.toLowerCase() === 'assets') continue; // 资源目录不显示在目录树中
        count += 1;
        let stat = null;
        try {
          stat = await fsp.stat(path.join(dirAbs, name));
        } catch (e) { /* ignore */ }
        // eslint-disable-next-line no-await-in-loop
        const children = await readDir(path.join(dirAbs, name), childRel, depth + 1);
        nodes.push({
          type: 'group',
          name,
          rel: childRel,
          mtimeMs: stat ? stat.mtimeMs : Date.now(),
          children
        });
      } else if (ent.isFile() && /\.md$/i.test(name)) {
        count += 1;
        let size = 0;
        let mtimeMs = 0;
        try {
          // eslint-disable-next-line no-await-in-loop
          const stat = await fsp.stat(path.join(dirAbs, name));
          size = stat.size;
          mtimeMs = stat.mtimeMs;
        } catch (e) { /* ignore */ }
        nodes.push({
          type: 'doc',
          name: displayDocName(name),
          nameFile: name,
          rel: childRel,
          mtimeMs,
          size
        });
      }
    }
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'group' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
    });
    return nodes;
  }

  const children = await readDir(path.resolve(root), '', 0);
  return {
    tree: {
      type: 'root',
      name: path.basename(path.resolve(root)) || root,
      rel: '',
      mtimeMs: Date.now(),
      children
    },
    errors,
    truncated
  };
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch (e) {
    return false;
  }
}

class WorkspaceManager {
  constructor(options = {}) {
    this.shell = options.shell || null;
    this.root = null;
    this.openDoc = { rel: null, hash: null };
    this.lastWriteAt = new Map();
  }

  setRoot(root) {
    this.root = root ? path.resolve(root) : null;
    this.openDoc = { rel: null, hash: null };
    this.lastWriteAt.clear();
  }

  requireRoot() {
    if (!this.root) throw appError('NO_WORKSPACE', '尚未选择存储目录');
    return this.root;
  }

  abs(rel) {
    return resolveInside(this.requireRoot(), rel);
  }

  assertNotReserved(rel) {
    const norm = normalizeRel(rel);
    if (!norm) throw appError('INVALID_PATH', '无效的路径');
    if (norm === 'assets' || norm.startsWith('assets/')) {
      throw appError('INVALID_PATH', '资源目录（assets）由软件管理，不能作为分组或文档操作');
    }
    return norm;
  }

  /** 初始化工作区：创建资源目录；若为空工作区则生成欢迎文档 */
  async initWorkspace(root) {
    const full = path.resolve(root);
    await fsp.mkdir(full, { recursive: true }).catch((e) => {
      throw friendlyFsError(e, '创建工作区');
    });
    await fsp.mkdir(path.join(full, 'assets'), { recursive: true });
    const scan = await scanTree(full);
    if (scan.tree.children.length === 0) {
      await fsp.mkdir(path.join(full, 'assets'), { recursive: true });
      await atomicWriteFile(path.join(full, 'assets', 'welcome-illustration.svg'), WELCOME_SVG);
      await atomicWriteFile(path.join(full, '欢迎使用文档舱.md'), WELCOME_DOC);
    }
    return scan;
  }

  async tree() {
    const root = this.requireRoot();
    let st;
    try {
      st = await fsp.stat(root);
    } catch (e) {
      throw appError('WORKSPACE_MISSING', '存储文件夹不存在或已被移动，请重新选择存储目录');
    }
    if (!st.isDirectory()) throw appError('WORKSPACE_MISSING', '存储路径不是文件夹，请重新选择存储目录');
    const res = await scanTree(root);
    return { root, name: path.basename(root) || root, ...res };
  }

  async listGroups() {
    const { tree } = await this.tree();
    const out = [];
    const walk = (node, depth) => {
      for (const c of node.children) {
        if (c.type === 'group') {
          out.push({ rel: c.rel, name: c.name, depth });
          walk(c, depth + 1);
        }
      }
    };
    walk(tree, 0);
    return out;
  }

  async createGroup(parentRel, rawName) {
    const root = this.requireRoot();
    const parent = normalizeRel(parentRel);
    if (parent === 'assets' || parent.startsWith('assets/')) throw appError('INVALID_PATH', '不能在资源目录中创建分组');
    const parentAbs = this.abs(parent);
    let st;
    try {
      st = await fsp.stat(parentAbs);
    } catch (e) {
      throw appError('NOT_FOUND', '父级分组不存在，可能已被删除');
    }
    if (!st.isDirectory()) throw appError('INVALID_PATH', '父级路径不是分组');
    const v = validateName(rawName);
    if (!v.ok) throw appError('INVALID_NAME', v.error);
    if (await existsIgnoreCase(parentAbs, v.name)) {
      throw appError('NAME_CONFLICT', `同一位置已存在名为「${v.name}」的分组或文档`);
    }
    try {
      await fsp.mkdir(path.join(parentAbs, v.name));
    } catch (e) {
      throw friendlyFsError(e, '创建分组');
    }
    return { rel: joinRel(parent, v.name), name: v.name };
  }

  async createDoc(parentRel, rawName) {
    const parent = normalizeRel(parentRel);
    if (parent === 'assets' || parent.startsWith('assets/')) throw appError('INVALID_PATH', '不能在资源目录中创建文档');
    const parentAbs = this.abs(parent);
    let st;
    try {
      st = await fsp.stat(parentAbs);
    } catch (e) {
      throw appError('NOT_FOUND', '目标分组不存在，可能已被删除');
    }
    if (!st.isDirectory()) throw appError('INVALID_PATH', '目标路径不是分组');

    let finalName;
    let filePath;
    if (rawName === undefined || rawName === null || String(rawName).trim() === '') {
      filePath = await uniquePath(parentAbs, '未命名文档', '.md');
      finalName = displayDocName(path.basename(filePath));
    } else {
      const v = validateName(rawName, { stripMdExt: true });
      if (!v.ok) throw appError('INVALID_NAME', v.error);
      finalName = v.name;
      const fileName = `${v.name}.md`;
      if (await existsIgnoreCase(parentAbs, fileName)) {
        throw appError('NAME_CONFLICT', `当前分组下已存在名为「${v.name}」的文档`);
      }
      filePath = path.join(parentAbs, fileName);
    }
    try {
      await atomicWriteFile(filePath, '');
    } catch (e) {
      throw friendlyFsError(e, '创建文档');
    }
    return { rel: joinRel(parent, path.basename(filePath)), name: finalName };
  }

  async readDoc(rel, options = {}) {
    const norm = this.assertNotReserved(rel);
    const full = this.abs(norm);
    let stat;
    try {
      stat = await fsp.stat(full);
    } catch (e) {
      if (e.code === 'ENOENT') throw appError('NOT_FOUND', '文档不存在，可能已被移动或删除');
      throw friendlyFsError(e, '读取文档');
    }
    if (!stat.isFile()) throw appError('INVALID_PATH', '该路径不是文档文件');
    let buf;
    try {
      buf = await fsp.readFile(full);
    } catch (e) {
      throw friendlyFsError(e, '读取文档');
    }
    const corrupt = buf.includes(0);
    let content = buf.toString('utf8');
    if (content.charCodeAt(0) === 0xfeff) content = content.slice(1); // 去除 BOM
    const hash = sha256(buf);
    if (options.asOpen !== false) {
      this.openDoc = { rel: norm, hash };
      this.lastWriteAt.set(norm, Date.now());
    } else if (this.openDoc.rel === norm) {
      this.openDoc.hash = hash;
    }
    return { rel: norm, content, mtimeMs: stat.mtimeMs, birthtimeMs: stat.birthtimeMs, size: stat.size, hash, corrupt };
  }

  async saveDoc(rel, content) {
    const norm = this.assertNotReserved(rel);
    if (!/\.md$/i.test(norm)) throw appError('INVALID_PATH', '只能保存 Markdown 文档');
    if (typeof content !== 'string') throw appError('INVALID_CONTENT', '文档内容格式不正确');
    const full = this.abs(norm);
    try {
      await atomicWriteFile(full, content);
    } catch (e) {
      throw friendlyFsError(e, '保存文档');
    }
    const stat = await fsp.stat(full);
    const hash = sha256(Buffer.from(content, 'utf8'));
    this.lastWriteAt.set(norm, Date.now());
    if (this.openDoc.rel === norm) this.openDoc.hash = hash;
    return { rel: norm, mtimeMs: stat.mtimeMs, size: stat.size, hash };
  }

  async duplicateDoc(rel) {
    const norm = this.assertNotReserved(rel);
    const srcAbs = this.abs(norm);
    let buf;
    try {
      buf = await fsp.readFile(srcAbs);
    } catch (e) {
      if (e.code === 'ENOENT') throw appError('NOT_FOUND', '要复制的文档不存在');
      throw friendlyFsError(e, '复制文档');
    }
    const parentAbs = path.dirname(srcAbs);
    const parentRel = dirnameRel(norm);
    const base = displayDocName(path.basename(srcAbs)) + ' 副本';
    const destAbs = await uniquePath(parentAbs, base, '.md');
    try {
      await atomicWriteFile(destAbs, buf);
    } catch (e) {
      throw friendlyFsError(e, '复制文档');
    }
    return { rel: joinRel(parentRel, path.basename(destAbs)), name: displayDocName(path.basename(destAbs)) };
  }

  async renameNode(rel, rawName) {
    const norm = this.assertNotReserved(rel);
    const oldAbs = this.abs(norm);
    let st;
    try {
      st = await fsp.stat(oldAbs);
    } catch (e) {
      if (e.code === 'ENOENT') throw appError('NOT_FOUND', '该项目不存在，可能已被移动或删除');
      throw friendlyFsError(e, '重命名');
    }
    const isDir = st.isDirectory();
    const v = validateName(rawName, { stripMdExt: !isDir });
    if (!v.ok) throw appError('INVALID_NAME', v.error);
    const parentRel = dirnameRel(norm);
    const newBase = isDir ? v.name : `${v.name}.md`;
    const oldBase = path.basename(oldAbs);
    if (newBase === oldBase) return { rel: norm, name: v.name };
    const parentAbs = path.dirname(oldAbs);
    let entries = [];
    try {
      entries = await fsp.readdir(parentAbs);
    } catch (e) { /* ignore */ }
    if (entries.some((n) => n !== oldBase && n.toLowerCase() === newBase.toLowerCase())) {
      const kind = isDir ? '分组' : '文档';
      throw appError('NAME_CONFLICT', `当前分组下已存在名为「${v.name}」的${kind}或其他项目`);
    }
    const newAbs = path.join(parentAbs, newBase);
    try {
      await fsp.rename(oldAbs, newAbs);
    } catch (e) {
      throw friendlyFsError(e, '重命名');
    }
    const newRel = joinRel(parentRel, newBase);
    this._updateOpenRel(norm, newRel);
    return { rel: newRel, name: v.name };
  }

  async moveNode(rel, targetParentRel) {
    const norm = this.assertNotReserved(rel);
    const target = normalizeRel(targetParentRel);
    if (target === 'assets' || target.startsWith('assets/')) {
      throw appError('INVALID_TARGET', '不能移动到资源目录');
    }
    if (target === norm || target.startsWith(`${norm}/`)) {
      throw appError('INVALID_TARGET', '不能将分组移动到自己或自己的子分组中');
    }
    const srcAbs = this.abs(norm);
    let st;
    try {
      st = await fsp.stat(srcAbs);
    } catch (e) {
      if (e.code === 'ENOENT') throw appError('NOT_FOUND', '要移动的项目不存在');
      throw friendlyFsError(e, '移动');
    }
    const targetAbs = this.abs(target);
    let tst;
    try {
      tst = await fsp.stat(targetAbs);
    } catch (e) {
      throw appError('NOT_FOUND', '目标分组不存在');
    }
    if (!tst.isDirectory()) throw appError('INVALID_TARGET', '移动目标必须是分组');
    if (dirnameRel(norm) === target) return { rel: norm, name: path.basename(srcAbs) };
    const base = path.basename(srcAbs);
    if (await existsIgnoreCase(targetAbs, base)) {
      const label = st.isDirectory() ? base : displayDocName(base);
      throw appError('NAME_CONFLICT', `目标分组中已存在同名项目「${label}」`);
    }
    const destAbs = path.join(targetAbs, base);
    try {
      await fsp.rename(srcAbs, destAbs);
    } catch (e) {
      throw friendlyFsError(e, '移动');
    }
    const newRel = joinRel(target, base);
    this._updateOpenRel(norm, newRel);
    return { rel: newRel, name: st.isDirectory() ? base : displayDocName(base) };
  }

  _updateOpenRel(oldRel, newRel) {
    const cur = this.openDoc.rel;
    if (!cur) return;
    if (cur === oldRel) this.openDoc.rel = newRel;
    else if (cur.startsWith(`${oldRel}/`)) this.openDoc.rel = newRel + cur.slice(oldRel.length);
  }

  async summary(rel) {
    const norm = this.assertNotReserved(rel);
    const full = this.abs(norm);
    let st;
    try {
      st = await fsp.stat(full);
    } catch (e) {
      if (e.code === 'ENOENT') throw appError('NOT_FOUND', '项目不存在，可能已被删除');
      throw friendlyFsError(e, '读取信息');
    }
    const name = st.isDirectory() ? path.basename(full) : displayDocName(path.basename(full));
    if (!st.isDirectory()) {
      return { type: 'doc', name, rel: norm, bytes: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs };
    }
    let groups = 0;
    let docs = 0;
    let bytes = 0;
    let assets = 0;
    const walk = async (dir) => {
      let entries = [];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch (e) {
        return;
      }
      for (const ent of entries) {
        if (isHiddenName(ent.name) || ent.isSymbolicLink()) continue;
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (dir === full && ent.name.toLowerCase() === 'assets') continue;
          groups += 1;
          // eslint-disable-next-line no-await-in-loop
          await walk(p);
        } else if (ent.isFile()) {
          if (/\.md$/i.test(ent.name)) docs += 1;
          try {
            // eslint-disable-next-line no-await-in-loop
            bytes += (await fsp.stat(p)).size;
          } catch (e) { /* ignore */ }
        }
      }
    };
    await walk(full);
    const assetsDir = path.join(full, 'assets');
    if (await pathExists(assetsDir)) {
      try {
        const list = await fsp.readdir(assetsDir, { recursive: true, withFileTypes: true });
        for (const ent of list) {
          if (ent.isFile()) {
            assets += 1;
            bytes += (await fsp.stat(path.join(ent.parentPath || ent.path || assetsDir, ent.name))).size;
          }
        }
      } catch (e) { /* ignore */ }
    }
    return { type: 'group', name, rel: norm, groups, docs, assets, bytes, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs };
  }

  async deleteNode(rel, options = {}) {
    const norm = this.assertNotReserved(rel);
    const full = this.abs(norm);
    if (!(await pathExists(full))) throw appError('NOT_FOUND', '要删除的项目不存在，可能已被删除');
    const permanent = options.permanent === true;
    if (permanent) {
      try {
        await fsp.rm(full, { recursive: true, force: true });
      } catch (e) {
        throw friendlyFsError(e, '删除');
      }
    } else {
      if (!this.shell || typeof this.shell.trashItem !== 'function') {
        throw appError('TRASH_UNAVAILABLE', '当前系统不支持回收站，无法删除');
      }
      try {
        await this.shell.trashItem(full);
      } catch (e) {
        throw appError('TRASH_FAILED', `移入回收站失败：${(e && e.message) || '未知错误'}`);
      }
    }
    if (this.openDoc.rel === norm || (this.openDoc.rel && this.openDoc.rel.startsWith(`${norm}/`))) {
      this.openDoc = { rel: null, hash: null };
    }
    return { ok: true };
  }

  assetAbs(rel) {
    const norm = normalizeRel(rel);
    if (!norm.startsWith('assets/')) throw appError('INVALID_PATH', '非法的资源路径');
    return this.abs(norm);
  }

  /** 通过字节数据导入图片到 assets/YYYY-MM/ 并返回相对路径 */
  async importAssetBytes(originalName, buffer, mime = '') {
    this.requireRoot();
    let ext = path.extname(String(originalName || '')).toLowerCase();
    if (!ext && mime) {
      const m = /^image\/(png|jpeg|jpg|gif|webp|svg\+xml|bmp|avif)$/i.exec(mime);
      if (m) ext = m[1].toLowerCase() === 'jpeg' ? '.jpg' : m[1].toLowerCase() === 'svg+xml' ? '.svg' : `.${m[1].toLowerCase()}`;
    }
    if (!IMAGE_EXTS.includes(ext)) {
      throw appError('UNSUPPORTED_IMAGE', `不支持的图片格式${ext ? `（${ext}）` : ''}，请使用 PNG、JPG、GIF、WebP、SVG 或 BMP`);
    }
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (buf.length === 0) throw appError('EMPTY_FILE', '图片文件为空');
    if (buf.length > MAX_IMAGE_BYTES) {
      throw appError('IMAGE_TOO_LARGE', `图片过大（${(buf.length / 1024 / 1024).toFixed(1)} MB），单张图片不能超过 20 MB`);
    }
    const d = new Date();
    const sub = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const dirAbs = path.join(this.requireRoot(), 'assets', sub);
    await fsp.mkdir(dirAbs, { recursive: true });
    const fileName = `${Date.now().toString(36)}-${randomId(3)}${ext}`;
    await fsp.writeFile(path.join(dirAbs, fileName), buf);
    return { rel: `assets/${sub}/${fileName}`, bytes: buf.length };
  }

  async importAssetFromFile(srcPath) {
    if (!srcPath || typeof srcPath !== 'string') throw appError('INVALID_PATH', '无效的图片路径');
    const ext = path.extname(srcPath).toLowerCase();
    if (!IMAGE_EXTS.includes(ext)) {
      throw appError('UNSUPPORTED_IMAGE', `不支持的图片格式（${ext || '未知'}），请使用 PNG、JPG、GIF、WebP、SVG 或 BMP`);
    }
    let st;
    try {
      st = await fsp.stat(srcPath);
    } catch (e) {
      if (e.code === 'ENOENT') throw appError('NOT_FOUND', '图片文件不存在');
      throw friendlyFsError(e, '读取图片');
    }
    if (!st.isFile()) throw appError('INVALID_PATH', '所选路径不是图片文件');
    if (st.size > MAX_IMAGE_BYTES) {
      throw appError('IMAGE_TOO_LARGE', `图片过大（${(st.size / 1024 / 1024).toFixed(1)} MB），单张图片不能超过 20 MB`);
    }
    const buf = await fsp.readFile(srcPath);
    return this.importAssetBytes(path.basename(srcPath), buf);
  }

  async search(query) {
    const root = this.requireRoot();
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const results = [];
    const walk = async (dir, rel) => {
      let entries = [];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch (e) {
        return;
      }
      for (const ent of entries) {
        if (isHiddenName(ent.name) || ent.isSymbolicLink()) continue;
        if (rel === '' && ent.isDirectory() && ent.name.toLowerCase() === 'assets') continue;
        const abs = path.join(dir, ent.name);
        const childRel = joinRel(rel, ent.name);
        if (ent.isDirectory()) {
          // eslint-disable-next-line no-await-in-loop
          await walk(abs, childRel);
        } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
          const name = displayDocName(ent.name);
          const nameMatch = name.toLowerCase().includes(q);
          let snippet = '';
          let contentMatch = false;
          let mtimeMs = 0;
          try {
            // eslint-disable-next-line no-await-in-loop
            const stat = await fsp.stat(abs);
            mtimeMs = stat.mtimeMs;
            if (results.length < 200) {
              // eslint-disable-next-line no-await-in-loop
              const content = await fsp.readFile(abs, 'utf8');
              const idx = content.toLowerCase().indexOf(q);
              if (idx >= 0) {
                contentMatch = true;
                const plain = content
                  .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
                  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
                  .replace(/[#>*`_~|-]/g, ' ')
                  .replace(/\s+/g, ' ');
                const pIdx = Math.max(0, plain.toLowerCase().indexOf(q));
                const start = Math.max(0, pIdx - 18);
                snippet = (start > 0 ? '…' : '') + plain.slice(start, pIdx + q.length + 42).trim() + (pIdx + q.length + 42 < plain.length ? '…' : '');
              }
            }
          } catch (e) { /* ignore */ }
          if (nameMatch || contentMatch) {
            results.push({ rel: childRel, name, group: rel, nameMatch, contentMatch, snippet, mtimeMs });
          }
        }
      }
    };
    await walk(root, '');
    results.sort((a, b) => {
      if (a.nameMatch !== b.nameMatch) return a.nameMatch ? -1 : 1;
      return b.mtimeMs - a.mtimeMs;
    });
    return results.slice(0, 60);
  }

  async stats() {
    const root = this.requireRoot();
    let docs = 0;
    let groups = 0;
    let docBytes = 0;
    let assetFiles = 0;
    let assetBytes = 0;
    let otherBytes = 0;
    const walk = async (dir, rel) => {
      let entries = [];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch (e) {
        return;
      }
      for (const ent of entries) {
        if (isHiddenName(ent.name) || ent.isSymbolicLink()) continue;
        const p = path.join(dir, ent.name);
        if (rel === '' && ent.isDirectory() && ent.name.toLowerCase() === 'assets') continue;
        if (ent.isDirectory()) {
          groups += 1;
          // eslint-disable-next-line no-await-in-loop
          await walk(p, joinRel(rel, ent.name));
        } else if (ent.isFile()) {
          let size = 0;
          try {
            // eslint-disable-next-line no-await-in-loop
            size = (await fsp.stat(p)).size;
          } catch (e) { /* ignore */ }
          if (/\.md$/i.test(ent.name)) {
            docs += 1;
            docBytes += size;
          } else {
            otherBytes += size;
          }
        }
      }
    };
    await walk(root, '');
    const assetsDir = path.join(root, 'assets');
    if (await pathExists(assetsDir)) {
      const walkAssets = async (dir) => {
        let entries = [];
        try {
          entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch (e) {
          return;
        }
        for (const ent of entries) {
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            // eslint-disable-next-line no-await-in-loop
            await walkAssets(p);
          } else if (ent.isFile()) {
            assetFiles += 1;
            try {
              // eslint-disable-next-line no-await-in-loop
              assetBytes += (await fsp.stat(p)).size;
            } catch (e) { /* ignore */ }
          }
        }
      };
      await walkAssets(assetsDir);
    }
    return {
      root,
      docs,
      groups,
      assets: assetFiles,
      docBytes,
      assetBytes,
      otherBytes,
      totalBytes: docBytes + assetBytes + otherBytes
    };
  }

  /** 复制当前工作区全部内容到目标目录（用于备份 / 切换目录时迁移数据） */
  async copyWorkspaceTo(destDir) {
    const root = this.requireRoot();
    const dest = path.resolve(destDir);
    const rel = path.relative(root, dest);
    if (dest === root) throw appError('INVALID_TARGET', '目标文件夹不能与当前工作区相同');
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      throw appError('INVALID_TARGET', '目标文件夹不能位于当前工作区内部');
    }
    try {
      await fsp.mkdir(dest, { recursive: true });
    } catch (e) {
      throw friendlyFsError(e, '创建目标文件夹');
    }
    return copyDirMerge(root, dest, { skipHidden: true });
  }

  /** 从备份目录恢复（覆盖合并到当前工作区） */
  async restoreFrom(sourceDir) {
    const root = this.requireRoot();
    const src = path.resolve(sourceDir);
    let st;
    try {
      st = await fsp.stat(src);
    } catch (e) {
      throw appError('NOT_FOUND', '备份文件夹不存在');
    }
    if (!st.isDirectory()) throw appError('INVALID_PATH', '所选路径不是文件夹');
    const rel = path.relative(root, src);
    if (src === root || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      throw appError('INVALID_TARGET', '不能从当前工作区自身或子目录恢复');
    }
    return copyDirMerge(src, root, { skipHidden: true });
  }
}

module.exports = {
  WorkspaceManager,
  validateRootDir,
  scanTree,
  appError,
  friendlyFsError,
  normalizeRel,
  joinRel,
  dirnameRel,
  basenameRel,
  displayDocName,
  IMAGE_EXTS,
  MAX_IMAGE_BYTES
};
