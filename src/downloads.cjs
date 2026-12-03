'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { defaultSettings, normalizeSettings, matchCategory, scheduleOpen, hostLimits } = require('./preferences.cjs');
const { Bandwidth } = require('./bandwidth.cjs');
const { normalizeLimit, rateBytes, SpeedMeter } = require('./rates.js');
const { sha256Value, fileHash, describeResource, compatibleResource, openResponse, responseChunks } = require('./verification.cjs');
const { driveFileURL, sameDriveFile } = require('./drive.cjs');

function downloadURL(input) {
  if (typeof input !== 'string' || input.length > 8000) throw new Error('Enter a valid download link.');
  let url;
  try { url = new URL(input.trim()); } catch { throw new Error('Enter a valid download link.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use an HTTP or HTTPS link without embedded credentials.');
  }
  url.hash = '';
  return url;
}

function safeFilename(name) {
  let clean = String(name).replace(/[<>:"/\\|?*\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '_')
    .trim().replace(/^[. ]+|[. ]+$/g, '');
  if (!clean) return 'download';
  if (/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(clean)) clean = '_' + clean;
  if (Buffer.byteLength(clean) <= 210) return clean;
  const ext = path.extname(clean);
  const suffix = Buffer.byteLength(ext) <= 24 ? ext : '';
  let shortened = '';
  for (const character of clean.slice(0, suffix ? -suffix.length : undefined)) {
    if (Buffer.byteLength(shortened + character + suffix) > 210) break;
    shortened += character;
  }
  return shortened + suffix;
}

function filename(url, disposition = '') {
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(disposition);
  if (extended) {
    try { return safeFilename(decodeURIComponent(extended[1].trim())); } catch {}
  }
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(disposition);
  if (plain) return safeFilename((plain[1] ?? plain[2]).replace(/\\(["\\])/g, '$1'));
  const segment = url.pathname.split('/').filter(Boolean).at(-1) ?? 'download';
  try { return safeFilename(decodeURIComponent(segment)); } catch { return safeFilename(segment); }
}

function sizeOf(file) {
  try { return fs.statSync(file).size; } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

function fileExists(file) {
  try { fs.lstatSync(file); return true; } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function headerLength(value) {
  if (!/^\d+$/.test(value ?? '')) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : null;
}

function validator(headers) {
  const etag = headers.get('etag');
  if (etag?.startsWith('"') && etag.endsWith('"')) return etag;
  const modified = headers.get('last-modified');
  return modified && Number.isFinite(Date.parse(modified)) ? modified : null;
}

function contentRange(response) {
  if (response.status !== 206 || !identityEncoding(response)) return null;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
  if (!match) return null;
  const [start, end, total] = match.slice(1).map(Number);
  return [start, end, total].every(Number.isSafeInteger) && start <= end && end < total ? { start, end, total } : null;
}

function resumeLength(response, offset) {
  const range = contentRange(response);
  return range && range.start === offset && range.end + 1 === range.total ? range.total : null;
}

function identityEncoding(response) {
  const encoding = response.headers.get('content-encoding');
  return !encoding || encoding.toLowerCase() === 'identity';
}

function strongETag(headers) {
  const tag = headers.get('etag');
  return /^"[^"]*"$/.test(tag ?? '') ? tag : null;
}

function sameResource(job, response) {
  return response.url === job.resource;
}

function dismiss(response) {
  return response?.body && !response.body.locked ? response.body.cancel().catch(() => {}) : Promise.resolve();
}

function httpError(response) {
  const expired = [401, 403, 410].includes(response.status);
  const error = new Error('Server returned HTTP ' + response.status + '.' + (expired ? ' Check or replace the download link.' : ''));
  error.retryable = [408, 425, 429].includes(response.status) || response.status >= 500;
  return error;
}

function segmentFile(job, index) {
  return job.part + '.' + index;
}

function receivedBytes(job) {
  if (!job.segments || job.ready) return sizeOf(job.part);
  return job.segments.reduce((sum, part, index) => sum + Math.min(sizeOf(segmentFile(job, index)), part.end - part.start + 1), 0);
}

class UnsupportedRange extends Error {}

function blockedResume(job, reason, issue = 'verification') {
  job.resumeBlocked = true;
  job.resumeIssue = issue;
  return new Error(reason + ' The partial file was kept.');
}

function resumeSupport(job, verifyIntegrity) {
  if (['completed', 'cancelled'].includes(job.status) || !job.metadata) return null;
  if (job.resumeIssue === 'website-range' || job.metadata.rangeSupport === 'unsupported') return 'unsupported';
  if (!job.validator && !job.expectedSha256 && !job.resumeIntegrity && !(verifyIntegrity && job.metadata.sha256)) return 'unverifiable';
  if (job.resumeBlocked) return 'blocked';
  if (job.metadata.resumable || job.metadata.rangeSupport === 'verified') return 'verified';
  return job.metadata.rangeSupport === 'advertised' ? 'advertised' : 'unknown';
}

function ensureDirectory(directory, verifyWrites = false) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('Choose a valid save location.');
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.W_OK);
    if (verifyWrites) {
      const marker = path.join(directory, '.thiccpackets-write-' + randomUUID());
      fs.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
      fs.unlinkSync(marker);
    }
  } catch {
    throw new Error('The save location is unavailable or does not allow writing. Choose another folder.');
  }
}

class DownloadManager extends EventEmitter {
  constructor({ database, directory, concurrency = 3, fetcher = fetch, protector, drive }) {
    super();
    this.database = database;
    this.directory = directory;
    this.fetcher = fetcher;
    this.protector = protector;
    this.drive = drive;
    this.settings = defaultSettings(concurrency);
    this.bandwidth = new Bandwidth();
    this.queuePaused = false;
    this.pausedQueues = new Set();
    this.jobs = [];
    this.running = new Map();
    this.browserDownloads = new Map();
    this.replacements = new Map();
    this.stopping = false;
    fs.mkdirSync(path.dirname(database), { recursive: true });
    this.restore();
    this.bandwidth.setBytes(rateBytes(this.settings.speedLimit));
    this.updateScheduleClock();
    queueMicrotask(() => this.pump());
  }

  restore() {
    if (!fileExists(this.database)) return;
    const saved = JSON.parse(fs.readFileSync(this.database, 'utf8'));
    if (!Array.isArray(saved.jobs)) throw new Error('The transfer database has an invalid format.');
    this.jobs = saved.jobs;
    this.directory = saved.directory || this.directory;
    this.settings = normalizeSettings(saved.settings, this.settings);
    this.queuePaused = Boolean(saved.queuePaused);
    this.pausedQueues = new Set(saved.pausedQueues || []);
    for (const job of this.jobs) {
      job.speed = 0;
      job.retryAt = 0;
      job.root ??= job.directory;
      const validId = typeof job.id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(job.id);
      if (!validId || typeof job.root !== 'string' || !path.isAbsolute(job.root)) {
        throw new Error('A transfer has an invalid storage location.');
      }
      job.part = path.join(job.root, '.thiccpackets-' + job.id + '.part');
      if (job.driveCipher) {
        try { job.drive = JSON.parse(this.protector?.decrypt(job.driveCipher)); } catch { job.drive = null; }
        delete job.driveCipher;
      }
      for (const key of ['url', 'resource']) {
        if (job[key + 'Cipher']) {
          try { job[key] = this.protector?.decrypt(job[key + 'Cipher']) ?? null; } catch { job[key] = null; }
        }
        delete job[key + 'Cipher'];
      }
      if (job.drive && !job.url) job.url = driveFileURL(job.drive.id);
      for (const key of ['url', 'resource']) {
        if (!job[key]) continue;
        try { job[key] = downloadURL(job[key]).href; } catch { job[key] = null; }
      }
      job.phase = null;
      job.category ??= matchCategory(job.name, this.settings.categories);
      job.automaticCategory ??= true;
      job.priority ??= 0;
      job.queueId ??= 'main';
      if (!this.queueConfig(job.queueId)) job.queueId = 'main';
      if (job.status === 'completed') {
        this.removePartsSync(job);
        continue;
      }
      if (job.status === 'cancelled') {
        this.removePartsSync(job);
        continue;
      }
      if (job.driveSource && !job.drive) {
        job.url = null;
        job.status = 'paused';
        job.error = 'The Drive connection could not be loaded. Saved bytes were kept.';
      }
      if (job.browserId) {
        if (['downloading', 'paused'].includes(job.status)) {
          job.status = 'paused';
          job.error = 'Open the original download in the browser to reconnect.';
        }
        continue;
      }
      if (job.finalizing && job.output && fileExists(job.part) && fileExists(job.output)) {
        const part = fs.statSync(job.part, { bigint: true });
        const output = fs.statSync(job.output, { bigint: true });
        if (part.ino && part.ino === output.ino && part.dev === output.dev) {
          job.status = 'completed';
          job.finalizing = false;
          this.removePartsSync(job);
          continue;
        }
      }
      if (job.status === 'downloading') job.status = this.settings.resumeInterrupted && job.url ? 'queued' : 'paused';
      if (!job.url) {
        job.status = 'paused';
        job.error = job.driveSource ? 'The Drive connection could not be loaded. Saved bytes were kept.'
          : 'The saved link is unavailable. Check a replacement link before resuming.';
      }
      job.finalizing = false;
      job.output = null;
      job.received = receivedBytes(job);
      job.segments?.forEach((part, index) => {
        part.received = Math.min(sizeOf(segmentFile(job, index)), part.end - part.start + 1);
      });
    }
    this.save();
  }

  save() {
    const staged = this.database + '.tmp';
    const jobs = this.protector ? this.jobs.map(job => {
      const record = { ...job };
      if (job.drive) {
        delete record.drive;
        record.driveCipher = this.protector.encrypt(JSON.stringify(job.drive)) ?? null;
      }
      for (const key of ['url', 'resource']) {
        delete record[key];
        if (job[key]) record[key + 'Cipher'] = this.protector.encrypt(job[key]) ?? null;
      }
      if (record.error) record.error = record.error.replace(/https?:\/\/\S+/gi, '[download link]');
      return record;
    }) : this.jobs;
    fs.writeFileSync(staged, JSON.stringify({
      directory: this.directory, settings: this.settings, queuePaused: this.queuePaused,
      pausedQueues: [...this.pausedQueues], jobs
    }), { mode: 0o600 });
    fs.renameSync(staged, this.database);
  }

  list() {
    return {
      directory: this.directory,
      settings: this.settings,
      queuePaused: this.queuePaused,
      queues: this.queueStates(),
      jobs: this.jobs.map(job => this.describeJob(job))
    };
  }

  describeJob(job) {
    const { id, name, host, status, total, received, speed, error, output, category, directory, retryAt,
      addedAt, url, priority, segmentCount, queueId, phase, speedLimit, expectedSha256, verifiedSha256, resumeBlocked } = job;
    const parts = this.running.get(id)?.progress;
    const segments = job.segments?.map((part, index) => ({
      length: part.end - part.start + 1, received: parts?.[index] ?? part.received ?? 0
    }));
    return { id, name, host, status, total, received, speed, error, output, category, directory, retryAt,
      addedAt, url, priority, segmentCount, segments, queueId, phase, speedLimit, expectedSha256, verifiedSha256, resumeBlocked,
      browser: Boolean(job.browserId), browserConnected: this.browserDownloads.has(id), browserCanResume: Boolean(job.browserCanResume),
      drive: Boolean(job.driveSource),
      resumeSupport: job.browserId ? job.browserResumeUnsupported ? 'unsupported' : null
        : resumeSupport(job, this.settings.verifyIntegrity) };
  }

  changed(persist = true) {
    if (persist) this.save();
    this.emit('change', this.list());
  }

  setDirectory(directory) {
    ensureDirectory(directory, true);
    this.directory = directory;
    this.changed();
  }

  configure(input, directory = this.directory) {
    const settings = normalizeSettings(input, this.settings);
    if (directory !== this.directory) ensureDirectory(directory, true);
    this.directory = directory;
    this.settings = settings;
    for (const job of this.jobs) {
      if (!this.queueConfig(job.queueId)) job.queueId = 'main';
    }
    for (const id of this.pausedQueues) {
      if (!this.queueConfig(id)) this.pausedQueues.delete(id);
    }
    this.bandwidth.setBytes(rateBytes(settings.speedLimit));
    this.updateScheduleClock();
    this.changed();
    this.tick();
  }

  folderFor(job) {
    const category = this.settings.categories.find(item => item.id === job.category);
    return category?.folder || (this.settings.sortFolders && category
      ? path.join(job.root, safeFilename(category.label)) : job.root);
  }

  removePartsSync(job) {
    const files = [job.part, ...Array.from({ length: job.segments?.length || 0 }, (_, index) => segmentFile(job, index))];
    for (const file of files) fs.rmSync(file, { force: true });
    job.segments = null;
  }

  async discardSegments(job) {
    await Promise.all((job.segments || []).map((part, index) => fsp.rm(segmentFile(job, index), { force: true })));
    job.segments = null;
    const task = this.running.get(job.id);
    if (task) task.progress = null;
  }

  add(input, options) {
    return this.addBatch([input], options)[0];
  }

  addBatch(input, { category, later = this.settings.startPaused, hint, queue = 'main',
    duplicate = this.settings.duplicate, expectedSha256 } = {}, browser, drive) {
    if (!Array.isArray(input) || input.length === 0 || input.length > 200) throw new Error('Add 1 to 200 download links.');
    const urls = [...new Map(input.map(link => {
      const url = downloadURL(link);
      return [url.href, url];
    })).values()];
    if (category && !this.settings.categories.some(item => item.id === category)) throw new Error('Choose a valid category.');
    if (!this.queueConfig(queue)) throw new Error('Choose a valid queue.');
    ensureDirectory(this.directory);
    const hash = sha256Value(expectedSha256);
    if (hash && urls.length > 1) throw new Error('Supply one checksum per download.');
    const jobs = [];
    for (const url of urls) {
      const existing = this.jobs.find(job => job.status !== 'cancelled' && job.url === url.href);
      if (existing && duplicate !== 'allow') {
        if (duplicate === 'skip') continue;
        throw new Error('A download with this URL is already in the queue or history.');
      }
      const id = randomUUID();
      const name = hint && urls.length === 1 ? safeFilename(hint) : filename(url);
      const job = {
        id, url: url.href, name, host: url.hostname, root: this.directory,
        category: category || matchCategory(name, this.settings.categories), automaticCategory: !category,
        part: path.join(this.directory, '.thiccpackets-' + id + '.part'),
        status: later ? 'paused' : 'queued', received: 0, total: null, speed: 0, error: null, output: null,
        validator: null, resource: null, finalizing: false, addedAt: Date.now(), priority: 0, queueId: queue,
        expectedSha256: hash, speedLimit: normalizeLimit()
      };
      if (browser) {
        Object.assign(job, { browserId: browser.key, status: 'downloading', total: browser.total, url: null });
        this.browserDownloads.set(id, browser);
      }
      if (drive) {
        Object.assign(job, { drive, driveSource: true, total: drive.size, host: 'drive.google.com' });
      }
      job.directory = this.folderFor(job);
      jobs.push(job);
    }
    this.jobs.unshift(...jobs.slice().reverse());
    this.changed();
    this.pump();
    return jobs.map(job => job.id);
  }

  addDriveFile(file, options = {}) {
    const url = driveFileURL(file.id);
    const existing = this.jobs.find(job => job.drive && ['queued', 'paused', 'failed', 'downloading'].includes(job.status) &&
      sameDriveFile(job.drive, file));
    if (existing) {
      if (!this.running.has(existing.id)) {
        existing.drive = file;
        existing.status = options.later ? 'paused' : 'queued';
        existing.error = null;
        this.changed();
        this.pump();
      }
      return existing.id;
    }
    return this.addBatch([url], { ...options, hint: file.name, duplicate: 'allow',
      expectedSha256: file.sha256 }, undefined, file)[0];
  }

  attachBrowserDownload(input, browser) {
    const existing = this.jobs.find(job => job.browserId === input.id);
    if (!existing) {
      return this.addBatch([input.url], { hint: input.name, duplicate: 'allow' }, browser)[0];
    }
    if (['completed', 'cancelled'].includes(existing.status)) return null;
    const previous = this.browserDownloads.get(existing.id);
    this.browserDownloads.set(existing.id, browser);
    previous?.close();
    this.changed(false);
    return existing.id;
  }

  updateBrowserDownload(id, update) {
    const browser = this.browserDownloads.get(id);
    const job = this.jobs.find(item => item.id === id);
    if (!job || !browser) return true;
    const { state, received, canResume, paused, file, bytes } = update;
    if (!['in_progress', 'complete', 'interrupted', 'cancelled'].includes(state) ||
        !Number.isSafeInteger(received) || received < 0 || typeof canResume !== 'boolean') return false;
    const previous = job.status;
    const error = job.error;
    job.status = { in_progress: paused ? 'paused' : 'downloading',
      complete: 'completed', interrupted: 'failed', cancelled: 'cancelled' }[state];
    browser.meter ??= new SpeedMeter(received, performance.now());
    if (job.status === 'downloading' && previous !== 'downloading') browser.meter = new SpeedMeter(received, performance.now());
    job.speed = job.status === 'downloading' ? browser.meter.measure(received, performance.now()) : 0;
    job.received = received;
    job.browserCanResume = canResume;
    job.browserResumeUnsupported = state === 'interrupted' && !canResume;
    if (typeof file === 'string' && path.isAbsolute(file)) job.directory = path.dirname(file);
    job.error = state === 'interrupted' ? 'Chrome interrupted this download.' : null;
    if (state === 'complete') {
      try {
        if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Missing Chrome destination.');
        const stats = fs.lstatSync(file);
        const needed = Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : job.total;
        if (!stats.isFile() || stats.size !== needed) throw new Error('Unexpected file contents.');
        job.output = file;
        job.directory = path.dirname(file);
        job.name = path.basename(file);
        job.received = job.total = stats.size;
      } catch {
        job.status = 'failed';
        job.error = 'Chrome finished the download, but ThiccPackets could not verify its saved file.';
      }
    }
    if (previous !== job.status || error !== job.error) {
      this.changed();
      if (job.status === 'completed') this.emit('completed', { id, name: job.name, output: job.output, total: job.total, browser: true });
    } else {
      this.emit('progress', [this.describeJob(job)]);
    }
    return state === 'complete' || state === 'cancelled' || state === 'interrupted' && !canResume;
  }

  detachBrowserDownload(id, browser) {
    if (this.browserDownloads.get(id) !== browser) return;
    this.browserDownloads.delete(id);
    const job = this.jobs.find(item => item.id === id);
    if (!job) return;
    if (['downloading', 'paused'].includes(job.status)) {
      job.status = 'paused';
      job.speed = 0;
      job.error = 'The Chrome connection closed. Check the original download in Chrome.';
      this.changed();
    } else {
      this.changed(false);
    }
  }

  async action(id, action, value) {
    const job = this.jobs.find(item => item.id === id);
    if (!job || job.finalizing) return;
    if (job.browserId && ['pause', 'resume', 'cancel'].includes(action)) {
      const browser = this.browserDownloads.get(id);
      if (!browser) throw new Error('Check the original download in Chrome.');
      return browser.command(action);
    }
    if (job.browserId && !['remove', 'category'].includes(action)) {
      throw new Error('Chrome supplies this transfer. Only its browser controls are available.');
    }
    const task = this.running.get(id);
    if (action === 'pause' && ['queued', 'downloading'].includes(job.status)) {
      job.status = 'paused';
      job.speed = 0;
      job.retryAt = 0;
      task?.controller.abort();
    } else if (action === 'resume' && ['paused', 'failed'].includes(job.status)) {
      if (!job.url) throw new Error('Check a replacement link first.');
      job.status = 'queued';
      job.error = null;
    } else if (action === 'restart' && job.resumeBlocked && ['paused', 'failed'].includes(job.status)) {
      if (!job.url) throw new Error('Check a replacement link first.');
      if (task) throw new Error('Wait for the current transfer attempt to finish.');
      this.removePartsSync(job);
      Object.assign(job, { status: 'queued', received: 0, total: null, error: null,
        validator: null, resource: null, metadata: null, ready: false, resumeBlocked: false, resumeIssue: null,
        requireVerifiedRange: false, singleConnection: false, segmentCount: null, verifiedSha256: null, resumeIntegrity: null });
    } else if (action === 'cancel' && ['queued', 'downloading', 'paused', 'failed'].includes(job.status)) {
      job.status = 'cancelled';
      job.speed = 0;
      task?.controller.abort();
      await task?.done;
      await this.discardSegments(job);
      await fsp.rm(job.part, { force: true });
      job.received = 0;
      job.retryAt = 0;
    } else if (action === 'remove' && ['completed', 'cancelled'].includes(job.status)) {
      this.jobs = this.jobs.filter(item => item !== job);
    } else if (action === 'priority' && ['queued', 'paused'].includes(job.status)) {
      job.priority = Date.now();
    } else if (action === 'category') {
      if (!this.settings.categories.some(category => category.id === value)) throw new Error('Choose a valid category.');
      job.category = value;
      job.automaticCategory = false;
      if (!['completed', 'downloading'].includes(job.status)) job.directory = this.folderFor(job);
    } else if (action === 'queue' && job.status !== 'downloading') {
      if (!this.queueConfig(value)) throw new Error('Choose a valid queue.');
      job.queueId = value;
    } else if (action === 'speed') {
      job.speedLimit = normalizeLimit(value);
      task?.bandwidth.setBytes(rateBytes(job.speedLimit));
    } else if (action === 'checksum' && job.status !== 'downloading') {
      const expected = sha256Value(value);
      if (job.drive?.sha256 && expected !== job.drive.sha256) throw new Error('This file uses Google Drive’s SHA-256 checksum.');
      if (job.status === 'completed') {
        job.verifiedSha256 = await fileHash(job.output);
        job.error = expected && job.verifiedSha256 !== expected ? 'The saved file does not match the expected SHA-256.' : null;
      }
      job.expectedSha256 = expected;
    } else if (action === 'url') {
      throw new Error('Check the replacement link before saving it.');
    } else {
      return;
    }
    this.changed();
    this.pump();
  }

  clearCompleted() {
    this.jobs = this.jobs.filter(job => job.status !== 'completed');
    this.changed();
  }

  async prepareReplacement(id, input) {
    const job = this.jobs.find(item => item.id === id);
    if (job?.browserId) throw new Error('Check the original download in Chrome.');
    if (job?.driveSource) throw new Error('Choose the file again in Google Drive to restore access.');
    const eligible = () => job && ['paused', 'failed', 'queued', 'completed'].includes(job.status);
    if (!eligible()) throw new Error('Pause the transfer before checking a replacement link.');
    const task = this.running.get(id);
    if (task) {
      if (!task.controller.signal.aborted) throw new Error('Pause the transfer before checking a replacement link.');
      await task.done;
    }
    if (!eligible() || this.running.has(id)) throw new Error('Pause the transfer before checking a replacement link.');
    const originalURL = job.url;
    const originalStatus = job.status;
    const candidate = downloadURL(input);
    const response = await openResponse(this.fetcher, candidate.href, {
      headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' }, redirect: 'follow'
    }, Math.min(this.settings.connectTimeout, 30000));
    let proposed;
    try {
      if (![200, 206].includes(response.status)) throw httpError(response);
      const range = contentRange(response);
      const validRange = !!range && range.start === 0 && range.end === 0;
      const total = validRange ? range.total : response.status === 200 && identityEncoding(response)
        ? headerLength(response.headers.get('content-length')) : null;
      proposed = describeResource(response, filename(new URL(response.url || candidate), response.headers.get('content-disposition') ?? ''),
        total, validRange);
    } finally { await dismiss(response); }
    const original = {
      ...job.metadata, name: job.name, total: job.total ?? null,
      etag: job.validator?.startsWith('"') ? job.validator : null,
      sha256: job.expectedSha256 || job.metadata?.sha256 || null
    };
    const bytes = job.status === 'completed' ? (job.output && sizeOf(job.output) || 0) : receivedBytes(job);
    let mode = 'new';
    if (job.status === 'completed') {
      if (proposed.sha256 && bytes === proposed.total && bytes > 0 &&
          await fileHash(job.output, AbortSignal.timeout(300000)) === proposed.sha256) mode = 'verified';
    } else if (bytes === 0) {
      mode = 'replace-empty';
    } else if (compatibleResource(original, proposed, job.resource, response.url)) {
      mode = 'resume';
    }
    const token = randomUUID();
    this.replacements.set(id, { token, url: candidate.href, resource: response.url, bytes, proposed, mode,
      originalURL, originalStatus, expires: Date.now() + 120000 });
    return { token, mode, original, proposed, bytes, destination: job.output || job.directory,
      originalExtension: path.extname(original.name), replacementExtension: path.extname(proposed.name) };
  }

  applyReplacement(id, token, confirmation) {
    const job = this.jobs.find(item => item.id === id);
    const check = this.replacements.get(id);
    if (!job || !check || check.token !== token || check.expires < Date.now() ||
        check.originalURL !== job.url || check.originalStatus !== job.status || this.running.has(id)) {
      throw new Error('The transfer or link check changed. Check the replacement link again.');
    }
    const bytes = job.status === 'completed' ? (job.output && sizeOf(job.output) || 0) : receivedBytes(job);
    if (bytes !== check.bytes) throw new Error('The saved file changed. Check the replacement link again.');
    if (confirmation !== check.mode) throw new Error('Confirm the proposed change.');
    this.replacements.delete(id);
    if (check.mode === 'new') {
      const category = this.settings.categories.some(item => item.id === job.category) ? job.category : undefined;
      return this.add(check.url, { category, queue: job.queueId, later: true, duplicate: 'allow' });
    }
    if (check.mode === 'verified') return job.id;
    job.url = check.url;
    job.host = new URL(check.url).hostname;
    job.resource = check.resource;
    job.validator = check.proposed.etag;
    job.metadata = check.proposed;
    job.requireVerifiedRange = check.mode === 'resume';
    job.resumeBlocked = false;
    job.resumeIssue = null;
    job.error = null;
    job.status = 'paused';
    this.changed();
    return job.id;
  }

  queueConfig(id) {
    return id === 'main' ? { id: 'main', label: 'Main queue', schedule: this.settings.schedule, maxActive: 0 }
      : this.settings.queues.find(queue => queue.id === id);
  }

  queueStates() {
    return [this.queueConfig('main'), ...this.settings.queues].map(queue => ({
      id: queue.id, label: queue.label, paused: this.pausedQueues.has(queue.id), open: scheduleOpen(queue.schedule)
    }));
  }

  queue(start, id = '') {
    if (id && !this.queueConfig(id)) throw new Error('Choose a valid queue.');
    if (!id) this.queuePaused = !start;
    else if (start) {
      this.pausedQueues.delete(id);
    } else {
      this.pausedQueues.add(id);
    }
    if (start) {
      for (const job of this.jobs) {
        if (!job.browserId && job.status === 'paused' && (!id || job.queueId === id) && !this.pausedQueues.has(job.queueId)) job.status = 'queued';
      }
    }
    this.changed();
    this.tick();
  }

  updateScheduleClock() {
    const scheduled = this.settings.schedule.enabled || this.settings.queues.some(queue => queue.schedule.enabled);
    if (scheduled && !this.clock) this.clock = setInterval(() => this.tick(), 1000).unref();
    if (!scheduled && this.clock) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }

  tick() {
    const queues = this.queueStates();
    const signature = JSON.stringify(queues);
    const transition = this.lastSchedule !== signature;
    this.lastSchedule = signature;
    let paused = false;
    for (const { job, controller } of this.running.values()) {
      if (job.status !== 'downloading' || job.finalizing || job.ready) continue;
      const queue = queues.find(item => item.id === job.queueId);
      if (!this.queuePaused && queue?.open && !queue.paused) continue;
      job.status = 'queued';
      job.speed = 0;
      job.retryAt = 0;
      controller.abort();
      paused = true;
    }
    if (paused || transition) this.changed(paused);
    this.pump();
  }

  pump() {
    if (this.stopping || this.queuePaused) return;
    const runnable = new Map(this.queueStates().filter(queue => queue.open && !queue.paused).map(queue => {
      const limit = this.queueConfig(queue.id).maxActive || this.settings.maxActive;
      const occupied = [...this.running.values()].filter(task => task.job.queueId === queue.id).length;
      return [queue.id, limit - occupied];
    }));
    while (this.running.size < this.settings.maxActive) {
      const job = this.jobs.reduceRight((best, item) => {
        if (item.browserId || item.status !== 'queued' || this.running.has(item.id) || !(runnable.get(item.queueId) > 0)) return best;
        return !best || item.priority > best.priority ? item : best;
      }, null);
      if (!job) break;
      const controller = new AbortController();
      const task = { controller, done: null, job, bandwidth: new Bandwidth() };
      task.bandwidth.setBytes(rateBytes(job.speedLimit));
      this.running.set(job.id, task);
      this.speedClock ??= setInterval(() => this.sampleSpeeds(), 250).unref();
      runnable.set(job.queueId, runnable.get(job.queueId) - 1);
      job.status = 'downloading';
      this.changed();
      task.done = this.withRetries(job, controller.signal).catch(error => {
        if (controller.signal.aborted) return;
        job.status = 'failed';
        job.finalizing = false;
        job.output = null;
        job.error = error.message;
      }).finally(() => {
        if (job.segments && task.progress) job.segments.forEach((part, index) => {
          part.received = Math.min(sizeOf(segmentFile(job, index)), part.end - part.start + 1);
        });
        this.running.delete(job.id);
        if (!this.running.size) {
          clearInterval(this.speedClock);
          this.speedClock = null;
        }
        job.speed = 0;
        job.retryAt = 0;
        job.phase = null;
        if (['paused', 'failed', 'queued'].includes(job.status)) job.received = receivedBytes(job);
        this.changed();
        this.pump();
      });
    }
  }

  async withRetries(job, signal) {
    for (let attempt = 0; ; attempt++) {
      try {
        job.retryAt = 0;
        job.error = null;
        if (job.drive && !job.ready) {
          const probe = !job.segments && !job.received && !job.singleConnection && this.connectionCount(job) > 1;
          if (!this.drive) throw new Error('Reconnect Google Drive to continue this download.');
          this.running.get(job.id).driveRange = await this.drive.verify(job.drive, signal, probe);
        }
        await this.transfer(job, signal);
        return;
      } catch (error) {
        signal.throwIfAborted();
        const retryable = error.retryable || error instanceof TypeError || error.code === 'ERR_STREAM_PREMATURE_CLOSE';
        if (!retryable || attempt >= this.settings.retries) throw error;
        const duration = Math.min(300000, this.settings.retryDelay * 2 ** attempt);
        job.received = receivedBytes(job);
        job.speed = 0;
        job.error = error.message;
        job.retryAt = Date.now() + duration;
        this.changed();
        await wait(duration, undefined, { signal });
      }
    }
  }

  async open(job, offset, signal, end = null) {
    const headers = { 'Accept-Encoding': 'identity' };
    if (offset || end !== null) {
      headers.Range = 'bytes=' + offset + '-' + (end ?? '');
      if (job.validator) headers['If-Range'] = job.validator;
    }
    const fetcher = job.drive ? (_, init) => this.drive.download(job.drive, init, this.running.get(job.id)?.driveRange)
      : this.fetcher;
    return openResponse(fetcher, job.url, { headers, signal, redirect: 'follow' }, this.settings.connectTimeout);
  }

  async transfer(job, signal) {
    if (job.ready && job.total === sizeOf(job.part)) return this.finalize(job);
    job.ready = false;
    if (job.segments) {
      try {
        return await this.split(job, signal);
      } catch (error) {
        if (!(error instanceof UnsupportedRange)) throw error;
        signal.throwIfAborted();
        if (job.requireVerifiedRange || receivedBytes(job)) {
          throw blockedResume(job, 'The server no longer verifies the saved segments.');
        }
        await this.discardSegments(job);
        job.singleConnection = true;
        job.validator = null;
      }
    }
    const offset = sizeOf(job.part);
    const expected = job.expectedSha256 || job.resumeIntegrity || (this.settings.verifyIntegrity ? job.metadata?.sha256 : null);
    if (offset && offset === job.total) {
      signal.throwIfAborted();
      job.received = offset;
      job.ready = true;
      return this.finalize(job);
    }
    if (job.total !== null && offset > job.total) throw blockedResume(job, 'The saved file is larger than expected.');
    if (offset && (!job.resource || (!job.validator && !expected))) {
      throw blockedResume(job, 'The server supplied no file validator or checksum for a safe resume.');
    }
    const response = await this.open(job, offset, signal);
    let total = offset ? resumeLength(response, offset) : null;
    let completedBody = false;
    try {
      if (offset) {
        if (![200, 206, 416].includes(response.status)) throw httpError(response);
        if (response.status !== 206) {
          throw blockedResume(job, 'The website declined the resume request.', 'website-range');
        }
        if (!total || (job.total !== null && total !== job.total) || !sameResource(job, response) ||
            (job.validator && validator(response.headers) !== job.validator)) {
          throw blockedResume(job, 'The server did not confirm a matching range for the saved bytes.');
        }
      } else if (response.status === 200) {
        total = identityEncoding(response) ? headerLength(response.headers.get('content-length')) : null;
      } else {
        throw httpError(response);
      }
      const name = job.drive ? safeFilename(job.drive.name)
        : filename(new URL(response.url || job.url), response.headers.get('content-disposition') ?? '');
      const metadata = describeResource(response, name, total, response.status === 206);
      if (offset && expected && metadata.sha256 && expected !== metadata.sha256) {
        throw blockedResume(job, 'The server reported a different file checksum.');
      }
      signal.throwIfAborted();
      if (!offset) await fsp.writeFile(job.part, '', { mode: 0o600 });
      if (offset && !job.validator) job.resumeIntegrity = expected;
      job.resumeBlocked = false;
      job.resumeIssue = null;
      job.name = name;
      if (job.automaticCategory) job.category = matchCategory(job.name, this.settings.categories);
      job.directory = this.folderFor(job);
      job.resource = response.url;
      if (offset && !metadata.sha256) metadata.sha256 = job.metadata?.sha256 || null;
      job.metadata = metadata;
      job.validator = identityEncoding(response) ? job.drive ? strongETag(response.headers) : validator(response.headers) : null;
      job.total = total;
      job.received = offset;
      this.changed();

      const connections = this.connectionCount(job);
      if (!offset && !job.singleConnection && total >= 4 * 1024 ** 2 && connections > 1 &&
          (strongETag(response.headers) || job.drive?.sha256) && /\bbytes\b/i.test(response.headers.get('accept-ranges') || '')) {
        const count = Math.min(connections * 3, Math.floor(total / (512 * 1024)));
        const width = Math.floor(total / count);
        const remainder = total % count;
        job.segments = Array.from({ length: count }, (_, index) => ({
          start: width * index + Math.min(remainder, index),
          end: width * (index + 1) + Math.min(remainder, index + 1) - 1, received: 0
        }));
        job.segmentCount = count;
        this.changed();
        await dismiss(response);
        completedBody = true;
        return this.transfer(job, signal);
      }
      job.segmentCount = 1;
      const update = this.track(job);
      await this.writeBody(job, response, job.part, offset, total === null ? null : total - offset, update, signal);
      completedBody = true;
      signal.throwIfAborted();
      job.received = sizeOf(job.part);
      job.total = job.received;
      job.ready = true;
      await this.finalize(job);
    } finally {
      if (!completedBody) await dismiss(response);
    }
  }

  connectionCount(job) {
    const host = new URL(job.resource || job.url).hostname.toLowerCase();
    return hostLimits(this.settings.hostLimits).get(host) ?? this.settings.connections;
  }

  track(job) {
    const task = this.running.get(job.id);
    if (task) task.meter = new SpeedMeter(job.received, performance.now());
    return bytes => { job.received += bytes; };
  }

  sampleSpeeds() {
    const now = performance.now();
    if (now - (this.lastSpeedUpdate || 0) < this.settings.speedRefresh - 20) return;
    this.lastSpeedUpdate = now;
    const updates = [];
    for (const { job, meter } of this.running.values()) {
      if (!meter || job.status !== 'downloading' || job.phase || job.retryAt) continue;
      job.speed = meter.measure(job.received, now);
      updates.push(this.describeJob(job));
    }
    if (updates.length) {
      if (this.listenerCount('progress')) this.emit('progress', updates);
      else if (this.listenerCount('change')) this.changed(false);
    }
  }

  async writeBody(job, response, file, offset, length, update, signal) {
    const local = this.running.get(job.id)?.bandwidth;
    const shared = this.bandwidth;
    const chunks = responseChunks(response.body, this.settings.idleTimeout);
    async function* payload() {
      let count = 0;
      for await (const chunk of chunks) {
        count += chunk.length;
        if (length !== null && count > length) {
          throw new Error('The server sent more bytes than expected.');
        }
        if (local?.rate) await local.take(chunk.length, signal);
        if (shared.rate) await shared.take(chunk.length, signal, job.id);
        update(chunk.length);
        yield chunk;
      }
    }
    await pipeline(payload(), fs.createWriteStream(file, { flags: offset ? 'a' : 'w', mode: 0o600 }), { signal });
    if (length !== null && sizeOf(file) !== offset + length) {
      const error = new Error('The download ended early.');
      error.retryable = true;
      throw error;
    }
  }

  async split(job, signal) {
    const task = this.running.get(job.id);
    const parts = job.segments;
    const progress = parts.map((part, index) => {
      const size = sizeOf(segmentFile(job, index));
      if (size > part.end - part.start + 1) throw new UnsupportedRange('A saved segment has an invalid size.');
      return size;
    });
    if (task) task.progress = progress;
    job.received = progress.reduce((sum, amount) => sum + amount, 0);
    const update = this.track(job);
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let cursor = 0;
    let failure;
    const worker = async () => {
      try {
        while (cursor < parts.length) {
          const index = cursor++;
          const part = parts[index];
          const start = part.start + progress[index];
          if (start > part.end) continue;
          const response = await this.open(job, start, combined, part.end);
          try {
            if (response.status === 429) throw new UnsupportedRange('The server limits concurrent requests.');
            if (response.status >= 400 && response.status !== 416) throw httpError(response);
            const range = contentRange(response);
            if (!range || range.start !== start || range.end !== part.end || range.total !== job.total ||
                !sameResource(job, response) ||
                (job.validator ? strongETag(response.headers) !== job.validator : !job.drive?.sha256)) {
              throw new UnsupportedRange('The server did not provide matching byte ranges.');
            }
            if (job.metadata) job.metadata.rangeSupport = 'verified';
            await this.writeBody(job, response, segmentFile(job, index), progress[index], part.end - start + 1,
              bytes => { progress[index] += bytes; update(bytes); }, combined);
          } finally {
            await dismiss(response);
          }
        }
      } catch (error) {
        if (!failure) failure = error;
        controller.abort();
      }
    };
    await Promise.all(Array.from({ length: Math.min(parts.length, this.connectionCount(job)) }, worker));
    signal.throwIfAborted();
    if (failure) throw failure;
    job.speed = 0;
    job.phase = 'assembling';
    this.changed(false);
    for (const [index, part] of parts.entries()) {
      const file = segmentFile(job, index);
      if (sizeOf(file) !== part.end - part.start + 1) throw new UnsupportedRange('A segment was incomplete.');
      await pipeline(fs.createReadStream(file), fs.createWriteStream(job.part, { flags: index ? 'a' : 'w', mode: 0o600 }),
        { signal });
    }
    if (sizeOf(job.part) !== job.total) throw new Error('Could not assemble all download segments.');
    job.ready = true;
    job.received = job.total;
    await this.finalize(job);
  }

  async finalize(job) {
    const ext = path.extname(job.name);
    const stem = path.basename(job.name, ext);
    job.finalizing = true;
    const expected = job.expectedSha256 || job.resumeIntegrity || (this.settings.verifyIntegrity ? job.metadata?.sha256 : null);
    if (job.drive && !job.drive.sha256) {
      const signal = this.running.get(job.id)?.controller.signal;
      await this.drive.verify(job.drive, signal, false);
    }
    if (expected) {
      job.phase = 'verifying';
      this.changed(false);
      job.verifiedSha256 = await fileHash(job.part);
      if (job.verifiedSha256 !== expected) throw blockedResume(job, 'SHA-256 did not match.');
    }
    await fsp.mkdir(job.directory, { recursive: true });
    for (let attempt = 0; attempt < 10000; attempt++) {
      const candidate = attempt ? stem + ' (' + attempt + ')' + ext : job.name;
      const output = path.join(job.directory, candidate);
      job.output = output;
      this.save();
      try {
        try {
          await fsp.link(job.part, output);
        } catch (error) {
          if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes(error.code)) throw error;
          await fsp.copyFile(job.part, output, fs.constants.COPYFILE_EXCL);
        }
      } catch (error) {
        if (error.code === 'EEXIST') continue;
        throw error;
      }
      job.name = candidate;
      job.status = 'completed';
      job.finalizing = false;
      job.phase = null;
      this.save();
      await this.discardSegments(job).catch(() => {});
      await fsp.rm(job.part, { force: true }).catch(() => {});
      this.emit('completed', { id: job.id, name: job.name, output, total: job.received });
      return;
    }
    throw new Error('Too many files have the same name.');
  }

  async shutdown() {
    this.stopping = true;
    clearInterval(this.clock);
    clearInterval(this.speedClock);
    await Promise.allSettled(Array.from(this.browserDownloads.values(), browser => browser.close()));
    const tasks = Array.from(this.running.values());
    for (const [id, task] of this.running) {
      const job = this.jobs.find(item => item.id === id);
      if (job.finalizing || job.status === 'completed') continue;
      if (job.status === 'downloading') job.status = this.settings.resumeInterrupted ? 'queued' : 'paused';
      task.controller.abort();
    }
    await Promise.allSettled(tasks.map(task => task.done));
    this.save();
  }
}

module.exports = { DownloadManager, downloadURL, filename, safeFilename };
