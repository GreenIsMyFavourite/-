'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { RateLimiter } = require('./rate-limiter');
const {
  uid, sleep, detectType, sanitizeFilename, filenameFromUrl, CancelError, PauseError,
  stripKnownExt, cleanHeaderValue,
} = require('./utils');
const { isCookieDbLocked, isCookieDecryptFailed, isLoginRequired, canFallbackToDirect: isDirectFallbackText } = require('./errors');
const {
  MediaStore, thumbKeyFor, missingState, firstExistingOutput,
} = require('./media-store');
const HttpDownloader = require('./downloaders/http');
const HlsDownloader = require('./downloaders/hls');
const DashDownloader = require('./downloaders/dash');
const YtdlpDownloader = require('./downloaders/ytdlp');

const DOWNLOADERS = {
  http: HttpDownloader, hls: HlsDownloader, dash: DashDownloader, ytdlp: YtdlpDownloader,
};
const AUDIO_FORMATS = new Set(['mp3', 'm4a', 'flac', 'wav', 'aac', 'opus']);
// 任务列表上限：超出时保留所有进行中/等待中的任务，并按时间从新到旧保留已完成/失败/取消的任务
const MAX_TASKS = 300;
const MAX_ERROR_RAW = 4000;
const ACTIVE_STATUSES = new Set(['downloading', 'pausing', 'queued', 'paused']);

function clampErrorRaw(value) {
  const text = String(value || '');
  return text.length > MAX_ERROR_RAW ? `${text.slice(0, MAX_ERROR_RAW)}…` : text;
}

function cleanHttpUrl(value) {
  const text = String(value ?? '').trim();
  return /^https?:\/\//i.test(text) ? text : '';
}

// 代理链路异常（TLS 被重置、CDN 无法经代理访问等）：用于判断是否值得改直连再试一次
function canFallbackToDirect(err) {
  const text = `${(err && err.message) || ''}\n${(err && err.raw) || ''}`;
  return isDirectFallbackText(text);
}

// 记住「该站点经代理无法下载、直连才成功」的结论，同一代理设置下后续任务直接走直连
function taskHostKey(task) {
  try {
    const raw = String((task && task.url) || '').trim();
    if (!raw) return '';
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

class TaskController {
  constructor() {
    this.paused = false;
    this.canceled = false;
    this.waiters = [];
    this._ac = new AbortController();
    this.signal = this._ac.signal;
    this._pauseAc = new AbortController();
    this.pauseSignal = this._pauseAc.signal;
  }

  check() {
    if (this.canceled) throw new CancelError();
    if (this.paused) throw new PauseError();
  }

  setPaused(value) {
    const next = Boolean(value);
    if (next === this.paused) return;
    this.paused = next;
    if (next) {
      try { this._pauseAc.abort(new PauseError()); } catch (_) { /* ignore */ }
      this._release();
    } else {
      this._pauseAc = new AbortController();
      this.pauseSignal = this._pauseAc.signal;
      this._release();
    }
  }

  cancel() {
    if (this.canceled) return;
    this.canceled = true;
    try { this._ac.abort(new CancelError()); } catch (_) { /* ignore */ }
    this._release();
  }

  async waitIfPaused() {
    while (this.paused && !this.canceled) {
      await new Promise((resolve) => {
        let timer = null;
        const done = () => {
          if (timer) { clearTimeout(timer); timer = null; }
          const index = this.waiters.indexOf(done);
          if (index >= 0) this.waiters.splice(index, 1);
          resolve();
        };
        this.waiters.push(done);
        timer = setTimeout(done, 300);
      });
    }
    this.check();
  }

  _release() {
    const waiters = this.waiters.splice(0);
    waiters.forEach((resolve) => resolve());
  }
}

class DownloadManager extends EventEmitter {
  constructor(store, options = {}) {
    super();
    this.store = store;
    this.tools = options.tools || {};
    this.tasks = store.tasks;
    this.history = store.history || [];
    this.limiter = new RateLimiter(this.settings.speedLimitKBps * 1024);
    this.running = 0;
    this._batching = 0;
    this._directHosts = new Map();
    // EventEmitter 的 'error' 事件在没有监听器时会抛出并覆盖真实任务错误（如测试/脚本直接使用 manager 时）
    this.on('error', () => {});
    this.media = options.media || new MediaStore({
      getDir: () => (this.settings && this.settings.downloadDir) || '',
      getFfmpeg: () => {
        const ff = this.tools && this.tools.ffmpeg;
        return (ff && ff.ok && (ff.runPath || ff.path)) || (this.settings && this.settings.ffmpegPath) || 'ffmpeg';
      },
      log: (message) => this.emit('log', message),
    });
    this._missingCache = null;
    // 下载阶段因浏览器占用/加密导致无 Cookie 重试后仍要求登录时，由主进程提供的交互钩子：
    // 询问用户是否关闭浏览器并自动重试（返回 true 表示已关闭，可继续重试）
    this._cookiePrompt = null;
    this._ensureRecordKeys();
    this.pruneTasks();
    this._pruneThumbs();
  }

  // 旧版本保存的任务/历史没有 thumbKey，按链接补算，保证升级后也能展示缩略图
  _ensureRecordKeys() {
    for (const record of [...this.tasks, ...this.history]) {
      if (!record || typeof record !== 'object') continue;
      if (!record.thumbKey && record.url) record.thumbKey = thumbKeyFor(record.url, record.playlistIndex || 0);
    }
  }

  _pruneThumbs() {
    if (!this.media || typeof this.media.prune !== 'function') return;
    const run = () => { try { this.media.prune(this.thumbKeysInUse()); } catch (_) { /* ignore */ } };
    const timer = setTimeout(run, 1500);
    if (timer.unref) timer.unref();
  }

  thumbKeysInUse() {
    const keys = new Set();
    for (const record of [...this.tasks, ...this.history]) {
      if (record && record.thumbKey) keys.add(record.thumbKey);
    }
    return keys;
  }

  _warmThumb(record) {
    if (!this.media || !record || !record.thumbKey) return;
    try {
      const job = this.media.ensureThumb(record);
      if (job && typeof job.catch === 'function') job.catch(() => { /* 缩略图失败不影响任务 */ });
    } catch (_) { /* ignore */ }
  }

  // 检测已完成任务与历史记录对应的文件是否被用户删除（结果缓存 800ms，配合界面轮询）
  checkMissing(force = false) {
    const now = Date.now();
    if (!force && this._missingCache && now - this._missingCache.at < 800) return this._missingCache.data;
    const tasks = {};
    for (const task of this.tasks) {
      if (!task || task.status !== 'completed') continue;
      const state = missingState(task);
      if (state.missing || state.partial) {
        tasks[task.id] = { missing: state.missing, partial: state.partial, missingCount: state.missingCount, total: state.total };
      }
    }
    const history = {};
    for (const item of this.history) {
      if (!item) continue;
      const state = missingState(item);
      if (state.missing || state.partial) {
        history[item.historyId] = { missing: state.missing, partial: state.partial, missingCount: state.missingCount, total: state.total };
      }
    }
    const data = { tasks, history };
    this._missingCache = { at: now, data };
    return data;
  }

  // 为旧记录补齐缩略图（界面进入下载管理/下载历史时调用），每次限制数量避免阻塞
  ensureThumbnails(limit = 120) {
    const max = Math.max(1, Math.min(500, Number(limit) || 120));
    const seen = new Set();
    let queued = 0;
    const consider = (record) => {
      if (queued >= max || !record || !record.thumbKey || seen.has(record.thumbKey)) return;
      if (this.media.has(record.thumbKey)) return;
      const hasRemote = /^https?:\/\//i.test(String(record.thumbnail || ''));
      const hasFile = Boolean(firstExistingOutput(record));
      if (!hasRemote && !hasFile) return;
      seen.add(record.thumbKey);
      queued += 1;
      this._warmThumb(record);
    };
    for (const task of this.tasks) consider(task);
    for (const item of this.history) consider(item);
    return queued;
  }

  // 清理过旧的非活动任务，避免 tasks.json 与界面列表无限增长
  pruneTasks(protectId = '') {
    if (this.tasks.length <= MAX_TASKS) return false;
    const activeCount = this.tasks.filter((task) => ACTIVE_STATUSES.has(task.status) || task.id === protectId).length;
    const finishedBudget = Math.max(0, MAX_TASKS - activeCount);
    let finishedKept = 0;
    const drop = new Set();
    for (const task of this.tasks) {
      if (ACTIVE_STATUSES.has(task.status) || task.id === protectId) continue;
      if (finishedKept < finishedBudget) { finishedKept += 1; continue; }
      drop.add(task.id);
    }
    if (!drop.size) return false;
    this.tasks = this.tasks.filter((task) => !drop.has(task.id));
    return true;
  }

  get settings() {
    return this.store.settings;
  }

  setTools(tools) {
    this.tools = tools || {};
  }

  setCookiePrompt(handler) {
    this._cookiePrompt = typeof handler === 'function' ? handler : null;
  }

  getTask(id) {
    return this.tasks.find((task) => task.id === id);
  }

  snapshot(task) {
    const copy = {};
    for (const [key, value] of Object.entries(task)) {
      if (!key.startsWith('_')) copy[key] = value;
    }
    return copy;
  }

  list() {
    return this.tasks.map((task) => this.snapshot(task));
  }

  listHistory() {
    return this.history.map((item) => ({ ...item }));
  }

  persist() {
    // 磁盘写入失败（如文件被短暂占用、磁盘已满）不应中断下载调度
    try {
      this.store.saveTasks(this.tasks);
    } catch (err) {
      this.emit('log', `保存任务列表失败：${err.message}`);
    }
  }

  emitEvent(type, task, extra = {}) {
    const payload = { ...this.snapshot(task), ...extra };
    this.emit(type, payload);
    if (['status', 'completed', 'error'].includes(type)) this.emit('change', this.list());
  }

  addHistory(task) {
    const record = { ...this.snapshot(task), historyId: uid(), completedAt: Date.now() };
    this.history = this.store.addHistory(record);
    this.emit('history', this.listHistory());
    return record;
  }

  removeHistory(historyId) {
    this.history = this.store.removeHistory(historyId);
    this.emit('history', this.listHistory());
  }

  clearHistory() {
    this.history = this.store.clearHistory();
    this.emit('history', this.listHistory());
  }

  redownloadHistory(historyId) {
    const record = this.history.find((item) => item.historyId === historyId);
    if (!record) throw new Error('历史记录不存在');
    const request = record.request || {
      url: record.url, urlsFile: record.urlsFile, type: record.type, dir: record.dir,
      title: record.title, uploader: record.uploader, duration: record.duration,
      site: record.site, siteLabel: record.siteLabel, cookieMode: record.cookieMode,
      audioOnly: record.audioOnly, audioFormat: record.audioFormat, container: record.container,
      heightCap: record.heightCap, formatSelector: record.formatSelector, subtitles: record.subtitles,
      subLangs: record.subLangs, embedMetadata: record.embedMetadata, embedThumbnail: record.embedThumbnail,
      referer: record.referer, userAgent: record.userAgent, cookieHeader: record.cookieHeader,
      playlistIndex: record.playlistIndex, webpageUrl: record.webpageUrl, thumbnail: record.thumbnail,
    };
    return this.addTask({ ...request });
  }

  updateSettings(settings) {
    const prevProxy = String(this.settings.proxyUrl || '').trim();
    const saved = this.store.saveSettings(settings);
    if (String(this.settings.proxyUrl || '').trim() !== prevProxy) this._directHosts.clear();
    this.limiter.setRate(this.settings.speedLimitKBps * 1024);
    this.emit('change', this.list());
    this.schedule();
    return saved;
  }

  addTask(input) {
    const task = this.createTask(input);
    this.pruneTasks(task.id);
    if (!this._batching) {
      this.persist();
      this.emit('change', this.list());
      this.schedule();
    }
    this._warmThumb(task);
    return this.snapshot(task);
  }

  createTask(input) {
    const urlsFile = String(input.urlsFile || '').trim();
    const url = String(input.url || '').trim();
    // 批量模式（yt-dlp -a urls.txt）可不填单条 URL
    if (!urlsFile && !/^https?:\/\//i.test(url)) throw new Error('请输入以 http:// 或 https:// 开头的链接，或指定 URL 列表文件');
    const type = urlsFile ? 'ytdlp' : (input.type && input.type !== 'auto' ? input.type : detectType(url));
    if (!DOWNLOADERS[type]) throw new Error('无法识别链接类型，请选择 HTTP / HLS / DASH 或 yt-dlp');

    const dir = String(input.dir || this.settings.downloadDir).trim() || this.settings.downloadDir;
    const audioFormat = AUDIO_FORMATS.has(input.audioFormat) ? input.audioFormat : (input.audioOnly ? 'mp3' : '');
    const container = input.container === 'mkv' ? 'mkv' : 'mp4';
    const title = String(input.title || '').trim();

    let filename;
    let outputPath;
    let customFilename = false;

    if (type === 'ytdlp') {
      const predictedExt = input.audioOnly ? `.${audioFormat || 'mp3'}` : `.${container}`;
      if (input.filename && String(input.filename).trim()) {
        const clean = sanitizeFilename(input.filename, 'download');
        const stem = stripKnownExt(clean) || 'download';
        filename = `${sanitizeFilename(stem, 'download')}${predictedExt}`;
        customFilename = true;
      } else {
        const fallback = urlsFile ? path.basename(urlsFile, path.extname(urlsFile)) : filenameFromUrl(url, 'video');
        const stem = stripKnownExt(title || fallback) || 'download';
        filename = `${sanitizeFilename(stem, 'download')}${predictedExt}`;
      }
      outputPath = path.join(dir, filename);
    } else {
      let name = sanitizeFilename(input.filename || title || (urlsFile ? path.basename(urlsFile) : filenameFromUrl(url)), 'download');
      const ext = path.extname(name);
      if ((type === 'hls' || type === 'dash') && !ext) name += '.mp4';
      filename = name;
      outputPath = path.join(dir, filename);
    }

    const request = {
      url,
      urlsFile,
      type,
      dir,
      title,
      uploader: input.uploader || '',
      duration: Number(input.duration) || 0,
      site: input.site || '',
      siteLabel: input.siteLabel || '',
      cookieMode: input.cookieMode || 'inherit',
      audioOnly: Boolean(input.audioOnly),
      audioFormat,
      container,
      heightCap: Number(input.heightCap) || 0,
      formatSelector: input.formatSelector || '',
      playlistIndex: Number(input.playlistIndex) || 0,
      subtitles: Boolean(input.subtitles),
      subLangs: input.subLangs || '',
      embedMetadata: input.embedMetadata !== false,
      embedThumbnail: Boolean(input.embedThumbnail),
      referer: cleanHeaderValue(input.referer),
      userAgent: cleanHeaderValue(input.userAgent),
      // 网页嗅探带入的 Cookie（下载请求头；全局 Cookie 设置仍然独立生效）
      cookieHeader: cleanHeaderValue(input.cookieHeader),
      // 来源页面与封面：用于列表缩略图与右键复制链接
      webpageUrl: cleanHttpUrl(input.webpageUrl) || (type === 'ytdlp' ? url : ''),
      thumbnail: cleanHttpUrl(input.thumbnail),
      ...(customFilename ? { filename } : {}),
    };
    const thumbKey = thumbKeyFor(url, Number(input.playlistIndex) || 0);

    const task = {
      id: uid(),
      ...request,
      request: { ...request },
      thumbKey,
      filename,
      customFilename,
      outputPath,
      outputs: [],
      status: 'queued',
      bytesDone: 0,
      bytesTotal: 0,
      percent: 0,
      pieceDone: 0,
      pieceTotal: 0,
      speed: 0,
      eta: 0,
      error: '',
      errorRaw: '',
      attempt: 0,
      currentItem: '',
      formatLabel: String(input.formatLabel || input.qualityLabel || ''),
      variantIndex: Number.isInteger(input.variantIndex) ? input.variantIndex : -1,
      createdAt: Date.now(),
      finishedAt: 0,
    };
    this.tasks.unshift(task);
    return task;
  }

  addTasks(inputs) {
    const list = Array.isArray(inputs) ? inputs : [];
    if (!list.length) return [];
    const created = [];
    this._batching += 1;
    try {
      // 逆序加入，保证界面上的顺序与用户选择一致
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const task = this.createTask(list[i]);
        created.push(task);
        if (created.length % 100 === 0) this.pruneTasks(task.id);
      }
      if (created.length) this.pruneTasks(created[created.length - 1].id);
    } catch (err) {
      this._batching -= 1;
      if (created.length) {
        this.persist();
        this.emit('change', this.list());
        this.schedule();
      }
      throw err;
    }
    this._batching -= 1;
    if (created.length) {
      this.persist();
      this.emit('change', this.list());
      this.schedule();
      created.forEach((task) => this._warmThumb(task));
    }
    return created.map((task) => this.snapshot(task));
  }

  pause(id) {
    const task = this.getTask(id);
    if (!task) return;
    if (task.status === 'queued') {
      task.status = 'paused';
      task.speed = 0;
      this.persist();
      this.emitEvent('status', task);
      return;
    }
    if (task.status !== 'downloading') return;
    if (task.type === 'ytdlp') {
      // yt-dlp 不支持真正的暂停：结束进程并保留 .part 分片，继续时由 yt-dlp --continue 续传
      if (task._controller) {
        task._controller.setPaused(true);
        task.status = 'pausing';
        task.speed = 0;
        task.eta = 0;
        this.emitEvent('status', task);
      }
      return;
    }
    if (task._controller) task._controller.setPaused(true);
    task.status = 'paused';
    task.speed = 0;
    task.eta = 0;
    this.emitEvent('status', task);
  }

  resume(id) {
    const task = this.getTask(id);
    if (!task) return;
    if (task.status === 'pausing') {
      task._resumeAfterPause = true;
      return;
    }
    if (task.status !== 'paused') return;
    if (task._controller) {
      task._controller.setPaused(false);
      task.status = 'downloading';
      task.error = '';
      this.emitEvent('status', task);
    } else {
      task.status = 'queued';
      task.error = '';
      task.errorRaw = '';
      this.persist();
      this.emitEvent('status', task);
      this.schedule();
    }
  }

  cancel(id) {
    const task = this.getTask(id);
    if (!task) return;
    if (task._controller) {
      task._resumeAfterPause = false;
      task._controller.cancel();
    } else if (['queued', 'paused', 'error', 'pausing'].includes(task.status)) {
      task.status = 'canceled';
      task.finishedAt = Date.now();
      task.speed = 0;
      this.persist();
      this.emitEvent('status', task);
    }
  }

  retry(id) {
    const task = this.getTask(id);
    if (!task) return;
    // 正在下载/暂停中的任务不能直接重试，避免旧任务尚未退出时重复启动同一任务
    if (task._controller || ['downloading', 'pausing', 'queued', 'paused'].includes(task.status)) return;
    task.status = 'queued';
    task.bytesDone = 0;
    task.bytesTotal = 0;
    task.percent = 0;
    task.pieceDone = 0;
    task.pieceTotal = 0;
    task.speed = 0;
    task.eta = 0;
    task.error = '';
    task.errorRaw = '';
    task.attempt = 0;
    task.finishedAt = 0;
    task.currentItem = '';
    task.outputs = [];
    this.persist();
    this.emitEvent('status', task);
    this.schedule();
  }

  remove(id) {
    const task = this.getTask(id);
    if (!task) return;
    if (task._controller) {
      task._resumeAfterPause = false;
      task._controller.cancel();
    }
    this.tasks = this.tasks.filter((item) => item.id !== id);
    this.persist();
    this.emit('change', this.list());
  }

  clearCompleted() {
    this.tasks = this.tasks.filter((task) => !['completed', 'canceled'].includes(task.status));
    this.persist();
    this.emit('change', this.list());
  }

  // 退出应用前中止所有进行中的任务，避免 yt-dlp / ffmpeg 子进程变成孤儿继续占用文件与网络
  shutdown() {
    this._shuttingDown = true;
    for (const task of this.tasks) {
      if (!task._controller) continue;
      try { task._controller.cancel(); } catch (_) { /* ignore */ }
    }
  }

  schedule() {
    if (this._shuttingDown) return;
    const max = Math.max(1, Number(this.settings.maxConcurrentTasks) || 1);
    while (this.running < max) {
      const next = this.tasks.find((task) => task.status === 'queued');
      if (!next) break;
      this.running += 1;
      this.run(next).catch((err) => {
        this.running -= 1;
        this.emit('log', `调度异常：${err.message}`);
      });
    }
  }

  makeContext(task, controller) {
    const taskSettings = this.settings;
    let lastProgressEmit = 0;
    // 单条任务可覆盖全局 Referer / User-Agent；内置下载器与 yt-dlp 共用
    const referer = cleanHeaderValue(task.referer) || cleanHeaderValue(taskSettings.referer);
    const userAgent = cleanHeaderValue(task.userAgent) || cleanHeaderValue(taskSettings.userAgent);
    const cookieHeader = cleanHeaderValue(task.cookieHeader);
    const requestHeaders = {
      ...(userAgent ? { 'User-Agent': userAgent } : {}),
      ...(referer ? { Referer: referer } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    };
    return {
      task,
      settings: taskSettings,
      tools: this.tools,
      requestHeaders,
      limiter: this.limiter,
      signal: controller.signal,
      pauseSignal: controller.pauseSignal,
      waitFn: () => controller.waitIfPaused(),
      check: () => controller.check(),
      ffmpegPath: (this.tools.ffmpeg && this.tools.ffmpeg.ok && this.tools.ffmpeg.runPath)
        || taskSettings.ffmpegPath || 'ffmpeg',
      timeoutMs: Math.max(5, Number(taskSettings.timeoutSec) || 45) * 1000,
      onOutputPath: (paths, meta = {}) => {
        const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
        if (list.length) {
          task.outputs = Array.from(new Set([...(task.outputs || []), ...list]));
          task.outputPath = task.outputs[0];
          task.filename = task.outputs.length === 1
            ? path.basename(task.outputs[0])
            : `批量任务（${task.outputs.length} 个文件）`;
        } else if (meta && meta.directoryOnly) {
          task.outputPath = task.dir;
        }
        this.emitEvent('status', task);
      },
      onPiece(done, total) {
        task.pieceDone = Math.max(0, Number(done) || 0);
        task.pieceTotal = Math.max(0, Number(total) || 0);
        task._emitProgress && task._emitProgress();
      },
      onVariant: (variant) => {
        task.variant = variant;
        this.emitEvent('status', task);
      },
      onProgress(done, total, meta) {
        task.bytesDone = Math.max(0, Number(done) || 0);
        if (Number(total) > 0) task.bytesTotal = Number(total);
        const now = Date.now();
        if (meta && typeof meta === 'object') {
          if (Number.isFinite(meta.percent)) task.percent = Math.max(0, Math.min(100, meta.percent));
          if (Number.isFinite(meta.speed) && meta.speed > 0) task.speed = meta.speed;
          else if (task.percent >= 100) task.speed = 0;
          if (Number.isFinite(meta.eta)) task.eta = Math.max(0, meta.eta);
          if (meta.itemTitle) task.currentItem = meta.itemTitle;
        } else {
          const samples = task._samples || (task._samples = []);
          samples.push({ t: now, done: task.bytesDone });
          while (samples.length > 2 && now - samples[0].t > 2000) samples.shift();
          if (samples.length >= 2) {
            const first = samples[0];
            const last = samples[samples.length - 1];
            const dt = (last.t - first.t) / 1000;
            task.speed = dt > 0 ? Math.max(0, (last.done - first.done) / dt) : 0;
          }
          if (task.bytesTotal > 0 && task.speed > 0) {
            task.eta = Math.max(0, (task.bytesTotal - task.bytesDone) / task.speed);
          }
        }
        if (now - lastProgressEmit > 180) {
          lastProgressEmit = now;
          task._emitProgress && task._emitProgress();
        }
      },
    };
  }

  finalizeCompleted(task) {
    task.status = 'completed';
    task.percent = 100;
    task.speed = 0;
    task.eta = 0;
    task.currentItem = '';
    if (Array.isArray(task.outputs) && task.outputs.length) {
      const sizes = task.outputs.map((file) => {
        try { return fs.statSync(file).size; } catch (_) { return 0; }
      });
      const total = sizes.reduce((sum, size) => sum + size, 0);
      if (total > 0) {
        task.bytesDone = total;
        task.bytesTotal = total;
      }
      if (task.outputs.length === 1) {
        task.outputPath = task.outputs[0];
        task.filename = path.basename(task.outputs[0]);
      } else {
        task.filename = `批量任务（${task.outputs.length} 个文件）`;
      }
    } else if (task.outputPath && fs.existsSync(task.outputPath)) {
      const size = fs.statSync(task.outputPath).size;
      if (size > 0) {
        task.bytesDone = size;
        task.bytesTotal = size;
      }
    }
    task.finishedAt = Date.now();
  }

  async run(task) {
    const controller = new TaskController();
    task._controller = controller;
    task._samples = [];
    task._emitProgress = () => this.emitEvent('progress', task);
    task.status = 'downloading';
    task.startedAt = Date.now();
    task.error = '';
    task.errorRaw = '';
    task.speed = 0;
    task.eta = 0;
    task.percent = 0;
    task.currentItem = '';
    task.outputs = [];
    this.emitEvent('status', task);

    const maxAttempts = Math.max(1, Number(this.settings.retryCount) + 1);
    let lastError = null;
    const proxyUrl = String(this.settings.proxyUrl || '').trim();
    const hostKey = task.type === 'ytdlp' ? taskHostKey(task) : '';
    // 同一站点此前已经确认「代理走不通、直连可用」，本次直接直连，不再先失败一次
    if (proxyUrl && hostKey && this._directHosts.get(hostKey) === proxyUrl) task._noProxy = true;

    try {
      const ctx = this.makeContext(task, controller);
      const Downloader = DOWNLOADERS[task.type];
      if (!Downloader) throw Object.assign(new Error(`无法识别的下载类型：${task.type || '空'}`), { retryable: false });
      let attempt = 0;
      let finalErrorText = '';
      while (attempt < maxAttempts) {
        attempt += 1;
        task.attempt = attempt;
        try {
          await Downloader.download(ctx);
          controller.check();
          this.finalizeCompleted(task);
          this.addHistory(task);
          this.emitEvent('completed', task);
          this._warmThumb(task);
          lastError = null;
          break;
        } catch (err) {
          if (controller.canceled || err instanceof CancelError) throw err;
          if (err instanceof PauseError || controller.paused) throw new PauseError();
          finalErrorText = '';
          // 浏览器 Cookie 不可用（数据库被占用 / 应用绑定加密无法解密）：自动改为不带浏览器 Cookie 重试，不消耗重试次数
          const effectiveCookieMode = task.cookieMode && task.cookieMode !== 'inherit'
            ? task.cookieMode : this.settings.cookieMode;
          const cookieErrText = `${err.raw || ''}\n${err.message || ''}`;
          const cookieLocked = isCookieDbLocked(cookieErrText);
          const cookieDecrypt = !cookieLocked && isCookieDecryptFailed(cookieErrText);
          if (effectiveCookieMode === 'browser' && !task._noCookie && (cookieLocked || cookieDecrypt)) {
            task._noCookie = true;
            task._cookieSkipReason = cookieDecrypt ? 'decrypt' : 'locked';
            task.error = '';
            task.errorRaw = '';
            task.attempt = 0;
            attempt -= 1;
            this.emitEvent('status', task);
            this.emit('log', cookieDecrypt
              ? `任务 ${task.id} 无法解密浏览器 Cookie，已自动改为不带 Cookie 重试；如需登录态请安装 Cookie 桥接扩展或改用导出的 cookies.txt：${task.filename || task.title || ''}`
              : `任务 ${task.id} 浏览器 Cookie 数据库被占用，已自动改为不带 Cookie 重试；如需登录态请安装 Cookie 桥接扩展或改用 Cookie 文件：${task.filename || task.title || ''}`, { toast: false });
            await sleep(300);
            continue;
          }
          // 走代理时若视频 CDN 连接被中断（如哔哩哔哩的 PCDN 节点），自动改为直连并重新计次。
          // 这是自动切换，不把中间失败写成界面上的错误（仅记日志），避免用户看到「第 1/4 次失败」后其实又成功。
          if (proxyUrl && !task._noProxy && canFallbackToDirect(err)) {
            task._noProxy = true;
            if (hostKey) this._directHosts.set(hostKey, proxyUrl);
            task.error = '';
            task.errorRaw = '';
            task.attempt = 0;
            lastError = null;
            attempt -= 1;
            this.emitEvent('status', task);
            this.emit('log', `任务 ${task.id} 经代理下载失败（${err.message}），自动改为直连重试：${task.filename || task.title || ''}`, { toast: false });
            await sleep(300);
            continue;
          }
          lastError = err;
          const skippedCookieNeedsLogin = task._noCookie && isLoginRequired(cookieErrText);
          // 需要登录 Cookie 但不可用：浏览器 Cookie 被跳过、专用登录 Cookie 失效，或读取到的 Cookie 中没有站点登录态
          const cookieNeedsLogin = effectiveCookieMode === 'browser' && isLoginRequired(cookieErrText)
            && (task._noCookie || (!cookieLocked && !cookieDecrypt));
          // 与解析阶段一致：提示打开 OmniGrab 专用登录窗口登录一次后自动重新带 Cookie 下载，而不是直接失败
          if (cookieNeedsLogin && !task._cookiePromptTried && this._cookiePrompt) {
            task._cookiePromptTried = true;
            const promptReason = task._cookieSkipReason === 'decrypt'
              ? 'decrypt' : (task._cookieSkipReason === 'locked' ? 'locked' : 'missing');
            let handled = false;
            try {
              handled = await this._cookiePrompt({
                task: this.snapshot(task),
                browser: String(this.settings.cookieBrowser || '').trim(),
                reason: promptReason,
                signal: controller.signal,
              });
            } catch (promptErr) {
              this.emit('log', `处理 Cookie 弹窗失败：${promptErr.message}`, { toast: false });
            }
            // 等待登录期间任务可能已被取消/暂停：保持取消/暂停状态，不继续下载
            if (controller.canceled) throw new CancelError();
            if (controller.paused) throw new PauseError();
            if (handled) {
              task._noCookie = false;
              delete task._cookieSkipReason;
              task.error = '';
              task.errorRaw = '';
              task.attempt = 0;
              lastError = null;
              attempt -= 1;
              this.emitEvent('status', task);
              continue;
            }
          }
          const guidance = cookieNeedsLogin
            ? (task._cookiePromptTried
              ? '需要登录 Cookie，但未能完成登录：请点击任务上的「重试」，在提示中使用「Cookie 桥接扩展」（推荐，从正在运行的浏览器同步登录状态）或打开「专用登录窗口」登录一次，也可改用「设置 → 网络 → Cookie」的 cookies.txt'
              : (task._noCookie
                ? (task._cookieSkipReason === 'decrypt'
                  ? '需要登录 Cookie，但无法自动读取浏览器 Cookie（新版浏览器应用绑定加密或安全限制）：请点击「重试」，在提示中使用「Cookie 桥接扩展」从正在运行的浏览器同步（推荐），或打开「专用登录窗口」登录一次'
                  : '需要登录 Cookie，但浏览器正在运行占用了 Cookie 数据库，无法自动读取：请点击「重试」，在提示中使用「Cookie 桥接扩展」从正在运行的浏览器同步（推荐），或打开「专用登录窗口」登录一次')
                : '需要登录 Cookie，但当前 Cookie 中没有该站点的登录状态：请点击「重试」，在提示中使用「Cookie 桥接扩展」同步已登录浏览器的 Cookie（推荐），或打开「专用登录窗口」登录一次'))
            : '';
          task.error = clampErrorRaw(cookieNeedsLogin ? guidance : `第 ${attempt}/${maxAttempts} 次失败：${err.message}`);
          if (cookieNeedsLogin) finalErrorText = task.error;
          task.errorRaw = clampErrorRaw(err.raw || '');
          task.bytesDone = 0;
          task.bytesTotal = 0;
          task.percent = 0;
          task.speed = 0;
          task.eta = 0;
          this.emitEvent('status', task);
          if (err.retryable === false) break;
          if (attempt < maxAttempts) await sleep(700 * attempt);
        }
      }
      if (lastError) {
        task.status = 'error';
        task.error = clampErrorRaw(finalErrorText || lastError.message);
        task.errorRaw = clampErrorRaw(lastError.raw || '');
        task.speed = 0;
        task.eta = 0;
        task.finishedAt = Date.now();
        this.emitEvent('error', task);
      }
    } catch (err) {
      if (controller.canceled || err instanceof CancelError) {
        task.status = 'canceled';
        task.error = '';
        task.errorRaw = '';
      } else if (err instanceof PauseError || controller.paused) {
        task.status = 'paused';
        task.error = '';
        task.errorRaw = '';
      } else {
        task.status = 'error';
        task.error = clampErrorRaw(err.message);
        task.errorRaw = clampErrorRaw(err.raw || '');
      }
      task.speed = 0;
      task.eta = 0;
      if (task.status !== 'paused') task.finishedAt = Date.now();
      this.emitEvent('status', task);
    } finally {
      if (task._resumeAfterPause && task.status === 'paused') {
        task._resumeAfterPause = false;
        task.status = 'queued';
        task.error = '';
      }
      delete task._resumeAfterPause;
      delete task._controller;
      delete task._noProxy;
      delete task._noCookie;
      delete task._cookieSkipReason;
      delete task._cookiePromptTried;
      delete task._emitProgress;
      delete task._samples;
      this.running = Math.max(0, this.running - 1);
      this.pruneTasks(task.id);
      this.persist();
      try {
        // 任务可能在下载过程中被移除，此时不再广播状态，避免渲染进程把已移除的任务重新加回列表
        if (this.tasks.includes(task)) this.emitEvent('status', task);
      } catch (err) {
        this.emit('log', `广播任务状态失败：${err.message}`);
      }
      this.schedule();
    }
  }
}

module.exports = { DownloadManager, TaskController };
