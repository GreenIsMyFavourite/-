'use strict';

// 浏览器进程辅助：用于在需要读取登录 Cookie 时，安全地识别并（经用户确认后）退出浏览器以释放 Cookie 数据库。

const { execFile } = require('node:child_process');

const BROWSERS = {
  edge: { label: 'Microsoft Edge', processes: ['msedge.exe'] },
  chrome: { label: 'Google Chrome', processes: ['chrome.exe'] },
  chromium: { label: 'Chromium', processes: ['chrome.exe'] },
  brave: { label: 'Brave', processes: ['brave.exe'] },
  opera: { label: 'Opera', processes: ['opera.exe'] },
  vivaldi: { label: 'Vivaldi', processes: ['vivaldi.exe'] },
  firefox: { label: 'Firefox', processes: ['firefox.exe'] },
  safari: { label: 'Safari', processes: [] },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getBrowserInfo(key) {
  const k = String(key || '').trim().toLowerCase();
  if (BROWSERS[k]) {
    return { key: k, label: BROWSERS[k].label, processes: [...BROWSERS[k].processes] };
  }
  return {
    key: k,
    label: k || '浏览器',
    processes: process.platform === 'win32' && k ? [`${k}.exe`] : [],
  };
}

function browserLabel(key) {
  return getBrowserInfo(key).label;
}

function execQuiet(exe, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout || '') });
    });
  });
}

async function countProcesses(exe) {
  if (process.platform !== 'win32') return 0;
  const res = await execQuiet('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH', '/FO', 'CSV']);
  const prefix = `"${exe.toLowerCase()}"`;
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.toLowerCase().startsWith(prefix)).length;
}

async function isBrowserRunning(key) {
  const info = getBrowserInfo(key);
  for (const exe of info.processes) {
    if ((await countProcesses(exe)) > 0) return true;
  }
  return false;
}

async function waitUntilClosed(check, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (!(await check())) return true;
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

// 先尝试正常关闭（WM_CLOSE），超时后再强制结束；仅在用户明确确认后调用
async function closeBrowser(key, { gracefulMs = 2500, forceMs = 3500 } = {}) {
  if (process.platform !== 'win32') return { ok: false, running: true, reason: 'unsupported' };
  const info = getBrowserInfo(key);
  if (!info.processes.length) return { ok: false, running: false, reason: 'unknown' };
  const stillRunning = async () => {
    for (const exe of info.processes) {
      if ((await countProcesses(exe)) > 0) return true;
    }
    return false;
  };
  if (!(await stillRunning())) return { ok: true, running: false, alreadyClosed: true };
  for (const exe of info.processes) await execQuiet('taskkill', ['/IM', exe]);
  if (await waitUntilClosed(stillRunning, gracefulMs)) return { ok: true, running: false, forced: false };
  for (const exe of info.processes) await execQuiet('taskkill', ['/IM', exe, '/F']);
  if (await waitUntilClosed(stillRunning, forceMs)) return { ok: true, running: false, forced: true };
  return { ok: false, running: true, forced: true };
}

module.exports = { BROWSERS, getBrowserInfo, browserLabel, isBrowserRunning, closeBrowser };
