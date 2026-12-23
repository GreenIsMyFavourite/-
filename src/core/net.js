'use strict';

const fs = require('node:fs');
const { finished } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { CancelError, writeChunk } = require('./utils');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 OmniGrab/2.3';

function headers(extra) {
  return { 'User-Agent': UA, Accept: '*/*', ...(extra || {}) };
}

function abortable(signal, timeoutMs) {
  const ac = new AbortController();
  const relay = () => ac.abort(signal.reason || new CancelError());
  if (signal) {
    if (signal.aborted) relay();
    else signal.addEventListener('abort', relay, { once: true });
  }
  const timer = timeoutMs ? setTimeout(() => ac.abort(new Error('请求超时')), timeoutMs) : null;
  return {
    signal: ac.signal,
    cleanup() {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', relay);
    },
  };
}

// 读取响应体并设置上限，防止异常/超大响应占满内存
async function readBody(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (_) { /* ignore */ }
        throw new Error('响应内容过大，已停止读取');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch (_) { /* ignore */ }
  }
  return chunks.length ? Buffer.concat(chunks, total) : Buffer.alloc(0);
}

const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const MAX_BUFFER_BYTES = 512 * 1024 * 1024;

async function fetchText(url, opts = {}) {
  const ctl = abortable(opts.signal, opts.timeoutMs || 30000);
  try {
    const res = await fetch(url, {
      headers: headers(opts.headers),
      redirect: 'follow',
      signal: ctl.signal,
    });
    if (!res.ok) {
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      throw new Error(`HTTP ${res.status} ${res.statusText} · ${url}`);
    }
    const buf = await readBody(res, opts.maxBytes || MAX_TEXT_BYTES);
    return buf.toString('utf8');
  } finally {
    ctl.cleanup();
  }
}

async function fetchBuffer(url, opts = {}) {
  const ctl = abortable(opts.signal, opts.timeoutMs || 30000);
  try {
    const res = await fetch(url, {
      headers: headers(opts.headers),
      redirect: 'follow',
      signal: ctl.signal,
    });
    if (!res.ok) {
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      throw new Error(`HTTP ${res.status} ${res.statusText} · ${url}`);
    }
    const buf = await readBody(res, opts.maxBytes || MAX_BUFFER_BYTES);
    if (opts.limiter) await opts.limiter.wait(buf.length);
    return buf;
  } finally {
    ctl.cleanup();
  }
}

// 用 Range: bytes=0-0 探测服务器是否真正支持分片续传（有些 CDN 不在 HEAD 中返回 Accept-Ranges）
async function probeRange(url, opts = {}) {
  const ctl = abortable(opts.signal, opts.timeoutMs || 15000);
  try {
    const res = await fetch(url, {
      headers: headers({ ...(opts.headers || {}), Range: 'bytes=0-0' }),
      redirect: 'follow',
      signal: ctl.signal,
    });
    const range = res.headers.get('content-range') || '';
    const match = range.match(/bytes\s+0-0\/(\d+)/i);
    const result = {
      length: match ? Number(match[1]) : (Number(res.headers.get('content-length')) || 0),
      ranges: res.status === 206,
      type: res.headers.get('content-type') || '',
      disposition: res.headers.get('content-disposition') || '',
      finalUrl: res.url || url,
    };
    try { await res.body?.cancel(); } catch (_) { /* ignore */ }
    return result;
  } finally {
    ctl.cleanup();
  }
}

async function probe(url, opts = {}) {
  try {
    const ctl = abortable(opts.signal, opts.timeoutMs || 15000);
    let res;
    try {
      res = await fetch(url, { method: 'HEAD', headers: headers(opts.headers), redirect: 'follow', signal: ctl.signal });
    } finally {
      ctl.cleanup();
    }
    if (res.ok) {
      const info = {
        length: Number(res.headers.get('content-length')) || 0,
        ranges: /bytes/i.test(res.headers.get('accept-ranges') || ''),
        type: res.headers.get('content-type') || '',
        disposition: res.headers.get('content-disposition') || '',
        finalUrl: res.url || url,
      };
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      if (info.ranges) return info;
      // HEAD 未声明支持 Range 时补测一次：部分 CDN 实际能返回 206 分片，只是不发送 Accept-Ranges
      try {
        const viaRange = await probeRange(url, opts);
        if (viaRange.ranges) {
          return {
            ...info,
            length: info.length || viaRange.length,
            type: info.type || viaRange.type,
            disposition: info.disposition || viaRange.disposition,
            finalUrl: viaRange.finalUrl || info.finalUrl,
            ranges: true,
          };
        }
      } catch (_) { /* 补测失败按不支持分片处理 */ }
      return info;
    }
    try { await res.body?.cancel(); } catch (_) { /* ignore */ }
  } catch (_) { /* 降级到带 Range 的 GET */ }

  return probeRange(url, opts);
}

async function openStream(url, opts = {}) {
  const ac = new AbortController();
  const relay = () => ac.abort(opts.signal?.reason || new CancelError());
  if (opts.signal) {
    if (opts.signal.aborted) relay();
    else opts.signal.addEventListener('abort', relay, { once: true });
  }
  const idleMs = opts.idleMs || 45000;
  let timer = setTimeout(() => ac.abort(new Error('连接空闲超时')), idleMs);
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ac.abort(new Error('连接空闲超时')), idleMs);
  };
  const cleanup = () => {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', relay);
  };

  try {
    const res = await fetch(url, {
      headers: headers(opts.headers),
      redirect: 'follow',
      signal: ac.signal,
    });
    if (!res.ok) {
      try { await res.body?.cancel(); } catch (_) { /* ignore */ }
      throw new Error(`HTTP ${res.status} ${res.statusText} · ${url}`);
    }
    if (!res.body) throw new Error('响应不包含数据流');
    const stream = Readable.fromWeb(res.body);
    stream.on('data', reset);
    stream.once('end', cleanup);
    stream.once('close', cleanup);
    stream.once('error', cleanup);
    return { res, stream, abort: () => ac.abort(), cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

// 将 URL 数据流写入文件；支持断点续传、限速与暂停检查点
async function streamToFile(url, dest, opts = {}) {
  const requestHeaders = { ...(opts.headers || {}) };
  const startOffset = Math.max(0, Number(opts.startOffset) || 0);
  if (opts.forceRange || startOffset > 0) {
    const end = Number.isFinite(opts.rangeEnd) ? `-${opts.rangeEnd}` : '-';
    requestHeaders.Range = `bytes=${startOffset}${end}`;
  }

  const { res, stream, cleanup } = await openStream(url, { ...opts, headers: requestHeaders });
  if (opts.forceRange && res.status !== 206) {
    try { await res.body?.cancel(); } catch (_) { /* ignore */ }
    cleanup();
    throw new Error('服务器不支持 Range 请求，无法分片下载');
  }
  const append = startOffset > 0 && res.status === 206;
  const out = fs.createWriteStream(dest, { flags: append ? 'a' : 'w' });
  let bytes = 0;
  let outError = null;
  out.on('error', (err) => { outError = err; });

  try {
    for await (const chunk of stream) {
      if (outError) throw outError;
      if (opts.waitFn) await opts.waitFn();
      if (opts.signal?.aborted) throw new CancelError();
      if (opts.limiter) await opts.limiter.wait(chunk.length);
      await writeChunk(out, chunk);
      bytes += chunk.length;
      if (opts.onChunk) opts.onChunk(bytes, chunk.length);
    }
    if (outError) throw outError;
    out.end();
    await finished(out);
    return { bytes, append };
  } catch (err) {
    try { stream.destroy(); } catch (_) { /* ignore */ }
    out.destroy();
    try { await finished(out); } catch (_) { /* ignore */ }
    throw outError || err;
  } finally {
    cleanup();
  }
}

module.exports = { fetchText, fetchBuffer, probe, openStream, streamToFile, headers };
