'use strict';

/**
 * 准备便携版所需的内置命令行工具，统一放到项目 bin/ 目录：
 *   - yt-dlp.exe    官方独立版（自带 Python）
 *   - deno.exe      JS 运行时（yt-dlp 解析 YouTube 等站点签名时需要）
 *   - ffmpeg.exe / ffprobe.exe + 同目录 DLL（默认 BtbN 共享构建；GitHub 不可用时回退到 npm registry 上的静态构建）
 *
 * 已存在的文件不会重复下载；可用 `node scripts/prepare-tools.js` 单独执行。
 * 可选环境变量：
 *   DENO_SRC=deno.exe 的本地路径     直接从本地复制 Deno
 *   OMNIGRAB_FFMPEG_DIR=目录路径      直接从本地复制 ffmpeg.exe / ffprobe.exe / *.dll
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { Readable } = require('node:stream');
const { finished } = require('node:stream/promises');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin');
const IS_WIN = process.platform === 'win32';

const SOURCES = {
  ytdlp: {
    url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    target: 'yt-dlp.exe',
  },
  deno: {
    url: 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip',
    target: 'deno.exe',
  },
  ffmpeg: {
    url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip',
    npmFallback: [
      'https://registry.npmjs.org/@seankit/ffmpeg-win32-x64/-/ffmpeg-win32-x64-9.0.2.tgz',
      'https://registry.npmjs.org/@seankit/ffprobe-win32-x64/-/ffprobe-win32-x64-9.0.2.tgz',
    ],
    targets: ['ffmpeg.exe', 'ffprobe.exe'],
  },
};

function log(message) {
  process.stdout.write(`[prepare-tools] ${message}\n`);
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function fileSize(target) {
  try { return fs.statSync(target).size; } catch (_) { return 0; }
}

function exists(target) {
  try { return fs.statSync(target).isFile() && fs.statSync(target).size > 0; } catch (_) { return false; }
}

async function download(url, dest, label) {
  const tmp = `${dest}.download`;
  fs.rmSync(tmp, { force: true });
  log(`下载 ${label}：${url}`);
  let response;
  try {
    response = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'OmniGrab-Build/2.4' },
    });
  } catch (err) {
    throw new Error(`${label} 下载失败（无法连接）：${err.message}`);
  }
  if (!response.ok || !response.body) {
    throw new Error(`${label} 下载失败：HTTP ${response.status} ${response.statusText || ''}`.trim());
  }
  const total = Number(response.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(tmp);
  let outError = null;
  out.on('error', (err) => { outError = err; });
  let received = 0;
  let lastPrint = 0;
  try {
    for await (const chunk of Readable.fromWeb(response.body)) {
      if (outError) throw outError;
      received += chunk.length;
      if (!out.write(chunk)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => {
            out.off('error', onError);
            resolve();
          };
          const onError = (err) => {
            out.off('drain', onDrain);
            reject(err);
          };
          out.once('drain', onDrain);
          out.once('error', onError);
        });
      }
      const now = Date.now();
      if (now - lastPrint > 1500) {
        lastPrint = now;
        const pct = total ? ` (${Math.round((received / total) * 100)}%)` : '';
        process.stdout.write(`[prepare-tools]   ${formatSize(received)} / ${total ? formatSize(total) : '?'}${pct}\n`);
      }
    }
    if (outError) throw outError;
    out.end();
    await finished(out);
  } catch (err) {
    try { out.destroy(); } catch (_) { /* ignore */ }
    fs.rmSync(tmp, { force: true });
    throw new Error(`${label} 下载中断：${(outError || err).message}`);
  }
  fs.rmSync(dest, { force: true });
  fs.renameSync(tmp, dest);
  log(`${label} 下载完成：${formatSize(received)}`);
}

function extractArchive(archivePath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (IS_WIN) {
    // 使用 Windows 自带的 bsdtar（System32\tar.exe），避免命中 Git 自带的不支持 zip 的 GNU tar
    const sysTar = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'tar.exe')
      : 'C:\\Windows\\System32\\tar.exe';
    const tarExe = fs.existsSync(sysTar) ? sysTar : 'tar.exe';
    const res = spawnSync(tarExe, ['-xf', archivePath, '-C', destDir], { encoding: 'utf8' });
    if (res.error) throw new Error(`解压失败（tar.exe）：${res.error.message}`);
    if (res.status !== 0) throw new Error(`解压失败（tar.exe 退出码 ${res.status}）：${(res.stderr || '').trim().slice(0, 300)}`);
    return;
  }
  const res = spawnSync('unzip', ['-oq', archivePath, '-d', destDir], { encoding: 'utf8' });
  if (res.error || res.status !== 0) throw new Error(`解压失败（unzip）：${res.error ? res.error.message : (res.stderr || '').trim()}`);
}

function findFile(dir, name) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findFile(path.join(dir, entry.name), name);
    if (found) return found;
  }
  return '';
}

function whereOnPath(name) {
  if (!IS_WIN) {
    const res = spawnSync('which', [name], { encoding: 'utf8' });
    const line = res.status === 0 ? String(res.stdout || '').split(/\r?\n/)[0].trim() : '';
    return line || '';
  }
  const res = spawnSync('where', [name], { encoding: 'utf8' });
  if (res.status !== 0) return '';
  return String(res.stdout || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function runVersion(exe, args) {
  const res = spawnSync(exe, args, { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (res.error) throw new Error(`无法运行 ${path.basename(exe)}：${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`${path.basename(exe)} 运行失败（退出码 ${res.status}）：${(res.stderr || res.stdout || '').trim().slice(0, 300)}`);
  }
  const lines = String(res.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines[0] || '';
}

function copyFfmpegFromDir(srcDir) {
  const srcFfmpeg = path.join(srcDir, 'ffmpeg.exe');
  const srcProbe = path.join(srcDir, 'ffprobe.exe');
  if (!exists(srcFfmpeg) || !exists(srcProbe)) {
    throw new Error(`目录中缺少 ffmpeg.exe 或 ffprobe.exe：${srcDir}`);
  }
  fs.mkdirSync(BIN, { recursive: true });
  fs.copyFileSync(srcFfmpeg, path.join(BIN, 'ffmpeg.exe'));
  fs.copyFileSync(srcProbe, path.join(BIN, 'ffprobe.exe'));
  let dllCount = 0;
  for (const name of fs.readdirSync(srcDir)) {
    if (!/\.dll$/i.test(name)) continue;
    fs.copyFileSync(path.join(srcDir, name), path.join(BIN, name));
    dllCount += 1;
  }
  log(`FFmpeg 已复制到 bin/：ffmpeg.exe / ffprobe.exe${dllCount ? ` + ${dllCount} 个 DLL` : ''}`);
}

async function ensureYtdlp() {
  const target = path.join(BIN, SOURCES.ytdlp.target);
  if (!exists(target)) {
    log('未找到 bin/yt-dlp.exe，开始下载官方最新版…');
    await download(SOURCES.ytdlp.url, target, 'yt-dlp');
  }
  return target;
}

async function ensureDeno() {
  const target = path.join(BIN, SOURCES.deno.target);
  if (exists(target)) return target;
  const local = process.env.DENO_SRC || whereOnPath('deno');
  if (local && exists(local)) {
    fs.mkdirSync(BIN, { recursive: true });
    fs.copyFileSync(local, target);
    log(`已从本地复制 Deno：${local}`);
    return target;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-deno-'));
  const zip = path.join(tmpDir, 'deno.zip');
  try {
    log('未找到 bin/deno.exe，开始下载 Deno 官方最新版…');
    await download(SOURCES.deno.url, zip, 'Deno');
    const extracted = path.join(tmpDir, 'extracted');
    extractArchive(zip, extracted);
    const found = findFile(extracted, 'deno.exe');
    if (!found) throw new Error('Deno 压缩包中未找到 deno.exe');
    fs.mkdirSync(BIN, { recursive: true });
    fs.copyFileSync(found, target);
    log(`Deno 已就位：${formatSize(fileSize(target))}`);
    return target;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function downloadFfmpegFromGithub() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-ffmpeg-'));
  const archive = path.join(tmpDir, 'ffmpeg.zip');
  try {
    log('未找到 bin/ffmpeg.exe，开始下载 FFmpeg 共享构建（GPL，win64）…');
    await download(SOURCES.ffmpeg.url, archive, 'FFmpeg');
    const extracted = path.join(tmpDir, 'extracted');
    extractArchive(archive, extracted);
    const found = findFile(extracted, 'ffmpeg.exe');
    if (!found) throw new Error('FFmpeg 压缩包中未找到 ffmpeg.exe');
    copyFfmpegFromDir(path.dirname(found));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function downloadFfmpegFromNpm() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-ffmpeg-npm-'));
  try {
    const files = ['ffmpeg.exe', 'ffprobe.exe'];
    for (let i = 0; i < SOURCES.ffmpeg.npmFallback.length; i += 1) {
      const url = SOURCES.ffmpeg.npmFallback[i];
      const archive = path.join(tmpDir, `${files[i]}.tgz`);
      // eslint-disable-next-line no-await-in-loop
      await download(url, archive, `${files[i]}（npm 备用源）`);
      const extracted = path.join(tmpDir, `extract-${i}`);
      extractArchive(archive, extracted);
      const found = findFile(extracted, files[i]);
      if (!found) throw new Error(`${files[i]} 压缩包中未找到可执行文件`);
      fs.mkdirSync(BIN, { recursive: true });
      fs.copyFileSync(found, path.join(BIN, files[i]));
    }
    log('FFmpeg 已从 npm 备用源就位：ffmpeg.exe / ffprobe.exe');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function ensureFfmpeg() {
  const ffmpeg = path.join(BIN, 'ffmpeg.exe');
  const ffprobe = path.join(BIN, 'ffprobe.exe');
  if (exists(ffmpeg) && exists(ffprobe)) return { ffmpeg, ffprobe };
  if (process.env.OMNIGRAB_FFMPEG_DIR) {
    copyFfmpegFromDir(process.env.OMNIGRAB_FFMPEG_DIR);
    return { ffmpeg, ffprobe };
  }
  try {
    await downloadFfmpegFromGithub();
  } catch (err) {
    log(`GitHub 源不可用（${err.message}），改用 npm registry 备用源…`);
    await downloadFfmpegFromNpm();
  }
  return { ffmpeg, ffprobe };
}

async function prepareTools() {
  if (!IS_WIN) {
    throw new Error('当前内置工具（yt-dlp.exe / deno.exe / ffmpeg.exe）仅面向 Windows x64 打包');
  }
  fs.mkdirSync(BIN, { recursive: true });

  await ensureYtdlp();
  await ensureDeno();
  await ensureFfmpeg();

  const versions = {
    ytdlp: runVersion(path.join(BIN, 'yt-dlp.exe'), ['--version']),
    deno: runVersion(path.join(BIN, 'deno.exe'), ['--version']),
    ffmpeg: runVersion(path.join(BIN, 'ffmpeg.exe'), ['-version']),
    ffprobe: runVersion(path.join(BIN, 'ffprobe.exe'), ['-version']),
  };

  const total = fs.readdirSync(BIN)
    .map((name) => fileSize(path.join(BIN, name)))
    .reduce((sum, size) => sum + size, 0);

  log(`yt-dlp  ${versions.ytdlp}`);
  log(`deno    ${versions.deno}`);
  log(`ffmpeg  ${versions.ffmpeg}`);
  log(`ffprobe ${versions.ffprobe}`);
  log(`bin/ 合计 ${formatSize(total)}`);
  return { binDir: BIN, versions, total };
}

module.exports = {
  prepareTools,
  SOURCES,
  BIN,
  ROOT,
  IS_WIN,
  download,
  extractArchive,
  findFile,
  runVersion,
  exists,
  fileSize,
  formatSize,
};

if (require.main === module) {
  prepareTools().catch((err) => {
    process.stderr.write(`[prepare-tools] 失败：${err.message}\n`);
    process.exit(1);
  });
}
