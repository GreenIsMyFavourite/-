'use strict';

// 系统浏览器 Cookie 读取（Chromium 系）：
// - 旧版 Chrome / Edge 使用 DPAPI 加密，yt-dlp --cookies-from-browser 可直接读取；
// - Chrome / Edge 127+ 启用应用绑定加密（App-Bound Encryption，Cookie 密文以 v20 开头）后，
//   外部进程无法解密，但浏览器自身可以。
//   * Chrome：把 Cookies 数据库与 Local State 复制到临时目录，用无界面临时实例通过 CDP 读取明文；
//   * Edge：新版会把复制到其他目录的 v20 认证 Cookie 丢弃，只能在 Edge 未运行时使用真实配置目录
//     启动无界面实例并临时加载导出扩展（Edge 开启增强安全浏览/策略限制时该方式可能被忽略，属于尽力而为）；
//   * 更可靠的方式是 OmniGrab 专用登录窗口（login-browser.js）：使用独立配置目录，不依赖系统浏览器限制。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { killTree } = require('./utils');
const {
  createCookieSnapshot, resolveChromiumProfile, findLocalState, isFileLocked, readLockedFile,
} = require('./locked-cookie');
const { getBrowserInfo, isBrowserRunning } = require('./browser');
const {
  sleep,
  findBrowserExecutable,
  stopBrowser,
  httpGetJson,
  waitForDevToolsPort,
  fetchCookiesViaCdp,
  toNetscapeCookies,
  writeCookieFileFromList,
} = require('./cookie-common');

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

// 新版 Edge（含微软 Aster 应用绑定加密）会把复制到其他目录的 v20 认证 Cookie 全部丢弃，
// 复制 profile 再起临时实例的方式读不到登录态；此时改为在 Edge 未运行时，
// 直接以真实配置目录启动无界面 Edge 并临时加载导出扩展，由 Edge 自己解密后经本机回环提交 Cookie。
const EDGE_EXPORT_CACHE_TTL = 10 * 60 * 1000;
// Edge 运行中无法再启动临时实例导出时，允许回退使用的旧缓存时效（登录 Cookie 有效期通常远长于该值）
const EDGE_EXPORT_STALE_TTL = 12 * 60 * 60 * 1000;
const EDGE_EXPORT_FAIL_COOLDOWN = 60 * 1000;
const EDGE_EXPORT_TIMEOUT = 20000;
let edgeCookieCache = null; // { key, at, cookies }
let edgeExportFailed = { key: '', at: 0 };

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

// Edge 应用绑定加密专用（尽力而为）：要求 Edge 未运行，使用真实配置目录导出 Cookie。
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
  if (edgeExportFailed.key === cacheKey && Date.now() - edgeExportFailed.at < EDGE_EXPORT_FAIL_COOLDOWN) {
    return null;
  }
  const exe = options.executable || findBrowserExecutable('edge');
  if (!exe) return null;
  const timeoutMs = Math.max(4000, Number(options.timeoutMs) || EDGE_EXPORT_TIMEOUT);
  const cookies = await exportEdgeCookiesViaExtension(profile, exe, timeoutMs);
  if (!Array.isArray(cookies) || !cookies.length) {
    edgeExportFailed = { key: cacheKey, at: Date.now() };
    return null;
  }
  edgeCookieCache = { key: cacheKey, at: Date.now(), cookies };
  return writeCookieFileFromList(cookies);
}

// 用浏览器自身以无界面临时实例启动（复制 profile，适用于 Chrome 等），
// 通过 DevTools 协议读取明文 Cookie 并写入临时 cookies.txt。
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
// 1) Cookie 桥接扩展快照：从正在运行的日常浏览器直接同步（浏览器自己解密，无需关闭/重登，不受 v20 限制）；
// 2) OmniGrab 专用登录窗口保存的 Cookie（独立配置目录，不受系统 Edge/Chrome 限制）；
// 3) 系统浏览器旧路径：应用绑定加密时走临时实例导出 / 句柄复制 profile；
// 返回 { kind: 'file' | 'profile', cookieFile?, profilePath?, cleanup, provider } 或 null。
async function prepareCookieSource(settings, options = {}) {
  if (process.platform !== 'win32') return null;
  // Cookie 桥接扩展：浏览器运行中也能拿到登录 Cookie（最可靠）
  try {
    // eslint-disable-next-line global-require
    const cookieBridge = require('./cookie-bridge');
    const bridgeFile = await cookieBridge.createBridgeCookieFile(settings && settings.cookieBrowser).catch(() => null);
    if (bridgeFile) {
      return {
        kind: 'file',
        cookieFile: bridgeFile.file,
        cleanup: bridgeFile.cleanup,
        provider: 'bridge',
        bridgeBrowser: bridgeFile.browser,
      };
    }
  } catch (_) { /* 桥接不可用时继续尝试其他来源 */ }
  // OmniGrab 专用登录窗口：存在已登录 Cookie 时优先，避免依赖系统浏览器安全限制与占用状态
  try {
    // 延迟加载，避免与 login-browser 循环依赖
    // eslint-disable-next-line global-require
    const loginBrowser = require('./login-browser');
    const loginFile = await loginBrowser.createLoginCookieFile(options.loginOptions).catch(() => null);
    if (loginFile) {
      return {
        kind: 'file',
        cookieFile: loginFile.file,
        cleanup: loginFile.cleanup,
        provider: 'login',
      };
    }
  } catch (_) { /* 专用登录不可用时继续尝试系统浏览器 */ }

  const profile = resolveChromiumProfile(settings);
  if (!profile) return null;
  if (localStateHasAppBoundEncryption(profile)) {
    const fileSource = await createBrowserCookieFile(settings).catch(() => null);
    if (fileSource) {
      return { kind: 'file', cookieFile: fileSource.file, cleanup: fileSource.cleanup, provider: 'browser-export' };
    }
    // Edge 的 v20 Cookie 无法通过临时 profile 副本解密，失败后不再浪费时间生成快照
    if (profile.browser === 'edge') return null;
  }
  const snapshot = createCookieSnapshot(settings);
  if (snapshot) {
    return { kind: 'profile', profilePath: snapshot.profilePath, cleanup: snapshot.cleanup, provider: 'browser-snapshot' };
  }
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
