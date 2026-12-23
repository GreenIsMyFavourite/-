'use strict';

// 浏览器 Cookie 桥接（推荐路径）：
// 新版 Edge / Chrome 启用应用绑定加密（v20）后，外部程序无法在浏览器运行时解密 Cookie；
// 但浏览器允许自己安装的扩展通过 chrome.cookies.getAll 读取明文（含 HttpOnly）。
// 这里生成一个本地 MV3 扩展（只监听 127.0.0.1 随机校验令牌），用户在日常浏览器中加载一次后，
// 扩展会在安装/浏览器启动/Cookie 变更/定时器触发时把 Cookie 同步给 OmniGrab；
// OmniGrab 保存快照并生成临时 cookies.txt 交给 yt-dlp。不需要关闭浏览器、不需要重新登录、不使用注入。

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { writeCookieFileFromList } = require('./cookie-common');

const BRIDGE_PORTS = [47831, 47832, 47833, 47834, 47835];
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_COOKIES = 30000;
const BROWSER_KEYS = new Set(['edge', 'chrome', 'chromium', 'brave', 'opera', 'vivaldi', 'firefox']);

let baseDir = '';
let extensionDir = '';
let stateDir = '';
let token = '';
let activePort = 0;
let server = null;
let onUpdate = null;
const snapshots = new Map(); // browser -> { browser, updatedAt, cookies }

function configureCookieBridge(userDataDir) {
  baseDir = userDataDir ? path.resolve(String(userDataDir)) : '';
  extensionDir = baseDir ? path.join(baseDir, 'cookie-bridge-extension') : '';
  stateDir = baseDir ? path.join(baseDir, 'cookie-bridge') : '';
  token = '';
  activePort = 0;
  snapshots.clear();
}

function snapshotFile(browser) {
  return path.join(stateDir, 'snapshots', `${browser}.json`);
}

function ensureToken() {
  if (token) return token;
  if (!stateDir) return '';
  const file = path.join(stateDir, 'token.txt');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{32,96}$/i.test(saved)) { token = saved; return token; }
  } catch (_) { /* 首次运行 */ }
  token = crypto.randomBytes(24).toString('hex');
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(file, token, { mode: 0o600 });
  } catch (_) { /* ignore */ }
  return token;
}

function extensionScripts() {
  return {
    'token.js': `// 由 OmniGrab 自动生成；请勿分享此文件\nself.OMNIGRAB_BRIDGE = ${JSON.stringify({ token, ports: BRIDGE_PORTS })};\n`,
    'background.js': `'use strict';
importScripts('token.js');
const CONF = self.OMNIGRAB_BRIDGE;

function detectBrowser() {
  const ua = navigator.userAgent || '';
  if (/Edg\\//.test(ua)) return 'edge';
  if (/OPR\\//.test(ua)) return 'opera';
  if (/Vivaldi/.test(ua)) return 'vivaldi';
  if (/Chromium\\//.test(ua) && !/Chrome\\//.test(ua)) return 'chromium';
  return 'chrome';
}

async function doSync(reason) {
  let cookies;
  try {
    cookies = await chrome.cookies.getAll({});
  } catch (err) {
    await chrome.storage.local.set({ lastAt: Date.now(), lastOk: false, lastError: String(err && err.message || err) });
    return { ok: false, error: '读取浏览器 Cookie 失败' };
  }
  const payload = JSON.stringify({ browser: detectBrowser(), reason: reason || '', at: Date.now(), cookies });
  for (const port of CONF.ports) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OmniGrab-Token': CONF.token },
        body: payload,
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const info = { lastAt: Date.now(), lastOk: true, lastCount: cookies.length, lastBrowser: detectBrowser(), lastError: '', port };
        await chrome.storage.local.set(info);
        return { ok: true, count: cookies.length, port };
      }
    } catch (_) { /* 尝试下一个端口 */ }
  }
  await chrome.storage.local.set({ lastAt: Date.now(), lastOk: false, lastError: '未连接到 OmniGrab（请确认 OmniGrab 正在运行）' });
  return { ok: false, error: '未连接到 OmniGrab' };
}

let syncTimer = null;
let syncPending = false;
function scheduleSync(reason, delay) {
  if (syncPending) return;
  syncPending = true;
  syncTimer = setTimeout(() => { syncPending = false; syncTimer = null; doSync(reason); }, delay || 0);
}

chrome.runtime.onInstalled.addListener(() => scheduleSync('installed', 300));
chrome.runtime.onStartup.addListener(() => scheduleSync('startup', 1200));
try {
  chrome.alarms.get('omnigrab-periodic-sync', (existing) => {
    if (!existing) {
      try { chrome.alarms.create('omnigrab-periodic-sync', { periodInMinutes: 20 }); } catch (_) { /* ignore */ }
    }
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === 'omnigrab-periodic-sync') doSync('alarm');
  });
} catch (_) { /* ignore */ }
try {
  chrome.cookies.onChanged.addListener(() => scheduleSync('changed', 4000));
} catch (_) { /* ignore */ }

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;
  if (message.type === 'sync-now') {
    doSync('manual').then(sendResponse);
    return true;
  }
  if (message.type === 'status') {
    chrome.storage.local.get(['lastAt', 'lastOk', 'lastCount', 'lastBrowser', 'lastError']).then(sendResponse).catch(() => sendResponse({}));
    return true;
  }
  return undefined;
});
`,
    'popup.html': `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>OmniGrab Cookie Bridge</title>
<style>
  body { margin: 0; padding: 14px 16px; width: 280px; font: 13px/1.6 "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2328; background: #faf9f6; }
  h1 { margin: 0 0 6px; font-size: 14px; }
  .status { margin: 8px 0 12px; word-break: break-all; }
  .ok { color: #1a7f37; }
  .bad { color: #b35900; }
  button { width: 100%; padding: 8px 10px; border: 1px solid #d0a35a; border-radius: 8px; background: #f3c268; color: #241a0a; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  p { margin: 8px 0 0; color: #6b644f; font-size: 12px; }
</style>
</head>
<body>
  <h1>OmniGrab Cookie Bridge</h1>
  <div>当前浏览器：<b id="browser">-</b></div>
  <div id="status" class="status">读取同步状态…</div>
  <button id="sync">立即同步到 OmniGrab</button>
  <p>同步只在本机（127.0.0.1）完成，用于你已登录站点的下载。</p>
  <script src="popup.js"></script>
</body>
</html>
`,
    'popup.js': `'use strict';
const statusEl = document.getElementById('status');
const browserEl = document.getElementById('browser');
const button = document.getElementById('sync');

function detectBrowser() {
  const ua = navigator.userAgent || '';
  if (/Edg\\//.test(ua)) return 'Edge';
  if (/OPR\\//.test(ua)) return 'Opera';
  if (/Vivaldi/.test(ua)) return 'Vivaldi';
  return 'Chrome';
}

function render(info) {
  if (!info || !info.lastAt) { statusEl.textContent = '尚未同步'; statusEl.className = 'status'; return; }
  const time = new Date(info.lastAt).toLocaleTimeString('zh-CN', { hour12: false });
  if (info.lastOk) {
    statusEl.textContent = '已同步 ' + (info.lastCount || 0) + ' 条 Cookie · ' + time;
    statusEl.className = 'status ok';
  } else {
    statusEl.textContent = '同步失败：' + (info.lastError || '未连接到 OmniGrab') + ' · ' + time;
    statusEl.className = 'status bad';
  }
}

async function refresh() {
  browserEl.textContent = detectBrowser();
  try { render(await chrome.runtime.sendMessage({ type: 'status' })); } catch (_) { statusEl.textContent = '后台尚未就绪，请稍候重试'; }
}

button.addEventListener('click', async () => {
  button.disabled = true;
  const old = button.textContent;
  button.textContent = '同步中…';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'sync-now' });
    if (res && res.ok) statusEl.textContent = '已同步 ' + res.count + ' 条 Cookie';
    else statusEl.textContent = '同步失败：未连接到 OmniGrab，请确认 OmniGrab 正在运行';
    statusEl.className = 'status ' + (res && res.ok ? 'ok' : 'bad');
  } catch (_) {
    statusEl.textContent = '同步失败：无法连接扩展后台';
    statusEl.className = 'status bad';
  }
  button.disabled = false;
  button.textContent = old;
});

refresh();
`,
    'manifest.json': `${JSON.stringify({
      manifest_version: 3,
      name: 'OmniGrab Cookie Bridge',
      version: '1.1.0',
      description: '将本浏览器已登录的 Cookie 同步到本机 OmniGrab（仅 127.0.0.1）。',
      permissions: ['cookies', 'alarms', 'storage'],
      host_permissions: ['<all_urls>', 'http://127.0.0.1/*'],
      background: { service_worker: 'background.js' },
      action: {
        default_title: '同步登录状态到 OmniGrab',
        default_popup: 'popup.html',
      },
    }, null, 2)}\n`,
    '安装说明.txt': `OmniGrab Cookie Bridge 安装步骤（只需一次）
1. 在已登录 YouTube 等网站的 Edge 地址栏打开 edge://extensions （Chrome 打开 chrome://extensions）
2. 打开右上角「开发人员模式 / 开发者模式」
3. 点击「加载解压缩的扩展 / 加载已解压的扩展程序」，选择本文件夹：
   ${extensionDir}
4. 安装后扩展会自动把本浏览器 Cookie 同步给正在运行的 OmniGrab；也可点击工具栏的 OmniGrab Cookie Bridge 图标查看状态或手动「立即同步」。
5. 回到 OmniGrab 点击「重新解析」或任务「重试」即可，无需关闭浏览器或重新登录。

说明：
- Cookie 只通过 127.0.0.1 发送给本机 OmniGrab，不经过网络、不上传任何服务器。
- 更新/重装 OmniGrab 后，如果应用数据目录不变，已加载的扩展仍可继续使用。
- 若 OmniGrab 提示未连接，请确认 OmniGrab 正在运行，并在扩展弹窗点击「立即同步到 OmniGrab」。
`,
  };
}

function ensureExtension() {
  if (!extensionDir) return '';
  try {
    fs.mkdirSync(extensionDir, { recursive: true });
    ensureToken();
    for (const [name, content] of Object.entries(extensionScripts())) {
      const file = path.join(extensionDir, name);
      let existing = '';
      try { existing = fs.readFileSync(file, 'utf8'); } catch (_) { existing = ''; }
      if (existing !== content) fs.writeFileSync(file, content, 'utf8');
    }
  } catch (_) { /* ignore */ }
  return extensionDir;
}

function normalizeCookie(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').slice(0, 512);
  const domain = String(raw.domain || '').slice(0, 512);
  if (!name || !domain) return null;
  const cookie = {
    name,
    value: String(raw.value == null ? '' : raw.value).slice(0, 65536),
    domain,
    path: String(raw.path || '/').slice(0, 1024),
    secure: Boolean(raw.secure),
    httpOnly: Boolean(raw.httpOnly),
  };
  const rawExpiry = raw.expires !== undefined ? raw.expires : raw.expirationDate;
  const exp = Number(rawExpiry);
  cookie.expires = Number.isFinite(exp) && exp > 0 ? Math.floor(exp) : 0;
  if (raw.hostOnly !== undefined) cookie.hostOnly = Boolean(raw.hostOnly);
  if (raw.session !== undefined) cookie.session = Boolean(raw.session);
  if (typeof raw.sameSite === 'string') cookie.sameSite = raw.sameSite.slice(0, 32);
  return cookie;
}

function normalizeBrowser(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return BROWSER_KEYS.has(key) ? key : 'chrome';
}

function writeSnapshot(browser, cookies) {
  if (!stateDir) return { browser, updatedAt: Date.now(), count: cookies.length, cookies };
  const record = { browser, updatedAt: Date.now(), count: cookies.length, cookies };
  try {
    fs.mkdirSync(path.join(stateDir, 'snapshots'), { recursive: true });
    const file = snapshotFile(browser);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (_) { /* 内存快照仍可用 */ }
  snapshots.set(browser, record);
  return record;
}

function readSnapshot(browser) {
  if (!stateDir) return null;
  const key = normalizeBrowser(browser);
  if (snapshots.has(key)) return snapshots.get(key);
  try {
    const parsed = JSON.parse(fs.readFileSync(snapshotFile(key), 'utf8'));
    if (!parsed || !Array.isArray(parsed.cookies)) return null;
    const record = {
      browser: key,
      updatedAt: Number(parsed.updatedAt) || 0,
      count: parsed.cookies.length,
      cookies: parsed.cookies,
    };
    snapshots.set(key, record);
    return record;
  } catch (_) {
    return null;
  }
}

function listSnapshots() {
  if (!stateDir) return [];
  const list = [];
  try {
    fs.mkdirSync(path.join(stateDir, 'snapshots'), { recursive: true });
    for (const name of fs.readdirSync(path.join(stateDir, 'snapshots'))) {
      if (!name.endsWith('.json')) continue;
      const key = name.replace(/\.json$/i, '');
      const snap = readSnapshot(key);
      if (snap) list.push({ browser: snap.browser, updatedAt: snap.updatedAt, count: snap.count });
    }
  } catch (_) { /* ignore */ }
  return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function browserFamily(browser) {
  const key = normalizeBrowser(browser);
  if (key === 'edge') return 'edge';
  if (key === 'firefox') return 'firefox';
  return 'chromium';
}

// 选择最合适的桥接快照：优先与设置匹配的浏览器，否则 chrome 系回退，再否则取最新的任意快照
function pickSnapshot(preferredBrowser) {
  if (!stateDir) return null;
  const hasPref = Boolean(String(preferredBrowser || '').trim());
  const preferred = hasPref ? normalizeBrowser(preferredBrowser) : '';
  const exact = hasPref ? readSnapshot(preferred) : null;
  if (exact && exact.count > 0) return exact;
  const family = hasPref ? browserFamily(preferred) : '';
  const all = listSnapshots().map((item) => readSnapshot(item.browser)).filter(Boolean);
  if (!all.length) return null;
  const sameFamily = all.find((item) => browserFamily(item.browser) === family && item.count > 0);
  if (sameFamily) return sameFamily;
  return all[0] && all[0].count > 0 ? all[0] : null;
}

async function createBridgeCookieFile(preferredBrowser) {
  const snap = pickSnapshot(preferredBrowser);
  if (!snap || !Array.isArray(snap.cookies) || !snap.cookies.length) return null;
  const file = writeCookieFileFromList(snap.cookies);
  return { ...file, browser: snap.browser, updatedAt: snap.updatedAt, count: snap.cookies.length };
}

function getStatus() {
  return {
    running: Boolean(server && activePort),
    port: activePort || 0,
    extensionDir: extensionDir ? ensureExtension() : '',
    snapshots: listSnapshots(),
    updatedAt: Date.now(),
  };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-OmniGrab-Token',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  });
  res.end(body);
}

function tokenMatches(candidate) {
  const expected = ensureToken();
  if (!expected || typeof candidate !== 'string' || candidate.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
  } catch (_) {
    return false;
  }
}

function handleRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-OmniGrab-Token',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    });
    res.end();
    return;
  }
  let parsedUrl = null;
  try { parsedUrl = new URL(req.url || '/', 'http://127.0.0.1'); } catch (_) { parsedUrl = null; }
  if (!parsedUrl) { res.statusCode = 400; res.end(); return; }
  if (req.method === 'GET' && parsedUrl.pathname === '/ping') {
    sendJson(res, 200, { ok: true, app: 'OmniGrab' });
    return;
  }
  if (req.method !== 'POST' || parsedUrl.pathname !== '/sync') {
    sendJson(res, 404, { ok: false, error: 'not found' });
    return;
  }
  if (!tokenMatches(String(req.headers['x-omnigrab-token'] || ''))) {
    req.resume();
    sendJson(res, 403, { ok: false, error: 'invalid token' });
    return;
  }
  let body = '';
  let size = 0;
  let aborted = false;
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    size += Buffer.byteLength(chunk);
    if (size > MAX_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { ok: false, error: 'payload too large' });
      req.destroy();
      return;
    }
    body += chunk;
  });
  req.on('end', () => {
    if (aborted) return;
    let payload;
    try { payload = JSON.parse(body); } catch (_) { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
    if (!payload || !Array.isArray(payload.cookies)) {
      sendJson(res, 400, { ok: false, error: 'missing cookies' });
      return;
    }
    const cookies = [];
    const limit = Math.min(payload.cookies.length, MAX_COOKIES);
    for (let i = 0; i < limit; i += 1) {
      const normalized = normalizeCookie(payload.cookies[i]);
      if (normalized) cookies.push(normalized);
    }
    const browser = normalizeBrowser(payload.browser);
    const record = writeSnapshot(browser, cookies);
    const status = getStatus();
    try { if (typeof onUpdate === 'function') onUpdate(status); } catch (_) { /* ignore */ }
    sendJson(res, 200, { ok: true, count: record.count, browser });
  });
  req.on('error', () => { /* ignore */ });
}

function listenOn(port) {
  return new Promise((resolve) => {
    const candidate = http.createServer(handleRequest);
    candidate.once('error', () => resolve(null));
    candidate.listen(port, '127.0.0.1', () => {
      candidate.removeAllListeners('error');
      resolve(candidate);
    });
  });
}

async function start(options = {}) {
  if (server) return getStatus();
  ensureToken();
  const ports = Array.isArray(options.ports) && options.ports.length
    ? options.ports
    : (options.port !== undefined ? [options.port] : BRIDGE_PORTS);
  for (const port of ports) {
    const candidate = await listenOn(Number(port));
    if (candidate) {
      server = candidate;
      activePort = candidate.address().port;
      if (options.onUpdate !== undefined) onUpdate = options.onUpdate;
      return getStatus();
    }
  }
  activePort = 0;
  return getStatus();
}

function stop() {
  if (!server) return;
  try { server.close(); } catch (_) { /* ignore */ }
  try { if (server.closeAllConnections) server.closeAllConnections(); } catch (_) { /* ignore */ }
  server = null;
  activePort = 0;
}

module.exports = {
  configureCookieBridge,
  ensureExtension,
  getStatus,
  start,
  stop,
  createBridgeCookieFile,
  pickSnapshot,
  normalizeCookie,
};
