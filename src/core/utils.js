'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function detectType(url) {
  const clean = String(url || '').split(/[?#]/)[0].toLowerCase();
  if (clean.endsWith('.m3u8')) return 'hls';
  if (clean.endsWith('.mpd')) return 'dash';
  if (/^https?:\/\//.test(clean)) return 'http';
  return 'unknown';
}

function parseContentDisposition(value) {
  if (!value) return null;
  const utf8 = value.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8) {
    try { return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, '')); } catch (_) { /* ignore */ }
  }
  const match = value.match(/filename\s*=\s*("[^"]*"|[^;]+)/i);
  if (match) return match[1].trim().replace(/^"|"$/g, '');
  return null;
}

function sanitizeFilename(name, fallback = 'download') {
  let result = String(name || '').trim();
  try { result = decodeURIComponent(result); } catch (_) { /* ignore */ }
  result = result.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').replace(/\s+/g, ' ').trim();
  result = result.replace(/^\.+/, '').trim();
  if (!result) result = fallback;
  if (result.length > 180) {
    const ext = path.extname(result);
    result = result.slice(0, 180 - ext.length) + ext;
  }
  return result;
}

function filenameFromUrl(url, fallback = 'download') {
  try {
    const u = new URL(url);
    const base = path.basename(u.pathname);
    return sanitizeFilename(base || fallback, fallback);
  } catch (_) {
    return sanitizeFilename(fallback, 'download');
  }
}

function resolveUrl(base, href) {
  if (!href) return base;
  try { return new URL(href, base).href; } catch (_) { return href; }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${Math.ceil(seconds % 60)} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`;
}

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

function runFfmpeg(args, ffmpegPath = 'ffmpeg', signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    const onAbort = () => child.kill();
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const finish = (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr = (stderr + text).slice(-8000);
    });
    child.on('error', (err) => finish(new Error(`无法启动 ffmpeg（${ffmpegPath}）：${err.message}`)));
    child.on('close', (code) => {
      if (signal && signal.aborted) return finish(new CancelError('ffmpeg 已中止'));
      if (code === 0) finish();
      else finish(new Error(`ffmpeg 退出码 ${code}：${stderr.split('\n').slice(-6).join(' ')}`));
    });
  });
}

class CancelError extends Error {
  constructor(message = '任务已取消') {
    super(message);
    this.name = 'CancelError';
  }
}

class PauseError extends Error {
  constructor(message = '任务已暂停') {
    super(message);
    this.name = 'PauseError';
  }
}

const MEDIA_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.webm', '.mov', '.flv', '.avi', '.m4v', '.ts', '.3gp',
  '.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac',
]);

function stripKnownExt(name) {
  const ext = path.extname(String(name || ''));
  if (!ext) return String(name || '');
  return MEDIA_EXTENSIONS.has(ext.toLowerCase()) ? path.basename(String(name), ext) : String(name);
}

// 以树形方式结束子进程：Windows 下 yt-dlp 会再拉起 ffmpeg，必须连同子进程一起结束
function killTree(child) {
  if (!child || !child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch (_) { /* ignore */ }
    setTimeout(() => {
      try { if (child.exitCode === null) child.kill(); } catch (_) { /* ignore */ }
    }, 1500).unref?.();
  } else {
    try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
  }
}

function escapePercent(text) {
  return String(text || '').replace(/%/g, '%%');
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

module.exports = {
  ensureDir, uid, sleep, detectType, parseContentDisposition, sanitizeFilename,
  filenameFromUrl, resolveUrl, formatBytes, formatEta, toPosix, runFfmpeg, CancelError,
  PauseError, MEDIA_EXTENSIONS, stripKnownExt, killTree, escapePercent, formatSize,
};
