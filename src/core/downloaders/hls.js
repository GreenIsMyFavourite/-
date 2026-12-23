'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fetchText, fetchBuffer } = require('../net');
const { ensureDir, resolveUrl, toPosix, runFfmpeg } = require('../utils');

// 单个播放列表允许的最大分片数，防止异常播放列表占用过多内存
const MAX_SEGMENTS = 200000;

function parseAttributes(text) {
  const result = {};
  const regex = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let match = regex.exec(text);
  while (match) {
    result[match[1]] = match[2].replace(/^"|"$/g, '');
    match = regex.exec(text);
  }
  return result;
}

function parseMaster(text, masterUrl) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const variants = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(lines[i].slice('#EXT-X-STREAM-INF:'.length));
      const uri = lines[i + 1] && !lines[i + 1].startsWith('#') ? lines[i + 1] : '';
      if (uri) {
        variants.push({
          url: resolveUrl(masterUrl, uri),
          bandwidth: Number(attrs.BANDWIDTH) || 0,
          resolution: attrs.RESOLUTION || '',
          codecs: attrs.CODECS || '',
        });
      }
    }
  }
  return variants;
}

function parseMedia(text, playlistUrl) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const segments = [];
  let key = null;
  let map = null;
  let targetDuration = 4;
  let nextDuration = 0;
  let nextRange = null;
  let previousEnd = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      key = { method: attrs.METHOD || '', uri: attrs.URI || '', iv: attrs.IV || '' };
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      map = { uri: attrs.URI || '', range: attrs.BYTERANGE || '' };
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = Number(line.split(':')[1]) || 4;
    } else if (line.startsWith('#EXTINF:')) {
      nextDuration = parseFloat(line.slice('#EXTINF:'.length)) || 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const value = line.slice('#EXT-X-BYTERANGE:'.length);
      const [length, offset] = value.split('@');
      nextRange = {
        length: Number(length) || 0,
        offset: offset ? Number(offset) : previousEnd,
      };
    } else if (!line.startsWith('#')) {
      if (segments.length >= MAX_SEGMENTS) {
        throw new Error(`播放列表分片数量过多（超过 ${MAX_SEGMENTS}），已停止解析`);
      }
      segments.push({
        url: resolveUrl(playlistUrl, line),
        duration: nextDuration,
        range: nextRange,
      });
      previousEnd = nextRange ? nextRange.offset + nextRange.length : 0;
      nextDuration = 0;
      nextRange = null;
    }
  }
  return { segments, key, map, targetDuration };
}

function parseRange(value) {
  if (!value) return null;
  const [length, offset] = value.split('@');
  return { length: Number(length) || 0, offset: Number(offset) || 0 };
}

async function fetchWithLimit(url, ctx, options = {}) {
  return fetchBuffer(url, {
    headers: { ...(ctx.requestHeaders || {}), ...(options.headers || {}) },
    signal: ctx.signal,
    timeoutMs: Math.max(ctx.timeoutMs * 10, 120000),
    limiter: ctx.limiter,
  });
}

class HlsDownloader {
  static async download(ctx) {
    const { task, settings, waitFn, check, onProgress, onPiece } = ctx;
    const dest = task.outputPath;
    ensureDir(path.dirname(dest));

    const masterText = await fetchText(task.url, { signal: ctx.signal, timeoutMs: ctx.timeoutMs, headers: ctx.requestHeaders });
    let playlistUrl = task.url;
    let text = masterText;
    if (masterText.includes('#EXT-X-STREAM-INF')) {
      const variants = parseMaster(masterText, task.url);
      if (!variants.length) throw new Error('主播放列表中没有可用的清晰度');
      const preferred = Number(task.variantIndex);
      const chosen = preferred >= 0 && variants[preferred] ? variants[preferred] : variants.reduce((a, b) => (b.bandwidth > a.bandwidth ? b : a));
      playlistUrl = chosen.url;
      if (ctx.onVariant) ctx.onVariant(chosen);
      text = await fetchText(playlistUrl, { signal: ctx.signal, timeoutMs: ctx.timeoutMs, headers: ctx.requestHeaders });
    }

    const { segments, key, map, targetDuration } = parseMedia(text, playlistUrl);
    if (!segments.length) throw new Error('播放列表中没有视频分片');

    const tempDir = `${dest}.hls`;
    ensureDir(tempDir);
    let bytesDone = 0;
    let piecesDone = 0;
    onProgress(0, 0);
    onPiece(0, segments.length);

    // 下载密钥与初始化片段
    let localKey = null;
    if (key && key.uri && key.method && key.method !== 'NONE') {
      const keyFile = path.join(tempDir, 'key.bin');
      if (!fs.existsSync(keyFile) || fs.statSync(keyFile).size === 0) {
        const buf = await fetchWithLimit(resolveUrl(playlistUrl, key.uri), ctx);
        fs.writeFileSync(keyFile, buf);
      }
      localKey = { ...key, uri: 'key.bin' };
    }
    let localMap = null;
    if (map && map.uri) {
      const mapFile = path.join(tempDir, 'init.mp4');
      if (!fs.existsSync(mapFile) || fs.statSync(mapFile).size === 0) {
        const range = parseRange(map.range);
        const buf = await fetchWithLimit(resolveUrl(playlistUrl, map.uri), ctx, {
          headers: range ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {},
        });
        fs.writeFileSync(mapFile, buf);
      }
      localMap = { uri: 'init.mp4' };
    }

    const threads = Math.max(1, Math.min(16, Number(settings.threadsPerTask) || 4));
    let cursor = 0;
    const worker = async () => {
      while (cursor < segments.length && !ctx.signal.aborted) {
        const index = cursor;
        cursor += 1;
        await waitFn();
        check();
        const segment = segments[index];
        const ext = segment.url.split(/[?#]/)[0].toLowerCase().endsWith('.m4s') ? '.m4s' : '.ts';
        const file = path.join(tempDir, `seg_${String(index).padStart(5, '0')}${ext}`);
        if (fs.existsSync(file) && fs.statSync(file).size > 0) {
          bytesDone += fs.statSync(file).size;
        } else {
          const range = segment.range;
          const buf = await fetchWithLimit(segment.url, ctx, {
            headers: range ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {},
          });
          fs.writeFileSync(file, buf);
          bytesDone += buf.length;
        }
        piecesDone += 1;
        onPiece(piecesDone, segments.length);
        onProgress(bytesDone, 0);
      }
    };
    await Promise.all(Array.from({ length: Math.min(threads, segments.length) }, worker));
    check();

    // 生成本地播放列表，让 ffmpeg 从本地文件合并
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(targetDuration)}`, '#EXT-X-MEDIA-SEQUENCE:0'];
    if (localKey) {
      const attrs = [`METHOD=${localKey.method}`, `URI="${localKey.uri}"`];
      if (localKey.iv) attrs.push(`IV=${localKey.iv}`);
      lines.push(`#EXT-X-KEY:${attrs.join(',')}`);
    }
    if (localMap) lines.push(`#EXT-X-MAP:URI="${localMap.uri}"`);
    segments.forEach((segment, index) => {
      const ext = segment.url.split(/[?#]/)[0].toLowerCase().endsWith('.m4s') ? '.m4s' : '.ts';
      lines.push(`#EXTINF:${segment.duration || 0},`, `seg_${String(index).padStart(5, '0')}${ext}`);
    });
    lines.push('#EXT-X-ENDLIST');
    const localPlaylist = path.join(tempDir, 'local.m3u8');
    fs.writeFileSync(localPlaylist, lines.join('\n') + '\n', 'utf8');

    await waitFn();
    check();
    await runFfmpeg([
      '-y',
      '-allowed_extensions', 'ALL',
      '-protocol_whitelist', 'file,crypto,data',
      '-i', toPosix(localPlaylist),
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-movflags', '+faststart',
      toPosix(dest),
    ], ctx.ffmpegPath, ctx.signal);

    fs.rmSync(tempDir, { recursive: true, force: true });
    const size = fs.statSync(dest).size;
    onProgress(size, size);
    onPiece(segments.length, segments.length);
  }
}

module.exports = HlsDownloader;
