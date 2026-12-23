'use strict';

// 下载阶段 Cookie 交互流程测试：
// 浏览器占用导致 Cookie 被跳过、内容又要求登录时：
// 1) 用户确认「关闭浏览器并重试」→ 重置 Cookie 标记并自动带 Cookie 重试成功；
// 2) 用户取消 → 任务失败并保留明确的「正在运行占用 Cookie 数据库」提示，不再重复弹窗。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/core/store');
const { DownloadManager } = require('../src/core/manager');
const YtdlpDownloader = require('../src/core/downloaders/ytdlp');

function waitTask(manager, id, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(manager.getTask(id)), timeoutMs);
    const check = () => {
      const task = manager.getTask(id);
      if (task && ['completed', 'error', 'canceled'].includes(task.status)) {
        clearTimeout(timer);
        resolve(task);
      }
    };
    manager.on('status', check);
    manager.on('change', check);
    check();
  });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-cookie-prompt-'));
  const userData = path.join(dir, 'userdata');
  const downloads = path.join(dir, 'downloads');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  const store = new Store(userData, downloads);
  store.saveSettings({
    cookieMode: 'browser', cookieBrowser: '__omnigrab_no_such_browser__',
    proxyUrl: '', maxConcurrentTasks: 1, retryCount: 0, embedMetadata: false,
  });
  const manager = new DownloadManager(store, {
    tools: { ytdlp: { runPath: 'yt-dlp' }, ffmpeg: { ok: false }, deno: { ok: false } },
  });

  const originalDownload = YtdlpDownloader.download;
  let calls = 0;
  const prompts = [];
  try {
    // 场景 1：占用失败 → 自动跳过 Cookie 仍要求登录 → 弹窗确认 → 关闭浏览器后带 Cookie 重试成功
    YtdlpDownloader.download = async (ctx) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('读取浏览器 Cookie 失败：Cookie 数据库被占用');
        err.raw = 'ERROR: Could not copy Chrome cookie database. See https://github.com/yt-dlp/yt-dlp/issues/7271 for more info';
        err.retryable = false;
        throw err;
      }
      if (ctx.task._noCookie) {
        const err = new Error('该内容需要登录后才能访问');
        err.raw = 'ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot.';
        err.retryable = false;
        throw err;
      }
      assert.equal(calls, 3, '带 Cookie 重试应是第 3 次调用');
      const file = ctx.task.outputPath;
      fs.writeFileSync(file, 'ok');
      ctx.onOutputPath([file]);
    };
    manager.setCookiePrompt(async (info) => {
      prompts.push(info);
      return true;
    });
    const task = manager.addTask({
      url: 'https://www.youtube.com/watch?v=prompt-ok', type: 'ytdlp', filename: 'prompt-ok.mp4', embedMetadata: false,
    });
    const done = await waitTask(manager, task.id);
    assert.equal(done.status, 'completed', '确认关闭浏览器后应自动重试并完成');
    assert.equal(calls, 3, '应经历 占用失败 → 无 Cookie 重试 → 带 Cookie 重试成功');
    assert.equal(prompts.length, 1, '应只弹一次确认');
    assert.equal(prompts[0].reason, 'locked');
    assert.equal(prompts[0].browser, '__omnigrab_no_such_browser__');
    assert.equal(done._cookiePromptTried, undefined, '任务结束后应清理内部标记');
    assert.equal(done._noCookie, undefined, '任务结束后应清理跳过 Cookie 标记');

    // 场景 2：用户取消弹窗 → 任务失败并保留明确提示，不再重复弹窗
    calls = 0;
    prompts.length = 0;
    YtdlpDownloader.download = async () => {
      calls += 1;
      const first = calls === 1;
      const err = new Error(first ? '读取浏览器 Cookie 失败：Cookie 数据库被占用' : '该内容需要登录后才能访问');
      err.raw = first
        ? 'ERROR: Could not copy Chrome cookie database.'
        : 'ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot.';
      err.retryable = false;
      throw err;
    };
    manager.setCookiePrompt(async (info) => { prompts.push(info); return false; });
    const task2 = manager.addTask({
      url: 'https://www.youtube.com/watch?v=prompt-cancel', type: 'ytdlp', filename: 'prompt-cancel.mp4', embedMetadata: false,
    });
    const done2 = await waitTask(manager, task2.id);
    assert.equal(done2.status, 'error');
    assert.match(done2.error, /专用登录窗口/);
    assert.match(done2.error, /重试/);
    assert.equal(prompts.length, 1, '取消后不应再次弹窗');
    assert.equal(calls, 2, '取消后不应继续重试');

    // 场景 3：未注册弹窗钩子（如测试/无界面环境）时行为不变：直接失败并给出原提示
    calls = 0;
    manager.setCookiePrompt(null);
    const task3 = manager.addTask({
      url: 'https://www.youtube.com/watch?v=no-hook', type: 'ytdlp', filename: 'no-hook.mp4', embedMetadata: false,
    });
    const done3 = await waitTask(manager, task3.id);
    assert.equal(done3.status, 'error');
    assert.match(done3.error, /正在运行占用了 Cookie 数据库/);

    // 场景 4：已携带 Cookie（如专用登录窗口）但其中没有站点登录态 → 同样弹窗引导登录后重试成功
    calls = 0;
    prompts.length = 0;
    YtdlpDownloader.download = async (ctx) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('该内容需要登录后才能访问');
        err.raw = 'ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot.';
        err.retryable = false;
        throw err;
      }
      const file = ctx.task.outputPath;
      fs.writeFileSync(file, 'ok');
      ctx.onOutputPath([file]);
    };
    manager.setCookiePrompt(async (info) => { prompts.push(info); return true; });
    const task4 = manager.addTask({
      url: 'https://www.youtube.com/watch?v=prompt-missing', type: 'ytdlp', filename: 'prompt-missing.mp4', embedMetadata: false,
    });
    const done4 = await waitTask(manager, task4.id);
    assert.equal(done4.status, 'completed', '登录后带 Cookie 重试应成功');
    assert.equal(calls, 2, '应经历 登录态缺失 → 专用登录后重试成功');
    assert.equal(prompts.length, 1, '应只弹一次专用登录提示');
    assert.equal(prompts[0].reason, 'missing');
  } finally {
    YtdlpDownloader.download = originalDownload;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('COOKIE DOWNLOAD PROMPT TEST PASSED');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
