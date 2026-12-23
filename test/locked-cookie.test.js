'use strict';

// 句柄复制读取被占用 Cookie 数据库的纯逻辑单元测试（不依赖浏览器是否运行）
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createCookieSnapshot, chromiumUserDataDir, findCookieDb, findLocalState, isFileLocked, stableSuffix,
} = require('../src/core/locked-cookie');

// 8.3 短路径与长路径应映射到同一稳定后缀
assert.equal(
  stableSuffix('\\\\?\\C:\\Users\\RUNNER~1\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies'),
  'appdata\\local\\microsoft\\edge\\user data\\default\\network\\cookies',
);
assert.equal(
  stableSuffix('C:\\Users\\runneradmin\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies'),
  'appdata\\local\\microsoft\\edge\\user data\\default\\network\\cookies',
);
assert.equal(
  stableSuffix('C:\\Users\\me\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\x\\cookies.sqlite'),
  'appdata\\roaming\\mozilla\\firefox\\profiles\\x\\cookies.sqlite',
);

// Chromium 临时 profile 目录布局识别
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-ck-test-'));
try {
  const userData = path.join(dir, 'User Data');
  const profile = path.join(userData, 'Default');
  fs.mkdirSync(path.join(profile, 'Network'), { recursive: true });
  assert.equal(findCookieDb(profile), null, '不存在 Cookies 文件时应返回 null');
  const db = path.join(profile, 'Network', 'Cookies');
  fs.writeFileSync(db, 'SQLite format 3\0');
  assert.equal(findCookieDb(profile), db);
  fs.writeFileSync(path.join(userData, 'Local State'), '{}');
  assert.equal(findLocalState(profile, userData), path.join(userData, 'Local State'));
  assert.equal(isFileLocked(db), false, '可正常打开的文件不应视为被锁定');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 未配置支持布局的浏览器时不生成快照
assert.equal(chromiumUserDataDir('firefox'), null);
assert.equal(createCookieSnapshot({ cookieBrowser: 'firefox' }), null);

// koffi 依赖可加载（句柄复制实际执行路径在运行期按需加载）
assert.doesNotThrow(() => require('koffi'));

console.log('LOCKED COOKIE TEST PASSED');
