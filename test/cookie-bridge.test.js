'use strict';

// Cookie 桥接扩展测试：
// 1) 生成扩展文件（manifest / 后台 / 弹窗）与令牌；
// 2) 本地 HTTP 服务校验令牌并接收浏览器扩展同步的 Cookie 快照；
// 3) 快照转换为 Netscape cookies.txt 并作为 prepareCookieSource 的首选来源（provider: 'bridge'）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cookieBridge = require('../src/core/cookie-bridge');
const { prepareCookieSource } = require('../src/core/browser-cookies');

(async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'og-bridge-test-'));
  try {
    cookieBridge.configureCookieBridge(base);
    const extDir = cookieBridge.ensureExtension();
    assert.ok(extDir && fs.existsSync(extDir), '应生成桥接扩展目录');
    for (const name of ['manifest.json', 'background.js', 'popup.html', 'popup.js', 'token.js']) {
      assert.ok(fs.existsSync(path.join(extDir, name)), `扩展文件应存在：${name}`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.permissions.includes('cookies'));
    assert.ok(manifest.host_permissions.includes('http://127.0.0.1/*'));
    const tokenSrc = fs.readFileSync(path.join(extDir, 'token.js'), 'utf8');
    const tokenMatch = /"token":"([a-f0-9]{48})"/.exec(tokenSrc);
    assert.ok(tokenMatch, 'token.js 应包含本地校验令牌');
    const token = tokenMatch[1];

    const updates = [];
    const status = await cookieBridge.start({ port: 0, onUpdate: (s) => updates.push(s) });
    assert.equal(status.running, true, '桥接服务应启动');
    assert.ok(status.port > 0);
    assert.equal(status.extensionDir, extDir);
    const baseUrl = `http://127.0.0.1:${status.port}`;

    const future = Math.floor(Date.now() / 1000) + 7200;
    const cookies = [
      { name: 'LOGIN_INFO', value: 'yt-login-value', domain: '.youtube.com', path: '/', secure: true, httpOnly: true, expires: future, sameSite: 'no_restriction' },
      { name: 'SESSDATA', value: 'bili-login-value', domain: '.bilibili.com', path: '/', secure: true, httpOnly: true, expirationDate: future },
      { name: 'bad', value: 'x' }, // 无 domain，应被过滤
    ];

    // 错误令牌应被拒绝
    const bad = await fetch(`${baseUrl}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OmniGrab-Token': '0'.repeat(48) },
      body: JSON.stringify({ browser: 'edge', cookies }),
    });
    assert.equal(bad.status, 403, '错误令牌应返回 403');

    // 正确令牌同步成功
    const good = await fetch(`${baseUrl}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OmniGrab-Token': token },
      body: JSON.stringify({ browser: 'edge', cookies }),
    });
    assert.equal(good.status, 200, '扩展同步应成功');
    const goodJson = await good.json();
    assert.equal(goodJson.count, 2, '无效 Cookie 应被过滤');
    assert.equal(updates.length, 1, '同步后应通知状态更新');

    const nowStatus = cookieBridge.getStatus();
    assert.equal(nowStatus.snapshots.length, 1);
    assert.equal(nowStatus.snapshots[0].browser, 'edge');
    assert.equal(nowStatus.snapshots[0].count, 2);
    assert.ok(nowStatus.snapshots[0].updatedAt > 0);

    const bridgeFile = await cookieBridge.createBridgeCookieFile('edge');
    assert.ok(bridgeFile && fs.existsSync(bridgeFile.file), '应生成桥接 Cookie 文件');
    assert.equal(bridgeFile.browser, 'edge');
    const text = fs.readFileSync(bridgeFile.file, 'utf8');
    assert.match(text, /^# Netscape HTTP Cookie File/);
    assert.match(text, /\.youtube\.com\tTRUE\t\/\tTRUE\t\d+\tLOGIN_INFO\tyt-login-value/);
    assert.match(text, /\.bilibili\.com\tTRUE\t\/\tTRUE\t\d+\tSESSDATA\tbili-login-value/);
    const filePath = bridgeFile.file;
    bridgeFile.cleanup();
    assert.equal(fs.existsSync(filePath), false, '临时 Cookie 文件应被清理');

    // 其他浏览器配置也能回退使用 chrome 系快照
    const fallback = await cookieBridge.createBridgeCookieFile('chrome');
    assert.ok(fallback && fallback.browser === 'edge', '配置为 Chrome 时无 Chrome 快照应回退到最新的 Chrome 系桥接快照');
    fallback.cleanup();

    // 写入快照后 prepareCookieSource 应优先返回桥接来源
    fs.mkdirSync(base, { recursive: true });
    const prepared = await prepareCookieSource({ cookieBrowser: 'edge' });
    assert.ok(prepared, 'prepareCookieSource 应返回桥接 Cookie 来源');
    assert.equal(prepared.provider, 'bridge', '桥接快照应优先于其他来源');
    assert.equal(prepared.kind, 'file');
    assert.match(fs.readFileSync(prepared.cookieFile, 'utf8'), /LOGIN_INFO\tyt-login-value/);
    prepared.cleanup();

    // 重新配置为全新目录后不应读取旧快照
    const base2 = fs.mkdtempSync(path.join(os.tmpdir(), 'og-bridge-empty-'));
    try {
      cookieBridge.configureCookieBridge(base2);
      const none = await cookieBridge.createBridgeCookieFile('edge');
      assert.equal(none, null, '未同步过扩展时不应返回 Cookie');
      const statusEmpty = cookieBridge.getStatus();
      assert.equal(statusEmpty.snapshots.length, 0);
    } finally {
      try { fs.rmSync(base2, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }

    cookieBridge.stop();
    assert.equal(cookieBridge.getStatus().running, false, 'stop 后服务应停止');
  } finally {
    try { cookieBridge.stop(); } catch (_) { /* ignore */ }
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
  console.log('COOKIE BRIDGE TEST PASSED');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
