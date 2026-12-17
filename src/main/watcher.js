'use strict';

const fs = require('fs');
const path = require('path');
const { scanTree } = require('./workspace');
const { sha256 } = require('./fsutil');

/**
 * 工作区文件监听：
 *  - Windows / macOS 使用 fs.watch 递归监听；
 *  - 平台不支持递归监听（或监听失败）时，降级为定时签名轮询。
 * 变更经过防抖后通过 onChange 通知上层。
 */
class WorkspaceWatcher {
  constructor(onChange) {
    this.onChange = onChange;
    this.fsWatcher = null;
    this.pollTimer = null;
    this.debounce = null;
    this.sig = '';
    this.root = null;
    this.polling = false;
  }

  start(root) {
    this.stop();
    if (!root) return;
    this.root = path.resolve(root);
    try {
      this.fsWatcher = fs.watch(this.root, { recursive: true }, () => this.trigger());
      this.fsWatcher.on('error', () => {
        this._closeFs();
        this._startPolling();
      });
    } catch (e) {
      this._startPolling();
    }
  }

  _closeFs() {
    if (this.fsWatcher) {
      try {
        this.fsWatcher.close();
      } catch (e) { /* ignore */ }
      this.fsWatcher = null;
    }
  }

  _startPolling() {
    if (this.pollTimer) return;
    this.polling = true;
    this._computeSig().then((s) => { this.sig = s; }).catch(() => {});
    this.pollTimer = setInterval(async () => {
      try {
        const s = await this._computeSig();
        if (s !== this.sig) {
          this.sig = s;
          this.trigger();
        }
      } catch (e) { /* ignore */ }
    }, 1800);
  }

  async _computeSig() {
    if (!this.root) return '';
    try {
      const { tree } = await scanTree(this.root);
      const flat = [];
      const walk = (n, depth) => {
        for (const c of n.children) {
          flat.push(`${depth}:${c.type}:${c.rel}:${Math.round(c.mtimeMs)}:${c.size || 0}`);
          if (c.type === 'group') walk(c, depth + 1);
        }
      };
      walk(tree, 0);
      return sha256(flat.join('|'));
    } catch (e) {
      return '';
    }
  }

  trigger() {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      if (this.onChange) this.onChange();
    }, 400);
  }

  stop() {
    clearTimeout(this.debounce);
    this.debounce = null;
    this._closeFs();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.polling = false;
    this.root = null;
    this.sig = '';
  }
}

module.exports = { WorkspaceWatcher };
