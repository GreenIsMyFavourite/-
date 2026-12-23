'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const {
  ensureDir, CancelError, PauseError, killTree, escapePercent,
} = require('../utils');
const {
  appendNetworkArgs, appendPluginArgs, appendJsRuntimeArgs, ffmpegLocation, buildCapSelector,
} = require('../ytdlp');
const { friendlyError, extractErrorRaw } = require('../errors');
const { createCookieSnapshot } = require('../locked-cookie');
const { prepareCookieSource } = require('../browser-cookies');

const PROG_PREFIX = '__PROG__|';
const ITEM_PREFIX = '__ITEM__|';
const DONE_PREFIX = '__DONE__|';
const AUDIO_FORMATS = new Set(['mp3', 'm4a', 'flac', 'wav', 'aac', 'opus']);
const SAFE_SELECTOR = /^[\w.,:+-]+$/;

function buildOutputTemplate(task) {
  if (task.urlsFile) return '%(title)s.%(ext)s';
  if (task.customFilename) {
    const ext = path.extname(task.filename);
    const stem = path.basename(task.filename, ext);
    return `${escapePercent(stem)}.%(ext)s`;
  }
  return '%(title)s.%(ext)s';
}

function buildDownloadArgs(ctx, cookieSource) {
  const { task, settings, tools } = ctx;
  const tool = tools && tools.ytdlp;
  const exe = (tool && (tool.runPath || tool.path)) || settings.ytdlpPath || 'yt-dlp';
  const dir = path.dirname(task.outputPath) || task.dir || settings.downloadDir;
  const container = task.container === 'mkv' ? 'mkv' : 'mp4';
  const ffmpegOk = Boolean(tools && tools.ffmpeg && tools.ffmpeg.ok);

  const args = [
    '--ignore-config',
    '--color', 'never',
    // 统一以 UTF-8 输出：Windows 下 yt-dlp（Python）默认按本地代码页（GBK）输出，管道读取会乱码
    '--encoding', 'utf-8',
    '--newline',
    '--progress',
    '--progress-delta', '0.2',
    '--progress-template',
    `download:${PROG_PREFIX}%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s`,
    // 当前下载条目标题单独用 --print 输出（UTF-8 稳定）：进度模板里的中文在 Windows 下仍可能按本地代码页输出而乱码
    '--print', `before_dl:${ITEM_PREFIX}%(title)s`,
    '--print', `after_move:${DONE_PREFIX}%(filepath)s`,
    '--continue',
    '--retries', '3',
    '--fragment-retries', '3',
    // HLS / DASH 分片并发下载：yt-dlp 默认串行拉分片，受限线路下单连接速度会被压得很低
    '--concurrent-fragments', String(Math.max(1, Math.min(8, Number(settings.threadsPerTask) || 4))),
    '--socket-timeout', String(Math.max(5, Number(settings.timeoutSec) || 30)),
    '--no-mtime',
    '-P', dir,
    '-o', buildOutputTemplate(task),
  ];

  if (!task.urlsFile) {
    if (task.playlistIndex) args.push('--playlist-items', String(task.playlistIndex));
    else args.push('--no-playlist');
  }

  if (task.audioOnly) {
    const format = AUDIO_FORMATS.has(task.audioFormat) ? task.audioFormat : 'mp3';
    args.push('-f', task.formatSelector || 'bestaudio/best', '-x', '--audio-format', format);
    if (format === 'mp3') args.push('--audio-quality', '320K');
    else if (format === 'm4a') args.push('--audio-quality', '256K');
  } else {
    const raw = task.formatSelector && SAFE_SELECTOR.test(String(task.formatSelector));
    const selector = raw ? String(task.formatSelector) : buildCapSelector(Number(task.heightCap) || 0, container);
    args.push('-f', selector, '--merge-output-format', container);
    if (!raw) {
      args.push('-S', container === 'mp4' ? 'ext:mp4:m4a,res' : 'res');
    }
    if (task.subtitles) {
      const langs = String(task.subLangs || settings.subLangs || 'zh-Hans,zh,en').trim() || 'all';
      args.push('--write-subs', '--write-auto-subs', '--sub-langs', langs);
      if (ffmpegOk) args.push('--embed-subs');
      else args.push('--sub-format', 'srt/vtt/best');
    }
    if (ffmpegOk && task.embedThumbnail) args.push('--embed-thumbnail');
  }

  if (task.audioOnly && ffmpegOk && task.embedThumbnail) args.push('--embed-thumbnail');
  if (task.embedMetadata !== false && ffmpegOk) args.push('--embed-metadata');

  const ffmpegDir = ffmpegLocation(tools);
  if (ffmpegDir) args.push('--ffmpeg-location', ffmpegDir);

  appendPluginArgs(args, settings);
  appendJsRuntimeArgs(args, tools);
  // 浏览器 Cookie：优先使用 prepareCookieSource 的结果（应用绑定加密时是临时 cookies.txt，
  // 浏览器锁住数据库时是句柄复制出的临时 profile）；未传入时退回旧的同步句柄副本逻辑
  const effectiveCookieMode = task.cookieMode && task.cookieMode !== 'inherit'
    ? task.cookieMode : settings.cookieMode;
  const useBrowserCookies = !task._noCookie && effectiveCookieMode === 'browser';
  let source = cookieSource;
  if (source === undefined) {
    if (useBrowserCookies) {
      const snapshot = createCookieSnapshot(settings);
      source = snapshot ? { kind: 'profile', profilePath: snapshot.profilePath, cleanup: snapshot.cleanup } : null;
    } else {
      source = null;
    }
  }
  let cookieCleanup = null;
  try {
    const overrides = {
      referer: task.referer || undefined,
      userAgent: task.userAgent || undefined,
      proxy: task._noProxy ? null : undefined,
      cookies: task._noCookie ? false : undefined,
    };
    if (useBrowserCookies && source && source.kind === 'file') {
      overrides.cookieFile = source.cookieFile;
      cookieCleanup = source.cleanup || null;
    } else if (useBrowserCookies && source && source.kind === 'profile') {
      overrides.cookieProfile = source.profilePath;
      cookieCleanup = source.cleanup || null;
    }
    appendNetworkArgs(args, settings, task._noCookie ? 'none' : task.cookieMode, overrides);
  } catch (err) {
    if (source && source.cleanup) { try { source.cleanup(); } catch (_) { /* ignore */ } }
    throw err;
  }
  // 网页嗅探带入的 Cookie（yt-dlp 支持 --add-headers 传递 Cookie 头）
  if (task.cookieHeader) args.push('--add-headers', `Cookie: ${task.cookieHeader}`);

  const limit = Number(settings.speedLimitKBps) || 0;
  if (limit > 0) {
    const perTask = Math.max(1, Math.floor(limit / Math.max(1, Number(settings.maxConcurrentTasks) || 1)));
    args.push('--limit-rate', `${perTask}K`);
  }

  if (task.urlsFile) args.push('-a', task.urlsFile);
  else args.push(task.url);

  return { args, dir, exe, cleanup: cookieCleanup || null };
}

function parseNumber(value) {
  const text = String(value ?? '').trim();
  if (!text || /^(NA|N\/A|None|null)$/i.test(text)) return 0;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

class YtdlpDownloader {
  static async download(ctx) {
    const { task, settings, signal, pauseSignal, onProgress, onOutputPath } = ctx;
    const effectiveCookieMode = task.cookieMode && task.cookieMode !== 'inherit'
      ? task.cookieMode : settings.cookieMode;
    let cookieSource = { kind: 'none', cleanup: null };
    if (!task._noCookie && effectiveCookieMode === 'browser') {
      try {
        const prepared = await prepareCookieSource(settings);
        if (prepared) cookieSource = prepared;
      } catch (_) { /* 回退到 yt-dlp 直接读取浏览器 Cookie */ }
    }
    let prepared;
    try {
      prepared = buildDownloadArgs(ctx, cookieSource);
    } catch (err) {
      // 配置类错误（如 Cookie 文件缺失）无需重试
      err.retryable = false;
      throw err;
    }
    const { args, dir, exe, cleanup: cleanupCookies } = prepared;
    try {
      ensureDir(dir);
    } catch (err) {
      if (cleanupCookies) { try { cleanupCookies(); } catch (_) { /* ignore */ } }
      err.retryable = false;
      throw err;
    }

    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(exe, args, { windowsHide: true });
      } catch (err) {
        if (cleanupCookies) { try { cleanupCookies(); } catch (_) { /* ignore */ } }
        const error = new Error(`无法启动 yt-dlp（${exe}）：${err.message}。请到「设置 → 工具」检查安装状态`);
        error.retryable = false;
        reject(error);
        return;
      }

      let settled = false;
      let stderr = '';
      const stdoutErrors = [];
      const outputs = [];
      let finalPath = '';
      let currentItem = '';
      let rl = null;
      let abortTimer = null;

      const cleanup = () => {
        if (signal) signal.removeEventListener('abort', onCancel);
        if (pauseSignal) pauseSignal.removeEventListener('abort', onPause);
        if (abortTimer) { clearTimeout(abortTimer); abortTimer = null; }
      };
      const finish = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (cleanupCookies) { try { cleanupCookies(); } catch (_) { /* ignore */ } }
        if (rl) { try { rl.close(); } catch (_) { /* ignore */ } }
        if (err) reject(err);
        else resolve();
      };
      // 结束进程树后若 8 秒内仍未退出，直接按取消/暂停收尾，避免任务卡在「正在暂停/取消」
      const abortWith = (err) => {
        killTree(child);
        if (!abortTimer) abortTimer = setTimeout(() => finish(err), 8000);
      };
      const onCancel = () => abortWith(new CancelError());
      const onPause = () => abortWith(new PauseError());
      if (signal) {
        if (signal.aborted) onCancel();
        else signal.addEventListener('abort', onCancel, { once: true });
      }
      if (pauseSignal) {
        if (pauseSignal.aborted) onPause();
        else pauseSignal.addEventListener('abort', onPause, { once: true });
      }

      rl = readline.createInterface({ input: child.stdout.setEncoding('utf8') });
      rl.on('line', (line) => {
        const text = String(line).trim();
        if (!text) return;

        if (text.startsWith(ITEM_PREFIX)) {
          const item = text.slice(ITEM_PREFIX.length).trim();
          if (item && item !== 'NA') currentItem = item;
          return;
        }

        if (text.startsWith(PROG_PREFIX)) {
          const rest = text.slice(PROG_PREFIX.length);
          const parts = rest.split('|');
          const [pctRaw, dlRaw, totalRaw, estRaw, speedRaw, etaRaw] = parts;
          let percent = parseFloat(String(pctRaw).replace('%', '').trim());
          if (!Number.isFinite(percent)) percent = 0;
          let downloaded = parseNumber(dlRaw);
          let total = parseNumber(totalRaw) || parseNumber(estRaw);
          if (downloaded <= 0 && total > 0 && percent > 0) downloaded = (total * percent) / 100;
          if (total <= 0 && downloaded > 0 && percent > 0) total = downloaded / (percent / 100);
          const speed = parseNumber(speedRaw);
          const eta = parseNumber(etaRaw);
          onProgress(downloaded, total, { percent, speed, eta, itemTitle: currentItem });
          return;
        }

        if (text.startsWith(DONE_PREFIX)) {
          const target = text.slice(DONE_PREFIX.length).trim();
          if (target) outputs.push(path.resolve(dir, target));
          return;
        }

        const already = text.match(/^\[download\]\s+(.+?)\s+has already been downloaded/i);
        if (already) {
          const target = already[1].trim();
          finalPath = path.resolve(dir, target);
          return;
        }
        if (/^ERROR:/i.test(text)) {
          if (stdoutErrors.length >= 30) stdoutErrors.shift();
          stdoutErrors.push(text.slice(0, 2000));
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-16000);
      });
      child.on('error', (err) => {
        const error = new Error(`无法启动 yt-dlp（${exe}）：${err.message}。请到「设置 → 工具」检查安装状态`);
        error.retryable = false;
        finish(error);
      });
      child.on('close', (code) => {
        if (rl) { try { rl.close(); } catch (_) { /* ignore */ } }
        if (signal && signal.aborted) return finish(new CancelError());
        if (pauseSignal && pauseSignal.aborted) return finish(new PauseError());

        const unique = Array.from(new Set([...outputs, ...(finalPath ? [finalPath] : [])]))
          .filter((file) => fs.existsSync(file));

        if (code === 0) {
          if (!unique.length) {
            const fallback = finalPath || task.outputPath;
            if (fallback && fs.existsSync(fallback)) unique.push(fallback);
          }
          if (unique.length) onOutputPath(unique, { batch: unique.length > 1 || Boolean(task.urlsFile) });
          return finish();
        }

        const raw = extractErrorRaw(stderr, stdoutErrors.join('\n'));
        const friendly = friendlyError(raw, 'download');
        const error = new Error(friendly.message);
        error.raw = raw;
        error.hint = friendly.hint;
        error.retryable = friendly.retryable;
        return finish(error);
      });
    });
  }
}

module.exports = YtdlpDownloader;
module.exports.buildDownloadArgs = buildDownloadArgs;
