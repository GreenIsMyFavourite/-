'use strict';

// 浏览器（Chromium 系）运行时会对 Cookies 数据库加独占锁（dwShareMode=0），
// 常规读取/复制都会失败。这里通过复制浏览器进程已有的文件句柄来读取数据库副本：
//   NtQuerySystemInformation 枚举句柄 → DuplicateHandle 复制目标 Cookies 句柄 → ReadFile
// 仅使用普通用户权限，且只读取用户所选浏览器配置下的 Cookies 文件，用于本机 yt-dlp 携带登录态。
// 读到后按 yt-dlp 的目录结构写入临时目录（Network/Cookies + Local State），解析/下载结束即清理。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { getBrowserInfo } = require('./browser');

// 各浏览器 User Data 目录（Chromium 标准布局）
const CHROMIUM_LAYOUTS = {
  edge: () => path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'User Data'),
  chrome: () => path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'User Data'),
  chromium: () => path.join(process.env.LOCALAPPDATA || '', 'Chromium', 'User Data'),
  brave: () => path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'User Data'),
  vivaldi: () => path.join(process.env.LOCALAPPDATA || '', 'Vivaldi', 'User Data'),
};

let api = null;

function getApi() {
  if (api) return api;
  // 延迟加载，加载失败时调用方会退回「跳过 Cookie / 关闭浏览器」的兼容流程
  // eslint-disable-next-line global-require
  const koffi = require('koffi');
  const k32 = koffi.load('kernel32.dll');
  const ntdll = koffi.load('ntdll.dll');
  api = {
    koffi,
    NtQuerySystemInformation: ntdll.func('int32_t __stdcall NtQuerySystemInformation(uint32_t cls, void *buf, uint32_t len, _Out_ uint32_t *retLen)'),
    OpenProcess: k32.func('uintptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
    GetCurrentProcess: k32.func('uintptr_t __stdcall GetCurrentProcess()'),
    DuplicateHandle: k32.func('bool __stdcall DuplicateHandle(uintptr_t hSrcProc, uintptr_t hSrc, uintptr_t hDstProc, _Out_ uintptr_t *lpTarget, uint32_t access, bool inherit, uint32_t options)'),
    GetFileType: k32.func('uint32_t __stdcall GetFileType(uintptr_t h)'),
    GetFinalPathNameByHandleW: k32.func('uint32_t __stdcall GetFinalPathNameByHandleW(uintptr_t h, _Out_ char16_t *buf, uint32_t len, uint32_t flags)'),
    GetFileSizeEx: k32.func('bool __stdcall GetFileSizeEx(uintptr_t h, _Out_ int64_t *size)'),
    SetFilePointerEx: k32.func('bool __stdcall SetFilePointerEx(uintptr_t h, int64_t dist, int64_t *newPos, uint32_t method)'),
    ReadFile: k32.func('bool __stdcall ReadFile(uintptr_t h, _Out_ uint8_t *buf, uint32_t len, _Out_ uint32_t *read, void *ov)'),
    CloseHandle: k32.func('bool __stdcall CloseHandle(uintptr_t h)'),
  };
  return api;
}

function chromiumUserDataDir(browser) {
  const layout = CHROMIUM_LAYOUTS[String(browser || '').trim().toLowerCase()];
  if (!layout) return null;
  const dir = layout();
  return dir && fs.existsSync(dir) ? dir : null;
}

function findUserDataForProfile(profileDir) {
  let dir = path.dirname(profileDir);
  for (let i = 0; i < 4; i += 1) {
    if (fs.existsSync(path.join(dir, 'Local State'))) return dir;
    const parent = path.dirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return null;
}

function findLocalState(profileDir, userDataDir) {
  const candidates = [];
  if (userDataDir) candidates.push(path.join(userDataDir, 'Local State'));
  let dir = path.dirname(profileDir);
  for (let i = 0; i < 4; i += 1) {
    candidates.push(path.join(dir, 'Local State'));
    const parent = path.dirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function findCookieDb(profileDir) {
  const candidates = [path.join(profileDir, 'Network', 'Cookies'), path.join(profileDir, 'Cookies')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// 未指定配置名时优先读取 Local State 的 last_used 配置，其次选 Cookies 最近更新的配置，最后退回 Default
function pickDefaultProfile(userDataDir) {
  let lastUsed = '';
  try {
    const raw = fs.readFileSync(path.join(userDataDir, 'Local State'), 'utf8');
    const state = JSON.parse(raw);
    lastUsed = String((state && state.profile && state.profile.last_used) || '').trim();
  } catch (_) { /* ignore */ }
  if (lastUsed && findCookieDb(path.join(userDataDir, lastUsed))) return lastUsed;
  let best = '';
  let bestTime = -1;
  try {
    for (const entry of fs.readdirSync(userDataDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(userDataDir, entry.name);
      const db = findCookieDb(dir);
      if (!db) continue;
      let mtime = 0;
      try { mtime = fs.statSync(db).mtimeMs; } catch (_) { /* ignore */ }
      if (mtime > bestTime) { bestTime = mtime; best = entry.name; }
    }
  } catch (_) { /* ignore */ }
  if (best) return best;
  return fs.existsSync(path.join(userDataDir, 'Default')) ? 'Default' : '';
}

// 解析浏览器配置目录：支持绝对配置目录、配置名称或留空自动识别最近使用的配置
function resolveChromiumProfile(settings) {
  const browser = String((settings && settings.cookieBrowser) || '').trim().toLowerCase();
  const profileSetting = String((settings && settings.cookieProfile) || '').trim();
  const defaultUserData = chromiumUserDataDir(browser);
  let profileDir;
  let userDataDir;
  if (profileSetting && path.isAbsolute(profileSetting)) {
    profileDir = profileSetting;
    userDataDir = findUserDataForProfile(profileDir) || path.dirname(profileDir);
  } else {
    if (!defaultUserData) return null;
    userDataDir = defaultUserData;
    const profileName = profileSetting || pickDefaultProfile(userDataDir);
    if (!profileName) return null;
    profileDir = path.join(userDataDir, profileName);
  }
  if (!fs.existsSync(profileDir)) return null;
  const cookieDb = findCookieDb(profileDir);
  if (!cookieDb) return null;
  return { browser, profileDir, userDataDir, cookieDb };
}

function isFileLocked(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    fs.closeSync(fd);
    return false;
  } catch (err) {
    return Boolean(err && err.code === 'EBUSY');
  }
}

function listProcessPids(exeNames) {
  const pids = new Set();
  for (const exe of exeNames) {
    let out = '';
    try {
      out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH'], {
        encoding: 'latin1', windowsHide: true, timeout: 8000,
      });
    } catch (_) {
      continue;
    }
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^"([^"]+)","(\d+)"/);
      if (m && m[1].toLowerCase() === exe.toLowerCase()) pids.add(Number(m[2]));
    }
  }
  return pids;
}

// 同一文件可能因 8.3 短路径或大小写出现不同写法：统一取 AppData 之后的稳定后缀比较
function stableSuffix(filePath) {
  const lower = String(filePath || '').replace(/^\\\\\?\\/, '').replace(/\//g, '\\').toLowerCase();
  const local = lower.indexOf('\\appdata\\local\\');
  const roaming = lower.indexOf('\\appdata\\roaming\\');
  const cut = local >= 0 ? local + 1 : (roaming >= 0 ? roaming + 1 : 0);
  return lower.slice(cut);
}

function queryHandleTable(a) {
  const MAX_TABLE_BYTES = 512 * 1024 * 1024;
  let size = 1 << 20;
  for (let i = 0; i < 8; i += 1) {
    if (size > MAX_TABLE_BYTES) return null;
    const buf = Buffer.alloc(size);
    const ret = [0];
    const status = a.NtQuerySystemInformation(64, buf, buf.length, ret) >>> 0;
    if (status === 0) return buf;
    if (status === 0xC0000004) {
      const needed = Number(ret[0]) || 0;
      size = Math.min(MAX_TABLE_BYTES, Math.max(needed + 65536, size * 2));
      continue;
    }
    return null;
  }
  return null;
}

// 从指定浏览器进程已打开的句柄中复制并读取被锁定的文件
function readLockedFile(filePath, exeNames) {
  if (process.platform !== 'win32') return null;
  const pids = listProcessPids(exeNames);
  if (!pids.size) return null;
  const a = getApi();
  const table = queryHandleTable(a);
  if (!table) return null;
  const count = Number(table.readBigUInt64LE(0));
  const maxCount = Math.max(0, Math.floor((table.length - 16) / 40));
  const target = stableSuffix(filePath);
  const current = a.GetCurrentProcess();
  const procHandles = new Map();
  let found = null;
  try {
    for (let i = 0; i < count && i < maxCount && !found; i += 1) {
      const off = 16 + i * 40;
      const pid = Number(table.readBigUInt64LE(off + 8));
      if (!pids.has(pid)) continue;
      let hProc = procHandles.get(pid);
      if (hProc === undefined) {
        hProc = a.OpenProcess(0x40 /* PROCESS_DUP_HANDLE */, false, pid) || 0;
        procHandles.set(pid, hProc);
      }
      if (!hProc) continue;
      const handleValue = Number(table.readBigUInt64LE(off + 16));
      if (!handleValue) continue;
      const targetOut = [0];
      if (!a.DuplicateHandle(hProc, handleValue, current, targetOut, 0, false, 2 /* DUPLICATE_SAME_ACCESS */)) continue;
      const dup = targetOut[0];
      if (!dup) continue;
      try {
        if (a.GetFileType(dup) !== 1 /* FILE_TYPE_DISK */) continue;
        const pathBuf = Buffer.alloc(2048);
        const len = a.GetFinalPathNameByHandleW(dup, pathBuf, 1024, 0);
        if (!len || len >= 1024) continue;
        const name = pathBuf.toString('ucs2', 0, len * 2);
        if (stableSuffix(name) !== target) continue;
        const sizeOut = [0n];
        if (!a.GetFileSizeEx(dup, sizeOut)) continue;
        const size = Number(sizeOut[0]);
        if (!Number.isFinite(size) || size <= 0 || size > 256 * 1024 * 1024) continue;
        a.SetFilePointerEx(dup, 0n, null, 0 /* FILE_BEGIN */);
        const data = Buffer.alloc(size);
        const readOut = [0];
        const ok = a.ReadFile(dup, data, size, readOut, null);
        if (ok && readOut[0] > 0) found = data.slice(0, readOut[0]);
      } finally {
        a.CloseHandle(dup);
      }
    }
  } finally {
    for (const hProc of procHandles.values()) {
      if (hProc) a.CloseHandle(hProc);
    }
  }
  return found;
}

// 浏览器正在运行且锁定 Cookie 数据库时，生成一份带登录 Cookie 的临时 profile 供 yt-dlp 使用。
// 返回 { profilePath, cleanup }；数据库未被锁定 / 浏览器不支持 / 读取失败时返回 null。
function createCookieSnapshot(settings) {
  try {
    if (process.platform !== 'win32') return null;
    const profile = resolveChromiumProfile(settings);
    if (!profile) return null;
    const { browser, profileDir, userDataDir, cookieDb } = profile;
    if (!isFileLocked(cookieDb)) return null;
    const info = getBrowserInfo(browser);
    const data = readLockedFile(cookieDb, info.processes);
    if (!data || data.length < 100) return null;
    if (!data.slice(0, 15).toString('latin1').startsWith('SQLite format 3')) return null;

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-ck-'));
    try {
      const tempUserData = path.join(tempRoot, 'User Data');
      const profileName = path.basename(profileDir) || 'Default';
      const tempProfile = path.join(tempUserData, profileName);
      fs.mkdirSync(path.join(tempProfile, 'Network'), { recursive: true });
      fs.writeFileSync(path.join(tempProfile, 'Network', 'Cookies'), data, { mode: 0o600 });
      const localState = findLocalState(profileDir, userDataDir);
      if (localState) fs.copyFileSync(localState, path.join(tempUserData, 'Local State'));
      return {
        cookieDb,
        profilePath: tempProfile,
        cleanup() {
          try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
        },
      };
    } catch (_) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (__) { /* ignore */ }
      return null;
    }
  } catch (_) {
    return null;
  }
}

module.exports = {
  createCookieSnapshot,
  chromiumUserDataDir,
  findCookieDb,
  findLocalState,
  findUserDataForProfile,
  pickDefaultProfile,
  resolveChromiumProfile,
  isFileLocked,
  readLockedFile,
  stableSuffix,
};
