'use strict';

const { sleep } = require('./utils');

// 全局令牌桶限速器：所有任务共享同一带宽预算
class RateLimiter {
  constructor(bytesPerSec = 0) {
    this.rate = Math.max(0, Number(bytesPerSec) || 0);
    this.tokens = this.rate;
    this.last = Date.now();
  }

  setRate(bytesPerSec) {
    this.rate = Math.max(0, Number(bytesPerSec) || 0);
    this.tokens = Math.min(this.tokens, this.rate);
  }

  async wait(bytes) {
    if (!this.rate || bytes <= 0) return;
    const now = Date.now();
    this.tokens = Math.min(this.rate, this.tokens + ((now - this.last) * this.rate) / 1000);
    this.last = now;
    if (this.tokens >= bytes) {
      this.tokens -= bytes;
      return;
    }
    const waitMs = ((bytes - this.tokens) / this.rate) * 1000;
    await sleep(Math.max(1, waitMs));
    this.tokens = 0;
    this.last = Date.now();
  }
}

module.exports = { RateLimiter };
