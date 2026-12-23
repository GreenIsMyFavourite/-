'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { killTree, cleanHeaderValue } = require('./utils');
const { friendlyError, extractErrorRaw, fatalError, cleanRaw, isCookieDbLocked, isCookieDecryptFailed, isLoginRequired, canFallbackToDirect } = require('./errors');
const { browserLabel } = require('./browser');
const { createBrowserCookieFile, prepareCookieSource } = require('./browser-cookies');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const SITE_NAMES = {
  youtube: 'YouTube',
  bilibili: '哔哩哔哩',
  douyin: '抖音',
  tiktok: 'TikTok',
  twitter: 'X',
  instagram: 'Instagram',
  facebook: 'Facebook',
  vimeo: 'Vimeo',
  reddit: 'Reddit',
  twitch: 'Twitch',
  soundcloud: 'SoundCloud',
  weibo: '微博',
  xiaohongshu: '小红书',
  youku: '优酷',
  iqiyi: '爱奇艺',
  acfun: 'AcFun',
  dailymotion: 'Dailymotion',
  vk: 'VK',
  pinterest: 'Pinterest',
  threads: 'Threads',
  LinkedIn: 'LinkedIn',
  linkedin: 'LinkedIn',
  ted: 'TED',
  streamable: 'Streamable',
  imgur: 'Imgur',
  bilibili_space: '哔哩哔哩',
  bilibili_bangumi: '哔哩哔哩',
  bilibili_search: '哔哩哔哩',
  youtube_tab: 'YouTube',
  youtube_search: 'YouTube',
  generic: '通用解析',
};

function siteLabel(key) {
  const raw = String(key || '').trim();
  if (!raw) return '网络视频';
  const lower = raw.toLowerCase();
  if (SITE_NAMES[lower]) return SITE_NAMES[lower];
  if (lower.startsWith('bilibili')) return '哔哩哔哩';
  if (lower.startsWith('youtube')) return 'YouTube';
  return raw;
}

function ffmpegLocation(tools) {
  const info = tools && tools.ffmpeg;
  if (!info || !info.ok) return '';
  const target = info.path || '';
  if (!target || !path.isAbsolute(target)) return '';
  return path.dirname(target);
}

// 从 yt-dlp 2025.11.12 起支持 --js-runtimes 指定 JS 运行时位置（YouTube 等站点解析签名需要）
function versionAtLeast(version, min) {
  const parse = (value) => {
    const match = String(value || '').match(/(\d{4})\.(\d{1,2})\.(\d{1,2})/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const a = parse(version);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

// 指定 Deno 位置：优先使用应用内置 / 自定义的 deno，不依赖系统 PATH
function appendJsRuntimeArgs(args, tools) {
  const deno = tools && tools.deno;
  if (!deno || !deno.ok) return;
  const ytdlp = tools && tools.ytdlp;
  if (ytdlp && ytdlp.version && !versionAtLeast(ytdlp.version, '2025.11.12')) return;
  const exe = deno.path || deno.runPath || '';
  if (!exe || !path.isAbsolute(exe)) return;
  args.push('--js-runtimes', `deno:${exe}`);
}

// 追加自定义插件目录（第三方提取器插件，扩展 yt-dlp 尚未支持的站点）
function appendPluginArgs(args, settings) {
  const dir = String((settings && settings.ytdlpPluginDir) || '').trim();
  if (dir && fs.existsSync(dir)) args.push('--plugin-dirs', dir);
  return dir;
}

// overrides.referer / overrides.userAgent：undefined 表示回退到全局设置，null 或 '' 表示不发送
// overrides.proxy：undefined 表示回退到全局设置，null 或 '' 表示强制直连（传空 --proxy 屏蔽环境变量代理）
function appendNetworkArgs(args, settings, cookieMode, overrides = {}) {
  if (overrides.proxy === null || overrides.proxy === '') {
    args.push('--proxy', '');
  } else {
    const proxy = overrides.proxy === undefined ? settings.proxyUrl : overrides.proxy;
    if (proxy) args.push('--proxy', String(proxy).trim());
  }
  const referer = cleanHeaderValue(overrides.referer === undefined ? settings.referer : overrides.referer);
  const userAgent = cleanHeaderValue(overrides.userAgent === undefined ? settings.userAgent : overrides.userAgent);
  if (referer) args.push('--referer', referer);
  if (userAgent) args.push('--user-agent', userAgent);
  if (overrides.cookies === false) return 'none';
  const mode = cookieMode && cookieMode !== 'inherit' ? cookieMode : (settings.cookieMode || 'none');
  if (mode === 'file') {
    const cookieFile = String(settings.cookieFile || '').trim();
    if (!cookieFile || !fs.existsSync(cookieFile)) {
      throw fatalError('已选择 Cookie 文件方式，但文件不存在', '请到「设置 → 网络 → Cookie」重新选择 cookies.txt');
    }
    args.push('--cookies', cookieFile);
  } else if (mode === 'browser') {
    const browser = String(settings.cookieBrowser || '').trim();
    if (!browser) throw fatalError('未选择要读取 Cookie 的浏览器', '请到「设置 → 网络 → Cookie」选择浏览器');
    // overrides.cookieFile：浏览器临时实例导出的 cookies.txt（应用绑定加密时使用）
    const cookieFile = String(overrides.cookieFile || '').trim();
    if (cookieFile && fs.existsSync(cookieFile)) {
      args.push('--cookies', cookieFile);
      return mode;
    }
    // overrides.cookieProfile：浏览器占用 Cookie 数据库时，改为读取句柄复制出来的临时 profile
    const profile = overrides.cookieProfile !== undefined
      ? String(overrides.cookieProfile || '').trim()
      : String(settings.cookieProfile || '').trim();
    args.push('--cookies-from-browser', profile ? `${browser}:${profile}` : browser);
  }
  return mode;
}

function runCapture(exe, args, { timeoutMs = 90000, signal } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true });
    } catch (err) {
      resolve({ ok: false, aborted: false, stdout: '', stderr: '', message: err.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    let aborted = false;
    let timedOut = false;
    const end = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(payload);
    };
    const onAbort = () => {
      aborted = true;
      killTree(child);
      end({ ok: false, aborted: true, stdout, stderr, message: '已取消' });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      aborted = true;
      killTree(child);
      end({ ok: false, aborted: true, timedOut: true, stdout, stderr, message: '解析超时' });
    }, timeoutMs);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 48 * 1024 * 1024) {
        aborted = true;
        killTree(child);
        end({ ok: false, aborted: true, stdout, stderr, message: '解析结果过大' });
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-12000);
    });
    child.on('error', (err) => end({ ok: false, aborted: false, stdout, stderr, message: err.message }));
    child.on('close', (code) => end({
      ok: !aborted && code === 0,
      aborted,
      timedOut,
      code,
      stdout,
      stderr,
      message: code === 0 ? '' : `退出码 ${code}`,
    }));
  });
}

function parseJsonOutput(stdout) {
  const text = cleanRaw(stdout);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return JSON.parse(text.slice(start, end + 1));
}

async function fetchThumbData(thumbUrl, referer, outerSignal) {
  const url = String(thumbUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) return '';
  try {
    const timeout = AbortSignal.timeout(10000);
    const signal = outerSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([outerSignal, timeout])
      : timeout;
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        ...(referer ? { Referer: referer } : {}),
      },
      redirect: 'follow',
      signal,
    });
    if (!res.ok) {
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      return '';
    }
    const length = Number(res.headers.get('content-length')) || 0;
    if (length > 4 * 1024 * 1024) {
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      return '';
    }
    const type = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!/^image\/(?:jpeg|jpg|png|webp|gif|avif|bmp)$/.test(type)) {
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      return '';
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 4 * 1024 * 1024) return '';
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch (_) {
    return '';
  }
}

function pickThumb(info) {
  if (!info) return '';
  if (info.thumbnail) return info.thumbnail;
  const list = Array.isArray(info.thumbnails) ? info.thumbnails : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] && list[i].url) return list[i].url;
  }
  return '';
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function heightOf(format) {
  if (num(format.height)) return Math.round(num(format.height));
  const match = String(format.resolution || '').match(/(\d{3,4})x(\d{3,4})/);
  return match ? Number(match[2]) : 0;
}

function isStoryboard(format) {
  const note = String(format.format_note || '').toLowerCase();
  const ext = String(format.ext || '').toLowerCase();
  return ext === 'mhtml' || note.includes('storyboard') || String(format.protocol || '').includes('mhtml');
}

function isVideo(format) {
  return Boolean(format.vcodec && format.vcodec !== 'none');
}

function isAudio(format) {
  return Boolean(format.acodec && format.acodec !== 'none');
}

function validFormat(format) {
  return Boolean(format && format.format_id && !format.has_drm && !isStoryboard(format));
}

function codecLabel(vcodec) {
  const code = String(vcodec || '').toLowerCase();
  if (!code || code === 'none') return '';
  if (code.startsWith('avc') || code.startsWith('h264')) return 'H.264';
  if (code.startsWith('hev') || code.startsWith('hvc') || code.startsWith('h265')) return 'H.265';
  if (code.startsWith('av01')) return 'AV1';
  if (code.startsWith('vp9') || code.startsWith('vp09')) return 'VP9';
  if (code.startsWith('vp8') || code.startsWith('vp08')) return 'VP8';
  if (code.startsWith('mpeg4')) return 'MPEG-4';
  return '';
}

function sizeOf(format, duration = 0) {
  const exact = num(format.filesize);
  if (exact) return { size: exact, exact: true };
  const approx = num(format.filesize_approx);
  if (approx) return { size: approx, exact: false };
  const tbr = num(format.tbr) || (num(format.vbr) + num(format.abr));
  if (tbr && duration) return { size: (tbr * 1000 / 8) * duration, exact: false };
  return { size: 0, exact: false };
}

function videoScore(format, container) {
  let score = 0;
  if (container === 'mp4') {
    if (format.ext === 'mp4') score += 60;
    const code = String(format.vcodec || '').toLowerCase();
    if (code.startsWith('avc') || code.startsWith('h264')) score += 50;
    else if (code.startsWith('hev') || code.startsWith('hvc') || code.startsWith('h265')) score += 22;
    else if (code.startsWith('av01')) score += 16;
    else if (code.startsWith('vp9') || code.startsWith('vp09')) score += 8;
    if (/mp4a|aac/i.test(String(format.acodec || ''))) score += 12;
  } else {
    score += Math.min(30, num(format.tbr) / 1500);
    if (num(format.fps) >= 50) score += 3;
    if (format.ext === 'mkv') score += 4;
  }
  if (num(format.fps) >= 50) score += 2;
  score += Math.min(8, num(format.tbr) / 2500);
  return score;
}

function audioScore(format, container) {
  let score = 0;
  if (container === 'mp4') {
    if (format.ext === 'm4a') score += 60;
    if (/mp4a|aac/i.test(String(format.acodec || ''))) score += 40;
  }
  score += Math.min(20, num(format.abr) / 20);
  return score;
}

function buildCapSelector(height, container) {
  const h = Number(height) > 0 ? Math.round(Number(height)) : 0;
  const cap = h ? `[height<=${h}]` : '';
  if (container === 'mp4') {
    return `bv*${cap}[ext=mp4]+ba[ext=m4a]/bv*${cap}+ba/b${cap}[ext=mp4]/b${cap}`;
  }
  return `bv*${cap}+ba/b${cap}`;
}

function isSafeSelector(selector) {
  return /^[\w.,:+-]+$/.test(String(selector || ''));
}

function buildPresets(info, container = 'mp4', duration = 0) {
  const formats = (Array.isArray(info.formats) ? info.formats : []).filter(validFormat);
  const videoFormats = formats.filter((format) => isVideo(format) && heightOf(format) > 0);
  const audioOnlyFormats = formats.filter((format) => !isVideo(format) && isAudio(format));
  const heights = Array.from(new Set(videoFormats.map(heightOf))).sort((a, b) => b - a);
  const video = [];

  for (const height of heights.slice(0, 8)) {
    const atHeight = videoFormats.filter((format) => heightOf(format) === height);
    const chosen = atHeight.slice().sort((a, b) => videoScore(b, container) - videoScore(a, container))[0];
    if (!chosen) continue;
    const audio = audioOnlyFormats.slice().sort((a, b) => audioScore(b, container) - audioScore(a, container))[0];
    let selector;
    let needsMerge = false;
    let mergedAudio = null;
    if (isAudio(chosen)) {
      selector = String(chosen.format_id);
    } else if (audio) {
      selector = `${chosen.format_id}+${audio.format_id}`;
      needsMerge = true;
      mergedAudio = audio;
    } else {
      selector = `${chosen.format_id}+ba/bestaudio`;
      needsMerge = true;
    }
    if (!isSafeSelector(selector)) {
      selector = buildCapSelector(height, container);
      mergedAudio = null;
    }
    const vSize = sizeOf(chosen, duration);
    const aSize = mergedAudio ? sizeOf(mergedAudio, duration) : { size: 0, exact: true };
    const size = Math.round(vSize.size + aSize.size);
    const fps = num(chosen.fps);
    const codec = codecLabel(chosen.vcodec);
    const notes = [];
    if (codec) notes.push(codec);
    if (fps >= 50) notes.push(`${Math.round(fps)}fps`);
    if (needsMerge) notes.push('需合并');
    video.push({
      id: `video:${height}`,
      kind: 'video',
      height,
      label: `${height}P`,
      badge: height >= 2160 ? '4K' : (height >= 1440 ? '2K' : ''),
      sublabel: notes.join(' · ') || '视频',
      formatSelector: selector,
      needsMerge,
      size,
      sizeApprox: !(vSize.exact && aSize.exact),
      recommended: video.length === 0 && height === heights[0],
    });
  }

  if (!video.length) {
    const combined = formats.filter((format) => isVideo(format) && isAudio(format));
    const bestCombined = combined.slice().sort((a, b) => sizeOf(b, duration).size - sizeOf(a, duration).size)[0];
    let size = 0;
    if (bestCombined) size = sizeOf(bestCombined, duration).size;
    video.push({
      id: 'video:best',
      kind: 'video',
      height: 0,
      label: '最佳画质',
      badge: '',
      sublabel: '自动选择最佳流',
      formatSelector: buildCapSelector(0, container),
      needsMerge: true,
      size: Math.round(size),
      sizeApprox: true,
      recommended: true,
    });
  }

  const audioBase = audioOnlyFormats.slice().sort((a, b) => audioScore(b, container) - audioScore(a, container))[0];
  const bestAudioSize = audioBase ? sizeOf(audioBase, duration).size : 0;
  const audio = [
    {
      id: 'audio:mp3', kind: 'audio', audioFormat: 'mp3', label: 'MP3', sublabel: '320 kbps · 兼容性最好',
      formatSelector: 'bestaudio/best', size: duration ? Math.round((320000 / 8) * duration) : 0, sizeApprox: true,
    },
    {
      id: 'audio:m4a', kind: 'audio', audioFormat: 'm4a', label: 'M4A', sublabel: '256 kbps · 体积更小',
      formatSelector: 'bestaudio/best', size: duration ? Math.round((256000 / 8) * duration) : 0, sizeApprox: true,
    },
    {
      id: 'audio:flac', kind: 'audio', audioFormat: 'flac', label: 'FLAC', sublabel: '无损压缩',
      formatSelector: 'bestaudio/best', size: bestAudioSize ? Math.round(bestAudioSize * 1.05) : (duration ? Math.round((900000 / 8) * duration) : 0), sizeApprox: true,
    },
    {
      id: 'audio:wav', kind: 'audio', audioFormat: 'wav', label: 'WAV', sublabel: '无损未压缩',
      formatSelector: 'bestaudio/best', size: duration ? Math.round((1411200 / 8) * duration) : 0, sizeApprox: true,
    },
  ];

  return { video, audio, heights };
}

function normalizeInfo(info, { url }) {
  const extractorKey = info.extractor_key || info.extractor || '';
  let entries = [];
  const rawEntries = Array.isArray(info.entries) ? info.entries.filter(Boolean) : [];
  if (info._type === 'playlist' || rawEntries.length) {
    entries = rawEntries.map((entry, index) => {
      const entryUrl = entry.webpage_url || entry.original_url || entry.url || '';
      const absolute = /^https?:\/\//i.test(entryUrl) ? entryUrl : '';
      return {
        index: Number(entry.playlist_index) || index + 1,
        id: entry.id || '',
        title: entry.title || `第 ${index + 1} 个视频`,
        url: absolute,
        duration: num(entry.duration),
        uploader: entry.uploader || entry.channel || info.uploader || info.channel || '',
        extractor: entry.ie_key || (entry.extractor_key || extractorKey),
        thumbnail: pickThumb(entry),
      };
    });
  }

  const isPlaylist = info._type === 'playlist' && entries.length > 0;
  const first = entries[0] || {};
  const base = {
    url,
    id: info.id || first.id || '',
    title: isPlaylist ? (info.title || '播放列表') : (info.title || first.title || '未命名视频'),
    uploader: info.uploader || info.channel || info.creator || first.uploader || '',
    duration: isPlaylist ? 0 : (num(info.duration) || first.duration || 0),
    thumbnail: pickThumb(info) || first.thumbnail || '',
    thumbData: '',
    site: extractorKey,
    siteLabel: siteLabel(extractorKey),
    webpageUrl: info.webpage_url || url,
    isPlaylist,
    entries,
    entryCount: entries.length,
    playlistTotal: num(info.playlist_count) || entries.length,
    truncated: Boolean(isPlaylist && entries.length >= 300),
    presets: [],
    audioPresets: [],
    heights: [],
    maxHeight: 0,
    availableSubtitles: [],
  };

  if (!isPlaylist) {
    const built = buildPresets(info, 'mp4', base.duration);
    base.presets = built.video;
    base.audioPresets = built.audio;
    base.heights = built.heights;
    base.maxHeight = built.heights[0] || 0;
  } else {
    // 列表只提供画质上限选项；不强行读取每个分 P 的完整格式表
    base.presets = [];
    base.audioPresets = [
      { id: 'audio:mp3', kind: 'audio', audioFormat: 'mp3', label: 'MP3', sublabel: '320 kbps · 兼容性最好', formatSelector: 'bestaudio/best', size: 0 },
      { id: 'audio:m4a', kind: 'audio', audioFormat: 'm4a', label: 'M4A', sublabel: '256 kbps · 体积更小', formatSelector: 'bestaudio/best', size: 0 },
    ];
  }

  const subs = info.subtitles || {};
  base.availableSubtitles = Object.keys(subs).slice(0, 20);
  return base;
}

async function analyzeUrl({ url, settings, tools, cookieMode = 'inherit', signal, timeoutMs = 90000, thumbnail = true }) {
  const tool = tools && tools.ytdlp;
  if (!tool || !tool.ok) {
    throw fatalError('未检测到 yt-dlp，无法解析视频', '请先到「设置 → 工具」点击「一键安装 yt-dlp」');
  }
  const exe = tool.runPath || tool.path || 'yt-dlp';
  const buildArgs = (netArgs) => {
    const list = [
      '--ignore-config',
      '--color', 'never',
      // 统一以 UTF-8 输出，避免 Windows 中文环境下 JSON/错误信息按 GBK 输出导致乱码
      '--encoding', 'utf-8',
      '--flat-playlist',
      '--skip-download',
      '--dump-single-json',
      '--playlist-end', '300',
      '--socket-timeout', String(Math.min(60, Math.max(10, Number(settings.timeoutSec) || 30))),
      ...netArgs,
    ];
    // 解析页面阶段不附加自定义 Referer / User-Agent，避免全局防盗链设置干扰站点解析
    appendJsRuntimeArgs(list, tools);
    appendPluginArgs(list, settings);
    list.push(url);
    return list;
  };

  const runOnce = async (list) => {
    try {
      return await runCapture(exe, list, { timeoutMs, signal });
    } catch (err) {
      throw fatalError(`无法启动 yt-dlp：${err.message}`, '请到「设置 → 工具」检查 yt-dlp 路径');
    }
  };

  const browser = String((settings && settings.cookieBrowser) || '').trim();
  const label = browserLabel(browser) || '浏览器';
  const netArgs = [];
  let mode = 'none';
  const cleanups = [];
  const runCleanups = () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn(); } catch (_) { /* ignore */ }
    }
  };
  const applyCookieSource = (targetArgs, source, extra = {}) => {
    targetArgs.length = 0;
    const overrides = { referer: null, userAgent: null, ...extra };
    if (source && source.kind === 'file') overrides.cookieFile = source.cookieFile;
    else if (source && source.kind === 'profile') overrides.cookieProfile = source.profilePath;
    appendNetworkArgs(targetArgs, settings, cookieMode, overrides);
  };
  let cookieSource = null;
  let usedCdpFile = false;
  let usedDirectFallback = false;
  try {
    mode = appendNetworkArgs(netArgs, settings, cookieMode, { referer: null, userAgent: null });
    // 浏览器正在运行并锁住 Cookie 数据库时，直接读取句柄复制品，不关闭浏览器也能携带登录 Cookie；
    // 新版 Chrome / Edge 启用应用绑定加密（v20）时，改为通过浏览器临时实例导出 cookies.txt
    if (mode === 'browser') {
      cookieSource = await prepareCookieSource(settings).catch(() => null);
      if (cookieSource) {
        if (cookieSource.kind === 'file') usedCdpFile = true;
        if (cookieSource.cleanup) cleanups.push(cookieSource.cleanup);
        applyCookieSource(netArgs, cookieSource);
      }
    }
    let res = await runOnce(buildArgs(netArgs));
    let cookieSkipped = false;
    let cookieSkipReason = '';
    if (!res.ok && !res.aborted && mode === 'browser') {
      const firstRaw = extractErrorRaw(res.stderr, res.stdout);
      const lockedFirst = isCookieDbLocked(firstRaw);
      const decryptFirst = isCookieDecryptFailed(firstRaw);
      if (decryptFirst && !usedCdpFile) {
        // yt-dlp 无法解密 Cookie（例如应用绑定加密）：用浏览器临时实例导出 cookies.txt 再试一次
        const fileSource = await createBrowserCookieFile(settings).catch(() => null);
        if (fileSource) {
          usedCdpFile = true;
          cleanups.push(fileSource.cleanup);
          const retryArgs = [];
          applyCookieSource(retryArgs, { kind: 'file', cookieFile: fileSource.file });
          const retryRes = await runOnce(buildArgs(retryArgs));
          if (retryRes.ok && !retryRes.aborted) res = retryRes;
        }
      }
      if (!res.ok && !res.aborted) {
        const retryRaw = extractErrorRaw(res.stderr, res.stdout);
        const stillLocked = lockedFirst || isCookieDbLocked(retryRaw);
        const stillDecrypt = decryptFirst || isCookieDecryptFailed(retryRaw);
        if (stillLocked || stillDecrypt) {
          // 无法通过句柄复制 / 临时实例读取：退回不带 Cookie 重试一次
          const retryNetArgs = [];
          appendNetworkArgs(retryNetArgs, settings, cookieMode, { referer: null, userAgent: null, cookies: false });
          res = await runOnce(buildArgs(retryNetArgs));
          cookieSkipped = true;
          cookieSkipReason = stillDecrypt ? 'decrypt' : 'locked';
        }
      }
    }
    // 经代理解析失败（TLS 被重置等，例如部分代理节点访问哔哩哔哩接口异常）：自动改为直连再试一次
    if (!res.ok && !res.aborted && String(settings.proxyUrl || '').trim()) {
      const directRaw = extractErrorRaw(res.stderr, res.stdout);
      // 超时类不自动改直连，避免在必须走代理的网络里额外等待一轮超时
      if (!isCookieDbLocked(directRaw) && !isCookieDecryptFailed(directRaw)
        && canFallbackToDirect(directRaw) && !/timed out|ETIMEDOUT|timeout/i.test(directRaw)) {
        const directArgs = [];
        if (cookieSkipped) {
          appendNetworkArgs(directArgs, settings, cookieMode, { referer: null, userAgent: null, cookies: false, proxy: null });
        } else {
          applyCookieSource(directArgs, cookieSource, { proxy: null });
        }
        const directRes = await runOnce(buildArgs(directArgs));
        if (!directRes.aborted) {
          res = directRes;
          if (directRes.ok) usedDirectFallback = true;
        }
      }
    }
    if (res.aborted) {
      if (signal && signal.aborted) throw fatalError('解析已取消');
      if (res.timedOut) throw fatalError('解析超时，站点响应过慢', '请检查网络或代理设置后重试');
      throw fatalError('解析已中止');
    }
    if (!res.ok) {
      const raw = extractErrorRaw(res.stderr, res.stdout);
      const friendly = friendlyError(raw, 'analyze');
      const err = new Error(friendly.message);
      err.friendly = friendly;
      err.raw = raw;
      // 浏览器 Cookie 不可用 / 没有该站点登录态，而站点要求登录（如 YouTube 的机器人验证）：
      // 给出针对性提示，主进程会引导打开 OmniGrab 专用登录窗口登录一次
      if (mode === 'browser' && isLoginRequired(raw)) {
        const hint = '请点击「重新解析」，在提示中安装一次「Cookie 桥接扩展」从正在运行的浏览器同步已登录 Cookie（推荐，无需关闭浏览器），或打开「专用登录窗口」登录一次，也可在「设置 → 网络 → Cookie」改用 cookies.txt';
        err.retryable = false;
        if (cookieSkipped) {
          if (cookieSkipReason === 'decrypt') {
            err.code = 'cookie-decrypt-login';
            err.browser = browser;
            err.message = `该内容需要登录 Cookie，但无法自动读取 ${label} 的 Cookie（新版浏览器应用绑定加密或安全限制）`;
            err.hint = hint;
          } else {
            err.code = 'cookie-locked-login';
            err.browser = browser;
            err.message = `该内容需要登录 Cookie，但无法自动读取 ${label} 的 Cookie（浏览器正在运行或读取受限）`;
            err.hint = hint;
          }
        } else {
          const fromDedicated = Boolean(cookieSource && cookieSource.provider === 'login');
          err.code = fromDedicated ? 'cookie-dedicated-expired' : 'cookie-login-required';
          err.browser = browser;
          err.message = fromDedicated
            ? `该内容需要登录 Cookie，但 OmniGrab 专用登录窗口的登录状态无效或已过期（${label}）`
            : `该内容需要登录 Cookie，但当前读取到的 ${label} Cookie 中没有该站点的登录状态`;
          err.hint = hint;
        }
        err.friendly = { message: err.message, hint: err.hint, retryable: false, raw };
      }
      throw err;
    }

    let info;
    try {
      info = parseJsonOutput(res.stdout);
      if (!info) throw new Error('empty output');
    } catch (_) {
      throw fatalError('解析结果无法识别', 'yt-dlp 没有返回有效的视频信息，请更新 yt-dlp 后重试', cleanRaw(res.stdout).slice(-500));
    }
    if (info._type === 'playlist' && (!Array.isArray(info.entries) || !info.entries.filter(Boolean).length)) {
      throw fatalError('播放列表为空或无法读取', '请确认列表可公开访问，或配置浏览器 Cookie 后重试');
    }

    const result = normalizeInfo(info, { url });
    if (cookieSkipped) {
      result.cookieSkipped = true;
      if (cookieSkipReason) result.cookieSkippedReason = cookieSkipReason;
    }
    if (cookieSource || usedCdpFile) result.cookieExtracted = true;
    if (cookieSource && cookieSource.provider) result.cookieProvider = cookieSource.provider;
    if (usedDirectFallback) result.proxyBypassed = true;
    if (thumbnail && result.thumbnail) {
      result.thumbData = await fetchThumbData(result.thumbnail, result.webpageUrl || url, signal);
    }
    return result;
  } finally {
    runCleanups();
  }
}

module.exports = {
  analyzeUrl,
  appendNetworkArgs,
  appendPluginArgs,
  appendJsRuntimeArgs,
  versionAtLeast,
  cleanHeaderValue,
  ffmpegLocation,
  buildCapSelector,
  buildPresets,
  siteLabel,
  runCapture,
  parseJsonOutput,
  fetchThumbData,
};
