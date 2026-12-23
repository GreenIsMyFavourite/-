'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { ensureDir, formatSize } = require('./utils');

const EXE = process.platform === 'win32' ? '.exe' : '';
const RELEASE_NAMES = {
  win32: 'yt-dlp.exe',
  darwin: 'yt-dlp_macos',
  linux: 'yt-dlp_linux',
};
const YTDLP_RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';

function run(command, args, { timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    let child;
    const finish = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(payload);
    };
    try {
      child = spawn(command, args, { windowsHide: true });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: '', message: err.message });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) { /* ignore */ }
      finish({ ok: false, stdout, stderr, message: '检测超时' });
    }, timeout);
    child.on('error', (err) => finish({ ok: false, stdout, stderr, message: err.message }));
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => finish({
      ok: code === 0,
      code,
      stdout,
      stderr,
      message: code === 0 ? '' : (stderr.trim().split(/\r?\n/).pop() || `退出码 ${code}`),
    }));
  });
}

async function findOnPath(name) {
  if (process.platform === 'win32') {
    const res = await run('where', [name], { timeout: 4000 });
    if (!res.ok) return '';
    return res.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  }
  const res = await run('which', [name], { timeout: 4000 });
  return res.ok ? (res.stdout.trim().split(/\r?\n/)[0] || '') : '';
}

function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function isFile(target) {
  try { return fs.statSync(target).isFile(); } catch (_) { return false; }
}

function isDir(target) {
  try { return fs.statSync(target).isDirectory(); } catch (_) { return false; }
}

class ToolManager {
  constructor({ appRoot, resourcesPath = '', isPackaged = false, userDataDir, store }) {
    this.appRoot = appRoot;
    this.resourcesPath = resourcesPath;
    this.isPackaged = isPackaged;
    this.userDataDir = userDataDir;
    this.store = store;
    this.binDir = path.join(userDataDir, 'bin');
    this.cache = { ytdlp: { ok: false }, ffmpeg: { ok: false }, deno: { ok: false } };
  }

  get settings() {
    return this.store.settings;
  }

  async detectYtdlp() {
    const custom = String(this.settings.ytdlpPath || '').trim();
    const candidates = [];
    if (custom && custom !== 'yt-dlp') candidates.push({ path: custom, source: 'custom', label: '自定义路径' });
    candidates.push({ path: path.join(this.binDir, `yt-dlp${EXE}`), source: 'installed', label: '应用数据目录' });
    if (this.resourcesPath) {
      candidates.push({ path: path.join(this.resourcesPath, 'bin', `yt-dlp${EXE}`), source: 'bundled', label: '应用内置' });
    }
    candidates.push({ path: path.join(this.appRoot, 'bin', `yt-dlp${EXE}`), source: 'bundled', label: '项目内置' });
    candidates.push({ path: 'yt-dlp', source: 'path', label: '系统 PATH' });

    for (const candidate of candidates) {
      if (candidate.source !== 'path' && !isFile(candidate.path)) continue;
      // eslint-disable-next-line no-await-in-loop
      const res = await run(candidate.path, ['--version'], { timeout: 12000 });
      if (res.ok) {
        let resolved = candidate.path;
        if (candidate.source === 'path') resolved = (await findOnPath('yt-dlp')) || candidate.path;
        return {
          ok: true,
          version: firstLine(res.stdout),
          path: resolved,
          runPath: candidate.path,
          source: candidate.source,
          sourceLabel: candidate.label,
        };
      }
    }
    return {
      ok: false, version: '', path: '', runPath: 'yt-dlp', source: '', sourceLabel: '',
      message: '未找到 yt-dlp，可点击「一键安装」自动下载官方版本',
    };
  }

  async detectFfmpeg() {
    const custom = String(this.settings.ffmpegPath || '').trim();
    const candidates = [];
    if (custom && custom !== 'ffmpeg') {
      let target = custom;
      if (isDir(target)) target = path.join(target, `ffmpeg${EXE}`);
      candidates.push({ path: target, source: 'custom', label: '自定义路径' });
    }
    candidates.push({ path: path.join(this.binDir, `ffmpeg${EXE}`), source: 'installed', label: '应用数据目录' });
    if (this.resourcesPath) {
      candidates.push({ path: path.join(this.resourcesPath, 'bin', `ffmpeg${EXE}`), source: 'bundled', label: '应用内置' });
    }
    candidates.push({ path: path.join(this.appRoot, 'bin', `ffmpeg${EXE}`), source: 'bundled', label: '项目内置' });
    candidates.push({ path: 'ffmpeg', source: 'path', label: '系统 PATH' });

    for (const candidate of candidates) {
      if (candidate.source !== 'path' && !isFile(candidate.path)) continue;
      // eslint-disable-next-line no-await-in-loop
      const res = await run(candidate.path, ['-version'], { timeout: 12000 });
      if (res.ok) {
        let resolved = candidate.path;
        if (candidate.source === 'path') resolved = (await findOnPath('ffmpeg')) || candidate.path;
        const line = firstLine(res.stdout);
        const match = line.match(/ffmpeg version\s+(\S+)/i);
        return {
          ok: true,
          version: match ? match[1] : line.slice(0, 40),
          path: resolved,
          runPath: candidate.path,
          source: candidate.source,
          sourceLabel: candidate.label,
        };
      }
    }
    return {
      ok: false, version: '', path: '', runPath: 'ffmpeg', source: '', sourceLabel: '',
      message: '未找到 ffmpeg：合并高清音视频、转换 MP3 时需要它',
    };
  }

  async detectDeno() {
    const custom = String(this.settings.denoPath || '').trim();
    const candidates = [];
    if (custom && custom !== 'deno') {
      let target = custom;
      if (isDir(target)) target = path.join(target, `deno${EXE}`);
      candidates.push({ path: target, source: 'custom', label: '自定义路径' });
    }
    candidates.push({ path: path.join(this.binDir, `deno${EXE}`), source: 'installed', label: '应用数据目录' });
    if (this.resourcesPath) {
      candidates.push({ path: path.join(this.resourcesPath, 'bin', `deno${EXE}`), source: 'bundled', label: '应用内置' });
    }
    candidates.push({ path: path.join(this.appRoot, 'bin', `deno${EXE}`), source: 'bundled', label: '项目内置' });

    for (const candidate of candidates) {
      if (!isFile(candidate.path)) continue;
      // eslint-disable-next-line no-await-in-loop
      const res = await run(candidate.path, ['--version'], { timeout: 8000 });
      if (res.ok) {
        return {
          ok: true,
          version: firstLine(res.stdout),
          path: candidate.path,
          runPath: candidate.path,
          source: candidate.source,
          sourceLabel: candidate.label,
        };
      }
    }

    const resolved = await findOnPath('deno');
    if (!resolved) return { ok: false, version: '', path: '', source: '', sourceLabel: '' };
    const res = await run(resolved, ['--version'], { timeout: 8000 });
    if (!res.ok) return { ok: false, version: '', path: '', source: '', sourceLabel: '' };
    return { ok: true, version: firstLine(res.stdout), path: resolved, runPath: resolved, source: 'path', sourceLabel: '系统 PATH' };
  }

  async detectAll() {
    const [ytdlp, ffmpeg, deno] = await Promise.all([
      this.detectYtdlp(),
      this.detectFfmpeg(),
      this.detectDeno(),
    ]);
    this.cache = { ytdlp, ffmpeg, deno, checkedAt: Date.now() };
    return this.cache;
  }

  async checkPath(kind, value) {
    const raw = String(value || '').trim();
    if (!raw) return { ok: false, message: '路径为空' };
    if (kind === 'ffmpeg') {
      let target = raw;
      if (isDir(target)) target = path.join(target, `ffmpeg${EXE}`);
      const args = ['-version'];
      const res = await run(target, args, { timeout: 10000 });
      if (!res.ok) return { ok: false, message: res.message || '无法运行 ffmpeg' };
      const line = firstLine(res.stdout);
      const match = line.match(/ffmpeg version\s+(\S+)/i);
      return { ok: true, version: match ? match[1] : line.slice(0, 60), message: line };
    }
    if (kind === 'deno') {
      const res = await run(raw, ['--version'], { timeout: 8000 });
      return res.ok ? { ok: true, version: firstLine(res.stdout), message: firstLine(res.stdout) } : { ok: false, message: res.message || '无法运行 deno' };
    }
    const res = await run(raw, ['--version'], { timeout: 10000 });
    if (!res.ok) return { ok: false, message: res.message || '无法运行 yt-dlp' };
    return { ok: true, version: firstLine(res.stdout), message: firstLine(res.stdout) };
  }

  // 一键安装 / 更新 yt-dlp 官方二进制到用户数据目录（不覆盖系统 PATH 与项目文件）
  async installYtdlp(onProgress = () => {}) {
    ensureDir(this.binDir);
    const releaseName = RELEASE_NAMES[process.platform] || RELEASE_NAMES.linux;
    const url = `${YTDLP_RELEASE_URL}/${releaseName}`;
    const target = path.join(this.binDir, `yt-dlp${EXE}`);
    const tmp = `${target}.download`;
    onProgress({ phase: 'start', percent: 0, message: '正在连接 GitHub 下载服务器…' });

    const controller = new AbortController();
    let idleTimer = setTimeout(() => controller.abort(new Error('连接超时')), 30000);
    const bump = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(new Error('下载超时')), 30000);
    };

    try {
      let response;
      try {
        response = await fetch(url, {
          redirect: 'follow',
          signal: controller.signal,
          headers: { 'User-Agent': 'OmniGrab/2.3' },
        });
      } catch (err) {
        throw new Error(`无法连接下载服务器：${err.message}`);
      }
      if (!response.ok || !response.body) {
        throw new Error(`下载失败：HTTP ${response.status} ${response.statusText || ''}`.trim());
      }
      const total = Number(response.headers.get('content-length')) || 0;
      const out = fs.createWriteStream(tmp);
      const stream = Readable.fromWeb(response.body);
      let outError = null;
      out.on('error', (err) => { outError = err; });
      let received = 0;
      let emitted = 0;
      try {
        for await (const chunk of stream) {
          if (outError) throw outError;
          bump();
          received += chunk.length;
          if (!out.write(chunk)) await once(out, 'drain');
          const now = Date.now();
          if (now - emitted > 200) {
            emitted = now;
            onProgress({
              phase: 'downloading',
              received,
              total,
              percent: total ? Math.min(99, Math.round((received / total) * 100)) : 0,
              message: total
                ? `正在下载 yt-dlp  ${formatSize(received)} / ${formatSize(total)}`
                : `正在下载 yt-dlp  ${formatSize(received)}`,
            });
          }
        }
        if (outError) throw outError;
        out.end();
        await finished(out);
      } catch (err) {
        try { stream.destroy(); } catch (_) { /* ignore */ }
        out.destroy();
        try { await finished(out); } catch (_) { /* ignore */ }
        throw new Error(`下载中断：${(outError || err).message}`);
      }
      fs.renameSync(tmp, target);
      if (process.platform !== 'win32') fs.chmodSync(target, 0o755);
      const detected = await this.detectAll();
      if (!detected.ytdlp.ok) throw new Error('文件已下载，但 yt-dlp 无法运行');
      onProgress({ phase: 'done', percent: 100, message: `yt-dlp ${detected.ytdlp.version} 已就绪` });
      return detected.ytdlp;
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
      throw err;
    } finally {
      clearTimeout(idleTimer);
    }
  }
}

module.exports = { ToolManager };
