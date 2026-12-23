'use strict';

// 本地冒烟测试：启动临时 HTTP 服务，验证 HTTP / HLS / DASH / yt-dlp / 批量 / 自定义请求头 / Cookie 请求头 / 插件目录 等链路。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { Store } = require('../src/core/store');
const { DownloadManager } = require('../src/core/manager');
const { ToolManager } = require('../src/core/tools');
const { analyzeUrl } = require('../src/core/ytdlp');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omnigrab-test-'));
const serveDir = path.join(root, 'serve');
const downloads = path.join(root, 'downloads');
const userData = path.join(root, 'userdata');
for (const dir of [serveDir, downloads, userData]) fs.mkdirSync(dir, { recursive: true });
const cookieFile = path.join(root, 'cookies.txt');
fs.writeFileSync(cookieFile, '# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\ttest\t1\n');
let urlsFile = ''; // 端口确定后写入

// 生成测试用片段
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=10',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  '-hls_time', '1', '-hls_list_size', '0', '-hls_segment_filename', path.join(serveDir, 'seg%d.ts'),
  path.join(serveDir, 'out.m3u8'),
], { stdio: 'inherit' });

execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=10',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', '200k',
  '-f', 'dash', '-seg_duration', '1', '-use_template', '1', '-use_timeline', '1',
  '-init_seg_name', 'init-$RepresentationID$.m4s',
  '-media_seg_name', 'chunk-$RepresentationID$-$Number%05d$.m4s',
  'out.mpd',
], { cwd: serveDir, stdio: 'inherit' });

const bigBuffer = Buffer.alloc(3 * 1024 * 1024 + 12345, 0x5a);
fs.writeFileSync(path.join(serveDir, 'big.bin'), bigBuffer);

// yt-dlp 链路需要真实媒体文件（默认会调用 FFmpeg 合并/写入元数据）
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=10',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  path.join(serveDir, 'clip.mp4'),
], { stdio: 'inherit' });

const REQUIRED_REFERER = 'https://ref.example/';

function serveFile(req, res, file, contentType) {
  const data = fs.readFileSync(file);
  const range = req.headers.range;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType || 'application/octet-stream');
  if (range) {
    const match = String(range).match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1;
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1 });
      res.end(data.subarray(start, end + 1));
      return;
    }
  }
  res.writeHead(200, { 'Content-Length': data.length });
  res.end(data);
}

const server = http.createServer((req, res) => {
  let pathname = new URL(req.url, 'http://localhost').pathname;
  // /guarded/*：要求请求携带指定 Referer，用于验证自定义请求头
  if (pathname.startsWith('/guarded/')) {
    if (String(req.headers.referer || '') !== REQUIRED_REFERER) {
      res.writeHead(403);
      res.end('referer required');
      return;
    }
    pathname = pathname.slice('/guarded'.length);
  }
  // /cookie/*：要求请求携带指定 Cookie，用于验证网页嗅探带入的 Cookie 头
  if (pathname.startsWith('/cookie/')) {
    if (!/(?:^|;\s*)sess=xyz(?:;|$)/.test(String(req.headers.cookie || ''))) {
      res.writeHead(403);
      res.end('cookie required');
      return;
    }
    pathname = pathname.slice('/cookie'.length);
  }
  if (pathname === '/big.bin') return serveFile(req, res, path.join(serveDir, 'big.bin'));
  if (pathname === '/clip.mp4') return serveFile(req, res, path.join(serveDir, 'clip.mp4'), 'video/mp4');
  if (pathname === '/out.m3u8') return serveFile(req, res, path.join(serveDir, 'out.m3u8'), 'application/vnd.apple.mpegurl');
  if (pathname === '/out.mpd') return serveFile(req, res, path.join(serveDir, 'out.mpd'), 'application/dash+xml');
  const name = path.basename(pathname);
  const file = path.join(serveDir, name);
  if (fs.existsSync(file)) return serveFile(req, res, file, name.endsWith('.m4s') ? 'video/mp4' : 'video/mp2t');
  res.writeHead(404);
  res.end('not found');
});

async function waitFor(manager, expected, timeoutMs = 120000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const tasks = manager.list();
    if (tasks.length >= expected && tasks.every((task) => ['completed', 'error', 'canceled'].includes(task.status))) return tasks;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return manager.list();
}

async function waitTask(manager, id, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const task = manager.getTask(id);
    if (task && ['completed', 'error', 'canceled'].includes(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return manager.getTask(id);
}

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const store = new Store(userData, downloads);
  // 自动检测工具链：内置 bin/yt-dlp(.exe)、PATH 上的 ffmpeg
  const tools = new ToolManager({
    appRoot: path.resolve(__dirname, '..'),
    resourcesPath: process.resourcesPath || path.join(path.resolve(__dirname, '..'), 'resources'),
    isPackaged: false,
    userDataDir: userData,
    store,
  });
  await tools.detectAll();
  console.log('工具检测：yt-dlp=%s ffmpeg=%s', tools.cache.ytdlp.ok ? tools.cache.ytdlp.version : '缺失', tools.cache.ffmpeg.ok ? tools.cache.ffmpeg.version : '缺失');

  // 准备一个最小的 yt-dlp 提取器插件，验证插件目录生效
  const pluginRoot = path.join(root, 'yt-dlp-plugins');
  const pluginExtractorDir = path.join(pluginRoot, 'localclip', 'yt_dlp_plugins', 'extractor');
  fs.mkdirSync(pluginExtractorDir, { recursive: true });
  fs.writeFileSync(path.join(pluginExtractorDir, 'localclip.py'), [
    'from yt_dlp.extractor.common import InfoExtractor',
    '',
    'class LocalClipIE(InfoExtractor):',
    "    _VALID_URL = r'https?://localclip\\.test/v/(?P<id>\\d+)'",
    '    def _real_extract(self, url):',
    '        vid = self._match_id(url)',
    "        return {'id': vid, 'title': 'Plugin Clip', 'url': '%s/clip.mp4', 'ext': 'mp4'}",
    '',
    "__all__ = ['LocalClipIE']",
    '',
  ].join('\n').replace('%s', base));

  const manager = new DownloadManager(store, { tools: { ...tools.cache } });
  manager.updateSettings({
    maxConcurrentTasks: 1, threadsPerTask: 4, speedLimitKBps: 0,
    retryCount: 1, timeoutSec: 30, ffmpegPath: 'ffmpeg', notifyOnComplete: false,
    cookieMode: 'file', cookieFile, cookieBrowser: 'edge', cookieProfile: '',
    referer: '', userAgent: '', ytdlpPluginDir: pluginRoot,
  });
  manager.on('error', (task) => console.error('任务失败:', task.filename, task.error));

  // 批量模式：yt-dlp -a urls.txt（每行一个链接），命名交给 %(title)s
  urlsFile = path.join(root, 'urls.txt');
  fs.writeFileSync(urlsFile, `${base}/clip.mp4\n`);

  manager.addTask({ url: `${base}/big.bin`, filename: 'big.bin' });
  manager.addTask({ url: `${base}/out.m3u8`, filename: 'hls-test.mp4' });
  manager.addTask({ url: `${base}/out.mpd`, filename: 'dash-test.mp4' });
  manager.addTask({ url: `${base}/clip.mp4`, filename: 'ytdlp-test.mp4', type: 'ytdlp', embedMetadata: true });
  manager.addTask({ urlsFile, filename: 'batch-placeholder.mp4', type: 'ytdlp' });
  // 自定义 Referer：内置 HTTP / HLS / DASH 下载器与 yt-dlp 都应携带
  manager.addTask({ url: `${base}/guarded/clip.mp4`, filename: 'ref-http.mp4', type: 'http', referer: REQUIRED_REFERER });
  manager.addTask({ url: `${base}/guarded/out.m3u8`, filename: 'ref-hls.mp4', type: 'hls', referer: REQUIRED_REFERER });
  manager.addTask({ url: `${base}/guarded/out.mpd`, filename: 'ref-dash.mp4', type: 'dash', referer: REQUIRED_REFERER });
  manager.addTask({ url: `${base}/guarded/clip.mp4`, filename: 'ref-ytdlp.mp4', type: 'ytdlp', referer: REQUIRED_REFERER });
  // 网页嗅探带入的 Cookie：内置 HTTP / HLS 与 yt-dlp 都应携带
  manager.addTask({ url: `${base}/cookie/clip.mp4`, filename: 'cookie-http.mp4', type: 'http', cookieHeader: 'sess=xyz' });
  manager.addTask({ url: `${base}/cookie/out.m3u8`, filename: 'cookie-hls.mp4', type: 'hls', cookieHeader: 'sess=xyz' });
  manager.addTask({ url: `${base}/cookie/clip.mp4`, filename: 'cookie-ytdlp.mp4', type: 'ytdlp', cookieMode: 'none', cookieHeader: 'sess=xyz' });

  // 插件目录：解析应命中 LocalClipIE，并能下载
  const pluginUrl = 'https://localclip.test/v/7';
  let pluginAnalyzeOk = false;
  let pluginAnalyzeMsg = '';
  try {
    const analyzed = await analyzeUrl({
      url: pluginUrl, settings: store.settings, tools: manager.tools, timeoutMs: 30000, thumbnail: false,
    });
    pluginAnalyzeOk = analyzed.title === 'Plugin Clip' && /LocalClip/.test(analyzed.siteLabel || '');
    pluginAnalyzeMsg = `${analyzed.siteLabel} / ${analyzed.title}`;
    manager.addTask({
      url: pluginUrl, type: 'ytdlp', title: analyzed.title, site: analyzed.site,
      siteLabel: analyzed.siteLabel, filename: 'plugin-test.mp4', formatSelector: 'best', embedMetadata: false,
    });
  } catch (err) {
    pluginAnalyzeMsg = err.message;
  }

  const EXPECTED = 13;
  const tasks = await waitFor(manager, EXPECTED);

  // 反向验证：不携带 Referer / Cookie 的原生 HTTP 任务应失败（403），证明校验有效
  const negative = manager.addTask({ url: `${base}/guarded/clip.mp4`, filename: 'ref-missing.mp4', type: 'http' });
  const negativeTask = await waitTask(manager, negative.id);
  const negativeOk = negativeTask && negativeTask.status === 'error' && /403/.test(negativeTask.error || '');
  const negativeCookie = manager.addTask({ url: `${base}/cookie/clip.mp4`, filename: 'cookie-missing.mp4', type: 'http' });
  const negativeCookieTask = await waitTask(manager, negativeCookie.id);
  const negativeCookieOk = negativeCookieTask && negativeCookieTask.status === 'error' && /403/.test(negativeCookieTask.error || '');

  console.log('\n=== 测试结果 ===');
  for (const task of tasks) {
    const exists = fs.existsSync(task.outputPath);
    const size = exists ? fs.statSync(task.outputPath).size : 0;
    console.log(`${task.type.padEnd(4)} | ${task.status.padEnd(10)} | ${String(size).padStart(10)} B | ${task.outputPath}`);
    if (task.error) console.log(`     错误：${task.error}`);
  }
  console.log(`插件目录：解析 ${pluginAnalyzeOk ? '✓' : '✗'}（${pluginAnalyzeMsg}）`);
  console.log(`Referer 校验：无 Referer 时${negativeOk ? '被拒绝 ✓' : '未被拒绝 ✗'}（${negativeTask ? `${negativeTask.status} ${negativeTask.error || ''}` : '无任务'}）`);
  console.log(`Cookie 校验：无 Cookie 时${negativeCookieOk ? '被拒绝 ✓' : '未被拒绝 ✗'}（${negativeCookieTask ? `${negativeCookieTask.status} ${negativeCookieTask.error || ''}` : '无任务'}）`);

  const completed = tasks.filter((task) => task.status === 'completed');
  const historyOk = manager.listHistory().length === completed.length;
  const allOk = tasks.length === EXPECTED
    && completed.length === EXPECTED
    && completed.every((task) => fs.existsSync(task.outputPath) && fs.statSync(task.outputPath).size > 0);
  console.log(`历史记录：${manager.listHistory().length} 条 ${historyOk ? '✓' : '✗（与完成任务数不一致）'}`);
  // 等待异步缩略图任务结束（下载完成后由 FFmpeg 截帧写入隐藏目录）
  try { await manager.media.whenIdle(); } catch (_) { /* ignore */ }
  const thumbsDir = path.join(downloads, '.omnigrab', 'thumbs');
  const thumbCount = fs.existsSync(thumbsDir) ? fs.readdirSync(thumbsDir).length : 0;
  const thumbsOk = thumbCount > 0;
  console.log(`缩略图缓存：${thumbCount} 张 ${thumbsOk ? '✓' : '✗'}`);
  const passed = allOk && historyOk && pluginAnalyzeOk && negativeOk && negativeCookieOk && thumbsOk;
  console.log(passed ? '\nSMOKE TEST PASSED' : '\nSMOKE TEST FAILED');
  server.close();
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  process.exit(passed ? 0 : 1);
});
