'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 单个日志文件上限 2 MB；超过后轮转为 .log.1（仅保留一份备份）
const MAX_LOG_BYTES = 2 * 1024 * 1024;
// 单条日志最大字符数，避免超长原文把日志和内存撑大
const MAX_MESSAGE_CHARS = 4000;
// 日志保留天数
const RETENTION_DAYS = 14;
const PREFIX = 'omnigrab-';

let logDir = '';
let stdoutBroken = false;
let currentDate = '';
let currentSize = 0;

function pruneOldLogs() {
  try {
    const now = Date.now();
    const maxAge = RETENTION_DAYS * 86400000;
    const files = fs.readdirSync(logDir).filter((name) => name.startsWith(PREFIX) && /\.log(\.\d+)?$/.test(name));
    for (const name of files) {
      const full = path.join(logDir, name);
      try {
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > maxAge) fs.rmSync(full, { force: true });
      } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
}

function init(userDataDir) {
  logDir = path.join(userDataDir, 'logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch (_) { /* ignore */ }
  currentDate = '';
  currentSize = 0;
  stdoutBroken = false;
  if (process.stdout && typeof process.stdout.on === 'function') {
    process.stdout.on('error', () => { stdoutBroken = true; });
  }
  pruneOldLogs();
}

function rotate(file) {
  const backup = `${file}.1`;
  try {
    fs.rmSync(backup, { force: true });
    fs.renameSync(file, backup);
  } catch (_) {
    // 改名失败（例如被占用）时退化为清空当前文件，保证继续写入且不再增长
    try { fs.truncateSync(file, 0); } catch (__) { /* ignore */ }
  }
}

function log(level, message) {
  const now = new Date();
  let text = String(message ?? '');
  if (text.length > MAX_MESSAGE_CHARS) text = `${text.slice(0, MAX_MESSAGE_CHARS)}…`;
  const line = `[${now.toISOString()}] [${level}] ${text}\n`;

  if (!stdoutBroken) {
    try { process.stdout.write(line); } catch (_) { stdoutBroken = true; }
  }
  if (!logDir) return;

  const date = now.toISOString().slice(0, 10);
  const file = path.join(logDir, `${PREFIX}${date}.log`);
  try {
    if (date !== currentDate) {
      currentDate = date;
      try { currentSize = fs.statSync(file).size; } catch (_) { currentSize = 0; }
    }
    const bytes = Buffer.byteLength(line, 'utf8');
    if (currentSize > 0 && currentSize + bytes > MAX_LOG_BYTES) {
      rotate(file);
      currentSize = 0;
    }
    fs.appendFileSync(file, line, 'utf8');
    currentSize += bytes;
  } catch (_) {
    // 日志写入失败不应影响下载
  }
}

module.exports = { init, log, getLogDir: () => logDir };
