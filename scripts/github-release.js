'use strict';

/**
 * GitHub Release 发布辅助模块（供 scripts/release.js 使用）：
 *   - 解析 origin 远程仓库与 GitHub 凭据（环境变量 GITHUB_TOKEN / GH_TOKEN 优先，其次本机 Git 凭据）
 *   - 读取 / 创建 Release（已存在则复用）
 *   - 以流式上传 Release 附件（zip 与 .sha256），同名附件先删除再上传
 *   - 流式上传带进度日志，不把大文件读入内存
 */

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

const API_BASE = 'https://api.github.com';

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function runGit(args, options = {}) {
  const res = spawnSync('git', args, {
    cwd: options.cwd,
    input: options.input,
    encoding: 'utf8',
    env: options.env || process.env,
    maxBuffer: 16 * 1024 * 1024,
    timeout: options.timeout || 120000,
  });
  if (res.error) throw res.error;
  return {
    status: res.status,
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || '').trim(),
  };
}

/** 从 GitHub 远程地址解析 owner/repo（支持 https 与 ssh 形式，仓库名允许 "-" 等字符） */
function parseGitHubRemote(remoteUrl) {
  const m = String(remoteUrl || '').trim().match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/i, '') };
}

/** 确定目标仓库：环境变量 GITHUB_REPOSITORY 优先，其次 git remote origin */
function resolveRepo(root) {
  const envRepo = String(process.env.GITHUB_REPOSITORY || '').trim();
  if (envRepo) {
    const m = envRepo.match(/^([^/]+)\/([^/]+)$/);
    if (m) return { owner: m[1], repo: m[2], source: '环境变量 GITHUB_REPOSITORY' };
    throw new Error(`环境变量 GITHUB_REPOSITORY 格式应为 owner/repo：${envRepo}`);
  }
  const res = runGit(['remote', 'get-url', 'origin'], { cwd: root });
  if (res.status !== 0) {
    throw new Error(`无法读取 git remote origin：${res.stderr || '未配置远程仓库'}`);
  }
  const parsed = parseGitHubRemote(res.stdout);
  if (!parsed) {
    throw new Error(`origin 不是 GitHub 仓库地址：${res.stdout}（可用环境变量 GITHUB_REPOSITORY=owner/repo 覆盖）`);
  }
  return { ...parsed, source: 'git remote origin' };
}

/** 获取 GitHub 凭据：环境变量优先，其次本机 Git 凭据管理器（不写入磁盘，不打印） */
function getCredential() {
  const envToken = String(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (envToken) {
    return {
      token: envToken,
      username: 'x-access-token',
      source: process.env.GITHUB_TOKEN ? '环境变量 GITHUB_TOKEN' : '环境变量 GH_TOKEN',
    };
  }
  const res = spawnSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 30000,
  });
  if (!res.error && res.status === 0) {
    const map = Object.fromEntries(
      String(res.stdout || '').split(/\r?\n/).filter(Boolean).map((line) => {
        const i = line.indexOf('=');
        return [line.slice(0, i), line.slice(i + 1)];
      }),
    );
    if (map.password) {
      return {
        token: map.password,
        username: map.username || 'x-access-token',
        source: '本机 Git 凭据',
      };
    }
  }
  throw new Error('未找到 GitHub 凭据：请设置环境变量 GITHUB_TOKEN（需对目标仓库有 Contents 读写权限），或先在本机用 Git 登录 GitHub');
}

async function requestJson(repo, token, method, endpoint, body) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'OmniGrab-Release',
    Authorization: `Bearer ${token}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${API_BASE}${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) { /* 非 JSON 响应 */ }
  if (!resp.ok) {
    const msg = (data && data.message) || text.slice(0, 300) || resp.statusText;
    const hint = resp.status === 403 || resp.status === 404
      ? '（请确认 Token 对目标仓库有 Contents 读写权限，以及仓库地址是否正确）'
      : '';
    const err = new Error(`GitHub API ${method} ${endpoint} 失败（HTTP ${resp.status}）：${msg}${hint}`);
    err.status = resp.status;
    throw err;
  }
  return data;
}

async function findRelease({ repo, token, tag }) {
  try {
    return await requestJson(repo, token, 'GET', `/repos/${repo.owner}/${repo.repo}/releases/tags/${encodeURIComponent(tag)}`);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

function buildReleaseBody({ version, zipName, sumName, sha256, zipSize, notes }) {
  const lines = [];
  lines.push(`## 万能抓取 OmniGrab v${version}`, '');
  lines.push('Windows x64 免安装便携版：解压后双击 `OmniGrab.exe` 即可运行（内置 Electron、yt-dlp、FFmpeg / FFprobe、Deno，无需安装其他依赖）。', '');
  const custom = String(notes || '').trim();
  if (custom) lines.push(custom, '');
  lines.push('### 下载', '');
  lines.push(`- \`${zipName}\`（${formatSize(zipSize)}）`);
  lines.push(`- \`${sumName}\`（SHA256 校验文件）`, '');
  lines.push('SHA256：', '', '```text', sha256, '```', '');
  lines.push('### 使用提示', '');
  lines.push('- 请先完整解压 zip，再运行文件夹内的 `OmniGrab.exe`，保持 `resources` 目录完整。');
  lines.push('- 默认数据保存在 `%APPDATA%\\OmniGrab`；如需数据随文件夹移动，在 `OmniGrab.exe` 同目录新建名为 `data` 的文件夹。');
  lines.push('- 仅用于下载自有、授权或可合法保存的内容，不涉及 DRM 破解。', '');
  return lines.join('\n');
}

async function ensureRelease({ repo, token, version, branch, body, log }) {
  const tag = `v${version}`;
  let release = await findRelease({ repo, token, tag });
  if (release) {
    log(`Release ${tag} 已存在（id=${release.id}），复用并更新附件`);
    return release;
  }
  release = await requestJson(repo, token, 'POST', `/repos/${repo.owner}/${repo.repo}/releases`, {
    tag_name: tag,
    target_commitish: branch || undefined,
    name: `OmniGrab v${version}`,
    body,
    draft: false,
    prerelease: false,
    generate_release_notes: true,
  });
  log(`已创建 Release ${tag}（id=${release.id}）`);
  return release;
}

async function removeExistingAsset({ repo, token, release, name, log }) {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  for (const asset of assets.filter((item) => item.name === name)) {
    log(`  移除旧附件 ${name}（id=${asset.id}）`);
    await requestJson(repo, token, 'DELETE', `/repos/${repo.owner}/${repo.repo}/releases/assets/${asset.id}`);
  }
}

/** 以流式方式上传单个附件，带进度日志；只在内存中保留响应 JSON */
function uploadAsset({ uploadUrl, token, filePath, fileName, contentType, log }) {
  return new Promise((resolve, reject) => {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (err) {
      reject(err);
      return;
    }
    const base = String(uploadUrl).replace(/\{[^}]*\}$/, '');
    const url = new URL(`${base}?name=${encodeURIComponent(fileName)}`);
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const req = https.request(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'OmniGrab-Release',
        'Content-Type': contentType,
        'Content-Length': stat.size,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (_) { /* 非 JSON 响应 */ }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          finish(resolve, data || {});
        } else {
          const msg = (data && data.message) || text.slice(0, 300) || String(res.statusCode);
          const err = new Error(`上传 ${fileName} 失败（HTTP ${res.statusCode}）：${msg}`);
          err.status = res.statusCode;
          finish(reject, err);
        }
      });
      res.on('error', (err) => finish(reject, err));
    });
    req.setTimeout(30 * 60 * 1000, () => {
      req.destroy(new Error(`上传 ${fileName} 超时（30 分钟无响应）`));
    });
    const stream = fs.createReadStream(filePath);
    let sent = 0;
    let lastLogAt = 0;
    let lastPct = -1;
    stream.on('data', (chunk) => {
      sent += chunk.length;
      const now = Date.now();
      const pct = stat.size ? Math.min(100, Math.floor((sent / stat.size) * 100)) : 100;
      if (now - lastLogAt >= 5000 || (pct === 100 && lastPct !== 100)) {
        lastLogAt = now;
        lastPct = pct;
        log(`  上传 ${fileName}：${pct}%（${formatSize(sent)} / ${formatSize(stat.size)}）`);
      }
    });
    stream.on('error', (err) => {
      req.destroy(err);
      finish(reject, err);
    });
    req.on('error', (err) => {
      stream.destroy();
      finish(reject, err);
    });
    req.on('close', () => {
      stream.destroy();
    });
    stream.pipe(req);
  });
}

/**
 * 创建（或复用）GitHub Release 并上传 zip 与 .sha256 附件。
 * 返回 { releaseUrl, tag, assets: [{ name, size, url }] }
 */
async function publishRelease({ repo, token, version, branch, zipPath, sumPath, notes, log }) {
  const tag = `v${version}`;
  const zipName = path.basename(zipPath);
  const sumName = path.basename(sumPath);
  if (!fs.existsSync(zipPath)) throw new Error(`未找到 zip 产物：${zipPath}`);
  if (!fs.existsSync(sumPath)) throw new Error(`未找到 SHA256 校验文件：${sumPath}`);
  const zipSize = fs.statSync(zipPath).size;
  const sha256 = (fs.readFileSync(sumPath, 'utf8').trim().split(/\s+/)[0] || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`SHA256 校验文件格式不正确：${sumPath}`);

  const body = buildReleaseBody({ version, zipName, sumName, sha256, zipSize, notes });
  const release = await ensureRelease({ repo, token, version, branch, body, log });
  if (!release.upload_url) throw new Error('GitHub 未返回 upload_url，无法上传附件');

  const files = [
    { filePath: zipPath, fileName: zipName, contentType: 'application/zip' },
    { filePath: sumPath, fileName: sumName, contentType: 'text/plain' },
  ];
  const uploaded = [];
  for (const item of files) {
    await removeExistingAsset({ repo, token, release, name: item.fileName, log });
    const size = fs.statSync(item.filePath).size;
    log(`  上传 ${item.fileName}（${formatSize(size)}）…`);
    const result = await uploadAsset({ uploadUrl: release.upload_url, token, ...item, log });
    if (result && typeof result.size === 'number' && result.size !== size) {
      throw new Error(`附件 ${item.fileName} 上传后大小不一致（本地 ${size}，远端 ${result.size}）`);
    }
    uploaded.push({
      name: item.fileName,
      size: typeof result.size === 'number' ? result.size : size,
      url: result.browser_download_url || '',
    });
  }
  return { releaseUrl: release.html_url, tag, assets: uploaded };
}

module.exports = {
  parseGitHubRemote,
  resolveRepo,
  getCredential,
  runGit,
  uploadAsset,
  publishRelease,
};
