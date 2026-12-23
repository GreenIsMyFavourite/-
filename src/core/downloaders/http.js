'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const { probe, streamToFile } = require('../net');
const { ensureDir } = require('../utils');

function partSize(total, threads, index) {
  const chunk = Math.ceil(total / threads);
  const start = index * chunk;
  const end = Math.min(total - 1, start + chunk - 1);
  return Math.max(0, end - start + 1);
}

async function mergeParts(parts, dest) {
  const out = fs.createWriteStream(dest);
  let outError = null;
  out.on('error', (err) => { outError = err; });
  try {
    for (const part of parts) {
      if (outError) throw outError;
      const reader = fs.createReadStream(part);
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
    await finished(out);
  } catch (err) {
    out.destroy();
    try { await finished(out); } catch (_) { /* ignore */ }
    throw outError || err;
  }
  parts.forEach((part) => fs.rmSync(part, { force: true }));
}

class HttpDownloader {
  static async download(ctx) {
    const { task, settings, limiter, signal, waitFn, check, onProgress, timeoutMs } = ctx;
    const dest = task.outputPath;
    ensureDir(path.dirname(dest));
    const headers = ctx.requestHeaders || {};

    const info = await probe(task.url, { signal, timeoutMs, headers });
    const total = info.length || 0;
    onProgress(0, total);

    const threads = Math.max(1, Math.min(16, Number(settings.threadsPerTask) || 4));
    const canRange = info.ranges && total > 1024 * 1024;

    if (canRange) {
      const progress = new Array(threads).fill(0);
      const parts = [];
      for (let i = 0; i < threads; i += 1) {
        const partPath = `${dest}.part${i}`;
        parts.push(partPath);
        const expected = partSize(total, threads, i);
        let existing = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
        if (existing > expected) {
          fs.truncateSync(partPath, expected);
          existing = expected;
        }
        progress[i] = existing;
      }
      onProgress(progress.reduce((a, b) => a + b, 0), total);

      for (let i = 0; i < threads; i += 1) {
        await waitFn();
        check();
        const chunkStart = i * Math.ceil(total / threads);
        const expected = partSize(total, threads, i);
        const partPath = parts[i];
        let existing = progress[i];
        if (existing >= expected) continue;

        // eslint-disable-next-line no-loop-func
        const result = await streamToFile(task.url, partPath, {
          startOffset: chunkStart + existing,
          forceRange: true,
          rangeEnd: chunkStart + expected - 1,
          signal,
          limiter,
          waitFn,
          idleMs: timeoutMs,
          headers,
          onChunk: (localBytes) => {
            progress[i] = existing + localBytes;
            onProgress(progress.reduce((a, b) => a + b, 0), total);
          },
        });
        if (existing > 0 && !result.append) {
          throw new Error('服务器未正确响应 Range 请求，无法续传，请重试');
        }
        progress[i] = existing + result.bytes;
        onProgress(progress.reduce((a, b) => a + b, 0), total);
      }
      await mergeParts(parts, dest);
    } else {
      const partPath = `${dest}.part`;
      let existing = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
      if (total > 0 && existing > total) {
        fs.truncateSync(partPath, total);
        existing = total;
      }
      if (total > 0 && existing >= total) {
        fs.renameSync(partPath, dest);
        onProgress(total, total);
        return;
      }
      const result = await streamToFile(task.url, partPath, {
        startOffset: existing,
        signal,
        limiter,
        waitFn,
        idleMs: timeoutMs,
        headers,
        onChunk: (localBytes) => onProgress(existing + localBytes, total),
      });
      onProgress(existing + result.bytes, total);
      fs.renameSync(partPath, dest);
    }

    if (total > 0) {
      const size = fs.statSync(dest).size;
      if (size !== total) throw new Error(`文件大小校验失败：期望 ${total} 字节，实际 ${size} 字节`);
    }
    onProgress(total || fs.statSync(dest).size, total || fs.statSync(dest).size);
  }
}

module.exports = HttpDownloader;
