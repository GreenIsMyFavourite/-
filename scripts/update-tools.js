'use strict';

/**
 * 检查并更新 bin/ 下的内置工具到官方最新版：
 *   - yt-dlp            GitHub Release 最新稳定版（使用 SHA2-256SUMS 校验）
 *   - Deno              GitHub Release 最新稳定版（优先 dl.deno.land 官方镜像，校验 .sha256sum）
 *   - FFmpeg / FFprobe  npm 包 @seankit/ffmpeg-win32-x64 / @seankit/ffprobe-win32-x64 最新版（校验 npm integrity）
 *
 * 只替换版本有变化的工具；检查最新版本失败时保留当前内置版本并警告；
 * 下载、校验或替换失败时抛错退出（不会留下半成品）。
 *
 * 用法：
 *   node scripts/update-tools.js           检查并更新
 *   node scripts/update-tools.js --check   仅检查并输出当前版本与最新版本
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {
  prepareTools, BIN, IS_WIN, download, extractArchive, findFile, runVersion, exists,
} = require('./prepare-tools');

const USER_AGENT = 'OmniGrab-Release/2.5';
const NPM_FFMPEG = '@seankit/ffmpeg-win32-x64';
const NPM_FFPROBE = '@seankit/ffprobe-win32-x64';

function log(message) {
  process.stdout.write(`[update-tools] ${message}\n`);
}

function warn(message) {
  process.stderr.write(`[update-tools] 警告：${message}\n`);
}

async function fetchText(url, { timeout = 30000 } = {}) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim() + `：${url}`);
  }
  return response.text();
}

async function fetchJson(url, options) {
  const text = await fetchText(url, options);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`响应不是合法 JSON（${url}）：${err.message}`);
  }
}

function hashFile(file, algorithm, encoding) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest(encoding)));
  });
}

function replaceFile(stagedPath, targetPath, label) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  try {
    fs.renameSync(stagedPath, targetPath);
  } catch (err) {
    try {
      fs.copyFileSync(stagedPath, targetPath);
      fs.rmSync(stagedPath, { force: true });
    } catch (err2) {
      throw new Error(`替换 ${label} 失败（可能正在被运行中的 OmniGrab 使用，请先完全退出后重试）：${err2.code || err2.message}`);
    }
  }
}

function safeVersion(exe, args) {
  try {
    return runVersion(exe, args);
  } catch (_) {
    return '';
  }
}

function parseDenoVersion(raw) {
  const match = String(raw).match(/deno\s+([0-9][^\s]*)/i);
  return match ? match[1] : '';
}

function parseFfmpegVersion(raw) {
  const match = String(raw).match(/(?:ffmpeg|ffprobe) version\s+([0-9]+(?:\.[0-9]+)*)/i);
  return match ? match[1] : '';
}

// ---------- yt-dlp ----------

async function checkYtdlp() {
  const dest = path.join(BIN, 'yt-dlp.exe');
  const current = exists(dest) ? safeVersion(dest, ['--version']) : '';
  const release = await fetchJson('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest');
  const latest = String(release.tag_name || '').trim();
  if (!latest) throw new Error('GitHub API 未返回 yt-dlp 版本号');
  return { dest, current, latest };
}

async function updateYtdlp(info) {
  const assetBase = `https://github.com/yt-dlp/yt-dlp/releases/download/${encodeURIComponent(info.latest)}`;
  const staged = path.join(BIN, 'yt-dlp.exe.new');
  fs.rmSync(staged, { force: true });
  await download(`${assetBase}/yt-dlp.exe`, staged, `yt-dlp ${info.latest}`);
  try {
    let expected = '';
    try {
      const sums = await fetchText(`${assetBase}/SHA2-256SUMS`);
      const line = sums.split(/\r?\n/).map((item) => item.trim()).find((item) => /\byt-dlp\.exe$/i.test(item));
      if (line) expected = line.split(/\s+/)[0];
    } catch (err) {
      warn(`获取 yt-dlp 校验文件失败（${err.message}），跳过哈希校验`);
    }
    if (expected) {
      const actual = await hashFile(staged, 'sha256', 'hex');
      if (actual.toLowerCase() !== expected.toLowerCase()) {
        throw new Error(`yt-dlp 校验失败：期望 ${expected}，实际 ${actual}`);
      }
    }
    replaceFile(staged, info.dest, 'yt-dlp.exe');
  } catch (err) {
    fs.rmSync(staged, { force: true });
    throw err;
  }
  const version = runVersion(info.dest, ['--version']);
  log(`yt-dlp 已更新：${info.current || '无'} → ${version}`);
  return version;
}

// ---------- Deno ----------

async function checkDeno() {
  const dest = path.join(BIN, 'deno.exe');
  const current = exists(dest) ? parseDenoVersion(safeVersion(dest, ['--version'])) : '';
  const release = await fetchJson('https://api.github.com/repos/denoland/deno/releases/latest');
  const tag = String(release.tag_name || '').trim();
  const latest = tag.replace(/^v/i, '');
  if (!latest) throw new Error('GitHub API 未返回 Deno 版本号');
  return { dest, current, latest, tag };
}

async function updateDeno(info) {
  const mirrorUrl = `https://dl.deno.land/release/${info.tag}/deno-x86_64-pc-windows-msvc.zip`;
  const githubUrl = `https://github.com/denoland/deno/releases/download/${info.tag}/deno-x86_64-pc-windows-msvc.zip`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-deno-update-'));
  try {
    const zip = path.join(tmpDir, 'deno.zip');
    let lastError = null;
    let downloaded = false;
    for (const url of [mirrorUrl, githubUrl]) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await download(url, zip, `Deno ${info.latest}`);
        downloaded = true;
        break;
      } catch (err) {
        lastError = err;
        warn(`Deno 下载源失败（${url}）：${err.message}`);
      }
    }
    if (!downloaded) throw lastError || new Error('Deno 所有下载源均不可用');

    let expected = '';
    try {
      const sumText = await fetchText(`${mirrorUrl}.sha256sum`, { timeout: 15000 });
      const match = sumText.match(/\b([0-9a-f]{64})\b/i);
      if (match) expected = match[1];
    } catch (err) {
      warn(`获取 Deno 校验文件失败（${err.message}），跳过哈希校验`);
    }
    if (expected) {
      const actual = await hashFile(zip, 'sha256', 'hex');
      if (actual.toLowerCase() !== expected.toLowerCase()) {
        throw new Error(`Deno 校验失败：期望 ${expected}，实际 ${actual}`);
      }
    }

    const extracted = path.join(tmpDir, 'extracted');
    extractArchive(zip, extracted);
    const found = findFile(extracted, 'deno.exe');
    if (!found) throw new Error('Deno 压缩包中未找到 deno.exe');
    const staged = path.join(BIN, 'deno.exe.new');
    fs.rmSync(staged, { force: true });
    fs.copyFileSync(found, staged);
    replaceFile(staged, info.dest, 'deno.exe');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const actualVersion = parseDenoVersion(runVersion(info.dest, ['--version']));
  log(`Deno 已更新：${info.current || '无'} → ${actualVersion || info.latest}`);
  return actualVersion || info.latest;
}

// ---------- FFmpeg / FFprobe（npm 静态构建） ----------

async function npmLatest(name) {
  const data = await fetchJson(`https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`);
  const version = String(data.version || '').trim();
  const tarball = data.dist && data.dist.tarball;
  const integrity = data.dist && data.dist.integrity;
  if (!version || !tarball) throw new Error(`npm 未返回 ${name} 的最新版本信息`);
  return { version, tarball, integrity };
}

async function checkFfmpeg() {
  const ffmpegExe = path.join(BIN, 'ffmpeg.exe');
  const ffprobeExe = path.join(BIN, 'ffprobe.exe');
  const currentFfmpeg = exists(ffmpegExe) ? parseFfmpegVersion(safeVersion(ffmpegExe, ['-version'])) : '';
  const currentFfprobe = exists(ffprobeExe) ? parseFfmpegVersion(safeVersion(ffprobeExe, ['-version'])) : '';
  const [ffmpegPkg, ffprobePkg] = await Promise.all([npmLatest(NPM_FFMPEG), npmLatest(NPM_FFPROBE)]);
  return { ffmpegExe, ffprobeExe, currentFfmpeg, currentFfprobe, ffmpegPkg, ffprobePkg };
}

async function updateFfmpegPackage({ name, exe, tarball, integrity, version }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-ffmpeg-update-'));
  try {
    const archive = path.join(tmpDir, `${name}.tgz`);
    await download(tarball, archive, `${name} ${version}（npm）`);
    const match = integrity ? String(integrity).match(/^(sha\d+)-(.+)$/) : null;
    if (match) {
      const actual = await hashFile(archive, match[1], 'base64');
      if (actual !== match[2]) throw new Error(`${name} 完整性校验失败（${match[1]}）`);
    } else {
      warn(`${name} 未提供 npm integrity，跳过完整性校验`);
    }
    const extracted = path.join(tmpDir, 'extracted');
    extractArchive(archive, extracted);
    const found = findFile(extracted, path.basename(exe));
    if (!found) throw new Error(`${name} 压缩包中未找到 ${path.basename(exe)}`);
    const staged = `${exe}.new`;
    fs.rmSync(staged, { force: true });
    fs.copyFileSync(found, staged);
    replaceFile(staged, exe, path.basename(exe));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function updateFfmpeg(info) {
  const changes = [];
  if (info.currentFfmpeg !== info.ffmpegPkg.version) {
    await updateFfmpegPackage({
      name: 'ffmpeg',
      exe: info.ffmpegExe,
      tarball: info.ffmpegPkg.tarball,
      integrity: info.ffmpegPkg.integrity,
      version: info.ffmpegPkg.version,
    });
    changes.push(`ffmpeg ${info.currentFfmpeg || '无'} → ${info.ffmpegPkg.version}`);
  }
  if (info.currentFfprobe !== info.ffprobePkg.version) {
    await updateFfmpegPackage({
      name: 'ffprobe',
      exe: info.ffprobeExe,
      tarball: info.ffprobePkg.tarball,
      integrity: info.ffprobePkg.integrity,
      version: info.ffprobePkg.version,
    });
    changes.push(`ffprobe ${info.currentFfprobe || '无'} → ${info.ffprobePkg.version}`);
  }
  if (!changes.length) return [];
  const nowFfmpeg = parseFfmpegVersion(runVersion(info.ffmpegExe, ['-version']));
  const nowFfprobe = parseFfmpegVersion(runVersion(info.ffprobeExe, ['-version']));
  log(`FFmpeg 已更新：${changes.join('；')}（当前 ffmpeg ${nowFfmpeg} / ffprobe ${nowFfprobe}）`);
  return changes;
}

async function updateTools({ checkOnly = false } = {}) {
  if (!IS_WIN) {
    throw new Error('内置工具（yt-dlp.exe / deno.exe / ffmpeg.exe）更新目前仅支持 Windows x64');
  }
  fs.mkdirSync(BIN, { recursive: true });
  const report = [];

  // yt-dlp
  try {
    const info = await checkYtdlp();
    const upToDate = info.current === info.latest;
    log(`yt-dlp：当前 ${info.current || '未安装'}，最新 ${info.latest}${upToDate ? '（已是最新）' : ''}`);
    if (checkOnly || upToDate) {
      report.push({ name: 'yt-dlp', current: info.current, latest: info.latest, changed: false, wouldUpdate: !upToDate });
    } else {
      const version = await updateYtdlp(info);
      report.push({ name: 'yt-dlp', current: info.current, latest: version, changed: true });
    }
  } catch (err) {
    warn(`检查/更新 yt-dlp 失败（${err.message}）`);
    report.push({ name: 'yt-dlp', error: err.message, changed: false });
  }

  // Deno
  try {
    const info = await checkDeno();
    const upToDate = info.current === info.latest;
    log(`Deno：当前 ${info.current || '未安装'}，最新 ${info.latest}${upToDate ? '（已是最新）' : ''}`);
    if (checkOnly || upToDate) {
      report.push({ name: 'Deno', current: info.current, latest: info.latest, changed: false, wouldUpdate: !upToDate });
    } else {
      const version = await updateDeno(info);
      report.push({ name: 'Deno', current: info.current, latest: version, changed: true });
    }
  } catch (err) {
    warn(`检查/更新 Deno 失败（${err.message}）`);
    report.push({ name: 'Deno', error: err.message, changed: false });
  }

  // FFmpeg / FFprobe
  try {
    const info = await checkFfmpeg();
    const ffmpegUpToDate = info.currentFfmpeg === info.ffmpegPkg.version;
    const ffprobeUpToDate = info.currentFfprobe === info.ffprobePkg.version;
    const upToDate = ffmpegUpToDate && ffprobeUpToDate;
    log(`FFmpeg：当前 ffmpeg ${info.currentFfmpeg || '未安装'} / ffprobe ${info.currentFfprobe || '未安装'}，最新 ${info.ffmpegPkg.version} / ${info.ffprobePkg.version}${upToDate ? '（已是最新）' : ''}`);
    if (checkOnly || upToDate) {
      report.push({ name: 'FFmpeg', changed: false, wouldUpdate: !upToDate });
    } else {
      const changes = await updateFfmpeg(info);
      const changed = changes.length > 0;
      report.push({ name: 'FFmpeg', changed, changes });
      if (!changed) log('FFmpeg 已是最新');
    }
  } catch (err) {
    warn(`检查/更新 FFmpeg 失败（${err.message}）`);
    report.push({ name: 'FFmpeg', error: err.message, changed: false });
  }

  if (!checkOnly) {
    const tools = await prepareTools();
    log('完整性校验：');
    log(`  yt-dlp  ${tools.versions.ytdlp}`);
    log(`  Deno    ${tools.versions.deno}`);
    log(`  FFmpeg  ${tools.versions.ffmpeg}`);
    log(`  FFprobe ${tools.versions.ffprobe}`);
  }
  return report;
}

module.exports = { updateTools };

if (require.main === module) {
  const checkOnly = process.argv.includes('--check');
  updateTools({ checkOnly }).then((report) => {
    if (checkOnly) {
      const pending = report.filter((item) => item.wouldUpdate);
      log(pending.length ? `检查完成：${pending.map((item) => item.name).join('、')} 可更新` : '检查完成：全部已是最新');
    } else {
      const changed = report.filter((item) => item.changed);
      log(changed.length ? `更新完成：${changed.map((item) => item.name).join('、')}` : '全部已是最新，无需更新');
    }
  }).catch((err) => {
    process.stderr.write(`[update-tools] 失败：${err.message}\n`);
    process.exit(1);
  });
}
