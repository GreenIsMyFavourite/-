'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ensureDir } = require('./utils');

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, value) {
  const text = JSON.stringify(value, null, 2);
  const tmp = `${file}.tmp`;
  let lastError = null;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
  } catch (err) {
    lastError = err;
  }
  if (!lastError) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        lastError = err;
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) break;
        // Windows 下目标文件可能被杀毒软件/索引服务短暂占用：等待后重试
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
      }
    }
  }
  // 原子替换失败时退回直接覆盖写入，避免一次临时占用导致设置/历史保存失败
  try {
    fs.writeFileSync(file, text, 'utf8');
  } catch (err) {
    throw lastError || err;
  }
  try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
}

const HISTORY_LIMIT = 500;

class Store {
  constructor(userDataDir, defaultDownloadDir) {
    ensureDir(userDataDir);
    this.userDataDir = userDataDir;
    this.settingsPath = path.join(userDataDir, 'settings.json');
    this.tasksPath = path.join(userDataDir, 'tasks.json');
    this.historyPath = path.join(userDataDir, 'history.json');
    const defaults = {
      downloadDir: defaultDownloadDir,
      ffmpegPath: 'ffmpeg',
      ytdlpPath: 'yt-dlp',
      proxyUrl: '',
      cookieMode: 'none',
      cookieFile: '',
      cookieBrowser: 'edge',
      cookieProfile: '',
      maxConcurrentTasks: 2,
      threadsPerTask: 6,
      speedLimitKBps: 0,
      retryCount: 3,
      timeoutSec: 45,
      notifyOnComplete: true,
      autoStart: true,
      // v2 新增
      theme: 'dark',
      clipboardMonitor: true,
      defaultQuality: 'best',
      container: 'mp4',
      subtitles: false,
      subLangs: 'zh-Hans,zh,en',
      embedMetadata: true,
      embedThumbnail: false,
      // 请求头与 yt-dlp 插件（用于 yt-dlp 未直接支持的站点）
      referer: '',
      userAgent: '',
      ytdlpPluginDir: path.join(userDataDir, 'yt-dlp-plugins'),
    };
    this.settings = { ...defaults, ...readJson(this.settingsPath, {}) };
    const rawTasks = readJson(this.tasksPath, []);
    this.tasks = (Array.isArray(rawTasks) ? rawTasks : []).filter((task) => task && typeof task === 'object').map((task) => ({
      ...task,
      status: ['downloading', 'queued', 'pausing'].includes(task.status) ? 'queued' : task.status,
      bytesDone: task.bytesDone || 0,
      percent: task.percent || 0,
      speed: 0,
      eta: 0,
      currentItem: '',
      error: task.error ? String(task.error).slice(0, 800) : '',
      errorRaw: task.status === 'error' ? String(task.errorRaw || '').slice(0, 4000) : '',
    }));
    this.history = readJson(this.historyPath, []);
    if (!Array.isArray(this.history)) this.history = [];
    this.history = this.history.filter((item) => item && typeof item === 'object');
    if (this.history.length > HISTORY_LIMIT) this.history = this.history.slice(0, HISTORY_LIMIT);
  }

  saveSettings(settings) {
    this.settings = { ...this.settings, ...(settings && typeof settings === 'object' ? settings : {}) };
    writeJson(this.settingsPath, this.settings);
    return this.settings;
  }

  saveTasks(tasks) {
    this.tasks = tasks.map((task) => {
      const clean = {};
      for (const [key, value] of Object.entries(task)) {
        if (!key.startsWith('_')) clean[key] = value;
      }
      return clean;
    });
    writeJson(this.tasksPath, this.tasks);
  }

  saveHistory(history) {
    this.history = history.slice(0, HISTORY_LIMIT);
    writeJson(this.historyPath, this.history);
    return this.history;
  }

  addHistory(record) {
    this.history = [record, ...this.history.filter((item) => item.historyId !== record.historyId)].slice(0, HISTORY_LIMIT);
    writeJson(this.historyPath, this.history);
    return this.history;
  }

  removeHistory(historyId) {
    this.history = this.history.filter((item) => item.historyId !== historyId);
    writeJson(this.historyPath, this.history);
    return this.history;
  }

  clearHistory() {
    this.history = [];
    writeJson(this.historyPath, this.history);
    return this.history;
  }
}

module.exports = { Store, HISTORY_LIMIT };
