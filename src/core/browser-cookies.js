'use strict';

// 浏览器 Cookie 读取（Chromium 系）：
// - 旧版 Chrome / Edge 使用 DPAPI 加密，yt-dlp --cookies-from-browser 可直接读取；
// - Chrome / Edge 127+ 启用应用绑定加密（App-Bound Encryption，Cookie 密文以 v20 开头）后，
//   外部进程无法解密，但浏览器自身可以。这里把 Cookies 数据库与 Local State 复制到临时目录，
//   用同一浏览器可执行文件以无界面模式启动临时实例，通过 DevTools 协议读取明文 Cookie，
//   导出为临时 Netscape cookies.txt 交给 yt-dlp（结束后删除，不落盘保留）。
// 仅在需要时（检测到 app_bound_encrypted_key 或 yt-dlp 解密失败）调用，不干预用户的正常浏览器窗口。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { killTree } = require('./utils');
const {
  createCookieSnapshot, resolveChromiumProfile, findLocalState, isFileLocked, readLockedFile,
} = require('./locked-cookie');
const { getBrowserInfo } = require('./browser');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const BROWSER_EXE_NAMES = {
  edge: 'msedge.exe',
  chrome: 'chrome.exe',
  chromium: 'chrome.exe',
  brave: 'brave.exe',
  vivaldi: 'vivaldi.exe',
};

function programDirs() {
  const env = process.env;
  const list = [];
  if (env['ProgramFiles(x86)']) list.push(env['ProgramFiles(x86)']);
  if (env.ProgramFiles) list.push(env.ProgramFiles);
  if (env.LOCALAPPDATA) list.push(env.LOCALAPPDATA);
  return list;
}

function registryAppPath(exeName) {
  const keys = [
    `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`,
    `HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`,
  ];
  for (const key of keys) {
    try {
      const out = execFileSync('reg', ['query', key, '/ve'], {
        encoding: 'latin1', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const m = /REG_SZ\s+(.+)\s*$/m.exec(out);
      if (m) {
        const exe = m[1].trim().replace(/^"|"$/g, '');
        if (exe && fs.existsSync(exe)) return exe;
      }
    } catch (_) { /* ignore */ }
  }
  return '';
}

function findBrowserExecutable(browser) {
  if (process.platform !== 'win32') return '';
  const key = String(browser || '').trim().toLowerCase();
  const exeName = BROWSER_EXE_NAMES[key];
  if (!exeName) return '';
  const relative = {
    edge: [[ 'Microsoft', 'Edge', 'Application', exeName ], [ 'Microsoft', 'EdgeCore', 'Application', exeName ]],
    chrome: [[ 'Google', 'Chrome', 'Application', exeName ]],
    chromium: [[ 'Chromium', 'Application', exeName ]],
    brave: [[ 'BraveSoftware', 'Brave-Browser', 'Application', exeName ]],
    vivaldi: [[ 'Vivaldi', 'Application', exeName ]],
  }[key] || [];
  const roots = programDirs();
  for (const parts of relative) {
    for (const root of roots) {
      const candidate = path.join(root, ...parts);
      try { if (fs.existsSync(candidate)) return candidate; } catch (_) { /* ignore */ }
    }
  }
  return registryAppPath(exeName);
}

// 判断浏览器配置是否启用应用绑定加密（Local State 中存在 app_bound_encrypted_key）
function localStateHasAppBoundEncryption(profileInfo) {
  if (!profileInfo) return false;
  const { profileDir, userDataDir } = profileInfo;
  let statePath = '';
  try { statePath = findLocalState(profileDir, userDataDir) || ''; } catch (_) { statePath = ''; }
  if (!statePath) return false;
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const key = state && state.os_crypt && state.os_crypt.app_bound_encrypted_key;
    return typeof key === 'string' && key.trim().length > 0;
  } catch (_) {
    return false;
  }
}

function readCookieDbBytes(profileInfo) {
  const { cookieDb, browser } = profileInfo;
  if (!isFileLocked(cookieDb)) return fs.readFileSync(cookieDb);
  const info = getBrowserInfo(browser);
  return readLockedFile(cookieDb, info.processes);
}

function stopBrowser(child, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!child || !child.pid || child.exitCode !== null) { resolve(); return; }
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try { child.once('exit', finish); } catch (_) { /* ignore */ }
    killTree(child);
    const timer = setTimeout(finish, timeoutMs);
    if (timer.unref) timer.unref();
  });
}

function httpGetJson(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(text)); } catch (err) { reject(err); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

async function waitForDevToolsPort(userDataDir, child, timeoutMs) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  let spawnError = null;
  child.once('exit', () => { exited = true; });
  child.once('error', (err) => { spawnError = err; });
  while (Date.now() < deadline) {
    if (spawnError) return { error: spawnError.message };
    try {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      const port = Number(lines[0]);
      if (Number.isInteger(port) && port > 0 && port < 65536) return { port, wsPath: lines[1] || '' };
    } catch (_) { /* 尚未写入，继续等待 */ }
    if (exited) return { error: '浏览器提前退出' };
    await sleep(120);
  }
  return { error: '等待浏览器调试端口超时' };
}

function fetchCookiesViaCdp(wsUrl, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') { reject(new Error('WebSocket 不可用')); return; }
    let ws;
    try { ws = new WebSocket(wsUrl); } catch (err) { reject(err); return; }
    let settled = false;
    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch (_) { /* ignore */ }
      if (err) reject(err); else resolve(data);
    };
    const timer = setTimeout(() => finish(new Error('CDP 请求超时')), timeoutMs);
    if (timer.unref) timer.unref();
    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies', params: {} }));
      } catch (err) { finish(err); }
    });
    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (!msg || msg.id !== 1) return;
      if (msg.error) { finish(new Error(msg.error.message || 'CDP 错误')); return; }
      const cookies = (msg.result && Array.isArray(msg.result.cookies)) ? msg.result.cookies : [];
      finish(null, cookies);
    });
    ws.addEventListener('error', () => finish(new Error('CDP 连接失败')));
    ws.addEventListener('close', () => { if (!settled) finish(new Error('CDP 连接已关闭')); });
  });
}

// Cookie 数组 → Netscape cookies.txt 内容（yt-dlp --cookies 使用）
function toNetscapeCookies(cookies) {
  const lines = ['# Netscape HTTP Cookie File', '# Generated by OmniGrab', ''];
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    if (!cookie || !cookie.name) continue;
    const domain = String(cookie.domain || '').trim();
    if (!domain) continue;
    const value = String(cookie.value == null ? '' : cookie.value).replace(/[\r\n\t]/g, '');
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const cookiePath = String(cookie.path || '/').replace(/[\r\n\t]/g, '') || '/';
    const secure = cookie.secure ? 'TRUE' : 'FALSE';
    const expires = (typeof cookie.expires === 'number' && Number.isFinite(cookie.expires) && cookie.expires > 0)
      ? Math.floor(cookie.expires) : 0;
    const name = String(cookie.name).replace(/[\r\n\t]/g, '');
    lines.push([domain, includeSub, cookiePath, secure, String(expires), name, value].join('\t'));
  }
  return `${lines.join('\n')}\n`;
}

// 用浏览器自身以无界面临时实例启动，通过 DevTools 协议读取明文 Cookie 并写入临时 cookies.txt。
// 返回 { file, cleanup }；不支持 / 启动失败 / 读取失败时返回 null。
async function createBrowserCookieFile(settings, options = {}) {
  if (process.platform !== 'win32') return null;
  const profile = resolveChromiumProfile(settings);
  if (!profile) return null;
  const exe = options.executable || findBrowserExecutable(profile.browser);
  if (!exe) return null;
  let data;
  try { data = readCookieDbBytes(profile); } catch (_) { data = null; }
  if (!data || data.length < 100) return null;
  if (!data.slice(0, 15).toString('latin1').startsWith('SQLite format 3')) return null;

  const timeoutMs = Math.max(3000, Number(options.timeoutMs) || 15000);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-cdp-'));
  const userDataDir = path.join(tempRoot, 'User Data');
  const tempProfile = path.join(userDataDir, 'Default');
  let child = null;
  let removed = false;
  const removeTemp = () => {
    if (removed) return;
    removed = true;
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) { /* 文件占用时忽略，启动清理会回收 */ }
  };
  const cleanup = () => {
    if (child) { try { killTree(child); } catch (_) { /* ignore */ } child = null; }
    removeTemp();
  };
  try {
    fs.mkdirSync(path.join(tempProfile, 'Network'), { recursive: true });
    fs.writeFileSync(path.join(tempProfile, 'Network', 'Cookies'), data, { mode: 0o600 });
    const localState = findLocalState(profile.profileDir, profile.userDataDir);
    if (localState) fs.copyFileSync(localState, path.join(userDataDir, 'Local State'));

    child = spawn(exe, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });

    const ready = await waitForDevToolsPort(userDataDir, child, timeoutMs);
    if (!ready.port) { cleanup(); return null; }
    let wsUrl = ready.wsPath ? `ws://127.0.0.1:${ready.port}${ready.wsPath}` : '';
    if (!wsUrl) {
      try {
        const version = await httpGetJson(`http://127.0.0.1:${ready.port}/json/version`, 3000);
        wsUrl = String((version && version.webSocketDebuggerUrl) || '');
      } catch (_) { wsUrl = ''; }
    }
    if (!wsUrl) { await stopBrowser(child); child = null; removeTemp(); return null; }
    const cookies = await fetchCookiesViaCdp(wsUrl, timeoutMs);
    await stopBrowser(child);
    child = null;
    if (!Array.isArray(cookies) || !cookies.length) { removeTemp(); return null; }
    const file = path.join(tempRoot, 'cookies.txt');
    fs.writeFileSync(file, toNetscapeCookies(cookies), { mode: 0o600 });
    return { file, cleanup };
  } catch (_) {
    if (child) { await stopBrowser(child); child = null; }
    removeTemp();
    return null;
  }
}

// 统一准备浏览器登录态：
// - 检测到应用绑定加密（v20）：直接走浏览器临时实例导出 cookies.txt；
// - 否则沿用句柄复制临时 profile（浏览器锁住 Cookies 数据库时）；
// 返回 { kind: 'file' | 'profile', cookieFile?, profilePath?, cleanup } 或 null（交给 yt-dlp 直接读取）。
async function prepareCookieSource(settings) {
  if (process.platform !== 'win32') return null;
  const profile = resolveChromiumProfile(settings);
  if (!profile) return null;
  if (localStateHasAppBoundEncryption(profile)) {
    const fileSource = await createBrowserCookieFile(settings).catch(() => null);
    if (fileSource) return { kind: 'file', cookieFile: fileSource.file, cleanup: fileSource.cleanup };
  }
  const snapshot = createCookieSnapshot(settings);
  if (snapshot) return { kind: 'profile', profilePath: snapshot.profilePath, cleanup: snapshot.cleanup };
  return null;
}

module.exports = {
  findBrowserExecutable,
  localStateHasAppBoundEncryption,
  toNetscapeCookies,
  createBrowserCookieFile,
  prepareCookieSource,
};
