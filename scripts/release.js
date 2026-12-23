'use strict';

/**
 * 一键发版（Windows x64 便携版）：
 *   1. 检查并更新 bin/ 内置工具（yt-dlp / Deno / FFmpeg）
 *   2. 递增版本号并同步 package.json / package-lock.json / 渲染层版本标识
 *   3. 调用 scripts/build-portable.js 生成免安装目录与 zip
 *   4. 生成 zip 的 SHA256 校验文件
 *   5. 提交版本号更新并推送源码到 GitHub，创建 Release 并上传 zip 与 SHA256
 *
 * 用法：
 *   npm run release                        # 更新工具 + 升 patch 版本 + 打包 + 发布 GitHub Release（默认）
 *   npm run release -- --bump minor        # 功能更新升 minor（patch / minor / major）
 *   npm run release -- --version 2.5.0     # 指定版本号
 *   npm run release -- --skip-tools        # 跳过工具检查，只升版本打包
 *   npm run release -- --no-bump           # 不升版本，重新打当前版本
 *   npm run release -- --no-zip            # 不生成 zip / SHA256（同时跳过 GitHub 发布）
 *   npm run release -- --no-publish        # 仅本地打包，不提交/推送 Git、不上传 Release
 *   npm run release -- --publish-only      # 不重新打包，只提交版本号、推送并上传现有 zip 到 Release
 *   npm run release -- --notes "更新说明"   # 附加到 GitHub Release 说明的顶部
 *   npm run release -- --check-tools       # 只检查工具是否有新版，不打包
 *   npm run release -- --help
 *
 * 说明：
 *   - 发布模式下要求工作区干净（先 commit 并 push 代码改动），脚本会自动提交版本号更新（chore(release): vX.Y.Z）。
 *   - 打包失败时会自动把版本号文件回滚；bin/ 中已更新的工具会保留。
 *   - 上传失败时源码与打包产物仍在，修复后执行 --publish-only 可直接重试，无需重新打包。
 *   - GitHub 凭据优先读取环境变量 GITHUB_TOKEN / GH_TOKEN，其次使用本机 Git 凭据。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { updateTools } = require('./update-tools');
const {
  resolveRepo, getCredential, runGit, publishRelease,
} = require('./github-release');

const ROOT = path.resolve(__dirname, '..');
const VERSION_FILES = ['package.json', 'package-lock.json', 'renderer/app.js', 'renderer/index.html'];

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
  log('  --no-zip                   只生成免安装目录，不压缩 zip（同时跳过 GitHub 发布）');
  log('  --no-publish               仅本地打包：不提交/推送 Git，也不上传 GitHub Release');
  log('  --publish-only             不重新打包：提交版本号、推送源码并上传现有 zip 到 GitHub Release');
  log('  --notes "文字"             附加到 GitHub Release 说明顶部的文字');
  log('  --check-tools              只检查工具更新，不打包');
  log('');
  log('默认在打包完成后自动发布 GitHub Release（需要工作区干净、已配置 GitHub 凭据）。');
}

function parseArgs(argv) {
  const opts = {
    bump: 'patch', version: '', skipTools: false, noBump: false, noZip: false, checkTools: false,
    noPublish: false, publishOnly: false, notes: '', help: false,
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
    } else if (arg === '--no-publish') {
      opts.noPublish = true;
    } else if (arg === '--publish-only') {
      opts.publishOnly = true;
    } else if (arg === '--notes') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--notes 需要一段文字，例如 --notes "修复了若干问题"');
      opts.notes = value;
      i += 1;
    } else if (arg.startsWith('--notes=')) {
      opts.notes = arg.slice('--notes='.length);
    } else {
      throw new Error(`未知参数：${arg}（可用 --help 查看说明）`);
    }
  }
  if (opts.version && !/^\d+\.\d+\.\d+$/.test(opts.version)) {
    throw new Error(`--version 需为 x.y.z 格式：${opts.version}`);
  }
  if (opts.version && opts.noBump) throw new Error('不能同时使用 --version 和 --no-bump');
  if (opts.publishOnly && opts.noPublish) throw new Error('不能同时使用 --publish-only 和 --no-publish');
  if (opts.publishOnly && opts.noZip) throw new Error('--publish-only 需要已有 zip 产物，不能与 --no-zip 同时使用');
  if (opts.publishOnly && opts.checkTools) throw new Error('不能同时使用 --publish-only 和 --check-tools');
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

/** 解析 git status --porcelain 输出（不 trim，保留行首状态空格） */
function worktreeEntries(root) {
  const res = spawnSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`git status 失败：${String(res.stderr || '').trim()}`);
  return String(res.stdout || '').split(/\r?\n/).filter((line) => line.length > 3).map((line) => {
    const code = line.slice(0, 2);
    let file = line.slice(3).trim();
    const arrow = file.lastIndexOf(' -> ');
    if (arrow !== -1) file = file.slice(arrow + 4).trim();
    if (file.startsWith('"') && file.endsWith('"')) {
      file = file.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    return { code, file };
  });
}

function checkWorktree(root, allowedFiles) {
  const entries = worktreeEntries(root);
  const disallowed = entries.filter((item) => !allowedFiles.includes(item.file));
  if (disallowed.length) {
    const preview = disallowed.slice(0, 8).map((item) => `    ${item.code.trim() || '??'} ${item.file}`).join('\n');
    const more = disallowed.length > 8 ? `\n    …共 ${disallowed.length} 项` : '';
    throw new Error(`工作区有未提交的改动，无法发布 GitHub Release：\n${preview}${more}\n  请先提交并推送代码改动（git add -A && git commit -m "..." && git push），或加 --no-publish 仅本地打包。`);
  }
  return entries;
}

function preparePublish(root, allowedFiles) {
  const repo = resolveRepo(root);
  const cred = getCredential();
  checkWorktree(root, allowedFiles);
  log(`GitHub 发布：${repo.owner}/${repo.repo}（来源：${repo.source}；凭据：${cred.source}）`);
  return { repo, cred };
}

function gitPushWithCredential({ root, branch, cred }) {
  const proxyKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy'];
  const buildEnv = (withProxy) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    if (!withProxy) for (const key of proxyKeys) delete env[key];
    if (cred && cred.token) {
      const auth = Buffer.from(`${cred.username || 'x-access-token'}:${cred.token}`).toString('base64');
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
      env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${auth}`;
    }
    return env;
  };
  const args = ['push', 'origin', `HEAD:refs/heads/${branch}`];
  let res = runGit(args, { cwd: root, env: buildEnv(true), timeout: 180000 });
  if (res.status !== 0 && /CONNECT tunnel failed|response 502|proxy|Failed to connect to github\.com port/i.test(res.stderr)) {
    log('检测到本地代理无法连接 GitHub，改为绕过代理直连推送…');
    res = runGit(args, { cwd: root, env: buildEnv(false), timeout: 180000 });
  }
  if (res.status !== 0) {
    throw new Error(`推送源码到 GitHub 失败：${(res.stderr || res.stdout || '未知错误').slice(0, 600)}`);
  }
  return res.stdout;
}

function commitAndPush({ root, version, cred }) {
  const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root });
  if (branchRes.status !== 0 || !branchRes.stdout || branchRes.stdout === 'HEAD') {
    throw new Error('当前不在任何分支上（游离 HEAD），请先切换到 main 等分支再发布');
  }
  const branch = branchRes.stdout;
  const entries = checkWorktree(root, VERSION_FILES);
  let committed = false;
  let commit = runGit(['rev-parse', '--short', 'HEAD'], { cwd: root }).stdout;
  if (entries.length > 0) {
    const addRes = runGit(['add', '--', ...VERSION_FILES], { cwd: root });
    if (addRes.status !== 0) throw new Error(`git add 版本号文件失败：${addRes.stderr}`);
    const diffRes = runGit(['diff', '--cached', '--quiet', '--', ...VERSION_FILES], { cwd: root });
    if (diffRes.status === 1) {
      const message = `chore(release): v${version}`;
      const commitRes = runGit(['commit', '-m', message], { cwd: root });
      if (commitRes.status !== 0) {
        const detail = `${commitRes.stderr}\n${commitRes.stdout}`.trim().slice(0, 600);
        throw new Error(`创建发版提交失败：${detail}\n  请检查 git user.name / git user.email 配置后重试`);
      }
      commit = runGit(['rev-parse', '--short', 'HEAD'], { cwd: root }).stdout;
      committed = true;
      log(`已提交版本号更新：${commit} ${message}`);
    } else if (diffRes.status !== 0) {
      throw new Error(`检查暂存区失败：${diffRes.stderr}`);
    }
  }
  const pushOutput = gitPushWithCredential({ root, branch, cred });
  log(`已推送分支 ${branch} 到 origin${pushOutput ? `（${pushOutput.split(/\r?\n/).pop()}）` : ''}`);
  return { branch, committed, commit };
}

async function runPublishStage({ context, version, zipPath, sumPath, notes }) {
  const { repo, cred } = context;
  log('第 5 步：提交版本号并推送源码到 GitHub…');
  let gitInfo;
  try {
    gitInfo = commitAndPush({ root: ROOT, version, cred });
  } catch (err) {
    throw new Error(`${err.message}\n  提示：修复问题后可运行 "npm run release -- --publish-only" 重试发布（无需重新打包）。`);
  }
  log('第 6 步：创建 GitHub Release 并上传产物…');
  try {
    const result = await publishRelease({
      repo, token: cred.token, version, branch: gitInfo.branch, zipPath, sumPath, notes, log,
    });
    log(`Release 页面：${result.releaseUrl}`);
    log(`标签：${result.tag}`);
    for (const asset of result.assets) {
      log(`附件：${asset.name}（${formatSize(asset.size)}）${asset.url ? `\n        ${asset.url}` : ''}`);
    }
    return result;
  } catch (err) {
    throw new Error(`${err.message}\n  源码与打包产物仍在；修复问题后可运行 "npm run release -- --publish-only" 直接重试上传（无需重新打包）。`);
  }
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

  if (opts.publishOnly) {
    if (!fs.existsSync(path.join(ROOT, '.git'))) {
      throw new Error('当前目录不是 Git 仓库，无法发布 GitHub Release');
    }
    const context = preparePublish(ROOT, VERSION_FILES);
    const folderName = `OmniGrab-${current}-win-x64`;
    const zipPath = path.join(ROOT, 'dist', `${folderName}.zip`);
    const sumPath = `${zipPath}.sha256`;
    if (!fs.existsSync(zipPath)) throw new Error(`未找到 zip 产物：${zipPath}（请先执行 npm run release 生成）`);
    log('仅发布模式（--publish-only）：跳过工具更新、版本号修改与重新打包');
    const zipHash = await sha256File(zipPath);
    fs.writeFileSync(sumPath, `${zipHash}  ${folderName}.zip\n`, 'utf8');
    log(`SHA256：${zipHash}`);
    const result = await runPublishStage({
      context, version: current, zipPath, sumPath, notes: opts.notes,
    });
    log('发布完成：');
    log(`  版本：v${current}`);
    log(`  Release：${result.releaseUrl}`);
    return;
  }

  const publishEnabled = !opts.noPublish && !opts.checkTools && !opts.noZip;
  let publishContext = null;
  if (publishEnabled) {
    if (!fs.existsSync(path.join(ROOT, '.git'))) {
      throw new Error('当前目录不是 Git 仓库：无法发布 GitHub Release。请初始化/关联仓库，或加 --no-publish 仅本地打包。');
    }
    // 在耗时的工具更新与打包之前先检查工作区、远程与凭据，避免打包完才发现无法发布
    publishContext = preparePublish(ROOT, []);
  } else if (opts.noPublish) {
    log('已指定 --no-publish：仅本地打包，不提交/推送 Git、不上传 GitHub Release');
  } else if (!opts.checkTools && opts.noZip) {
    log('已指定 --no-zip，将跳过 GitHub Release 发布');
  }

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
  const sumPath = `${zipPath}.sha256`;
  if (!fs.existsSync(finalDir)) throw new Error(`未找到打包输出目录：${finalDir}`);

  log('第 4 步：整理产物');
  let zipHash = '';
  if (!opts.noZip) {
    if (!fs.existsSync(zipPath)) throw new Error(`未找到 zip 产物：${zipPath}`);
    zipHash = await sha256File(zipPath);
    fs.writeFileSync(sumPath, `${zipHash}  ${folderName}.zip\n`, 'utf8');
    log(`SHA256：${zipHash}`);
    log(`校验文件：${sumPath}`);
  }

  if (publishEnabled) {
    const result = await runPublishStage({
      context: publishContext, version: next, zipPath, sumPath, notes: opts.notes,
    });
    log('发布完成：');
    log(`  Release：${result.releaseUrl}`);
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
