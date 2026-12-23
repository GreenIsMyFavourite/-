'use strict';

// 缩略图缓存、文件删除检测与隐藏目录回归测试
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const {
  MediaStore, thumbKeyFor, missingState, HIDDEN_DIR_NAME, THUMB_DIR_NAME,
} = require('../src/core/media-store');
const { Store } = require('../src/core/store');
const { DownloadManager } = require('../src/core/manager');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  // 1) 缩略图键：稳定、区分播放列表分 P
  const keyA = thumbKeyFor('https://example.test/v/1');
  assert.match(keyA, /^[a-f0-9]{20}$/);
  assert.equal(thumbKeyFor('https://example.test/v/1'), keyA);
  assert.notEqual(thumbKeyFor('https://example.test/v/1', 2), keyA, '不同分 P 应使用不同键');
  assert.equal(thumbKeyFor(''), '');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'og-media-test-'));
  const downloads = path.join(root, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const updates = [];
  const media = new MediaStore({
    getDir: () => downloads,
    getFfmpeg: () => 'ffmpeg',
    onUpdate: (info) => updates.push(info),
  });

  try {
    // 2) 保存 PNG 缩略图到隐藏目录
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZ3yAAAAAElFTkSuQmCC',
      'base64',
    );
    const target = media.saveBuffer(keyA, png, 'image/png');
    assert.ok(target && fs.existsSync(target));
    assert.equal(path.dirname(target), path.join(downloads, HIDDEN_DIR_NAME, THUMB_DIR_NAME));
    assert.ok(media.has(keyA));
    assert.equal(media.fileFor(keyA), target);
    assert.equal(updates.length, 1);
    assert.equal(fs.readFileSync(target).length, png.length);
    assert.equal(media.saveBuffer('not-a-key', png, 'image/png'), '', '非法键不应写入');

    // 3) 远程封面拉取：仅接受图片类型
    const server = http.createServer((req, res) => {
      if (req.url === '/cover.png') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
        res.end(png);
      } else if (req.url === '/page.html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>not an image</html>');
      } else {
        res.writeHead(404);
        res.end('missing');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const remoteKey = thumbKeyFor('https://example.test/remote');
      const ok = await media.ensureThumb({
        thumbKey: remoteKey, thumbnail: `${base}/cover.png`, webpageUrl: `${base}/page`,
      });
      assert.equal(ok, true);
      assert.ok(media.has(remoteKey));
      assert.equal(fs.readFileSync(media.fileFor(remoteKey)).length, png.length);

      const badKey = thumbKeyFor('https://example.test/bad');
      const bad = await media.ensureThumb({
        thumbKey: badKey, thumbnail: `${base}/page.html`, webpageUrl: `${base}/page`,
      });
      assert.equal(bad, false, '非图片响应不应作为缩略图保存');
      assert.equal(media.has(badKey), false);

      const missingKey = thumbKeyFor('https://example.test/missing');
      const missing = await media.ensureThumb({
        thumbKey: missingKey, thumbnail: `${base}/nope.png`, webpageUrl: `${base}/page`,
      });
      assert.equal(missing, false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // 4) 从视频截帧生成缩略图（本机有 ffmpeg 时执行）
    const hasFfmpeg = !spawnSync('ffmpeg', ['-version'], { windowsHide: true, stdio: 'ignore' }).error;
    if (hasFfmpeg) {
      const video = path.join(root, 'clip.mp4');
      const gen = spawnSync('ffmpeg', [
        '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video,
      ], { windowsHide: true, stdio: 'ignore' });
      if (gen.status === 0 && fs.existsSync(video)) {
        const videoKey = thumbKeyFor('https://example.test/video');
        const ok = await media.ensureThumb({ thumbKey: videoKey, outputs: [video] });
        assert.equal(ok, true, '应从视频文件截取到缩略图');
        const file = media.fileFor(videoKey);
        assert.ok(file && fs.statSync(file).size > 0);
        assert.equal(await media.generateFromVideo(thumbKeyFor('https://example.test/audio'), path.join(root, 'a.mp3')), false);
      }
    }

    // 5) 清理：未引用且过期的删除，被引用的保留
    const oldFile = media.fileFor(keyA);
    const oldTime = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    fs.utimesSync(oldFile, oldTime, oldTime);
    const refKey = thumbKeyFor('https://example.test/keep');
    const refFile = media.saveBuffer(refKey, png, 'image/png');
    fs.utimesSync(refFile, oldTime, oldTime);
    const staleTmp = path.join(path.dirname(oldFile), 'stale.tmp');
    fs.writeFileSync(staleTmp, 'x');
    media.prune(new Set([refKey]));
    assert.equal(fs.existsSync(oldFile), false, '未引用的过期缩略图应被清理');
    assert.equal(fs.existsSync(refFile), true, '仍被引用的缩略图应保留');
    assert.equal(fs.existsSync(staleTmp), false, '异常退出遗留的临时文件应被清理');

    // 6) 文件删除检测：删除全部为 missing，删除部分为 partial
    const f1 = path.join(root, 'one.mp4');
    const f2 = path.join(root, 'two.mp4');
    fs.writeFileSync(f1, 'x');
    fs.writeFileSync(f2, 'y');
    assert.deepEqual(missingState({ outputs: [f1, f2] }), {
      missing: false, partial: false, missingCount: 0, total: 2,
    });
    fs.rmSync(f2);
    assert.deepEqual(missingState({ outputs: [f1, f2] }), {
      missing: false, partial: true, missingCount: 1, total: 2,
    });
    fs.rmSync(f1);
    assert.deepEqual(missingState({ outputs: [f1, f2] }), {
      missing: true, partial: false, missingCount: 2, total: 2,
    });
    assert.equal(missingState({ outputs: [] }).missing, false);
    assert.equal(missingState({ outputPath: path.join(root, 'gone.mp4') }).missing, true, '旧记录仅有 outputPath 时也应检测');

    // 7) 下载管理器集成：thumbKey 进入任务/历史，checkMissing 返回缺失条目
    const userData = path.join(root, 'userdata');
    const store = new Store(userData, downloads);
    const manager = new DownloadManager(store, {
      tools: { ffmpeg: { ok: hasFfmpeg, path: 'ffmpeg', runPath: 'ffmpeg' }, ytdlp: { ok: false } },
      media,
    });
    manager._shuttingDown = true; // 只验证数据逻辑，不实际启动下载
    const created = manager.addTask({
      url: 'https://example.test/watch/9', type: 'ytdlp', title: '集成测试视频',
      webpageUrl: 'https://example.test/watch/9', thumbnail: '',
    });
    assert.match(created.thumbKey, /^[a-f0-9]{20}$/);
    assert.equal(created.webpageUrl, 'https://example.test/watch/9');
    const task = manager.getTask(created.id);
    const outFile = path.join(downloads, 'integration.mp4');
    fs.writeFileSync(outFile, 'video');
    task.outputs = [outFile];
    task.outputPath = outFile;
    task.status = 'completed';
    manager.finalizeCompleted(task);
    manager.addHistory(task);
    assert.equal(manager.checkMissing(true).tasks[created.id], undefined);
    assert.equal(manager.checkMissing(true).history[Object.keys(manager.checkMissing(true).history)[0]], undefined);
    assert.equal(manager.ensureThumbnails(10) >= 0, true);
    fs.rmSync(outFile);
    const missing = manager.checkMissing(true);
    assert.equal(missing.tasks[created.id].missing, true);
    const histId = manager.listHistory()[0].historyId;
    assert.equal(missing.history[histId].missing, true);
    await manager.media.whenIdle();
    await sleep(20);
  } finally {
    await media.whenIdle().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log('MEDIA THUMB TEST PASSED');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
