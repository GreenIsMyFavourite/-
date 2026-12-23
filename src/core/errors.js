'use strict';

// 将 yt-dlp / 网络的原始报错转换为用户可读的中文提示。
// 只负责解释错误，不改变下载行为，也不提供任何绕过能力。

const ANSI_RE = /\x1b\[[0-9;]*m/g;

const COOKIE_DB_LOCKED_RE = /Could not copy .*cookie database|Cookie database is locked|cookie database.*(?:locked|in use|busy)|cookies\.sqlite.*(?:locked|busy)/i;

// 浏览器运行中会锁住 Cookie 数据库（yt-dlp 报 Could not copy ... cookie database）
function isCookieDbLocked(value) {
  return COOKIE_DB_LOCKED_RE.test(String(value || ''));
}

// 新版 Chrome / Edge 应用绑定加密（App-Bound / v20）导致 yt-dlp 无法解密 Cookie
const COOKIE_DECRYPT_FAILED_RE = /Failed to decrypt|DPAPI|could not decrypt|app[- ]bound/i;

function isCookieDecryptFailed(value) {
  return COOKIE_DECRYPT_FAILED_RE.test(String(value || ''));
}

// 代理链路异常（TLS 被重置、CDN 无法经代理访问等）：用于判断是否值得改直连再试一次
const DIRECT_FALLBACK_RE = /EOF occurred in violation of protocol|UNEXPECTED_EOF_WHILE_READING|SSL[:_ ]|TLS|Connection reset|Connection aborted|Remote end closed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|timed out|Timeout|Unable to connect|ProxyError|Tunnel connection failed|getaddrinfo|ENOTFOUND|Unable to download webpage|failed to resolve|proxy/i;

function canFallbackToDirect(value) {
  return DIRECT_FALLBACK_RE.test(String(value || ''));
}

// 站点要求登录 / 机器人验证（通常需要携带登录 Cookie）
const LOGIN_REQUIRED_RE = /Sign in to confirm|Login required|requires authentication|Please sign in|not logged in|You need to log in|login required|请先登录|需要登录/i;
const AGE_RESTRICTED_RE = /age[- ]restricted|confirm your age|inappropriate for some users/i;

function isLoginRequired(value) {
  const text = String(value || '');
  return LOGIN_REQUIRED_RE.test(text) || AGE_RESTRICTED_RE.test(text);
}

const RULES = [
  {
    re: COOKIE_DB_LOCKED_RE,
    message: '读取浏览器 Cookie 失败：Cookie 数据库被占用',
    hint: '浏览器正在运行占用了 Cookie 数据库；可完全退出浏览器后重试，或改用「Cookie 文件」方式',
    retryable: false,
  },
  {
    re: COOKIE_DECRYPT_FAILED_RE,
    message: '无法解密浏览器 Cookie',
    hint: '新版 Chrome / Edge 使用应用绑定加密，外部程序无法直接解密；可保持浏览器安装完整后重试，或在「设置 → 网络 → Cookie」改用浏览器插件导出的 cookies.txt',
    retryable: false,
  },
  {
    re: /DRM|Widevine|PlayReady|FairPlay|digital rights management/i,
    message: '该内容受 DRM 保护，无法下载',
    hint: '本工具不提供 DRM 破解，请选择未受保护的内容',
    retryable: false,
  },
  {
    re: /Unsupported URL/i,
    message: '暂不支持这个链接',
    hint: '请确认链接完整；冷门站点可以尝试更新 yt-dlp 或配置浏览器 Cookie',
    retryable: false,
  },
  {
    re: /is not a valid URL|Invalid URL|unknown url type/i,
    message: '链接格式不正确',
    hint: '请粘贴以 http:// 或 https:// 开头的完整链接',
    retryable: false,
  },
  {
    re: /This video is (private|unavailable)|Private video|Video unavailable|has been removed|This video has been removed|does not exist|account associated with this video has been terminated|content is not available|Video has been deleted/i,
    message: '视频不存在、已删除、私密或当前地区不可用',
    hint: '可以尝试配置代理或浏览器 Cookie 后重试',
    retryable: false,
  },
  {
    re: LOGIN_REQUIRED_RE,
    message: '该内容需要登录后才能访问',
    hint: '请到「设置 → 网络 → Cookie」读取浏览器登录态，或选择导出的 cookies.txt',
    retryable: false,
  },
  {
    re: AGE_RESTRICTED_RE,
    message: '该内容有年龄限制，需要登录账号才能访问',
    hint: '请配置已登录账号的浏览器 Cookie 后重试',
    retryable: false,
  },
  {
    re: /Requested format is not available|format is not available/i,
    message: '所选清晰度当前不可用',
    hint: '请重新解析后选择其他清晰度，或改用「最佳画质」',
    retryable: false,
  },
  {
    re: /ffmpeg (is )?not (found|installed)|ffprobe (is )?not (found|installed)|ffmpeg-location|You have requested merging|ffmpeg exited with code|Postprocessing:.*ffmpeg|ERROR:.*ffmpeg/i,
    message: '缺少可用的 ffmpeg，无法合并音视频或转换格式',
    hint: '请到「设置 → 工具」配置 ffmpeg 路径后点击「检测」',
    retryable: false,
  },
  {
    re: /No space left on device|ENOSPC|磁盘空间不足/i,
    message: '磁盘空间不足',
    hint: '请清理磁盘或更换保存目录后重试',
    retryable: false,
  },
  {
    re: /Permission denied|EACCES|EPERM|Access is denied/i,
    message: '没有写入权限',
    hint: '请更换保存目录，或检查文件是否正被其他程序占用',
    retryable: false,
  },
  {
    re: /HTTP Error 403|403: Forbidden|Forbidden/i,
    message: '访问被拒绝（HTTP 403）',
    hint: '可能需要登录 Cookie、更换代理节点，或稍后重试',
    retryable: true,
  },
  {
    re: /HTTP Error 404|404: Not Found/i,
    message: '资源不存在（HTTP 404）',
    hint: '链接可能已失效或被移除',
    retryable: false,
  },
  {
    re: /HTTP Error 429|Too Many Requests|rate[- ]limit/i,
    message: '请求过于频繁，被站点暂时限制',
    hint: '请稍等几分钟再试，或减少同时下载的任务数',
    retryable: true,
  },
  {
    re: /EOF occurred in violation of protocol|UNEXPECTED_EOF_WHILE_READING|SSL: |Connection reset by peer|Connection aborted|Remote end closed connection/i,
    message: '下载连接被中断（SSL/TLS 连接异常）',
    hint: '常见于代理节点无法访问视频 CDN，可尝试关闭代理或更换节点后重试',
    retryable: true,
  },
  {
    re: /timed out|ETIMEDOUT|timeout|Timeout/i,
    message: '网络请求超时',
    hint: '请检查网络连接或代理设置后重试',
    retryable: true,
  },
  {
    re: /Unable to connect|getaddrinfo|ENOTFOUND|ECONNREFUSED|ECONNRESET|ProxyError|Failed to establish|Connection refused|Name or service not known|Unable to download webpage|Tunnel connection failed/i,
    message: '无法连接到目标站点',
    hint: '请检查网络连接、代理地址是否正确，或稍后重试',
    retryable: true,
  },
  {
    re: /Proxy|proxy/i,
    message: '代理连接失败',
    hint: '请检查「设置 → 网络 → 代理地址」的协议、端口，或暂时关闭代理',
    retryable: true,
  },
  {
    re: /Unable to extract|Failed to parse JSON|unable to extract.*data|No video formats found|There are no formats/i,
    message: '页面解析失败，站点结构可能已变化',
    hint: '请先到「设置 → 工具」更新 yt-dlp 后重试',
    retryable: false,
  },
  {
    re: /This live event will begin|Premieres in|not yet premiered|is offline/i,
    message: '直播尚未开始或当前未开播',
    hint: '请等待开播后再试',
    retryable: false,
  },
  {
    re: /Cannot download livestream|live stream.*not supported|is currently live/i,
    message: '暂不支持直接下载正在进行的直播',
    hint: '请等待直播结束生成回放后再下载',
    retryable: false,
  },
];

function cleanRaw(text) {
  return String(text || '')
    .replace(ANSI_RE, '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

// 从 stderr / stdout 中提取最有价值的错误原文（优先 ERROR: 行）
function extractErrorRaw(stderr, stdout) {
  // 只保留尾部内容，避免对超大输出做全量清理与切分
  const stderrText = String(stderr || '').slice(-12000);
  const stdoutText = String(stdout || '').slice(-20000);
  const stderrLines = cleanRaw(stderrText).split('\n');
  const stdoutLines = cleanRaw(stdoutText).split('\n').filter((line) => /^(ERROR|error):/.test(line));
  const errorLines = stderrLines.filter((line) => /^(ERROR|error):/.test(line));
  const picked = errorLines.length ? errorLines : stderrLines.slice(-6);
  const merged = [...picked.slice(-4), ...stdoutLines.slice(-2)];
  const unique = Array.from(new Set(merged));
  return unique.join('\n').slice(-2400);
}

function stripPrefixes(text) {
  return text
    .replace(/^(ERROR|error):\s*/, '')
    .replace(/^\[[^\]]+\]\s*[^:]{1,40}:\s*/, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim();
}

function friendlyError(rawText, context = 'download') {
  const raw = cleanRaw(rawText);
  for (const rule of RULES) {
    if (rule.re.test(raw)) {
      return { message: rule.message, hint: rule.hint, retryable: rule.retryable, raw };
    }
  }
  const lines = raw.split('\n');
  let last = lines[lines.length - 1] || '';
  last = stripPrefixes(last);
  if (last.length > 220) last = `${last.slice(0, 217)}...`;
  if (!last) {
    last = context === 'analyze' ? '解析失败，yt-dlp 未能返回视频信息' : '下载失败，yt-dlp 未返回具体原因';
  }
  return {
    message: last,
    hint: context === 'analyze'
      ? '请确认链接可公开访问；需要登录的站点请在「设置 → 网络」配置 Cookie'
      : '可尝试重试；若持续失败，请检查代理、Cookie 或更新 yt-dlp',
    retryable: true,
    raw,
  };
}

function fatalError(message, hint = '', raw = '') {
  const err = new Error(message);
  err.retryable = false;
  err.hint = hint;
  err.raw = raw;
  return err;
}

module.exports = {
  friendlyError,
  extractErrorRaw,
  cleanRaw,
  fatalError,
  stripPrefixes,
  isCookieDbLocked,
  isCookieDecryptFailed,
  isLoginRequired,
  canFallbackToDirect,
};
