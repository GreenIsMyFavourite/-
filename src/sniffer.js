'use strict';

// 网页嗅探：在独立会话中打开内置浏览窗口，监听网络请求抓取页面实际加载的
// 未加密媒体地址（HLS m3u8 / DASH mpd / MP4 / WebM / FLV / 音频直链），
// 记录对应的 Referer、User-Agent 与 Cookie，供内置下载器复用。
// 不解析也不绕过 DRM（Widevine 等）加密流。

const path = require('node:path');
const { BrowserWindow, WebContentsView, session } = require('electron');
const { uid, formatBytes, sanitizeFilename } = require('./core/utils');
const { PAGE_TITLE_EXTRACT_SCRIPT, pickPageTitle } = require('./core/page-title');

const PARTITION = 'persist:sniffer';
const TITLEBAR_HEIGHT = 44;
const TOOLBAR_HEIGHT = 56;
const MAX_ITEMS = 300;
const MAX_PENDING = 600;

const SEGMENT_EXT = new Set(['ts', 'm4s', 'm4f', 'm4i', 'aac', 'key', 'cmfv', 'cmfa', 'vtt', 'srt', 'jpg', 'jpeg', 'png', 'gif', 'webp']);
const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'flv', 'avi', 'ogv', '3gp', 'wmv', 'mpeg', 'mpg'];
const AUDIO_EXT = ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus'];
const EXT_LABEL = {
  mp4: 'MP4', m4v: 'M4V', webm: 'WEBM', mkv: 'MKV', mov: 'MOV', flv: 'FLV', avi: 'AVI', ogv: 'OGV',
  '3gp': '3GP', wmv: 'WMV', mpeg: 'MPEG', mpg: 'MPG', mp3: 'MP3', m4a: 'M4A', flac: 'FLAC', wav: 'WAV', ogg: 'OGG', opus: 'OPUS',
};
const GENERIC_STEMS = new Set([
  'index', 'master', 'playlist', 'manifest', 'media', 'video', 'stream', 'chunklist', 'output',
  'prog_index', 'main', 'file', 'watch', 'play', 'source', 'src', 'default', 'hd', 'sd', 'hls', 'dash',
]);

function urlExt(rawUrl) {
  try {
    const base = new URL(rawUrl).pathname.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  } catch (_) {
    return '';
  }
}

function hostOf(rawUrl) {
  try { return new URL(rawUrl).host; } catch (_) { return ''; }
}

function safePathname(rawUrl) {
  try { return new URL(rawUrl).pathname || ''; } catch (_) { return ''; }
}

function headerValue(headers, name) {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() !== target) continue;
    if (Array.isArray(value)) return value.join(', ');
    return String(value ?? '');
  }
  return '';
}

function kindForUrlExt(ext) {
  if (ext === 'm3u8') return 'hls';
  if (ext === 'mpd') return 'dash';
  if (VIDEO_EXT.includes(ext) || AUDIO_EXT.includes(ext)) return 'http';
  return '';
}

function classify(url, contentType, resourceType) {
  const ext = urlExt(url);
  if (SEGMENT_EXT.has(ext)) return null;
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  let kind = kindForUrlExt(ext);
  if (!kind) {
    if (ct.includes('mpegurl')) kind = 'hls';
    else if (ct.includes('dash+xml')) kind = 'dash';
    else if (ct.startsWith('video/')) kind = 'http';
    else if (ct.startsWith('audio/')) {
      // DASH / HLS 的音频分片多为 XHR 拉取的 audio/mp4，避免误抓；媒体元素直接播放的音频流才记录
      if (resourceType === 'media') kind = 'http';
    }
  }
  if (!kind) return null;
  return { kind, ext, label: labelFor(kind, ext, ct) };
}

function labelFor(kind, ext, contentType) {
  if (kind === 'hls') return 'HLS';
  if (kind === 'dash') return 'DASH';
  if (EXT_LABEL[ext]) return EXT_LABEL[ext];
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('webm')) return 'WEBM';
  if (ct.includes('quicktime')) return 'MOV';
  if (ct.includes('matroska')) return 'MKV';
  if (ct.includes('x-flv')) return 'FLV';
  if (ct.includes('mp4')) return 'MP4';
  if (ct.includes('x-mpeg')) return 'MPEG';
  if (ct.includes('aac')) return 'AAC';
  if (ct.startsWith('audio/')) return 'AUDIO';
  return 'VIDEO';
}

function extFromContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('webm')) return 'webm';
  if (ct.includes('quicktime')) return 'mov';
  if (ct.includes('matroska')) return 'mkv';
  if (ct.includes('x-flv')) return 'flv';
  if (ct.includes('mp4')) return 'mp4';
  if (ct.includes('mpegurl')) return 'm3u8';
  if (ct.includes('dash+xml')) return 'mpd';
  if (ct.includes('mpeg')) return 'mp3';
  if (ct.includes('ogg')) return 'ogg';
  if (ct.includes('wav')) return 'wav';
  if (ct.includes('flac')) return 'flac';
  return '';
}

function normalizeUrl(input) {
  let text = String(input || '').trim();
  if (!text) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(text)) {
      text = `http://${text}`;
    } else if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text)) {
      text = `https://${text}`;
    } else {
      return '';
    }
  }
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch (_) {
    return '';
  }
}

// 比较是否为同一页面（忽略 #hash 锚点变化，避免页内跳转误清空列表）
function pageKey(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) return '';
  try {
    const parsed = new URL(text);
    parsed.hash = '';
    return parsed.toString();
  } catch (_) {
    const hash = text.indexOf('#');
    return hash >= 0 ? text.slice(0, hash) : text;
  }
}

function buildChromeUserAgent() {
  const chrome = String(process.versions.chrome || '138.0.0.0');
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function suggestBaseName(item) {
  const p = safePathname(item.url);
  let seg = p.split('/').pop() || '';
  try { seg = decodeURIComponent(seg); } catch (_) { /* keep raw */ }
  const dot = seg.lastIndexOf('.');
  const stem = (dot > 0 ? seg.slice(0, dot) : seg).trim();
  const generic = !stem || GENERIC_STEMS.has(stem.toLowerCase()) || /^\d+$/.test(stem) || stem.length < 3;
  const title = normalizeTitle(item.pageTitle);
  if (item.kind !== 'http' || generic) {
    if (title) return title;
    if (stem && !generic) return stem;
    return item.host || 'video';
  }
  return stem || title || item.host || 'video';
}

function normalizeTitle(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

const MAX_FILENAME_LEN = 180;
// 预留编号后缀空间，例如 " (100)"
const SUFFIX_RESERVE = 8;

// 主视频标题 → 合法的文件名主体（去掉 Windows 不允许的字符与末尾的点/空格，控制长度）
function safeStem(raw, ext = '') {
  let stem = sanitizeFilename(normalizeTitle(raw), 'video');
  stem = stem.replace(/[. ]+$/g, '').trim();
  if (!stem) stem = 'video';
  const extLen = ext ? ext.length + 1 : 0;
  const budget = Math.max(24, MAX_FILENAME_LEN - extLen - SUFFIX_RESERVE);
  if (stem.length > budget) {
    stem = stem.slice(0, budget).replace(/[. ]+$/g, '').trim();
  }
  return stem || 'video';
}

// 同一标题下载多个视频时按 taken 去重追加 (2)、(3)… 后缀（大小写不敏感）
function claimFilename(stem, ext, taken) {
  const extPart = ext ? `.${ext}` : '';
  const used = taken instanceof Set ? taken : new Set();
  let candidate = `${stem}${extPart}`;
  let index = 1;
  while (used.has(candidate.toLowerCase())) {
    index += 1;
    candidate = `${stem} (${index})${extPart}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

class Sniffer {
  constructor(options = {}) {
    this.appRoot = options.appRoot || process.cwd();
    this.broadcast = options.broadcast || (() => {});
    this.onFocusMain = options.onFocusMain || (() => {});
    this.getTheme = options.getTheme || (() => 'dark');
    this.getProxy = options.getProxy || (() => '');
    this.log = options.log || (() => {});

    this.window = null;
    this.view = null;
    this.ses = null;
    this._attached = false;
    this._pending = new Map();
    this._navId = 0;
    this._itemsTimer = null;
    this._titleTimer = null;
    this._titleLateTimer = null;
    this._titleToken = 0;
    this._proxyPromise = null;
    this._appliedProxy = null;

    this.items = [];
    this.byUrl = new Map();

    this.hasPage = false;
    this.loading = false;
    this.pageUrl = '';
    this.pageTitle = '';
    this.canGoBack = false;
    this.canGoForward = false;
    this.error = '';
  }

  /* ===================== 会话与请求监听 ===================== */
  getSession() {
    if (this.ses) return this.ses;
    const ses = session.fromPartition(PARTITION);
    try { ses.setUserAgent(buildChromeUserAgent()); } catch (_) { /* ignore */ }
    const allow = new Set(['fullscreen', 'clipboard-sanitized-write']);
    try {
      ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allow.has(permission)));
      ses.setPermissionCheckHandler((_wc, permission) => allow.has(permission));
    } catch (_) { /* ignore */ }
    ses.on('will-download', (event) => {
      // 嗅探窗口只负责浏览与抓流，避免误触发本地下载
      event.preventDefault();
    });
    if (!this._attached) {
      this._attached = true;
      this._attachWebRequest(ses);
    }
    this.ses = ses;
    this._appliedProxy = null;
    this.applyProxy();
    return ses;
  }

  // 嗅探窗口的代理与应用设置保持一致；未配置代理时跟随系统
  applyProxy() {
    if (!this.ses) return Promise.resolve();
    const proxy = String(this.getProxy() || '').trim();
    if (proxy === this._appliedProxy) return this._proxyPromise || Promise.resolve();
    this._appliedProxy = proxy;
    this._proxyPromise = (async () => {
      try {
        if (/^(https?|socks5?):\/\//i.test(proxy)) {
          await this.ses.setProxy({ proxyRules: proxy });
        } else {
          await this.ses.setProxy({ mode: 'system' });
        }
      } catch (err) {
        this.log('WARN', `嗅探窗口代理设置失败（${proxy || '系统代理'}）：${err.message}`);
      }
    })();
    return this._proxyPromise;
  }

  _attachWebRequest(ses) {
    const filter = { urls: ['http://*/*', 'https://*/*'] };

    ses.webRequest.onBeforeRequest(filter, (details, callback) => {
      callback({});
      try {
        if (details.method !== 'GET' || !/^https?:\/\//i.test(details.url)) return;
        const ext = urlExt(details.url);
        const pending = {
          url: details.url,
          referer: details.referer || '',
          resourceType: details.resourceType || '',
          ext,
          ua: '',
          at: Date.now(),
          navId: this._navId,
        };
        this._pending.set(details.id, pending);
        if (this._pending.size > MAX_PENDING) {
          const oldest = this._pending.keys().next().value;
          this._pending.delete(oldest);
        }
        const kind = kindForUrlExt(ext);
        if (kind) {
          this._commit({
            url: details.url,
            kind,
            ext,
            label: labelFor(kind, ext, ''),
            contentType: '',
            size: 0,
            referer: pending.referer,
            resourceType: pending.resourceType,
            ua: '',
          });
        }
      } catch (err) {
        this.log('WARN', `嗅探处理请求失败：${err.message}`);
      }
    });

    ses.webRequest.onSendHeaders(filter, (details) => {
      const pending = this._pending.get(details.id);
      if (!pending) return;
      const ua = headerValue(details.requestHeaders, 'user-agent');
      if (ua) pending.ua = ua;
      const ref = headerValue(details.requestHeaders, 'referer');
      if (ref) pending.referer = ref;
    });

    ses.webRequest.onHeadersReceived(filter, (details, callback) => {
      callback({});
      try {
        if (details.statusCode < 200 || details.statusCode >= 400) return;
        const pending = this._pending.get(details.id);
        // 页面已跳转：丢弃上一页面发出的、延迟返回的响应，避免旧页面视频混入新页面列表
        if (pending && pending.navId !== undefined && pending.navId !== this._navId) return;
        const meta = pending || {
          url: details.url, referer: details.referer || '', resourceType: details.resourceType || '',
          ext: urlExt(details.url), ua: '',
        };
        const contentType = headerValue(details.responseHeaders, 'content-type');
        const size = Number(headerValue(details.responseHeaders, 'content-length')) || 0;
        const info = classify(details.url, contentType, meta.resourceType);
        if (!info) return;
        this._commit({
          url: details.url,
          kind: info.kind,
          ext: info.ext,
          label: info.label,
          contentType,
          size,
          referer: meta.referer,
          resourceType: meta.resourceType,
          ua: meta.ua,
        });
      } catch (err) {
        this.log('WARN', `嗅探响应处理失败：${err.message}`);
      }
    });

    const cleanup = (details) => { this._pending.delete(details.id); };
    ses.webRequest.onCompleted(filter, (details) => { cleanup(details); });
    ses.webRequest.onErrorOccurred((details) => { cleanup(details); });
  }

  /* ===================== 捕获条目 ===================== */
  _commit(data) {
    if (!data || !data.url) return;
    const url = data.url;
    const existing = this.byUrl.get(url);
    if (existing) {
      let changed = false;
      if (data.contentType && existing.contentType !== data.contentType) {
        existing.contentType = data.contentType;
        changed = true;
      }
      const label = labelFor(existing.kind, existing.ext, existing.contentType);
      if (label && existing.label !== label) { existing.label = label; changed = true; }
      if (data.size > 0 && existing.size !== data.size) { existing.size = data.size; changed = true; }
      const ref = data.referer || this.pageUrl || '';
      if (ref && !existing.referer) { existing.referer = ref; changed = true; }
      if (this.pageTitle && (!existing.pageUrl || existing.pageUrl === this.pageUrl) && existing.pageTitle !== this.pageTitle) {
        existing.pageTitle = this.pageTitle;
        changed = true;
      }
      if (data.ua && !existing.ua) { existing.ua = data.ua; changed = true; }
      if (changed) this._scheduleItems();
      return existing;
    }

    const item = {
      id: uid(),
      url,
      kind: data.kind,
      ext: data.ext || '',
      label: data.label || labelFor(data.kind, data.ext || '', data.contentType || ''),
      contentType: data.contentType || '',
      size: Number(data.size) || 0,
      referer: data.referer || this.pageUrl || '',
      pageUrl: this.pageUrl || '',
      pageTitle: this.pageTitle || '',
      ua: data.ua || '',
      host: hostOf(url),
      resourceType: data.resourceType || '',
      capturedAt: Date.now(),
      cookieHeader: '',
      hasCookies: false,
    };
    this.items.unshift(item);
    this.byUrl.set(url, item);
    if (this.items.length > MAX_ITEMS) {
      const removed = this.items.splice(MAX_ITEMS);
      removed.forEach((old) => this.byUrl.delete(old.url));
    }
    this._refreshCookies(item);
    this._scheduleItems();
    return item;
  }

  _refreshCookies(item) {
    let ses;
    try { ses = this.getSession(); } catch (_) { return; }
    ses.cookies.get({ url: item.url }).then((list) => {
      if (!list) return;
      const header = list.map((c) => `${c.name}=${c.value}`).join('; ').slice(0, 8192);
      const has = list.length > 0;
      if (header !== item.cookieHeader || has !== item.hasCookies) {
        item.cookieHeader = header;
        item.hasCookies = has;
        this._scheduleItems();
      }
    }).catch(() => { /* ignore */ });
  }

  async _cookieHeaderFor(url) {
    try {
      const ses = this.getSession();
      const list = await ses.cookies.get({ url });
      return (list || []).map((c) => `${c.name}=${c.value}`).join('; ').slice(0, 8192);
    } catch (_) {
      return '';
    }
  }

  publicItem(item) {
    let file = '';
    try {
      const base = new URL(item.url).pathname.split('/').pop() || '';
      file = decodeURIComponent(base);
    } catch (_) { /* ignore */ }
    return {
      id: item.id,
      url: item.url,
      kind: item.kind,
      ext: item.ext,
      label: item.label,
      contentType: item.contentType,
      size: item.size,
      referer: item.referer || item.pageUrl || '',
      pageUrl: item.pageUrl,
      pageTitle: item.pageTitle,
      host: item.host,
      file,
      resourceType: item.resourceType,
      capturedAt: item.capturedAt,
      hasCookies: item.hasCookies,
    };
  }

  publicItems() {
    return this.items.map((item) => this.publicItem(item));
  }

  _scheduleItems() {
    if (this._itemsTimer) return;
    this._itemsTimer = setTimeout(() => {
      this._itemsTimer = null;
      this.broadcast('sniff:items', this.publicItems());
      this.emitState();
    }, 150);
  }

  /* ===================== 页面主视频标题提取 ===================== */
  _clearTitleTimers() {
    if (this._titleTimer) { clearTimeout(this._titleTimer); this._titleTimer = null; }
    if (this._titleLateTimer) { clearTimeout(this._titleLateTimer); this._titleLateTimer = null; }
  }

  // 页面加载 / 标题变化后提取一次主标题，并延迟补抓一次（等待 SPA 异步渲染标题）
  _scheduleTitleExtract(delay = 350) {
    if (!this.view || !this.window || this.window.isDestroyed()) return;
    const url = this.pageUrl;
    if (!url) return;
    this._clearTitleTimers();
    this._titleTimer = setTimeout(() => {
      this._titleTimer = null;
      this._extractTitleFromPage(url);
    }, delay);
    if (delay <= 400) {
      this._titleLateTimer = setTimeout(() => {
        this._titleLateTimer = null;
        if (this.pageUrl === url) this._extractTitleFromPage(url);
      }, 1800);
    }
  }

  async _extractTitleFromPage(url) {
    const view = this.view;
    const wc = view && view.webContents;
    if (!wc || wc.isDestroyed()) return;
    const token = ++this._titleToken;
    let data = null;
    try {
      data = await wc.executeJavaScript(PAGE_TITLE_EXTRACT_SCRIPT, false);
    } catch (_) {
      return; // 页面跳转 / 销毁时脚本可能被拒绝
    }
    if (token !== this._titleToken) return; // 已有更新的一次提取
    if (!this.window || this.window.isDestroyed() || this.view !== view) return;
    if (this.pageUrl !== url) return;
    const title = pickPageTitle(data, { host: hostOf(url) });
    if (title === this.pageTitle) return;
    this.pageTitle = title;
    this._updateWindowTitle();
    this._backfillPageMeta();
    this.emitState();
  }

  // 页面标题 / 地址就绪后，补齐同一页面早期捕获条目的页面信息与 Referer
  _backfillPageMeta() {
    const pageUrl = this.pageUrl || '';
    const title = this.pageTitle || '';
    if (!pageUrl && !title) return;
    let changed = false;
    for (const item of this.items) {
      if (!item.pageUrl && pageUrl) { item.pageUrl = pageUrl; changed = true; }
      // 当前页面的条目标题跟随页面标题更新（例如标题从占位文本变为实际视频标题）
      if (title && (!pageUrl || item.pageUrl === pageUrl) && item.pageTitle !== title) {
        item.pageTitle = title;
        changed = true;
      }
      if (!item.referer && item.pageUrl) { item.referer = item.pageUrl; changed = true; }
    }
    if (changed) this._scheduleItems();
  }

  removeItem(id) {
    const item = this.items.find((it) => it.id === id);
    if (!item) return;
    this.byUrl.delete(item.url);
    this.items = this.items.filter((it) => it.id !== id);
    this._scheduleItems();
  }

  clearItems() {
    this.items = [];
    this.byUrl.clear();
    this._scheduleItems();
  }

  // 主框架导航到新页面：清空上一页面的条目与在途请求，让列表只展示当前页面嗅探到的视频
  _beginNavigation(nextUrl) {
    const nextKey = pageKey(nextUrl);
    const changed = nextKey !== pageKey(this.pageUrl);
    this._navId += 1;
    this._pending.clear();
    this._clearTitleTimers();
    this._titleToken += 1;
    if (changed) {
      if (this.items.length || this.byUrl.size) {
        this.items = [];
        this.byUrl.clear();
        this._scheduleItems();
      }
      this.pageUrl = String(nextUrl || '').trim();
      this.pageTitle = '';
      this._updateWindowTitle();
    }
    return changed;
  }

  /* ===================== 浏览窗口 ===================== */
  async open(rawUrl) {
    const target = rawUrl ? normalizeUrl(rawUrl) : '';
    const existing = this.window && !this.window.isDestroyed();
    if (!existing) this._createWindow();
    try { await this.applyProxy(); } catch (_) { /* ignore */ }
    if (existing) {
      if (this.window.isMinimized()) this.window.restore();
      this.window.show();
      this.window.focus();
      if (target) this.navigate('go', target);
      else if (rawUrl) this._setError('请输入有效的网址（以 http:// 或 https:// 开头）');
      return this.snapshot();
    }
    if (target) this.navigate('go', target);
    else if (rawUrl) this._setError('请输入有效的网址（以 http:// 或 https:// 开头）');
    return this.snapshot();
  }

  _createWindow() {
    const theme = this.getTheme();
    const light = theme === 'light';
    this.window = new BrowserWindow({
      width: 1220,
      height: 860,
      minWidth: 900,
      minHeight: 600,
      title: '网页嗅探 · 万能抓取',
      icon: path.join(this.appRoot, 'build', 'icon.ico'),
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#0c0b0a', symbolColor: '#efe6d6', height: TITLEBAR_HEIGHT },
      backgroundColor: '#0c0b0a',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(this.appRoot, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
      },
    });
    this.window.setMenuBarVisibility(false);
    this.window.loadFile(path.join(this.appRoot, 'renderer', 'sniffer.html'));
    this.window.webContents.once('did-finish-load', () => {
      this._emitAll();
      if (!this.hasPage) this.sendToWindow('sniff:focus-address', null);
    });

    const view = new WebContentsView({
      webPreferences: {
        session: this.getSession(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    try {
      if (typeof view.setBackgroundColor === 'function') view.setBackgroundColor(light ? '#f3ede2' : '#100f0d');
    } catch (_) { /* ignore */ }
    this.view = view;
    this.window.contentView.addChildView(view);

    this._layout();
    const relayout = () => { this._layout(); };
    this.window.on('resize', relayout);
    this.window.on('maximize', relayout);
    this.window.on('unmaximize', relayout);
    this.window.on('enter-full-screen', relayout);
    this.window.on('leave-full-screen', relayout);
    this.window.on('closed', () => {
      this._detachView();
      this.window = null;
      this.emitState();
    });

    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) this.navigate('go', url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, nextUrl) => {
      if (!/^https?:\/\//i.test(nextUrl)) event.preventDefault();
    });
    wc.on('did-start-loading', () => {
      this.loading = true;
      this.emitState();
    });
    wc.on('did-stop-loading', () => {
      this.loading = false;
      this.syncNav();
      this._scheduleTitleExtract(350);
      this.emitState();
    });
    wc.on('dom-ready', () => {
      this._scheduleTitleExtract(400);
    });
    wc.on('did-start-navigation', (_event, nextUrl, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return;
      // 新页面开始加载：作废旧标题与待执行提取；跳转到不同页面时清空上一页的嗅探条目
      this._beginNavigation(nextUrl);
      if (this.error) this.error = '';
      this.emitState();
    });
    wc.on('did-navigate', (_event, nextUrl) => {
      if (pageKey(nextUrl) !== pageKey(this.pageUrl)) this._beginNavigation(nextUrl);
      this.pageUrl = nextUrl;
      this.pageTitle = this.pageTitle || '';
      this.syncNav();
      this._updateWindowTitle();
      this._backfillPageMeta();
      this._scheduleTitleExtract(400);
      this.emitState();
    });
    wc.on('did-navigate-in-page', (_event, nextUrl, isMainFrame) => {
      if (!isMainFrame) return;
      if (pageKey(nextUrl) !== pageKey(this.pageUrl)) {
        // 单页应用路由切换：同样按新页面刷新列表
        this._beginNavigation(nextUrl);
        this.pageUrl = nextUrl;
        this._scheduleItems();
      } else {
        this.pageUrl = nextUrl;
      }
      this.syncNav();
      this._scheduleTitleExtract(400);
      this._backfillPageMeta();
      this.emitState();
    });
    wc.on('page-title-updated', () => {
      // document.title 只作为候选之一，统一走页面内标题提取与清洗
      this._scheduleTitleExtract(250);
    });
    wc.on('did-finish-load', () => {
      this._scheduleTitleExtract(250);
    });
    wc.on('did-fail-load', (_event, code, desc, _validatedURL, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3 = ERR_ABORTED（用户中断或重定向）
      this.loading = false;
      this.error = `页面加载失败：${desc || '未知错误'}（${code}）`;
      this.emitState();
    });
    wc.on('render-process-gone', (_event, details) => {
      this.loading = false;
      this.error = `页面渲染进程异常退出：${(details && details.reason) || '未知原因'}`;
      this.hasPage = false;
      this._layout();
      this.emitState();
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = String(input.key || '');
      const ctrl = input.control || input.meta;
      if (ctrl && key.toLowerCase() === 'l') {
        event.preventDefault();
        this.sendToWindow('sniff:focus-address', null);
      } else if (input.alt && key === 'ArrowLeft') {
        event.preventDefault();
        this.navigate('back');
      } else if (input.alt && key === 'ArrowRight') {
        event.preventDefault();
        this.navigate('forward');
      } else if (key === 'F5' || (ctrl && key.toLowerCase() === 'r')) {
        event.preventDefault();
        this.navigate('reload');
      }
    });
  }

  _detachView() {
    this._clearTitleTimers();
    this._titleToken += 1;
    this._navId += 1;
    const view = this.view;
    this.view = null;
    this._pending.clear();
    this.loading = false;
    this.hasPage = false;
    this.canGoBack = false;
    this.canGoForward = false;
    this.pageUrl = '';
    this.pageTitle = '';
    this.error = '';
    if (view) {
      try {
        if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
      } catch (_) { /* ignore */ }
    }
  }

  _layout() {
    if (!this.window || this.window.isDestroyed() || !this.view) return;
    let width = 0;
    let height = 0;
    try {
      [width, height] = this.window.getContentSize();
    } catch (_) { return; }
    const bodyHeight = this.hasPage ? Math.max(0, height - TITLEBAR_HEIGHT - TOOLBAR_HEIGHT) : 0;
    try {
      this.view.setBounds({ x: 0, y: TITLEBAR_HEIGHT + TOOLBAR_HEIGHT, width: Math.max(0, width), height: bodyHeight });
    } catch (_) { /* ignore */ }
  }

  _updateWindowTitle() {
    if (!this.window || this.window.isDestroyed()) return;
    try {
      this.window.setTitle(this.pageTitle ? `${this.pageTitle} · 网页嗅探` : '网页嗅探 · 万能抓取');
    } catch (_) { /* ignore */ }
  }

  _setError(message) {
    this.error = message || '';
    this.emitState();
  }

  isChromeSender(sender) {
    return Boolean(this.window && !this.window.isDestroyed() && sender === this.window.webContents);
  }

  sendToWindow(channel, payload) {
    if (!this.window || this.window.isDestroyed()) return;
    try {
      if (!this.window.webContents.isDestroyed()) this.window.webContents.send(channel, payload);
    } catch (_) { /* ignore */ }
  }

  syncNav() {
    if (!this.view || this.view.webContents.isDestroyed()) {
      this.canGoBack = false;
      this.canGoForward = false;
      return;
    }
    try {
      const nav = this.view.webContents.navigationHistory;
      this.canGoBack = Boolean(nav && nav.canGoBack());
      this.canGoForward = Boolean(nav && nav.canGoForward());
    } catch (_) {
      this.canGoBack = false;
      this.canGoForward = false;
    }
  }

  navigate(action, value) {
    if (!this.window || this.window.isDestroyed() || !this.view || this.view.webContents.isDestroyed()) {
      return this.snapshot();
    }
    const wc = this.view.webContents;
    if (action === 'go') {
      const url = normalizeUrl(value);
      if (!url) {
        this._setError('请输入有效的网址（以 http:// 或 https:// 开头）');
        return this.snapshot();
      }
      this.error = '';
      this.hasPage = true;
      // 主动打开新地址：清空上一页面的嗅探条目，新页面加载后只展示本次捕获的结果
      this._navId += 1;
      this._pending.clear();
      if (this.items.length || this.byUrl.size) {
        this.items = [];
        this.byUrl.clear();
        this._scheduleItems();
      }
      this.pageUrl = url;
      this.pageTitle = '';
      this._clearTitleTimers();
      this._titleToken += 1;
      this.loading = true;
      this.canGoBack = false;
      this.canGoForward = false;
      this._layout();
      this.log('INFO', `嗅探窗口打开：${url}`);
      wc.loadURL(url).catch(() => { /* did-fail-load 会给出错误 */ });
      this.emitState();
      return this.snapshot();
    }
    if (action === 'back') {
      const nav = wc.navigationHistory;
      if (nav && nav.canGoBack()) nav.goBack();
    } else if (action === 'forward') {
      const nav = wc.navigationHistory;
      if (nav && nav.canGoForward()) nav.goForward();
    } else if (action === 'reload') {
      if (this.pageUrl) wc.reload();
    } else if (action === 'stop') {
      wc.stop();
    }
    this.syncNav();
    this.emitState();
    return this.snapshot();
  }

  close() {
    if (this.window && !this.window.isDestroyed()) {
      const win = this.window;
      this.window = null;
      try { win.close(); } catch (_) { /* ignore */ }
    }
    this._detachView();
    this.emitState();
  }

  snapshot() {
    const open = Boolean(this.window && !this.window.isDestroyed());
    return {
      open,
      hasPage: this.hasPage && open,
      loading: open ? this.loading : false,
      url: open ? this.pageUrl : '',
      pageUrl: open ? this.pageUrl : '',
      pageTitle: open ? this.pageTitle : '',
      canGoBack: open ? this.canGoBack : false,
      canGoForward: open ? this.canGoForward : false,
      error: this.error || '',
      theme: this.getTheme(),
      itemCount: this.items.length,
    };
  }

  emitState() {
    const state = this.snapshot();
    this.broadcast('sniff:state', state);
    return state;
  }

  _emitAll() {
    // 嗅探窗口只需状态（条目数量在 itemCount 中），完整条目列表由主窗口按需拉取
    this.sendToWindow('sniff:state', this.snapshot());
  }

  /* ===================== 生成下载任务 ===================== */
  async prepareTasks(ids, dir, options = {}) {
    const wanted = (Array.isArray(ids) ? ids : []).filter(Boolean);
    const list = wanted
      .map((id) => this.items.find((item) => item.id === id))
      .filter(Boolean);
    if (!list.length) throw new Error('请先选择要下载的媒体');

    // 已存在的重名文件：目标目录中已有文件、已有任务文件名（由主进程传入）
    const taken = new Set();
    for (const name of (options.usedNames || [])) {
      const key = String(name || '').trim().toLowerCase();
      if (key) taken.add(key);
    }

    const inputs = [];
    for (const item of list) {
      const type = item.kind === 'hls' ? 'hls' : (item.kind === 'dash' ? 'dash' : 'http');
      const ext = type === 'http'
        ? (urlExt(item.url) || extFromContentType(item.contentType) || '')
        : 'mp4';
      // 所有嗅探下载统一使用页面的主视频标题命名；同页多个视频依次追加 (2)、(3)… 防止覆盖
      const currentTitle = this.pageTitle && (!item.pageUrl || item.pageUrl === this.pageUrl) ? this.pageTitle : '';
      const pageTitle = normalizeTitle(currentTitle || item.pageTitle);
      const stem = safeStem(pageTitle || suggestBaseName(item), ext);
      const filename = claimFilename(stem, ext, taken);
      const cookieHeader = (await this._cookieHeaderFor(item.url)) || item.cookieHeader || '';
      const sizeNote = item.kind === 'http' && item.size > 0 ? ` · 约 ${formatBytes(item.size)}` : '';
      let sessionUa = '';
      try { sessionUa = this.getSession().getUserAgent(); } catch (_) { /* ignore */ }
      inputs.push({
        url: item.url,
        type,
        dir: String(dir || '').trim(),
        title: pageTitle || stem,
        site: 'sniff',
        siteLabel: `网页嗅探 · ${item.host || hostOf(item.url)}`,
        formatLabel: `网页嗅探 ${item.label}${sizeNote}`,
        filename,
        referer: item.referer || item.pageUrl || '',
        userAgent: item.ua || sessionUa || '',
        cookieHeader,
        cookieMode: 'none',
        embedMetadata: false,
        webpageUrl: item.pageUrl || '',
      });
    }
    return inputs;
  }
}

module.exports = {
  Sniffer, normalizeUrl, classify, labelFor,
  normalizeTitle, safeStem, claimFilename,
};
