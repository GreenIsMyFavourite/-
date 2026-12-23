'use strict';

// OmniGrab 专用登录窗口 Cookie 读取测试：
// 1) 纯逻辑：站点入口地址、登录态 Cookie 识别（YouTube / Google / B 站）；
// 2) 集成（Windows 且已安装 Edge/Chrome）：独立 profile 中写入 Cookie → 关闭浏览器 →
//    login-browser 能通过无界面实例读回 Cookie，并作为 prepareCookieSource 的优先来源；
// 3) 等待登录窗口关闭的轮询逻辑。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const loginBrowser = require('../src/core/login-browser');
const { findBrowserExecutable, sendCdp, waitForDevToolsPort, stopBrowser, sleep } = require('../src/core/cookie-common');
const { prepareCookieSource } = require('../src/core/browser-cookies');

(async () => {
  // ---------- 纯逻辑 ----------
  assert.equal(loginBrowser.loginEntryUrl('https://www.youtube.com/watch?v=abc'), 'https://www.youtube.com/');
  assert.equal(loginBrowser.loginEntryUrl('https://youtu.be/abc'), 'https://www.youtube.com/');
  assert.equal(loginBrowser.loginEntryUrl('https://www.bilibili.com/video/BV1xx'), 'https://www.bilibili.com/');
  assert.equal(loginBrowser.loginEntryUrl('https://example.com/path?a=1'), 'https://example.com/');
  assert.equal(loginBrowser.loginSiteLabel('https://www.youtube.com/watch?v=abc'), 'YouTube');
  assert.equal(loginBrowser.loginSiteLabel('https://www.bilibili.com/video/BV1xx'), '哔哩哔哩');

  const future = Math.floor(Date.now() / 1000) + 3600;
  const cookie = (name, domain, value = 'v') => ({ name, value, domain, path: '/', secure: true, httpOnly: true, expires: future });
  assert.equal(loginBrowser.hasLoginCookies([cookie('LOGIN_INFO', '.youtube.com')], 'https://www.youtube.com/watch?v=x'), true, 'YouTube LOGIN_INFO 应识别为已登录');
  assert.equal(loginBrowser.hasLoginCookies([cookie('SAPISID', '.google.com')], 'https://www.youtube.com/watch?v=x'), true, 'Google 会话 Cookie 应识别 YouTube 登录');
  assert.equal(loginBrowser.hasLoginCookies([cookie('SESSDATA', '.bilibili.com')], 'https://www.bilibili.com/video/x'), true, 'B 站 SESSDATA 应识别为已登录');
  assert.equal(loginBrowser.hasLoginCookies([cookie('VISITOR_INFO1_LIVE', '.youtube.com')], 'https://www.youtube.com/watch?v=x'), false, '访客 Cookie 不应误判为登录');
  assert.equal(loginBrowser.hasLoginCookies([cookie('LOGIN_INFO', '.youtube.com')], 'https://www.bilibili.com/'), false, '其他站点的 Cookie 不应误判');

  // ---------- 集成 ----------
  const exe = findBrowserExecutable('edge') || findBrowserExecutable('chrome');
  if (process.platform !== 'win32' || !exe) {
    console.log('LOGIN BROWSER TEST PASSED (SKIPPED BROWSER INTEGRATION)');
    return;
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'og-login-test-'));
  loginBrowser.configureLoginBrowser(base);
  const userDataDir = loginBrowser.getLoginUserDataDir();
  let child = null;
  try {
    // 1. 独立 profile 启动无界面浏览器并写入 Cookie，然后正常关闭（落盘）
    let running = spawn(exe, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      `--user-data-dir=${userDataDir}`, '--profile-directory=Default',
      '--remote-debugging-port=0', '--remote-allow-origins=*', 'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    const ready = await waitForDevToolsPort(userDataDir, running, 15000);
    assert.ok(ready.port, `独立 profile 浏览器应能启动：${ready.error || ''}`);
    const ws = `ws://127.0.0.1:${ready.port}${ready.wsPath}`;
    await sendCdp(ws, 'Storage.setCookies', {
      cookies: [
        cookie('LOGIN_INFO', '.youtube.com', 'yt-login-value'),
        cookie('SESSDATA', '.bilibili.com', 'bili-login-value'),
        cookie('pref', '.example.com', 'plain'),
      ],
    });
    await sleep(400);
    const closed = new Promise((resolve) => {
      if (running.exitCode !== null) { resolve(); return; }
      running.once('exit', resolve);
      setTimeout(resolve, 4000);
    });
    await sendCdp(ws, 'Browser.close', {}, 2000).catch(() => {});
    await closed;
    await stopBrowser(running);
    running = null;

    // 2. 读取专用登录 Cookie（无界面实例读取 profile）
    const source = await loginBrowser.createLoginCookieFile({ allowCache: false });
    assert.ok(source && fs.existsSync(source.file), '应能从专用登录 profile 读取并生成 cookies.txt');
    const text = fs.readFileSync(source.file, 'utf8');
    assert.match(text, /^# Netscape HTTP Cookie File/);
    assert.match(text, /\.youtube\.com\tTRUE\t\/\tTRUE\t\d+\tLOGIN_INFO\tyt-login-value/);
    assert.match(text, /\.bilibili\.com\tTRUE\t\/\tTRUE\t\d+\tSESSDATA\tbili-login-value/);
    source.cleanup();
    assert.equal(fs.existsSync(source.file), false, '临时 cookies.txt 清理后应删除');

    // 3. prepareCookieSource 优先返回专用登录 Cookie
    const prepared = await prepareCookieSource({ cookieMode: 'browser', cookieBrowser: 'edge' });
    assert.ok(prepared, '应返回 Cookie 来源');
    assert.equal(prepared.provider, 'login', '应优先使用专用登录窗口 Cookie');
    assert.equal(prepared.kind, 'file');
    const preparedText = fs.readFileSync(prepared.cookieFile, 'utf8');
    assert.match(preparedText, /LOGIN_INFO\tyt-login-value/);
    prepared.cleanup();

    // 4. 等待登录窗口关闭：页面目标存在后关闭页面 → 轮询应判定窗口已关闭
    const portFile = path.join(userDataDir, 'DevToolsActivePort');
    try { fs.rmSync(portFile, { force: true }); } catch (_) { /* ignore */ }
    child = spawn(exe, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      `--user-data-dir=${userDataDir}`, '--profile-directory=Default',
      '--remote-debugging-port=0', '--remote-allow-origins=*', 'data:text/html,login-window-test',
    ], { windowsHide: true, stdio: 'ignore' });
    const ready2 = await waitForDevToolsPort(userDataDir, child, 15000);
    assert.ok(ready2.port, `等待窗口测试用浏览器应能启动：${ready2.error || ''}`);
    const ws2 = `ws://127.0.0.1:${ready2.port}${ready2.wsPath}`;
    const waitPromise = loginBrowser.waitForLoginWindowClose({ timeoutMs: 10000, pollMs: 150 });
    await sleep(500);
    const targets = await sendCdp(ws2, 'Target.getTargets', {}, 3000);
    const page = (targets.targetInfos || []).find((t) => t.type === 'page');
    assert.ok(page, '应存在页面目标');
    await sendCdp(ws2, 'Target.closeTarget', { targetId: page.targetId }, 3000);
    const waitResult = await waitPromise;
    assert.equal(waitResult, 'closed', '页面全部关闭后应判定专用登录窗口已关闭');
    await stopBrowser(child);
    child = null;
  } finally {
    if (child) await stopBrowser(child);
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* 文件占用时忽略 */ }
  }
  console.log('LOGIN BROWSER TEST PASSED');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
