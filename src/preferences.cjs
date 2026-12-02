'use strict';

const path = require('node:path');
const { units, normalizeLimit, rateBytes } = require('./rates.js');

const categories = [
  ['programs', 'Programs', 'exe msi msix apk appimage pkg deb rpm dmg'],
  ['archives', 'Archives', 'zip 7z rar tar tar.gz gz bz2 xz iso'],
  ['video', 'Video', 'mp4 mkv mov webm avi m4v mpg mpeg'],
  ['music', 'Music', 'mp3 m4a flac ogg wav aac opus'],
  ['documents', 'Documents', 'pdf doc docx epub txt csv xls xlsx ppt pptx ods odt'],
  ['images', 'Images', 'png jpg jpeg webp gif avif svg tiff bmp'],
  ['other', 'Other', '']
].map(([id, label, extensions]) => ({ id, label, extensions, folder: '' }));

function defaultSettings(concurrency) {
  return {
    maxActive: concurrency, connections: 8, speedKiB: 0, retries: 2,
    speedLimit: normalizeLimit(), speedUnit: 'auto-bits', speedRefresh: 500,
    retryDelay: 1500, connectTimeout: 30000, idleTimeout: 60000,
    resumeInterrupted: true, verifyIntegrity: true, duplicate: 'ask', startPaused: false,
    notifications: true, transferDialog: true, completionDialog: true, confirmCancel: true,
    startOnLogin: false, tray: false, appearance: 'dark', autoOpen: false,
    hostLimits: '', sortFolders: false, categories: categories.map(category => ({ ...category })), queues: [],
    schedule: { enabled: false, start: '22:00', end: '06:00', days: [0, 1, 2, 3, 4, 5, 6] }
  };
}

function integer(value, name, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(name + ' must be between ' + minimum + ' and ' + maximum + '.');
  }
  return value;
}

function extensionList(input) {
  return [...new Set(String(input ?? '').toLowerCase().split(/[\s,;]+/)
    .filter(Boolean).map(value => value.replace(/^\./, '')))];
}

function hostLimits(value) {
  const limits = new Map();
  const input = String(value ?? '').trim();
  if (input.length > 4000) throw new Error('Connection exceptions are too long.');
  for (const line of input.split('\n').map(line => line.trim()).filter(Boolean)) {
    const match = /^([\w.-]+)\s*=\s*(\d+)$/i.exec(line);
    if (!match) throw new Error('Enter connection exceptions as domain=connections, one per line.');
    limits.set(match[1].toLowerCase(), integer(Number(match[2]), 'Connections', 1, 16));
  }
  return limits;
}

function normalizeSchedule(input, defaults) {
  const schedule = { ...defaults, ...input };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.end) ||
      !Array.isArray(schedule.days) || schedule.days.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
      (schedule.enabled && (!schedule.days.length || schedule.start === schedule.end))) {
    throw new Error('Choose a start time, a different stop time, and at least one scheduled day.');
  }
  return { enabled: Boolean(schedule.enabled), start: schedule.start, end: schedule.end, days: [...new Set(schedule.days)] };
}

function normalizeSettings(input, defaults = defaultSettings(3)) {
  const settings = { ...defaults, ...input };
  const schedule = normalizeSchedule(settings.schedule, defaults.schedule);
  if (!Array.isArray(settings.categories) || settings.categories.length > 40) throw new Error('Use up to 40 categories.');
  const ids = new Set();
  const normalized = settings.categories.map(category => {
    const label = String(category.label ?? '').trim();
    const folder = String(category.folder ?? '').trim();
    const extensions = extensionList(category.extensions);
    if (!/^[a-z0-9-]{1,50}$/.test(category.id) || ids.has(category.id) || !label || label.length > 40 ||
        extensions.some(extension => !/^[a-z0-9][a-z0-9.+-]{0,19}$/.test(extension)) || extensions.length > 100 ||
        (folder && !path.isAbsolute(folder))) {
      throw new Error('Check each category name, extension list, and save folder.');
    }
    ids.add(category.id);
    return { id: category.id, label, extensions: extensions.join(' '), folder };
  });
  if (!ids.has('other')) normalized.push({ ...categories.at(-1) });
  if (!Array.isArray(settings.queues) || settings.queues.length > 24) throw new Error('Use up to 24 additional queues.');
  const queueIds = new Set(['main']);
  const queues = settings.queues.map(queue => {
    const label = String(queue.label ?? '').trim();
    if (!/^[a-z0-9-]{1,50}$/.test(queue.id) || queueIds.has(queue.id) || !label || label.length > 40) {
      throw new Error('Give every queue a name of up to 40 characters.');
    }
    queueIds.add(queue.id);
    return {
      id: queue.id, label,
      maxActive: integer(queue.maxActive, 'Queue download limit', 0, 12),
      schedule: normalizeSchedule(queue.schedule, { ...defaults.schedule, enabled: false })
    };
  });
  hostLimits(settings.hostLimits);
  const legacyChanged = input?.speedKiB !== undefined &&
    (!input.speedLimit || input.speedKiB !== defaults.speedKiB && input.speedLimit === defaults.speedLimit);
  const speed = legacyChanged
    ? normalizeLimit({ enabled: settings.speedKiB > 0, value: settings.speedKiB, unit: 'KiB/s' })
    : normalizeLimit(settings.speedLimit);
  if (!(settings.speedUnit === 'auto-bits' || units.includes(settings.speedUnit)) || !['ask', 'skip', 'allow'].includes(settings.duplicate) ||
      !['dark', 'light', 'system'].includes(settings.appearance)) throw new Error('Choose valid download and appearance options.');
  return {
    maxActive: integer(settings.maxActive, 'Simultaneous downloads', 1, 12),
    connections: integer(settings.connections, 'Connections per file', 1, 16),
    speedKiB: rateBytes(speed) / 1024,
    speedLimit: speed, speedUnit: settings.speedUnit,
    speedRefresh: integer(settings.speedRefresh, 'Speed refresh (ms)', 250, 5000),
    retryDelay: integer(settings.retryDelay, 'Retry interval (ms)', 250, 120000),
    connectTimeout: integer(settings.connectTimeout, 'Connection timeout (ms)', 1000, 300000),
    idleTimeout: integer(settings.idleTimeout, 'Download idle timeout (ms)', 1000, 600000),
    resumeInterrupted: Boolean(settings.resumeInterrupted), verifyIntegrity: Boolean(settings.verifyIntegrity),
    duplicate: settings.duplicate, startPaused: Boolean(settings.startPaused),
    notifications: Boolean(settings.notifications), confirmCancel: Boolean(settings.confirmCancel),
    transferDialog: Boolean(settings.transferDialog), completionDialog: Boolean(settings.completionDialog),
    startOnLogin: Boolean(settings.startOnLogin), tray: Boolean(settings.tray), appearance: settings.appearance,
    autoOpen: Boolean(settings.autoOpen),
    retries: integer(settings.retries, 'Automatic retries', 0, 10),
    sortFolders: Boolean(settings.sortFolders),
    hostLimits: String(settings.hostLimits ?? ''),
    categories: normalized,
    queues,
    schedule
  };
}

function matchCategory(name, input) {
  const lower = name.toLowerCase();
  return input.find(category => category.id !== 'other' &&
    extensionList(category.extensions).some(extension => lower.endsWith('.' + extension)))?.id || 'other';
}

function scheduleOpen(schedule, now = new Date()) {
  if (!schedule.enabled) return true;
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const time = hours + ':' + minutes;
  const day = now.getDay();
  if (schedule.start < schedule.end) return schedule.days.includes(day) && time >= schedule.start && time < schedule.end;
  return (schedule.days.includes(day) && time >= schedule.start) ||
    (schedule.days.includes((day + 6) % 7) && time < schedule.end);
}

module.exports = { defaultSettings, normalizeSettings, matchCategory, scheduleOpen, hostLimits };
