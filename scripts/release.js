'use strict';

/**
 * 一键发版（Windows x64 便携版）：
 *   1. 检查并更新 bin/ 内置工具（yt-dlp / Deno / FFmpeg）
 *   2. 递增版本号并同步 package.json / package-lock.json / 渲染层版本标识
 *   3. 调用 scripts/build-portable.js 生成免安装目录与 zip
 *   4. 生成 zip 的 SHA256 校验文件并汇总输出
 *
 * 用法：
 *   npm run release                        # 更新工具 + 升 patch 版本 + 打包（默认）
 *   npm run release -- --bump minor        # 功能更新升 minor（patch / minor / major）
 *   npm run release -- --version 2.5.0     # 指定版本号
 *   npm run release -- --skip-tools        # 跳过工具检查，只升版本打包
 *   npm run release -- --no-bump           # 不升版本，重新打当前版本
 *   npm run release -- --no-zip            # 不生成 zip / SHA256
 *   npm run release -- --check-tools       # 只检查工具是否有新版，不打包
 *   npm run release -- --help
 *
 * 说明：打包失败时会自动把版本号文件回滚；bin/ 中已更新的工具会保留。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { updateTools } = require('./update-tools');

const ROOT = path.resolve(__dirname, '..');

function log(message) {
  process.stdout.write(`[release] ${message}\n`);
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function printHelp() {
  log('用法：npm run release -- [选项]');
  log('  --bump patch|minor|major   版本号递增方式（默认 patch）');
  log('  --version x.y.z            指定新版本号（优先于 --bump）');
  log('  --skip-tools               跳过内置工具更新');
  log('  --no-bump                  不修改版本号，重新打包当前版本');
  log('  --no-zip                   只生成免安装目录，不压缩 zip');
  log('  --check-tools              只检查工具更新，不打包');
}

function parseArgs(argv) {
  const opts = {
    bump: 'patch', version: '', skipTools: false, noBump: false, noZip: false, checkTools: false, help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--bump') {
      const value = argv[i + 1];
      if (!['patch', 'minor', 'major'].includes(value)) throw new Error('--bump 只支持 patch / minor / major');
      opts.bump = value;
      i += 1;
    } else if (arg.startsWith('--bump=')) {
      const value = arg.slice('--bump='.length);
      if (!['patch', 'minor', 'major'].includes(value)) throw new Error('--bump 只支持 patch / minor / major');
      opts.bump = value;
    } else if (arg === '--version') {
      opts.version = String(argv[i + 1] || '').trim();
      i += 1;
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length).trim();
    } else if (arg === '--skip-tools') {
      opts.skipTools = true;
    } else if (arg === '--no-bump') {
      opts.noBump = true;
    } else if (arg === '--no-zip') {
      opts.noZip = true;
    } else if (arg === '--check-tools') {
      opts.checkTools = true;
    } else {
      throw new Error(`未知参数：${arg}（可用 --help 查看说明）`);
    }
  }
  if (opts.version && !/^\d+\.\d+\.\d+$/.test(opts.version)) {
    throw new Error(`--version 需为 x.y.z 格式：${opts.version}`);
  }
  if (opts.version && opts.noBump) throw new Error('不能同时使用 --version 和 --no-bump');
  return opts;
}

function bumpVersion(version, type) {
  const [major, minor, patch] = version.split('.').map(Number);
  if (type === 'major') return `${major + 1}.0.0`;
  if (type === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function replaceOnce(content, search, replacement, label) {
  const index = content.indexOf(search);
  if (index === -1) throw new Error(`未在文件中找到预期的版本号位置：${label}`);
  if (content.indexOf(search, index + search.length) !== -1) throw new Error(`版本号位置不唯一：${label}`);
  return content.slice(0, index) + replacement + content.slice(index + search.length);
}

function planVersionEdits(oldVersion, newVersion) {
  const oldTag = `v${oldVersion}`;
  const newTag = `v${newVersion}`;
  return [
    {
      file: 'package.json',
      edits: [{
        label: 'package.json 顶层 version',
        from: `"name": "omnigrab",\n  "version": "${oldVersion}"`,
        to: `"name": "omnigrab",\n  "version": "${newVersion}"`,
      }],
    },
    {
      file: 'package-lock.json',
      edits: [
        {
          label: 'package-lock 顶层 version',
          from: `"name": "omnigrab",\n  "version": "${oldVersion}"`,
          to: `"name": "omnigrab",\n  "version": "${newVersion}"`,
        },
        {
          label: 'package-lock packages[""] version',
          from: `"name": "omnigrab",\n      "version": "${oldVersion}"`,
          to: `"name": "omnigrab",\n      "version": "${newVersion}"`,
        },
      ],
    },
    {
      file: 'renderer/app.js',
      edits: [
        {
          label: 'renderer/app.js state.version 默认值',
          from: `version: '${oldVersion}',`,
          to: `version: '${newVersion}',`,
        },
        {
          label: 'renderer/app.js boot.version 回退值',
          from: `boot.version || '${oldVersion}'`,
          to: `boot.version || '${newVersion}'`,
        },
      ],
    },
    {
      file: 'renderer/index.html',
      edits: [
        {
          label: 'renderer/index.html 侧边栏版本标签',
          from: `<span id="versionTag">${oldTag}</span>`,
          to: `<span id="versionTag">${newTag}</span>`,
        },
        {
          label: 'renderer/index.html 关于版本号',
          from: `<span id="aboutVersion">${oldTag}</span>`,
          to: `<span id="aboutVersion">${newTag}</span>`,
        },
      ],
    },
  ];
}

function restoreFiles(backups) {
  for (const { full, original } of backups) {
    try {
      fs.writeFileSync(full, original, 'utf8');
    } catch (_) { /* 尽力恢复 */ }
  }
}

function applyVersionEdits(edits) {
  const backups = [];
  try {
    for (const item of edits) {
      const full = path.join(ROOT, item.file);
      const original = fs.readFileSync(full, 'utf8');
      let content = original;
      for (const edit of item.edits) {
        content = replaceOnce(content, edit.from, edit.to, edit.label);
      }
      backups.push({ full, original });
      fs.writeFileSync(full, content, 'utf8');
    }
  } catch (err) {
    restoreFiles(backups);
    throw err;
  }
  return backups;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (process.platform !== 'win32') throw new Error('发版脚本当前仅支持 Windows x64');
  const currentPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const current = currentPkg.version;
  log(`当前版本：v${current}`);

  if (!opts.skipTools) {
    log('第 1 步：检查并更新内置工具…');
    const report = await updateTools({ checkOnly: opts.checkTools });
    const changed = report.filter((item) => item.changed);
    if (changed.length) log(`工具已更新：${changed.map((item) => item.name).join('、')}`);
    else log('内置工具均为最新（检查失败的项目已保留现有版本）');
    if (opts.checkTools) {
      log('仅检查模式结束（--check-tools），未修改版本号、未打包。');
      return;
    }
  } else {
    log('已跳过内置工具更新（--skip-tools）');
  }

  let next = current;
  if (opts.version) next = opts.version;
  else if (!opts.noBump) next = bumpVersion(current, opts.bump);

  let backups = [];
  if (next !== current) {
    log(`第 2 步：版本号 v${current} → v${next}`);
    backups = applyVersionEdits(planVersionEdits(current, next));
  } else {
    log('第 2 步：版本号保持不变');
  }

  log('第 3 步：生成便携版…');
  const buildArgs = [path.join(__dirname, 'build-portable.js')];
    if (opts.noZip) buildArgs.push('--no-zip');
  const res = spawnSync(process.execPath, buildArgs, { stdio: 'inherit', cwd: ROOT });
  if (res.error || res.status !== 0) {
    if (backups.length) {
      restoreFiles(backups);
      log(`打包失败，版本号文件已回滚到 v${current}`);
    }
    throw new Error(`打包失败：${res.error ? res.error.message : `退出码 ${res.status}`}`);
  }

  const folderName = `OmniGrab-${next}-win-x64`;
  const finalDir = path.join(ROOT, 'dist', folderName);
  const zipPath = path.join(ROOT, 'dist', `${folderName}.zip`);
  if (!fs.existsSync(finalDir)) throw new Error(`未找到打包输出目录：${finalDir}`);

  log('第 4 步：整理产物');
  let zipHash = '';
  if (!opts.noZip) {
    if (!fs.existsSync(zipPath)) throw new Error(`未找到 zip 产物：${zipPath}`);
    zipHash = await sha256File(zipPath);
    const sumPath = `${zipPath}.sha256`;
    fs.writeFileSync(sumPath, `${zipHash}  ${folderName}.zip\n`, 'utf8');
    log(`SHA256：${zipHash}`);
    log(`校验文件：${sumPath}`);
  }

  log('发版完成：');
  log(`  版本：v${next}`);
  log(`  文件夹：${finalDir}`);
  if (!opts.noZip) log(`  zip：${zipPath}（${formatSize(fs.statSync(zipPath).size)}）`);
  log('提示：dist/ 中旧版本产物不会自动删除，可按需手动清理。');
}

main().catch((err) => {
  process.stderr.write(`[release] 失败：${err.message}\n`);
  process.exit(1);
});
