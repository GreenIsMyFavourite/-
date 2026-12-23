'use strict';

// 核心工具与边界行为回归测试：文件名边界、流写入、文件合并、暂停等待队列、存储容错
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const {
  sanitizeFilename, cleanHeaderValue, writeChunk, mergeFilesToFile, sleep,
} = require('../src/core/utils');
const { TaskController } = require('../src/core/manager');
const { Store } = require('../src/core/store');
const { isLoginRequired, friendlyError } = require('../src/core/errors');

(async () => {
  // 1) 文件名：Windows 保留设备名、末尾点/空格、非法字符、长度限制
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('con.mp4'), '_con.mp4');
  assert.equal(sanitizeFilename('COM1.txt'), '_COM1.txt');
  assert.equal(sanitizeFilename('console.txt'), 'console.txt', '普通名称不应被误伤');
  assert.equal(sanitizeFilename('  abc. . '), 'abc');
  assert.equal(sanitizeFilename('a/b:c*d?"e<f>g|h'), 'a_b_c_d__e_f_g_h');
  assert.equal(sanitizeFilename('...'), 'download');
  const longName = sanitizeFilename(`${'长'.repeat(300)}.mp4`);
  assert.ok(longName.length <= 180 && longName.endsWith('.mp4'), '长文件名应保留扩展名并裁剪');
  assert.equal(sanitizeFilename('100%'), '100%', '非法的 URL 百分号编码不应抛错');

  // 2) 请求头清洗
  assert.equal(cleanHeaderValue(' a\r\nb '), 'a b');

  // 3) writeChunk：正常写入、流报错、流已关闭均能正确结束而不挂起
  const chunks = [];
  const ok = new Writable({ write(chunk, enc, cb) { chunks.push(chunk); cb(); } });
  await writeChunk(ok, Buffer.from('hello'));
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'hello');
  ok.end();
  const failing = new Writable({ write(chunk, enc, cb) { cb(new Error('disk full')); } });
  failing.on('error', () => {});
  await assert.rejects(() => writeChunk(failing, Buffer.from('x')), /disk full/);
  const closed = new Writable({ write(chunk, enc, cb) { cb(); } });
  closed.destroy();
  closed.on('error', () => {});
  await assert.rejects(() => writeChunk(closed, Buffer.from('x')));
  assert.equal(await writeChunk({ destroyed: false, errored: null, write: () => true, once() {}, removeListener() {} }, Buffer.from('y')), undefined);

  // 4) mergeFilesToFile：顺序合并并自动创建目标目录
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-utils-test-'));
  try {
    const p1 = path.join(dir, 'p1');
    const p2 = path.join(dir, 'p2');
    fs.writeFileSync(p1, 'AAA');
    fs.writeFileSync(p2, 'BBB');
    const dest = path.join(dir, 'nested', 'out.bin');
    await mergeFilesToFile([p1, p2], dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'AAABBB');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 5) 暂停等待：超时检查不应让 waiters 数组持续增长
  const controller = new TaskController();
  controller.setPaused(true);
  const waiter = controller.waitIfPaused();
  await sleep(650);
  assert.ok(controller.waiters.length <= 2, `等待者应被及时移除，实际 ${controller.waiters.length}`);
  controller.setPaused(false);
  await waiter;
  assert.equal(controller.waiters.length, 0);
  controller.cancel();
  await assert.rejects(() => controller.waitIfPaused(), /任务已取消/);

  // 6) 存储容错：损坏的历史文件回退为空，保存设置允许空参数
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-store-test-'));
  try {
    fs.writeFileSync(path.join(storeDir, 'history.json'), '{broken', 'utf8');
    fs.writeFileSync(path.join(storeDir, 'tasks.json'), 'null', 'utf8');
    const store = new Store(storeDir, dir);
    assert.deepEqual(store.history, []);
    assert.deepEqual(store.tasks, []);
    assert.doesNotThrow(() => store.saveSettings(null));
    store.saveSettings({ maxConcurrentTasks: 3 });
    const store2 = new Store(storeDir, dir);
    assert.equal(store2.settings.maxConcurrentTasks, 3);
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }

  // 7) 错误分类：登录 / 年龄限制
  assert.equal(isLoginRequired('Sign in to confirm you are not a bot'), true);
  assert.equal(isLoginRequired('This video is age-restricted'), true);
  assert.equal(friendlyError('ERROR: This video is age-restricted', 'analyze').message, '该内容有年龄限制，需要登录账号才能访问');

  console.log('UTILS TEST PASSED');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
