'use strict';

// 句柄复制读取被占用 Cookie 数据库的纯逻辑单元测试（不依赖浏览器是否运行）
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createCookieSnapshot, chromiumUserDataDir, findCookieDb, findLocalState, isFileLocked, stableSuffix,
  pickDefaultProfile, resolveChromiumProfile,
} = require('../src/core/locked-cookie');
const { localStateHasAppBoundEncryption } = require('../src/core/browser-cookies');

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

// 配置自动识别：优先 Local State.last_used，其次最新 Cookies 的配置
const prevLocalAppData = process.env.LOCALAPPDATA;
const layoutRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'og-layout-test-'));
try {
  process.env.LOCALAPPDATA = layoutRoot;
  const userData = path.join(layoutRoot, 'Microsoft', 'Edge', 'User Data');
  for (const name of ['Default', 'Profile 1']) {
    fs.mkdirSync(path.join(userData, name, 'Network'), { recursive: true });
    fs.writeFileSync(path.join(userData, name, 'Network', 'Cookies'), 'SQLite format 3\0');
  }
  fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({
    profile: { last_used: 'Profile 1' }, os_crypt: { app_bound_encrypted_key: '' },
  }));
  assert.equal(pickDefaultProfile(userData), 'Profile 1', '应优先使用 last_used 配置');
  const resolved = resolveChromiumProfile({ cookieBrowser: 'edge', cookieProfile: '' });
  assert.ok(resolved, '应解析出 Edge 配置目录');
  assert.equal(resolved.profileDir, path.join(userData, 'Profile 1'));
  assert.equal(localStateHasAppBoundEncryption(resolved), false, '未设置 app_bound_encrypted_key 时不应判定为应用绑定加密');
  fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({
    profile: { last_used: 'Profile 1' }, os_crypt: { app_bound_encrypted_key: 'APPBxxxx' },
  }));
  assert.equal(localStateHasAppBoundEncryption(resolved), true, '存在 app_bound_encrypted_key 时应判定为应用绑定加密');
  fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({
    profile: { last_used: 'Profile 1' }, os_crypt: { encrypted_key: 'DPAPIxxxx', aster_app_bound_encrypted_key: 'APPBxxxx' },
  }));
  assert.equal(localStateHasAppBoundEncryption(resolved), true, '新版 Edge 存在 aster_app_bound_encrypted_key 时应判定为应用绑定加密');
  // 显式配置路径/名称优先
  const explicit = resolveChromiumProfile({ cookieBrowser: 'edge', cookieProfile: 'Default' });
  assert.equal(explicit.profileDir, path.join(userData, 'Default'));
} finally {
  if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prevLocalAppData;
  fs.rmSync(layoutRoot, { recursive: true, force: true });
}

// koffi 依赖可加载（句柄复制实际执行路径在运行期按需加载）
assert.doesNotThrow(() => require('koffi'));

console.log('LOCKED COOKIE TEST PASSED');
