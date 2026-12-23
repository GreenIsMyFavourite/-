'use strict';

// 嗅探页面切换回归测试：跳转到新页面时清空上一页条目，仅保留当前页面的嗅探结果。
const assert = require('node:assert/strict');
const path = require('node:path');
const { Sniffer } = require('../src/sniffer');

(async () => {
  const sniffer = new Sniffer({ appRoot: path.join(__dirname, '..'), log: () => {} });
  sniffer.pageUrl = 'https://video.test/watch/1';
  sniffer.pageTitle = '视频一';
  const first = {
    id: 'a', url: 'https://cdn.video.test/one.m3u8', kind: 'hls', ext: 'm3u8', label: 'HLS',
    contentType: '', size: 0, referer: sniffer.pageUrl, pageUrl: sniffer.pageUrl, pageTitle: sniffer.pageTitle,
    ua: '', host: 'cdn.video.test', resourceType: 'xhr', capturedAt: Date.now(), cookieHeader: '', hasCookies: false,
  };
  sniffer.items = [first];
  sniffer.byUrl.set(first.url, first);

  // 1) 仅 #hash 变化仍视为同一页面，不清空列表
  sniffer._beginNavigation('https://video.test/watch/1#comments');
  assert.equal(sniffer.items.length, 1, 'hash 变化不应清空条目');

  // 2) 跳转到其他页面：清空上一页条目与索引，并更新 pageUrl
  sniffer._beginNavigation('https://video.test/watch/2');
  assert.equal(sniffer.items.length, 0, '跳转到新页面应清空旧条目');
  assert.equal(sniffer.byUrl.size, 0, '跳转后旧 URL 索引应清空');
  assert.equal(sniffer.pageUrl, 'https://video.test/watch/2');
  assert.equal(sniffer.pageTitle, '');

  // 3) 新页面捕获的条目归属新页面地址
  const added = sniffer._commit({
    url: 'https://cdn.video.test/two.mp4',
    kind: 'http', ext: 'mp4', label: 'MP4', contentType: 'video/mp4', size: 2048,
    referer: 'https://video.test/watch/2', resourceType: 'media', ua: 'TestUA',
  });
  assert.ok(added, '应成功记录新页面条目');
  assert.equal(added.pageUrl, 'https://video.test/watch/2');
  assert.equal(added.pageTitle, '');
  assert.equal(sniffer.items.length, 1);

  // 4) 返回上一页时也会刷新为新页面（再次跳转清空）
  sniffer._beginNavigation('https://video.test/watch/1');
  assert.equal(sniffer.items.length, 0);
  assert.equal(sniffer.pageUrl, 'https://video.test/watch/1');

  // 等待防抖广播定时器执行完毕
  await new Promise((resolve) => setTimeout(resolve, 220));
  console.log('SNIFFER NAVIGATION TEST PASSED');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
