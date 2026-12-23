'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 改名前的应用数据目录名（package.json 的 name / productName）
const LEGACY_DIR_NAME = 'stream-saver';

// 只迁移用户数据，不迁移缓存与嗅探窗口的登录态（Partitions）等可重建内容
const MIGRATE_ENTRIES = ['settings.json', 'tasks.json', 'history.json', 'logs', 'bin', 'yt-dlp-plugins'];
const MARKER_FILES = ['settings.json', 'tasks.json', 'history.json'];

/**
 * 把旧版应用数据目录迁移到新版目录。
 * 仅在「新目录还没有任何数据文件」且「旧目录存在」时执行，且不会覆盖新目录已有内容。
 */
function migrateLegacyUserData({ appDataDir, newDir, log } = {}) {
  try {
    if (!appDataDir || !newDir) return { migrated: false, reason: 'invalid' };
    const oldDir = path.join(appDataDir, LEGACY_DIR_NAME);
    if (path.resolve(newDir).toLowerCase() === path.resolve(oldDir).toLowerCase()) {
      return { migrated: false, reason: 'same-dir' };
    }
    if (!fs.existsSync(oldDir)) return { migrated: false, reason: 'no-legacy' };
    if (MARKER_FILES.some((file) => fs.existsSync(path.join(newDir, file)))) {
      return { migrated: false, reason: 'already-initialized' };
    }
    fs.mkdirSync(newDir, { recursive: true });
    const copied = [];
    for (const entry of MIGRATE_ENTRIES) {
      const src = path.join(oldDir, entry);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(newDir, entry);
      if (fs.existsSync(dest)) continue;
      fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: false });
      copied.push(entry);
    }
    return { migrated: copied.length > 0, copied, oldDir, newDir };
  } catch (err) {
    if (typeof log === 'function') log(err.message);
    return { migrated: false, reason: 'error', error: err.message };
  }
}

module.exports = { migrateLegacyUserData, LEGACY_DIR_NAME, MIGRATE_ENTRIES };
