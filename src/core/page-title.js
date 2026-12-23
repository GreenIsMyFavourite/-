'use strict';

// 嗅探窗口的「页面主视频标题」提取：
// document.title 往往带站点后缀（如 “标题_哔哩哔哩_bilibili”）或只是站点名（如 “91porn”），
// 因此优先从页面内提取：JSON-LD VideoObject → og:title / twitter:title 等元信息 →
// 播放器/主标题 DOM → 兜底清洗后的 document.title。

// 注入页面执行的提取脚本（返回各类候选文本，清洗与挑选在 Node 侧完成）
const PAGE_TITLE_EXTRACT_SCRIPT = `(function () {
  var clean = function (v) {
    return String(v == null ? '' : v)
      .replace(/[\\u200b-\\u200f\\u202a-\\u202e\\ufeff]/g, '')
      .replace(/\\s+/g, ' ')
      .trim();
  };
  var out = { meta: [], jsonld: [], domMain: [], dom: [], doc: clean(document.title || '') };
  var add = function (arr, value) {
    var text = clean(value);
    if (text && text.length >= 2 && text.length <= 200 && arr.length < 8) arr.push(text);
  };

  try {
    var metas = [
      'meta[property="og:title"]', 'meta[name="og:title"]',
      'meta[name="twitter:title"]', 'meta[property="twitter:title"]',
      'meta[itemprop="name"]', 'meta[name="title"]'
    ];
    for (var i = 0; i < metas.length; i += 1) {
      var meta = document.querySelector(metas[i]);
      if (meta) add(out.meta, meta.getAttribute('content'));
    }
  } catch (e) { /* ignore */ }

  try {
    var scripts = document.querySelectorAll('script[type="application/ld+json"]');
    var scan = function (node, depth) {
      if (!node || depth > 4 || out.jsonld.length >= 4) return;
      if (Array.isArray(node)) {
        for (var j = 0; j < node.length && j < 10; j += 1) scan(node[j], depth + 1);
        return;
      }
      if (typeof node !== 'object') return;
      var types = Array.isArray(node['@type']) ? node['@type'].join(' ') : String(node['@type'] || '');
      if (/VideoObject|Movie|Episode|Clip|AudioObject|VideoGame|Article|NewsArticle/i.test(types)) {
        add(out.jsonld, node.headline || node.name);
      }
      var keys = ['video', 'mainEntity', 'mainEntityOfPage', 'itemListElement'];
      for (var k = 0; k < keys.length; k += 1) {
        if (node[keys[k]]) scan(node[keys[k]], depth + 1);
      }
      if (Array.isArray(node['@graph'])) scan(node['@graph'], depth + 1);
    };
    var limit = Math.min(scripts.length, 8);
    for (var s = 0; s < limit; s += 1) {
      try { scan(JSON.parse(scripts[s].textContent || 'null'), 0); } catch (err) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }

  // 当前页面的标识参数（如 91porn 的 viewkey、YouTube 的 v）：指向其他视频的链接多半是相关推荐
  var pageIds = {};
  try {
    var here = new URL(location.href);
    var idKeys = ['viewkey', 'v', 'vid', 'id', 'aid', 'bvid', 'episode_id', 'video_id'];
    for (var ki = 0; ki < idKeys.length; ki += 1) {
      var pv = here.searchParams.get(idKeys[ki]);
      if (pv) pageIds[idKeys[ki]] = pv;
    }
  } catch (e) { /* ignore */ }

  var RAIL_SELECTOR = 'aside, nav, footer, [role="complementary"], [role="navigation"], '
    + '[class*="related" i], [class*="recommend" i], [class*="sidebar" i], [class*="side-bar" i], '
    + '[class*="comment" i], [class*="reply" i], [class*="guess" i], [class*="suggest" i], '
    + '[class*="watch-next" i], [class*="upnext" i], [class*="thumb" i], .well, '
    + '[id*="related" i], [id*="recommend" i], [id*="sidebar" i], [id*="comment" i]';

  var isRail = function (el) {
    try {
      if (el.closest && el.closest(RAIL_SELECTOR)) return true;
      var a = el.closest && el.closest('a[href]');
      if (a) {
        var u = new URL(a.getAttribute('href'), location.href);
        if (/^https?:$/i.test(u.protocol)) {
          for (var k in pageIds) {
            if (!Object.prototype.hasOwnProperty.call(pageIds, k)) continue;
            var v = u.searchParams.get(k);
            if (v && v !== pageIds[k]) return true;
          }
        }
      }
    } catch (e) { /* ignore */ }
    return false;
  };

  try {
    var visible = function (el) {
      try {
        var rect = el.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 6) return false;
        var style = window.getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && parseFloat(style.opacity || '1') > 0.05;
      } catch (e) { return false; }
    };
    var usableElement = function (el) {
      var rawText = String(el.innerText || el.textContent || '');
      var text = clean(rawText);
      if (!text || text.length < 2 || text.length > 140) return '';
      if (/[\\r\\n]/.test(rawText.trim())) return ''; // 只要单行标题，排除导航/列表容器
      if (isRail(el)) return ''; // 排除侧栏 / 推荐 / 评论 / 指向其他视频的卡片
      var cls = String(el.className || '');
      var inChrome = false;
      try { inChrome = Boolean(el.closest && el.closest('nav, footer, button, [role="navigation"]')); } catch (e) { /* ignore */ }
      if (inChrome && !/title/i.test(cls)) return '';
      if (!visible(el)) return '';
      return text;
    };
    var pushUnique = function (arr, text) {
      if (!text || arr.length >= 6) return;
      for (var i = 0; i < arr.length; i += 1) if (arr[i] === text) return;
      arr.push(text);
    };
    var collect = function (target, selectors) {
      for (var si = 0; si < selectors.length && target.length < 6; si += 1) {
        var nodes;
        try { nodes = document.querySelectorAll(selectors[si]); } catch (e) { continue; }
        for (var n = 0; n < nodes.length && n < 4 && target.length < 6; n += 1) {
          pushUnique(target, usableElement(nodes[n]));
        }
      }
    };

    // 主标题：优先视频详情区 / 主内容区的标题标签，再尝试通用标题类名
    collect(out.domMain, [
      '#videodetails .login_register_header',
      '#videodetails h1', '#videodetails h2', '#videodetails h3', '#videodetails h4',
      '[id*="videodetails" i] .login_register_header',
      '[id*="videodetails" i] h1', '[id*="videodetails" i] h2', '[id*="videodetails" i] h3', '[id*="videodetails" i] h4',
      '[class*="videodetails" i] h1', '[class*="videodetails" i] h2', '[class*="videodetails" i] h3', '[class*="videodetails" i] h4',
      'main h1', 'article h1', '[role="main"] h1', 'h1',
      '[class*="video-title" i]', '[class*="videoTitle" i]', '[class*="video_title" i]',
      '[id*="video-title" i]', '[id*="videoTitle" i]',
      '[class*="player-title" i]', '[class*="playerTitle" i]', '[class*="PlayerTitle" i]',
      '[itemprop="name"]'
    ]);
    // 兜底候选：标题类名与主内容区常见标题标签
    collect(out.dom, [
      '[class*="video-title" i]', '[class*="videoTitle" i]', '[class*="video_title" i]',
      '[id*="video-title" i]', '[id*="videoTitle" i]',
      '[class*="player-title" i]', '[class*="playerTitle" i]', '[class*="PlayerTitle" i]',
      '[itemprop="name"]', '.video-title',
      'main h2', 'main h3', 'main h4', 'article h2', 'article h3', 'article h4', 'h2', 'h3', 'h4'
    ]);
  } catch (e) { /* ignore */ }

  try {
    var video = document.querySelector('video');
    if (video) {
      add(out.dom, video.getAttribute('title'));
      add(out.dom, video.getAttribute('aria-label'));
    }
  } catch (e) { /* ignore */ }

  return out;
})()`;

const BRAND_SEGMENTS = [
  '哔哩哔哩', 'bilibili', 'b站', '哔哩哔哩弹幕网', 'bilibili弹幕网', '哔哩哔哩弹幕视频网',
  'youtube', 'youtube music', 'youtube shorts', 'youtube kids',
  '抖音', 'douyin', 'tiktok', 'tiktok shop', '抖音短视频',
  '微博', '新浪微博', 'weibo',
  '西瓜视频', '好看视频', '腾讯视频', '爱奇艺', 'iqiyi', '优酷', 'youku', '芒果tv', '搜狐视频', 'acfun', 'a站',
  '小红书', 'xiaohongshu', 'rednote', '快手', 'kuaishou', '微视', '梨视频', '美拍', '火山小视频', '皮皮虾',
  'twitter', 'instagram', 'vimeo', 'twitch', 'reddit', 'pinterest', 'dailymotion', 'soundcloud', 'facebook',
  'niconico', 'streamable', 'imgur', 'ted', 'bilibili comics', 'bilibili游戏',
];
const BRAND_SET = new Set(BRAND_SEGMENTS);
const BRAND_PREFIX_RE = /^(哔哩哔哩|bilibili|b站|youtube|抖音|douyin|tiktok|微博|weibo)/i;

const GENERIC_SEGMENT_RE = /^(首页|官网|官方网站?|视频|短视频|直播|在线观看|在线播放|免费观看|免费在线观看|高清|超清|蓝光|高清完整版|完整版|正片|预告|预告片|花絮|电影|电视剧|综艺|动漫|音乐|游戏|娱乐|资讯|新闻|体育|财经|科技|手机版|网页版|电脑版|客户端|客户端下载|app|下载|登录|注册|搜索|频道|专区|全集|排行榜|热门|推荐|记录美好生活|看见每一种生活|拥抱每一种生活|美好生活|视频分享|视频社区|看视频|海量视频|免费视频|在线视频|视频在线观看|高清视频|热门视频|最新视频|.{0,6}(?:影院|电影网|影视网|视频网|中文网))$/i;

const GENERIC_TITLES = new Set([
  '无标题', '未命名', '视频', '图片', '首页', '主页', '登录', '注册', '加载中', '请稍候', '跳转中', '正在加载',
  'error', 'untitled', 'document', 'video', 'watch', 'loading', 'null', 'undefined', 'media',
]);

function decodeEntities(text) {
  return String(text == null ? '' : text).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code) => {
    const key = String(code).toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos' || key === 'nbsp') return key === 'nbsp' ? ' ' : "'";
    if (key.startsWith('#x')) {
      const n = parseInt(key.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : match;
    }
    if (key.startsWith('#')) {
      const n = parseInt(key.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : match;
    }
    return match;
  });
}

function normalizeText(raw) {
  return decodeEntities(raw)
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function hostTokens(host) {
  const set = new Set();
  const h = String(host || '').toLowerCase().replace(/^www\./, '').split(':')[0].trim();
  if (!h) return set;
  set.add(h);
  const parts = h.split('.').filter(Boolean);
  if (parts.length >= 2) set.add(parts[parts.length - 2]);
  if (parts.length >= 3) set.add(parts[parts.length - 3]);
  return set;
}

function isBrandSegment(segment, host) {
  const raw = normalizeText(segment).toLowerCase();
  if (!raw) return false;
  const plain = raw.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\.(?:com|cn|net|tv|org|io|cc|me|co)$/i, '');
  if (raw.length >= 2 && (BRAND_SET.has(raw) || BRAND_SET.has(plain))) return true;
  if (raw.length >= 2 && raw.length <= 16 && BRAND_PREFIX_RE.test(raw)) return true;
  const tokens = hostTokens(host);
  if (tokens.has(raw) || tokens.has(plain)) return true;
  return false;
}

function isGenericSegment(segment) {
  return GENERIC_SEGMENT_RE.test(normalizeText(segment));
}

// 尾段清理：反复剥离 “_站点名 / - YouTube / _哔哩哔哩_bilibili / (在线观看)” 等站点修饰
function stripSuffixes(text, host) {
  let s = text;
  let guard = 0;
  while (guard < 6) {
    guard += 1;
    let changed = false;
    const tail = s.match(/\s*(?:[_|｜]|[-–—·•])\s*([^_|｜\-–—·•]{1,24})\s*$/);
    if (tail) {
      const seg = tail[1].trim();
      if (isBrandSegment(seg, host) || isGenericSegment(seg)) {
        const cut = s.slice(0, tail.index).trim();
        if (cut.length >= 2) {
          s = cut;
          changed = true;
          continue;
        }
      }
    }
    const bracket = s.match(/\s*[（(\[【]\s*(?:免费在线观看|在线观看|在线播放|免费观看|高清|超清|蓝光|完整版|高清完整版|正片|HD|4K|官方|官方版)\s*[）)\]】]\s*$/i);
    if (bracket) {
      const cut = s.slice(0, bracket.index).trim();
      if (cut.length >= 2) {
        s = cut;
        changed = true;
        continue;
      }
    }
    if (!changed) break;
  }
  return s;
}

function cleanPageTitle(raw, options = {}) {
  const host = options.host || '';
  let s = normalizeText(raw);
  if (!s) return '';
  s = stripSuffixes(s, host);
  s = s.replace(/^[\s\-–—_|｜·•:：]+|[\s\-–—_|｜·•:：]+$/g, '').trim();
  if (s.length > 160) s = s.slice(0, 160).trim();
  return s;
}

function isUsableTitle(title, host = '') {
  const t = normalizeText(title);
  if (!t || t.length < 2 || t.length > 160) return false;
  if (/^[\w-]+(\.[\w-]+)+$/.test(t)) return false; // 纯域名
  if (/^[\d\s.:\-/]+$/.test(t)) return false;
  if (/^[\s\-–—_|｜·•:：.。,，!！?？]+$/.test(t)) return false;
  if (GENERIC_TITLES.has(t.toLowerCase())) return false;
  if (/^(loading|请稍候|正在加载|加载中)[.。…\s]*$/i.test(t)) return false;
  if (isBrandSegment(t, host)) return false;
  return true;
}

// document.title 常被写成站点口号/首页标语（如 “抖音-记录美好生活”），这类不作为标题
function looksLikeSiteChrome(raw, host) {
  const text = normalizeText(raw);
  if (!text) return true;
  const lower = text.toLowerCase();
  for (const brand of BRAND_SET) {
    if (brand.length >= 2 && lower.startsWith(brand)) return true;
  }
  const firstSeg = text.split(/\s*(?:[_|｜]|[-–—·•])\s*/)[0].trim();
  if (isBrandSegment(firstSeg, host)) return true;
  for (const token of hostTokens(host)) {
    if (token.length >= 2 && lower.startsWith(token)) return true;
  }
  // 纯单 token 的 ASCII 站点名（如 “91porn”）：没有空格、字母和数字混写，不像自然标题
  if (/^[a-z0-9]{3,20}$/.test(lower) && /[a-z]/.test(lower) && /[0-9]/.test(lower)) return true;
  return false;
}

function pickPageTitle(data, options = {}) {
  const host = options.host || '';
  if (!data || typeof data !== 'object') return '';
  const list = (value) => (Array.isArray(value) ? value : []);
  const groups = [
    { items: list(data.jsonld), doc: false },
    { items: list(data.meta), doc: false },
    { items: list(data.domMain), doc: false },
    { items: list(data.dom), doc: false },
    { items: data.doc ? [data.doc] : [], doc: true },
  ];
  for (const group of groups) {
    for (const raw of group.items) {
      if (group.doc && looksLikeSiteChrome(raw, host)) continue;
      const title = cleanPageTitle(raw, { host });
      if (isUsableTitle(title, host)) return title;
    }
  }
  return '';
}

module.exports = {
  PAGE_TITLE_EXTRACT_SCRIPT,
  cleanPageTitle,
  pickPageTitle,
  isUsableTitle,
  isBrandSegment,
  looksLikeSiteChrome,
  hostTokens,
  stripSuffixes,
  decodeEntities,
};
