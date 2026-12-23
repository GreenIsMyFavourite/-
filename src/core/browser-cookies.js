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
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { killTree } = require('./utils');
const {
  createCookieSnapshot, resolveChromiumProfile, findLocalState, isFileLocked, readLockedFile,
} = require('./locked-cookie');
const { getBrowserInfo, isBrowserRunning } = require('./browser');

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

// 判断浏览器配置是否启用应用绑定加密（Local State 中存在 app_bound_encrypted_key 或微软 Aster 密钥）
function localStateHasAppBoundEncryption(profileInfo) {
  if (!profileInfo) return false;
  const { profileDir, userDataDir } = profileInfo;
  let statePath = '';
  try { statePath = findLocalState(profileDir, userDataDir) || ''; } catch (_) { statePath = ''; }
  if (!statePath) return false;
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const crypt = state && state.os_crypt;
    const hasKey = (value) => typeof value === 'string' && value.trim().length > 0;
    return hasKey(crypt && crypt.app_bound_encrypted_key) || hasKey(crypt && crypt.aster_app_bound_encrypted_key);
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

// 新版 Edge（含微软 Aster 应用绑定加密）会把复制到其他目录的 v20 认证 Cookie 全部丢弃，
// 复制 profile 再起临时实例的方式读不到登录态；此时改为在 Edge 未运行时，
// 直接以真实配置目录启动无界面 Edge 并临时加载导出扩展，由 Edge 自己解密后经本机回环提交 Cookie。
const EDGE_EXPORT_CACHE_TTL = 10 * 60 * 1000;
// Edge 运行中无法再启动临时实例导出时，允许回退使用的旧缓存时效（登录 Cookie 有效期通常远长于该值）
const EDGE_EXPORT_STALE_TTL = 12 * 60 * 60 * 1000;
let edgeCookieCache = null; // { key, at, cookies }

function writeCookieFileFromList(cookies) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-ck-'));
  try {
    const file = path.join(tempRoot, 'cookies.txt');
    fs.writeFileSync(file, toNetscapeCookies(cookies), { mode: 0o600 });
    let removed = false;
    return {
      file,
      cleanup() {
        if (removed) return;
        removed = true;
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
      },
    };
  } catch (err) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    throw err;
  }
}

function edgeHelperScript(port, token) {
  const target = `http://127.0.0.1:${port}/__omnigrab_cookies__?token=${token}`;
  return `const TARGET = ${JSON.stringify(target)};
async function sendCookies() {
  try {
    const all = await chrome.cookies.getAll({});
    await fetch(TARGET, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(all),
    });
  } catch (_) { /* ignore */ }
}
chrome.runtime.onInstalled.addListener(sendCookies);
chrome.runtime.onStartup.addListener(sendCookies);
sendCookies();
`;
}

async function exportEdgeCookiesViaExtension(profile, exe, timeoutMs) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-edge-'));
  const token = crypto.randomBytes(16).toString('hex');
  let child = null;
  let server = null;
  let settled = false;
  let resolveCookies = null;
  const cookiesPromise = new Promise((resolve) => { resolveCookies = resolve; });
  const finishCookies = (value) => {
    if (settled) return;
    settled = true;
    resolveCookies(value);
  };
  try {
    server = http.createServer((req, res) => {
      let parsed;
      try { parsed = new URL(req.url || '/', 'http://127.0.0.1'); } catch (_) { parsed = null; }
      if (!parsed || req.method !== 'POST' || parsed.pathname !== '/__omnigrab_cookies__'
        || parsed.searchParams.get('token') !== token) {
        res.statusCode = 404;
        res.end();
        return;
      }
      let body = '';
      let size = 0;
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) { req.destroy(); return; }
        body += chunk;
      });
      req.on('end', () => {
        let cookies;
        try { cookies = JSON.parse(body); } catch (_) { res.statusCode = 400; res.end(); return; }
        if (!Array.isArray(cookies)) { res.statusCode = 400; res.end(); return; }
        res.end('ok');
        finishCookies(cookies);
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const port = server.address().port;
    const extDir = path.join(tempRoot, 'ext');
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({
      manifest_version: 3,
      name: 'OmniGrab Cookie Reader',
      version: '1.0.0',
      permissions: ['cookies'],
      host_permissions: ['<all_urls>'],
      background: { service_worker: 'sw.js' },
    }));
    fs.writeFileSync(path.join(extDir, 'sw.js'), edgeHelperScript(port, token));

    const profileName = path.basename(profile.profileDir) || 'Default';
    child = spawn(exe, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-session-crashed-bubble',
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      `--user-data-dir=${profile.userDataDir}`,
      `--profile-directory=${profileName}`,
      'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    child.once('error', () => finishCookies(null));
    child.once('exit', () => finishCookies(null));

    let timer = null;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    if (timer.unref) timer.unref();
    const cookies = await Promise.race([cookiesPromise, timeout]);
    clearTimeout(timer);
    if (child) {
      await stopBrowser(child);
      child = null;
    }
    if (!Array.isArray(cookies) || !cookies.length) return null;
    return cookies;
  } catch (_) {
    return null;
  } finally {
    if (child) { try { killTree(child); } catch (_) { /* ignore */ } }
    if (server) {
      try { server.close(); } catch (_) { /* ignore */ }
      try { if (server.closeAllConnections) server.closeAllConnections(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

// 等待浏览器进程完全退出（刚结束进程或后台自启时可能短暂仍有 msedge.exe / chrome.exe）
async function waitBrowserStopped(browser, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!(await isBrowserRunning(browser))) return true;
    if (Date.now() >= deadline) return false;
    await sleep(200);
  }
}

// Edge 应用绑定加密专用：要求 Edge 未运行，使用真实配置目录导出 Cookie。
// 返回 { file, cleanup }；Edge 运行中、启动失败或无 Cookie 时返回 null。
async function createEdgeCookieFile(settings, options = {}) {
  if (process.platform !== 'win32') return null;
  const profile = resolveChromiumProfile(settings);
  if (!profile || profile.browser !== 'edge') return null;
  const cacheKey = `${profile.userDataDir}|${profile.profileDir}`;
  const cacheAge = edgeCookieCache && edgeCookieCache.key === cacheKey
    ? Date.now() - edgeCookieCache.at : Infinity;
  if (cacheAge < EDGE_EXPORT_CACHE_TTL) {
    return writeCookieFileFromList(edgeCookieCache.cookies);
  }
  if (await isBrowserRunning(profile.browser)) {
    // Edge 正在运行：无法以真实配置目录再开实例导出，优先复用此前导出的缓存，
    // 避免「解析时 Edge 没开、下载时 Edge 已打开」导致下载阶段拿不到 Cookie
    if (cacheAge < EDGE_EXPORT_STALE_TTL) {
      return writeCookieFileFromList(edgeCookieCache.cookies);
    }
    // 没有缓存时稍等片刻，给刚关闭的 Edge 残留进程退出时间
    if (!(await waitBrowserStopped(profile.browser, 1500))) {
      edgeCookieCache = null;
      return null;
    }
  }
  const exe = options.executable || findBrowserExecutable('edge');
  if (!exe) return null;
  const timeoutMs = Math.max(4000, Number(options.timeoutMs) || 15000);
  const cookies = await exportEdgeCookiesViaExtension(profile, exe, timeoutMs);
  if (!Array.isArray(cookies) || !cookies.length) return null;
  edgeCookieCache = { key: cacheKey, at: Date.now(), cookies };
  return writeCookieFileFromList(cookies);
}

// 用浏览器自身以无界面临时实例启动，通过 DevTools 协议读取明文 Cookie 并写入临时 cookies.txt。
// 返回 { file, cleanup }；不支持 / 启动失败 / 读取失败时返回 null。
async function createBrowserCookieFile(settings, options = {}) {
  if (process.platform !== 'win32') return null;
  const profile = resolveChromiumProfile(settings);
  if (!profile) return null;
  // Edge 新版应用绑定加密（v20 / Aster）：复制配置目录会导致认证 Cookie 被丢弃，必须走真实配置目录导出
  if (profile.browser === 'edge' && localStateHasAppBoundEncryption(profile)) {
    return createEdgeCookieFile(settings, options);
  }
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
// - 检测到应用绑定加密（v20）：Chrome 走临时 profile + CDP；Edge 需在其未运行时用真实配置导出 cookies.txt；
// - 否则沿用句柄复制临时 profile（浏览器锁住 Cookies 数据库时）；
// 返回 { kind: 'file' | 'profile', cookieFile?, profilePath?, cleanup } 或 null（交给 yt-dlp 直接读取）。
async function prepareCookieSource(settings) {
  if (process.platform !== 'win32') return null;
  const profile = resolveChromiumProfile(settings);
  if (!profile) return null;
  if (localStateHasAppBoundEncryption(profile)) {
    const fileSource = await createBrowserCookieFile(settings).catch(() => null);
    if (fileSource) return { kind: 'file', cookieFile: fileSource.file, cleanup: fileSource.cleanup };
    // Edge 的 v20 Cookie 无法通过临时 profile 副本解密，失败后不再浪费时间生成快照
    if (profile.browser === 'edge') return null;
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
  createEdgeCookieFile,
  prepareCookieSource,
};
