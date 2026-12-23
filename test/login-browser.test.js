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

    // 3. prepareCookieSource 返回专用登录 Cookie（未配置桥接时）
    const prepared = await prepareCookieSource({ cookieMode: 'browser', cookieBrowser: 'edge' });
    assert.ok(prepared, '应返回 Cookie 来源');
    assert.equal(prepared.provider, 'login', '未配置桥接时应使用专用登录窗口 Cookie');
    assert.equal(prepared.kind, 'file');
    const preparedText = fs.readFileSync(prepared.cookieFile, 'utf8');
    assert.match(preparedText, /LOGIN_INFO\tyt-login-value/);
    prepared.cleanup();

    // 4. 可见登录窗口参数不得带远程调试/自动化开关（否则 Google 登录会报「此浏览器或应用可能不安全」）
    const loginArgs = loginBrowser.loginWindowArgs(userDataDir, 'https://www.youtube.com/');
    assert.ok(loginArgs.some((arg) => arg.startsWith(`--user-data-dir=${userDataDir}`)), '应使用独立 profile');
    assert.ok(loginArgs.includes('https://www.youtube.com/'), '应打开目标站点入口');
    for (const flag of ['--remote-debugging-port', '--remote-debugging-pipe', '--remote-allow-origins', '--enable-automation']) {
      assert.equal(loginArgs.some((arg) => arg.startsWith(flag)), false, `登录窗口不应携带 ${flag}`);
    }

    // 5. 等待登录窗口关闭：通过跟踪浏览器进程退出判断（周期性轮询）
    child = spawn(exe, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      `--user-data-dir=${userDataDir}`, '--profile-directory=Default', 'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });
    await sleep(1200);
    assert.equal(child.exitCode, null, '测试用浏览器进程应仍在运行');
    const waitPromise = loginBrowser.waitForLoginWindowClose({ timeoutMs: 10000, pollMs: 120, child });
    await sleep(350);
    await stopBrowser(child);
    child = null;
    const waitResult = await waitPromise;
    assert.equal(waitResult, 'closed', '浏览器进程退出后应判定专用登录窗口已关闭');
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
