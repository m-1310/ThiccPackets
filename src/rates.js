'use strict';

const rates = (() => {
  const factors = Object.freeze({ 'KB/s': 1000, 'MB/s': 1000000, Kbps: 125, Mbps: 125000, 'KiB/s': 1024, 'MiB/s': 1048576 });
  const units = Object.freeze(Object.keys(factors));

  function normalizeLimit(input, fallback = { enabled: false, value: 0, unit: 'KiB/s' }) {
    if (input === undefined) return { ...fallback };
    const { enabled, value, unit } = input ?? {};
    if (typeof enabled !== 'boolean' || !Object.hasOwn(factors, unit) ||
        typeof value !== 'number' || !Number.isFinite(value) || value < 0 ||
        value * factors[unit] > 16_000_000_000 || (enabled && value * factors[unit] < 1)) {
      throw new Error('Choose a supported unit and a positive speed, or turn the limit off.');
    }
    return { enabled, value, unit };
  }

  function rateBytes(limit) {
    return limit?.enabled ? Math.round(limit.value * factors[limit.unit]) : 0;
  }

  function formatRate(speed, unit = 'auto-bits') {
    const selected = unit === 'auto-bits' ? (speed >= factors.Mbps ? 'Mbps' : 'Kbps')
      : Object.hasOwn(factors, unit) ? unit : 'Kbps';
    return (speed / factors[selected]).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + selected;
  }

  class SpeedMeter {
    constructor(bytes, now) {
      this.samples = [[now, bytes]];
    }

    measure(bytes, now) {
      const samples = this.samples;
      const last = samples.at(-1);
      if (now <= last[0]) return 0;
      samples.push([now, bytes]);
      while (samples.length > 2 && samples[1][0] <= now - 2000) samples.shift();
      const [firstTime, firstBytes] = samples[0];
      return Math.max(0, (bytes - firstBytes) * 1000 / (now - firstTime));
    }
  }

  return { units, normalizeLimit, rateBytes, formatRate, SpeedMeter };
})();

if (typeof module !== 'undefined') module.exports = rates;
