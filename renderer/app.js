'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const bridge = window.api;

/* ===================== 图标 ===================== */
const ICONS = {
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M9 5.5v13"/><path d="M15 5.5v13"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 5.2v13.6L18.5 12z"/></svg>',
  cancel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M6.5 6.5l11 11"/><path d="M17.5 6.5l-11 11"/></svg>',
  retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 11v6"/><path d="m9.5 14.5 2.5 2.5 2.5-2.5"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="m6.5 7 .8 12a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8l.8-12"/><path d="M10 11v5"/><path d="M14 11v5"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="m8 10.5 4 4 4-4"/><path d="M5 19h14"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.88 5"/><path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13.12 19"/></svg>',
  warn: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
  video: '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>',
  clock: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  layers: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 4 9 5-9 5-9-5z"/><path d="m3 14 9 5 9-5"/></svg>',
  globe: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>',
};

/* ===================== 常量与状态 ===================== */
const STATUS_TEXT = {
  queued: '排队中',
  downloading: '下载中',
  pausing: '正在暂停…',
  paused: '已暂停',
  completed: '已完成',
  error: '失败',
  canceled: '已取消',
};

const CAP_OPTIONS = [
  { value: 'best', label: '最佳画质', badge: '', sub: '自动选择最佳清晰度' },
  { value: '2160', label: '2160P', badge: '4K', sub: '最高 4K' },
  { value: '1440', label: '1440P', badge: '2K', sub: '最高 2K' },
  { value: '1080', label: '1080P', badge: '', sub: '全高清' },
  { value: '720', label: '720P', badge: '', sub: '高清' },
  { value: '480', label: '480P', badge: '', sub: '标清' },
  { value: '360', label: '360P', badge: '', sub: '流畅' },
];

const state = {
  page: 'home',
  tasks: [],
  history: [],
  settings: {},
  tools: {},
  version: '2.9.5',
  theme: 'dark',
  pendingTheme: null,
  filter: 'all',
  taskQuery: '',
  historyQuery: '',
  historySite: 'all',
  settingsQuery: '',
  clipboard: '',
  installing: false,
  confirmResolver: null,
  missing: { tasks: {}, history: {} },
  sniff: {
    items: [],
    selected: new Set(),
    filter: 'all',
    state: {},
  },
  home: {
    url: '',
    analyzing: false,
    reqId: 0,
    result: null,
    error: null,
    mode: 'video',
    selectedVideoPreset: '',
    selectedAudioPreset: 'audio:mp3',
    selectedCap: 'best',
    selectedEntries: new Set(),
    dir: '',
    dirTouched: false,
    filename: '',
    container: 'mp4',
    embedMetadata: true,
    embedThumbnail: false,
    subtitles: false,
    subLangs: 'zh-Hans,zh,en',
    referer: '',
    userAgent: '',
  },
};

/* ===================== 基础工具 ===================== */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function errText(err) {
  return String((err && err.message) || err || '操作失败')
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function formatSpeed(bytes) {
  return `${formatBytes(bytes)}/s`;
}

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--';
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${Math.ceil(seconds % 60)} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDuration(seconds) {
  const total = Math.floor(Number(seconds) || 0);
  if (total <= 0) return '';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

function formatDate(ts) {
  const value = Number(ts) || 0;
  if (!value) return '';
  const d = new Date(value);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function clampPercent(value) {
  const n = Number(value) || 0;
  return Math.max(0, Math.min(100, n));
}

function ffmpegOk() {
  return Boolean(state.tools && state.tools.ffmpeg && state.tools.ffmpeg.ok);
}

/* ===================== 主题 ===================== */
const mediaLight = window.matchMedia('(prefers-color-scheme: light)');

function applyTheme(theme) {
  state.theme = ['light', 'dark', 'system'].includes(theme) ? theme : 'dark';
  const resolved = state.theme === 'system' ? (mediaLight.matches ? 'light' : 'dark') : state.theme;
  document.documentElement.dataset.theme = resolved;
}

mediaLight.addEventListener('change', () => {
  if (state.theme === 'system') applyTheme('system');
});

/* ===================== Toast / Modal ===================== */
function toast(message, type = 'info') {
  const wrap = $('#toastWrap');
  const node = document.createElement('div');
  node.className = `toast ${type === 'error' ? 'error' : (type === 'success' ? 'success' : '')}`;
  node.textContent = String(message || '');
  wrap.appendChild(node);
  while (wrap.children.length > 4) wrap.firstElementChild.remove();
  setTimeout(() => {
    node.classList.add('out');
    setTimeout(() => node.remove(), 280);
  }, 3300);
}

function openModal(id) {
  $(`#${id}`).classList.remove('hidden');
}

function closeModal(id) {
  const modal = $(`#${id}`);
  if (modal) modal.classList.add('hidden');
}

function confirmDialog({ title, message, confirmText = '确定', danger = true }) {
  return new Promise((resolve) => {
    if (state.confirmResolver) {
      const prev = state.confirmResolver;
      state.confirmResolver = null;
      prev(false);
    }
    state.confirmResolver = resolve;
    $('#confirmTitle').textContent = title || '请确认';
    $('#confirmMessage').textContent = message || '';
    $('#confirmOk').textContent = confirmText;
    $('#confirmOk').classList.toggle('danger', Boolean(danger));
    openModal('confirmModal');
  });
}

function resolveConfirm(value) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  closeModal('confirmModal');
  if (resolver) resolver(Boolean(value));
}

/* ===================== 页面切换 ===================== */
function switchPage(page) {
  state.page = page;
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === page));
  $$('.page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  if (page === 'downloads') {
    renderTaskStats();
    renderTasks();
    refreshMissing(true);
    ensureThumbs();
  } else if (page === 'history') {
    renderHistory();
    refreshMissing(true);
    ensureThumbs();
  } else if (page === 'settings') {
    fillSettingsForm();
    applySettingsSearch();
  } else if (page === 'sniff') {
    renderSniff();
  } else if (page === 'home') {
    if (!state.home.result) setTimeout(() => $('#urlInput').focus(), 50);
  }
}

/* ===================== 工具状态 ===================== */
function renderTools() {
  const t = state.tools || {};
  const yt = t.ytdlp || {};
  const ff = t.ffmpeg || {};
  const deno = t.deno || {};

  $('#engineYtdlp').innerHTML = `<span class="dot ${yt.ok ? 'ok' : 'bad'}"></span><span class="txt">yt-dlp ${yt.ok ? escapeHtml(yt.version) : '未安装'}</span>`;
  $('#engineFfmpeg').innerHTML = `<span class="dot ${ff.ok ? 'ok' : 'bad'}"></span><span class="txt">FFmpeg ${ff.ok ? escapeHtml(ff.version) : '未配置'}</span>`;

  const banner = $('#toolBanner');
  const installBtn = $('#toolBannerInstall');
  if (!yt.ok) {
    banner.classList.remove('hidden');
    $('#toolBannerTitle').textContent = '未检测到 yt-dlp';
    $('#toolBannerDesc').textContent = '解析与下载站点视频需要 yt-dlp，点击右侧按钮即可自动下载官方版本（约 22 MB），无需手动配置。';
    installBtn.classList.remove('hidden');
    installBtn.disabled = state.installing;
    $('#toolBannerSettings').textContent = '前往设置';
  } else if (!ff.ok) {
    banner.classList.remove('hidden');
    $('#toolBannerTitle').textContent = '未检测到 FFmpeg';
    $('#toolBannerDesc').textContent = '直链与部分单文件视频仍可下载；合并高清音视频、仅音频转换、嵌入字幕需要 FFmpeg。';
    installBtn.classList.add('hidden');
    $('#toolBannerSettings').textContent = '前往配置 FFmpeg';
  } else {
    banner.classList.add('hidden');
  }

  const ytBox = $('#ytdlpStatusBox');
  if (ytBox) {
    ytBox.innerHTML = `<span class="dot ${yt.ok ? 'ok' : 'bad'}"></span><div class="grow"><span class="name">yt-dlp</span><span class="meta">${yt.ok ? escapeHtml(yt.version) : '未检测到，可点击下方「一键安装 / 更新」'}</span>${yt.ok && yt.path ? `<span class="path" title="${escapeHtml(yt.path)}">${escapeHtml(yt.path)}</span>` : ''}</div>${yt.ok ? `<span class="source">${escapeHtml(yt.sourceLabel || '已找到')}</span>` : ''}`;
  }
  const ffBox = $('#ffmpegStatusBox');
  if (ffBox) {
    ffBox.innerHTML = `<span class="dot ${ff.ok ? 'ok' : 'bad'}"></span><div class="grow"><span class="name">FFmpeg</span><span class="meta">${ff.ok ? escapeHtml(ff.version) : '未检测到，请填写路径后点击「检测」，或安装后加入 PATH'}</span>${ff.ok && ff.path ? `<span class="path" title="${escapeHtml(ff.path)}">${escapeHtml(ff.path)}</span>` : ''}</div>${ff.ok ? `<span class="source">${escapeHtml(ff.sourceLabel || '已找到')}</span>` : ''}`;
  }
  const denoBox = $('#denoStatusBox');
  if (denoBox) {
    denoBox.innerHTML = `<span class="dot ${deno.ok ? 'ok' : 'bad'}"></span><div class="grow"><span class="name">Deno</span><span class="meta">${deno.ok ? escapeHtml(deno.version) : '未检测到（可选，不影响基础下载）'}</span>${deno.ok && deno.path ? `<span class="path" title="${escapeHtml(deno.path)}">${escapeHtml(deno.path)}</span>` : ''}</div>${deno.ok ? `<span class="source">${escapeHtml(deno.sourceLabel || '自动启用')}</span>` : ''}`;
  }
}

function setInstallBars(payload) {
  const percent = Math.max(0, Math.min(100, Number(payload && payload.percent) || 0));
  const fill = $('#toolInstallProgressFill');
  const bar = $('#toolInstallProgress');
  const text = $('#toolInstallProgressText');
  const homeBar = $('#toolBannerProgress');
  const homeFill = $('#toolBannerProgressFill');
  const homeText = $('#toolBannerProgressText');
  const phase = payload && payload.phase;
  const message = (payload && payload.message) || '';

  [bar, homeBar].forEach((el) => { if (el) el.classList.toggle('hidden', !payload); });
  [text, homeText].forEach((el) => { if (el) { el.textContent = message; el.classList.toggle('hidden', !payload); } });
  [fill, homeFill].forEach((el) => { if (el) el.style.width = `${phase === 'error' ? 0 : percent}%`; });
  [bar, homeBar].forEach((el) => {
    if (!el) return;
    el.classList.toggle('hidden', !payload || phase === 'done' || phase === 'error');
    el.classList.toggle('error', phase === 'error');
  });
  const textEl = $('#toolInstallProgressText');
  if (textEl) textEl.classList.toggle('error', phase === 'error');
}

function updateInstallControls() {
  const installBtn = $('#installYtdlpBtn');
  if (installBtn) {
    installBtn.disabled = state.installing;
    installBtn.textContent = state.installing ? '正在下载…' : '一键安装 / 更新';
  }
  const bannerBtn = $('#toolBannerInstall');
  if (bannerBtn) {
    bannerBtn.disabled = state.installing;
    bannerBtn.textContent = state.installing ? '正在下载…' : '一键安装 yt-dlp';
  }
}

let toolProgressTimer = null;

function handleToolProgress(payload) {
  setInstallBars(payload);
  if (payload && payload.phase === 'done') {
    state.installing = false;
    updateInstallControls();
    if (toolProgressTimer) clearTimeout(toolProgressTimer);
    toolProgressTimer = setTimeout(() => { toolProgressTimer = null; setInstallBars(null); }, 2600);
  } else if (payload && payload.phase === 'error') {
    state.installing = false;
    updateInstallControls();
  }
}

async function installYtdlp() {
  if (state.installing) return;
  state.installing = true;
  updateInstallControls();
  setInstallBars({ phase: 'start', percent: 0, message: '正在连接 GitHub 下载服务器…' });
  try {
    const res = await bridge.installYtdlp();
    if (res.ok) {
      toast(`yt-dlp ${res.info.version} 已就绪`, 'success');
      state.installing = false;
      updateInstallControls();
      try {
        const fresh = await bridge.getTools();
        if (fresh) { state.tools = fresh; renderTools(); if (state.home.result) renderHomeResult(); }
      } catch (_) { /* tool-status 事件会同步 */ }
    } else {
      state.installing = false;
      updateInstallControls();
      setInstallBars({ phase: 'error', percent: 0, message: res.error || '安装失败' });
      toast(res.error || '安装失败', true);
    }
  } catch (err) {
    state.installing = false;
    updateInstallControls();
    const message = errText(err);
    setInstallBars({ phase: 'error', percent: 0, message });
    toast(`安装失败：${message}`, true);
  }
}

/* ===================== 首页：设置默认值 ===================== */
function initHomeFromSettings(force) {
  const s = state.settings || {};
  const h = state.home;
  h.container = s.container === 'mkv' ? 'mkv' : 'mp4';
  h.embedMetadata = s.embedMetadata !== false;
  h.embedThumbnail = Boolean(s.embedThumbnail);
  h.subtitles = Boolean(s.subtitles);
  h.subLangs = s.subLangs || 'zh-Hans,zh,en';
  if (force || !h.dirTouched) h.dir = s.downloadDir || '';
  const video = $('#cookieModeSelect');
  if (video) video.value = 'inherit';
}

function setAnalyzeLoading(loading) {
  state.home.analyzing = loading;
  const btn = $('#analyzeBtn');
  btn.classList.toggle('loading', loading);
  if (loading) btn.innerHTML = '<span class="spinner"></span><span class="btn-label">解析中… 点击取消</span>';
  else btn.innerHTML = '<span class="btn-label">解析视频</span>';
}

/* ===================== 首页：解析 ===================== */
async function analyze(rawUrl) {
  const url = String(rawUrl ?? $('#urlInput').value ?? '').trim();
  if (!/^https?:\/\//i.test(url)) {
    state.home.error = { message: '请输入以 http:// 或 https:// 开头的完整链接', hint: '直接粘贴视频页面的地址栏链接即可。', raw: '' };
    state.home.result = null;
    renderAnalyzeError();
    renderHomeResult();
    return;
  }
  $('#urlInput').value = url;
  state.home.url = url;
  state.home.reqId += 1;
  const reqId = state.home.reqId;
  state.home.error = null;
  state.home.result = null;
  state.home.filename = '';
  renderAnalyzeError();
  renderHomeResult();
  setAnalyzeLoading(true);
  const payload = { url, cookieMode: $('#cookieModeSelect').value || 'inherit' };
  try {
    const res = await bridge.analyze(payload);
    if (reqId !== state.home.reqId) return;
    setAnalyzeLoading(false);
    if (res.canceled) return;
    if (!res.ok) {
      state.home.result = null;
      state.home.error = res.error || { message: '解析失败', hint: '', raw: '' };
      renderAnalyzeError();
      renderHomeResult();
      return;
    }
    state.home.result = res.data;
    state.home.error = null;
    if (res.data && res.data.cookieSkipped) {
      if (res.data.cookieSkippedReason === 'decrypt') {
        toast('无法自动读取浏览器 Cookie（新版浏览器应用绑定加密或安全限制）：已跳过 Cookie 继续解析；公开内容不受影响，需要登录的内容会提示打开专用登录窗口');
      } else {
        toast('浏览器正在运行或 Cookie 读取受限：已自动跳过浏览器 Cookie 继续解析（公开视频不受影响；需要登录的内容会提示打开专用登录窗口）');
      }
    } else if (res.data && res.data.dedicatedLogin) {
      toast('已通过 OmniGrab 专用登录窗口读取登录 Cookie，解析成功', 'success');
    }
    initHomeSelection(res.data);
    renderHomeResult();
    renderAnalyzeError();
    requestAnimationFrame(() => {
      const node = $('#homeResult');
      if (node && node.scrollIntoView) node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  } catch (err) {
    if (reqId !== state.home.reqId) return;
    setAnalyzeLoading(false);
    state.home.error = { message: errText(err), hint: '', raw: '' };
    renderAnalyzeError();
  }
}

function cancelAnalyze() {
  state.home.reqId += 1;
  bridge.cancelAnalyze();
  setAnalyzeLoading(false);
}

function renderAnalyzeError() {
  const box = $('#analyzeError');
  const error = state.home.error;
  if (!error) { box.innerHTML = ''; return; }
  const raw = error.raw
    ? `<details class="error-raw"><summary>查看 yt-dlp 原始输出</summary><pre>${escapeHtml(error.raw)}</pre></details>`
    : '';
  box.innerHTML = `
    <div class="error-card">
      <div class="error-icon">${ICONS.warn}</div>
      <div class="error-main">
        <div class="error-title">${escapeHtml(error.message || '解析失败')}</div>
        ${error.hint ? `<div class="error-hint">${escapeHtml(error.hint)}</div>` : ''}
        <div class="error-actions">
          <button class="btn ghost sm" data-error-action="settings">检查网络 / Cookie 设置</button>
          <button class="btn ghost sm" data-error-action="retry">重新解析</button>
        </div>
        ${raw}
      </div>
    </div>`;
}

function initHomeSelection(result) {
  const h = state.home;
  const pref = state.settings.defaultQuality || 'best';
  h.mode = 'video';
  h.filename = '';
  h.referer = '';
  h.userAgent = '';
  if (result.isPlaylist) {
    const n = result.entries.length;
    const initial = n > 30 ? [result.entries[0].index] : result.entries.map((entry) => entry.index);
    h.selectedEntries = new Set(initial.filter((value) => value !== undefined));
    h.selectedCap = CAP_OPTIONS.some((item) => item.value === pref) ? pref : 'best';
  } else {
    let preset = result.presets[0];
    if (pref !== 'best') {
      const match = result.presets.find((item) => String(item.height) === String(pref));
      if (match) preset = match;
    }
    h.selectedVideoPreset = preset ? preset.id : '';
    h.selectedAudioPreset = (result.audioPresets[0] && result.audioPresets[0].id) || 'audio:mp3';
    h.selectedEntries = new Set();
    h.selectedCap = 'best';
  }
}

function currentVideoPreset(result) {
  return result.presets.find((item) => item.id === state.home.selectedVideoPreset) || result.presets[0];
}

function currentAudioPreset(result) {
  return result.audioPresets.find((item) => item.id === state.home.selectedAudioPreset) || result.audioPresets[0];
}

/* ===================== 首页：结果渲染 ===================== */
function qualityChipHtml({ active, attrs, label, badge, badgeClass = '', sizeText, sub }) {
  return `<button class="quality-chip ${active ? 'active' : ''}" ${attrs}>
    <span class="q-top">
      <span class="q-label">${escapeHtml(label)}${badge ? `<em class="q-badge ${badgeClass}">${escapeHtml(badge)}</em>` : ''}</span>
      ${sizeText ? `<span class="q-size">${escapeHtml(sizeText)}</span>` : ''}
    </span>
    <span class="q-sub">${escapeHtml(sub || '')}</span>
  </button>`;
}

function videoChipsHtml(result) {
  const selected = currentVideoPreset(result);
  return result.presets.map((preset) => qualityChipHtml({
    active: selected && preset.id === selected.id,
    attrs: `data-preset-id="${escapeHtml(preset.id)}"`,
    label: preset.label,
    badge: preset.recommended ? '推荐' : (preset.badge || ''),
    badgeClass: preset.badge === '4K' ? 'purple' : (preset.badge === '2K' ? 'gold' : ''),
    sizeText: preset.size > 0 ? `${preset.sizeApprox ? '约 ' : ''}${formatBytes(preset.size)}` : '体积未知',
    sub: preset.sublabel,
  })).join('');
}

function capChipsHtml() {
  const selected = state.home.selectedCap || 'best';
  return CAP_OPTIONS.map((cap) => qualityChipHtml({
    active: cap.value === selected,
    attrs: `data-cap="${cap.value}"`,
    label: cap.label,
    badge: cap.badge,
    badgeClass: cap.badge === '4K' ? 'purple' : 'gold',
    sizeText: '按视频实际',
    sub: cap.sub,
  })).join('');
}

function audioChipsHtml(result) {
  const selected = currentAudioPreset(result);
  return result.audioPresets.map((preset) => qualityChipHtml({
    active: selected && preset.id === selected.id,
    attrs: `data-audio-id="${escapeHtml(preset.id)}"`,
    label: preset.label,
    badge: '',
    sizeText: preset.size > 0 ? `约 ${formatBytes(preset.size)}` : '按视频实际',
    sub: preset.sublabel,
  })).join('');
}

function optionsHtml(result) {
  const h = state.home;
  const isAudio = h.mode === 'audio';
  const ok = ffmpegOk();
  let chipsHtml = '';
  if (isAudio) chipsHtml = audioChipsHtml(result);
  else if (result.isPlaylist) chipsHtml = capChipsHtml();
  else chipsHtml = videoChipsHtml(result);

  let hint = '';
  let hintClass = '';
  if (isAudio) {
    if (ok) { hint = '自动提取最佳音轨，并转换为所选音频格式'; hintClass = 'ok'; }
    else { hint = '仅音频需要 FFmpeg 提取与转码，请先到「设置 → 下载工具」配置 FFmpeg'; hintClass = 'warn'; }
  } else if (result.isPlaylist) {
    if (ok) { hint = '按所选上限为每个视频自动匹配最佳视频流与音轨'; hintClass = 'ok'; }
    else { hint = '批量视频通常需要 FFmpeg 合并音视频流，请先到设置中配置 FFmpeg'; hintClass = 'warn'; }
  } else {
    const preset = currentVideoPreset(result);
    if (preset && preset.needsMerge) {
      if (ok) { hint = '该清晰度包含视频流与音轨，将由 FFmpeg 自动合并'; hintClass = 'ok'; }
      else { hint = '该清晰度需要 FFmpeg 合并音视频，请先到设置中配置；也可以改选单文件清晰度'; hintClass = 'warn'; }
    } else {
      hint = '该清晰度为单文件流，无需合并即可保存';
      hintClass = 'ok';
    }
  }

  const containerRow = isAudio ? '' : `
    <div class="option-row">
      <label class="inline-field"><span>保存格式</span>
        <select id="optContainer">
          <option value="mp4" ${h.container === 'mp4' ? 'selected' : ''}>MP4（推荐）</option>
          <option value="mkv" ${h.container === 'mkv' ? 'selected' : ''}>MKV（兼容更多编码）</option>
        </select>
      </label>
      <span class="hint-inline ${hintClass}" id="mergeHint">${escapeHtml(hint)}</span>
    </div>`;

  const subDisabled = isAudio;
  return `
    <div class="option-block">
      <div class="option-head">
        <span class="option-title">下载内容与清晰度</span>
        <div class="segmented" id="modeSeg">
          <button data-mode="video" class="${!isAudio ? 'active' : ''}">视频</button>
          <button data-mode="audio" class="${isAudio ? 'active' : ''}">仅音频</button>
        </div>
      </div>
      <div class="quality-grid">${chipsHtml}</div>
      ${isAudio ? `<div class="option-row"><span class="hint-inline ${hintClass}" id="mergeHint">${escapeHtml(hint)}</span></div>` : containerRow}
    </div>
    <div class="option-block">
      <div class="option-head"><span class="option-title">附加选项</span></div>
      <div class="checks-row">
        <label class="check-chip"><input type="checkbox" id="optMetadata" ${h.embedMetadata ? 'checked' : ''}><span>嵌入标题 / 作者</span></label>
        <label class="check-chip"><input type="checkbox" id="optThumb" ${h.embedThumbnail ? 'checked' : ''} ${ok ? '' : 'disabled'}><span>嵌入封面</span></label>
        <label class="check-chip"><input type="checkbox" id="optSubs" ${h.subtitles && !subDisabled ? 'checked' : ''} ${subDisabled ? 'disabled' : ''}><span>下载字幕</span></label>
        ${h.subtitles && !subDisabled ? `<div class="sub-langs"><input type="text" id="optSubLangs" value="${escapeHtml(h.subLangs)}" placeholder="zh-Hans,zh,en" autocomplete="off"></div>` : ''}
        ${ok ? '' : '<span class="checks-hint">嵌入封面与字幕需要 FFmpeg</span>'}
      </div>
      <div class="custom-head-row">
        <label class="inline-field grow"><span>Referer</span>
          <input type="text" id="optReferer" value="${escapeHtml(h.referer)}" placeholder="可选 · 留空跟随设置" autocomplete="off">
        </label>
        <label class="inline-field grow"><span>User-Agent</span>
          <input type="text" id="optUserAgent" value="${escapeHtml(h.userAgent)}" placeholder="可选 · 留空跟随设置" autocomplete="off">
        </label>
      </div>
    </div>
    <div class="option-block">
      <div class="option-head"><span class="option-title">保存位置</span></div>
      <div class="save-row">
        <div class="input-with-btn">
          <input type="text" id="optDir" value="${escapeHtml(h.dir)}" placeholder="下载目录" autocomplete="off">
          <button class="btn ghost sm" id="optDirBtn">更改…</button>
        </div>
        ${result.isPlaylist ? '' : `<input type="text" class="filename-input" id="optFilename" value="${escapeHtml(h.filename)}" placeholder="文件名（可选，留空使用视频标题）" autocomplete="off">`}
      </div>
    </div>`;
}

function playlistPanelHtml(result) {
  const h = state.home;
  const total = result.entries.length;
  const allChecked = total > 0 && h.selectedEntries.size === total;
  const rows = result.entries.map((entry) => {
    const checked = h.selectedEntries.has(entry.index);
    const meta = [entry.uploader, entry.id ? `#${entry.id}` : ''].filter(Boolean).join(' · ') || result.siteLabel;
    return `<label class="playlist-item ${checked ? 'checked' : ''}" data-entry-index="${entry.index}">
      <input type="checkbox" data-entry-index="${entry.index}" ${checked ? 'checked' : ''}>
      <span class="entry-num">${String(entry.index).padStart(2, '0')}</span>
      <div class="entry-main">
        <div class="entry-title">${escapeHtml(entry.title)}</div>
        <div class="entry-meta">${escapeHtml(meta)}</div>
      </div>
      ${entry.duration ? `<span class="entry-duration">${formatDuration(entry.duration)}</span>` : ''}
    </label>`;
  }).join('');
  const note = total > 30 ? '列表较长，默认仅选中第 1 项，可手动全选' : '取消勾选不想下载的分 P / 合集条目';
  return `<div class="playlist-panel">
    <div class="playlist-head">
      <label class="check-chip plain"><input type="checkbox" id="playlistSelectAll" ${allChecked ? 'checked' : ''}><span>全选</span></label>
      <span class="playlist-count" id="playlistCount">已选 ${h.selectedEntries.size} / ${total} 项</span>
      <span class="playlist-note">${note}</span>
    </div>
    <div class="playlist-list">${rows}</div>
    ${result.truncated ? `<div class="playlist-foot-note">列表较长，仅显示前 ${total} 项；可复制合集链接分批下载。</div>` : ''}
  </div>`;
}

function resultHeadHtml(result) {
  const cover = result.thumbData
    ? `<img src="${result.thumbData}" alt="封面">`
    : `<div class="cover-placeholder">${ICONS.video}<span>${escapeHtml(result.siteLabel || '视频')}</span></div>`;
  const coverPills = `<div class="cover-badges"><span class="cover-pill">${escapeHtml(result.siteLabel || '网络视频')}</span></div>${!result.isPlaylist && result.duration ? `<span class="cover-pill cover-duration">${formatDuration(result.duration)}</span>` : ''}`;
  const badges = [];
  badges.push(`<span class="badge site">${escapeHtml(result.siteLabel || '网络视频')}</span>`);
  if (result.isPlaylist) {
    badges.push('<span class="badge purple">播放列表</span>');
    badges.push(`<span class="badge">${result.entryCount} 个视频</span>`);
  } else {
    badges.push('<span class="badge">单个视频</span>');
    if (result.maxHeight) badges.push(`<span class="badge purple">最高 ${result.maxHeight}P</span>`);
    if (result.availableSubtitles && result.availableSubtitles.length) badges.push('<span class="badge">含字幕</span>');
  }
  const meta = [];
  if (result.uploader) meta.push(result.uploader);
  if (result.isPlaylist) {
    meta.push(`${result.entryCount} 个视频`);
    const totalDuration = result.entries.reduce((sum, entry) => sum + (Number(entry.duration) || 0), 0);
    if (totalDuration > 0) meta.push(`总时长约 ${formatDuration(totalDuration)}`);
  } else {
    if (result.duration) meta.push(formatDuration(result.duration));
    if (result.maxHeight) meta.push(`最高 ${result.maxHeight}P`);
  }
  const ready = result.isPlaylist
    ? `已解析 ${result.entryCount} 个视频，勾选要下载的分 P / 条目`
    : '解析成功，选择清晰度后即可开始下载';
  return `<div class="result-main">
    <div class="result-cover">${cover}${coverPills}</div>
    <div class="result-info">
      <div class="result-badges">${badges.join('')}</div>
      <h2 class="result-title" title="${escapeHtml(result.title)}">${escapeHtml(result.title)}</h2>
      <div class="result-meta">${meta.map(escapeHtml).join('<span class="dot">·</span>')}</div>
      <div class="result-url" title="${escapeHtml(result.url)}">${escapeHtml(result.webpageUrl || result.url)}</div>
      <div class="result-ready">${ICONS.check} ${ready}</div>
    </div>
    <button class="icon-btn result-close" data-action="close-result" title="清除结果">×</button>
  </div>`;
}

function computeFooter(result) {
  const h = state.home;
  const ok = ffmpegOk();
  const dir = (h.dir || state.settings.downloadDir || '').trim();
  if (h.mode === 'audio') {
    const preset = currentAudioPreset(result);
    const disabled = !ok || !preset || !dir;
    const size = preset && preset.size > 0 ? ` · 约 ${formatBytes(preset.size)}` : '';
    let html = `已选 <b>仅音频 ${escapeHtml(preset ? preset.label : '')}</b>${size} · 保存为 ${escapeHtml(preset ? preset.audioFormat.toUpperCase() : '')}`;
    if (!ok) html += ' · <span class="warn">需要先配置 FFmpeg</span>';
    return { html, disabled, label: result.isPlaylist ? `下载所选（${h.selectedEntries.size} 个）` : '开始下载' };
  }
  if (result.isPlaylist) {
    const cap = CAP_OPTIONS.find((item) => item.value === h.selectedCap) || CAP_OPTIONS[0];
    const count = h.selectedEntries.size;
    const disabled = count === 0 || !ok || !dir;
    let html = `已选 <b>${count} / ${result.entryCount} 个视频</b> · ${escapeHtml(cap.label)} · 保存为 ${escapeHtml(h.container.toUpperCase())}`;
    if (count === 0) html += ' · <span class="warn">请至少勾选一个视频</span>';
    else if (!ok) html += ' · <span class="warn">需要先配置 FFmpeg</span>';
    return { html, disabled, label: `下载所选（${count} 个）` };
  }
  const preset = currentVideoPreset(result);
  const size = preset && preset.size > 0 ? ` · ${preset.sizeApprox ? '约 ' : ''}${formatBytes(preset.size)}` : '';
  const disabled = !preset || (preset.needsMerge && !ok) || !dir;
  let html = `已选 <b>${escapeHtml(preset ? preset.label : '')}</b>${size} · 保存为 ${escapeHtml(h.container.toUpperCase())}`;
  if (preset && preset.needsMerge && !ok) html += ' · <span class="warn">需要先配置 FFmpeg</span>';
  return { html, disabled, label: '开始下载' };
}

function updateResultFooter() {
  const result = state.home.result;
  if (!result) return;
  const summary = $('#resultSummary');
  const btn = $('#downloadBtn');
  if (!summary || !btn) return;
  const footer = computeFooter(result);
  summary.innerHTML = footer.html;
  btn.disabled = footer.disabled;
  btn.innerHTML = `${ICONS.download}<span>${escapeHtml(footer.label)}</span>`;
}

function renderHomeResult() {
  const box = $('#homeResult');
  const result = state.home.result;
  if (!result) {
    box.innerHTML = '';
    $('#homeFeatures').classList.remove('hidden');
    return;
  }
  $('#homeFeatures').classList.add('hidden');
  box.innerHTML = `<div class="result-card">
    ${resultHeadHtml(result)}
    ${result.isPlaylist ? playlistPanelHtml(result) : ''}
    <div class="result-body">${optionsHtml(result)}</div>
    <div class="result-footer">
      <div class="result-summary" id="resultSummary"></div>
      <div class="result-actions">
        <button class="btn ghost" id="resultResetBtn">重新解析</button>
        <button class="btn primary xl" id="downloadBtn">${ICONS.download}<span>开始下载</span></button>
      </div>
    </div>
  </div>`;
  const selectAll = $('#playlistSelectAll');
  if (selectAll) {
    const total = result.entries.length;
    selectAll.indeterminate = state.home.selectedEntries.size > 0 && state.home.selectedEntries.size < total;
  }
  updateResultFooter();
}

function updatePlaylistSelectionUI() {
  const result = state.home.result;
  if (!result || !result.isPlaylist) return;
  const selected = state.home.selectedEntries;
  $$('#homeResult .playlist-item').forEach((row) => {
    const index = Number(row.dataset.entryIndex);
    const on = selected.has(index);
    row.classList.toggle('checked', on);
    const checkbox = row.querySelector('input[type="checkbox"]');
    if (checkbox) checkbox.checked = on;
  });
  const total = result.entries.length;
  const selectAll = $('#playlistSelectAll');
  if (selectAll) {
    selectAll.checked = total > 0 && selected.size === total;
    selectAll.indeterminate = selected.size > 0 && selected.size < total;
  }
  const count = $('#playlistCount');
  if (count) count.textContent = `已选 ${selected.size} / ${total} 项`;
  updateResultFooter();
}

/* ===================== 首页：开始下载 ===================== */
async function startDownload() {
  const h = state.home;
  const result = h.result;
  if (!result) return;
  const footer = computeFooter(result);
  if (footer.disabled) {
    if (!ffmpegOk()) toast('需要先配置 FFmpeg，请到「设置 → 下载工具」完成配置', true);
    else if (result.isPlaylist && h.selectedEntries.size === 0) toast('请至少勾选一个视频', true);
    else toast('请先选择保存目录', true);
    return;
  }
  const dir = (h.dir || state.settings.downloadDir || '').trim();
  const cookieMode = $('#cookieModeSelect').value || 'inherit';
  const ok = ffmpegOk();
  const inputs = [];
  // 单条任务的 Referer / User-Agent 覆盖（留空则使用全局设置）
  const headerExtra = {};
  if (h.referer.trim()) headerExtra.referer = h.referer.trim();
  if (h.userAgent.trim()) headerExtra.userAgent = h.userAgent.trim();

  if (result.isPlaylist) {
    const entries = result.entries.filter((entry) => h.selectedEntries.has(entry.index));
    const audio = currentAudioPreset(result);
    const capLabel = (CAP_OPTIONS.find((item) => item.value === h.selectedCap) || CAP_OPTIONS[0]).label;
    for (const entry of entries) {
      inputs.push({
        url: entry.url || result.url,
        playlistIndex: entry.url ? 0 : entry.index,
        type: 'ytdlp',
        dir,
        title: entry.title,
        uploader: entry.uploader || result.uploader,
        duration: entry.duration || 0,
        site: entry.extractor || result.site,
        siteLabel: result.siteLabel,
        cookieMode,
        audioOnly: h.mode === 'audio',
        audioFormat: h.mode === 'audio' ? audio.audioFormat : '',
        container: h.container,
        heightCap: h.mode === 'audio' ? 0 : (h.selectedCap === 'best' ? 0 : Number(h.selectedCap)),
        formatSelector: h.mode === 'audio' ? 'bestaudio/best' : '',
        formatLabel: h.mode === 'audio' ? `仅音频 ${audio.label}` : capLabel,
        subtitles: h.mode === 'video' && h.subtitles,
        subLangs: h.subLangs,
        embedMetadata: h.embedMetadata,
        embedThumbnail: h.embedThumbnail,
        webpageUrl: entry.url || result.webpageUrl || result.url,
        thumbnail: entry.thumbnail || result.thumbnail || '',
        ...headerExtra,
      });
    }
  } else {
    const preset = h.mode === 'audio' ? currentAudioPreset(result) : currentVideoPreset(result);
    inputs.push({
      url: result.webpageUrl || result.url,
      type: 'ytdlp',
      dir,
      title: result.title,
      uploader: result.uploader,
      duration: result.duration,
      site: result.site,
      siteLabel: result.siteLabel,
      cookieMode,
      audioOnly: h.mode === 'audio',
      audioFormat: h.mode === 'audio' ? preset.audioFormat : '',
      container: h.container,
      heightCap: h.mode === 'video' ? (preset.height || 0) : 0,
      formatSelector: preset.formatSelector,
      formatLabel: h.mode === 'audio' ? `仅音频 ${preset.label}` : `视频 ${preset.label}`,
      subtitles: h.mode === 'video' && h.subtitles,
      subLangs: h.subLangs,
      embedMetadata: h.embedMetadata,
      embedThumbnail: h.embedThumbnail,
      webpageUrl: result.webpageUrl || result.url,
      thumbnail: result.thumbnail || '',
      ...headerExtra,
      ...(h.filename.trim() ? { filename: h.filename.trim() } : {}),
    });
  }

  if (!inputs.length) { toast('请至少勾选一个视频', true); return; }
  const btn = $('#downloadBtn');
  if (btn) btn.disabled = true;
  try {
    await bridge.addTasks(inputs);
    toast(`已加入下载队列 · ${inputs.length} 个任务`, 'success');
    switchPage('downloads');
  } catch (err) {
    toast(errText(err), true);
    updateResultFooter();
  }
}

/* ===================== 首页：事件绑定 ===================== */
function bindHomeEvents() {
  $('#analyzeBtn').addEventListener('click', () => {
    if (state.home.analyzing) cancelAnalyze();
    else analyze();
  });
  $('#urlInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !state.home.analyzing) { event.preventDefault(); analyze(); }
  });
  $('#urlInput').addEventListener('input', () => { state.home.url = $('#urlInput').value; });
  $('#pasteBtn').addEventListener('click', async () => {
    try {
      const text = String((await bridge.readClipboard()) || '').trim();
      const match = text.match(/https?:\/\/[^\s<>"']+/i);
      if (!match) { toast('剪贴板里没有可识别的链接', true); return; }
      $('#urlInput').value = match[0];
      state.home.url = match[0];
      $('#urlInput').focus();
    } catch (err) { toast(errText(err), true); }
  });
  $('#analyzeError').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-error-action]');
    if (!btn) return;
    if (btn.dataset.errorAction === 'settings') switchPage('settings');
    if (btn.dataset.errorAction === 'retry') analyze();
  });

  const resultBox = $('#homeResult');
  resultBox.addEventListener('click', async (event) => {
    const actionBtn = event.target.closest('[data-action]');
    if (actionBtn) {
      if (actionBtn.dataset.action === 'close-result') {
        state.home.result = null;
        state.home.error = null;
        renderAnalyzeError();
        renderHomeResult();
        return;
      }
    }
    if (event.target.closest('#optDirBtn')) {
      const dir = await bridge.chooseDirectory();
      if (dir) { state.home.dir = dir; state.home.dirTouched = true; renderHomeResult(); }
      return;
    }
    const presetBtn = event.target.closest('[data-preset-id]');
    if (presetBtn) {
      state.home.selectedVideoPreset = presetBtn.dataset.presetId;
      renderHomeResult();
      return;
    }
    const audioBtn = event.target.closest('[data-audio-id]');
    if (audioBtn) {
      state.home.selectedAudioPreset = audioBtn.dataset.audioId;
      renderHomeResult();
      return;
    }
    const capBtn = event.target.closest('[data-cap]');
    if (capBtn) {
      state.home.selectedCap = capBtn.dataset.cap;
      renderHomeResult();
      return;
    }
    const modeBtn = event.target.closest('[data-mode]');
    if (modeBtn) {
      state.home.mode = modeBtn.dataset.mode;
      renderHomeResult();
      return;
    }
    if (event.target.closest('#downloadBtn')) { startDownload(); return; }
    if (event.target.closest('#resultResetBtn')) {
      state.home.result = null;
      state.home.error = null;
      state.home.filename = '';
      renderAnalyzeError();
      renderHomeResult();
      $('#urlInput').focus();
    }
  });

  resultBox.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'playlistSelectAll') {
      const result = state.home.result;
      if (!result) return;
      if (target.checked) state.home.selectedEntries = new Set(result.entries.map((entry) => entry.index));
      else state.home.selectedEntries = new Set();
      updatePlaylistSelectionUI();
      return;
    }
    if (target.matches('input[type="checkbox"][data-entry-index]')) {
      const index = Number(target.dataset.entryIndex);
      const set = state.home.selectedEntries;
      if (target.checked) set.add(index); else set.delete(index);
      target.closest('.playlist-item')?.classList.toggle('checked', target.checked);
      updatePlaylistSelectionUI();
      return;
    }
    if (target.id === 'optContainer') { state.home.container = target.value === 'mkv' ? 'mkv' : 'mp4'; renderHomeResult(); return; }
    if (target.id === 'optMetadata') { state.home.embedMetadata = target.checked; updateResultFooter(); return; }
    if (target.id === 'optThumb') { state.home.embedThumbnail = target.checked; return; }
    if (target.id === 'optSubs') {
      state.home.subtitles = target.checked;
      renderHomeResult();
    }
  });

  resultBox.addEventListener('input', (event) => {
    const target = event.target;
    if (target.id === 'optDir') { state.home.dir = target.value; state.home.dirTouched = true; updateResultFooter(); }
    if (target.id === 'optFilename') state.home.filename = target.value;
    if (target.id === 'optSubLangs') state.home.subLangs = target.value;
    if (target.id === 'optReferer') state.home.referer = target.value;
    if (target.id === 'optUserAgent') state.home.userAgent = target.value;
  });

  $('#openDirectBtn').addEventListener('click', openDirectModal);
  $('#openSniffBtn').addEventListener('click', () => {
    switchPage('sniff');
    setTimeout(() => { const input = $('#sniffUrlInput'); if (input) input.focus(); }, 60);
  });
  $('#openLogsBtn').addEventListener('click', () => bridge.openLogs().catch((err) => toast(errText(err), true)));
  $('#toolBannerInstall').addEventListener('click', installYtdlp);
  $('#toolBannerSettings').addEventListener('click', () => {
    switchPage('settings');
    setTimeout(() => {
      const scroll = $('#settingsScroll');
      if (scroll) scroll.scrollTo({ top: scroll.scrollHeight * 0.62, behavior: 'smooth' });
    }, 60);
  });
}

/* ===================== 下载管理 ===================== */
function upsertTask(task) {
  const index = state.tasks.findIndex((item) => item.id === task.id);
  if (index >= 0) state.tasks[index] = { ...state.tasks[index], ...task };
  else state.tasks.unshift(task);
}

function progressInfo(task) {
  let percent = 0;
  if (task.status === 'completed') percent = 100;
  else if (task.type === 'ytdlp' && Number.isFinite(Number(task.percent)) && Number(task.percent) > 0) percent = Number(task.percent);
  else if (task.bytesTotal > 0) percent = (task.bytesDone / task.bytesTotal) * 100;
  else if (task.pieceTotal > 0) percent = (task.pieceDone / task.pieceTotal) * 100;
  else if (Number.isFinite(Number(task.percent))) percent = Number(task.percent);
  percent = clampPercent(percent);
  if (task.status === 'queued') percent = 0;
  const indeterminate = task.status === 'downloading' && percent <= 0 && !(task.bytesDone > 0) && !(task.pieceTotal > 0);
  return { percent, indeterminate };
}

function metaText(task) {
  let left = '';
  if (task.status === 'completed') {
    left = formatBytes(task.bytesDone || task.bytesTotal);
  } else if (task.bytesTotal > 0) {
    left = `${formatBytes(task.bytesDone)} / ${formatBytes(task.bytesTotal)}`;
  } else if (task.bytesDone > 0) {
    left = `${formatBytes(task.bytesDone)} 已下载`;
  } else if (task.pieceTotal > 0) {
    left = `分片 ${task.pieceDone} / ${task.pieceTotal}`;
  } else if (task.status === 'queued') {
    left = '等待空闲下载槽位';
  } else if (task.status === 'paused') {
    left = '已保留进度，可继续下载';
  } else if (task.status === 'pausing') {
    left = '正在保存断点…';
  } else if (task.status === 'error' || task.status === 'canceled') {
    left = task.bytesDone > 0 ? `${formatBytes(task.bytesDone)} 已下载` : '未开始下载';
  } else {
    left = '准备中…';
  }
  let right = '';
  if (task.status === 'downloading' || task.status === 'pausing') {
    right = `${task.speed > 0 ? formatSpeed(task.speed) : '连接中'}${task.eta > 0 ? ` · 剩余 ${formatEta(task.eta)}` : ''}`;
  } else if (task.status === 'completed') {
    const parts = [];
    if (task.siteLabel) parts.push(task.siteLabel);
    if (task.finishedAt) parts.push(formatDate(task.finishedAt));
    right = parts.join(' · ');
  } else if (task.status === 'paused') {
    right = '点击继续可从断点恢复';
  } else if (task.status === 'error') {
    right = task.attempt > 1 ? `已尝试 ${task.attempt} 次` : '';
  } else if (task.status === 'queued' && task.attempt > 0) {
    right = `第 ${task.attempt} 次尝试`;
  }
  return { left, right };
}

function taskActionButtons(task) {
  const id = escapeHtml(task.id);
  const button = (action, icon, title, cls = '') => `<button class="icon-action ${cls}" data-action="${action}" data-id="${id}" title="${title}" aria-label="${title}">${ICONS[icon]}</button>`;
  const s = task.status;
  if (s === 'downloading') return button('pause', 'pause', '暂停') + button('cancel', 'cancel', '取消任务', 'danger');
  if (s === 'pausing') return button('cancel', 'cancel', '取消任务', 'danger');
  if (s === 'queued') return button('cancel', 'cancel', '取消任务', 'danger') + button('remove', 'trash', '移除任务', 'danger');
  if (s === 'paused') return button('resume', 'play', '继续下载', 'primary') + button('cancel', 'cancel', '取消任务', 'danger');
  if (s === 'completed') return button('open', 'file', '打开文件', 'primary') + button('folder', 'folder', '打开所在目录') + button('remove', 'trash', '移除记录', 'danger');
  return button('retry', 'retry', '重试', 'primary') + button('remove', 'trash', '移除记录', 'danger');
}

/* ===================== 缩略图与文件缺失状态 ===================== */
function missingInfo(kind, id, active = true) {
  const empty = { missing: false, partial: false };
  if (!active) return empty;
  const map = (state.missing && state.missing[kind]) || {};
  return map[id] || empty;
}

function missingBadgeHtml(info) {
  if (!info || (!info.missing && !info.partial)) return '';
  if (info.missing) return '<span class="missing-tag" title="本地文件已被删除或移动">文件已删除</span>';
  const count = info.total ? `（${info.missingCount}/${info.total}）` : '';
  return `<span class="missing-tag partial" title="部分本地文件已被删除或移动">部分文件已删除${count}</span>`;
}

function thumbFallbackHtml(record) {
  const type = String(record.type || '');
  if (record.audioOnly) return '<span class="thumb-type audio">音频</span>';
  if (type === 'http') return '<span class="thumb-type http">HTTP</span>';
  if (type === 'hls') return '<span class="thumb-type hls">HLS</span>';
  if (type === 'dash') return '<span class="thumb-type dash">DASH</span>';
  const label = record.siteLabel || record.site || '视频';
  return `<span class="thumb-type ytdlp">${escapeHtml(Array.from(String(label))[0] || '视')}</span>`;
}

function mediaThumbHtml(record) {
  const key = String(record.thumbKey || '');
  const img = key ? `<img class="thumb-img" src="omnigrab-thumb://t/${encodeURIComponent(key)}" alt="" loading="lazy" draggable="false" />` : '';
  const duration = formatDuration(record.duration);
  return `<div class="media-thumb" data-thumb-key="${escapeHtml(key)}" title="右键可复制视频链接">${img}<div class="thumb-fallback">${thumbFallbackHtml(record)}</div>${duration ? `<span class="thumb-duration">${escapeHtml(duration)}</span>` : ''}</div>`;
}

function applyMissingMap(map) {
  const next = {
    tasks: (map && map.tasks && typeof map.tasks === 'object') ? map.tasks : {},
    history: (map && map.history && typeof map.history === 'object') ? map.history : {},
  };
  // 清理已不存在的任务/历史记录，避免映射无限增长
  const taskIds = new Set(state.tasks.map((task) => task.id));
  const histIds = new Set(state.history.map((item) => item.historyId));
  for (const id of Object.keys(next.tasks)) if (!taskIds.has(id)) delete next.tasks[id];
  for (const id of Object.keys(next.history)) if (!histIds.has(id)) delete next.history[id];
  if (JSON.stringify(next) === JSON.stringify(state.missing)) return false;
  state.missing = next;
  if (state.page === 'downloads') renderTasks();
  else if (state.page === 'history') renderHistory();
  return true;
}

let missingChecking = false;
async function refreshMissing(force = false) {
  if (missingChecking) return;
  missingChecking = true;
  try {
    const map = await bridge.checkMissing(Boolean(force));
    applyMissingMap(map);
  } catch (_) { /* 检测失败不影响列表展示 */ }
  finally { missingChecking = false; }
}

let thumbsEnsureAt = 0;
function ensureThumbs() {
  const now = Date.now();
  if (now - thumbsEnsureAt < 1500) return;
  thumbsEnsureAt = now;
  try { Promise.resolve(bridge.ensureThumbs(120)).catch(() => {}); } catch (_) { /* ignore */ }
}

let thumbRefreshTimer = null;
function scheduleThumbRefresh() {
  if (state.page !== 'downloads' && state.page !== 'history') return;
  if (thumbRefreshTimer) return;
  thumbRefreshTimer = setTimeout(() => {
    thumbRefreshTimer = null;
    if (state.page === 'downloads') renderTasks();
    else if (state.page === 'history') renderHistory();
  }, 250);
}

function taskCardHtml(task) {
  const id = escapeHtml(task.id);
  const progress = progressInfo(task);
  const meta = metaText(task);
  const title = task.title || task.filename || '未命名任务';
  const miss = missingInfo('tasks', task.id, task.status === 'completed');
  const missClass = miss.missing ? ' missing' : (miss.partial ? ' partial-missing' : '');
  const subParts = [];
  const type = String(task.type || '');
  if (type === 'ytdlp') subParts.push(task.siteLabel || '站点视频');
  else if (type) subParts.push(type.toUpperCase());
  if (task.uploader) subParts.push(task.uploader);
  if (task.formatLabel) subParts.push(task.formatLabel);
  if (task.playlistIndex) subParts.push(`第 ${task.playlistIndex} P`);
  const fileText = task.filename && task.filename !== title ? `<span class="dot">·</span><span class="task-file" title="${escapeHtml(task.filename)}">${escapeHtml(task.filename)}</span>` : '';
  const fillClass = progress.indeterminate ? 'indeterminate' : (task.status === 'completed' ? 'completed' : (task.status === 'error' ? 'error' : (task.status === 'paused' ? 'paused' : '')));
  const percentText = progress.indeterminate ? '—' : `${Math.round(progress.percent)}%`;
  const showCurrent = task.currentItem && task.currentItem !== title && ['downloading', 'pausing'].includes(task.status);
  const errorHtml = task.error
    ? `<div class="task-error"><div>${escapeHtml(task.error)}</div>${task.errorRaw ? `<details><summary>查看 yt-dlp 原始输出</summary><pre>${escapeHtml(task.errorRaw)}</pre></details>` : ''}</div>`
    : '';
  return `<div class="task-card${missClass}" data-id="${id}" data-status="${escapeHtml(task.status)}">
    <div class="task-top">
      ${mediaThumbHtml(task)}
      <div class="task-main">
        <div class="task-title-row">
          <span class="task-name" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
          <span class="status-badge status-${escapeHtml(task.status)}">${STATUS_TEXT[task.status] || escapeHtml(task.status)}</span>
          ${missingBadgeHtml(miss)}
        </div>
        <div class="task-sub">${subParts.map(escapeHtml).join('<span class="dot">·</span>')}${fileText}</div>
      </div>
      <div class="task-actions">${taskActionButtons(task)}</div>
    </div>
    <div class="task-progress-row">
      <div class="progress-track"><div class="progress-fill ${fillClass}" style="width:${progress.percent}%"></div></div>
      <span class="progress-percent">${percentText}</span>
    </div>
    <div class="task-meta"><span class="meta-left">${escapeHtml(meta.left)}</span><span class="meta-right">${escapeHtml(meta.right)}</span></div>
    ${showCurrent ? `<div class="task-current">正在下载：${escapeHtml(task.currentItem)}</div>` : ''}
    ${errorHtml}
  </div>`;
}

function applyTaskProgress(node, task) {
  const progress = progressInfo(task);
  const meta = metaText(task);
  const fill = node.querySelector('.progress-fill');
  if (fill) {
    fill.style.width = `${progress.percent}%`;
    fill.classList.toggle('indeterminate', progress.indeterminate);
  }
  const percentNode = node.querySelector('.progress-percent');
  if (percentNode) percentNode.textContent = progress.indeterminate ? '—' : `${Math.round(progress.percent)}%`;
  const left = node.querySelector('.meta-left');
  const right = node.querySelector('.meta-right');
  if (left) left.textContent = meta.left;
  if (right) right.textContent = meta.right;
  const title = task.title || task.filename || '未命名任务';
  let current = node.querySelector('.task-current');
  if (task.currentItem && task.currentItem !== title && ['downloading', 'pausing'].includes(task.status)) {
    if (!current) {
      current = document.createElement('div');
      current.className = 'task-current';
      const metaRow = node.querySelector('.task-meta');
      if (metaRow) metaRow.after(current);
    }
    current.textContent = `正在下载：${task.currentItem}`;
  } else if (current) {
    current.remove();
  }
}

function filterTasks(tasks) {
  let list = tasks;
  if (state.filter === 'active') list = list.filter((task) => ['downloading', 'pausing'].includes(task.status));
  else if (state.filter === 'queued') list = list.filter((task) => ['queued', 'paused'].includes(task.status));
  else if (state.filter === 'completed') list = list.filter((task) => task.status === 'completed');
  else if (state.filter === 'failed') list = list.filter((task) => ['error', 'canceled'].includes(task.status));
  const q = state.taskQuery.trim().toLowerCase();
  if (q) {
    list = list.filter((task) => [task.title, task.filename, task.url, task.urlsFile, task.uploader, task.siteLabel, task.error].filter(Boolean).join(' ').toLowerCase().includes(q));
  }
  return list;
}

function renderTaskStats() {
  const tasks = state.tasks;
  const active = tasks.filter((task) => ['downloading', 'pausing'].includes(task.status));
  const waiting = tasks.filter((task) => ['queued', 'paused'].includes(task.status));
  const completed = tasks.filter((task) => task.status === 'completed');
  const failed = tasks.filter((task) => ['error', 'canceled'].includes(task.status));
  const speed = active.reduce((sum, task) => sum + (Number(task.speed) || 0), 0);
  $('#statDownloading').textContent = active.length;
  $('#statSpeed').textContent = formatSpeed(speed);
  $('#statWaiting').textContent = waiting.length;
  $('#statCompleted').textContent = completed.length;
  $('#statFailed').textContent = failed.length;
  $('#tabCountAll').textContent = tasks.length;
  $('#tabCountActive').textContent = active.length;
  $('#tabCountQueued').textContent = waiting.length;
  $('#tabCountCompleted').textContent = completed.length;
  $('#tabCountFailed').textContent = failed.length;
  renderNavBadge();
}

function renderNavBadge() {
  const count = state.tasks.filter((task) => ['queued', 'downloading', 'pausing'].includes(task.status)).length;
  const badge = $('#navActiveCount');
  badge.textContent = count;
  badge.classList.toggle('zero', count === 0);
}

function renderTasks() {
  renderTaskStats();
  const visible = filterTasks(state.tasks);
  $('#taskList').innerHTML = visible.map(taskCardHtml).join('');
  const empty = $('#tasksEmpty');
  const isEmpty = visible.length === 0;
  empty.classList.toggle('hidden', !isEmpty);
  if (isEmpty) {
    const hasAny = state.tasks.length > 0;
    if (hasAny) {
      $('#tasksEmptyTitle').textContent = '没有匹配的任务';
      $('#tasksEmptyDesc').textContent = '换个关键词，或切换上方的状态筛选看看。';
      $('#tasksEmptyAdd').classList.add('hidden');
    } else {
      $('#tasksEmptyTitle').textContent = '还没有下载任务';
      $('#tasksEmptyDesc').textContent = '去首页粘贴一个视频链接，解析后即可开始下载。';
      $('#tasksEmptyAdd').classList.remove('hidden');
    }
  }
}

async function handleTaskAction(action, id) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  if (action === 'pause') await bridge.pauseTask(id);
  else if (action === 'resume') await bridge.resumeTask(id);
  else if (action === 'cancel') await bridge.cancelTask(id);
  else if (action === 'retry') await bridge.retryTask(id);
  else if (action === 'open') {
    const target = (task.outputs && task.outputs.length) ? task.outputs[0] : task.outputPath;
    if (!target) throw new Error('找不到可打开的文件');
    await bridge.openPath(target);
  } else if (action === 'folder') {
    const multi = Array.isArray(task.outputs) && task.outputs.length > 1;
    if (multi || !task.outputPath) await bridge.openPath(task.dir);
    else await bridge.showItem(task.outputPath);
  } else if (action === 'remove') {
    const active = ['downloading', 'queued', 'paused', 'pausing'].includes(task.status);
    if (active) {
      const ok = await confirmDialog({
        title: '移除任务',
        message: `“${task.title || task.filename}”仍在队列中。移除后下载会停止，已下载的分片会保留在下载目录中。`,
        confirmText: '移除任务',
        danger: true,
      });
      if (!ok) return;
    }
    await bridge.removeTask(id);
  }
}

function bindDownloadsEvents() {
  $('#taskTabs').addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (!tab) return;
    state.filter = tab.dataset.filter;
    $$('#taskTabs .tab').forEach((item) => item.classList.toggle('active', item === tab));
    renderTasks();
  });
  $('#taskSearch').addEventListener('input', (event) => {
    state.taskQuery = event.target.value;
    renderTasks();
  });
  $('#taskList').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    try { await handleTaskAction(button.dataset.action, button.dataset.id); }
    catch (err) { toast(errText(err), true); refreshMissing(true); }
  });
  bindCardContextMenu('#taskList', '.task-card', 'task', 'id');
  $('#pauseAllBtn').addEventListener('click', async () => {
    const list = state.tasks.filter((task) => ['downloading', 'queued'].includes(task.status));
    if (!list.length) { toast('没有正在下载或等待中的任务'); return; }
    try { await Promise.all(list.map((task) => bridge.pauseTask(task.id))); toast(`已暂停 ${list.length} 个任务`); }
    catch (err) { toast(errText(err), true); }
  });
  $('#resumeAllBtn').addEventListener('click', async () => {
    const list = state.tasks.filter((task) => ['paused', 'pausing'].includes(task.status));
    if (!list.length) { toast('没有已暂停的任务'); return; }
    try { await Promise.all(list.map((task) => bridge.resumeTask(task.id))); toast(`已继续 ${list.length} 个任务`); }
    catch (err) { toast(errText(err), true); }
  });
  $('#clearDoneBtn').addEventListener('click', async () => {
    const count = state.tasks.filter((task) => task.status === 'completed').length;
    if (!count) { toast('没有已完成的任务'); return; }
    const ok = await confirmDialog({
      title: '清除已完成任务',
      message: `将把 ${count} 个已完成任务从下载队列中移除。已下载的文件与「下载历史」记录都会保留。`,
      confirmText: '清除',
      danger: false,
    });
    if (!ok) return;
    try { await bridge.clearCompleted(); toast('已清除完成任务'); }
    catch (err) { toast(errText(err), true); }
  });
  $('#toHomeBtn').addEventListener('click', () => switchPage('home'));
  $('#tasksEmptyAdd').addEventListener('click', () => switchPage('home'));
}

/* ===================== 下载历史 ===================== */
function historyCardHtml(item) {
  const outputs = Array.isArray(item.outputs) && item.outputs.length ? item.outputs : (item.outputPath ? [item.outputPath] : []);
  const title = item.title || item.filename || '未命名视频';
  const site = item.siteLabel || item.site || '网络视频';
  const miss = missingInfo('history', item.historyId, true);
  const missClass = miss.missing ? ' missing' : (miss.partial ? ' partial-missing' : '');
  const metaParts = [];
  if (item.uploader) metaParts.push(item.uploader);
  if (item.completedAt || item.finishedAt) metaParts.push(formatDate(item.completedAt || item.finishedAt));
  metaParts.push(formatBytes(item.bytesDone || item.bytesTotal || 0));
  if (item.formatLabel) metaParts.push(item.formatLabel);
  metaParts.push(item.dir || '');
  const badges = [`<span class="badge site">${escapeHtml(site)}</span>`];
  if (item.formatLabel) badges.push(`<span class="badge">${escapeHtml(item.formatLabel)}</span>`);
  if (outputs.length > 1) badges.push(`<span class="badge purple">${outputs.length} 个文件</span>`);
  return `<div class="history-card${missClass}" data-hid="${escapeHtml(item.historyId)}">
    ${mediaThumbHtml(item)}
    <div class="history-main">
      <div class="history-title-row">
        <span class="history-title">${escapeHtml(title)}</span>
        ${badges.join('')}
        ${missingBadgeHtml(miss)}
      </div>
      <div class="history-meta">${metaParts.filter(Boolean).map(escapeHtml).join(' · ')}</div>
      <div class="history-path" title="${escapeHtml(outputs[0] || item.outputPath || '')}">${escapeHtml(outputs[0] || item.outputPath || '')}</div>
    </div>
    <div class="history-actions">
      <button class="btn ghost" data-haction="open" data-hid="${escapeHtml(item.historyId)}">${ICONS.file}<span>打开文件</span></button>
      <button class="btn ghost" data-haction="folder" data-hid="${escapeHtml(item.historyId)}">${ICONS.folder}<span>目录</span></button>
      <button class="btn ghost primary-ghost" data-haction="redownload" data-hid="${escapeHtml(item.historyId)}">${ICONS.retry}<span>重新下载</span></button>
      <button class="btn ghost" data-haction="delete" data-hid="${escapeHtml(item.historyId)}" title="删除记录">${ICONS.trash}</button>
    </div>
  </div>`;
}

function renderHistory() {
  const list = state.history || [];
  const siteOf = (item) => item.siteLabel || item.site || '网络视频';
  const sites = Array.from(new Set(list.map(siteOf))).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const select = $('#historySiteFilter');
  if (state.historySite !== 'all' && !sites.includes(state.historySite)) state.historySite = 'all';
  select.innerHTML = '<option value="all">全部站点</option>' + sites.map((site) => `<option value="${escapeHtml(site)}" ${state.historySite === site ? 'selected' : ''}>${escapeHtml(site)}</option>`).join('');
  select.value = state.historySite;

  const totalBytes = list.reduce((sum, item) => sum + (Number(item.bytesDone) || Number(item.bytesTotal) || 0), 0);
  const siteCounts = new Map();
  list.forEach((item) => { const site = siteOf(item); siteCounts.set(site, (siteCounts.get(site) || 0) + 1); });
  const topSite = Array.from(siteCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  $('#historyStats').innerHTML = `
    <div class="stat-tile">
      <div class="stat-icon blue">${ICONS.layers}</div>
      <div><div class="stat-label">累计完成</div><div class="stat-value">${list.length} <small>条</small></div></div>
    </div>
    <div class="stat-tile">
      <div class="stat-icon green">${ICONS.download}</div>
      <div><div class="stat-label">累计下载大小</div><div class="stat-value">${escapeHtml(formatBytes(totalBytes))}</div></div>
    </div>
    <div class="stat-tile">
      <div class="stat-icon purple">${ICONS.globe}</div>
      <div><div class="stat-label">最常用站点</div><div class="stat-value" style="font-size:17px">${topSite ? escapeHtml(topSite[0]) : '—'}</div></div>
      ${topSite ? `<div class="stat-side">${topSite[1]} 次</div>` : ''}
    </div>`;

  const query = state.historyQuery.trim().toLowerCase();
  const filtered = list.filter((item) => {
    if (state.historySite !== 'all' && siteOf(item) !== state.historySite) return false;
    if (!query) return true;
    const hay = [item.title, item.filename, item.siteLabel, item.site, item.uploader, item.dir, item.outputPath, outputsText(item)].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(query);
  });
  $('#historyList').innerHTML = filtered.map(historyCardHtml).join('');
  const empty = $('#historyEmpty');
  const isEmpty = filtered.length === 0;
  empty.classList.toggle('hidden', !isEmpty);
  if (isEmpty) {
    if (list.length > 0) {
      $('#historyEmptyTitle').textContent = '没有匹配的历史记录';
      $('#historyEmptyDesc').textContent = '换个关键词或站点筛选试试。';
      $('#historyEmptyAdd').classList.add('hidden');
    } else {
      $('#historyEmptyTitle').textContent = '暂无下载历史';
      $('#historyEmptyDesc').textContent = '完成一次视频下载后，记录会自动出现在这里，可随时重新下载或导出。';
      $('#historyEmptyAdd').classList.remove('hidden');
    }
  }
}

function outputsText(item) {
  return Array.isArray(item.outputs) ? item.outputs.join(' ') : '';
}

function bindHistoryEvents() {
  $('#historySearch').addEventListener('input', (event) => {
    state.historyQuery = event.target.value;
    renderHistory();
  });
  $('#historySiteFilter').addEventListener('change', (event) => {
    state.historySite = event.target.value;
    renderHistory();
  });
  $('#historyList').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-haction]');
    if (!button) return;
    const { haction, hid } = button.dataset;
    const item = state.history.find((record) => record.historyId === hid);
    if (!item) return;
    const outputs = Array.isArray(item.outputs) && item.outputs.length ? item.outputs : (item.outputPath ? [item.outputPath] : []);
    try {
      if (haction === 'open') {
        if (!outputs.length) throw new Error('找不到文件路径');
        await bridge.openPath(outputs[0]);
      } else if (haction === 'folder') {
        if (outputs.length > 1) await bridge.openPath(item.dir);
        else if (outputs.length === 1) await bridge.showItem(outputs[0]);
        else await bridge.openPath(item.dir);
      } else if (haction === 'redownload') {
        await bridge.redownloadHistory(hid);
        toast('已重新加入下载队列', 'success');
        switchPage('downloads');
      } else if (haction === 'delete') {
        const ok = await confirmDialog({ title: '删除历史记录', message: '只删除这条历史记录，不会删除已经下载到本地的文件。', confirmText: '删除记录', danger: true });
        if (ok) await bridge.removeHistory(hid);
      }
    } catch (err) {
      toast(errText(err), true);
      refreshMissing(true);
    }
  });
  bindCardContextMenu('#historyList', '.history-card', 'history', 'hid');
  $('#exportJsonBtn').addEventListener('click', () => exportHistory('json'));
  $('#exportCsvBtn').addEventListener('click', () => exportHistory('csv'));
  $('#clearHistoryBtn').addEventListener('click', async () => {
    if (!state.history.length) { toast('暂无历史记录'); return; }
    const ok = await confirmDialog({ title: '清空下载历史', message: `将清空全部 ${state.history.length} 条历史记录，不会删除已下载的文件。此操作不可撤销。`, confirmText: '清空历史', danger: true });
    if (!ok) return;
    try { await bridge.clearHistory(); toast('下载历史已清空'); }
    catch (err) { toast(errText(err), true); }
  });
  $('#historyEmptyAdd').addEventListener('click', () => switchPage('home'));
}

async function exportHistory(format) {
  if (!state.history.length) { toast('暂无历史记录可导出'); return; }
  try {
    const res = await bridge.exportHistory(format);
    if (res && res.saved) toast(`已导出 ${res.count} 条记录到 ${res.path}`, 'success');
  } catch (err) {
    toast(`导出失败：${errText(err)}`, true);
  }
}

/* ===================== 设置 ===================== */
function updateCookieRows() {
  const mode = $('#settingCookieMode').value;
  $('#cookieFileRow').classList.toggle('hidden', mode !== 'file');
  $('#cookieBrowserRow').classList.toggle('hidden', mode !== 'browser');
}

function cookieBridgeBrowserLabel(browser) {
  const names = { edge: 'Microsoft Edge', chrome: 'Google Chrome', chromium: 'Chromium', brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi', firefox: 'Firefox' };
  return names[String(browser || '').toLowerCase()] || String(browser || '浏览器');
}

function renderCookieBridgeStatus(status) {
  if (status) state.cookieBridgeStatus = status;
  const current = state.cookieBridgeStatus || {};
  const el = $('#cookieBridgeStatus');
  if (!el) return;
  if (!current.running) {
    el.textContent = '本地桥接服务未启动（不影响其他 Cookie 方式）';
    el.className = 'hint-inline warn';
    return;
  }
  const snaps = Array.isArray(current.snapshots) ? current.snapshots : [];
  if (!snaps.length) {
    el.textContent = '尚未同步：点击「复制安装步骤」，在已登录的 Edge / Chrome 中加载一次扩展即可';
    el.className = 'hint-inline warn';
    return;
  }
  const text = snaps.slice(0, 3).map((item) => {
    const time = item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '';
    return `${cookieBridgeBrowserLabel(item.browser)} ${Number(item.count) || 0} 条${time ? ` · ${time}` : ''}`;
  }).join('；');
  el.textContent = `已同步：${text}`;
  el.className = 'hint-inline ok';
}

async function refreshCookieBridgeStatus() {
  try {
    renderCookieBridgeStatus(await bridge.getCookieBridgeStatus());
  } catch (_) { /* ignore */ }
}

function cookieBridgeStepsText() {
  const status = state.cookieBridgeStatus || {};
  const dir = status.extensionDir || '';
  return [
    'OmniGrab Cookie 桥接扩展安装步骤（只需一次）：',
    '1. 在已登录 YouTube 等网站的 Edge 地址栏打开 edge://extensions（Chrome 打开 chrome://extensions），开启「开发人员模式 / 开发者模式」。',
    '2. 点击「加载解压缩的扩展 / 加载已解压的扩展程序」，选择文件夹：',
    `   ${dir || '（可在「设置 → 网络与 Cookie」点击「打开扩展文件夹」查看）'}`,
    '3. 安装后几秒内扩展会自动把该浏览器的 Cookie 同步给正在运行的 OmniGrab；也可点击工具栏的 OmniGrab Cookie Bridge 图标查看状态或点「立即同步」。',
    '4. 回到 OmniGrab 点击「重新解析」或任务「重试」即可；无需关闭浏览器、无需重新登录。',
    'Cookie 只通过本机 127.0.0.1 传输给 OmniGrab，不上传网络。',
  ].join('\n');
}

function setThemeSegActive(theme) {
  $$('#themeSeg button').forEach((btn) => btn.classList.toggle('active', btn.dataset.themeValue === theme));
}

function fillSettingsForm() {
  const s = state.settings || {};
  $('#settingDir').value = s.downloadDir || '';
  $('#settingProxy').value = s.proxyUrl || '';
  $('#settingReferer').value = s.referer || '';
  $('#settingUserAgent').value = s.userAgent || '';
  $('#settingPluginDir').value = s.ytdlpPluginDir || '';
  $('#settingFfmpeg').value = s.ffmpegPath || 'ffmpeg';
  $('#settingYtdlp').value = s.ytdlpPath || 'yt-dlp';
  $('#settingCookieMode').value = s.cookieMode || 'none';
  $('#settingCookieFile').value = s.cookieFile || '';
  $('#settingCookieBrowser').value = s.cookieBrowser || 'edge';
  $('#settingCookieProfile').value = s.cookieProfile || '';
  $('#settingConcurrent').value = s.maxConcurrentTasks || 2;
  $('#settingThreads').value = s.threadsPerTask || 6;
  $('#settingSpeed').value = s.speedLimitKBps ?? 0;
  $('#settingRetry').value = s.retryCount ?? 3;
  $('#settingTimeout').value = s.timeoutSec || 45;
  $('#settingNotify').checked = s.notifyOnComplete !== false;
  $('#settingClipboard').checked = s.clipboardMonitor !== false;
  $('#settingDefaultQuality').value = s.defaultQuality || 'best';
  $('#settingContainer').value = s.container === 'mkv' ? 'mkv' : 'mp4';
  $('#settingSubtitles').checked = Boolean(s.subtitles);
  $('#settingSubLangs').value = s.subLangs || 'zh-Hans,zh,en';
  $('#settingEmbedMetadata').checked = s.embedMetadata !== false;
  $('#settingEmbedThumbnail').checked = Boolean(s.embedThumbnail);
  setThemeSegActive(state.pendingTheme || s.theme || 'dark');
  updateCookieRows();
  ['#ytdlpCheckResult', '#ffmpegCheckResult', '#pluginDirHint'].forEach((sel) => {
    const node = $(sel);
    if (node) { node.textContent = ''; node.className = 'check-line'; }
  });
  updateInstallControls();
}

function setCheckLine(selector, ok, text) {
  const node = $(selector);
  if (!node) return;
  node.textContent = text;
  node.className = `check-line ${ok ? 'ok' : 'bad'}`;
}

function applySettingsSearch() {
  const q = state.settingsQuery.trim().toLowerCase();
  const cards = $$('#settingsInner .setting-card');
  let visible = 0;
  cards.forEach((card) => {
    const match = !q || card.textContent.toLowerCase().includes(q);
    card.classList.toggle('hidden', !match);
    if (match) visible += 1;
  });
  $('#settingsEmpty').classList.toggle('hidden', visible > 0 || !q);
}

async function checkTool(kind) {
  const isYtdlp = kind === 'ytdlp';
  const input = isYtdlp ? $('#settingYtdlp') : $('#settingFfmpeg');
  const line = isYtdlp ? '#ytdlpCheckResult' : '#ffmpegCheckResult';
  const value = input.value.trim() || (isYtdlp ? 'yt-dlp' : 'ffmpeg');
  const defaultName = isYtdlp ? 'yt-dlp' : 'ffmpeg';
  try {
    if (value === defaultName) {
      const fresh = await bridge.getTools();
      if (fresh) { state.tools = fresh; renderTools(); if (state.home.result) renderHomeResult(); }
      const info = isYtdlp ? state.tools.ytdlp : state.tools.ffmpeg;
      if (info && info.ok) setCheckLine(line, true, `可用：${info.version}（${info.sourceLabel}）`);
      else setCheckLine(line, false, `不可用：${(info && info.message) || '未找到'}`);
      return;
    }
    const res = await bridge.checkToolPath(kind, value);
    if (res.ok) setCheckLine(line, true, `可用：${res.version || res.message}`);
    else setCheckLine(line, false, `不可用：${res.message || '无法运行'}`);
  } catch (err) {
    setCheckLine(line, false, `检测失败：${errText(err)}`);
  }
}

async function saveSettings() {
  const dir = $('#settingDir').value.trim();
  if (!dir) { toast('请填写默认下载目录', true); $('#settingDir').focus(); return; }
  const payload = {
    downloadDir: dir,
    proxyUrl: $('#settingProxy').value.trim(),
    referer: $('#settingReferer').value.trim(),
    userAgent: $('#settingUserAgent').value.trim(),
    ytdlpPluginDir: $('#settingPluginDir').value.trim(),
    ffmpegPath: $('#settingFfmpeg').value.trim() || 'ffmpeg',
    ytdlpPath: $('#settingYtdlp').value.trim() || 'yt-dlp',
    cookieMode: $('#settingCookieMode').value,
    cookieFile: $('#settingCookieFile').value.trim(),
    cookieBrowser: $('#settingCookieBrowser').value,
    cookieProfile: $('#settingCookieProfile').value.trim(),
    maxConcurrentTasks: Math.max(1, Math.min(8, Number($('#settingConcurrent').value) || 2)),
    threadsPerTask: Math.max(1, Math.min(16, Number($('#settingThreads').value) || 6)),
    speedLimitKBps: Math.max(0, Number($('#settingSpeed').value) || 0),
    retryCount: Math.max(0, Math.min(10, Number($('#settingRetry').value) || 0)),
    timeoutSec: Math.max(5, Math.min(600, Number($('#settingTimeout').value) || 45)),
    notifyOnComplete: $('#settingNotify').checked,
    clipboardMonitor: $('#settingClipboard').checked,
    theme: state.pendingTheme || state.settings.theme || 'dark',
    defaultQuality: $('#settingDefaultQuality').value,
    container: $('#settingContainer').value === 'mkv' ? 'mkv' : 'mp4',
    subtitles: $('#settingSubtitles').checked,
    subLangs: $('#settingSubLangs').value.trim() || 'zh-Hans,zh,en',
    embedMetadata: $('#settingEmbedMetadata').checked,
    embedThumbnail: $('#settingEmbedThumbnail').checked,
  };
  const btn = $('#saveSettingsBtn');
  btn.disabled = true;
  try {
    const result = await bridge.saveSettings(payload);
    const saved = { ...result };
    const freshTools = saved._tools;
    delete saved._tools;
    state.settings = saved;
    state.pendingTheme = null;
    if (freshTools) state.tools = freshTools;
    applyTheme(saved.theme || 'dark');
    initHomeFromSettings(false);
    renderTools();
    if (state.home.result) renderHomeResult();
    fillSettingsForm();
    applySettingsSearch();
    toast('设置已保存', 'success');
  } catch (err) {
    toast(`保存失败：${errText(err)}`, true);
  } finally {
    btn.disabled = false;
  }
}

function bindSettingsEvents() {
  $('#browseSettingDir').addEventListener('click', async () => {
    const dir = await bridge.chooseDirectory();
    if (dir) $('#settingDir').value = dir;
  });
  $('#themeSeg').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-theme-value]');
    if (!btn) return;
    state.pendingTheme = btn.dataset.themeValue;
    applyTheme(state.pendingTheme);
    setThemeSegActive(state.pendingTheme);
  });
  $('#settingCookieMode').addEventListener('change', updateCookieRows);
  $('#browseCookieFile').addEventListener('click', async () => {
    const file = await bridge.chooseFile('cookie');
    if (file) $('#settingCookieFile').value = file;
  });
  $('#openCookieBridgeDir').addEventListener('click', async () => {
    try {
      const res = await bridge.openCookieBridgeDir();
      if (res && res.ok) toast('已打开 Cookie 桥接扩展文件夹', 'success');
      else toast(`打开失败：${(res && res.error) || '未知错误'}`, true);
    } catch (err) {
      toast(`打开失败：${errText(err)}`, true);
    }
  });
  $('#copyCookieBridgeSteps').addEventListener('click', async () => {
    if (!state.cookieBridgeStatus) await refreshCookieBridgeStatus();
    try {
      await bridge.copyText(cookieBridgeStepsText());
      toast('已复制安装步骤（含扩展文件夹路径）', 'success');
    } catch (err) {
      toast(`复制失败：${errText(err)}`, true);
    }
  });
  $('#saveSettingsBtn').addEventListener('click', saveSettings);
  $('#settingsSearch').addEventListener('input', (event) => {
    state.settingsQuery = event.target.value;
    applySettingsSearch();
  });
  $('#browseYtdlpBinary').addEventListener('click', async () => {
    const file = await bridge.chooseFile('binary');
    if (file) $('#settingYtdlp').value = file;
  });
  $('#browseFfmpegBinary').addEventListener('click', async () => {
    const file = await bridge.chooseFile('binary');
    if (file) $('#settingFfmpeg').value = file;
  });
  $('#checkYtdlpBtn').addEventListener('click', () => checkTool('ytdlp'));
  $('#checkFfmpegBtn').addEventListener('click', () => checkTool('ffmpeg'));
  $('#browsePluginDir').addEventListener('click', async () => {
    const dir = await bridge.chooseDirectory();
    if (dir) $('#settingPluginDir').value = dir;
  });
  $('#openPluginDirBtn').addEventListener('click', async () => {
    try {
      const dir = await bridge.openPluginDir($('#settingPluginDir').value.trim());
      if (dir && !$('#settingPluginDir').value.trim()) $('#settingPluginDir').value = dir;
      const hint = $('#pluginDirHint');
      if (hint) {
        hint.textContent = `已打开插件目录：${dir}（放入插件后请点击「保存设置」生效）`;
        hint.className = 'check-line ok';
      }
    } catch (err) {
      toast(`打开插件目录失败：${errText(err)}`, true);
    }
  });
  $('#installYtdlpBtn').addEventListener('click', installYtdlp);
  $('#openFfmpegSiteBtn').addEventListener('click', () => bridge.openExternal('https://ffmpeg.org/download.html').catch((err) => toast(errText(err), true)));
  $('#openLogsSettingBtn').addEventListener('click', () => bridge.openLogs().catch((err) => toast(errText(err), true)));
}

/* ===================== 直链与批量添加 ===================== */
function detectAutoType(url) {
  const clean = String(url || '').split(/[?#]/)[0].toLowerCase();
  if (clean.endsWith('.m3u8')) return 'hls';
  if (clean.endsWith('.mpd')) return 'dash';
  if (/\.(mp4|webm|mkv|mov|avi|flv|m4v|ts|mp3|m4a|flac|wav|ogg|opus|aac|zip|rar|7z|pdf|apk|exe|bin|iso)$/i.test(clean)) return 'http';
  return 'ytdlp';
}

function openDirectModal() {
  $('#directUrls').value = '';
  $('#directUrlsFile').value = '';
  $('#directDir').value = '';
  $('#directFilename').value = '';
  $('#directReferer').value = '';
  $('#directUserAgent').value = '';
  $('#directType').value = 'auto';
  $('#directCookieMode').value = 'inherit';
  openModal('directModal');
  setTimeout(() => $('#directUrls').focus(), 60);
}

async function submitDirect() {
  const lines = $('#directUrls').value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const urlsFile = $('#directUrlsFile').value.trim();
  const typeValue = $('#directType').value;
  const dir = $('#directDir').value.trim();
  const cookieMode = $('#directCookieMode').value;
  const filename = $('#directFilename').value.trim();
  const referer = $('#directReferer').value.trim();
  const userAgent = $('#directUserAgent').value.trim();
  const headerExtra = { ...(referer ? { referer } : {}), ...(userAgent ? { userAgent } : {}) };
  if (!lines.length && !urlsFile) { toast('请输入至少一个链接，或选择 URL 列表文件', true); return; }

  const inputs = [];
  if (urlsFile) {
    inputs.push({ urlsFile, url: lines[0] || '', type: 'ytdlp', dir, cookieMode, ...headerExtra });
  } else {
    const seen = new Set();
    let invalid = 0;
    for (const url of lines) {
      if (!/^https?:\/\//i.test(url)) { invalid += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      let type = typeValue === 'auto' ? detectAutoType(url) : typeValue;
      if (!['http', 'hls', 'dash', 'ytdlp'].includes(type)) type = 'ytdlp';
      const item = { url, type, dir, cookieMode, ...headerExtra };
      if (lines.length === 1 && filename) item.filename = filename;
      inputs.push(item);
    }
    if (!inputs.length) { toast('没有识别到有效的 http/https 链接', true); return; }
    if (invalid > 0) toast(`已忽略 ${invalid} 行无效内容`, true);
  }

  const btn = $('#directSubmit');
  btn.disabled = true;
  try {
    await bridge.addTasks(inputs);
    closeModal('directModal');
    toast(`已加入下载队列 · ${inputs.length} 个任务`, 'success');
    switchPage('downloads');
  } catch (err) {
    toast(errText(err), true);
  } finally {
    btn.disabled = false;
  }
}

function bindDirectEvents() {
  $('#browseUrlsFile').addEventListener('click', async () => {
    const file = await bridge.chooseFile('urls');
    if (file) $('#directUrlsFile').value = file;
  });
  $('#directDirBtn').addEventListener('click', async () => {
    const dir = await bridge.chooseDirectory();
    if (dir) $('#directDir').value = dir;
  });
  $('#directSubmit').addEventListener('click', submitDirect);
}

/* ===================== 网页嗅探 ===================== */
let sniffToastAt = 0;

const SNIFF_AUDIO_EXTS = new Set(['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus', 'aac']);
const SNIFF_AUDIO_LABELS = new Set(['MP3', 'M4A', 'FLAC', 'WAV', 'OGG', 'OPUS', 'AAC', 'AUDIO']);
const SNIFF_COMMON_VIDEO_EXTS = new Set(['webm', 'mov', 'mkv', 'flv', 'avi', 'wmv', 'ogv', '3gp', 'mpeg', 'mpg']);
const SNIFF_COMMON_VIDEO_LABELS = new Set(['WEBM', 'MOV', 'MKV', 'FLV', 'AVI', 'WMV', 'OGV', '3GP', 'MPEG', 'MPG']);

function sniffState() {
  return state.sniff.state || {};
}

function sniffItemIsAudio(item) {
  const ext = String(item.ext || '').toLowerCase();
  const label = String(item.label || '').toUpperCase();
  const ct = String(item.contentType || '').toLowerCase();
  return SNIFF_AUDIO_EXTS.has(ext) || SNIFF_AUDIO_LABELS.has(label) || ct.startsWith('audio/');
}

// 排序分组：0 MP4（兼容性最好）→ 1 其他常见视频格式 → 2 其他视频流 → 3 HLS → 4 DASH → 5 音频 → 6 其他
function sniffFormatPriority(item) {
  const kind = item.kind || '';
  const ext = String(item.ext || '').toLowerCase();
  const label = String(item.label || '').toUpperCase();
  const ct = String(item.contentType || '').toLowerCase();
  if (kind === 'http') {
    if (sniffItemIsAudio(item)) return 5;
    if (ext === 'mp4' || ext === 'm4v' || label === 'MP4' || label === 'M4V' || ct.includes('mp4')) return 0;
    if (SNIFF_COMMON_VIDEO_EXTS.has(ext) || SNIFF_COMMON_VIDEO_LABELS.has(label)) return 1;
    return 2;
  }
  if (kind === 'hls') return 3;
  if (kind === 'dash') return 4;
  return 6;
}

function sniffItemSize(item) {
  const size = Number(item.size);
  return Number.isFinite(size) && size > 0 ? size : 0;
}

// 常见视频格式优先，同格式内按容量从大到小；容量相同或未知时按捕获时间新的在前
function sortSniffItems(items) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const priorityDiff = sniffFormatPriority(a.item) - sniffFormatPriority(b.item);
      if (priorityDiff !== 0) return priorityDiff;
      const sizeDiff = sniffItemSize(b.item) - sniffItemSize(a.item);
      if (sizeDiff !== 0) return sizeDiff;
      const timeDiff = (Number(b.item.capturedAt) || 0) - (Number(a.item.capturedAt) || 0);
      if (timeDiff !== 0) return timeDiff;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}

function sniffFilteredItems() {
  const items = state.sniff.items;
  if (state.sniff.filter === 'all') return sortSniffItems(items);
  return sortSniffItems(items.filter((item) => item.kind === state.sniff.filter));
}

function sniffItemHtml(item) {
  const checked = state.sniff.selected.has(item.id);
  const name = item.kind === 'http' && item.file ? item.file : (item.pageTitle || item.file || item.host || '媒体');
  const meta = [];
  if (item.host) meta.push(item.host);
  if (item.pageTitle) meta.push(`页面：${item.pageTitle}`);
  if (item.referer) meta.push(`Referer：${item.referer}`);
  meta.push(formatDate(item.capturedAt));
  const sizeText = item.kind === 'http' && item.size > 0
    ? `<span class="sniff-size">${escapeHtml(formatBytes(item.size))}</span>`
    : '';
  return `<div class="sniff-item ${checked ? 'selected' : ''}" data-id="${escapeHtml(item.id)}">
    <label class="sniff-check"><input type="checkbox" data-sniff-check="${escapeHtml(item.id)}" ${checked ? 'checked' : ''} aria-label="选择该媒体" /></label>
    <div class="sniff-main">
      <div class="sniff-item-head">
        <span class="sniff-badge k-${escapeHtml(item.kind)}">${escapeHtml(item.label || String(item.kind).toUpperCase())}</span>
        <span class="sniff-item-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
        ${sizeText}
        ${item.hasCookies ? '<span class="sniff-chip">含 Cookie</span>' : ''}
      </div>
      <div class="sniff-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div>
      <div class="sniff-meta">${meta.map((text) => `<span title="${escapeHtml(text)}">${escapeHtml(text)}</span>`).join('')}</div>
    </div>
    <div class="sniff-item-actions">
      <button class="btn primary sm" data-sniff-action="download" data-id="${escapeHtml(item.id)}">下载</button>
      <button class="btn ghost sm" data-sniff-action="copy" data-id="${escapeHtml(item.id)}">复制链接</button>
      <button class="icon-btn sm" data-sniff-action="remove" data-id="${escapeHtml(item.id)}" title="移除这条">×</button>
    </div>
  </div>`;
}

function updateSniffWindowState() {
  const st = sniffState();
  const label = $('#sniffWindowState');
  if (!label) return;
  const open = Boolean(st.open);
  label.classList.toggle('live', open);
  if (!open) label.textContent = '嗅探窗口未打开';
  else if (st.loading) label.textContent = '页面加载中…';
  else if (st.pageUrl) label.textContent = `正在嗅探：${st.pageTitle || st.pageUrl}`;
  else label.textContent = '嗅探窗口已打开 · 在窗口地址栏输入网址';
  $('#sniffOpenBtn').textContent = open ? '在嗅探窗口中打开' : '打开嗅探浏览器';
  $('#sniffCloseBtn').disabled = !open;
}

function updateSniffSelection() {
  const visible = sniffFilteredItems();
  const selectedCount = visible.filter((item) => state.sniff.selected.has(item.id)).length;
  const selectAll = $('#sniffSelectAll');
  if (selectAll) {
    selectAll.checked = visible.length > 0 && selectedCount === visible.length;
    selectAll.indeterminate = selectedCount > 0 && selectedCount < visible.length;
  }
  const btn = $('#sniffDownloadSelected');
  if (btn) {
    btn.disabled = selectedCount === 0;
    btn.textContent = `下载所选 (${selectedCount})`;
  }
}

function renderSniffBadge() {
  const badge = $('#navSniffCount');
  if (!badge) return;
  const count = state.sniff.items.length;
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.classList.toggle('zero', count === 0);
}

function sniffDisplayTitle() {
  const st = sniffState();
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const live = clean(st.pageTitle);
  if (live) return { title: live, loading: false, hasPage: true };
  if (st.open) return { title: '', loading: Boolean(st.loading), hasPage: Boolean(st.pageUrl) || Boolean(st.loading) };
  // 嗅探窗口关闭后沿用最后一次捕获的页面标题
  const item = state.sniff.items.find((it) => clean(it.pageTitle));
  if (item) return { title: clean(item.pageTitle), loading: false, hasPage: true };
  return { title: '', loading: false, hasPage: false };
}

function updateSniffTitleBar() {
  const row = $('#sniffTitleRow');
  const text = $('#sniffTitleText');
  if (!row || !text) return;
  const st = sniffState();
  const info = sniffDisplayTitle();
  row.classList.toggle('hidden', !info.hasPage && !info.title);
  let display = info.title;
  if (!display && info.loading) display = '页面加载中，正在获取标题…';
  else if (!display && st.open && st.pageUrl) display = '未能识别页面标题，将使用链接文件名';
  else if (!display) display = '尚未嗅探页面';
  text.textContent = display;
  text.title = info.title && st.pageUrl ? `${info.title}\n${st.pageUrl}` : (info.title || st.pageUrl || '');
  row.classList.toggle('muted', !info.title);
}

function renderSniff() {
  if (!$('#sniffList')) return;
  const items = state.sniff.items;
  updateSniffTitleBar();
  $('#sniffCountAll').textContent = items.length;
  $('#sniffCountHls').textContent = items.filter((it) => it.kind === 'hls').length;
  $('#sniffCountDash').textContent = items.filter((it) => it.kind === 'dash').length;
  $('#sniffCountHttp').textContent = items.filter((it) => it.kind === 'http').length;
  $$('#sniffTabs .tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.sniffFilter === state.sniff.filter));

  const visible = sniffFilteredItems();
  $('#sniffList').innerHTML = visible.map(sniffItemHtml).join('');
  const empty = $('#sniffEmpty');
  const isEmpty = visible.length === 0;
  empty.classList.toggle('hidden', !isEmpty);
  if (isEmpty) {
    if (items.length > 0) {
      $('#sniffEmptyTitle').textContent = '当前筛选下没有媒体';
      $('#sniffEmptyDesc').textContent = '切换到「全部」或其他类型标签看看。';
      $('#sniffEmptyOpen').classList.add('hidden');
    } else {
      $('#sniffEmptyTitle').textContent = '还没有捕获到媒体地址';
      $('#sniffEmptyDesc').textContent = '在上方输入网页地址并打开嗅探浏览器，在页面里开始播放视频后，媒体地址会实时出现在这里。DRM 加密内容无法通过此方式下载。';
      $('#sniffEmptyOpen').classList.remove('hidden');
    }
  }
  updateSniffWindowState();
  updateSniffSelection();
  renderSniffBadge();
}

function selectedVisibleSniffIds() {
  return sniffFilteredItems().filter((item) => state.sniff.selected.has(item.id)).map((item) => item.id);
}

function applySniffState(snapshot) {
  if (!snapshot) return;
  state.sniff.state = snapshot;
  if (state.page === 'sniff') renderSniff();
  else {
    renderSniffBadge();
    updateSniffWindowState();
  }
}

async function openSniffer() {
  const url = $('#sniffUrlInput').value.trim();
  if (url && !/^https?:\/\//i.test(url) && !/^[\w-]+(\.[\w-]+)+/.test(url) && !/^localhost(:\d+)?/i.test(url)) {
    toast('请输入有效的网页地址（以 http:// 或 https:// 开头）', true);
    return;
  }
  try {
    const snapshot = await bridge.openSniffer(url);
    if (snapshot) applySniffState(snapshot);
    if (snapshot && snapshot.error) toast(snapshot.error, true);
  } catch (err) {
    toast(errText(err), true);
  }
}

async function downloadSniffItems(ids) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) { toast('请先勾选要下载的媒体', true); return; }
  const btn = $('#sniffDownloadSelected');
  if (btn) btn.disabled = true;
  try {
    const res = await bridge.downloadSniffed(list);
    toast(`已加入下载队列 · ${res.count} 个任务，可在「下载管理」查看进度`, 'success');
    list.forEach((id) => state.sniff.selected.delete(id));
    renderSniff();
  } catch (err) {
    toast(errText(err), true);
    updateSniffSelection();
  }
}

function bindSniffEvents() {
  $('#sniffOpenBtn').addEventListener('click', openSniffer);
  $('#sniffEmptyOpen').addEventListener('click', openSniffer);
  $('#sniffUrlInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); openSniffer(); }
  });
  $('#sniffCloseBtn').addEventListener('click', async () => {
    try {
      const snapshot = await bridge.closeSniffer();
      if (snapshot) applySniffState(snapshot);
      toast('已关闭嗅探窗口');
    } catch (err) { toast(errText(err), true); }
  });
  $('#sniffClearBtn').addEventListener('click', async () => {
    if (!state.sniff.items.length) { toast('嗅探列表已经是空的'); return; }
    const ok = await confirmDialog({
      title: '清空嗅探列表',
      message: `将移除当前捕获到的 ${state.sniff.items.length} 条媒体地址（不影响已加入下载队列的任务）。`,
      confirmText: '清空',
      danger: true,
    });
    if (!ok) return;
    try {
      const items = await bridge.clearSniffed();
      state.sniff.items = Array.isArray(items) ? items : [];
      state.sniff.selected.clear();
      renderSniff();
    } catch (err) { toast(errText(err), true); }
  });
  $('#sniffTabs').addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (!tab) return;
    state.sniff.filter = tab.dataset.sniffFilter || 'all';
    renderSniff();
  });
  $('#sniffSelectAll').addEventListener('change', (event) => {
    const visible = sniffFilteredItems();
    if (event.target.checked) visible.forEach((item) => state.sniff.selected.add(item.id));
    else visible.forEach((item) => state.sniff.selected.delete(item.id));
    renderSniff();
  });
  $('#sniffDownloadSelected').addEventListener('click', () => downloadSniffItems(selectedVisibleSniffIds()));
  $('#sniffList').addEventListener('change', (event) => {
    const box = event.target.closest('[data-sniff-check]');
    if (!box) return;
    const id = box.dataset.sniffCheck;
    if (box.checked) state.sniff.selected.add(id);
    else state.sniff.selected.delete(id);
    const card = box.closest('.sniff-item');
    if (card) card.classList.toggle('selected', box.checked);
    updateSniffSelection();
  });
  $('#sniffList').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-sniff-action]');
    if (!button) return;
    const id = button.dataset.id;
    const item = state.sniff.items.find((it) => it.id === id);
    if (!item) return;
    if (button.dataset.sniffAction === 'download') { await downloadSniffItems([id]); return; }
    if (button.dataset.sniffAction === 'copy') {
      try { await bridge.copyText(item.url); toast('已复制媒体链接', 'success'); }
      catch (err) { toast(errText(err), true); }
      return;
    }
    if (button.dataset.sniffAction === 'remove') {
      try {
        const items = await bridge.removeSniffed(id);
        state.sniff.items = Array.isArray(items) ? items : [];
        state.sniff.selected.delete(id);
        renderSniff();
      } catch (err) { toast(errText(err), true); }
    }
  });
}

/* ===================== 剪贴板 ===================== */
function bindClipboardEvents() {
  $('#clipboardDismiss').addEventListener('click', () => $('#clipboardBar').classList.add('hidden'));
  $('#clipboardAnalyze').addEventListener('click', async () => {
    const url = state.clipboard;
    $('#clipboardBar').classList.add('hidden');
    if (!url) return;
    switchPage('home');
    $('#urlInput').value = url;
    await analyze(url);
  });
  bridge.on('clipboard-link', (url) => {
    state.clipboard = url;
    $('#clipboardUrl').textContent = url;
    $('#clipboardBar').classList.remove('hidden');
  });
}

function bindCardContextMenu(containerSelector, cardSelector, kind, idKey) {
  const container = $(containerSelector);
  if (!container) return;
  container.addEventListener('contextmenu', async (event) => {
    const card = event.target.closest(cardSelector);
    if (!card) return;
    event.preventDefault();
    const id = card.dataset[idKey];
    if (!id) return;
    try { await bridge.showMediaMenu({ kind, id }); }
    catch (err) { toast(errText(err), true); }
  });
}

/* ===================== 全局事件与桥接 ===================== */
function bindBridgeEvents() {
  bridge.on('tasks', (tasks) => {
    state.tasks = Array.isArray(tasks) ? tasks : [];
    if (state.page === 'downloads') renderTasks();
    else renderTaskStats();
  });
  bridge.on('task-progress', (task) => {
    if (!task) return;
    upsertTask(task);
    renderTaskStats();
    if (state.page === 'downloads') {
      const node = $(`.task-card[data-id="${task.id}"]`);
      if (node) applyTaskProgress(node, task);
    }
  });
  bridge.on('task-status', (task) => {
    if (!task) return;
    upsertTask(task);
    renderTaskStats();
  });
  bridge.on('history', (history) => {
    state.history = Array.isArray(history) ? history : [];
    if (state.page === 'history') renderHistory();
  });
  bridge.on('thumb-updated', () => scheduleThumbRefresh());
  bridge.on('tool-status', (tools) => {
    if (!tools) return;
    state.tools = tools;
    renderTools();
    if (state.home.result) renderHomeResult();
  });
  bridge.on('tool-progress', handleToolProgress);
  bridge.on('log', (message) => toast(String(message), true));

  bridge.on('sniff:items', (items) => {
    const next = Array.isArray(items) ? items : [];
    const prev = state.sniff.items.length;
    state.sniff.items = next;
    const ids = new Set(next.map((item) => item.id));
    Array.from(state.sniff.selected).forEach((id) => { if (!ids.has(id)) state.sniff.selected.delete(id); });
    if (state.page === 'sniff') renderSniff();
    else renderSniffBadge();
    if (next.length > prev && state.page !== 'sniff') {
      const now = Date.now();
      if (now - sniffToastAt > 3500) {
        sniffToastAt = now;
        toast(`网页嗅探捕获到新媒体地址（共 ${next.length} 条），可到「网页嗅探」查看`);
      }
    }
  });
  bridge.on('sniff:state', (snapshot) => applySniffState(snapshot));
  bridge.on('sniff:focus-page', () => switchPage('sniff'));
  bridge.on('cookie-bridge-status', (status) => renderCookieBridgeStatus(status));
}

function bindGlobalEvents() {
  // 缩略图加载成功/失败：失败时移除 <img>，露出底下的占位图标
  document.addEventListener('load', (event) => {
    const img = event.target;
    if (img && img.classList && img.classList.contains('thumb-img')) img.classList.add('loaded');
  }, true);
  document.addEventListener('error', (event) => {
    const img = event.target;
    if (!img || !img.classList || !img.classList.contains('thumb-img')) return;
    const box = img.closest('.media-thumb');
    if (box) box.classList.add('no-thumb');
    img.remove();
  }, true);
  window.addEventListener('focus', () => {
    if (state.page === 'downloads' || state.page === 'history') refreshMissing(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (state.page === 'downloads' || state.page === 'history') refreshMissing(true);
  });
  $('#nav').addEventListener('click', (event) => {
    const item = event.target.closest('.nav-item');
    if (!item) return;
    switchPage(item.dataset.page);
  });
  document.addEventListener('click', (event) => {
    const closer = event.target.closest('[data-close]');
    if (!closer) return;
    const id = closer.dataset.close;
    if (id === 'confirmModal') resolveConfirm(false);
    else closeModal(id);
  });
  $('#confirmOk').addEventListener('click', () => resolveConfirm(true));
  $('#confirmCancel').addEventListener('click', () => resolveConfirm(false));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('#confirmModal').classList.contains('hidden')) { resolveConfirm(false); return; }
    if (!$('#directModal').classList.contains('hidden')) { closeModal('directModal'); return; }
    const bar = $('#clipboardBar');
    if (!bar.classList.contains('hidden')) bar.classList.add('hidden');
  });
}

function bindEvents() {
  bindGlobalEvents();
  bindHomeEvents();
  bindDownloadsEvents();
  bindHistoryEvents();
  bindSettingsEvents();
  bindDirectEvents();
  bindSniffEvents();
  bindClipboardEvents();
  bindBridgeEvents();
}

/* ===================== 启动 ===================== */
async function init() {
  let boot;
  try {
    boot = await bridge.getBootstrap();
  } catch (err) {
    toast(`启动失败：${errText(err)}`, true);
    return;
  }
  state.settings = boot.settings || {};
  state.tasks = Array.isArray(boot.tasks) ? boot.tasks : [];
  state.history = Array.isArray(boot.history) ? boot.history : [];
  state.missing = {
    tasks: (boot.missing && boot.missing.tasks) || {},
    history: (boot.missing && boot.missing.history) || {},
  };
  state.tools = boot.tools || {};
  state.version = boot.version || '2.9.5';
  state.theme = state.settings.theme || 'dark';
  applyTheme(state.theme);
  initHomeFromSettings(true);
  $('#versionTag').textContent = `v${state.version}`;
  $('#aboutVersion').textContent = `v${state.version}`;
  bindEvents();
  renderTools();
  renderTasks();
  renderHistory();
  fillSettingsForm();
  renderHomeResult();
  renderNavBadge();
  renderSniff();
  refreshCookieBridgeStatus();
  setInterval(() => {
    if (document.hidden) return;
    if (state.page === 'downloads' || state.page === 'history') refreshMissing();
  }, 4000);
  Promise.all([bridge.getSniffState(), bridge.getSniffItems()])
    .then(([snapshot, items]) => {
      state.sniff.items = Array.isArray(items) ? items : [];
      if (snapshot) state.sniff.state = snapshot;
      renderSniff();
    })
    .catch(() => { /* 嗅探状态获取失败不影响主流程 */ });
}

init();
