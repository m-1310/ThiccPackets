'use strict';

const quantum = 16 * 1024;

class Bandwidth {
  rate = 0;
  credit = 0;
  last = performance.now();
  waiting = new Map();
  timer = null;

  set(kib) {
    this.setBytes(kib * 1024);
  }

  setBytes(rate) {
    if (this.rate === rate) return;
    this.rate = rate;
    this.credit = 0;
    this.last = performance.now();
    this.drain();
  }

  async take(bytes, signal, key = '') {
    let remaining = bytes;
    while (remaining > 0 && this.rate) {
      signal.throwIfAborted();
      const amount = Math.min(remaining, quantum);
      await new Promise((resolve, reject) => {
        const request = {
          remaining: amount, resolve, reject, signal,
          abort: () => {
            const group = this.waiting.get(key);
            const position = group?.indexOf(request) ?? -1;
            if (position >= 0) group.splice(position, 1);
            if (group?.length === 0) this.waiting.delete(key);
            reject(signal.reason);
            this.drain();
          }
        };
        const group = this.waiting.get(key) ?? [];
        group.push(request);
        this.waiting.set(key, group);
        signal.addEventListener('abort', request.abort, { once: true });
        this.drain();
      });
      remaining -= amount;
    }
  }

  drain() {
    clearTimeout(this.timer);
    this.timer = null;
    const now = performance.now();
    // Delayed timer wakeups can earn more than one quantum. Preserve a short
    // window of credit so coarse timers don't reduce steady-state throughput.
    const burst = Math.max(quantum, this.rate / 16);
    this.credit = Math.min(burst, this.credit + (now - this.last) * this.rate / 1000);
    this.last = now;
    while (this.waiting.size) {
      const [key, group] = this.waiting.entries().next().value;
      const first = group[0];
      const spent = Math.min(first.remaining, this.credit);
      first.remaining -= spent;
      this.credit -= spent;
      if (first.remaining > 0 && this.rate) {
        const delay = Math.min(75, Math.max(4, first.remaining * 1000 / this.rate));
        this.timer = setTimeout(() => this.drain(), delay);
        return;
      }
      group.shift();
      this.waiting.delete(key);
      if (group.length) this.waiting.set(key, group);
      first.signal.removeEventListener('abort', first.abort);
      first.resolve();
    }
  }
}

module.exports = { Bandwidth };
