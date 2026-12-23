'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, Notification, shell, Menu, clipboard, nativeTheme, protocol,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { Store } = require('./src/core/store');
const { DownloadManager } = require('./src/core/manager');
const { ToolManager } = require('./src/core/tools');
const { analyzeUrl } = require('./src/core/ytdlp');
const { getBrowserInfo, isBrowserRunning, closeBrowser } = require('./src/core/browser');
const { Sniffer } = require('./src/sniffer');
const { ensureDir, formatBytes } = require('./src/core/utils');
const { MediaStore, isThumbKey, mimeForThumbFile } = require('./src/core/media-store');
const { init: initLogger, log, getLogDir } = require('./src/core/logger');
const { migrateLegacyUserData } = require('./src/core/migrate');
const { setGlobalDispatcher, getGlobalDispatcher, ProxyAgent } = require('undici');

const THUMB_SCHEME = 'omnigrab-thumb';
// 自定义协议必须在 app ready 之前注册；用于在渲染层 <img> 中安全展示隐藏目录里的缩略图
protocol.registerSchemesAsPrivileged([{
  scheme: THUMB_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

if (process.platform === 'win32') app.setAppUserModelId('com.omnigrab.app');

// 可选便携数据模式：打包版 OmniGrab.exe 同目录下存在 data 文件夹时，把设置/历史/日志/嗅探会话存到该文件夹，
// 数据随文件夹一起移动；默认仍使用 %APPDATA%\OmniGrab（与开发版/旧版共享，拷贝给别人时不带个人数据）。
let portableDataDir = '';
if (app.isPackaged) {
  const candidate = path.join(path.dirname(process.execPath), 'data');
  try {
    if (fs.statSync(candidate).isDirectory()) {
      // 需要可写权限，避免放在只读位置（如 Program Files）时无法保存数据
      fs.accessSync(candidate, fs.constants.W_OK);
      app.setPath('userData', candidate);
      portableDataDir = candidate;
    }
  } catch (_) { /* 目录不存在或不可写时保持默认数据目录 */ }
}

let mainWindow = null;
let manager = null;
let store = null;
let tools = null;
let media = null;
let sniffer = null;
let installingYtdlp = false;
let analyzeAbort = null;
let analyzeSeq = 0;
let lastClipboard = '';
let clipboardTimer = null;
let toolsRefresh = null;

function send(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (!mainWindow.webContents.isDestroyed()) mainWindow.webContents.send(channel, payload);
  } catch (_) { /* 窗口关闭瞬间发送失败不影响主流程 */ }
}

// 同时发给主窗口与网页嗅探窗口（工具栏）
function sendAll(channel, payload) {
  send(channel, payload);
  if (sniffer) sniffer.sendToWindow(channel, payload);
}

// 清理异常退出遗留的 Cookie 临时副本（正常流程在解析/下载结束后立即删除）
function cleanupStaleCookieSnapshots() {
  try {
    const tmp = os.tmpdir();
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of fs.readdirSync(tmp)) {
      if (!name.startsWith('omnigrab-ck-') && !name.startsWith('omnigrab-cdp-')) continue;
      const full = path.join(tmp, name);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
}

function focusMainOnSniff() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  send('sniff:focus-page');
}

function notify(title, body) {
  if (!Notification.isSupported() || !store || !store.settings.notifyOnComplete) return;
  const text = String(body || '').length > 140 ? `${String(body).slice(0, 137)}…` : String(body || '');
  try { new Notification({ title, body: text }).show(); } catch (_) { /* ignore */ }
}

// 缩略图协议：omnigrab-thumb://t/<key> -> 读取 <下载目录>/.omnigrab/thumbs/<key>.<ext>
function registerMediaProtocol() {
  protocol.handle(THUMB_SCHEME, (request) => {
    try {
      const parsed = new URL(request.url);
      const key = decodeURIComponent(path.basename(parsed.pathname || ''));
      const file = media && isThumbKey(key) ? media.fileFor(key) : '';
      if (!file) return new Response('', { status: 404 });
      const body = fs.readFileSync(file);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': mimeForThumbFile(file),
          'Cache-Control': 'no-store',
        },
      });
    } catch (_) {
      return new Response('', { status: 404 });
    }
  });
}

function mediaOutputs(record) {
  const list = Array.isArray(record.outputs) ? record.outputs.filter(Boolean) : [];
  if (list.length) return list;
  return record.outputPath ? [record.outputPath] : [];
}

// 在任务/历史条目上右键：复制视频链接、打开页面、复制缩略图链接、重新拉取缩略图等
function showMediaContextMenu(win, record) {
  if (!record) return;
  const mediaUrl = String(record.url || '').trim();
  const pageUrl = String(record.webpageUrl || '').trim() || (record.type === 'ytdlp' ? mediaUrl : '');
  const thumbUrl = String(record.thumbnail || '').trim();
  const template = [];
  const copyItem = (label, text) => template.push({ label, click: () => clipboard.writeText(String(text)) });
  const isHttp = (text) => /^https?:\/\//i.test(String(text || ''));

  if (isHttp(pageUrl)) {
    copyItem('复制视频链接', pageUrl);
    template.push({
      label: '打开视频链接',
      click: () => { shell.openExternal(pageUrl).catch(() => { /* ignore */ }); },
    });
  }
  if (isHttp(mediaUrl) && mediaUrl !== pageUrl) {
    copyItem(pageUrl ? '复制媒体直链' : '复制视频链接', mediaUrl);
  }
  if (record.urlsFile) {
    copyItem('复制 URL 列表文件路径', record.urlsFile);
  }
  if (isHttp(thumbUrl)) copyItem('复制缩略图链接', thumbUrl);
  if (template.length) template.push({ type: 'separator' });

  const outputs = mediaOutputs(record);
  const existing = outputs.find((file) => {
    try { return fs.existsSync(file); } catch (_) { return false; }
  });
  if (existing) {
    template.push({ label: '打开文件', click: () => { shell.openPath(existing).catch(() => { /* ignore */ }); } });
    template.push({ label: '在文件夹中显示', click: () => shell.showItemInFolder(existing) });
  } else if (record.dir) {
    template.push({ label: '打开保存目录', click: () => { shell.openPath(record.dir).catch(() => { /* ignore */ }); } });
  }

  if (record.thumbKey || record.thumbnail || outputs.length) {
    template.push({ type: 'separator' });
    if (record.thumbKey) {
      template.push({
        label: '重新拉取缩略图',
        click: () => {
          if (media) media.refreshThumb(record).catch(() => { /* ignore */ });
        },
      });
      const thumbFile = media && media.fileFor(record.thumbKey);
      if (thumbFile) {
        template.push({ label: '在文件夹中显示缩略图', click: () => shell.showItemInFolder(thumbFile) });
      }
    }
  }
  if (!template.length) return;
  Menu.buildFromTemplate(template).popup({ window: win || undefined });
}

const defaultDispatcher = getGlobalDispatcher();
let currentProxy = '';
let activeProxyAgent = null;

function applyProxy(proxyUrl) {
  const url = String(proxyUrl || '').trim();
  if (url === currentProxy) return;
  const previousAgent = activeProxyAgent;
  try {
    if (url) {
      const agent = new ProxyAgent(url);
      setGlobalDispatcher(agent);
      activeProxyAgent = agent;
      log('INFO', `代理已启用：${url}`);
    } else {
      setGlobalDispatcher(defaultDispatcher);
      activeProxyAgent = null;
      log('INFO', '代理已关闭');
    }
    currentProxy = url;
    // 关闭旧代理连接池，避免频繁切换代理时残留连接
    if (previousAgent && typeof previousAgent.close === 'function') {
      try { Promise.resolve(previousAgent.close()).catch(() => { /* ignore */ }); } catch (_) { /* ignore */ }
    }
  } catch (err) {
    log('ERROR', `代理配置无效（${url}）：${err.message}`);
  }
}

function refreshTools() {
  if (toolsRefresh) return toolsRefresh;
  toolsRefresh = (async () => {
    const result = await tools.detectAll();
    manager.setTools(result);
    send('tool-status', result);
    return result;
  })().finally(() => { toolsRefresh = null; });
  return toolsRefresh;
}

function bindManagerEvents() {
  manager.on('change', (tasks) => send('tasks', tasks));
  manager.on('progress', (task) => send('task-progress', task));
  manager.on('status', (task) => {
    log('INFO', `${task.id} ${task.status} ${task.filename}${task.error ? ` · ${task.error}` : ''}`);
    send('task-status', task);
  });
  manager.on('completed', (task) => {
    log('INFO', `下载完成 ${task.filename} · ${task.bytesDone} 字节`);
    send('task-status', task);
    notify('下载完成', `${task.filename}（${formatBytes(task.bytesDone)}）`);
  });
  manager.on('error', (task) => {
    log('ERROR', `下载失败 ${task.filename} · ${task.error}${task.errorRaw ? ` · ${task.errorRaw}` : ''}`);
    send('task-status', task);
    notify('下载失败', `${task.filename}：${task.error}`);
  });
  manager.on('history', (history) => send('history', history));
  manager.on('log', (message, meta) => {
    log('WARN', message);
    // 自动回退（代理改直连、Cookie 跳过重试）只写日志，不当作错误弹窗打扰用户
    if (!meta || meta.toast !== false) send('log', message);
  });

  // 下载阶段 Cookie 被跳过但内容需要登录：与解析阶段一样，询问用户是否关闭浏览器后自动重试
  manager.setCookiePrompt(async ({ task, browser, reason }) => {
    if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return false;
    const key = String(browser || '').trim();
    if (!key) return false;
    const info = getBrowserInfo(key);
    if (!info || !info.processes.length) return false;
    try {
      if (!(await isBrowserRunning(key))) return false;
    } catch (_) { return false; }
    const name = (task && (task.filename || task.title)) || '该任务';
    const decryptCase = reason === 'decrypt';
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: [`关闭 ${info.label} 并重试`, '取消'],
      defaultId: 0,
      cancelId: 1,
      title: '需要登录 Cookie',
      message: decryptCase
        ? `下载「${name}」需要登录 Cookie，但当前无法自动解密 ${info.label} 的 Cookie（新版浏览器应用绑定加密），需要在 ${info.label} 未运行时读取登录态。`
        : `下载「${name}」需要登录 Cookie，但 ${info.label} 正在运行，占用了 Cookie 数据库。`,
      detail: `点击「关闭 ${info.label} 并重试」会结束所有 ${info.label} 进程（未保存的网页内容可能丢失），然后自动通过 ${info.label} 临时无界面实例读取 Cookie 并继续下载。\n也可以先手动完全退出 ${info.label}，再点任务上的「重试」；或在「设置 → 网络 → Cookie」改用浏览器插件导出的 cookies.txt。`,
      noLink: true,
    });
    if (choice.response !== 0) return false;
    log('WARN', `下载 ${name} 需要登录 Cookie，正在关闭 ${info.label} 以读取 Cookie`);
    const closed = await closeBrowser(key);
    if (!closed.ok) {
      log('WARN', `无法关闭 ${info.label}，未能读取 Cookie`);
      return false;
    }
    log('INFO', `已关闭 ${info.label}，自动重新读取 Cookie 并重试下载 ${name}`);
    return true;
  });
}

process.on('uncaughtException', (err) => log('FATAL', err.stack || err.message));
process.on('unhandledRejection', (err) => log('FATAL', `未处理的 Promise 拒绝：${err && err.stack ? err.stack : err}`));

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function historyToCsv(list) {
  const headers = ['完成时间', '标题', '站点', '上传者', '清晰度', '保存目录', '文件大小(字节)', '文件路径', '原链接'];
  const rows = list.map((item) => {
    const outputs = Array.isArray(item.outputs) && item.outputs.length ? item.outputs : [item.outputPath];
    return [
      new Date(item.completedAt || item.finishedAt || 0).toLocaleString('zh-CN'),
      item.title || item.filename || '',
      item.siteLabel || item.site || '',
      item.uploader || '',
      item.formatLabel || (item.audioOnly ? `仅音频 ${String(item.audioFormat || '').toUpperCase()}` : ''),
      item.dir || '',
      Number(item.bytesDone) || 0,
      outputs.filter(Boolean).join(' | '),
      item.url || '',
    ];
  });
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function bindIpc() {
  ipcMain.handle('app-ready', async () => {
    if (!tools.cache.ytdlp || !tools.cache.ytdlp.ok) {
      try { await refreshTools(); } catch (_) { /* ignore */ }
    }
    return {
      settings: store.settings,
      tasks: manager.list(),
      history: manager.listHistory(),
      missing: manager.checkMissing(true),
      version: app.getVersion(),
      platform: process.platform,
      tools: tools.cache,
    };
  });

  ipcMain.handle('settings:get', () => store.settings);
  ipcMain.handle('settings:save', async (_event, settings) => {
    const prevDir = String((store.settings && store.settings.downloadDir) || '').trim().toLowerCase();
    const result = manager.updateSettings(settings);
    const nextDir = String((result && result.downloadDir) || '').trim().toLowerCase();
    if (nextDir && nextDir !== prevDir) {
      // 下载目录变化后，缩略图隐藏目录跟随新目录；为已有记录补齐缩略图
      setTimeout(() => { try { manager.ensureThumbnails(60); } catch (_) { /* ignore */ } }, 200);
    }
    applyProxy(result.proxyUrl);
    nativeTheme.themeSource = result.theme === 'light' ? 'light' : (result.theme === 'system' ? 'system' : 'dark');
    try {
      // 若检测正在进行，等它结束后按新设置重新检测一次，避免返回旧设置下的结果
      if (toolsRefresh) await toolsRefresh.catch(() => { /* ignore */ });
      await refreshTools();
    } catch (err) { log('WARN', `刷新工具状态失败：${err.message}`); }
    if (sniffer) sniffer.emitState();
    if (sniffer) await sniffer.applyProxy();
    return { ...result, _tools: tools.cache };
  });

  ipcMain.handle('task:add', (_event, input) => manager.addTask(input));
  ipcMain.handle('task:addBatch', (_event, inputs) => manager.addTasks(inputs));
  ipcMain.handle('task:pause', (_event, id) => manager.pause(id));
  ipcMain.handle('task:resume', (_event, id) => manager.resume(id));
  ipcMain.handle('task:cancel', (_event, id) => manager.cancel(id));
  ipcMain.handle('task:retry', (_event, id) => manager.retry(id));
  ipcMain.handle('task:remove', (_event, id) => manager.remove(id));
  ipcMain.handle('tasks:clearCompleted', () => manager.clearCompleted());

  ipcMain.handle('history:get', () => manager.listHistory());
  ipcMain.handle('history:remove', (_event, historyId) => manager.removeHistory(historyId));
  ipcMain.handle('history:clear', () => manager.clearHistory());
  ipcMain.handle('history:redownload', (_event, historyId) => manager.redownloadHistory(historyId));

  // 媒体缩略图与文件存在性检测
  ipcMain.handle('media:check-missing', (_event, force) => manager.checkMissing(Boolean(force)));
  ipcMain.handle('media:ensure-thumbs', (_event, limit) => manager.ensureThumbnails(limit));
  ipcMain.handle('media:context-menu', (event, payload = {}) => {
    const kind = payload.kind === 'history' ? 'history' : 'task';
    const id = String(payload.id || '');
    const record = kind === 'history'
      ? manager.history.find((item) => item && item.historyId === id)
      : manager.getTask(id);
    if (!record) return false;
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    showMediaContextMenu(win, record);
    return true;
  });
  ipcMain.handle('history:export', async (_event, format) => {
    const isCsv = format === 'csv';
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出下载历史',
      defaultPath: path.join(app.getPath('downloads'), `omnigrab-history-${stamp}.${isCsv ? 'csv' : 'json'}`),
      filters: isCsv
        ? [{ name: 'CSV 表格', extensions: ['csv'] }]
        : [{ name: 'JSON 文件', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    const list = manager.listHistory();
    const content = isCsv ? historyToCsv(list) : JSON.stringify(list, null, 2);
    fs.writeFileSync(result.filePath, content, 'utf8');
    return { saved: true, path: result.filePath, count: list.length };
  });

  ipcMain.handle('ytdlp:analyze', async (_event, payload = {}) => {
    const url = String(payload.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: { message: '请输入以 http:// 或 https:// 开头的完整链接', hint: '', raw: '' } };
    }
    if (analyzeAbort) { try { analyzeAbort.abort(); } catch (_) { /* ignore */ } }
    analyzeSeq += 1;
    const seq = analyzeSeq;
    const ac = new AbortController();
    analyzeAbort = ac;
    const runAnalyze = () => analyzeUrl({
      url,
      settings: store.settings,
      tools: manager.tools,
      cookieMode: payload.cookieMode || 'inherit',
      signal: ac.signal,
    });
    try {
      if (!manager.tools.ytdlp || !manager.tools.ytdlp.ok) {
        try { await refreshTools(); } catch (_) { /* ignore */ }
      }
      let data;
      try {
        data = await runAnalyze();
      } catch (err) {
        // 浏览器占用 Cookie 数据库 / 新版 Edge 应用绑定加密需要临时读取：询问用户是否关闭浏览器后重新读取 Cookie
        const cookieErrCode = err && (err.code === 'cookie-locked-login' || err.code === 'cookie-decrypt-login') ? err.code : '';
        const info = cookieErrCode ? getBrowserInfo(err.browser) : null;
        const canPrompt = process.platform === 'win32' && info && info.processes.length
          && mainWindow && !mainWindow.isDestroyed() && seq === analyzeSeq;
        if (!canPrompt) throw err;
        const decryptCase = cookieErrCode === 'cookie-decrypt-login';
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          buttons: [`关闭 ${info.label} 并重试`, '取消'],
          defaultId: 0,
          cancelId: 1,
          title: '需要登录 Cookie',
          message: decryptCase
            ? `该内容需要登录 Cookie，但 ${info.label} 启用了新版应用绑定加密，需要在 ${info.label} 未运行时读取登录态。`
            : `该内容需要登录 Cookie，但 ${info.label} 正在运行，占用着 Cookie 数据库。`,
          detail: `点击「关闭 ${info.label} 并重试」会结束所有 ${info.label} 进程（未保存的网页内容可能丢失），然后自动通过 ${info.label} 临时无界面实例读取 Cookie 并继续解析。\n也可以先手动完全退出 ${info.label}，再点「重新解析」；或在「设置 → 网络 → Cookie」改用浏览器插件导出的 cookies.txt。`,
          noLink: true,
        });
        if (seq !== analyzeSeq) return { ok: false, canceled: true, error: { message: '', hint: '', raw: '' } };
        if (choice.response !== 0) throw err;
        log('WARN', `解析 ${url} 需要登录 Cookie，正在关闭 ${info.label} 以读取 Cookie`);
        const closed = await closeBrowser(err.browser);
        if (seq !== analyzeSeq) return { ok: false, canceled: true, error: { message: '', hint: '', raw: '' } };
        if (!closed.ok) {
          err.message = `未能关闭 ${info.label}，无法读取浏览器 Cookie`;
          err.hint = `请手动完全退出 ${info.label}（包括后台进程）后点击「重新解析」，或改用导出的 cookies.txt`;
          err.friendly = { message: err.message, hint: err.hint, retryable: false, raw: err.raw || '' };
          log('WARN', `无法关闭 ${info.label}，未能读取 Cookie`);
          throw err;
        }
        log('INFO', `已关闭 ${info.label}，重新读取浏览器 Cookie 解析 ${url}`);
        // 给浏览器残留进程一点退出时间，避免导出实例刚启动就被后台自启进程抢回占用
        await new Promise((resolve) => setTimeout(resolve, 400));
        try {
          data = await runAnalyze();
        } catch (retryErr) {
          if (retryErr && (retryErr.code === 'cookie-locked-login' || retryErr.code === 'cookie-decrypt-login')) {
            const stillDecrypt = retryErr.code === 'cookie-decrypt-login';
            retryErr.message = `已关闭 ${info.label}，但仍无法读取浏览器 Cookie`;
            retryErr.hint = `请确认 ${info.label} 没有在后台自动重启（可在任务管理器结束残留进程），稍等几秒后点击「重新解析」；也可在「设置 → 网络 → Cookie」改用浏览器插件导出的 cookies.txt`;
            retryErr.code = '';
            retryErr.friendly = { message: retryErr.message, hint: retryErr.hint, retryable: false, raw: retryErr.raw || '' };
            log('WARN', `关闭 ${info.label} 后重新解析仍无法读取 Cookie（${stillDecrypt ? '解密失败' : '数据库仍被占用'}）`);
          }
          throw retryErr;
        }
        if (data) data.browserClosedForCookies = info.label;
      }
      if (seq !== analyzeSeq) return { ok: false, canceled: true, error: { message: '', hint: '', raw: '' } };
      if (data.cookieSkipped) {
        log('WARN', data.cookieSkippedReason === 'decrypt'
          ? `解析 ${url} 时浏览器 Cookie 无法解密，已自动跳过浏览器 Cookie 重试`
          : `解析 ${url} 时浏览器 Cookie 数据库被占用，已自动跳过浏览器 Cookie 重试`);
      }
      if (data.cookieExtracted) log('INFO', `解析 ${url} 时已读取浏览器登录 Cookie（句柄副本或浏览器临时实例）`);
      if (data.proxyBypassed) log('WARN', `解析 ${url} 时经代理失败，已自动改为直连重试`);
      log('INFO', `解析成功：${data.title}（${data.isPlaylist ? `${data.entryCount} 项列表` : `${data.maxHeight || '?'}P`}）`);
      return { ok: true, data };
    } catch (err) {
      if (seq !== analyzeSeq || (ac.signal.aborted && !err.raw)) {
        return { ok: false, canceled: true, error: { message: '', hint: '', raw: '' } };
      }
      const message = (err.friendly && err.friendly.message) || err.message || '解析失败';
      const hint = (err.friendly && err.friendly.hint) || err.hint || '';
      const raw = err.raw || (err.friendly && err.friendly.raw) || '';
      log('WARN', `解析失败 ${url} · ${message}${raw ? ` · ${raw}` : ''}`);
      return { ok: false, error: { message, hint, raw } };
    } finally {
      if (analyzeAbort === ac) analyzeAbort = null;
    }
  });

  ipcMain.handle('ytdlp:analyze-cancel', () => {
    analyzeSeq += 1;
    if (analyzeAbort) { try { analyzeAbort.abort(); } catch (_) { /* ignore */ } }
    return true;
  });

  ipcMain.handle('tools:get', () => refreshTools());
  ipcMain.handle('tools:check-path', (_event, kind, value) => tools.checkPath(kind, value));
  ipcMain.handle('ytdlp:open-plugin-dir', async (_event, dir) => {
    const target = String(dir || '').trim()
      || String(store.settings.ytdlpPluginDir || '').trim()
      || path.join(app.getPath('userData'), 'yt-dlp-plugins');
    ensureDir(target);
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
    return target;
  });
  ipcMain.handle('tools:install-ytdlp', async () => {
    if (installingYtdlp) return { ok: false, error: 'yt-dlp 正在安装中，请稍候' };
    installingYtdlp = true;
    try {
      log('INFO', '开始安装 / 更新 yt-dlp');
      const info = await tools.installYtdlp((progress) => send('tool-progress', progress));
      // installYtdlp 内部已重新检测全部工具并刷新 tools.cache，这里同步给下载管理器与界面即可
      manager.setTools(tools.cache);
      send('tool-status', tools.cache);
      log('INFO', `yt-dlp 安装完成：${info.version}`);
      return { ok: true, info };
    } catch (err) {
      log('ERROR', `yt-dlp 安装失败：${err.message}`);
      send('tool-progress', { phase: 'error', percent: 0, message: err.message });
      return { ok: false, error: err.message };
    } finally {
      installingYtdlp = false;
    }
  });

  ipcMain.handle('dialog:directory', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择下载目录',
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:file', async (_event, kind = 'cookie') => {
    if (!mainWindow) return null;
    const filters = kind === 'urls'
      ? [{ name: 'URL 列表', extensions: ['txt'] }, { name: '所有文件', extensions: ['*'] }]
      : kind === 'binary'
        ? [{ name: '可执行文件', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }, { name: '所有文件', extensions: ['*'] }]
        : [{ name: 'Cookie 文件', extensions: ['txt', 'cookies'] }, { name: '所有文件', extensions: ['*'] }];
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      title: kind === 'urls' ? '选择 URL 列表文件' : (kind === 'binary' ? '选择可执行文件' : '选择 Cookie 文件'),
      filters,
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('shell:openPath', async (_event, target) => {
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });
  ipcMain.handle('shell:showItem', (_event, target) => shell.showItemInFolder(target));
  ipcMain.handle('shell:openExternal', async (_event, url) => {
    if (!/^https:\/\//i.test(String(url || ''))) throw new Error('只允许打开 https 链接');
    await shell.openExternal(url);
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText());
  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  // 网页嗅探：内置浏览器 + 网络请求抓流
  ipcMain.handle('sniff:open', async (_event, url) => {
    const state = await sniffer.open(url);
    if (state.error) log('WARN', `嗅探窗口：${state.error}`);
    return state;
  });
  ipcMain.handle('sniff:close', () => {
    sniffer.close();
    return sniffer.snapshot();
  });
  ipcMain.handle('sniff:state', () => sniffer.snapshot());
  ipcMain.handle('sniff:items', () => sniffer.publicItems());
  ipcMain.handle('sniff:nav', (event, action, value) => {
    if (!sniffer.isChromeSender(event.sender)) return sniffer.snapshot();
    return sniffer.navigate(action, value);
  });
  ipcMain.handle('sniff:focus-main', () => {
    focusMainOnSniff();
    return true;
  });
  ipcMain.handle('sniff:download', async (_event, payload = {}) => {
    const ids = Array.isArray(payload.ids) ? payload.ids : [];
    const targetDir = String(payload.dir || '').trim() || manager.settings.downloadDir;
    // 汇总目标目录里已占用的文件名（已有文件 + 已有任务），嗅探命名时自动追加 (2)、(3)… 避免覆盖
    const usedNames = new Set();
    try {
      const wantedDir = path.resolve(targetDir).toLowerCase();
      for (const task of manager.list()) {
        const taskDir = path.resolve(String(task.dir || manager.settings.downloadDir || '')).toLowerCase();
        if (taskDir !== wantedDir) continue;
        if (task.filename) usedNames.add(String(task.filename).toLowerCase());
        for (const output of (task.outputs || [])) {
          if (output) usedNames.add(path.basename(String(output)).toLowerCase());
        }
      }
      for (const name of fs.readdirSync(targetDir)) usedNames.add(String(name).toLowerCase());
    } catch (_) { /* 目录不可读时仅按本批次去重 */ }
    const inputs = await sniffer.prepareTasks(ids, targetDir, { usedNames });
    const created = manager.addTasks(inputs);
    log('INFO', `网页嗅探加入下载队列：${inputs.length} 个任务（${inputs.map((item) => item.type).join(', ')}）`);
    return { count: created.length };
  });
  ipcMain.handle('sniff:clear', () => {
    sniffer.clearItems();
    return sniffer.publicItems();
  });
  ipcMain.handle('sniff:remove', (_event, id) => {
    sniffer.removeItem(id);
    return sniffer.publicItems();
  });
  ipcMain.handle('app:openLogs', async () => {
    const dir = getLogDir();
    if (!dir) return;
    ensureDir(dir);
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
  });

  ipcMain.handle('ffmpeg:check', (_event, ffmpegPath) => new Promise((resolve) => {
    execFile(ffmpegPath || 'ffmpeg', ['-version'], { windowsHide: true, timeout: 8000 }, (error, stdout) => {
      if (error) resolve({ ok: false, message: error.message });
      else resolve({ ok: true, message: stdout.split('\n')[0] });
    });
  }));
  ipcMain.handle('ytdlp:check', (_event, ytdlpPath) => new Promise((resolve) => {
    execFile(ytdlpPath || 'yt-dlp', ['--version'], { windowsHide: true, timeout: 8000 }, (error, stdout) => {
      if (error) resolve({ ok: false, message: error.message });
      else resolve({ ok: true, message: stdout.split('\n')[0] });
    });
  }));
}

function startClipboardMonitor() {
  lastClipboard = '';
  clipboardTimer = setInterval(() => {
    if (!store || !store.settings.clipboardMonitor) return;
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused()) return;
    let text = '';
    try { text = clipboard.readText().trim(); } catch (_) { return; }
    if (!text || text === lastClipboard) return;
    // 复制了超长文本（如整篇文档）时不再保留副本，也无需按链接检查
    if (text.length > 2048) {
      lastClipboard = `__oversize_${text.length}__`;
      return;
    }
    lastClipboard = text;
    const match = text.match(/^https?:\/\/[^\s<>"']+$/i);
    if (match) send('clipboard-link', match[0]);
  }, 1000);
  if (clipboardTimer.unref) clipboardTimer.unref();
}

function createWindow() {
  const theme = store.settings.theme || 'dark';
  nativeTheme.themeSource = theme === 'light' ? 'light' : (theme === 'system' ? 'system' : 'dark');
  const dark = theme !== 'light';
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    title: '万能抓取 · 通用视频下载器',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    // 无边框标题栏：界面自绘顶部栏，系统只保留最小化/最大化/关闭按钮（仍支持贴靠与缩放）
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0b0a', symbolColor: '#efe6d6', height: 44 },
    backgroundColor: '#0c0b0a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (sniffer) sniffer.close();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // 便携数据模式下不迁移旧版数据：该文件夹是独立的干净数据目录（也会随文件夹被拷贝）
    const migration = portableDataDir
      ? { migrated: false, reason: 'portable' }
      : migrateLegacyUserData({
        appDataDir: app.getPath('appData'),
        newDir: app.getPath('userData'),
      });
    initLogger(app.getPath('userData'));
    cleanupStaleCookieSnapshots();
    log('INFO', `万能抓取（OmniGrab） ${app.getVersion()} 启动`);
    if (portableDataDir) log('INFO', `便携数据模式：${portableDataDir}`);
    if (migration.migrated) log('INFO', `已从旧版数据目录迁移：${migration.copied.join('、')} → ${migration.newDir}`);
    else if (migration.reason === 'error') log('WARN', `迁移旧版数据失败：${migration.error}`);
    const defaultDir = path.join(app.getPath('downloads'), 'OmniGrab');
    ensureDir(defaultDir);
    store = new Store(app.getPath('userData'), defaultDir);
    applyProxy(store.settings.proxyUrl);
    tools = new ToolManager({
      appRoot: __dirname,
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      userDataDir: app.getPath('userData'),
      store,
    });
    media = new MediaStore({
      getDir: () => (store && store.settings && store.settings.downloadDir) || '',
      getFfmpeg: () => {
        const ff = (manager && manager.tools && manager.tools.ffmpeg) || (tools && tools.cache && tools.cache.ffmpeg);
        return (ff && ff.ok && (ff.runPath || ff.path)) || (store && store.settings && store.settings.ffmpegPath) || 'ffmpeg';
      },
      log: (message) => log('WARN', `缩略图：${message}`),
      onUpdate: (info) => send('thumb-updated', info),
    });
    manager = new DownloadManager(store, { tools: tools.cache, media });
    bindManagerEvents();
    try { registerMediaProtocol(); } catch (err) { log('WARN', `注册缩略图协议失败：${err.message}`); }
    try {
      const detected = await tools.detectAll();
      manager.setTools(detected);
      log('INFO', `工具状态：yt-dlp=${detected.ytdlp.ok ? detected.ytdlp.version + ' @ ' + detected.ytdlp.path : '未找到'}；ffmpeg=${detected.ffmpeg.ok ? detected.ffmpeg.version + ' @ ' + detected.ffmpeg.path : '未找到'}；deno=${detected.deno.ok ? detected.deno.version + ' @ ' + detected.deno.path : '未找到'}`);
    } catch (err) {
      log('WARN', `工具检测失败：${err.message}`);
    }
    sniffer = new Sniffer({
      appRoot: __dirname,
      // 嗅探条目列表只发主窗口；嗅探窗口只需状态里的数量，避免重复序列化整份列表
      broadcast: (channel, payload) => {
        if (channel === 'sniff:items') send(channel, payload);
        else sendAll(channel, payload);
      },
      onFocusMain: () => focusMainOnSniff(),
      getTheme: () => store.settings.theme || 'dark',
      getProxy: () => store.settings.proxyUrl || '',
      log: (level, message) => log(level, message),
    });
    bindIpc();
    createWindow();
    startClipboardMonitor();
    manager.schedule();
  });

  app.on('before-quit', () => {
    if (clipboardTimer) { clearInterval(clipboardTimer); clipboardTimer = null; }
    if (analyzeAbort) { try { analyzeAbort.abort(); } catch (_) { /* ignore */ } analyzeAbort = null; }
    if (manager) { try { manager.shutdown(); } catch (_) { /* ignore */ } }
    if (sniffer) { try { sniffer.close(); } catch (_) { /* ignore */ } }
  });

  app.on('window-all-closed', () => {
    if (clipboardTimer) { clearInterval(clipboardTimer); clipboardTimer = null; }
    if (sniffer) { try { sniffer.close(); } catch (_) { /* ignore */ } }
    if (process.platform !== 'darwin') app.quit();
  });
}
