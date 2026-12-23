'use strict';

// 浏览器占用 Cookie 数据库时的识别与「跳过 Cookie」参数单元测试
const assert = require('node:assert/strict');
const { appendNetworkArgs } = require('../src/core/ytdlp');
const { friendlyError, isCookieDbLocked, isCookieDecryptFailed, isLoginRequired } = require('../src/core/errors');
const { getBrowserInfo, browserLabel, closeBrowser } = require('../src/core/browser');
const { toNetscapeCookies } = require('../src/core/browser-cookies');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const raw = 'ERROR: Could not copy Chrome cookie database. See  https://github.com/yt-dlp/yt-dlp/issues/7271  for more info';
assert.equal(isCookieDbLocked(raw), true, '应识别 yt-dlp 的 Cookie 数据库占用错误');
assert.equal(isCookieDbLocked('ERROR: Unable to download webpage'), false, '普通错误不应识别为 Cookie 占用');

const settings = {
  proxyUrl: 'http://127.0.0.1:7890',
  referer: '',
  userAgent: '',
  cookieMode: 'browser',
  cookieBrowser: 'edge',
  cookieProfile: '',
};

const withCookies = [];
const mode1 = appendNetworkArgs(withCookies, settings, 'inherit', {});
assert.equal(mode1, 'browser');
assert.ok(withCookies.includes('--cookies-from-browser'), '默认应带 --cookies-from-browser');
assert.equal(withCookies[withCookies.indexOf('--cookies-from-browser') + 1], 'edge');

const skipped = [];
const mode2 = appendNetworkArgs(skipped, settings, 'inherit', { cookies: false });
assert.equal(mode2, 'none');
assert.ok(!skipped.includes('--cookies-from-browser'), '跳过 Cookie 时不应带 --cookies-from-browser');
assert.ok(!skipped.includes('--cookies'), '跳过 Cookie 时不应带 --cookies');
assert.ok(skipped.includes('--proxy'), '跳过 Cookie 时仍应保留代理设置');

const skippedWithFile = [];
appendNetworkArgs(skippedWithFile, { ...settings, cookieMode: 'file', cookieFile: __filename }, 'inherit', { cookies: false });
assert.ok(!skippedWithFile.includes('--cookies'), '跳过 Cookie 时文件模式同样跳过');

// 应用绑定加密（v20）回退：临时 cookies.txt 替代 --cookies-from-browser
const cdpFile = path.join(os.tmpdir(), `og-cookie-test-${process.pid}.txt`);
fs.writeFileSync(cdpFile, '# Netscape HTTP Cookie File\n');
try {
  const fromFile = [];
  const modeFile = appendNetworkArgs(fromFile, settings, 'inherit', { cookieFile: cdpFile });
  assert.equal(modeFile, 'browser');
  assert.ok(fromFile.includes('--cookies'), '传入临时 Cookie 文件时应使用 --cookies');
  assert.equal(fromFile[fromFile.indexOf('--cookies') + 1], cdpFile);
  assert.ok(!fromFile.includes('--cookies-from-browser'), '不应同时带 --cookies-from-browser');
} finally {
  fs.rmSync(cdpFile, { force: true });
}

// 解密失败识别与提示
const decryptRaw = 'ERROR: Failed to decrypt with DPAPI. See https://github.com/yt-dlp/yt-dlp/issues/10927 for more info';
assert.equal(isCookieDecryptFailed(decryptRaw), true, '应识别 DPAPI / 应用绑定加密解密失败');
assert.equal(isCookieDecryptFailed(raw), false, 'Cookie 数据库占用不应识别为解密失败');
assert.equal(isCookieDbLocked(decryptRaw), false);
const decryptFriendly = friendlyError(decryptRaw, 'download');
assert.match(decryptFriendly.message, /无法解密浏览器 Cookie/);
assert.match(decryptFriendly.hint, /cookies\.txt/);
assert.equal(decryptFriendly.retryable, false);

// Netscape cookies.txt 导出格式
const netscape = toNetscapeCookies([
  { name: 'sid', value: 'abc123', domain: '.example.com', path: '/', secure: true, expires: 1800000000.7 },
  { name: 'pref', value: 'zh=1', domain: 'video.example.com', path: '/watch', secure: false, expires: -1 },
  { name: '', value: 'ignored', domain: '.example.com', path: '/' },
  { name: 'bad', value: 'x\ny', domain: '', path: '/' },
]);
const cookieLines = netscape.split('\n').filter((line) => line && !line.startsWith('#'));
assert.equal(cookieLines.length, 2, '应忽略无名称或无域名的 Cookie');
assert.equal(cookieLines[0], '.example.com\tTRUE\t/\tTRUE\t1800000000\tsid\tabc123');
assert.equal(cookieLines[1], 'video.example.com\tFALSE\t/watch\tFALSE\t0\tpref\tzh=1');

const friendly = friendlyError(raw, 'download');
assert.match(friendly.message, /Cookie 数据库被占用/);
assert.match(friendly.hint, /退出浏览器|Cookie 文件/);
assert.equal(friendly.retryable, false);

// 登录 / 机器人验证 / 年龄验证识别
assert.equal(isLoginRequired('ERROR: [youtube] xxx: Sign in to confirm you\u2019re not a bot.'), true);
assert.equal(isLoginRequired('ERROR: [youtube] xxx: This video is age-restricted'), true);
assert.equal(isLoginRequired(raw), false, 'Cookie 占用本身不应识别为需要登录');
assert.equal(friendlyError('ERROR: [youtube] xxx: Sign in to confirm you\u2019re not a bot.', 'analyze').message, '该内容需要登录后才能访问');

// 浏览器进程映射
assert.deepEqual(getBrowserInfo('edge').processes, ['msedge.exe']);
assert.equal(browserLabel('chrome'), 'Google Chrome');
assert.equal(browserLabel(''), '浏览器');

// 不存在的浏览器视为已关闭，不应报错也不应结束任何进程
closeBrowser('__omnigrab_no_such_browser__').then((res) => {
  assert.equal(res.ok, true);
  assert.equal(res.alreadyClosed, true);
  console.log('COOKIE FALLBACK TEST PASSED');
}).catch((err) => { console.error(err); process.exit(1); });
