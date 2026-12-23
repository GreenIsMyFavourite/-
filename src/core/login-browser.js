'use strict';

// OmniGrab 专用登录窗口（独立 Edge/Chrome 配置目录）：
// 新版 Edge/Chrome 对默认配置启用了应用绑定加密，并限制外部程序读取 Cookie、限制默认配置开启调试端口/加载命令行扩展，
// 因此无法 100% 自动读取日常浏览器登录态。这里改用完全由 OmniGrab 管理的独立浏览器配置目录：
// 1) 打开一个普通的可见浏览器窗口，让用户自己登录一次（不影响日常浏览器）；
// 2) 登录 Cookie 保存在 OmniGrab 数据目录的独立 profile 中（浏览器自己加密保存）；
// 3) 之后读取时由浏览器自身通过 DevTools 协议 Storage.getCookies 返回明文 Cookie（该 profile 不是默认目录，调试端口可正常使用），
//    写入临时 cookies.txt 交给 yt-dlp，解析/下载结束后删除临时文件。

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  findBrowserExecutable, stopBrowser, httpGetJson, waitForDevToolsPort,
  sendCdp, fetchCookiesViaCdp, writeCookieFileFromList, sleep,
} = require('./cookie-common');

const LOGIN_CACHE_TTL = 30 * 1000;
const LOGIN_DB_TIMEOUT = 15000;
const LOGIN_WAIT_TIMEOUT = 10 * 60 * 1000;

let baseDir = '';
let exeCache = '';
let cookieCache = null; // { mtimeMs, size, at, cookies }
let loginChild = null; // 当前可见专用登录窗口的浏览器进程
let loginFinishPromise = null;

function configureLoginBrowser(dir) {
  baseDir = dir ? path.resolve(String(dir)) : '';
  exeCache = '';
  cookieCache = null;
  loginChild = null;
  loginFinishPromise = null;
}

// 可见登录窗口的命令行：故意不带任何远程调试/自动化参数！
// 新版 Google 登录页检测到远程调试端口（或自动化特征）会报「此浏览器或应用可能不安全」并拒绝登录；
// 登录阶段只使用普通浏览器窗口，登录完成后关闭窗口，再用同 profile 的无界面实例通过 DevTools 读取 Cookie。
function loginWindowArgs(userDataDir, url) {
  return [
    `--user-data-dir=${userDataDir}`,
    '--profile-directory=Default',
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    String(url || '').trim() || 'https://www.youtube.com/',
  ];
}

function childAlive(child) {
  if (!child) return false;
  if (child.exitCode !== null || child.signalCode !== null) return false;
  return true;
}

function getLoginUserDataDir() {
  return baseDir ? path.join(baseDir, 'login-browser') : '';
}

function getLoginDefaultProfileDir() {
  const ud = getLoginUserDataDir();
  return ud ? path.join(ud, 'Default') : '';
}

function getLoginCookieDb() {
  const profile = getLoginDefaultProfileDir();
  return profile ? path.join(profile, 'Network', 'Cookies') : '';
}

function getLoginExecutable() {
  if (exeCache && fs.existsSync(exeCache)) return exeCache;
  exeCache = findBrowserExecutable('edge') || findBrowserExecutable('chrome') || '';
  return exeCache;
}

function getDevToolsPortFile() {
  const ud = getLoginUserDataDir();
  return ud ? path.join(ud, 'DevToolsActivePort') : '';
}

function readDevToolsPort() {
  const file = getDevToolsPortFile();
  if (!file) return null;
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    const port = Number(lines[0]);
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) return null;
    return { port, wsPath: lines[1] || '' };
  } catch (_) {
    return null;
  }
}

async function resolveBrowserWsUrl(portInfo) {
  if (!portInfo || !portInfo.port) return '';
  if (portInfo.wsPath) return `ws://127.0.0.1:${portInfo.port}${portInfo.wsPath}`;
  try {
    const version = await httpGetJson(`http://127.0.0.1:${portInfo.port}/json/version`, 2500);
    return String((version && version.webSocketDebuggerUrl) || '');
  } catch (_) {
    return '';
  }
}

function removePortFile() {
  const file = getDevToolsPortFile();
  if (!file) return;
  try { fs.rmSync(file, { force: true }); } catch (_) { /* ignore */ }
}

function rememberCookies(cookies) {
  let mtimeMs = 0;
  let size = 0;
  try {
    const st = fs.statSync(getLoginCookieDb());
    mtimeMs = st.mtimeMs;
    size = st.size;
  } catch (_) { /* ignore */ }
  cookieCache = {
    cookies: Array.isArray(cookies) ? cookies : [],
    mtimeMs,
    size,
    at: Date.now(),
  };
}

async function fetchRunningCookies() {
  const ws = await resolveBrowserWsUrl(readDevToolsPort());
  if (!ws) return null;
  try {
    return await fetchCookiesViaCdp(ws, 4000);
  } catch (_) {
    return null;
  }
}

async function readHeadlessCookies({ timeoutMs = LOGIN_DB_TIMEOUT } = {}) {
  const ud = getLoginUserDataDir();
  if (!ud) return null;
  const exe = getLoginExecutable();
  if (!exe) return null;
  try { fs.mkdirSync(ud, { recursive: true }); } catch (_) { /* ignore */ }
  // 已确认没有可连接的窗口实例，清除崩溃遗留端口文件后再启动无界面实例
  removePortFile();
  let child = null;
  try {
    child = spawn(exe, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-session-crashed-bubble',
      `--user-data-dir=${ud}`,
      '--profile-directory=Default',
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    const ready = await waitForDevToolsPort(ud, child, timeoutMs);
    if (!ready.port) {
      await stopBrowser(child);
      child = null;
      return null;
    }
    const ws = await resolveBrowserWsUrl(ready);
    if (!ws) {
      await stopBrowser(child);
      child = null;
      return null;
    }
    const cookies = await fetchCookiesViaCdp(ws, Math.max(3000, timeoutMs));
    await stopBrowser(child);
    child = null;
    return Array.isArray(cookies) ? cookies : null;
  } catch (_) {
    if (child) await stopBrowser(child);
    return null;
  }
}

// 读取专用登录窗口保存的 Cookie：优先连接正在运行的登录窗口，否则用无界面实例读取 profile
async function readLoginCookies(options = {}) {
  const ud = getLoginUserDataDir();
  if (!ud) return null;
  const db = getLoginCookieDb();
  if (!db || !fs.existsSync(db)) return null;
  const portInfo = readDevToolsPort();
  if (portInfo) {
    const running = await fetchRunningCookies();
    if (Array.isArray(running)) {
      rememberCookies(running);
      return running;
    }
    // 端口已失效（窗口/进程已退出或崩溃），清理后走无界面读取
    removePortFile();
  }
  // 刚结束登录窗口时 Cookie 可能还在写入磁盘：短时间内直接复用内存缓存，超过时效后再无界面读取落盘数据
  if (options.allowCache !== false && cookieCache && Date.now() - cookieCache.at < LOGIN_CACHE_TTL) {
    return cookieCache.cookies;
  }
  const cookies = await readHeadlessCookies(options);
  if (Array.isArray(cookies)) {
    rememberCookies(cookies);
    return cookies;
  }
  return null;
}

async function createLoginCookieFile(options = {}) {
  const cookies = await readLoginCookies(options);
  if (!Array.isArray(cookies) || !cookies.length) return null;
  const file = writeCookieFileFromList(cookies);
  return { file: file.file, cleanup: file.cleanup, cookies };
}

// 打开可见的专用登录窗口（独立 profile，不读取系统默认配置、不影响日常浏览器）
// 窗口本身不启用远程调试端口，避免 Google 登录页判定为“不安全的浏览器/应用”。
async function openLoginWindow(url) {
  if (process.platform !== 'win32') return { ok: false, error: '专用登录窗口仅支持 Windows' };
  const ud = getLoginUserDataDir();
  if (!ud) return { ok: false, error: '未配置专用登录数据目录' };
  const exe = getLoginExecutable();
  if (!exe) return { ok: false, error: '未找到 Microsoft Edge 或 Google Chrome' };
  try { fs.mkdirSync(ud, { recursive: true }); } catch (err) { return { ok: false, error: err.message }; }
  if (childAlive(loginChild)) return { ok: true, userDataDir: ud, reused: true };
  // 清理上次无界面读取残留的调试端口文件，避免误判窗口仍可连接
  removePortFile();
  const target = String(url || '').trim() || 'https://www.youtube.com/';
  let spawnError = null;
  let exitedEarly = false;
  let child = null;
  try {
    child = spawn(exe, loginWindowArgs(ud, target), { windowsHide: false, stdio: 'ignore' });
    child.once('error', (err) => { spawnError = err; if (loginChild === child) loginChild = null; });
    child.once('exit', () => { exitedEarly = true; if (loginChild === child) loginChild = null; });
    loginChild = child;
  } catch (err) {
    return { ok: false, error: err.message };
  }
  // 无远程调试端口可等待：观察子进程存活一段时间即可确认窗口已正常启动
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (spawnError) return { ok: false, error: spawnError.message };
    if (exitedEarly || !childAlive(child)) {
      if (Date.now() - (deadline - 8000) > 1200) {
        return { ok: false, error: '专用登录窗口启动失败（浏览器提前退出）' };
      }
    } else if (Date.now() - (deadline - 8000) >= 1200) {
      return { ok: true, userDataDir: ud };
    }
    await sleep(120);
  }
  return childAlive(loginChild) ? { ok: true, userDataDir: ud } : { ok: false, error: '等待专用浏览器窗口启动超时' };
}

async function probeBrowserGone() {
  const portInfo = readDevToolsPort();
  if (!portInfo) return true;
  const ws = await resolveBrowserWsUrl(portInfo);
  if (!ws) return true;
  try {
    await sendCdp(ws, 'Browser.getVersion', {}, 600);
    return false;
  } catch (_) {
    return true;
  }
}

async function waitForBrowserExit(timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeBrowserGone()) return true;
    await sleep(150);
  }
  return false;
}

// 等待用户关闭专用登录窗口：优先跟踪 openLoginWindow 启动的浏览器进程
// （可见登录窗口不带远程调试端口，通过进程退出判断关闭）；无进程句柄时保留旧的 CDP 轮询兜底。
async function waitForLoginWindowClose({ timeoutMs = LOGIN_WAIT_TIMEOUT, pollMs = 500, signal, child } = {}) {
  const tracked = child || loginChild;
  if (tracked) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (signal && signal.aborted) return 'aborted';
      const stillTracked = child ? childAlive(tracked) : (loginChild === tracked && childAlive(tracked));
      if (!stillTracked) return 'closed';
      if (Date.now() >= deadline) return 'timeout';
      await sleep(Math.min(pollMs, 400));
    }
  }
  const ud = getLoginUserDataDir();
  if (!ud) return 'closed';
  const deadline = Date.now() + timeoutMs;
  let sawPage = false;
  let failed = 0;
  let polls = 0;
  for (;;) {
    if (signal && signal.aborted) return 'aborted';
    if (Date.now() >= deadline) return 'timeout';
    const ws = await resolveBrowserWsUrl(readDevToolsPort());
    if (!ws) {
      // 端口文件已消失或无法访问：浏览器已退出
      return 'closed';
    }
    let targets;
    try {
      const res = await sendCdp(ws, 'Target.getTargets', {}, 2500);
      targets = Array.isArray(res.targetInfos) ? res.targetInfos : [];
      failed = 0;
    } catch (_) {
      failed += 1;
      if (failed >= 2 && (await probeBrowserGone())) return 'closed';
      await sleep(pollMs);
      continue;
    }
    polls += 1;
    const pages = targets.filter((target) => target && target.type === 'page'
      && !/^(devtools|edge|chrome|chrome-extension|extension):/i.test(String(target.url || '')));
    if (pages.length > 0) sawPage = true;
    else if (sawPage || polls >= 3) return 'closed';
    await sleep(pollMs);
  }
}

// 专用登录窗口关闭后读取 Cookie：
// 窗口不带调试端口，直接启动同 profile 的无界面实例，由浏览器自身解密并通过 CDP 返回明文 Cookie。
// 刚关闭时 Cookie 可能仍在写盘/进程残留，做少量延迟重试。
async function finishLoginSession() {
  if (loginFinishPromise) return loginFinishPromise;
  loginFinishPromise = (async () => {
    let cookies = null;
    const ws = await resolveBrowserWsUrl(readDevToolsPort());
    if (ws) {
      try { cookies = await fetchCookiesViaCdp(ws, 4000); } catch (_) { cookies = null; }
      try { await sendCdp(ws, 'Browser.close', {}, 1500); } catch (_) { /* 浏览器关闭会断开连接，属正常 */ }
      await waitForBrowserExit(4000);
      removePortFile();
    }
    if (!Array.isArray(cookies) || !cookies.length) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await sleep(attempt === 0 ? 800 : 900);
        cookies = await readHeadlessCookies({ timeoutMs: LOGIN_DB_TIMEOUT + attempt * 4000 });
        if (Array.isArray(cookies) && cookies.length) break;
      }
    }
    if (!Array.isArray(cookies) || !cookies.length) return { ok: false, cookies: [] };
    rememberCookies(cookies);
    return { ok: true, cookies };
  })().finally(() => { loginFinishPromise = null; });
  return loginFinishPromise;
}

async function closeLoginBrowser() {
  if (loginChild) {
    const child = loginChild;
    loginChild = null;
    try { await stopBrowser(child, 3000); } catch (_) { /* ignore */ }
  }
  const ws = await resolveBrowserWsUrl(readDevToolsPort());
  if (ws) {
    try { await sendCdp(ws, 'Browser.close', {}, 1500); } catch (_) { /* ignore */ }
    await waitForBrowserExit(3000);
  }
  return true;
}

function stripDot(domain) {
  return String(domain || '').trim().toLowerCase().replace(/^\./, '');
}

function hostMatchesDomain(host, domain) {
  const h = String(host || '').toLowerCase().replace(/^\./, '');
  const d = stripDot(domain);
  if (!h || !d) return false;
  return h === d || h.endsWith(`.${d}`) || d.endsWith(`.${h}`);
}

const GOOGLE_FAMILY = /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|google\.com|googleapis\.com|gstatic\.com)$/i;

// 常见站点的登录态 Cookie 名称（用于自动判断是否已登录；未识别时会请用户确认）
const LOGIN_COOKIE_NAMES = /^(?:SID|HSID|SSID|APISID|SAPISID|LOGIN_INFO|SIDCC|__Secure-1PSID|__Secure-3PSID|__Secure-1PAPISID|__Secure-3PAPISID|SESSDATA|DedeUserID|DedeUserID__ckMd5|bili_jct|sessionid|sessionid_ss|sid_tt|uid_tt|passport_auth|auth_token|access_token|refresh_token|csrftoken|ct0|li_at|JSESSIONID)$/i;
const LOGIN_COOKIE_HINT = /(sess|token|auth|login|passport)/i;

function hasLoginCookies(cookies, url) {
  if (!Array.isArray(cookies) || !cookies.length) return false;
  let host = '';
  try { host = new URL(String(url || '')).hostname.toLowerCase(); } catch (_) { return false; }
  if (!host) return false;
  for (const cookie of cookies) {
    if (!cookie || !cookie.name) continue;
    const name = String(cookie.name);
    const value = String(cookie.value == null ? '' : cookie.value);
    if (!value) continue;
    const domain = String(cookie.domain || '');
    const sameSite = hostMatchesDomain(host, domain)
      || (GOOGLE_FAMILY.test(host) && GOOGLE_FAMILY.test(stripDot(domain)));
    if (!sameSite) continue;
    if (LOGIN_COOKIE_NAMES.test(name)) return true;
    if (LOGIN_COOKIE_HINT.test(name) && !/^(csrf|xsrf)/i.test(name)) return true;
  }
  return false;
}

function loginEntryUrl(url) {
  try {
    const u = new URL(String(url || ''));
    const host = u.hostname.toLowerCase();
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'https://www.youtube.com/';
    if (/(^|\.)(bilibili\.com|b23\.tv)$/.test(host)) return 'https://www.bilibili.com/';
    return `${u.protocol}//${u.host}/`;
  } catch (_) {
    return 'https://www.youtube.com/';
  }
}

function loginSiteLabel(url) {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase();
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'YouTube';
    if (/(^|\.)bilibili\.com$/.test(host)) return '哔哩哔哩';
    return host;
  } catch (_) {
    return '该网站';
  }
}

module.exports = {
  configureLoginBrowser,
  getLoginUserDataDir,
  getLoginCookieDb,
  getLoginExecutable,
  createLoginCookieFile,
  readLoginCookies,
  openLoginWindow,
  loginWindowArgs,
  waitForLoginWindowClose,
  finishLoginSession,
  closeLoginBrowser,
  hasLoginCookies,
  loginEntryUrl,
  loginSiteLabel,
};
