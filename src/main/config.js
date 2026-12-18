'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFile } = require('./fsutil');

const DEFAULTS = {
  version: 1,
  workspaceRoot: null,
  recentRoots: [],
  theme: 'system', // light | dark | system
  autoSave: true,
  autoSaveDelay: 1200,
  editorFont: 'system',
  editorFontSize: 16,
  editorLineHeight: 1.75,
  editorWidth: 860,
  sidebarWidth: 280,
  sidebarCollapsed: false,
  outlineOpen: true,
  codeLineNumbers: true,
  codeWrap: false,
  expanded: {},
  windowBounds: null,
  lastDoc: null,
  deleteMode: 'trash', // trash | permanent
  backgroundImage: null, // userData/backgrounds 下的文件名
  backgroundMask: 45 // 背景图上主题色遮罩强度（0-90）
};

const ALLOWED_KEYS = new Set(Object.keys(DEFAULTS));

class ConfigStore {
  constructor(userDataDir) {
    this.dir = userDataDir;
    this.file = path.join(userDataDir, 'config.json');
    this.data = { ...DEFAULTS };
    this._saving = Promise.resolve();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const merged = { ...DEFAULTS };
        for (const key of ALLOWED_KEYS) {
          if (parsed[key] !== undefined && parsed[key] !== null) merged[key] = parsed[key];
          else if (key === 'workspaceRoot' || key === 'lastDoc' || key === 'windowBounds' || key === 'backgroundImage') {
            if (parsed[key] === null) merged[key] = null;
          }
        }
        // 类型兜底
        merged.recentRoots = Array.isArray(merged.recentRoots) ? merged.recentRoots.filter((p) => typeof p === 'string') : [];
        merged.expanded = merged.expanded && typeof merged.expanded === 'object' ? merged.expanded : {};
        if (merged.backgroundImage !== null && (typeof merged.backgroundImage !== 'string' || !/^bg-[a-z0-9-]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(merged.backgroundImage))) {
          merged.backgroundImage = null;
        }
        merged.backgroundMask = Number.isFinite(Number(merged.backgroundMask)) ? Math.min(90, Math.max(0, Number(merged.backgroundMask))) : DEFAULTS.backgroundMask;
        this.data = merged;
      }
    } catch (e) {
      if (e.code !== 'ENOENT') {
        console.warn('[config] 读取配置失败，已使用默认配置：', e.message);
        // 备份损坏的配置文件，避免静默丢失
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch (_) { /* ignore */ }
      }
    }
    return this.get();
  }

  get() {
    return { ...this.data };
  }

  /** 仅允许已知配置键，返回更新后的完整配置 */
  update(patch) {
    if (!patch || typeof patch !== 'object') return this.get();
    for (const [key, value] of Object.entries(patch)) {
      if (!ALLOWED_KEYS.has(key)) continue;
      if (key === 'backgroundImage') {
        if (value === null) this.data[key] = null;
        else if (typeof value === 'string' && /^bg-[a-z0-9-]+\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(value)) this.data[key] = value;
        continue;
      }
      if (key === 'backgroundMask') {
        const n = Number(value);
        this.data[key] = Number.isFinite(n) ? Math.min(90, Math.max(0, Math.round(n))) : DEFAULTS.backgroundMask;
        continue;
      }
      this.data[key] = value;
    }
    this.save();
    return this.get();
  }

  save() {
    const snapshot = JSON.stringify(this.data, null, 2);
    this._saving = this._saving
      .catch(() => {})
      .then(async () => {
        try {
          await atomicWriteFile(this.file, snapshot);
        } catch (e) {
          console.warn('[config] 保存配置失败：', e.message);
        }
      });
    return this._saving;
  }
}

module.exports = { ConfigStore, DEFAULTS };
