'use strict';

// 浏览器 Cookie 读取的公共工具：
// - 查找浏览器可执行文件与 DevTools 端口文件
// - 通过 DevTools 协议（CDP）向浏览器自身索取明文 Cookie
// - 将 Cookie 写成 yt-dlp 可读取的临时 Netscape cookies.txt

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { killTree } = require('./utils');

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
    edge: [['Microsoft', 'Edge', 'Application', exeName], ['Microsoft', 'EdgeCore', 'Application', exeName]],
    chrome: [['Google', 'Chrome', 'Application', exeName]],
    chromium: [['Chromium', 'Application', exeName]],
    brave: [['BraveSoftware', 'Brave-Browser', 'Application', exeName]],
    vivaldi: [['Vivaldi', 'Application', exeName]],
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

// 通过浏览器级 DevTools WebSocket 发送单条 CDP 命令
function sendCdp(wsUrl, method, params = {}, timeoutMs = 8000) {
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
      if (err) reject(err); else resolve(data || {});
    };
    const timer = setTimeout(() => finish(new Error('CDP 请求超时')), timeoutMs);
    if (timer.unref) timer.unref();
    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id: 1, method, params: params || {} }));
      } catch (err) { finish(err); }
    });
    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (!msg || msg.id !== 1) return;
      if (msg.error) { finish(new Error(msg.error.message || 'CDP 错误')); return; }
      finish(null, msg.result || {});
    });
    ws.addEventListener('error', () => finish(new Error('CDP 连接失败')));
    ws.addEventListener('close', () => { if (!settled) finish(new Error('CDP 连接已关闭')); });
  });
}

// 让浏览器自己解密并返回明文 Cookie（包含 HttpOnly）
async function fetchCookiesViaCdp(wsUrl, timeoutMs = 10000) {
  const result = await sendCdp(wsUrl, 'Storage.getCookies', {}, timeoutMs);
  return Array.isArray(result.cookies) ? result.cookies : [];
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
    const rawExpiry = typeof cookie.expires === 'number' ? cookie.expires : cookie.expirationDate;
    const expires = (typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) && rawExpiry > 0)
      ? Math.floor(rawExpiry) : 0;
    const name = String(cookie.name).replace(/[\r\n\t]/g, '');
    lines.push([domain, includeSub, cookiePath, secure, String(expires), name, value].join('\t'));
  }
  return `${lines.join('\n')}\n`;
}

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

module.exports = {
  sleep,
  findBrowserExecutable,
  stopBrowser,
  httpGetJson,
  waitForDevToolsPort,
  sendCdp,
  fetchCookiesViaCdp,
  toNetscapeCookies,
  writeCookieFileFromList,
};
