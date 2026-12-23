'use strict';

// yt-dlp 链路健壮性测试：
// 1) 中文标题解析与下载进度（正在下载：…）统一 UTF-8，不出现乱码
// 2) 经代理下载被中断时自动改直连：不向界面产生「第 N/M 次失败」中间错误，并记住该站点后续直接直连
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/core/store');
const { DownloadManager } = require('../src/core/manager');
const { ToolManager } = require('../src/core/tools');
const { analyzeUrl } = require('../src/core/ytdlp');

const root = path.resolve(__dirname, '..');
const TITLE = '中文标题测试';

function waitTask(manager, id, timeoutMs = 90000) {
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
  const data = Buffer.alloc(64 * 1024, 0x41);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': data.length });
    res.end(data);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/${encodeURIComponent(`${TITLE}.mp4`)}`;

  // 坏代理：接受连接后立刻断开，模拟代理链路中断（SSL/TLS EOF / Connection reset）
  const badProxy = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => badProxy.listen(0, '127.0.0.1', resolve));
  const proxyUrl = `http://127.0.0.1:${badProxy.address().port}`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-ytdlp-robust-'));
  const userData = path.join(dir, 'userdata');
  const downloads = path.join(dir, 'downloads');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  const store = new Store(userData, downloads);
  store.saveSettings({
    cookieMode: 'none', maxConcurrentTasks: 1, retryCount: 3, embedMetadata: false,
    timeoutSec: 15, proxyUrl: '',
  });
  const tools = new ToolManager({
    appRoot: root, resourcesPath: path.join(root, 'resources'), isPackaged: false,
    userDataDir: userData, store,
  });
  await tools.detectAll();
  assert.ok(tools.cache.ytdlp && tools.cache.ytdlp.ok, '需要本机有可用的 yt-dlp（bin/yt-dlp.exe）');
  const toolState = { ytdlp: tools.cache.ytdlp, ffmpeg: tools.cache.ffmpeg, deno: tools.cache.deno };

  // 1) 解析：中文标题不应乱码
  const info = await analyzeUrl({ url, settings: store.settings, tools: toolState, timeoutMs: 30000, thumbnail: false });
  assert.equal(info.title, TITLE, '解析得到的中文标题应正确');

  const manager = new DownloadManager(store, { tools: toolState });
  const logs = [];
  const statusErrors = [];
  const progressItems = new Set();
  manager.on('log', (msg) => logs.push(msg));
  manager.on('error', (task) => statusErrors.push(task.error || 'error-event'));
  manager.on('status', (task) => { if (task.error) statusErrors.push(task.error); });
  manager.on('progress', (task) => {
    if (task.currentItem) progressItems.add(task.currentItem);
  });

  // 2) 下载：进度里的「正在下载：」条目标题应正确
  const first = manager.addTask({ url, type: 'ytdlp', filename: 'utf8-test.mp4', embedMetadata: false });
  const firstDone = await waitTask(manager, first.id);
  assert.equal(firstDone.status, 'completed', `中文标题下载应成功：${firstDone.error || ''}`);
  assert.deepEqual([...progressItems], [TITLE], '下载进度条目标题不应乱码');

  // 3) 代理中断 → 自动直连：不出现任何错误文案，只记一条自动切换日志
  manager.updateSettings({ proxyUrl, retryCount: 3 });
  statusErrors.length = 0;
  logs.length = 0;
  const proxied = manager.addTask({ url, type: 'ytdlp', filename: 'fallback-1.mp4', embedMetadata: false });
  const proxiedDone = await waitTask(manager, proxied.id);
  assert.equal(proxiedDone.status, 'completed', `代理失败后应自动改直连成功：${proxiedDone.error || ''}`);
  assert.deepEqual(statusErrors, [], '自动切换直连时不应向界面报告中间失败');
  assert.equal(logs.filter((line) => line.includes('自动改为直连重试')).length, 1, '应记录一次自动改为直连');
  assert.ok(!/次失败/.test(proxiedDone.error || ''), '最终任务上不应残留「第 N/M 次失败」');

  // 4) 同一站点（host）后续任务直接直连，不再先经代理失败一次
  logs.length = 0;
  const remembered = manager.addTask({ url, type: 'ytdlp', filename: 'fallback-2.mp4', embedMetadata: false });
  const rememberedDone = await waitTask(manager, remembered.id);
  assert.equal(rememberedDone.status, 'completed', '同站点第二个任务应直接直连成功');
  assert.equal(logs.filter((line) => line.includes('自动改为直连重试')).length, 0, '已记住的站点不应再次走代理失败');

  server.close();
  badProxy.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('YTDLP ROBUSTNESS TEST PASSED');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
