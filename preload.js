'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const channels = [
  'tasks', 'task-progress', 'task-status', 'history', 'tool-progress', 'tool-status', 'log', 'clipboard-link',
  'thumb-updated', 'cookie-bridge-status',
  'sniff:items', 'sniff:state', 'sniff:focus-page', 'sniff:focus-address',
];

contextBridge.exposeInMainWorld('api', {
  getBootstrap: () => ipcRenderer.invoke('app-ready'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),

  addTask: (input) => ipcRenderer.invoke('task:add', input),
  addTasks: (inputs) => ipcRenderer.invoke('task:addBatch', inputs),
  pauseTask: (id) => ipcRenderer.invoke('task:pause', id),
  resumeTask: (id) => ipcRenderer.invoke('task:resume', id),
  cancelTask: (id) => ipcRenderer.invoke('task:cancel', id),
  retryTask: (id) => ipcRenderer.invoke('task:retry', id),
  removeTask: (id) => ipcRenderer.invoke('task:remove', id),
  clearCompleted: () => ipcRenderer.invoke('tasks:clearCompleted'),

  analyze: (payload) => ipcRenderer.invoke('ytdlp:analyze', payload),
  cancelAnalyze: () => ipcRenderer.invoke('ytdlp:analyze-cancel'),

  getHistory: () => ipcRenderer.invoke('history:get'),
  removeHistory: (historyId) => ipcRenderer.invoke('history:remove', historyId),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  redownloadHistory: (historyId) => ipcRenderer.invoke('history:redownload', historyId),
  exportHistory: (format) => ipcRenderer.invoke('history:export', format),

  // 缩略图与文件删除检测
  checkMissing: (force) => ipcRenderer.invoke('media:check-missing', Boolean(force)),
  ensureThumbs: (limit) => ipcRenderer.invoke('media:ensure-thumbs', limit),
  showMediaMenu: (payload) => ipcRenderer.invoke('media:context-menu', payload),

  getTools: () => ipcRenderer.invoke('tools:get'),
  checkToolPath: (kind, value) => ipcRenderer.invoke('tools:check-path', kind, value),
  installYtdlp: () => ipcRenderer.invoke('tools:install-ytdlp'),
  openPluginDir: (dir) => ipcRenderer.invoke('ytdlp:open-plugin-dir', dir),
  getCookieBridgeStatus: () => ipcRenderer.invoke('cookie-bridge:status'),
  openCookieBridgeDir: () => ipcRenderer.invoke('cookie-bridge:open-dir'),

  chooseDirectory: () => ipcRenderer.invoke('dialog:directory'),
  chooseFile: (kind) => ipcRenderer.invoke('dialog:file', kind),
  openPath: (target) => ipcRenderer.invoke('shell:openPath', target),
  showItem: (target) => ipcRenderer.invoke('shell:showItem', target),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  openLogs: () => ipcRenderer.invoke('app:openLogs'),

  // 网页嗅探
  openSniffer: (url) => ipcRenderer.invoke('sniff:open', url),
  closeSniffer: () => ipcRenderer.invoke('sniff:close'),
  getSniffState: () => ipcRenderer.invoke('sniff:state'),
  getSniffItems: () => ipcRenderer.invoke('sniff:items'),
  sniffNav: (action, value) => ipcRenderer.invoke('sniff:nav', action, value),
  downloadSniffed: (ids, dir) => ipcRenderer.invoke('sniff:download', { ids, dir }),
  clearSniffed: () => ipcRenderer.invoke('sniff:clear'),
  removeSniffed: (id) => ipcRenderer.invoke('sniff:remove', id),
  focusMainOnSniff: () => ipcRenderer.invoke('sniff:focus-main'),

  checkFfmpeg: (ffmpegPath) => ipcRenderer.invoke('ffmpeg:check', ffmpegPath),
  checkYtdlp: (ytdlpPath) => ipcRenderer.invoke('ytdlp:check', ytdlpPath),

  on: (channel, callback) => {
    if (!channels.includes(channel)) return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
