'use strict';

// 嗅探页面主视频标题提取回归测试：标题清洗、候选优先级、站点名/口号过滤
const assert = require('node:assert');
const {
  cleanPageTitle, pickPageTitle, isUsableTitle, isBrandSegment, looksLikeSiteChrome, decodeEntities,
  PAGE_TITLE_EXTRACT_SCRIPT,
} = require('../src/core/page-title');

// 1. 常见站点后缀清洗
assert.strictEqual(cleanPageTitle('【教程】如何抓取视频 - YouTube', { host: 'www.youtube.com' }), '【教程】如何抓取视频');
assert.strictEqual(cleanPageTitle('标题_哔哩哔哩_bilibili', { host: 'www.bilibili.com' }), '标题');
assert.strictEqual(cleanPageTitle('标题 - 哔哩哔哩', { host: 'www.bilibili.com' }), '标题');
assert.strictEqual(cleanPageTitle('某视频 | 腾讯视频', { host: 'v.qq.com' }), '某视频');
assert.strictEqual(cleanPageTitle('某视频 - 免费在线观看 - 某某影院', { host: 'www.example-movie.com' }), '某视频');
assert.strictEqual(cleanPageTitle('标题(在线观看)', { host: '' }), '标题');
assert.strictEqual(cleanPageTitle('标题【高清完整版】', { host: '' }), '标题');
assert.strictEqual(cleanPageTitle('某视频 - 抖音', { host: 'www.douyin.com' }), '某视频');
assert.strictEqual(cleanPageTitle('  多余   空格  ', {}), '多余 空格');
assert.strictEqual(cleanPageTitle('A &amp; B &#x4E2D;&#25991;', {}), 'A & B 中文');

// 2. 不误伤正常标题中的连接符
assert.strictEqual(cleanPageTitle('A - B 的旅行日记', { host: 'www.bilibili.com' }), 'A - B 的旅行日记');
assert.strictEqual(cleanPageTitle('C++ 教程-第1课', { host: 'www.bilibili.com' }), 'C++ 教程-第1课');
assert.strictEqual(cleanPageTitle('2026 年度总结 | 我的频道', { host: 'www.youtube.com' }), '2026 年度总结 | 我的频道');

// 3. 站点名 / 域名 / 占位词判定
assert.ok(isBrandSegment('bilibili', 'www.bilibili.com'));
assert.ok(isBrandSegment('B站', 'www.bilibili.com'));
assert.ok(isBrandSegment('哔哩哔哩', 'www.bilibili.com'));
assert.ok(isBrandSegment('91porn', 'www.91porn.com'));
assert.ok(!isBrandSegment('纪录片', 'www.bilibili.com'));
assert.ok(looksLikeSiteChrome('91porn', 'www.91porn.com'));
assert.ok(looksLikeSiteChrome('抖音-记录美好生活', 'www.douyin.com'));
assert.ok(looksLikeSiteChrome('哔哩哔哩 (゜-゜)つロ 干杯~-bilibili', 'www.bilibili.com'));
assert.ok(!looksLikeSiteChrome('标题_哔哩哔哩_bilibili', 'www.bilibili.com'));
assert.ok(!isUsableTitle('91porn', 'www.91porn.com'));
assert.ok(!isUsableTitle('example.com', ''));
assert.ok(!isUsableTitle('视频', ''));
assert.ok(!isUsableTitle('加载中...', ''));
assert.ok(!isUsableTitle('   ', ''));
assert.ok(isUsableTitle('纪录片：地球脉动', 'www.bilibili.com'));

// 4. 候选优先级：JSON-LD → meta → 主内容区 DOM（domMain）→ 兜底 DOM → document.title
const host = 'www.bilibili.com';
assert.strictEqual(pickPageTitle({
  jsonld: ['JSON 标题'], meta: ['OG 标题'], domMain: ['主内容标题'], dom: ['侧栏标题'], doc: '文档标题_哔哩哔哩_bilibili',
}, { host }), 'JSON 标题');
assert.strictEqual(pickPageTitle({
  jsonld: [], meta: ['OG 标题 - 哔哩哔哩'], domMain: ['主内容标题'], dom: ['侧栏标题'], doc: '文档标题',
}, { host }), 'OG 标题');
// 91porn 等页面：主标题在视频详情区，侧栏 .video-title 是同站其他视频（链接 viewkey 不同），必须优先主内容区
assert.strictEqual(pickPageTitle({
  jsonld: [], meta: [], domMain: ['真实主视频标题'], dom: ['侧栏推荐视频标题'], doc: '91porn',
}, { host: 'www.91porn.com' }), '真实主视频标题');
assert.strictEqual(pickPageTitle({
  jsonld: [], meta: [], domMain: [], dom: ['真实主视频标题'], doc: '91porn',
}, { host: 'www.91porn.com' }), '真实主视频标题');
assert.strictEqual(pickPageTitle({
  jsonld: [], meta: [], dom: ['真实主视频标题'], doc: '91porn',
}, { host: 'www.91porn.com' }), '真实主视频标题');
assert.strictEqual(pickPageTitle({
  jsonld: [], meta: [], dom: [], doc: '【教程】如何抓取视频 - YouTube',
}, { host: 'www.youtube.com' }), '【教程】如何抓取视频');

// 5. document.title 只是站点名/口号时丢弃；占位词候选跳过
assert.strictEqual(pickPageTitle({ jsonld: [], meta: [], dom: [], doc: '91porn' }, { host: 'www.91porn.com' }), '');
assert.strictEqual(pickPageTitle({ jsonld: [], meta: [], dom: [], doc: '抖音-记录美好生活' }, { host: 'www.douyin.com' }), '');
assert.strictEqual(pickPageTitle({ jsonld: ['视频'], meta: ['真正的标题'], dom: [], doc: '' }, { host }), '真正的标题');
assert.strictEqual(pickPageTitle(null, { host }), '');

// 6. 注入脚本是一段可执行函数表达式，且包含关键选择器
assert.ok(/^\(function \(\) \{[\s\S]*\}\)\(\)$/.test(PAGE_TITLE_EXTRACT_SCRIPT));
assert.ok(PAGE_TITLE_EXTRACT_SCRIPT.includes('og:title'));
assert.ok(PAGE_TITLE_EXTRACT_SCRIPT.includes('application/ld+json'));
assert.ok(PAGE_TITLE_EXTRACT_SCRIPT.includes('video-title'));
assert.ok(PAGE_TITLE_EXTRACT_SCRIPT.includes('videodetails'), '应识别视频详情区标题（如 91porn 的 #videodetails h4）');
assert.ok(PAGE_TITLE_EXTRACT_SCRIPT.includes('domMain'), '应单独返回主内容区标题候选');
assert.ok(PAGE_TITLE_EXTRACT_SCRIPT.includes('isRail'), '应过滤侧栏 / 推荐 / 指向其他视频的候选');
assert.strictEqual(typeof decodeEntities('&lt;b&gt;'), 'string');

console.log('PAGE TITLE TEST PASSED');
