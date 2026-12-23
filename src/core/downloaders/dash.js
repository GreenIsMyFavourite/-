'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { XMLParser } = require('fast-xml-parser');
const { fetchText, fetchBuffer } = require('../net');
const { ensureDir, resolveUrl, toPosix, runFfmpeg } = require('../utils');

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  parseAttributeValue: true,
  trimValues: true,
});
// 单个 MPD/m3u8 允许的最大分片数，防止异常播放列表把内存撑爆
const MAX_SEGMENTS = 200000;

function toArray(value) {
  if (value === undefined || value === null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return String(value['#text'] || '');
  return String(value);
}

function fillTemplate(template, vars) {
  return String(template)
    .replace(/\$(Number|Time|Bandwidth|RepresentationID)(?:%0(\d+)[di])?\$/g, (_, key, pad) => {
      let value = String(vars[key] ?? '');
      if (pad) value = value.padStart(Number(pad), '0');
      return value;
    })
    .replace(/\$\$/g, '$');
}

function parseIsoDuration(value) {
  if (!value) return 0;
  const match = String(value).match(/PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?/);
  if (!match) return 0;
  return (Number(match[1]) || 0) * 3600 + (Number(match[2]) || 0) * 60 + (Number(match[3]) || 0);
}

function chainBaseUrl(levels, startUrl) {
  let current = startUrl;
  for (const level of levels) {
    for (const node of toArray(level && level.BaseURL)) {
      current = resolveUrl(current, textOf(node));
    }
  }
  return current;
}

function collectRepresentations(mpd, mpdUrl) {
  const periods = toArray(mpd.Period);
  const period = periods[0] || {};
  const adaptationSets = toArray(period.AdaptationSet || mpd.AdaptationSet);
  const result = [];

  for (const set of adaptationSets) {
    for (const rep of toArray(set.Representation)) {
      const base = chainBaseUrl([mpd, period, set], mpdUrl);
      const repBase = toArray(rep.BaseURL).reduce((acc, node) => resolveUrl(acc, textOf(node)), base);
      const template = {
        ...(mpd.SegmentTemplate || {}),
        ...(period.SegmentTemplate || {}),
        ...(set.SegmentTemplate || {}),
        ...(rep.SegmentTemplate || {}),
      };
      const list = {
        ...(mpd.SegmentList || {}),
        ...(period.SegmentList || {}),
        ...(set.SegmentList || {}),
        ...(rep.SegmentList || {}),
      };
      result.push({
        set,
        rep,
        base: repBase,
        template,
        list,
        mime: String(set['@_mimeType'] || rep['@_mimeType'] || ''),
        bandwidth: Number(rep['@_bandwidth']) || 0,
        id: String(rep['@_id'] ?? ''),
        codecs: String(rep['@_codecs'] || set['@_codecs'] || ''),
      });
    }
  }
  return result;
}

function buildTimeline(template, startNumber) {
  const timeline = template.SegmentTimeline || {};
  const entries = toArray(timeline.S);
  if (!entries.length) return null;
  const items = [];
  let current = Number(entries[0]['@_t']) || 0;
  let sequence = startNumber;
  for (const item of entries) {
    if (item['@_t'] !== undefined) current = Number(item['@_t']) || 0;
    const duration = Number(item['@_d']) || 0;
    const repeat = Number(item['@_r']);
    const count = Number.isFinite(repeat) && repeat >= 0 ? repeat + 1 : 1;
    if (items.length + count > MAX_SEGMENTS) {
      throw new Error(`分片数量过多（超过 ${MAX_SEGMENTS}），已停止解析`);
    }
    for (let i = 0; i < count; i += 1) {
      items.push({ Time: current, Number: sequence });
      sequence += 1;
      current += duration;
    }
  }
  return items;
}

function buildSegmentUrls(item, mpd) {
  const { template, list, base, rep, bandwidth, id } = item;
  const vars = { RepresentationID: id, Bandwidth: bandwidth };

  if (Object.keys(list).length) {
    const init = toArray(list.Initialization).map((node) => resolveUrl(base, textOf(node)));
    const media = toArray(list.SegmentURL).map((node) => resolveUrl(base, textOf(node['@_media'] || node.media || '')));
    return { init, media };
  }

  if (template && template['@_media']) {
    const timescale = Number(template['@_timescale']) || 1;
    const segDuration = Number(template['@_duration']) || 0;
    const start = Number(template['@_startNumber']) || 1;
    const timeline = buildTimeline(template, start);
    const totalSeconds = parseIsoDuration(mpd['@_mediaPresentationDuration']) || parseIsoDuration(mpd.Period && mpd.Period['@_duration']);
    let numbers = [];
    if (timeline) {
      numbers = timeline;
    } else if (segDuration > 0 && totalSeconds > 0) {
      const count = Math.ceil((totalSeconds * timescale) / segDuration);
      if (count > MAX_SEGMENTS) {
        throw new Error(`分片数量过多（${count}，超过 ${MAX_SEGMENTS}），已停止解析`);
      }
      numbers = Array.from({ length: count }, (_, i) => ({ Number: start + i, Time: start * segDuration + i * segDuration }));
    } else {
      throw new Error('MPD 缺少 SegmentTimeline 或 duration，无法确定分片数量');
    }
    const media = numbers.map((varsPart) => resolveUrl(base, fillTemplate(template['@_media'], { ...vars, ...varsPart })));
    const init = template['@_initialization']
      ? [resolveUrl(base, fillTemplate(template['@_initialization'], { ...vars, Number: (numbers[0] && numbers[0].Number) || 1, Time: (numbers[0] && numbers[0].Time) || 0 }))]
      : [];
    return { init, media };
  }

  // 单文件表示
  return { init: [], media: [base] };
}

function chooseRepresentations(reps, preferredIndex) {
  if (preferredIndex >= 0 && reps[preferredIndex]) return [reps[preferredIndex]];
  const videos = reps.filter((item) => item.mime.startsWith('video/'));
  const audios = reps.filter((item) => item.mime.startsWith('audio/'));
  const best = (list) => list.reduce((a, b) => (!a || b.bandwidth > a.bandwidth ? b : a), null);
  const chosen = [];
  const video = best(videos);
  const audio = best(audios);
  if (video) chosen.push(video);
  if (audio) chosen.push(audio);
  if (!chosen.length) {
    const only = best(reps);
    if (only) chosen.push(only);
  }
  return chosen;
}

async function fetchPart(url, ctx) {
  return fetchBuffer(url, {
    headers: ctx.requestHeaders || {},
    signal: ctx.signal,
    timeoutMs: Math.max(ctx.timeoutMs * 10, 120000),
    limiter: ctx.limiter,
  });
}

async function downloadRepresentation(item, mpd, ctx, tempDir, tag, progress) {
  const { init, media } = buildSegmentUrls(item, mpd);
  if (!media.length) throw new Error(`表示 ${item.id || tag} 没有可下载的分片`);
  const urls = [...init, ...media];
  const files = urls.map((_, index) => path.join(tempDir, `${tag}_${String(index).padStart(5, '0')}.m4s`));

  let cursor = 0;
  const worker = async () => {
    while (cursor < urls.length && !ctx.signal.aborted) {
      const index = cursor;
      cursor += 1;
      await ctx.waitFn();
      ctx.check();
      const file = files[index];
      if (fs.existsSync(file) && fs.statSync(file).size > 0) {
        progress.done += 1;
      } else {
        const buf = await fetchPart(urls[index], ctx);
        fs.writeFileSync(file, buf);
        progress.done += 1;
      }
      ctx.onPiece(progress.done, progress.total);
      ctx.onProgress(progress.done, progress.total);
    }
  };
  const threads = Math.max(1, Math.min(16, Number(ctx.settings.threadsPerTask) || 4));
  await Promise.all(Array.from({ length: Math.min(threads, urls.length) }, worker));
  ctx.check();

  const merged = path.join(tempDir, `${tag}.mp4`);
  const out = fs.createWriteStream(merged);
  let outError = null;
  out.on('error', (err) => { outError = err; });
  try {
    for (const file of files) {
      if (outError) throw outError;
      const reader = fs.createReadStream(file);
      try {
        for await (const chunk of reader) {
          if (outError) throw outError;
          if (!out.write(chunk)) await new Promise((resolve, reject) => {
            const onDrain = () => { out.removeListener('error', onError); resolve(); };
            const onError = (err) => { out.removeListener('drain', onDrain); reject(err); };
            out.once('drain', onDrain);
            out.once('error', onError);
          });
        }
      } finally {
        reader.destroy();
      }
    }
    if (outError) throw outError;
    out.end();
    await require('node:stream/promises').finished(out);
  } catch (err) {
    out.destroy();
    try { await require('node:stream/promises').finished(out); } catch (_) { /* ignore */ }
    throw outError || err;
  }
  return merged;
}

class DashDownloader {
  static async download(ctx) {
    const { task } = ctx;
    const dest = task.outputPath;
    ensureDir(path.dirname(dest));
    const xml = await fetchText(task.url, { signal: ctx.signal, timeoutMs: ctx.timeoutMs, headers: ctx.requestHeaders });
    const doc = parser.parse(xml);
    const mpd = doc.MPD || doc;
    const reps = collectRepresentations(mpd, task.url);
    if (!reps.length) throw new Error('MPD 中没有找到 Representation');
    const chosen = chooseRepresentations(reps, Number(task.variantIndex));
    if (ctx.onVariant) ctx.onVariant(chosen.map((item) => ({ id: item.id, bandwidth: item.bandwidth, mime: item.mime })));

    const totalSegments = chosen.reduce((sum, item) => {
      const { init, media } = buildSegmentUrls(item, mpd);
      return sum + init.length + media.length;
    }, 0);
    const progress = { done: 0, total: totalSegments };
    ctx.onPiece(0, totalSegments);
    ctx.onProgress(0, totalSegments);

    const tempDir = `${dest}.dash`;
    ensureDir(tempDir);
    const mergedFiles = [];
    for (let i = 0; i < chosen.length; i += 1) {
      const tag = chosen[i].mime.startsWith('audio/') ? 'audio' : 'video';
      // eslint-disable-next-line no-await-in-loop
      mergedFiles.push(await downloadRepresentation(chosen[i], mpd, ctx, tempDir, tag, progress));
    }

    await ctx.waitFn();
    ctx.check();
    if (mergedFiles.length >= 2) {
      const args = ['-y'];
      mergedFiles.forEach((file) => args.push('-i', toPosix(file)));
      args.push('-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', toPosix(dest));
      await runFfmpeg(args, ctx.ffmpegPath, ctx.signal);
    } else {
      await runFfmpeg(['-y', '-i', toPosix(mergedFiles[0]), '-c', 'copy', '-movflags', '+faststart', toPosix(dest)], ctx.ffmpegPath, ctx.signal);
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
    const size = fs.statSync(dest).size;
    ctx.onProgress(size, size);
    ctx.onPiece(totalSegments, totalSegments);
  }
}

module.exports = DashDownloader;
