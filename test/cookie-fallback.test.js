'use strict';

// 浏览器占用 Cookie 数据库时的识别与「跳过 Cookie」参数单元测试
const assert = require('node:assert/strict');
const { appendNetworkArgs } = require('../src/core/ytdlp');
const { friendlyError, isCookieDbLocked, isLoginRequired } = require('../src/core/errors');
const { getBrowserInfo, browserLabel, closeBrowser } = require('../src/core/browser');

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
