'use strict';

// 下载提速相关测试：
// 1) probe：HEAD 不返回 Accept-Ranges 但实际支持 Range 206 的站点，应识别为可多线程分片
// 2) yt-dlp 下载参数应带 --concurrent-fragments，且并发数受 threadsPerTask 控制并限制上限
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { probe } = require('../src/core/net');
const { buildDownloadArgs } = require('../src/core/downloaders/ytdlp');

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ server, url: `http://127.0.0.1:${server.address().port}/video.mp4` });
  }));
}

(async () => {
  const TOTAL = 1000;

  // A) HEAD 不带 Accept-Ranges，但 GET Range 返回 206：应补测成功，ranges=true 且大小正确
  let getHits = 0;
  const a = await listen((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': TOTAL });
      res.end();
      return;
    }
    getHits += 1;
    const range = String(req.headers.range || '');
    if (range === 'bytes=0-0') {
      res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes 0-0/${TOTAL}`, 'Content-Length': 1 });
      res.end('x');
    } else {
      res.writeHead(200, { 'Content-Length': TOTAL });
      res.end(Buffer.alloc(TOTAL));
    }
  });
  const infoA = await probe(a.url, { timeoutMs: 5000 });
  assert.equal(infoA.ranges, true, 'HEAD 未声明但支持 Range 206 的站点应判定可多线程');
  assert.equal(infoA.length, TOTAL, '补测后应拿到正确文件大小');
  assert.equal(infoA.type, 'video/mp4', '应保留 HEAD 返回的类型信息');
  assert.equal(getHits, 1, '只应补测一次 Range 请求');
  a.server.close();

  // B) 不支持 Range 的站点：HEAD 200 且 GET 总是 200 全量，仍应判定单线程
  let bHits = 0;
  const b = await listen((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': TOTAL });
      res.end();
      return;
    }
    bHits += 1;
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': TOTAL });
    res.end(Buffer.alloc(TOTAL));
  });
  const infoB = await probe(b.url, { timeoutMs: 5000 });
  assert.equal(infoB.ranges, false, '不支持 Range 的站点应判定为单线程');
  assert.equal(infoB.length, TOTAL);
  assert.equal(bHits, 1, '应进行一次 Range 补测');
  b.server.close();

  // C) HEAD 明确带 Accept-Ranges：直接返回，不再发额外的 Range 请求
  let cHits = 0;
  const c = await listen((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': TOTAL, 'Accept-Ranges': 'bytes' });
      res.end();
      return;
    }
    cHits += 1;
    res.writeHead(206, { 'Content-Range': `bytes 0-0/${TOTAL}`, 'Content-Length': 1 });
    res.end('x');
  });
  const infoC = await probe(c.url, { timeoutMs: 5000 });
  assert.equal(infoC.ranges, true);
  assert.equal(cHits, 0, 'HEAD 已声明支持分片时不应多发 GET 请求');
  c.server.close();

  // D) yt-dlp 参数：默认 threadsPerTask=6 → --concurrent-fragments 6；超过上限收敛到 8
  const baseSettings = {
    threadsPerTask: 6, proxyUrl: '', cookieMode: 'none', speedLimitKBps: 0,
    maxConcurrentTasks: 5, ytdlpPluginDir: '', timeoutSec: 45,
  };
  const task = {
    url: 'https://example.com/watch?v=abc', type: 'ytdlp', title: 'x', filename: 'x.mp4',
    customFilename: false, outputPath: path.join('C:/tmp', 'x.mp4'), dir: 'C:/tmp',
    container: 'mp4', audioOnly: false, embedMetadata: false, heightCap: 0,
    formatSelector: '', playlistIndex: 0,
  };
  const tools = { ytdlp: { runPath: 'yt-dlp' }, ffmpeg: { ok: false }, deno: { ok: false } };

  const fragValue = (threadsPerTask) => {
    const { args } = buildDownloadArgs({ task, settings: { ...baseSettings, threadsPerTask }, tools });
    const index = args.indexOf('--concurrent-fragments');
    assert.ok(index >= 0, 'yt-dlp 参数应包含 --concurrent-fragments');
    return Number(args[index + 1]);
  };
  assert.equal(fragValue(6), 6);
  assert.equal(fragValue(1), 1);
  assert.equal(fragValue(12), 8, '并发分片数应限制在 8 以内，避免触发站点限流');
  assert.equal(fragValue(0), 4, '未设置或非法线程数应回退到默认并发 4');

  console.log('DOWNLOAD TUNING TEST PASSED');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
