'use strict';

// 媒体缩略图与文件存在性检测：
// 缩略图统一缓存在「下载目录/.omnigrab/thumbs/<key>.<ext>」，Windows 下通过 attrib +h 隐藏 .omnigrab 文件夹。
// 缩略图优先从视频站点提供的封面地址拉取，失败或没有封面时用 FFmpeg 从已下载文件截取一帧。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { runFfmpeg, removeQuiet, cleanHeaderValue } = require('./utils');

const HIDDEN_DIR_NAME = '.omnigrab';
const THUMB_DIR_NAME = 'thumbs';
const THUMB_EXTS = ['jpg', 'png', 'webp', 'gif', 'avif', 'bmp'];
const KEY_RE = /^[a-f0-9]{12,40}$/;
const MAX_THUMB_BYTES = 4 * 1024 * 1024;
const WORKERS = 2;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac']);
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
};
const EXT_BY_MIME = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-ms-bmp': 'bmp',
};

// 由视频链接生成稳定的缩略图键；播放列表内没有独立链接的分 P 用序号区分，避免共用同一张图
function thumbKeyFor(url, salt = '') {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const material = salt ? `${raw}#${salt}` : raw;
  return crypto.createHash('sha1').update(material).digest('hex').slice(0, 20);
}

function isThumbKey(key) {
  return KEY_RE.test(String(key || ''));
}

function isAudioFile(file) {
  return AUDIO_EXTS.has(path.extname(String(file || '')).toLowerCase());
}

function mimeForThumbFile(file) {
  const ext = path.extname(String(file || '')).replace(/^\./, '').toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

// 记录对应的本地文件列表：优先 outputs，兼容只有 outputPath 的旧记录
function outputsOf(record) {
  if (!record) return [];
  const list = Array.isArray(record.outputs)
    ? record.outputs.filter((file) => typeof file === 'string' && file.trim())
    : [];
  if (list.length) return list;
  return record.outputPath ? [String(record.outputPath)] : [];
}

function firstExistingOutput(record, exists = fs.existsSync) {
  for (const file of outputsOf(record)) {
    try { if (exists(file)) return file; } catch (_) { /* ignore */ }
  }
  return '';
}

// 判断已完成任务 / 历史记录的文件是否已被用户删除：
// missing = 全部文件都不存在；partial = 批量任务仅部分文件不存在
function missingState(record, exists = fs.existsSync) {
  const files = outputsOf(record);
  if (!files.length) return { missing: false, partial: false, missingCount: 0, total: 0 };
  let missingCount = 0;
  for (const file of files) {
    let ok = false;
    try { ok = Boolean(exists(file)); } catch (_) { ok = false; }
    if (!ok) missingCount += 1;
  }
  if (!missingCount) return { missing: false, partial: false, missingCount: 0, total: files.length };
  return {
    missing: missingCount === files.length,
    partial: missingCount < files.length,
    missingCount,
    total: files.length,
  };
}

class MediaStore {
  constructor(options = {}) {
    this.getDir = typeof options.getDir === 'function' ? options.getDir : () => '';
    this.getFfmpeg = typeof options.getFfmpeg === 'function' ? options.getFfmpeg : () => 'ffmpeg';
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
    this._hiddenReady = new Set();
    this._jobs = new Map();
    this._queue = [];
    this._active = 0;
    this._remoteTried = new Set();
  }

  baseDir() {
    const dir = String(this.getDir() || '').trim();
    return dir ? path.join(dir, HIDDEN_DIR_NAME) : '';
  }

  thumbDir() {
    const base = this.baseDir();
    return base ? path.join(base, THUMB_DIR_NAME) : '';
  }

  // 确保隐藏目录存在（失败时静默返回空串，不影响下载主流程）
  ensureHidden() {
    const base = this.baseDir();
    if (!base) return '';
    const thumbs = path.join(base, THUMB_DIR_NAME);
    try {
      if (!fs.existsSync(thumbs)) {
        fs.mkdirSync(thumbs, { recursive: true });
        this._hiddenReady.delete(base);
      }
    } catch (err) {
      this.log(`创建缩略图目录失败：${err.message}`);
      return '';
    }
    if (process.platform === 'win32' && !this._hiddenReady.has(base)) {
      this._hiddenReady.add(base);
      try {
        const child = spawn('attrib', ['+h', base], { windowsHide: true, stdio: 'ignore' });
        child.on('error', () => { /* 无 attrib 命令时忽略，不影响功能 */ });
        child.unref();
      } catch (_) { /* ignore */ }
    }
    return base;
  }

  fileFor(key) {
    if (!isThumbKey(key)) return '';
    const dir = this.thumbDir();
    if (!dir) return '';
    for (const ext of THUMB_EXTS) {
      const file = path.join(dir, `${key}.${ext}`);
      try { if (fs.existsSync(file)) return file; } catch (_) { /* ignore */ }
    }
    return '';
  }

  has(key) {
    return Boolean(this.fileFor(key));
  }

  saveBuffer(key, buffer, mime) {
    if (!isThumbKey(key) || !buffer || !buffer.length || buffer.length > MAX_THUMB_BYTES) return '';
    const base = this.ensureHidden();
    if (!base) return '';
    const dir = path.join(base, THUMB_DIR_NAME);
    const ext = EXT_BY_MIME[String(mime || '').toLowerCase()] || 'jpg';
    const target = path.join(dir, `${key}.${ext}`);
    try {
      for (const other of THUMB_EXTS) {
        if (other !== ext) removeQuiet(path.join(dir, `${key}.${other}`));
      }
      const tmp = `${target}.tmp`;
      try {
        fs.writeFileSync(tmp, buffer);
        fs.renameSync(tmp, target);
      } catch (_) {
        removeQuiet(tmp);
        fs.writeFileSync(target, buffer);
      }
    } catch (err) {
      this.log(`保存缩略图失败：${err.message}`);
      return '';
    }
    try { this.onUpdate({ key, file: target, at: Date.now() }); } catch (_) { /* ignore */ }
    return target;
  }

  remove(key) {
    if (!isThumbKey(key)) return;
    const dir = this.thumbDir();
    if (!dir) return;
    for (const ext of THUMB_EXTS) removeQuiet(path.join(dir, `${key}.${ext}`));
  }

  async fetchRemote(key, thumbUrl, referer) {
    const target = String(thumbUrl || '').trim();
    if (!isThumbKey(key) || !/^https?:\/\//i.test(target)) return false;
    let res = null;
    try {
      const timeout = AbortSignal.timeout(12000);
      const ref = cleanHeaderValue(referer);
      res = await fetch(target, {
        headers: {
          'User-Agent': UA,
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          ...(/^https?:\/\//i.test(ref) ? { Referer: ref } : {}),
        },
        redirect: 'follow',
        signal: timeout,
      });
      if (!res.ok) {
        try { await res.body?.cancel(); } catch (_) { /* ignore */ }
        return false;
      }
      const length = Number(res.headers.get('content-length')) || 0;
      const type = String(res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (length > MAX_THUMB_BYTES || !EXT_BY_MIME[type]) {
        try { await res.body?.cancel(); } catch (_) { /* ignore */ }
        return false;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > MAX_THUMB_BYTES) return false;
      return Boolean(this.saveBuffer(key, buf, type));
    } catch (_) {
      return false;
    }
  }

  async generateFromVideo(key, videoPath) {
    if (!isThumbKey(key) || !videoPath || isAudioFile(videoPath)) return false;
    if (this.has(key)) return true;
    let stat;
    try { stat = fs.statSync(videoPath); } catch (_) { return false; }
    if (!stat.isFile() || stat.size < 1024) return false;
    const base = this.ensureHidden();
    if (!base) return false;
    const dir = path.join(base, THUMB_DIR_NAME);
    const target = path.join(dir, `${key}.jpg`);
    const ffmpeg = String(this.getFfmpeg() || 'ffmpeg');
    // 优先取第 3 秒画面（避开片头黑屏），短视频取不到帧时退回第 0 秒
    for (const seek of ['00:00:03', '00:00:00']) {
      const tmp = path.join(dir, `${key}.${process.pid}.${Date.now()}.tmp.jpg`);
      try {
        await runFfmpeg([
          '-y', '-loglevel', 'error',
          '-ss', seek, '-i', videoPath, '-an',
          '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', tmp,
        ], ffmpeg);
        if (fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
          for (const ext of THUMB_EXTS) removeQuiet(path.join(dir, `${key}.${ext}`));
          try {
            fs.renameSync(tmp, target);
          } catch (_) {
            fs.copyFileSync(tmp, target);
            removeQuiet(tmp);
          }
          try { this.onUpdate({ key, file: target, at: Date.now(), generated: true }); } catch (_) { /* ignore */ }
          return true;
        }
      } catch (_) { /* 尝试下一个时间点 */ }
      removeQuiet(tmp);
    }
    return false;
  }

  // 生成/拉取缩略图：先尝试远程封面，再尝试从已下载视频截帧；同一键不会重复排队
  ensureThumb(record, options = {}) {
    const key = String((record && record.thumbKey) || '');
    if (!isThumbKey(key)) return Promise.resolve(false);
    if (this.has(key)) return Promise.resolve(true);
    const existing = this._jobs.get(key);
    if (existing) return existing;
    const job = new Promise((resolve) => {
      this._queue.push({ key, record, options, resolve });
    }).finally(() => {
      this._jobs.delete(key);
    });
    this._jobs.set(key, job);
    this._pump();
    return job;
  }

  refreshThumb(record) {
    const key = String((record && record.thumbKey) || '');
    if (!isThumbKey(key)) return Promise.resolve(false);
    this.remove(key);
    this._remoteTried.delete(key);
    this._jobs.delete(key);
    return this.ensureThumb(record);
  }

  async _runJob({ key, record, options }) {
    if (this.has(key)) return true;
    if (!this.ensureHidden()) return false;
    const thumbUrl = String(record.thumbnail || '').trim();
    if (!options.skipRemote && /^https?:\/\//i.test(thumbUrl) && !this._remoteTried.has(key)) {
      if (this._remoteTried.size > 4000) this._remoteTried.clear();
      this._remoteTried.add(key);
      const ok = await this.fetchRemote(key, thumbUrl, record.webpageUrl || record.referer || '').catch(() => false);
      if (ok) return true;
    }
    if (options.skipVideo) return false;
    const file = firstExistingOutput(record);
    if (!file) return false;
    return this.generateFromVideo(key, file).catch(() => false);
  }

  _pump() {
    while (this._active < WORKERS && this._queue.length) {
      const job = this._queue.shift();
      this._active += 1;
      this._runJob(job)
        .then((ok) => job.resolve(Boolean(ok)), () => job.resolve(false))
        .finally(() => {
          this._active -= 1;
          this._pump();
        });
    }
  }

  whenIdle() {
    return new Promise((resolve) => {
      const check = () => {
        if (!this._queue.length && this._active === 0) resolve();
        else setTimeout(check, 50);
      };
      check();
    });
  }

  // 清理不再需要的缩略图：未在任务/历史中引用且超过 30 天的删除，总量超限时按时间从旧到新删
  prune(referencedKeys = new Set(), options = {}) {
    const dir = this.thumbDir();
    if (!dir) return;
    let names;
    try { names = fs.readdirSync(dir); } catch (_) { return; }
    const now = Date.now();
    const maxAgeMs = Number(options.maxAgeMs) || 30 * 24 * 60 * 60 * 1000;
    const maxFiles = Math.max(1, Number(options.maxFiles) || 1200);
    const files = [];
    for (const name of names) {
      const full = path.join(dir, name);
      const match = new RegExp(`^([a-f0-9]{12,40})\\.(${THUMB_EXTS.join('|')})$`, 'i').exec(name);
      if (!match) {
        // 异常退出遗留的临时文件，启动清理时删除
        if (/\.tmp(?:\.jpg)?$/i.test(name)) removeQuiet(full);
        continue;
      }
      const key = match[1].toLowerCase();
      try {
        const stat = fs.statSync(full);
        if (!referencedKeys.has(key) && now - stat.mtimeMs > maxAgeMs) {
          removeQuiet(full);
          continue;
        }
        files.push({ full, key, mtime: stat.mtimeMs });
      } catch (_) { /* ignore */ }
    }
    if (files.length <= maxFiles) return;
    files.sort((a, b) => a.mtime - b.mtime);
    let drop = files.length - maxFiles;
    for (const item of files) {
      if (drop <= 0) break;
      if (referencedKeys.has(item.key)) continue;
      removeQuiet(item.full);
      drop -= 1;
    }
  }
}

module.exports = {
  MediaStore, thumbKeyFor, isThumbKey, mimeForThumbFile, missingState,
  outputsOf, firstExistingOutput, HIDDEN_DIR_NAME, THUMB_DIR_NAME,
};
