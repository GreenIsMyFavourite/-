'use strict';

// 嗅探命名回归测试：只验证命名与任务输入生成，不需要启动 Electron。
const assert = require('node:assert');
const path = require('node:path');
const {
  Sniffer, normalizeTitle, safeStem, claimFilename,
} = require('../src/sniffer');

(async () => {
  // 1) 标题归一化与非法字符处理
  assert.strictEqual(normalizeTitle('  My   Video\tTitle  '), 'My Video Title');
  assert.strictEqual(safeStem('A/B:C*D?"E<F>G|H.'), 'A_B_C_D__E_F_G_H');
  const longStem = safeStem('长'.repeat(300), 'mp4');
  assert.ok(longStem.length <= 180 - 4 - 8, '长标题应被裁剪到文件名长度限制内');

  // 2) 重名追加 (2)、(3)…，且大小写不敏感
  const used = new Set(['video.mp4', 'video (2).mp4']);
  assert.strictEqual(claimFilename('video', 'mp4', used), 'video (3).mp4');
  assert.ok(used.has('video (3).mp4'));
  assert.strictEqual(claimFilename('Video', 'mp4', new Set(['video.mp4'])), 'Video (2).mp4');

  const sniffer = new Sniffer({ appRoot: path.join(__dirname, '..'), log: () => {} });
  sniffer.pageUrl = 'https://example.com/watch/123';
  sniffer.pageTitle = '  示例  视频 标题  ';
  const mk = (id, url, kind, ext, contentType) => ({
    id, url, kind, ext, label: kind === 'hls' ? 'HLS' : (ext === 'mp3' ? 'MP3' : 'MP4'), contentType: contentType || '',
    size: 1000, referer: sniffer.pageUrl, pageUrl: sniffer.pageUrl, pageTitle: sniffer.pageTitle,
    ua: '', host: 'example.com', resourceType: 'media', capturedAt: Date.now(), cookieHeader: '', hasCookies: false,
  });
  sniffer.items = [
    mk('a', 'https://cdn.example.com/path/stream.m3u8', 'hls', 'm3u8'),
    mk('b', 'https://cdn.example.com/files/video.mp4', 'http', 'mp4', 'video/mp4'),
    mk('c', 'https://cdn.example.com/audio/sound.mp3', 'http', 'mp3', 'audio/mpeg'),
  ];

  // 3) 同页多个条目统一使用页面主标题；已占用名称自动跳号
  const inputs = await sniffer.prepareTasks(['a', 'b', 'c'], 'C:/downloads', { usedNames: ['示例 视频 标题.mp4'] });
  assert.deepStrictEqual(inputs.map((item) => item.filename), [
    '示例 视频 标题 (2).mp4',
    '示例 视频 标题 (3).mp4',
    '示例 视频 标题.mp3', // 扩展名不同、不会冲突，无需编号
  ]);
  assert.ok(inputs.every((item) => item.title === '示例 视频 标题'));

  // 4) 不传已占用名单时，本批次内依次 title、title (2)
  const inputs2 = await sniffer.prepareTasks(['a', 'b'], 'C:/downloads');
  assert.deepStrictEqual(inputs2.map((item) => item.filename), [
    '示例 视频 标题.mp4',
    '示例 视频 标题 (2).mp4',
  ]);

  // 5) 页面没有标题时退回原有命名逻辑（直链使用 URL 文件名）
  sniffer.pageTitle = '';
  const noTitle = mk('d', 'https://cdn.example.com/files/clip.mp4', 'http', 'mp4', 'video/mp4');
  noTitle.pageTitle = '';
  sniffer.items = [noTitle];
  const inputs3 = await sniffer.prepareTasks(['d'], 'C:/downloads');
  assert.strictEqual(inputs3[0].filename, 'clip.mp4');

  // 6) 主标题中的非法字符替换、末尾点去除
  sniffer.pageTitle = 'A/B: Test?.';
  const weird = mk('e', 'https://cdn.example.com/x/out.m3u8', 'hls', 'm3u8');
  weird.pageTitle = sniffer.pageTitle;
  sniffer.items = [weird];
  const inputs4 = await sniffer.prepareTasks(['e'], 'C:/downloads');
  assert.strictEqual(inputs4[0].filename, 'A_B_ Test_.mp4');

  console.log('SNIFFER NAMING TEST PASSED');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
