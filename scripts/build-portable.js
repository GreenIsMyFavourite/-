'use strict';

/**
 * 一键生成 Windows x64 便携版：
 *   1. 准备内置工具（yt-dlp / Deno / FFmpeg）到 bin/
 *   2. 用 electron-builder 生成免安装目录 dist/OmniGrab-<version>-win-x64/
 *   3. 写入中文使用说明，并压缩为同名 zip 便于拷贝分发
 *
 * 用法：npm run build:portable  （加 -- --no-zip 可跳过压缩）
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { prepareTools } = require('./prepare-tools');

const ROOT = path.resolve(__dirname, '..');
const README_NAME = '使用说明.txt';
const REQUIRED_RESOURCES = ['yt-dlp.exe', 'deno.exe', 'ffmpeg.exe', 'ffprobe.exe'];

function log(message) {
  process.stdout.write(`[build-portable] ${message}\n`);
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

function writeUsage(folder, pkg, tools) {
  const ffmpegVersion = (String(tools.versions.ffmpeg).match(/ffmpeg version\s+(\S+)/i) || [])[1] || tools.versions.ffmpeg;
  const denoVersion = (String(tools.versions.deno).match(/deno\s+(\S+)/i) || [])[1] || tools.versions.deno;
  const text = [
    `万能抓取 OmniGrab v${pkg.version}（Windows x64 便携版）`,
    '',
    '【如何使用】',
    '1. 把整个文件夹拷贝到任意位置（U 盘、桌面、其他电脑均可），双击 OmniGrab.exe 即可运行，无需安装。',
    '2. 请保持文件夹完整，不要单独移动或删除 resources 目录；移动软件时请整体移动本文件夹。',
    '',
    '【已内置的组件】',
    `- yt-dlp ${tools.versions.ytdlp}（独立版，已包含 Python 运行时）`,
    `- FFmpeg / FFprobe ${ffmpegVersion}（含全部依赖 DLL）`,
    `- Deno ${denoVersion}（yt-dlp 解析站点脚本所需）`,
    '- Electron 运行时与全部 Node.js 依赖',
    '- 第三方组件遵循各自开源许可：yt-dlp（Unlicense）、FFmpeg / FFprobe（GPL v3，源码见 ffmpeg.org）、Deno（MIT）、Electron（MIT）、koffi（MIT）',
    '',
    '【数据保存位置】',
    '- 默认：设置、历史记录、日志、插件、嗅探登录态保存在 %APPDATA%\\OmniGrab（与同机开发版/安装版共用）。',
    '  把整个文件夹拷贝给别人时，对方电脑上是全新状态，不会带有你的历史记录和登录态。',
    '- 想清空自己的记录：在软件「历史记录」中清空；彻底重置可退出软件后删除 %APPDATA%\\OmniGrab（会同时清空设置）。',
    '- 可选便携数据模式：在 OmniGrab.exe 同目录新建一个名为 data 的空文件夹后重启软件，',
    '  数据会改存到该文件夹内并随文件夹一起移动；把含个人数据的文件夹给别人前，请先删除 data 文件夹。',
    '- 默认下载目录：系统「下载」文件夹下的 OmniGrab 子文件夹（可在设置中修改）',
    '',
    '【使用须知】',
    '- 仅用于下载您拥有权利、已获授权或可合法公开保存的内容。',
    '- 软件不提供 DRM 破解或付费内容绕过；遇到不支持的站点可使用内置「网页嗅探」。',
    '- 首次运行如被 Windows SmartScreen 提示，是因为未购买代码签名证书，选择「更多信息 → 仍要运行」即可。',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(folder, README_NAME), `\uFEFF${text}`, 'utf8');
}

/** 重命名目录并容忍杀毒软件短暂占用（Windows 下刚生成的 exe 常被扫描导致 EPERM） */
function moveDirWithRetry(from, to) {
  let lastError = null;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(from, to);
      return;
    } catch (err) {
      lastError = err;
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err.code)) break;
      if (attempt < 8) {
        const waitSeconds = Math.min(attempt, 5);
        log(`重命名目录时文件被占用（${err.code}），${waitSeconds} 秒后重试（${attempt}/8）…`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitSeconds * 1000);
      }
    }
  }
  throw new Error(`无法将打包目录重命名为 ${path.basename(to)}：${lastError ? lastError.message : '未知错误'}（请确认没有程序打开 dist/win-unpacked 中的文件后重试）`);
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('便携版打包当前仅支持 Windows x64');
  }
  const skipZip = process.argv.includes('--no-zip');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const tools = await prepareTools();

  const builder = require('electron-builder');
  const distDir = path.join(ROOT, 'dist');
  const rawDir = path.join(distDir, 'win-unpacked');
  const folderName = `OmniGrab-${pkg.version}-win-x64`;
  const finalDir = path.join(distDir, folderName);
  const zipPath = path.join(distDir, `${folderName}.zip`);

  fs.rmSync(rawDir, { recursive: true, force: true });
  fs.rmSync(finalDir, { recursive: true, force: true });
  fs.rmSync(zipPath, { force: true });

  log('正在调用 electron-builder 生成免安装目录…');
  let buildError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await builder.build({
        projectDir: ROOT,
        targets: builder.Platform.WINDOWS.createTarget('dir', builder.Arch.x64),
        publish: 'never',
        // 不要在这里展开 pkg.build：electron-builder 会自动读取 package.json 的 build 字段，
        // 重复传数组字段（如 extraResources）会被合并成两份并并发复制同一目标文件，导致 EBUSY
        config: {
          directories: { ...((pkg.build && pkg.build.directories) || {}), output: distDir },
        },
      });
      buildError = null;
      break;
    } catch (err) {
      buildError = err;
      if (attempt >= 2) break;
      log(`打包时出现异常（${err.message}），2 秒后清理并重试一次…`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
      fs.rmSync(rawDir, { recursive: true, force: true });
    }
  }
  if (buildError) throw buildError;

  if (!fs.existsSync(path.join(rawDir, 'OmniGrab.exe'))) {
    throw new Error('打包结果中未找到 OmniGrab.exe');
  }

  const bundledDir = path.join(rawDir, 'resources', 'bin');
  const missing = REQUIRED_RESOURCES.filter((name) => !fs.existsSync(path.join(bundledDir, name)));
  if (missing.length) {
    throw new Error(`resources\\bin 缺少内置工具：${missing.join('、')}`);
  }

  moveDirWithRetry(rawDir, finalDir);
  writeUsage(finalDir, pkg, tools);

  const totalSize = dirSize(finalDir);
  log(`免安装目录已生成：${finalDir}`);
  log(`目录体积：${formatSize(totalSize)}`);

  if (!skipZip) {
    log('正在压缩 zip（体积较大，请稍候）…');
    // 必须使用 Windows 自带的 bsdtar（支持 zip）；PATH 里的 GNU tar 不认盘符路径也不支持 zip
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const zip = spawnSync(fs.existsSync(sysTar) ? sysTar : 'tar.exe', ['-a', '-c', '-f', zipPath, '-C', distDir, folderName], { stdio: 'inherit' });
    if (zip.error || zip.status !== 0) {
      throw new Error(`zip 压缩失败：${zip.error ? zip.error.message : `退出码 ${zip.status}`}`);
    }
    log(`zip 已生成：${zipPath}（${formatSize(fs.statSync(zipPath).size)}）`);
  }

  log('完成。把整个文件夹（或 zip 解压后的文件夹）拷贝给他人即可直接运行 OmniGrab.exe。');
}

main().catch((err) => {
  process.stderr.write(`[build-portable] 失败：${err.message}\n`);
  process.exit(1);
});
